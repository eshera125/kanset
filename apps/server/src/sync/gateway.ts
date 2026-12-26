import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { DatabaseSync } from "node:sqlite";
import { Hocuspocus } from "@hocuspocus/server";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import { AuthService, SESSION_COOKIE_NAME } from "../auth";
import { resolveSyncDocumentAccess } from "./acl";
import { InMemorySyncPersistence, type SyncPersistence } from "./persistence";
import { ConnectionRegistry } from "./registry";

export interface SyncGatewayOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly registry?: ConnectionRegistry;
  readonly persistence?: SyncPersistence;
  readonly path?: string;
  readonly allowedOrigins?: readonly string[];
}

interface SyncConnectionContext {
  syncConnectionId?: string;
  userId?: string;
  sessionId?: string;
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

interface BeforeHandleMessagePayload {
  readonly documentName: string;
  readonly context?: SyncConnectionContext;
  readonly connection?: SyncConnectionLike;
}

interface DisconnectPayload {
  readonly documentName: string;
  readonly context?: SyncConnectionContext;
}

interface SyncConnectionLike {
  readOnly?: boolean;
  close?: (event?: { code: number; reason: string }) => void;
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

export class SyncGateway {
  readonly registry: ConnectionRegistry;
  readonly persistence: SyncPersistence;
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly authService: AuthService;
  private readonly allowedOrigins: readonly string[];
  private readonly wss: WebSocketServer;
  private readonly hocuspocus: Hocuspocus;
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor({ db, now, registry, persistence, path, allowedOrigins }: SyncGatewayOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.authService = new AuthService({ db, now: this.now });
    this.registry = registry ?? new ConnectionRegistry();
    this.persistence = persistence ?? new InMemorySyncPersistence();
    this.path = path ?? "/sync";
    const configuredOrigins =
      allowedOrigins ?? parseAllowedOrigins(process.env.SYNC_ALLOWED_ORIGINS);
    this.allowedOrigins = configuredOrigins
      .map((entry) => normalizeOrigin(entry))
      .filter((origin): origin is string => origin !== null);
    this.wss = new WebSocketServer({ noServer: true });
    this.hocuspocus = new Hocuspocus({
      onAuthenticate: (payload: AuthenticatePayload) => this.authenticate(payload),
      connected: (payload: ConnectedPayload) => this.onConnected(payload),
      onLoadDocument: (payload: DocumentPayload) => this.loadDocument(payload),
      onStoreDocument: (payload: DocumentPayload) => this.storeDocument(payload),
      beforeHandleMessage: (payload: BeforeHandleMessagePayload) =>
        this.beforeHandleMessage(payload),
      onDisconnect: (payload: DisconnectPayload) => this.unregisterConnection(payload),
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
    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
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
    const state = await this.persistence.load(payload.documentName);
    if (state && state.length > 0) {
      Y.applyUpdate(payload.document, state);
    }
  }

  private async storeDocument(payload: DocumentPayload): Promise<void> {
    const update = Y.encodeStateAsUpdate(payload.document);
    await this.persistence.save(payload.documentName, update);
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
