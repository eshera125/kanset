import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MCP_TOKEN_PREFIX,
  MCP_TOKENS_MAX_PER_USER,
  validateCreateMcpTokenRequest,
  validateMcpAuditListQuery,
  validateMcpScopeIdList,
  validateUpdateMcpSettingsRequest,
  type CreateMcpTokenResponse,
  type McpAuditEventDto,
  type McpAuditListQuery,
  type McpAuditListResponse,
  type McpAuditOutcome,
  type McpSettingsDto,
  type McpTokenDto,
  type McpTokenMetadata,
  type McpTokenScope,
} from "@kanset/shared";
import { generateOpaqueToken, hashToken } from "../auth/crypto";
import {
  DEFAULT_MCP_BODY_READ_TIMEOUT_MS,
  DEFAULT_MCP_RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_MCP_RATE_LIMIT_MAX_WRITES,
  DEFAULT_MCP_RATE_LIMIT_WINDOW_MS,
  DEFAULT_MCP_WRITE_ENABLED,
  type McpConfig,
} from "../config";
import { HttpError } from "../errors";
import type { NotesService } from "../notes/service";
import { resolveProjectPermissions } from "../projects/permissions";
import type { ProjectService } from "../projects/service";
import type { TaskService } from "../tasks/service";
import type { WorkspaceService } from "../workspaces/service";
import { McpRateLimiter, type McpRateLimitResult } from "./rate-limit";

export type McpErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "project_not_found"
  | "token_not_found"
  | "token_limit_exceeded"
  | "unauthorized"
  | "scope_forbidden"
  | "write_disabled"
  | "rate_limited"
  | "forbidden"
  | "service_unavailable";

export class McpError extends HttpError {
  readonly code: McpErrorCode;
  readonly retryAfterSeconds?: number;
  readonly reason?: string;

  constructor(code: McpErrorCode, status: number, retryAfterSeconds?: number, reason?: string) {
    super(code, status);
    this.name = "McpError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.reason = reason;
  }
}

export interface McpServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly config?: Partial<McpConfig>;
  readonly workspaceService: WorkspaceService;
  readonly projectService: ProjectService;
  readonly taskService: TaskService;
  readonly notesService: NotesService;
}

export interface AuthenticatedMcpToken {
  readonly id: string;
  readonly userId: string;
  readonly label: string;
  readonly scope: McpTokenScope;
  readonly workspaceIds: readonly string[] | null;
  readonly projectIds: readonly string[] | null;
  readonly instanceWriteEnabled: boolean;
  readonly userWriteEnabled: boolean;
  readonly effectiveWriteEnabled: boolean;
}

export interface RecordMcpAuditInput {
  readonly userId?: string | null;
  readonly tokenId?: string | null;
  readonly action: string;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  readonly workspaceId?: string | null;
  readonly projectId?: string | null;
  readonly outcome: McpAuditOutcome;
  readonly errorCode?: string | null;
  readonly operationId?: string | null;
  readonly metadata?: Record<string, unknown>;
}

interface McpUserSettingsRow {
  user_id: string;
  write_enabled: number;
  updated_at: string;
}

interface McpTokenRow {
  id: string;
  user_id: string;
  label: string;
  token_hash?: string;
  scope: string;
  workspace_ids: string | null;
  project_ids: string | null;
  metadata: string;
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

interface McpTokenAuthRow extends McpTokenRow {
  token_hash: string;
  user_state: string;
}

interface McpAuditRow {
  id: string;
  user_id: string | null;
  token_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  workspace_id: string | null;
  project_id: string | null;
  outcome: McpAuditOutcome;
  error_code: string | null;
  operation_id: string | null;
  metadata: string;
  created_at: string;
}

export const ALLOWED_MCP_AUDIT_ACTIONS: ReadonlySet<string> = new Set([
  "settings:updated",
  "token:created",
  "token:revoked",
  "auth:token_rejected",
  "rpc:initialize",
  "rpc:ping",
  "rpc:tools/list",
  "rpc:tools/call",
  "rpc:notification",
  "rpc:batch",
  "rpc:invalid",
  "rpc:unknown",
  "tool:list_workspaces",
  "tool:list_projects",
  "tool:get_project",
  "tool:list_tasks",
  "tool:get_task",
  "tool:list_notes",
  "tool:get_note",
  "tool:create_task",
  "tool:update_task",
  "tool:complete_task",
  "tool:uncomplete_task",
  "tool:archive_task",
  "tool:unarchive_task",
  "tool:add_comment",
]);

export const normalizeMcpAuditAction = (action: string): string => {
  const trimmed = action.trim();
  return ALLOWED_MCP_AUDIT_ACTIONS.has(trimmed) ? trimmed : "rpc:unknown";
};

export const mapJsonRpcMethodToAuditAction = (method: string | null): string => {
  if (method === null) {
    return "rpc:invalid";
  }
  switch (method) {
    case "initialize":
      return "rpc:initialize";
    case "ping":
      return "rpc:ping";
    case "tools/list":
      return "rpc:tools/list";
    case "tools/call":
      return "rpc:tools/call";
    case "notifications/initialized":
    case "notifications/cancelled":
      return "rpc:notification";
    default:
      return "rpc:unknown";
  }
};

const BLOCKED_AUDIT_METADATA_KEYS = new Set([
  "token",
  "plaintext",
  "secret",
  "password",
  "authorization",
  "body",
  "description",
  "title",
  "content",
  "ciphertext",
  "key",
  "email",
  "address",
  "method",
]);

const MAX_AUDIT_METADATA_BYTES = 2048;
const TOKEN_HASH_HEX_PATTERN = /^[0-9a-f]{64}$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const parseStrictStoredScopeIds = (
  raw: string | null,
): { readonly ok: true; readonly value: string[] | null } | { readonly ok: false } => {
  if (raw === null) {
    return { ok: true, value: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false };
  }
  const validated = validateMcpScopeIdList(parsed);
  if (!validated.ok || validated.value === null) {
    return { ok: false };
  }
  return { ok: true, value: validated.value };
};

const parseStrictStoredMetadata = (
  raw: string,
): { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false } => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed)) {
      return { ok: true, value: parsed };
    }
  } catch {
    return { ok: false };
  }
  return { ok: false };
};

const parseJsonObjectSafe = (raw: string): Record<string, unknown> => {
  const parsed = parseStrictStoredMetadata(raw);
  return parsed.ok ? parsed.value : {};
};

const sanitizeAuditMetadata = (raw?: Record<string, unknown>): Record<string, unknown> => {
  if (!raw) {
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmedKey = key.trim();
    if (
      trimmedKey.length === 0 ||
      trimmedKey.length > 64 ||
      BLOCKED_AUDIT_METADATA_KEYS.has(trimmedKey.toLowerCase()) ||
      trimmedKey === "__proto__" ||
      trimmedKey === "constructor" ||
      trimmedKey === "prototype"
    ) {
      continue;
    }
    if (value === null || typeof value === "boolean") {
      result[trimmedKey] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      result[trimmedKey] = value;
    } else if (typeof value === "string") {
      result[trimmedKey] = value.slice(0, 120);
    } else if (Array.isArray(value)) {
      const items = value
        .filter((item): item is string => typeof item === "string")
        .slice(0, 20)
        .map((item) => item.slice(0, 64));
      result[trimmedKey] = items;
    }
  }
  const serialized = JSON.stringify(result);
  if (serialized.length > MAX_AUDIT_METADATA_BYTES) {
    return {};
  }
  return result;
};

const toTokenDto = (row: McpTokenRow): McpTokenDto => {
  const ws = parseStrictStoredScopeIds(row.workspace_ids);
  const proj = parseStrictStoredScopeIds(row.project_ids);
  const scope: McpTokenScope = row.scope === "agent" ? "agent" : "read";
  return {
    id: row.id,
    userId: row.user_id,
    label: row.label,
    scope,
    // Fail closed if a stored non-NULL scope column was ever corrupted: never claim unrestricted (null).
    workspaceIds: ws.ok ? ws.value : [],
    projectIds: proj.ok ? proj.value : [],
    metadata: parseJsonObjectSafe(row.metadata) as McpTokenMetadata,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
};

const toAuditEventDto = (row: McpAuditRow): McpAuditEventDto => ({
  id: row.id,
  userId: row.user_id,
  tokenId: row.token_id,
  action: row.action,
  targetType: row.target_type,
  targetId: row.target_id,
  workspaceId: row.workspace_id,
  projectId: row.project_id,
  outcome: row.outcome,
  errorCode: row.error_code,
  operationId: row.operation_id,
  metadata: parseJsonObjectSafe(row.metadata),
  createdAt: row.created_at,
});

export const writeDisabledReasonForToken = (token: AuthenticatedMcpToken): string => {
  if (!token.instanceWriteEnabled) {
    return "instance_write_disabled";
  }
  if (!token.userWriteEnabled) {
    return "user_write_disabled";
  }
  return "token_scope_read_only";
};

export class McpService {
  readonly db: DatabaseSync;
  readonly workspaceService: WorkspaceService;
  readonly projectService: ProjectService;
  readonly taskService: TaskService;
  readonly notesService: NotesService;
  private readonly now: () => Date;
  private readonly config: McpConfig;
  private readonly rateLimiter: McpRateLimiter;

  constructor(options: McpServiceOptions) {
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
    this.workspaceService = options.workspaceService;
    this.projectService = options.projectService;
    this.taskService = options.taskService;
    this.notesService = options.notesService;
    this.config = {
      writeEnabled: options.config?.writeEnabled ?? DEFAULT_MCP_WRITE_ENABLED,
      rateLimitWindowMs: options.config?.rateLimitWindowMs ?? DEFAULT_MCP_RATE_LIMIT_WINDOW_MS,
      rateLimitMaxRequests:
        options.config?.rateLimitMaxRequests ?? DEFAULT_MCP_RATE_LIMIT_MAX_REQUESTS,
      rateLimitMaxWrites: options.config?.rateLimitMaxWrites ?? DEFAULT_MCP_RATE_LIMIT_MAX_WRITES,
      bodyReadTimeoutMs: options.config?.bodyReadTimeoutMs ?? DEFAULT_MCP_BODY_READ_TIMEOUT_MS,
      allowedOrigins: options.config?.allowedOrigins ?? [],
    };
    this.rateLimiter = new McpRateLimiter({
      windowMs: this.config.rateLimitWindowMs,
      maxRequests: this.config.rateLimitMaxRequests,
      maxWrites: this.config.rateLimitMaxWrites,
      now: this.now,
    });
  }

  private savepointSeq = 0;

  private transaction<T>(action: () => T): T {
    if (this.db.isTransaction) {
      const savepoint = `sp_mcp_${(this.savepointSeq += 1)}`;
      this.db.exec(`SAVEPOINT ${savepoint}`);
      try {
        const result = action();
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        throw error;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  getConfig(): McpConfig {
    return this.config;
  }

  getSettings(userId: string): McpSettingsDto {
    const row = this.db
      .prepare("SELECT user_id, write_enabled, updated_at FROM mcp_user_settings WHERE user_id = ?")
      .get(userId) as unknown as McpUserSettingsRow | undefined;
    const userWriteEnabled = row ? Number(row.write_enabled) === 1 : false;
    return {
      instanceWriteEnabled: this.config.writeEnabled,
      userWriteEnabled,
      effectiveWriteEnabled: this.config.writeEnabled && userWriteEnabled,
      updatedAt: row?.updated_at ?? null,
    };
  }

  updateSettings(userId: string, input: unknown): McpSettingsDto {
    const parsed = validateUpdateMcpSettingsRequest(input);
    if (!parsed.ok) {
      throw new McpError("invalid_input", 400);
    }
    return this.transaction(() => {
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO mcp_user_settings (user_id, write_enabled, updated_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(user_id) DO UPDATE SET write_enabled = excluded.write_enabled, " +
            "updated_at = excluded.updated_at",
        )
        .run(userId, parsed.value.writeEnabled ? 1 : 0, now);

      this.recordAuditEvent({
        userId,
        action: "settings:updated",
        targetType: "mcp_settings",
        targetId: userId,
        outcome: "allowed",
        metadata: {
          userWriteEnabled: parsed.value.writeEnabled,
          instanceWriteEnabled: this.config.writeEnabled,
        },
      });

      return this.getSettings(userId);
    });
  }

  listTokens(userId: string): McpTokenDto[] {
    const rows = this.db
      .prepare(
        "SELECT id, user_id, label, scope, workspace_ids, project_ids, metadata, expires_at, " +
          "created_at, revoked_at, last_used_at FROM mcp_tokens " +
          "WHERE user_id = ? ORDER BY created_at DESC, id DESC",
      )
      .all(userId) as unknown as McpTokenRow[];
    return rows.map(toTokenDto);
  }

  createToken(userId: string, input: unknown): CreateMcpTokenResponse {
    const nowDate = this.now();
    const parsed = validateCreateMcpTokenRequest(input, nowDate);
    if (!parsed.ok) {
      throw new McpError("invalid_input", 400);
    }
    const { label, scope, workspaceIds, projectIds, expiresAt, metadata } = parsed.value;

    return this.transaction(() => {
      const nowIso = nowDate.toISOString();
      const activeCountRow = this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM mcp_tokens WHERE user_id = ? " +
            "AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
        )
        .get(userId, nowIso) as { count: number } | undefined;
      if (Number(activeCountRow?.count ?? 0) >= MCP_TOKENS_MAX_PER_USER) {
        throw new McpError("token_limit_exceeded", 409);
      }

      if (workspaceIds !== null) {
        for (const workspaceId of workspaceIds) {
          const membership = this.db
            .prepare(
              "SELECT w.kind FROM workspaces w " +
                "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
                "WHERE w.id = ?",
            )
            .get(userId, workspaceId) as { kind: string } | undefined;
          if (!membership) {
            throw new McpError("workspace_not_found", 404);
          }
          if (membership.kind !== "team") {
            throw new McpError("workspace_not_team", 400);
          }
        }
      }

      if (projectIds !== null) {
        for (const projectId of projectIds) {
          const project = this.db
            .prepare(
              "SELECT p.id, p.workspace_id, w.kind AS workspace_kind " +
                "FROM projects p JOIN workspaces w ON w.id = p.workspace_id " +
                "WHERE p.id = ?",
            )
            .get(projectId) as
            { id: string; workspace_id: string; workspace_kind: string } | undefined;
          if (!project) {
            throw new McpError("project_not_found", 404);
          }
          const membership = this.db
            .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
            .get(project.workspace_id, userId) as { role: string } | undefined;
          if (!membership) {
            throw new McpError("project_not_found", 404);
          }
          if (project.workspace_kind !== "team") {
            throw new McpError("workspace_not_team", 400);
          }
          const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
          if (!permissions || !permissions.canView()) {
            throw new McpError("project_not_found", 404);
          }
          if (workspaceIds !== null && !workspaceIds.includes(project.workspace_id)) {
            throw new McpError("invalid_input", 400);
          }
        }
      }

      const id = randomUUID();
      const plaintext = `${MCP_TOKEN_PREFIX}${generateOpaqueToken()}`;
      const tokenHash = hashToken(plaintext);

      this.db
        .prepare(
          "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, workspace_ids, " +
            "project_ids, metadata, expires_at, created_at, revoked_at, last_used_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)",
        )
        .run(
          id,
          userId,
          label,
          tokenHash,
          scope,
          workspaceIds === null ? null : JSON.stringify(workspaceIds),
          projectIds === null ? null : JSON.stringify(projectIds),
          JSON.stringify(metadata),
          expiresAt,
          nowIso,
        );

      this.recordAuditEvent({
        userId,
        tokenId: id,
        action: "token:created",
        targetType: "mcp_token",
        targetId: id,
        outcome: "allowed",
        metadata: {
          scope,
          workspaceScopeCount: workspaceIds === null ? 0 : workspaceIds.length,
          projectScopeCount: projectIds === null ? 0 : projectIds.length,
          hasExpiry: expiresAt !== null,
        },
      });

      const created = this.db
        .prepare(
          "SELECT id, user_id, label, scope, workspace_ids, project_ids, metadata, expires_at, " +
            "created_at, revoked_at, last_used_at FROM mcp_tokens WHERE id = ?",
        )
        .get(id) as unknown as McpTokenRow;

      return {
        token: toTokenDto(created),
        plaintext,
      };
    });
  }

  revokeToken(userId: string, tokenId: string): McpTokenDto {
    const trimmed = tokenId.trim();
    if (trimmed.length === 0) {
      throw new McpError("token_not_found", 404);
    }
    const { dto, revokedNow } = this.transaction(() => {
      const existing = this.db
        .prepare(
          "SELECT id, user_id, label, scope, workspace_ids, project_ids, metadata, expires_at, " +
            "created_at, revoked_at, last_used_at FROM mcp_tokens WHERE id = ? AND user_id = ?",
        )
        .get(trimmed, userId) as unknown as McpTokenRow | undefined;
      if (!existing) {
        throw new McpError("token_not_found", 404);
      }
      if (existing.revoked_at !== null) {
        return { dto: toTokenDto(existing), revokedNow: false };
      }
      const nowIso = this.nowIso();
      this.db
        .prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?")
        .run(nowIso, trimmed, userId);

      this.recordAuditEvent({
        userId,
        tokenId: trimmed,
        action: "token:revoked",
        targetType: "mcp_token",
        targetId: trimmed,
        outcome: "allowed",
      });

      return { dto: toTokenDto({ ...existing, revoked_at: nowIso }), revokedNow: true };
    });
    if (revokedNow) {
      this.rateLimiter.reset(trimmed);
    }
    return dto;
  }

  private evaluateAuthRow(
    row: McpTokenAuthRow | undefined,
    options: { readonly auditRejection?: boolean } = {},
  ): AuthenticatedMcpToken {
    const auditRejection = options.auditRejection !== false;
    if (!row) {
      throw new McpError("unauthorized", 401);
    }
    const nowIso = this.nowIso();
    if (row.revoked_at !== null) {
      if (auditRejection) {
        this.recordAuditEvent({
          userId: row.user_id,
          tokenId: row.id,
          action: "auth:token_rejected",
          targetType: "mcp_token",
          targetId: row.id,
          outcome: "denied",
          errorCode: "token_revoked",
        });
      }
      throw new McpError("unauthorized", 401);
    }
    if (row.expires_at !== null && row.expires_at <= nowIso) {
      if (auditRejection) {
        this.recordAuditEvent({
          userId: row.user_id,
          tokenId: row.id,
          action: "auth:token_rejected",
          targetType: "mcp_token",
          targetId: row.id,
          outcome: "denied",
          errorCode: "token_expired",
        });
      }
      throw new McpError("unauthorized", 401);
    }
    if (row.user_state !== "active") {
      if (auditRejection) {
        this.recordAuditEvent({
          userId: row.user_id,
          tokenId: row.id,
          action: "auth:token_rejected",
          targetType: "mcp_token",
          targetId: row.id,
          outcome: "denied",
          errorCode: "user_disabled",
        });
      }
      throw new McpError("unauthorized", 401);
    }

    const parsedWorkspaces = parseStrictStoredScopeIds(row.workspace_ids);
    const parsedProjects = parseStrictStoredScopeIds(row.project_ids);
    const parsedMetadata = parseStrictStoredMetadata(row.metadata);
    const validScope = row.scope === "read" || row.scope === "agent";
    const validHash = TOKEN_HASH_HEX_PATTERN.test(row.token_hash);
    if (
      !parsedWorkspaces.ok ||
      !parsedProjects.ok ||
      !parsedMetadata.ok ||
      !validScope ||
      !validHash
    ) {
      if (auditRejection) {
        this.recordAuditEvent({
          userId: row.user_id,
          tokenId: row.id,
          action: "auth:token_rejected",
          targetType: "mcp_token",
          targetId: row.id,
          outcome: "denied",
          errorCode: "token_corrupted",
        });
      }
      throw new McpError("unauthorized", 401);
    }

    const settings = this.getSettings(row.user_id);
    const scope: McpTokenScope = row.scope as McpTokenScope;
    const effectiveWriteEnabled =
      this.config.writeEnabled && settings.userWriteEnabled && scope === "agent";

    return {
      id: row.id,
      userId: row.user_id,
      label: row.label,
      scope,
      workspaceIds: parsedWorkspaces.value,
      projectIds: parsedProjects.value,
      instanceWriteEnabled: this.config.writeEnabled,
      userWriteEnabled: settings.userWriteEnabled,
      effectiveWriteEnabled,
    };
  }

  verifyBearerToken(
    rawToken: string | null,
    options?: { readonly auditRejection?: boolean },
  ): AuthenticatedMcpToken {
    if (!rawToken || !rawToken.startsWith(MCP_TOKEN_PREFIX)) {
      throw new McpError("unauthorized", 401);
    }
    const tokenHash = hashToken(rawToken);
    const row = this.db
      .prepare(
        "SELECT t.id, t.user_id, t.label, t.token_hash, t.scope, t.workspace_ids, t.project_ids, " +
          "t.metadata, t.expires_at, t.created_at, t.revoked_at, t.last_used_at, " +
          "u.state AS user_state " +
          "FROM mcp_tokens t JOIN users u ON u.id = t.user_id " +
          "WHERE t.token_hash = ?",
      )
      .get(tokenHash) as unknown as McpTokenAuthRow | undefined;
    return this.evaluateAuthRow(row, options);
  }

  reverifyTokenById(
    tokenId: string,
    options: { readonly requireWrite?: boolean; readonly auditRejection?: boolean } = {},
  ): AuthenticatedMcpToken {
    const row = this.db
      .prepare(
        "SELECT t.id, t.user_id, t.label, t.token_hash, t.scope, t.workspace_ids, t.project_ids, " +
          "t.metadata, t.expires_at, t.created_at, t.revoked_at, t.last_used_at, " +
          "u.state AS user_state " +
          "FROM mcp_tokens t JOIN users u ON u.id = t.user_id " +
          "WHERE t.id = ?",
      )
      .get(tokenId) as unknown as McpTokenAuthRow | undefined;
    const token = this.evaluateAuthRow(row, { auditRejection: options.auditRejection });
    if (options.requireWrite && !token.effectiveWriteEnabled) {
      throw new McpError("write_disabled", 403, undefined, writeDisabledReasonForToken(token));
    }
    return token;
  }

  touchTokenLastUsed(tokenId: string): void {
    this.db
      .prepare("UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?")
      .run(this.nowIso(), tokenId);
  }

  authenticateBearerToken(rawToken: string | null): AuthenticatedMcpToken {
    const token = this.verifyBearerToken(rawToken);
    this.touchTokenLastUsed(token.id);
    return token;
  }

  peekRequestRateLimit(token: AuthenticatedMcpToken, count = 1): McpRateLimitResult {
    return this.rateLimiter.peekRequest(token.id, count);
  }

  consumeRequestRateLimit(token: AuthenticatedMcpToken, action: string, count = 1): void {
    const result = this.rateLimiter.consumeRequest(token.id, count);
    if (!result.allowed) {
      this.recordAuditEvent({
        userId: token.userId,
        tokenId: token.id,
        action: normalizeMcpAuditAction(action),
        outcome: "rate_limited",
        errorCode: "rate_limited",
        metadata: {
          bucket: "requests",
          limit: result.limit,
          requestedCount: count,
          retryAfterSeconds: result.retryAfterSeconds,
        },
      });
      throw new McpError("rate_limited", 429, result.retryAfterSeconds);
    }
  }

  consumeWriteRateLimit(token: AuthenticatedMcpToken, action: string): void {
    const result = this.rateLimiter.consumeWrite(token.id);
    if (!result.allowed) {
      this.recordAuditEvent({
        userId: token.userId,
        tokenId: token.id,
        action: normalizeMcpAuditAction(action),
        outcome: "rate_limited",
        errorCode: "rate_limited",
        metadata: {
          bucket: "writes",
          limit: result.limit,
          retryAfterSeconds: result.retryAfterSeconds,
        },
      });
      throw new McpError("rate_limited", 429, result.retryAfterSeconds);
    }
  }

  recordAuditEvent(input: RecordMcpAuditInput): string {
    const id = randomUUID();
    const createdAt = this.nowIso();

    let workspaceId = input.workspaceId ?? null;
    let projectId = input.projectId ?? null;
    let targetId = input.targetId ?? null;

    // Defense-in-depth: never persist personal workspace identifiers or unverified entities in MCP audit rows.
    if (workspaceId !== null) {
      const ws = this.db.prepare("SELECT kind FROM workspaces WHERE id = ?").get(workspaceId) as
        { kind: string } | undefined;
      if (!ws || ws.kind !== "team") {
        workspaceId = null;
        projectId = null;
        targetId = null;
      } else if (projectId !== null) {
        const proj = this.db
          .prepare("SELECT workspace_id FROM projects WHERE id = ?")
          .get(projectId) as { workspace_id: string } | undefined;
        if (!proj || proj.workspace_id !== workspaceId) {
          projectId = null;
        }
      }
    } else if (projectId !== null) {
      const proj = this.db
        .prepare(
          "SELECT p.workspace_id, w.kind FROM projects p " +
            "JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?",
        )
        .get(projectId) as { workspace_id: string; kind: string } | undefined;
      if (!proj || proj.kind !== "team") {
        projectId = null;
        targetId = null;
      } else {
        workspaceId = proj.workspace_id;
      }
    }

    const metadata = sanitizeAuditMetadata(input.metadata);
    const action = normalizeMcpAuditAction(input.action);
    const targetType = input.targetType ? input.targetType.trim().slice(0, 64) : null;
    const normalizedTargetId = targetId ? targetId.trim().slice(0, 128) : null;
    const errorCode = input.errorCode ? input.errorCode.trim().slice(0, 64) : null;
    const operationId =
      input.operationId && input.operationId.trim().length > 0
        ? input.operationId.trim().slice(0, 128)
        : null;

    this.db
      .prepare(
        "INSERT INTO mcp_audit_events (id, user_id, token_id, action, target_type, target_id, " +
          "workspace_id, project_id, outcome, error_code, operation_id, metadata, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.userId ?? null,
        input.tokenId ?? null,
        action,
        targetType,
        normalizedTargetId,
        workspaceId,
        projectId,
        input.outcome,
        errorCode,
        operationId,
        JSON.stringify(metadata),
        createdAt,
      );
    return id;
  }

  listAuditEvents(userId: string, query: McpAuditListQuery = {}): McpAuditListResponse {
    const parsed = validateMcpAuditListQuery(query);
    if (!parsed.ok) {
      throw new McpError("invalid_input", 400);
    }
    const { tokenId, outcome, limit, offset } = parsed.value;
    const where: string[] = ["user_id = ?"];
    const params: (string | number)[] = [userId];

    if (tokenId !== undefined) {
      where.push("token_id = ?");
      params.push(tokenId);
    }
    if (outcome !== undefined) {
      where.push("outcome = ?");
      params.push(outcome);
    }

    const whereClause = where.join(" AND ");
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM mcp_audit_events WHERE ${whereClause}`)
      .get(...params) as { count: number } | undefined;
    const rows = this.db
      .prepare(
        "SELECT id, user_id, token_id, action, target_type, target_id, workspace_id, project_id, " +
          `outcome, error_code, operation_id, metadata, created_at FROM mcp_audit_events WHERE ${whereClause} ` +
          "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
      )
      .all(...params, limit, offset) as unknown as McpAuditRow[];

    return {
      events: rows.map(toAuditEventDto),
      total: Number(totalRow?.count ?? 0),
      limit,
      offset,
    };
  }
}
