import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import { Hocuspocus } from "@hocuspocus/server";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { AuthService, SESSION_COOKIE_NAME } from "../auth";
import type { NotificationService } from "../notifications/service";
import {
  canWriteNoteProject,
  parseDocumentName,
  resolveSyncDocumentAccess,
  type SyncDocumentAccessAllowed,
} from "./acl";
import {
  diffTaskAssignedUsers,
  diffTaskComments,
  getChangedNoteProjectTargets,
  isNoteContentTransitionAllowed,
  isNoteContentValid,
  isNoteImmutableFieldsTransitionAllowed,
  isTaskCommentTransitionAllowed,
  isTaskImmutableFieldsTransitionAllowed,
  readNoteProjectId,
  readProjectBoardSnapshot,
  readProjectFieldsSnapshot,
  readProjectMetaSnapshot,
  readProjectRolesSnapshot,
  readTaskAutomationTriggerFields,
  readTaskCommentsSnapshot,
  SyncMaterializer,
  type ApplyDocumentOptions,
  type MaterializeDocumentResult,
  type MaterializeRevocations,
  type MergeRestChangesResult,
  type RebuildResult,
  type TaskCommentActor,
} from "./materializer";
import { SqliteSyncPersistence, syncStateChecksum, type SyncPersistence } from "./persistence";
import { ConnectionRegistry } from "./registry";

export interface SyncGatewayOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly registry?: ConnectionRegistry;
  readonly persistence?: SyncPersistence;
  readonly materializer?: SyncMaterializer;
  readonly notifications?: NotificationService;
  readonly debounce?: number;
  readonly maxDebounce?: number;
  readonly path?: string;
  readonly allowedOrigins?: readonly string[];
}

interface SyncConnectionContext {
  syncConnectionId?: string;
  userId?: string;
  sessionId?: string;
  readOnly?: boolean;
  documentName?: string;
  syncRegistered?: boolean;
  syncRevoked?: boolean;
}

interface ConnectionConfigLike {
  readOnly?: boolean;
}

interface AuthenticatePayload {
  readonly token?: string | null;
  readonly requestHeaders?: unknown;
  readonly documentName: string;
  readonly connectionConfig?: ConnectionConfigLike;
}

interface ConnectedPayload {
  readonly documentName: string;
  readonly context?: SyncConnectionContext;
  readonly connection: SyncConnectionLike;
}

interface DocumentPayload {
  readonly document: Y.Doc;
  readonly documentName: string;
}

interface ChangePayload {
  readonly document: Y.Doc;
  readonly documentName: string;
  readonly context?: SyncConnectionContext;
}

interface BeforeHandleMessagePayload {
  readonly documentName: string;
  readonly document?: Y.Doc;
  readonly update?: Uint8Array;
  readonly context?: SyncConnectionContext;
  readonly connection?: SyncConnectionLike;
}

interface DisconnectPayload {
  readonly documentName: string;
  readonly context?: SyncConnectionContext;
}

interface AfterUnloadDocumentPayload {
  readonly documentName: string;
}

interface SyncConnectionLike {
  readOnly?: boolean;
  close?: (event?: { code: number; reason: string }) => void;
  send?: (message: Uint8Array) => void;
  document?: Y.Doc;
  webSocket?: { close?: (code?: number, reason?: string) => void; readyState?: number };
  socket?: { close?: (code?: number, reason?: string) => void; readyState?: number };
}

const isConnectionClosed = (connection: SyncConnectionLike): boolean => {
  const ws = connection.webSocket ?? connection.socket;
  return typeof ws?.readyState === "number" && ws.readyState >= 2;
};

interface HeaderAccessor {
  get(name: string): string | null;
}

const isHeaderAccessor = (value: unknown): value is HeaderAccessor =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { get?: unknown }).get === "function";

const getHeader = (headers: unknown, name: string): string | null => {
  if (!headers) {
    return null;
  }
  if (isHeaderAccessor(headers)) {
    return headers.get(name);
  }
  if (typeof headers !== "object") {
    return null;
  }
  const record = headers as Record<string, unknown>;
  const value = record[name] ?? record[name.toLowerCase()] ?? record[name.toUpperCase()];
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return null;
};

const extractBearerToken = (header: string | null): string | null => {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
};

const extractCookieToken = (cookie: string | null): string | null => {
  if (!cookie) {
    return null;
  }
  for (const part of cookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    if (name !== SESSION_COOKIE_NAME) {
      continue;
    }
    const value = part.slice(separator + 1).trim();
    if (value.length > 0) {
      return value;
    }
  }
  return null;
};

type SessionTokenSource = "payload" | "bearer" | "cookie";

interface ResolvedSessionToken {
  readonly token: string;
  readonly source: SessionTokenSource;
}

const resolveSessionToken = (
  token: unknown,
  requestHeaders: unknown,
): ResolvedSessionToken | null => {
  if (typeof token === "string" && token.trim().length > 0) {
    return { token: token.trim(), source: "payload" };
  }
  const bearer = extractBearerToken(getHeader(requestHeaders, "authorization"));
  if (bearer) {
    return { token: bearer, source: "bearer" };
  }
  const cookie = extractCookieToken(getHeader(requestHeaders, "cookie"));
  if (cookie) {
    return { token: cookie, source: "cookie" };
  }
  return null;
};

const normalizeOrigin = (value: string | null): string | null => {
  if (!value) {
    return null;
  }
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
};

const parseOriginHeader = (value: string | null): string | null => {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  const origin = normalizeOrigin(trimmed);
  if (!origin) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.origin !== trimmed) {
      return null;
    }
  } catch {
    return null;
  }
  return origin;
};

const parseAllowedOrigins = (value: string | undefined): string[] => {
  if (!value) {
    return [];
  }
  const origins: string[] = [];
  for (const entry of value.split(",")) {
    const origin = normalizeOrigin(entry);
    if (origin) {
      origins.push(origin);
    }
  }
  return origins;
};

const matchesRequestHost = (origin: string, hostHeader: string | null): boolean => {
  if (!hostHeader) {
    return false;
  }
  try {
    const originUrl = new URL(origin);
    const hostUrl = new URL(`${originUrl.protocol}//${hostHeader.trim()}`);
    return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase();
  } catch {
    return false;
  }
};

const MAX_TIMEOUT_MS = 2_147_483_647;

class SyncAuthError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "SyncAuthError";
    this.reason = reason;
  }
}

class SyncMaterializationError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "SyncMaterializationError";
    this.reason = reason;
  }
}

const HOCUSPOCUS_MESSAGE_SYNC = 0;
const HOCUSPOCUS_MESSAGE_SYNC_REPLY = 4;
const YJS_SYNC_STEP_1 = 0;
const YJS_SYNC_STEP_2 = 1;
const YJS_UPDATE = 2;
const EMPTY_PROJECT_BOARD_SNAPSHOT = JSON.stringify({ columns: null, board: null, meta: {} });
const EMPTY_PROJECT_META_SNAPSHOT = JSON.stringify({ meta: null, extras: {} });

interface ProjectSnapshots {
  readonly meta: string;
  readonly roles: string | null;
  readonly board: string;
  readonly fields: string | null;
}

const readVarUint = (data: Uint8Array, state: { pos: number }): number => {
  let num = 0;
  let mult = 1;
  while (state.pos < data.length) {
    const byte = data[state.pos];
    if (byte === undefined) {
      throw new Error("unexpected_end_of_array");
    }
    state.pos += 1;
    num += (byte & 0x7f) * mult;
    mult *= 128;
    if (byte < 0x80) {
      return num;
    }
    if (num > Number.MAX_SAFE_INTEGER) {
      throw new Error("integer_out_of_range");
    }
  }
  throw new Error("unexpected_end_of_array");
};

const readVarUint8Array = (data: Uint8Array, state: { pos: number }): Uint8Array => {
  const length = readVarUint(data, state);
  const end = state.pos + length;
  if (length < 0 || end > data.length) {
    throw new Error("unexpected_end_of_array");
  }
  const view = data.subarray(state.pos, end);
  state.pos = end;
  return view;
};

const readVarString = (data: Uint8Array, state: { pos: number }): string => {
  const bytes = readVarUint8Array(data, state);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
};

const extractIncomingYjsUpdate = (
  rawMessage: Uint8Array,
  expectedDocumentName: string,
): Uint8Array | null => {
  const state = { pos: 0 };
  const documentName = readVarString(rawMessage, state);
  if (documentName !== expectedDocumentName) {
    return null;
  }
  const messageType = readVarUint(rawMessage, state);
  if (messageType !== HOCUSPOCUS_MESSAGE_SYNC && messageType !== HOCUSPOCUS_MESSAGE_SYNC_REPLY) {
    return null;
  }
  const syncType = readVarUint(rawMessage, state);
  if (syncType !== YJS_SYNC_STEP_2 && syncType !== YJS_UPDATE) {
    return null;
  }
  return readVarUint8Array(rawMessage, state);
};

const encodeVarUintBytes = (value: number): Uint8Array => {
  const bytes: number[] = [];
  let current = value;
  while (current >= 0x80) {
    bytes.push((current & 0x7f) | 0x80);
    current = Math.floor(current / 128);
  }
  bytes.push(current);
  return Uint8Array.from(bytes);
};

const encodeVarUint8Array = (value: Uint8Array): Uint8Array => {
  const prefix = encodeVarUintBytes(value.length);
  const result = new Uint8Array(prefix.length + value.length);
  result.set(prefix, 0);
  result.set(value, prefix.length);
  return result;
};

const encodeVarString = (value: string): Uint8Array =>
  encodeVarUint8Array(new TextEncoder().encode(value));

const concatUint8Arrays = (chunks: readonly Uint8Array[]): Uint8Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
};

const snapshotProjectDoc = (doc: Y.Doc): ProjectSnapshots => {
  const state = Y.encodeStateAsUpdate(doc);
  const copy = new Y.Doc();
  try {
    if (state.length > 0) {
      Y.applyUpdate(copy, state);
    }
    return {
      meta: readProjectMetaSnapshot(copy),
      roles: readProjectRolesSnapshot(copy),
      board: readProjectBoardSnapshot(copy),
      fields: readProjectFieldsSnapshot(copy),
    };
  } finally {
    copy.destroy();
  }
};

interface PendingWrite {
  readonly context: SyncConnectionContext;
  readonly taskWriters?: readonly SyncConnectionContext[];
  readonly metaWriter?: SyncConnectionContext;
  readonly roleWriter?: SyncConnectionContext;
  readonly boardWriter?: SyncConnectionContext;
  readonly fieldWriter?: SyncConnectionContext;
  readonly noteProjectId?: string | null;
  readonly noteProjectWriter?: SyncConnectionContext;
}

interface TaskAutomationWriters {
  columnWriter?: SyncConnectionContext;
  completedWriter?: SyncConnectionContext;
}

interface ViewerFilterState {
  readonly viewDoc: Y.Doc;
  rawVector: Uint8Array;
  sentVector: Uint8Array;
  readonly taskId: string;
  readonly userId: string;
}

export class SyncGateway {
  readonly registry: ConnectionRegistry;
  readonly persistence: SyncPersistence;
  readonly materializer: SyncMaterializer;
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly authService: AuthService;
  private readonly allowedOrigins: readonly string[];
  private readonly wss: WebSocketServer;
  private readonly hocuspocus: Hocuspocus;
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingWrites = new Map<string, PendingWrite>();
  private readonly pendingNoteValidationDocs = new Map<string, Y.Doc>();
  private readonly pendingCommentWriters = new Map<string, Map<string, SyncConnectionContext>>();
  private readonly pendingAssignmentWriters = new Map<string, Map<string, SyncConnectionContext>>();
  private readonly pendingTaskAutomationWriters = new Map<string, TaskAutomationWriters>();
  private readonly acceptedDocumentStates = new Map<string, Uint8Array>();
  private readonly acceptedProjectMeta = new Map<string, string>();
  private readonly acceptedProjectRoles = new Map<string, string | null>();
  private readonly acceptedProjectBoard = new Map<string, string>();
  private readonly acceptedProjectFields = new Map<string, string | null>();
  private readonly viewerFilters = new Map<string, ViewerFilterState>();
  private readonly filteredConnections = new WeakSet<object>();
  private destroyed = false;

  constructor(options: SyncGatewayOptions) {
    const { db, now, registry, persistence, materializer, notifications, path, allowedOrigins } =
      options;
    this.db = db;
    this.now = now ?? (() => new Date());
    this.authService = new AuthService({ db, now: this.now });
    this.registry = registry ?? new ConnectionRegistry();
    this.persistence = persistence ?? new SqliteSyncPersistence({ db, now: this.now });
    this.materializer = materializer ?? new SyncMaterializer({ db, now: this.now, notifications });
    this.path = path ?? "/sync";
    const configuredOrigins =
      allowedOrigins ?? parseAllowedOrigins(process.env.SYNC_ALLOWED_ORIGINS);
    this.allowedOrigins = configuredOrigins
      .map((entry) => normalizeOrigin(entry))
      .filter((origin): origin is string => origin !== null);
    this.wss = new WebSocketServer({ noServer: true });
    this.hocuspocus = new Hocuspocus({
      debounce: options.debounce ?? 2000,
      maxDebounce: options.maxDebounce ?? 10000,
      onAuthenticate: (payload: AuthenticatePayload) => this.authenticate(payload),
      connected: (payload: ConnectedPayload) => this.onConnected(payload),
      onLoadDocument: (payload: DocumentPayload) => this.loadDocument(payload),
      onChange: (payload: ChangePayload) => this.onChange(payload),
      onStoreDocument: (payload: DocumentPayload) => this.storeDocument(payload),
      beforeHandleMessage: (payload: BeforeHandleMessagePayload) =>
        this.beforeHandleMessage(payload),
      onDisconnect: (payload: DisconnectPayload) => this.unregisterConnection(payload),
      afterUnloadDocument: (payload: AfterUnloadDocumentPayload) =>
        this.afterUnloadDocument(payload),
    });
  }

  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const rawUrl = request.url ?? "/";
    let pathname: string;
    try {
      pathname = new URL(rawUrl, "http://localhost").pathname;
    } catch {
      socket.destroy();
      return;
    }
    const basePath = this.path.endsWith("/") ? this.path.slice(0, -1) : this.path;
    if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) {
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.hocuspocus.handleConnection(ws, request);
    });
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
    await this.flushPendingWrites();
    this.pendingWrites.clear();
    this.pendingCommentWriters.clear();
    this.pendingAssignmentWriters.clear();
    this.pendingTaskAutomationWriters.clear();
    this.acceptedDocumentStates.clear();
    this.acceptedProjectMeta.clear();
    this.acceptedProjectRoles.clear();
    this.acceptedProjectBoard.clear();
    this.acceptedProjectFields.clear();
    for (const filter of this.viewerFilters.values()) {
      filter.viewDoc.destroy();
    }
    this.viewerFilters.clear();
    this.registry.revokeAll();
    this.hocuspocus.closeConnections();
    for (const client of this.wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve, reject) => {
      this.wss.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    await this.hocuspocus.hooks("onDestroy", { instance: this.hocuspocus });
  }

  rebuildAll(options?: { readonly mirrorActorUserId?: string }): RebuildResult {
    return this.materializer.rebuildAll(options);
  }

  rebuildDocument(
    documentName: string,
    mirrorOptions?: { readonly mirrorActorUserId?: string } | string,
  ): MaterializeDocumentResult {
    return this.materializer.rebuildDocument(documentName, undefined, mirrorOptions);
  }

  materializeDocument(
    documentName: string,
    documentOrState: Y.Doc | Uint8Array,
    timestamp?: string,
  ): MaterializeDocumentResult {
    const result = this.materializer.materializeDocument(documentName, documentOrState, timestamp);
    if (result.applied) {
      this.applyRevocations(result.revocations);
    }
    return result;
  }

  refreshTaskPlace(documentName: string): boolean {
    if (this.destroyed) {
      return false;
    }
    const parsed = parseDocumentName(documentName);
    if (!parsed || parsed.kind !== "task") {
      return false;
    }
    const document = this.hocuspocus.documents.get(documentName);
    if (!document) {
      return false;
    }
    const changed = this.materializer.normalizeTaskPlaceId(parsed.id, document).changed;
    if (!changed) {
      return false;
    }
    if (!this.pendingWrites.has(documentName)) {
      this.acceptedDocumentStates.set(documentName, Y.encodeStateAsUpdate(document));
      return true;
    }
    const accepted = this.acceptedDocumentStates.get(documentName);
    if (accepted && accepted.length > 0) {
      const baseline = new Y.Doc();
      try {
        Y.applyUpdate(baseline, accepted);
        if (this.materializer.normalizeTaskPlaceId(parsed.id, baseline).changed) {
          this.acceptedDocumentStates.set(documentName, Y.encodeStateAsUpdate(baseline));
        }
      } catch {
        // ignore corrupted cached baseline
      } finally {
        baseline.destroy();
      }
    }
    return true;
  }

  private async authenticate(payload: AuthenticatePayload): Promise<SyncConnectionContext> {
    const resolved = resolveSessionToken(payload.token, payload.requestHeaders);
    if (!resolved) {
      throw new SyncAuthError("unauthorized");
    }
    if (resolved.source === "cookie") {
      const origin = parseOriginHeader(getHeader(payload.requestHeaders, "origin"));
      if (!origin) {
        throw new SyncAuthError("unauthorized");
      }
      const allowed =
        this.allowedOrigins.includes(origin) ||
        matchesRequestHost(origin, getHeader(payload.requestHeaders, "host"));
      if (!allowed) {
        throw new SyncAuthError("forbidden");
      }
    }
    const token = resolved.token;
    const user = this.authService.getUserBySessionToken(token);
    if (!user) {
      throw new SyncAuthError("unauthorized");
    }
    const sessionId = this.authService.getSessionIdByToken(token);
    if (!sessionId) {
      throw new SyncAuthError("unauthorized");
    }
    const access = resolveSyncDocumentAccess({
      db: this.db,
      userId: user.id,
      documentName: payload.documentName,
    });
    if (!access.allowed) {
      throw new SyncAuthError(access.reason);
    }
    if (payload.connectionConfig) {
      payload.connectionConfig.readOnly = access.readOnly;
    }
    return {
      syncConnectionId: randomUUID(),
      userId: user.id,
      sessionId,
      readOnly: access.readOnly,
      documentName: payload.documentName,
    };
  }

  private async onConnected(payload: ConnectedPayload): Promise<void> {
    const context = payload.context;
    if (
      !context ||
      !context.userId ||
      !context.sessionId ||
      context.syncRevoked ||
      isConnectionClosed(payload.connection)
    ) {
      this.closeConnection(payload.connection);
      return;
    }
    const userId = context.userId;
    const sessionId = context.sessionId;
    const existingId = context.syncConnectionId;
    const existingRecord = existingId ? this.registry.get(existingId) : undefined;
    if (context.syncRegistered && !existingRecord) {
      this.closeConnection(payload.connection);
      return;
    }
    if (
      existingRecord &&
      (existingRecord.documentName !== payload.documentName ||
        existingRecord.userId !== userId ||
        existingRecord.sessionId !== sessionId)
    ) {
      this.revokeAndClose(existingRecord.connectionId, payload.connection);
      return;
    }
    const session = this.authService.getActiveSessionById(sessionId);
    if (!session || session.user.id !== userId) {
      if (existingRecord) {
        this.revokeAndClose(existingRecord.connectionId, payload.connection);
      } else {
        this.closeConnection(payload.connection);
      }
      return;
    }
    const access = resolveSyncDocumentAccess({
      db: this.db,
      userId,
      documentName: payload.documentName,
    });
    if (!access.allowed) {
      if (existingRecord) {
        this.revokeAndClose(existingRecord.connectionId, payload.connection);
      } else {
        this.closeConnection(payload.connection);
      }
      return;
    }
    if (access.readOnly && payload.connection.readOnly !== true) {
      payload.connection.readOnly = true;
    }
    if (existingRecord) {
      if (!this.expiryTimers.has(existingRecord.connectionId)) {
        this.scheduleSessionExpiry(
          existingRecord.connectionId,
          sessionId,
          access.userId,
          session.expiresAt,
          payload.connection,
        );
      }
      return;
    }
    const connectionId = existingId ?? randomUUID();
    if (!this.registerConnection(connectionId, context, sessionId, access, payload.connection)) {
      this.closeConnection(payload.connection);
      return;
    }
    this.scheduleSessionExpiry(
      connectionId,
      sessionId,
      access.userId,
      session.expiresAt,
      payload.connection,
    );
  }

  private async loadDocument(payload: DocumentPayload): Promise<void> {
    let state: Uint8Array | null;
    try {
      state = await this.persistence.load(payload.documentName);
    } catch {
      return;
    }
    let loadedValidState = false;
    if (state && state.length > 0) {
      try {
        Y.applyUpdate(payload.document, state);
        loadedValidState = true;
      } catch {
        // corrupted stored state is ignored so the document still loads
      }
    }
    this.materializer.hydrateDocument(payload.documentName, payload.document, {
      syncFromReadModel: loadedValidState,
    });
    this.acceptedDocumentStates.set(payload.documentName, Y.encodeStateAsUpdate(payload.document));
    if (parseDocumentName(payload.documentName)?.kind === "project") {
      const snapshots = snapshotProjectDoc(payload.document);
      this.acceptedProjectMeta.set(payload.documentName, snapshots.meta);
      this.acceptedProjectRoles.set(payload.documentName, snapshots.roles);
      this.acceptedProjectBoard.set(payload.documentName, snapshots.board);
      this.acceptedProjectFields.set(payload.documentName, snapshots.fields);
    }
  }

  private async loadProjectSnapshots(documentName: string): Promise<ProjectSnapshots> {
    let state: Uint8Array | null;
    try {
      state = await this.persistence.load(documentName);
    } catch {
      return {
        meta: EMPTY_PROJECT_META_SNAPSHOT,
        roles: null,
        board: EMPTY_PROJECT_BOARD_SNAPSHOT,
        fields: null,
      };
    }
    if (!state || state.length === 0) {
      return {
        meta: EMPTY_PROJECT_META_SNAPSHOT,
        roles: null,
        board: EMPTY_PROJECT_BOARD_SNAPSHOT,
        fields: null,
      };
    }
    const temp = new Y.Doc();
    try {
      Y.applyUpdate(temp, state);
      return {
        meta: readProjectMetaSnapshot(temp),
        roles: readProjectRolesSnapshot(temp),
        board: readProjectBoardSnapshot(temp),
        fields: readProjectFieldsSnapshot(temp),
      };
    } catch {
      return {
        meta: EMPTY_PROJECT_META_SNAPSHOT,
        roles: null,
        board: EMPTY_PROJECT_BOARD_SNAPSHOT,
        fields: null,
      };
    } finally {
      temp.destroy();
    }
  }

  private async getAcceptedProjectSnapshots(documentName: string): Promise<ProjectSnapshots> {
    if (
      this.acceptedProjectMeta.has(documentName) &&
      this.acceptedProjectRoles.has(documentName) &&
      this.acceptedProjectBoard.has(documentName) &&
      this.acceptedProjectFields.has(documentName)
    ) {
      return {
        meta: this.acceptedProjectMeta.get(documentName) ?? EMPTY_PROJECT_META_SNAPSHOT,
        roles: this.acceptedProjectRoles.get(documentName) ?? null,
        board: this.acceptedProjectBoard.get(documentName) ?? EMPTY_PROJECT_BOARD_SNAPSHOT,
        fields: this.acceptedProjectFields.get(documentName) ?? null,
      };
    }
    return this.loadProjectSnapshots(documentName);
  }

  private async onChange(payload: ChangePayload): Promise<void> {
    if (this.destroyed) {
      return;
    }
    const context = payload.context;
    if (!context?.userId || context.readOnly === true) {
      return;
    }
    const access = this.getAuthorizedWriterAccess(payload.documentName, context);
    if (!access) {
      return;
    }
    if (access.kind === "project") {
      const prev = await this.getAcceptedProjectSnapshots(payload.documentName);
      if (this.destroyed) {
        return;
      }
      const current = snapshotProjectDoc(payload.document);
      const metaChanged = current.meta !== prev.meta;
      const rolesChanged = current.roles !== prev.roles;
      const boardChanged = current.board !== prev.board;
      const fieldsChanged = current.fields !== prev.fields;
      const existing = this.pendingWrites.get(payload.documentName);
      const metaWriter = metaChanged && access.canEditProject ? context : existing?.metaWriter;
      const roleWriter = rolesChanged && access.canManageRoles ? context : existing?.roleWriter;
      const boardWriter = boardChanged && access.canManageBoard ? context : existing?.boardWriter;
      const fieldWriter = fieldsChanged && access.canManageFields ? context : existing?.fieldWriter;
      const canKeepMeta =
        !metaChanged ||
        access.canEditProject ||
        (metaWriter !== undefined &&
          this.getAuthorizedWriterAccess(payload.documentName, metaWriter)?.canEditProject ===
            true);
      const canKeepRoles =
        !rolesChanged ||
        access.canManageRoles ||
        (roleWriter !== undefined &&
          this.getAuthorizedWriterAccess(payload.documentName, roleWriter)?.canManageRoles ===
            true);
      const canKeepBoard =
        !boardChanged ||
        access.canManageBoard ||
        (boardWriter !== undefined &&
          this.getAuthorizedWriterAccess(payload.documentName, boardWriter)?.canManageBoard ===
            true);
      const canKeepFields =
        !fieldsChanged ||
        access.canManageFields ||
        (fieldWriter !== undefined &&
          this.getAuthorizedWriterAccess(payload.documentName, fieldWriter)?.canManageFields ===
            true);
      if (!canKeepMeta || !canKeepRoles || !canKeepBoard || !canKeepFields) {
        return;
      }
      this.pendingWrites.set(payload.documentName, {
        context,
        metaWriter,
        roleWriter,
        boardWriter,
        fieldWriter,
      });
      return;
    }
    if (access.kind === "note") {
      const existing = this.pendingWrites.get(payload.documentName);
      const docProjectId = readNoteProjectId(payload.document);
      let prevProjectId: string | null | undefined = existing?.noteProjectId;
      if (!existing) {
        const row = this.db
          .prepare("SELECT project_id FROM notes WHERE id = ?")
          .get(access.documentId) as { project_id: string | null } | undefined;
        prevProjectId = row?.project_id;
      }
      const projectChangedInDoc = docProjectId !== undefined && docProjectId !== prevProjectId;
      if (projectChangedInDoc) {
        if (
          docProjectId !== null &&
          !canWriteNoteProject(this.db, access.userId, access.workspaceId, docProjectId)
        ) {
          return;
        }
        this.pendingWrites.set(payload.documentName, {
          context,
          noteProjectId: docProjectId,
          noteProjectWriter: context,
        });
      } else {
        this.pendingWrites.set(payload.documentName, {
          context,
          noteProjectId: existing?.noteProjectId ?? prevProjectId,
          noteProjectWriter: existing?.noteProjectWriter,
        });
      }
      return;
    }
    const existing = this.pendingWrites.get(payload.documentName);
    this.pendingWrites.set(payload.documentName, {
      context,
      ...(access.kind === "task"
        ? { taskWriters: [...(existing?.taskWriters ?? []), context] }
        : {}),
    });
  }

  private getAuthorizedWriterAccess(
    documentName: string,
    context: SyncConnectionContext,
  ): SyncDocumentAccessAllowed | null {
    if (!context.userId || context.readOnly === true) {
      return null;
    }
    const access = resolveSyncDocumentAccess({
      db: this.db,
      userId: context.userId,
      documentName,
    });
    return access.allowed && !access.readOnly ? access : null;
  }

  private async storeDocument(payload: DocumentPayload): Promise<void> {
    if (this.destroyed) {
      return;
    }
    const pending = this.pendingWrites.get(payload.documentName);
    if (!pending) {
      return;
    }
    await this.persistDocument(payload.documentName, payload.document, pending);
    if (this.pendingWrites.get(payload.documentName) === pending) {
      this.clearPendingWrite(payload.documentName, pending);
    } else if (!this.destroyed) {
      await this.storeDocument(payload);
    }
  }

  private clearPendingWrite(documentName: string, pending: PendingWrite): void {
    if (this.pendingWrites.get(documentName) === pending) {
      this.pendingWrites.delete(documentName);
      this.pendingCommentWriters.delete(documentName);
      this.pendingAssignmentWriters.delete(documentName);
      this.pendingTaskAutomationWriters.delete(documentName);
    }
  }

  private toCommentActor(access: SyncDocumentAccessAllowed): TaskCommentActor {
    return {
      userId: access.userId,
      canComment: access.canComment,
      canModerateComments: access.canModerateComments,
    };
  }

  private applyRevocations(revocations: MaterializeRevocations | undefined): void {
    if (!revocations) {
      return;
    }
    if (revocations.projectArchived) {
      this.registry.revokeProject(revocations.projectArchived);
    }
    for (const entry of revocations.projectRoleUsers ?? []) {
      this.registry.revokeUserInProject(entry.projectId, entry.userId);
    }
    for (const entry of revocations.taskUnassignedUsers ?? []) {
      this.registry.revokeUserOnTask(entry.taskId, entry.userId);
    }
    for (const taskId of revocations.taskTransferred ?? []) {
      this.registry.revokeTask(taskId);
    }
    if (revocations.noteProjectChanged) {
      this.registry.revokeNote(revocations.noteProjectChanged);
    }
    if (revocations.noteArchived) {
      this.registry.revokeNote(revocations.noteArchived);
    }
  }

  private async propagateMirrorPeerDocuments(
    peerTaskIds: readonly string[] | undefined,
  ): Promise<void> {
    if (!peerTaskIds || peerTaskIds.length === 0 || this.destroyed) {
      return;
    }
    for (const peerTaskId of peerTaskIds) {
      if (this.destroyed) {
        return;
      }
      const peerDocName = `task:${peerTaskId}`;
      const peerDoc = this.hocuspocus.documents.get(peerDocName);
      if (!peerDoc) {
        continue;
      }
      if (!this.pendingWrites.has(peerDocName)) {
        const hydrated = this.materializer.hydrateDocument(peerDocName, peerDoc, {
          syncFromReadModel: true,
        });
        if (!hydrated) {
          continue;
        }
        const nextState = Y.encodeStateAsUpdate(peerDoc);
        this.acceptedDocumentStates.set(peerDocName, nextState);
        await this.persistence.save(peerDocName, nextState);
        continue;
      }
      const savedState = await this.persistence.load(peerDocName);
      if (this.destroyed) {
        return;
      }
      const livePeerDoc = this.hocuspocus.documents.get(peerDocName);
      if (!livePeerDoc || !savedState || savedState.length === 0) {
        continue;
      }
      try {
        Y.applyUpdate(livePeerDoc, savedState, "hydrate");
        this.acceptedDocumentStates.set(peerDocName, savedState);
      } catch {
        // ignore corrupted snapshot; next storeDocument will reconcile
      }
    }
  }

  private async getBaselineDoc(documentName: string): Promise<Y.Doc | null> {
    let state: Uint8Array | null = this.acceptedDocumentStates.get(documentName) ?? null;
    if (!state) {
      try {
        state = await this.persistence.load(documentName);
      } catch {
        return null;
      }
    }
    if (!state || state.length === 0) {
      return null;
    }
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      return doc;
    } catch {
      doc.destroy();
      return null;
    }
  }

  private async persistDocument(
    documentName: string,
    document: Y.Doc,
    pending: PendingWrite,
  ): Promise<void> {
    const access = this.getAuthorizedWriterAccess(documentName, pending.context);
    if (!access) {
      this.clearPendingWrite(documentName, pending);
      return;
    }
    const taskWriterIds: string[] = [];
    if (access.kind === "task") {
      for (const writer of pending.taskWriters ?? [pending.context]) {
        const writerAccess = this.getAuthorizedWriterAccess(documentName, writer);
        if (!writerAccess) {
          this.clearPendingWrite(documentName, pending);
          return;
        }
        taskWriterIds.push(writerAccess.userId);
      }
    }
    let allowMetaChanges: boolean | undefined;
    let allowRoleChanges: boolean | undefined;
    let allowBoardChanges: boolean | undefined;
    let allowFieldChanges: boolean | undefined;
    if (access.kind === "project") {
      const prev = await this.getAcceptedProjectSnapshots(documentName);
      const currentProjectSnapshots = snapshotProjectDoc(document);
      const metaChanged = currentProjectSnapshots.meta !== prev.meta;
      const rolesChanged = currentProjectSnapshots.roles !== prev.roles;
      const boardChanged = currentProjectSnapshots.board !== prev.board;
      const fieldsChanged = currentProjectSnapshots.fields !== prev.fields;
      const canEditProject =
        pending.metaWriter !== undefined
          ? this.getAuthorizedWriterAccess(documentName, pending.metaWriter)?.canEditProject ===
            true
          : access.canEditProject;
      const canManageRoles =
        pending.roleWriter !== undefined
          ? this.getAuthorizedWriterAccess(documentName, pending.roleWriter)?.canManageRoles ===
            true
          : access.canManageRoles;
      const canManageBoard =
        pending.boardWriter !== undefined
          ? this.getAuthorizedWriterAccess(documentName, pending.boardWriter)?.canManageBoard ===
            true
          : access.canManageBoard;
      const canManageFields =
        pending.fieldWriter !== undefined
          ? this.getAuthorizedWriterAccess(documentName, pending.fieldWriter)?.canManageFields ===
            true
          : access.canManageFields;
      if (
        (metaChanged && !canEditProject) ||
        (rolesChanged && !canManageRoles) ||
        (boardChanged && !canManageBoard) ||
        (fieldsChanged && !canManageFields)
      ) {
        this.pendingWrites.delete(documentName);
        return;
      }
      allowMetaChanges = canEditProject;
      allowRoleChanges = canManageRoles;
      allowBoardChanges = canManageBoard;
      allowFieldChanges = canManageFields;
    }

    const baselineDoc = await this.getBaselineDoc(documentName);
    const mergedDoc = new Y.Doc();
    try {
      const currentState = Y.encodeStateAsUpdate(document);
      if (currentState.length > 0) {
        Y.applyUpdate(mergedDoc, currentState);
      }

      let commentWriters: Map<string, TaskCommentActor> | undefined;
      let deletableCommentIds: Set<string> | undefined;
      if (access.kind === "task") {
        const emptyBase = baselineDoc ? null : new Y.Doc();
        try {
          const baseSnap = readTaskCommentsSnapshot(baselineDoc ?? (emptyBase as Y.Doc));
          deletableCommentIds = baseSnap.valid ? new Set(baseSnap.byId.keys()) : new Set();
          const diff = diffTaskComments(baselineDoc ?? (emptyBase as Y.Doc), mergedDoc);
          if (!diff.ok) {
            this.clearPendingWrite(documentName, pending);
            return;
          }
          if (diff.transitions.length > 0) {
            const recorded = this.pendingCommentWriters.get(documentName);
            commentWriters = new Map<string, TaskCommentActor>();
            for (const transition of diff.transitions) {
              const writerCtx = recorded?.get(transition.id) ?? pending.context;
              const writerAccess = this.getAuthorizedWriterAccess(documentName, writerCtx);
              if (!writerAccess) {
                this.clearPendingWrite(documentName, pending);
                return;
              }
              const actor = this.toCommentActor(writerAccess);
              if (transition.kind === "insert") {
                if (!actor.canComment || transition.after.authorId !== actor.userId) {
                  this.clearPendingWrite(documentName, pending);
                  return;
                }
              } else if (transition.kind === "update") {
                if (
                  transition.after.authorId !== transition.before.authorId ||
                  !actor.canComment ||
                  transition.before.authorId !== actor.userId
                ) {
                  this.clearPendingWrite(documentName, pending);
                  return;
                }
              } else if (
                !actor.canComment ||
                (transition.before.authorId !== actor.userId && !actor.canModerateComments)
              ) {
                this.clearPendingWrite(documentName, pending);
                return;
              }
              commentWriters.set(transition.id, actor);
            }
          }
        } finally {
          emptyBase?.destroy();
        }
      }

      const restMerge: MergeRestChangesResult = baselineDoc
        ? this.materializer.mergeRestChangesIntoDoc(documentName, baselineDoc, document, mergedDoc)
        : access.kind === "task"
          ? {
              restApplied: this.materializer.mergeRestCommentsIntoDoc(
                access.documentId,
                null,
                document,
                mergedDoc,
              ),
            }
          : { restApplied: false };

      let taskFieldsNormalized = false;
      let taskFieldValuesNormalized = false;
      let noteFieldsNormalized = false;
      let projectFieldSettingsNormalized = false;
      let projectBackgroundNormalized = false;
      if (access.kind === "task") {
        const normalized = this.materializer.normalizeTaskImmutableFields(
          access.documentId,
          mergedDoc,
        );
        if (!normalized.valid) {
          this.clearPendingWrite(documentName, pending);
          return;
        }
        const locationNormalized = this.materializer.normalizeTaskLocationFields(
          access.documentId,
          mergedDoc,
        ).changed;
        const colorNormalized = this.materializer.normalizeTaskColor(
          access.documentId,
          mergedDoc,
        ).changed;
        const pinnedNormalized = this.materializer.normalizeTaskPinned(
          access.documentId,
          mergedDoc,
        ).changed;
        const mirrorNormalized = this.materializer.normalizeTaskMirrorOfTaskId(
          access.documentId,
          mergedDoc,
        ).changed;
        taskFieldsNormalized =
          normalized.changed ||
          locationNormalized ||
          colorNormalized ||
          pinnedNormalized ||
          mirrorNormalized;
        taskFieldValuesNormalized = this.materializer.normalizeTaskFieldValues(
          access.documentId,
          mergedDoc,
        ).changed;
      } else if (access.kind === "note") {
        const normalized = this.materializer.normalizeNoteImmutableFields(
          access.documentId,
          mergedDoc,
        );
        if (!normalized.valid) {
          this.clearPendingWrite(documentName, pending);
          return;
        }
        if (!isNoteContentValid(mergedDoc)) {
          this.clearPendingWrite(documentName, pending);
          return;
        }
        noteFieldsNormalized = normalized.changed;
      } else if (access.kind === "project") {
        projectFieldSettingsNormalized = this.materializer.normalizeProjectFieldSettings(
          access.documentId,
          mergedDoc,
        ).changed;
        projectBackgroundNormalized = this.materializer.normalizeProjectBackground(
          access.documentId,
          mergedDoc,
        ).changed;
      }

      let noteActorId: string | undefined;
      if (access.kind === "note") {
        if (pending.noteProjectWriter !== undefined) {
          const projectWriterAccess = this.getAuthorizedWriterAccess(
            documentName,
            pending.noteProjectWriter,
          );
          if (!projectWriterAccess) {
            this.clearPendingWrite(documentName, pending);
            return;
          }
          const targetProjectId = readNoteProjectId(mergedDoc);
          const dbRow = this.db
            .prepare("SELECT project_id FROM notes WHERE id = ?")
            .get(access.documentId) as { project_id: string | null } | undefined;
          if (
            targetProjectId !== undefined &&
            targetProjectId !== null &&
            targetProjectId !== dbRow?.project_id &&
            !canWriteNoteProject(
              this.db,
              projectWriterAccess.userId,
              projectWriterAccess.workspaceId,
              targetProjectId,
            )
          ) {
            this.clearPendingWrite(documentName, pending);
            return;
          }
          noteActorId = projectWriterAccess.userId;
        } else {
          noteActorId = access.userId;
        }
      }

      let assignmentWriters: Map<string, string | null> | undefined;
      let automationActorId = access.userId;
      if (access.kind === "task") {
        const recordedAssignments = this.pendingAssignmentWriters.get(documentName);
        if (recordedAssignments && recordedAssignments.size > 0) {
          assignmentWriters = new Map<string, string | null>();
          for (const [assignedUserId, writerCtx] of recordedAssignments) {
            if (writerCtx.userId) {
              assignmentWriters.set(assignedUserId, writerCtx.userId);
            }
          }
        }
        const automationWriters = this.pendingTaskAutomationWriters.get(documentName);
        if (automationWriters?.columnWriter || automationWriters?.completedWriter) {
          const mergedTrigger = readTaskAutomationTriggerFields(mergedDoc);
          let prevColumnId: string | null;
          let prevCompletedAt: string | null;
          if (baselineDoc) {
            const baselineTrigger = readTaskAutomationTriggerFields(baselineDoc);
            prevColumnId = baselineTrigger.columnId;
            prevCompletedAt = baselineTrigger.completedAt;
          } else {
            const taskRow = this.db
              .prepare("SELECT column_id, completed_at FROM tasks WHERE id = ?")
              .get(access.documentId) as
              { column_id: string | null; completed_at: string | null } | undefined;
            prevColumnId = taskRow?.column_id ?? null;
            prevCompletedAt = taskRow?.completed_at ?? null;
          }
          const columnChanged = mergedTrigger.columnId !== prevColumnId;
          const completedChanged = mergedTrigger.completedAt !== prevCompletedAt;
          const triggerWriter = columnChanged
            ? automationWriters.columnWriter
            : completedChanged
              ? automationWriters.completedWriter
              : undefined;
          if (triggerWriter) {
            const triggerAccess = this.getAuthorizedWriterAccess(documentName, triggerWriter);
            if (triggerAccess) {
              automationActorId = triggerAccess.userId;
            }
          }
        }
      }

      const update = Y.encodeStateAsUpdate(mergedDoc);
      const timestamp = this.now().toISOString();
      const applyOptions: ApplyDocumentOptions | undefined =
        access.kind === "project"
          ? {
              allowMetaChanges,
              allowRoleChanges,
              allowBoardChanges,
              allowFieldChanges,
              syncProjectColumns: restMerge.skipProjectColumns !== true,
              syncProjectRoles: restMerge.skipProjectRoles !== true,
              syncProjectFieldSettings: restMerge.skipProjectFieldSettings !== true,
            }
          : access.kind === "task"
            ? {
                commentActor: this.toCommentActor(access),
                commentWriters,
                assignmentWriters,
                deletableCommentIds,
                automationActorId,
                mirrorActorUserId: access.userId,
                mirrorActorUserIds: taskWriterIds,
                automationTransitionId: `yjs:${syncStateChecksum(update)}`,
              }
            : access.kind === "note"
              ? { noteActorId }
              : undefined;

      const materialized: { result?: MaterializeDocumentResult } = {};
      let automationChanged = false;
      let taskServerOriginSynced = false;
      let noteSynced = false;
      if (this.persistence instanceof SqliteSyncPersistence) {
        try {
          this.persistence.saveWithCallback(documentName, update, () => {
            const result = this.materializer.applyDocument(
              documentName,
              mergedDoc,
              timestamp,
              applyOptions,
            );
            if (!result.applied) {
              throw new SyncMaterializationError(result.reason ?? "materialization_failed");
            }
            materialized.result = result;
            if (result.automationsApplied) {
              this.materializer.hydrateDocument(documentName, mergedDoc, {
                syncFromReadModel: true,
              });
              automationChanged = true;
              return Y.encodeStateAsUpdate(mergedDoc);
            }
            if (access.kind === "task") {
              if (
                this.materializer.syncTaskServerOriginFromReadModel(access.documentId, mergedDoc)
              ) {
                taskServerOriginSynced = true;
                return Y.encodeStateAsUpdate(mergedDoc);
              }
            }
            if (access.kind === "note") {
              this.materializer.hydrateDocument(documentName, mergedDoc, {
                syncFromReadModel: true,
              });
              noteSynced = true;
              return Y.encodeStateAsUpdate(mergedDoc);
            }
            return undefined;
          });
        } catch (error) {
          if (error instanceof SyncMaterializationError) {
            this.clearPendingWrite(documentName, pending);
            return;
          }
          throw error;
        }
      } else {
        const result = this.materializer.materializeDocument(
          documentName,
          mergedDoc,
          timestamp,
          applyOptions,
        );
        if (!result.applied) {
          this.clearPendingWrite(documentName, pending);
          return;
        }
        if (result.automationsApplied) {
          this.materializer.hydrateDocument(documentName, mergedDoc, {
            syncFromReadModel: true,
          });
          automationChanged = true;
        } else if (access.kind === "task") {
          if (this.materializer.syncTaskServerOriginFromReadModel(access.documentId, mergedDoc)) {
            taskServerOriginSynced = true;
          }
        }
        if (access.kind === "note") {
          this.materializer.hydrateDocument(documentName, mergedDoc, {
            syncFromReadModel: true,
          });
          noteSynced = true;
        }
        const savedUpdate = Y.encodeStateAsUpdate(mergedDoc);
        await this.persistence.save(documentName, savedUpdate);
        materialized.result = result;
      }

      this.applyRevocations(materialized.result?.revocations);

      if (
        restMerge.restApplied ||
        taskFieldsNormalized ||
        taskFieldValuesNormalized ||
        noteFieldsNormalized ||
        noteSynced ||
        projectFieldSettingsNormalized ||
        projectBackgroundNormalized ||
        automationChanged ||
        taskServerOriginSynced
      ) {
        const diffUpdate = Y.encodeStateAsUpdate(mergedDoc, Y.encodeStateVector(document));
        if (diffUpdate.byteLength > 0) {
          Y.applyUpdate(document, diffUpdate, "hydrate");
        }
      }
      this.acceptedDocumentStates.set(documentName, Y.encodeStateAsUpdate(mergedDoc));
      if (access.kind === "project") {
        const mergedSnapshots = snapshotProjectDoc(mergedDoc);
        this.acceptedProjectMeta.set(documentName, mergedSnapshots.meta);
        this.acceptedProjectRoles.set(documentName, mergedSnapshots.roles);
        this.acceptedProjectBoard.set(documentName, mergedSnapshots.board);
        this.acceptedProjectFields.set(documentName, mergedSnapshots.fields);
      }
      await this.propagateMirrorPeerDocuments(materialized.result?.syncedMirrorTaskIds);
    } finally {
      baselineDoc?.destroy();
      mergedDoc.destroy();
    }
  }

  private async flushPendingWrites(): Promise<void> {
    const entries = [...this.pendingWrites.entries()];
    await Promise.allSettled(
      entries.map(async ([documentName, pending]) => {
        const document = this.hocuspocus.documents.get(documentName);
        if (!document) {
          return;
        }
        await this.persistDocument(documentName, document, pending);
      }),
    );
  }

  private enforceProjectWritePermissions(
    payload: BeforeHandleMessagePayload,
    access: SyncDocumentAccessAllowed,
  ): void {
    if (access.kind !== "project" || access.readOnly) {
      return;
    }
    if (
      access.canEditProject &&
      access.canManageRoles &&
      access.canManageBoard &&
      access.canManageFields
    ) {
      return;
    }
    if (!(payload.update instanceof Uint8Array) || !payload.document) {
      return;
    }
    let incomingUpdate: Uint8Array | null;
    try {
      incomingUpdate = extractIncomingYjsUpdate(payload.update, payload.documentName);
    } catch {
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("forbidden");
    }
    if (incomingUpdate === null) {
      return;
    }
    const currentState = Y.encodeStateAsUpdate(payload.document);
    const beforeDoc = new Y.Doc();
    const afterDoc = new Y.Doc();
    try {
      if (currentState.length > 0) {
        Y.applyUpdate(beforeDoc, currentState);
        Y.applyUpdate(afterDoc, currentState);
      }
      try {
        Y.applyUpdate(afterDoc, incomingUpdate);
      } catch {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (
        !access.canManageRoles &&
        readProjectRolesSnapshot(beforeDoc) !== readProjectRolesSnapshot(afterDoc)
      ) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (
        !access.canManageBoard &&
        readProjectBoardSnapshot(beforeDoc) !== readProjectBoardSnapshot(afterDoc)
      ) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (
        !access.canManageFields &&
        readProjectFieldsSnapshot(beforeDoc) !== readProjectFieldsSnapshot(afterDoc)
      ) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (
        !access.canEditProject &&
        readProjectMetaSnapshot(beforeDoc) !== readProjectMetaSnapshot(afterDoc)
      ) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
    } finally {
      beforeDoc.destroy();
      afterDoc.destroy();
    }
  }

  private enforceTaskImmutableFields(
    payload: BeforeHandleMessagePayload,
    access: SyncDocumentAccessAllowed,
  ): void {
    if (access.kind !== "task" || access.readOnly) {
      return;
    }
    if (!(payload.update instanceof Uint8Array) || !payload.document) {
      return;
    }
    let incomingUpdate: Uint8Array | null;
    try {
      incomingUpdate = extractIncomingYjsUpdate(payload.update, payload.documentName);
    } catch {
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("forbidden");
    }
    if (incomingUpdate === null) {
      return;
    }
    const expected = this.materializer.readTaskImmutableFields(access.documentId);
    if (!expected) {
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("document_not_found");
    }
    const currentState = Y.encodeStateAsUpdate(payload.document);
    const beforeDoc = new Y.Doc();
    const afterDoc = new Y.Doc();
    try {
      if (currentState.length > 0) {
        Y.applyUpdate(beforeDoc, currentState);
        Y.applyUpdate(afterDoc, currentState);
      }
      try {
        Y.applyUpdate(afterDoc, incomingUpdate);
      } catch {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (!isTaskImmutableFieldsTransitionAllowed(beforeDoc, afterDoc, expected)) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
    } finally {
      beforeDoc.destroy();
      afterDoc.destroy();
    }
  }

  private enforceTaskCommentPermissions(
    payload: BeforeHandleMessagePayload,
    access: SyncDocumentAccessAllowed,
  ): void {
    if (access.kind !== "task" || access.readOnly) {
      return;
    }
    if (!(payload.update instanceof Uint8Array) || !payload.document) {
      return;
    }
    let incomingUpdate: Uint8Array | null;
    try {
      incomingUpdate = extractIncomingYjsUpdate(payload.update, payload.documentName);
    } catch {
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("forbidden");
    }
    if (incomingUpdate === null) {
      return;
    }
    const currentState = Y.encodeStateAsUpdate(payload.document);
    const beforeDoc = new Y.Doc();
    const afterDoc = new Y.Doc();
    try {
      if (currentState.length > 0) {
        Y.applyUpdate(beforeDoc, currentState);
        Y.applyUpdate(afterDoc, currentState);
      }
      try {
        Y.applyUpdate(afterDoc, incomingUpdate);
      } catch {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      const actor = this.toCommentActor(access);
      if (!isTaskCommentTransitionAllowed(beforeDoc, afterDoc, actor)) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      const diff = diffTaskComments(beforeDoc, afterDoc);
      if (diff.ok && diff.transitions.length > 0 && payload.context) {
        let map = this.pendingCommentWriters.get(payload.documentName);
        if (!map) {
          map = new Map<string, SyncConnectionContext>();
          this.pendingCommentWriters.set(payload.documentName, map);
        }
        for (const transition of diff.transitions) {
          map.set(transition.id, payload.context);
        }
      }
    } finally {
      beforeDoc.destroy();
      afterDoc.destroy();
    }
  }

  private recordTaskAssignmentWriters(
    payload: BeforeHandleMessagePayload,
    access: SyncDocumentAccessAllowed,
  ): void {
    if (access.kind !== "task" || access.readOnly || !payload.context) {
      return;
    }
    if (!(payload.update instanceof Uint8Array) || !payload.document) {
      return;
    }
    let incomingUpdate: Uint8Array | null;
    try {
      incomingUpdate = extractIncomingYjsUpdate(payload.update, payload.documentName);
    } catch {
      return;
    }
    if (incomingUpdate === null) {
      return;
    }
    const currentState = Y.encodeStateAsUpdate(payload.document);
    const beforeDoc = new Y.Doc();
    const afterDoc = new Y.Doc();
    try {
      if (currentState.length > 0) {
        Y.applyUpdate(beforeDoc, currentState);
        Y.applyUpdate(afterDoc, currentState);
      }
      try {
        Y.applyUpdate(afterDoc, incomingUpdate);
      } catch {
        return;
      }
      const assignmentDiff = diffTaskAssignedUsers(beforeDoc, afterDoc);
      if (assignmentDiff.added.length > 0 || assignmentDiff.removed.length > 0) {
        let map = this.pendingAssignmentWriters.get(payload.documentName);
        if (!map && assignmentDiff.added.length > 0) {
          map = new Map<string, SyncConnectionContext>();
          this.pendingAssignmentWriters.set(payload.documentName, map);
        }
        if (map) {
          for (const userId of assignmentDiff.removed) {
            map.delete(userId);
          }
          for (const userId of assignmentDiff.added) {
            if (!map.has(userId)) {
              map.set(userId, payload.context);
            }
          }
          if (map.size === 0) {
            this.pendingAssignmentWriters.delete(payload.documentName);
          }
        }
      }
      const beforeTrigger = readTaskAutomationTriggerFields(beforeDoc);
      const afterTrigger = readTaskAutomationTriggerFields(afterDoc);
      const columnChanged = beforeTrigger.columnId !== afterTrigger.columnId;
      const completedChanged = beforeTrigger.completedAt !== afterTrigger.completedAt;
      if (columnChanged || completedChanged) {
        let writers = this.pendingTaskAutomationWriters.get(payload.documentName);
        if (!writers) {
          writers = {};
          this.pendingTaskAutomationWriters.set(payload.documentName, writers);
        }
        if (columnChanged) {
          writers.columnWriter = payload.context;
        }
        if (completedChanged) {
          writers.completedWriter = payload.context;
        }
      }
    } finally {
      beforeDoc.destroy();
      afterDoc.destroy();
    }
  }

  private enforceMirrorContentPermissions(
    payload: BeforeHandleMessagePayload,
    access: SyncDocumentAccessAllowed,
  ): void {
    if (
      access.kind !== "task" ||
      access.readOnly ||
      !payload.document ||
      !(payload.update instanceof Uint8Array) ||
      this.materializer.canEditMirrorGroup(access.documentId, access.userId)
    ) {
      return;
    }
    const update = extractIncomingYjsUpdate(payload.update, payload.documentName);
    if (update === null) {
      return;
    }
    const after = new Y.Doc();
    try {
      Y.applyUpdate(after, Y.encodeStateAsUpdate(payload.document));
      Y.applyUpdate(after, update);
      const snapshot = (doc: Y.Doc): string => {
        const fields = doc.share.has("fields") ? doc.getMap("fields") : null;
        const keys = [
          "title",
          "description",
          "priority",
          "dueDate",
          "due_date",
          "dueTime",
          "due_time",
          "color",
          "responsible",
          "responsibleUserId",
          "responsible_user_id",
        ];
        return JSON.stringify([
          keys.map((key) => fields?.get(key)),
          doc.share.has("assignees") ? doc.getArray("assignees").toJSON() : undefined,
          doc.share.has("tagIds") ? doc.getArray("tagIds").toJSON() : undefined,
          doc.share.has("tags") ? doc.getArray("tags").toJSON() : undefined,
          doc.share.has("fieldValues") ? doc.getMap("fieldValues").toJSON() : undefined,
        ]);
      };
      if (snapshot(payload.document) !== snapshot(after)) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
    } finally {
      after.destroy();
    }
  }

  private enforceNoteImmutableFields(
    payload: BeforeHandleMessagePayload,
    access: SyncDocumentAccessAllowed,
  ): void {
    if (access.kind !== "note" || access.readOnly) {
      return;
    }
    if (!(payload.update instanceof Uint8Array) || !payload.document) {
      return;
    }
    let incomingUpdate: Uint8Array | null;
    try {
      incomingUpdate = extractIncomingYjsUpdate(payload.update, payload.documentName);
    } catch {
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("forbidden");
    }
    if (incomingUpdate === null) {
      return;
    }
    const expected = this.materializer.readNoteImmutableFields(access.documentId);
    if (!expected) {
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("document_not_found");
    }
    let pendingDoc = this.pendingNoteValidationDocs.get(payload.documentName);
    if (!pendingDoc) {
      pendingDoc = new Y.Doc();
      const state = Y.encodeStateAsUpdate(payload.document);
      if (state.length > 0) {
        Y.applyUpdate(pendingDoc, state);
      }
      this.pendingNoteValidationDocs.set(payload.documentName, pendingDoc);
    }
    const currentState = Y.encodeStateAsUpdate(pendingDoc);
    const beforeDoc = new Y.Doc();
    const afterDoc = new Y.Doc();
    try {
      if (currentState.length > 0) {
        Y.applyUpdate(beforeDoc, currentState);
        Y.applyUpdate(afterDoc, currentState);
      }
      try {
        Y.applyUpdate(afterDoc, incomingUpdate);
      } catch {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (!isNoteImmutableFieldsTransitionAllowed(beforeDoc, afterDoc, expected)) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      if (!isNoteContentTransitionAllowed(beforeDoc, afterDoc)) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("forbidden");
      }
      const targetProjectIds = getChangedNoteProjectTargets(beforeDoc, afterDoc);
      for (const targetProjectId of targetProjectIds) {
        if (!canWriteNoteProject(this.db, access.userId, access.workspaceId, targetProjectId)) {
          if (payload.connection) {
            this.closeConnection(payload.connection);
          }
          throw new SyncAuthError("forbidden");
        }
      }
      Y.applyUpdate(pendingDoc, incomingUpdate);
    } finally {
      beforeDoc.destroy();
      afterDoc.destroy();
    }
  }

  private async beforeHandleMessage(payload: BeforeHandleMessagePayload): Promise<void> {
    const context = payload.context;
    const existingId = context?.syncConnectionId;
    const record = existingId ? this.registry.get(existingId) : undefined;
    if (!record) {
      if (
        !context ||
        !context.userId ||
        !context.sessionId ||
        context.syncRegistered ||
        context.syncRevoked ||
        !payload.connection ||
        isConnectionClosed(payload.connection)
      ) {
        if (payload.connection) {
          this.closeConnection(payload.connection);
        }
        throw new SyncAuthError("unauthorized");
      }
      const session = this.authService.getActiveSessionById(context.sessionId);
      if (!session || session.user.id !== context.userId) {
        this.closeConnection(payload.connection);
        throw new SyncAuthError("unauthorized");
      }
      const access = resolveSyncDocumentAccess({
        db: this.db,
        userId: context.userId,
        documentName: payload.documentName,
      });
      if (!access.allowed) {
        this.closeConnection(payload.connection);
        throw new SyncAuthError(access.reason);
      }
      if (access.readOnly && payload.connection.readOnly !== true) {
        payload.connection.readOnly = true;
      }
      const connectionId = existingId ?? randomUUID();
      if (
        !this.registerConnection(
          connectionId,
          context,
          context.sessionId,
          access,
          payload.connection,
        )
      ) {
        this.closeConnection(payload.connection);
        throw new SyncAuthError("unauthorized");
      }
      this.scheduleSessionExpiry(
        connectionId,
        context.sessionId,
        access.userId,
        session.expiresAt,
        payload.connection,
      );
      if (!this.registry.get(connectionId)) {
        throw new SyncAuthError("unauthorized");
      }
      this.enforceProjectWritePermissions(payload, access);
      this.enforceTaskImmutableFields(payload, access);
      this.enforceMirrorContentPermissions(payload, access);
      this.enforceTaskCommentPermissions(payload, access);
      this.recordTaskAssignmentWriters(payload, access);
      this.enforceNoteImmutableFields(payload, access);
      return;
    }
    if (
      record.documentName !== payload.documentName ||
      (context?.userId && record.userId !== context.userId) ||
      (context?.sessionId && record.sessionId !== context.sessionId)
    ) {
      this.registry.revokeConnection(record.connectionId);
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("unauthorized");
    }
    const activeUser = this.authService.getActiveUserBySessionId(record.sessionId);
    if (!activeUser || activeUser.id !== record.userId) {
      this.registry.revokeConnection(record.connectionId);
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError("unauthorized");
    }
    const access = resolveSyncDocumentAccess({
      db: this.db,
      userId: record.userId,
      documentName: payload.documentName,
    });
    if (!access.allowed) {
      this.registry.revokeConnection(record.connectionId);
      if (payload.connection) {
        this.closeConnection(payload.connection);
      }
      throw new SyncAuthError(access.reason);
    }
    if (access.readOnly && payload.connection && payload.connection.readOnly !== true) {
      payload.connection.readOnly = true;
    }
    this.enforceProjectWritePermissions(payload, access);
    this.enforceTaskImmutableFields(payload, access);
    this.enforceMirrorContentPermissions(payload, access);
    this.enforceTaskCommentPermissions(payload, access);
    this.recordTaskAssignmentWriters(payload, access);
    this.enforceNoteImmutableFields(payload, access);
  }

  private clearDocumentCaches(documentName: string): void {
    this.pendingNoteValidationDocs.get(documentName)?.destroy();
    this.pendingNoteValidationDocs.delete(documentName);
    this.pendingWrites.delete(documentName);
    this.pendingCommentWriters.delete(documentName);
    this.pendingAssignmentWriters.delete(documentName);
    this.pendingTaskAutomationWriters.delete(documentName);
    this.acceptedDocumentStates.delete(documentName);
    this.acceptedProjectMeta.delete(documentName);
    this.acceptedProjectRoles.delete(documentName);
    this.acceptedProjectBoard.delete(documentName);
    this.acceptedProjectFields.delete(documentName);
  }

  private async afterUnloadDocument(payload: AfterUnloadDocumentPayload): Promise<void> {
    if (this.hocuspocus.documents.has(payload.documentName)) {
      return;
    }
    this.clearDocumentCaches(payload.documentName);
  }

  private async unregisterConnection(payload: DisconnectPayload): Promise<void> {
    if (payload.context) {
      payload.context.syncRevoked = true;
    }
    const connectionId = payload.context?.syncConnectionId;
    if (!connectionId) {
      return;
    }
    this.clearExpiryTimer(connectionId);
    const filter = this.viewerFilters.get(connectionId);
    if (filter) {
      filter.viewDoc.destroy();
      this.viewerFilters.delete(connectionId);
    }
    this.registry.unregister(connectionId);
  }

  private registerConnection(
    connectionId: string,
    context: SyncConnectionContext,
    sessionId: string,
    access: Extract<ReturnType<typeof resolveSyncDocumentAccess>, { allowed: true }>,
    connection: SyncConnectionLike,
  ): boolean {
    if (context.syncRevoked || isConnectionClosed(connection)) {
      return false;
    }
    context.syncConnectionId = connectionId;
    context.syncRegistered = true;
    this.installTaskViewerFilter(connectionId, connection, context, access.documentName);
    this.registry.register({
      connectionId,
      userId: access.userId,
      sessionId,
      documentName: access.documentName,
      kind: access.kind,
      documentId: access.documentId,
      workspaceId: access.workspaceId,
      projectId: access.projectId,
      projectIds: access.projectIds,
      close: () => {
        context.syncRevoked = true;
        this.clearExpiryTimer(connectionId);
        this.closeConnection(connection);
      },
    });
    return true;
  }

  private installTaskViewerFilter(
    connectionId: string,
    connection: SyncConnectionLike,
    context: SyncConnectionContext,
    documentName: string,
  ): void {
    const parsed = parseDocumentName(documentName);
    const send = connection.send;
    if (
      !parsed ||
      parsed.kind !== "task" ||
      !context.userId ||
      typeof send !== "function" ||
      !connection.document ||
      this.filteredConnections.has(connection)
    ) {
      return;
    }
    this.filteredConnections.add(connection);
    const viewDoc = new Y.Doc();
    const emptyVector = Y.encodeStateVector(viewDoc);
    const filter: ViewerFilterState = {
      viewDoc,
      rawVector: emptyVector,
      sentVector: emptyVector,
      taskId: parsed.id,
      userId: context.userId,
    };
    this.viewerFilters.set(connectionId, filter);
    const originalSend = send.bind(connection);
    connection.send = (message: Uint8Array) => {
      const transformed = this.transformTaskSyncMessage(connection, filter, message);
      if (transformed !== null) {
        originalSend(transformed);
      }
    };
  }

  private syncViewerDoc(connection: SyncConnectionLike, filter: ViewerFilterState): void {
    const sharedDocument = connection.document;
    if (!sharedDocument) {
      return;
    }
    const diff = Y.encodeStateAsUpdate(sharedDocument, filter.rawVector);
    if (diff.byteLength > 0) {
      Y.applyUpdate(filter.viewDoc, diff, "viewer_filter");
    }
    filter.rawVector = Y.encodeStateVector(sharedDocument);
  }

  private prepareViewerDoc(connection: SyncConnectionLike, filter: ViewerFilterState): void {
    this.syncViewerDoc(connection, filter);
    const fields = filter.viewDoc.getMap("fields");
    const hasCamel = fields.has("mirrorOfTaskId");
    const hasSnake = fields.has("mirror_of_task_id");
    if ((hasCamel && fields.get("mirrorOfTaskId") !== null) || hasSnake) {
      filter.viewDoc.transact(() => {
        if (hasCamel) {
          fields.set("mirrorOfTaskId", null);
        }
        if (hasSnake) {
          fields.delete("mirror_of_task_id");
        }
      }, "viewer_filter");
    }
  }

  private transformTaskSyncMessage(
    connection: SyncConnectionLike,
    filter: ViewerFilterState,
    message: Uint8Array,
  ): Uint8Array | null {
    const header = { pos: 0 };
    const documentName = readVarString(message, header);
    const messageType = readVarUint(message, header);
    if (messageType !== HOCUSPOCUS_MESSAGE_SYNC && messageType !== HOCUSPOCUS_MESSAGE_SYNC_REPLY) {
      return message;
    }
    if (!this.materializer.shouldRedactTaskMirror(filter.taskId, filter.userId)) {
      return message;
    }
    const chunks: Uint8Array[] = [];
    let cursor = header.pos;
    let transformed = false;
    while (cursor < message.length) {
      const sub = { pos: cursor };
      const subType = readVarUint(message, sub);
      if (subType === YJS_SYNC_STEP_1) {
        readVarUint8Array(message, sub);
        chunks.push(message.subarray(cursor, sub.pos));
        cursor = sub.pos;
        continue;
      }
      if (subType === YJS_SYNC_STEP_2 || subType === YJS_UPDATE) {
        readVarUint8Array(message, sub);
        this.prepareViewerDoc(connection, filter);
        const update =
          subType === YJS_SYNC_STEP_2
            ? Y.encodeStateAsUpdate(filter.viewDoc)
            : Y.encodeStateAsUpdate(filter.viewDoc, filter.sentVector);
        filter.sentVector = Y.encodeStateVector(filter.viewDoc);
        chunks.push(encodeVarUintBytes(subType), encodeVarUint8Array(update));
        transformed = true;
        cursor = sub.pos;
        continue;
      }
      chunks.push(message.subarray(cursor));
      cursor = message.length;
    }
    if (!transformed) {
      return message;
    }
    return concatUint8Arrays([
      encodeVarString(documentName),
      encodeVarUintBytes(messageType),
      ...chunks,
    ]);
  }

  private clearExpiryTimer(connectionId: string): void {
    const timer = this.expiryTimers.get(connectionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.expiryTimers.delete(connectionId);
    }
  }

  private revokeAndClose(connectionId: string, connection: SyncConnectionLike): void {
    this.clearExpiryTimer(connectionId);
    const hadRecord = this.registry.get(connectionId) !== undefined;
    this.registry.revokeConnection(connectionId);
    if (!hadRecord) {
      this.closeConnection(connection);
    }
  }

  private scheduleSessionExpiry(
    connectionId: string,
    sessionId: string,
    userId: string,
    expiresAt: string | null,
    connection: SyncConnectionLike,
  ): void {
    this.clearExpiryTimer(connectionId);
    if (expiresAt === null) {
      return;
    }
    const expiresAtMs = Date.parse(expiresAt);
    if (!Number.isFinite(expiresAtMs)) {
      this.revokeAndClose(connectionId, connection);
      return;
    }
    const remainingMs = expiresAtMs - this.now().getTime();
    if (remainingMs <= 0) {
      this.revokeAndClose(connectionId, connection);
      return;
    }
    const isFinalWait = remainingMs <= MAX_TIMEOUT_MS;
    const delayMs = isFinalWait ? remainingMs : MAX_TIMEOUT_MS;
    const timer = setTimeout(() => {
      this.expiryTimers.delete(connectionId);
      const record = this.registry.get(connectionId);
      if (!record) {
        return;
      }
      const session = this.authService.getActiveSessionById(sessionId);
      if (!session || session.user.id !== userId) {
        this.revokeAndClose(connectionId, connection);
        return;
      }
      if (isFinalWait && session.expiresAt === expiresAt) {
        this.revokeAndClose(connectionId, connection);
        return;
      }
      this.scheduleSessionExpiry(connectionId, sessionId, userId, session.expiresAt, connection);
    }, delayMs);
    timer.unref?.();
    this.expiryTimers.set(connectionId, timer);
  }

  private closeConnection(connection: SyncConnectionLike): void {
    if (typeof connection.close === "function") {
      try {
        connection.close({ code: 4403, reason: "access_revoked" });
        return;
      } catch {
        // fall through to raw socket close
      }
    }
    const ws = connection.webSocket ?? connection.socket;
    if (ws && typeof ws.close === "function") {
      try {
        ws.close(4403, "access_revoked");
      } catch {
        // closing a revoked connection is best-effort
      }
    }
  }
}
