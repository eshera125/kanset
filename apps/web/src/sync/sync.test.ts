/// <reference types="node" />
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Hocuspocus } from "@hocuspocus/server";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import * as Y from "yjs";
import { SyncClient, type SyncStatus } from "./client";
import {
  projectDocumentName,
  taskDocumentName,
  viewDocumentName,
  workspaceDocumentName,
} from "./documents";
import { IndexedDbDocumentStore, type SyncDocumentStore } from "./store";

const VALID_TOKEN = "valid-session-token";
const WebSocketPolyfill = WebSocket as unknown as typeof globalThis.WebSocket;

interface MockSyncServer {
  readonly url: string;
  readonly revoke: (documentName: string) => void;
  readonly readMeta: (documentName: string, key: string) => unknown;
  readonly close: () => Promise<void>;
}

const authError = (reason: string): Error & { reason: string } => {
  const error = new Error(reason) as Error & { reason: string };
  error.reason = reason;
  return error;
};

const startMockServer = async (): Promise<MockSyncServer> => {
  const states = new Map<string, Uint8Array>();
  const wss = new WebSocketServer({ noServer: true });
  const hocuspocus = new Hocuspocus({
    quiet: true,
    onAuthenticate: async ({ token, documentName }) => {
      if (documentName === "project:forbidden") {
        throw authError("document_not_found");
      }
      if (token !== VALID_TOKEN) {
        throw authError("unauthorized");
      }
      return { userId: "test-user" };
    },
    onLoadDocument: async ({ document, documentName }) => {
      const state = states.get(documentName);
      if (state && state.byteLength > 0) {
        Y.applyUpdate(document, state);
      }
    },
    onChange: async ({ document, documentName }) => {
      states.set(documentName, Y.encodeStateAsUpdate(document));
    },
  });
  const server = createServer();
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      hocuspocus.handleConnection(ws, request);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${port}/sync`,
    revoke: (documentName) => {
      const document = hocuspocus.documents.get(documentName);
      if (!document) {
        return;
      }
      for (const connection of document.getConnections()) {
        connection.close({ code: 4403, reason: "access_revoked" });
      }
    },
    readMeta: (documentName, key) => {
      const state = states.get(documentName);
      if (!state) {
        return undefined;
      }
      const document = new Y.Doc();
      try {
        Y.applyUpdate(document, state);
        return document.getMap("meta").get(key);
      } finally {
        document.destroy();
      }
    },
    close: async () => {
      hocuspocus.closeConnections();
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
};

let databaseCounter = 0;
let activeServer: MockSyncServer | null = null;
const activeClients: SyncClient[] = [];

afterEach(async () => {
  while (activeClients.length > 0) {
    const client = activeClients.pop();
    if (!client) {
      continue;
    }
    try {
      await client.shutdown();
    } catch {
      // already stopped
    }
  }
  if (activeServer) {
    const server = activeServer;
    activeServer = null;
    await server.close();
  }
});

interface TestStore {
  readonly store: IndexedDbDocumentStore;
  readonly factory: IDBFactory;
  readonly dbName: string;
}

const createStore = (suffix = ""): TestStore => {
  const factory = new IDBFactory();
  const dbName = `kanset-sync-test-${databaseCounter++}${suffix}`;
  return { store: new IndexedDbDocumentStore(dbName, factory), factory, dbName };
};

interface TestClient {
  readonly client: SyncClient;
  readonly setOnline: (online: boolean) => void;
}

const createTestClient = (
  url: string,
  store: SyncDocumentStore,
  initialOnline = true,
): TestClient => {
  let online = initialOnline;
  const target = new EventTarget();
  const client = new SyncClient({
    url,
    token: VALID_TOKEN,
    store,
    WebSocketPolyfill,
    eventTarget: target,
    isOnline: () => online,
    reconnect: {
      delay: 50,
      initialDelay: 0,
      factor: 2,
      minDelay: 25,
      maxDelay: 200,
      maxAttempts: 0,
      jitter: false,
    },
  });
  activeClients.push(client);
  client.start();
  return {
    client,
    setOnline: (value) => {
      online = value;
      target.dispatchEvent(new Event(value ? "online" : "offline"));
    },
  };
};

const waitFor = async <T>(
  check: () => T | Promise<T> | undefined | false | null,
  timeoutMs = 5000,
): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) {
      return value;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error("condition timeout");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const readMetaValue = async (
  store: SyncDocumentStore,
  documentName: string,
  key: string,
): Promise<unknown> => {
  const update = await store.load(documentName);
  if (!update) {
    return undefined;
  }
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, update);
    return document.getMap("meta").get(key);
  } finally {
    document.destroy();
  }
};

describe("sync document names", () => {
  it("builds canonical entity document names", () => {
    expect(workspaceDocumentName("ws1")).toBe("workspace:ws1");
    expect(projectDocumentName("p1")).toBe("project:p1");
    expect(taskDocumentName("t1")).toBe("task:t1");
    expect(viewDocumentName("v1")).toBe("view:v1");
  });
});

describe("sync client offline persistence", () => {
  it("restores offline edits from IndexedDB after a client restart", async () => {
    const server = await startMockServer();
    activeServer = server;
    const { factory, dbName, store } = createStore();
    const first = createTestClient(server.url, store);
    const documentName = projectDocumentName("p1");
    const doc = await first.client.openDocument(documentName);
    await waitFor(() => first.client.status === "connected");

    doc.getMap("meta").set("name", "Online");
    await waitFor(async () => (await readMetaValue(store, documentName, "name")) === "Online");

    first.setOnline(false);
    expect(first.client.status).toBe("offline");
    doc.getMap("meta").set("offlineEdit", "kept");
    doc.getMap("meta").set("offlineSecond", "also kept");
    await waitFor(async () => (await readMetaValue(store, documentName, "offlineEdit")) === "kept");
    await waitFor(
      async () => (await readMetaValue(store, documentName, "offlineSecond")) === "also kept",
    );
    await first.client.shutdown();

    const restartedStore = new IndexedDbDocumentStore(dbName, factory);
    const second = createTestClient(server.url, restartedStore, false);
    expect(second.client.status).toBe("offline");
    const restored = await second.client.openDocument(documentName);
    expect(restored.getMap("meta").get("name")).toBe("Online");
    expect(restored.getMap("meta").get("offlineEdit")).toBe("kept");
    expect(restored.getMap("meta").get("offlineSecond")).toBe("also kept");

    second.setOnline(true);
    await waitFor(() => second.client.status === "connected");
    await waitFor(() => server.readMeta(documentName, "offlineEdit") === "kept");
    await waitFor(() => server.readMeta(documentName, "offlineSecond") === "also kept");
    expect(server.readMeta(documentName, "name")).toBe("Online");
  });

  it("merges concurrent offline edits after reconnect", async () => {
    const server = await startMockServer();
    activeServer = server;
    const firstStore = createStore();
    const secondStore = createStore();
    const first = createTestClient(server.url, firstStore.store);
    const second = createTestClient(server.url, secondStore.store);
    const documentName = projectDocumentName("p2");
    const firstDoc = await first.client.openDocument(documentName);
    const secondDoc = await second.client.openDocument(documentName);
    await waitFor(
      () => first.client.status === "connected" && second.client.status === "connected",
    );

    firstDoc.getMap("meta").set("fromA", "initial");
    await waitFor(() => secondDoc.getMap("meta").get("fromA") === "initial");

    second.setOnline(false);
    expect(second.client.status).toBe("offline");
    secondDoc.getMap("meta").set("fromB", "offline");
    await waitFor(async () => {
      const value = await readMetaValue(secondStore.store, documentName, "fromB");
      return value === "offline";
    });

    firstDoc.getMap("meta").set("fromA", "online");
    await waitFor(async () => {
      const value = await readMetaValue(firstStore.store, documentName, "fromA");
      return value === "online";
    });

    second.setOnline(true);
    await waitFor(() => second.client.status === "connected");
    await waitFor(
      () =>
        firstDoc.getMap("meta").get("fromB") === "offline" &&
        firstDoc.getMap("meta").get("fromA") === "online" &&
        secondDoc.getMap("meta").get("fromB") === "offline" &&
        secondDoc.getMap("meta").get("fromA") === "online",
    );
    expect(server.readMeta(documentName, "fromA")).toBe("online");
    expect(server.readMeta(documentName, "fromB")).toBe("offline");
  });

  it("tracks online/offline status transitions", async () => {
    const server = await startMockServer();
    activeServer = server;
    const { store } = createStore();
    const testClient = createTestClient(server.url, store);
    const statuses: SyncStatus[] = [];
    testClient.client.onStatusChange((status) => statuses.push(status));
    await testClient.client.openDocument(projectDocumentName("p3"));
    await waitFor(() => testClient.client.status === "connected");

    testClient.setOnline(false);
    expect(testClient.client.status).toBe("offline");
    testClient.setOnline(true);
    await waitFor(() => testClient.client.status === "connected");
    expect(statuses).toContain("offline");
    expect(testClient.client.status).toBe("connected");
  });

  it("clears local documents on access denial and revocation", async () => {
    const server = await startMockServer();
    activeServer = server;
    const deniedStore = createStore();
    const deniedName = "project:forbidden";
    const seeded = new Y.Doc();
    seeded.getMap("meta").set("secret", "stale");
    await deniedStore.store.save(deniedName, Y.encodeStateAsUpdate(seeded));
    seeded.destroy();
    const cleared: Array<{ name: string; reason: string }> = [];
    const deniedClient = new SyncClient({
      url: server.url,
      token: VALID_TOKEN,
      store: deniedStore.store,
      WebSocketPolyfill,
      eventTarget: new EventTarget(),
      isOnline: () => true,
      onDocumentCleared: (name, reason) => cleared.push({ name, reason }),
    });
    activeClients.push(deniedClient);
    deniedClient.start();
    await deniedClient.openDocument(deniedName);
    await waitFor(async () => (await deniedStore.store.load(deniedName)) === null);
    expect(deniedClient.getDocument(deniedName)).toBeUndefined();
    expect(cleared.some((entry) => entry.name === deniedName)).toBe(true);

    const revokedStore = createStore();
    const revokedName = projectDocumentName("p-revoked");
    const testClient = createTestClient(server.url, revokedStore.store);
    const doc = await testClient.client.openDocument(revokedName);
    await waitFor(() => testClient.client.status === "connected");
    doc.getMap("meta").set("name", "Will be revoked");
    await waitFor(
      async () =>
        (await readMetaValue(revokedStore.store, revokedName, "name")) === "Will be revoked",
    );

    server.revoke(revokedName);
    await waitFor(async () => (await revokedStore.store.load(revokedName)) === null);
    expect(testClient.client.getDocument(revokedName)).toBeUndefined();
  });

  it("clears all local data on logout", async () => {
    const server = await startMockServer();
    activeServer = server;
    const { store } = createStore();
    const testClient = createTestClient(server.url, store);
    const documentName = projectDocumentName("p-logout");
    const doc = await testClient.client.openDocument(documentName);
    await waitFor(() => testClient.client.status === "connected");
    doc.getMap("meta").set("name", "Saved");
    await waitFor(async () => (await readMetaValue(store, documentName, "name")) === "Saved");
    await store.save("project:stale", Y.encodeStateAsUpdate(doc));

    await testClient.client.signOut();
    expect(await store.load(documentName)).toBeNull();
    expect(await store.load("project:stale")).toBeNull();
    expect(testClient.client.getDocument(documentName)).toBeUndefined();
    expect(testClient.client.status).toBe("offline");
  });
});
