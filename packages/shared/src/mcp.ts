import type { ValidationResult } from "./auth";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_TOKEN_PREFIX = "kmcp_";
export const MCP_TOKEN_SCOPES = ["read", "agent"] as const;
export const MCP_AUDIT_OUTCOMES = ["allowed", "denied", "rate_limited", "error"] as const;

export const MCP_TOKENS_MAX_PER_USER = 50;
export const MCP_TOKEN_LABEL_MAX_LENGTH = 120;
export const MCP_TOKEN_SCOPE_MAX_IDS = 100;
export const MCP_TOKEN_ID_MAX_LENGTH = 128;
export const MCP_TOKEN_METADATA_MAX_KEYS = 20;
export const MCP_TOKEN_METADATA_KEY_MAX_LENGTH = 64;
export const MCP_TOKEN_METADATA_STRING_MAX_LENGTH = 256;
export const MCP_TOKEN_METADATA_MAX_BYTES = 2048;
export const MCP_TOKEN_MAX_TTL_DAYS = 3650;
export const MCP_BODY_MAX_BYTES = 1024 * 1024;
export const MCP_BODY_READ_TIMEOUT_MS = 10_000;
export const MCP_BATCH_MAX_SIZE = 20;
export const MCP_AUDIT_DEFAULT_LIMIT = 50;
export const MCP_AUDIT_MAX_LIMIT = 200;

export type McpTokenScope = (typeof MCP_TOKEN_SCOPES)[number];
export type McpAuditOutcome = (typeof MCP_AUDIT_OUTCOMES)[number];
export type McpTokenMetadataValue = string | number | boolean | null;
export type McpTokenMetadata = Record<string, McpTokenMetadataValue>;

export interface McpTokenDto {
  id: string;
  userId: string;
  label: string;
  scope: McpTokenScope;
  workspaceIds: string[] | null;
  projectIds: string[] | null;
  metadata: McpTokenMetadata;
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface CreateMcpTokenRequest {
  label?: string;
  scope?: McpTokenScope;
  workspaceIds?: string[] | null;
  projectIds?: string[] | null;
  expiresAt?: string | null;
  expiresInDays?: number;
  metadata?: McpTokenMetadata;
}

export interface CreateMcpTokenResponse {
  token: McpTokenDto;
  plaintext: string;
}

export interface McpTokenListResponse {
  tokens: McpTokenDto[];
}

export interface RevokeMcpTokenResponse {
  token: McpTokenDto;
}

export interface McpSettingsDto {
  instanceWriteEnabled: boolean;
  userWriteEnabled: boolean;
  effectiveWriteEnabled: boolean;
  updatedAt: string | null;
}

export interface McpSettingsResponse {
  settings: McpSettingsDto;
}

export interface UpdateMcpSettingsRequest {
  writeEnabled: boolean;
}

export interface McpAuditEventDto {
  id: string;
  userId: string | null;
  tokenId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  workspaceId: string | null;
  projectId: string | null;
  outcome: McpAuditOutcome;
  errorCode: string | null;
  operationId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface McpAuditListQuery {
  tokenId?: unknown;
  outcome?: unknown;
  limit?: unknown;
  offset?: unknown;
}

export interface ParsedMcpAuditListQuery {
  tokenId?: string;
  outcome?: McpAuditOutcome;
  limit: number;
  offset: number;
}

export interface McpAuditListResponse {
  events: McpAuditEventDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface McpAttributionDto {
  userId: string;
  tokenId: string;
  tokenLabel: string;
  operationId?: string;
}

const ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const parseStrictIsoDateTime = (raw: string): string | null => {
  const match = ISO_DATETIME_PATTERN.exec(raw);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const checkCalendar = new Date(Date.UTC(year, month - 1, day));
  if (
    checkCalendar.getUTCFullYear() !== year ||
    checkCalendar.getUTCMonth() !== month - 1 ||
    checkCalendar.getUTCDate() !== day
  ) {
    return null;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
};

export const validateMcpTokenLabel = (value: unknown): ValidationResult<string> => {
  if (value === undefined || value === null) {
    return { ok: true, value: "" };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "invalid_label" };
  }
  const trimmed = value.trim();
  if (trimmed.length > MCP_TOKEN_LABEL_MAX_LENGTH || /[\r\n\0]/.test(trimmed)) {
    return { ok: false, error: "invalid_label" };
  }
  return { ok: true, value: trimmed };
};

export const validateMcpTokenScope = (value: unknown): ValidationResult<McpTokenScope> => {
  if (value === undefined || value === null) {
    return { ok: true, value: "read" };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "invalid_scope" };
  }
  if ((MCP_TOKEN_SCOPES as readonly string[]).includes(value)) {
    return { ok: true, value: value as McpTokenScope };
  }
  return { ok: false, error: "invalid_scope" };
};

export const validateMcpScopeIdList = (value: unknown): ValidationResult<string[] | null> => {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: "invalid_scope_ids" };
  }
  if (value.length === 0 || value.length > MCP_TOKEN_SCOPE_MAX_IDS) {
    return { ok: false, error: "invalid_scope_ids" };
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, error: "invalid_scope_ids" };
    }
    const trimmed = item.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > MCP_TOKEN_ID_MAX_LENGTH ||
      /[\s\r\n\0]/.test(trimmed)
    ) {
      return { ok: false, error: "invalid_scope_ids" };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  return { ok: true, value: normalized };
};

export const validateMcpTokenMetadata = (value: unknown): ValidationResult<McpTokenMetadata> => {
  if (value === undefined || value === null) {
    return { ok: true, value: {} };
  }
  if (!isPlainObject(value)) {
    return { ok: false, error: "invalid_metadata" };
  }
  const entries = Object.entries(value);
  if (entries.length > MCP_TOKEN_METADATA_MAX_KEYS) {
    return { ok: false, error: "invalid_metadata" };
  }
  const normalized: McpTokenMetadata = {};
  for (const [key, entryValue] of entries) {
    const trimmedKey = key.trim();
    if (
      trimmedKey.length === 0 ||
      trimmedKey.length > MCP_TOKEN_METADATA_KEY_MAX_LENGTH ||
      trimmedKey === "__proto__" ||
      trimmedKey === "constructor" ||
      trimmedKey === "prototype" ||
      /[\r\n\0]/.test(trimmedKey)
    ) {
      return { ok: false, error: "invalid_metadata" };
    }
    if (entryValue === null || typeof entryValue === "boolean") {
      normalized[trimmedKey] = entryValue;
    } else if (typeof entryValue === "number") {
      if (!Number.isFinite(entryValue)) {
        return { ok: false, error: "invalid_metadata" };
      }
      normalized[trimmedKey] = entryValue;
    } else if (typeof entryValue === "string") {
      if (entryValue.length > MCP_TOKEN_METADATA_STRING_MAX_LENGTH || /\0/.test(entryValue)) {
        return { ok: false, error: "invalid_metadata" };
      }
      normalized[trimmedKey] = entryValue;
    } else {
      return { ok: false, error: "invalid_metadata" };
    }
  }
  const serialized = JSON.stringify(normalized);
  if (serialized.length > MCP_TOKEN_METADATA_MAX_BYTES) {
    return { ok: false, error: "invalid_metadata" };
  }
  return { ok: true, value: normalized };
};

export const validateMcpTokenExpiry = (
  input: { readonly expiresAt?: unknown; readonly expiresInDays?: unknown },
  now: Date = new Date(),
): ValidationResult<string | null> => {
  const hasExpiresAt = input.expiresAt !== undefined && input.expiresAt !== null;
  const hasExpiresInDays = input.expiresInDays !== undefined && input.expiresInDays !== null;
  if (hasExpiresAt && hasExpiresInDays) {
    return { ok: false, error: "invalid_expiry" };
  }
  if (!hasExpiresAt && !hasExpiresInDays) {
    return { ok: true, value: null };
  }
  if (hasExpiresInDays) {
    if (
      typeof input.expiresInDays !== "number" ||
      !Number.isInteger(input.expiresInDays) ||
      input.expiresInDays < 1 ||
      input.expiresInDays > MCP_TOKEN_MAX_TTL_DAYS
    ) {
      return { ok: false, error: "invalid_expiry" };
    }
    return {
      ok: true,
      value: new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString(),
    };
  }
  if (typeof input.expiresAt !== "string") {
    return { ok: false, error: "invalid_expiry" };
  }
  const parsedIso = parseStrictIsoDateTime(input.expiresAt.trim());
  if (!parsedIso || parsedIso <= now.toISOString()) {
    return { ok: false, error: "invalid_expiry" };
  }
  return { ok: true, value: parsedIso };
};

const ALLOWED_CREATE_MCP_TOKEN_KEYS = new Set([
  "label",
  "scope",
  "workspaceIds",
  "projectIds",
  "expiresAt",
  "expiresInDays",
  "metadata",
]);

export interface ParsedCreateMcpTokenRequest {
  label: string;
  scope: McpTokenScope;
  workspaceIds: string[] | null;
  projectIds: string[] | null;
  expiresAt: string | null;
  metadata: McpTokenMetadata;
}

export const validateCreateMcpTokenRequest = (
  input: unknown,
  now: Date = new Date(),
): ValidationResult<ParsedCreateMcpTokenRequest> => {
  if (!isPlainObject(input)) {
    return { ok: false, error: "invalid_input" };
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_CREATE_MCP_TOKEN_KEYS.has(key)) {
      return { ok: false, error: "unknown_field" };
    }
  }
  const label = validateMcpTokenLabel(input.label);
  if (!label.ok) {
    return label;
  }
  const scope = validateMcpTokenScope(input.scope);
  if (!scope.ok) {
    return scope;
  }
  const workspaceIds = validateMcpScopeIdList(input.workspaceIds);
  if (!workspaceIds.ok) {
    return workspaceIds;
  }
  const projectIds = validateMcpScopeIdList(input.projectIds);
  if (!projectIds.ok) {
    return projectIds;
  }
  const expiresAt = validateMcpTokenExpiry(
    { expiresAt: input.expiresAt, expiresInDays: input.expiresInDays },
    now,
  );
  if (!expiresAt.ok) {
    return expiresAt;
  }
  const metadata = validateMcpTokenMetadata(input.metadata);
  if (!metadata.ok) {
    return metadata;
  }
  return {
    ok: true,
    value: {
      label: label.value,
      scope: scope.value,
      workspaceIds: workspaceIds.value,
      projectIds: projectIds.value,
      expiresAt: expiresAt.value,
      metadata: metadata.value,
    },
  };
};

export const validateUpdateMcpSettingsRequest = (
  input: unknown,
): ValidationResult<UpdateMcpSettingsRequest> => {
  if (!isPlainObject(input) || typeof input.writeEnabled !== "boolean") {
    return { ok: false, error: "invalid_input" };
  }
  for (const key of Object.keys(input)) {
    if (key !== "writeEnabled") {
      return { ok: false, error: "invalid_input" };
    }
  }
  return { ok: true, value: { writeEnabled: input.writeEnabled } };
};

export const validateMcpAuditOutcome = (value: unknown): ValidationResult<McpAuditOutcome> => {
  if (typeof value === "string" && (MCP_AUDIT_OUTCOMES as readonly string[]).includes(value)) {
    return { ok: true, value: value as McpAuditOutcome };
  }
  return { ok: false, error: "invalid_outcome" };
};

const parseQueryInt = (
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): ValidationResult<number> => {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: fallback };
  }
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    return { ok: false, error: "invalid_query_int" };
  }
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { ok: false, error: "invalid_query_int" };
  }
  return { ok: true, value };
};

export const validateMcpAuditListQuery = (
  query: McpAuditListQuery = {},
): ValidationResult<ParsedMcpAuditListQuery> => {
  let tokenId: string | undefined;
  if (query.tokenId !== undefined && query.tokenId !== null && query.tokenId !== "") {
    if (typeof query.tokenId !== "string") {
      return { ok: false, error: "invalid_token_id" };
    }
    const trimmed = query.tokenId.trim();
    if (trimmed.length === 0 || trimmed.length > MCP_TOKEN_ID_MAX_LENGTH) {
      return { ok: false, error: "invalid_token_id" };
    }
    tokenId = trimmed;
  }
  let outcome: McpAuditOutcome | undefined;
  if (query.outcome !== undefined && query.outcome !== null && query.outcome !== "") {
    const parsedOutcome = validateMcpAuditOutcome(query.outcome);
    if (!parsedOutcome.ok) {
      return parsedOutcome;
    }
    outcome = parsedOutcome.value;
  }
  const limitResult = parseQueryInt(query.limit, MCP_AUDIT_DEFAULT_LIMIT, 1, MCP_AUDIT_MAX_LIMIT);
  if (!limitResult.ok) {
    return limitResult;
  }
  const offsetResult = parseQueryInt(query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  if (!offsetResult.ok) {
    return offsetResult;
  }
  return {
    ok: true,
    value: {
      tokenId,
      outcome,
      limit: limitResult.value,
      offset: offsetResult.value,
    },
  };
};
