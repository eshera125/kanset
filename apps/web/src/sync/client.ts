import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import * as Y from "yjs";
import { IndexedDbDocumentStore, type SyncDocumentStore } from "./store";

export type SyncStatus = "offline" | "connecting" | "connected" | "syncing";

export interface SyncReconnectOptions {
  readonly delay?: number;
  readonly initialDelay?: number;
  readonly factor?: number;
  readonly minDelay?: number;
  readonly maxDelay?: number;
  readonly maxAttempts?: number;
  readonly jitter?: boolean;
}

export interface SyncClientOptions {
  readonly url?: string;
  readonly token?: string | null;
  readonly store?: SyncDocumentStore;
  readonly WebSocketPolyfill?: typeof WebSocket;
  readonly eventTarget?: EventTarget | null;
  readonly isOnline?: () => boolean;
  readonly reconnect?: SyncReconnectOptions;
  readonly onDocumentCleared?: (documentName: string, reason: string) => void;
}

type ManagedConnectionState = "connecting" | "connected" | "disconnected";

interface ManagedDocument {
  readonly name: string;
  readonly doc: Y.Doc;
  readonly socket: HocuspocusProviderWebsocket;
  readonly provider: HocuspocusProvider;
  readonly updateHandler: (update: Uint8Array, origin: unknown) => void;
  connection: ManagedConnectionState;
  synced: boolean;
  pendingChanges: number;
  closing: boolean;
  destroyed: boolean;
  revokeRequested: boolean;
  reconnectAfterDisconnect: boolean;
  teardownPromise: Promise<void> | null;
  localCleared: boolean;
}

interface TeardownOptions {
  readonly deleteLocal: boolean;
  readonly reason?: string;
}

const REVOKED_CLOSE_REASONS = [
  "access_revoked",
  "forbidden",
  "unauthorized",
  "document_not_found",
  "workspace_not_team",
  "auth_failed",
];

const isRevocationClose = (event: { code?: number; reason?: string }): boolean => {
  if (event.code === 4403) {
    return true;
  }
  const reason = (event.reason ?? "").toLowerCase();
  return REVOKED_CLOSE_REASONS.some((item) => reason.includes(item));
};

const defaultOnline = (): boolean => {
  if (typeof navigator === "undefined") {
    return true;
  }
  return navigator.onLine !== false;
};

const resolveEventTarget = (options: SyncClientOptions): EventTarget | null => {
  if (options.eventTarget !== undefined) {
    return options.eventTarget;
  }
  if (typeof window !== "undefined") {
    return window;
  }
  return null;
};

const mapSocketStatus = (status: WebSocketStatus): ManagedConnectionState => {
  if (status === WebSocketStatus.Connected) {
    return "connected";
  }
  if (status === WebSocketStatus.Connecting) {
    return "connecting";
  }
  return "disconnected";
};

export class SyncClient {
  private readonly options: SyncClientOptions;
  private readonly store: SyncDocumentStore;
  private readonly eventTarget: EventTarget | null;
  private readonly documents = new Map<string, ManagedDocument>();
  private readonly opening = new Map<string, Promise<Y.Doc>>();
  private readonly persistChains = new Map<string, Promise<void>>();
  private readonly statusListeners = new Set<(status: SyncStatus) => void>();
  private token: string | null;
  private online: boolean;
  private started = false;
  private stopped = false;
  private currentStatus: SyncStatus = "offline";

  constructor(options: SyncClientOptions = {}) {
    this.options = options;
    this.store = options.store ?? new IndexedDbDocumentStore();
    this.eventTarget = resolveEventTarget(options);
    this.token = options.token ?? null;
    this.online = options.isOnline ? options.isOnline() : defaultOnline();
    this.currentStatus = this.online ? "connected" : "offline";
  }

  get status(): SyncStatus {
    return this.currentStatus;
  }

  onStatusChange(listener: (status: SyncStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.stopped = false;
    this.online = this.options.isOnline ? this.options.isOnline() : defaultOnline();
    if (this.eventTarget) {
      this.eventTarget.addEventListener("online", this.handleOnline);
      this.eventTarget.addEventListener("offline", this.handleOffline);
    }
    this.recomputeStatus();
  }

  async shutdown(): Promise<void> {
    this.started = false;
    this.stopped = true;
    this.detachListeners();
    await Promise.allSettled([...this.opening.values()]);
    await Promise.allSettled(
      [...this.documents.values()].map((managed) =>
        this.teardownDocument(managed, { deleteLocal: false }),
      ),
    );
    this.recomputeStatus();
  }

  async signOut(): Promise<void> {
    this.token = null;
    this.started = false;
    this.stopped = true;
    this.detachListeners();
    await Promise.allSettled([...this.opening.values()]);
    await Promise.allSettled(
      [...this.documents.values()].map((managed) =>
        this.teardownDocument(managed, { deleteLocal: false }),
      ),
    );
    await this.waitForAllPersists();
    try {
      await this.store.clear();
    } catch {
      // local storage may be unavailable
    }
    this.recomputeStatus();
  }

  async clearLocalData(): Promise<void> {
    await this.signOut();
  }

  openDocument(documentName: string): Promise<Y.Doc> {
    const existing = this.documents.get(documentName);
    if (existing && !existing.destroyed) {
      return Promise.resolve(existing.doc);
    }
    const pending = this.opening.get(documentName);
    if (pending) {
      return pending;
    }
    const promise = this.doOpenDocument(documentName).finally(() => {
      this.opening.delete(documentName);
    });
    this.opening.set(documentName, promise);
    return promise;
  }

  getDocument(documentName: string): Y.Doc | undefined {
    const managed = this.documents.get(documentName);
    if (!managed || managed.destroyed) {
      return undefined;
    }
    return managed.doc;
  }

  async closeDocument(documentName: string): Promise<void> {
    const pending = this.opening.get(documentName);
    if (pending) {
      try {
        await pending;
      } catch {
        return;
      }
    }
    const managed = this.documents.get(documentName);
    if (!managed) {
      return;
    }
    await this.teardownDocument(managed, { deleteLocal: false });
  }

  private async doOpenDocument(documentName: string): Promise<Y.Doc> {
    const doc = new Y.Doc();
    let stored: Uint8Array | null = null;
    try {
      stored = await this.store.load(documentName);
    } catch {
      stored = null;
    }
    if (stored && stored.byteLength > 0) {
      try {
        Y.applyUpdate(doc, stored, "indexeddb");
      } catch {
        try {
          await this.store.delete(documentName);
        } catch {
          // ignore corrupt local state cleanup failure
        }
      }
    }
    if (this.stopped) {
      doc.destroy();
      throw new Error("sync_client_stopped");
    }

    const reconnect = this.options.reconnect ?? {};
    const socket = new HocuspocusProviderWebsocket({
      url: this.resolveUrl(),
      autoConnect: false,
      WebSocketPolyfill: this.options.WebSocketPolyfill,
      delay: reconnect.delay ?? 1000,
      initialDelay: reconnect.initialDelay ?? 0,
      factor: reconnect.factor ?? 2,
      minDelay: reconnect.minDelay ?? 500,
      maxDelay: reconnect.maxDelay ?? 15000,
      maxAttempts: reconnect.maxAttempts ?? 0,
      jitter: reconnect.jitter ?? true,
    });

    let managed!: ManagedDocument;
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: documentName,
      document: doc,
      token: () => this.token ?? "",
      onStatus: ({ status }) => {
        if (!managed || managed.destroyed) {
          return;
        }
        managed.connection = mapSocketStatus(status);
        if (status === WebSocketStatus.Connected) {
          managed.reconnectAfterDisconnect = false;
        } else if (
          status === WebSocketStatus.Disconnected &&
          this.online &&
          !managed.closing &&
          !managed.revokeRequested &&
          managed.reconnectAfterDisconnect
        ) {
          managed.reconnectAfterDisconnect = false;
          void managed.socket.connect().catch(() => {});
        }
        this.recomputeStatus();
      },
      onSynced: ({ state }) => {
        if (!managed || managed.destroyed) {
          return;
        }
        managed.synced = state;
        this.recomputeStatus();
      },
      onUnsyncedChanges: ({ number }) => {
        if (!managed || managed.destroyed) {
          return;
        }
        managed.pendingChanges = number;
        this.recomputeStatus();
      },
      onAuthenticationFailed: ({ reason }) => {
        if (!managed || managed.destroyed) {
          return;
        }
        this.revokeDocument(managed, reason || "auth_failed");
      },
      onClose: ({ event }) => {
        if (!managed || managed.destroyed) {
          return;
        }
        if (isRevocationClose(event)) {
          this.revokeDocument(managed, event.reason || "access_revoked");
        }
      },
    });

    const updateHandler = (_update: Uint8Array, _origin: unknown): void => {
      if (managed.closing || managed.destroyed) {
        return;
      }
      const state = Y.encodeStateAsUpdate(managed.doc);
      this.enqueuePersist(documentName, state);
    };

    managed = {
      name: documentName,
      doc,
      socket,
      provider,
      updateHandler,
      connection: this.online && !this.stopped ? "connecting" : "disconnected",
      synced: false,
      pendingChanges: 0,
      closing: false,
      destroyed: false,
      revokeRequested: false,
      reconnectAfterDisconnect: false,
      teardownPromise: null,
      localCleared: false,
    };

    const originalConnect = socket.connect.bind(socket);
    socket.connect = () => {
      if (managed.destroyed || !this.online) {
        return Promise.resolve();
      }
      return originalConnect();
    };
    doc.on("update", updateHandler);
    this.documents.set(documentName, managed);
    provider.attach();
    if (this.online && !this.stopped) {
      void socket.connect().catch(() => {});
    }
    this.recomputeStatus();
    return doc;
  }

  private enqueuePersist(documentName: string, state: Uint8Array): void {
    const previous = this.persistChains.get(documentName) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        try {
          await this.store.save(documentName, state);
        } catch {
          // a storage failure must not break live editing
        }
      });
    this.persistChains.set(documentName, next);
    void next.then(() => {
      if (this.persistChains.get(documentName) === next) {
        this.persistChains.delete(documentName);
      }
    });
  }

  private async waitForAllPersists(): Promise<void> {
    for (;;) {
      const chains = [...this.persistChains.entries()];
      if (chains.length === 0) {
        return;
      }
      await Promise.allSettled(chains.map(([, chain]) => chain));
      for (const [documentName, chain] of chains) {
        if (this.persistChains.get(documentName) === chain) {
          this.persistChains.delete(documentName);
        }
      }
    }
  }

  private async waitForPersist(documentName: string): Promise<void> {
    for (;;) {
      const chain = this.persistChains.get(documentName);
      if (!chain) {
        return;
      }
      await chain.catch(() => undefined);
      if (this.persistChains.get(documentName) === chain) {
        this.persistChains.delete(documentName);
      }
    }
  }

  private revokeDocument(managed: ManagedDocument, reason: string): void {
    if (managed.revokeRequested) {
      return;
    }
    managed.revokeRequested = true;
    managed.closing = true;
    void Promise.resolve()
      .then(() => this.teardownDocument(managed, { deleteLocal: true, reason }))
      .catch(() => undefined);
  }

  private teardownDocument(managed: ManagedDocument, options: TeardownOptions): Promise<void> {
    const deleteLocal = options.deleteLocal || managed.revokeRequested;
    if (managed.teardownPromise) {
      if (!deleteLocal || managed.localCleared) {
        return managed.teardownPromise;
      }
      return managed.teardownPromise.then(() => this.clearLocalDocument(managed, options.reason));
    }
    managed.destroyed = true;
    managed.closing = true;
    if (this.documents.get(managed.name) === managed) {
      this.documents.delete(managed.name);
    }
    managed.doc.off("update", managed.updateHandler);
    try {
      managed.provider.destroy();
    } catch {
      // already destroyed
    }
    try {
      managed.socket.destroy();
    } catch {
      // already destroyed
    }
    try {
      managed.doc.destroy();
    } catch {
      // already destroyed
    }
    const promise = this.finishTeardown(managed, deleteLocal, options.reason);
    managed.teardownPromise = promise;
    return promise;
  }

  private async finishTeardown(
    managed: ManagedDocument,
    deleteLocal: boolean,
    reason: string | undefined,
  ): Promise<void> {
    await this.waitForPersist(managed.name);
    if (deleteLocal) {
      await this.clearLocalDocument(managed, reason);
    }
    this.recomputeStatus();
  }

  private async clearLocalDocument(
    managed: ManagedDocument,
    reason: string | undefined,
  ): Promise<void> {
    if (managed.localCleared) {
      return;
    }
    managed.localCleared = true;
    try {
      await this.store.delete(managed.name);
    } catch {
      // ignore local cleanup errors
    }
    this.options.onDocumentCleared?.(managed.name, reason ?? "access_revoked");
  }

  private resolveUrl(): string {
    if (this.options.url) {
      return this.options.url;
    }
    if (typeof window !== "undefined" && window.location) {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      return `${protocol}//${window.location.host}/sync`;
    }
    return "ws://localhost:3000/sync";
  }

  private handleOnline = (): void => {
    this.online = true;
    for (const managed of this.documents.values()) {
      if (managed.destroyed || managed.closing || managed.revokeRequested) {
        continue;
      }
      if (managed.socket.status === WebSocketStatus.Disconnected) {
        managed.connection = "connecting";
        void managed.socket.connect().catch(() => {});
      } else {
        managed.reconnectAfterDisconnect = true;
      }
    }
    this.recomputeStatus();
  };

  private handleOffline = (): void => {
    this.online = false;
    for (const managed of this.documents.values()) {
      if (managed.destroyed) {
        continue;
      }
      managed.reconnectAfterDisconnect = false;
      managed.synced = false;
      managed.connection = "disconnected";
      try {
        managed.socket.disconnect();
      } catch {
        // closing a broken socket is best-effort
      }
      try {
        managed.socket.cancelWebsocketRetry?.();
      } catch {
        // cancelling pending retries is best-effort
      }
    }
    this.recomputeStatus();
  };

  private detachListeners(): void {
    if (!this.eventTarget) {
      return;
    }
    this.eventTarget.removeEventListener("online", this.handleOnline);
    this.eventTarget.removeEventListener("offline", this.handleOffline);
  }

  private recomputeStatus(): void {
    const next = this.computeStatus();
    if (next === this.currentStatus) {
      return;
    }
    this.currentStatus = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  private computeStatus(): SyncStatus {
    if (!this.online || this.stopped) {
      return "offline";
    }
    if (this.documents.size === 0) {
      return "connected";
    }
    let hasConnected = false;
    let hasSyncing = false;
    for (const managed of this.documents.values()) {
      if (managed.connection !== "connected") {
        continue;
      }
      hasConnected = true;
      if (!managed.synced || managed.pendingChanges > 0) {
        hasSyncing = true;
      }
    }
    if (hasSyncing) {
      return "syncing";
    }
    if (hasConnected) {
      return "connected";
    }
    return "connecting";
  }
}
