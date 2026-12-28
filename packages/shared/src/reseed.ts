import type { ValidationResult } from "./auth";
import { base64DecodedByteLength, E2EE_DOC_NAME_PATTERN, validateBase64 } from "./e2ee";
import type {
  CreateE2eeDocumentUpdateRequest,
  CreateE2eeSnapshotRequest,
  CreateEncryptionKeyRecordRequest,
} from "./e2ee";

export const RESEED_MAX_DOCUMENTS = 5000;
export const RESEED_MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
export const RESEED_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const RESEED_REASON_MAX_LENGTH = 500;
export const RESEED_IDEMPOTENCY_KEY_MAX_LENGTH = 128;

export interface TeamReseedDocument {
  docName: string;
  update: string;
}

export interface TeamReseedRequest {
  workspaceId: string;
  confirm: true;
  reason: string;
  idempotencyKey: string;
  documents: TeamReseedDocument[];
}

export interface TeamReseedAuditRecord {
  operationId: string;
  workspaceId: string;
  actorUserId: string;
  idempotencyKey: string;
  requestDigest: string;
  outcome: "completed";
  documentCount: number;
  createdAt: string;
  completedAt: string;
}

export interface TeamReseedResponse {
  operation: TeamReseedAuditRecord;
}

export interface TeamReseedAuditListResponse {
  operations: TeamReseedAuditRecord[];
}

/** Encrypted relay payloads only; this bundle must never contain a plaintext key or document. */
export interface PersonalE2eeReseedBundle {
  workspaceId: string;
  keyRecord: CreateEncryptionKeyRecordRequest;
  documents: Array<{
    docName: string;
    snapshot: CreateE2eeSnapshotRequest | null;
    updates: CreateE2eeDocumentUpdateRequest[];
  }>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const isIdentifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(value);

const isTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return false;
  }
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
};

export function validateTeamReseedAuditRecord(
  input: unknown,
): ValidationResult<TeamReseedAuditRecord> {
  if (
    !isObject(input) ||
    !hasExactKeys(input, [
      "operationId",
      "workspaceId",
      "actorUserId",
      "idempotencyKey",
      "requestDigest",
      "outcome",
      "documentCount",
      "createdAt",
      "completedAt",
    ]) ||
    !isIdentifier(input.operationId) ||
    !isIdentifier(input.workspaceId) ||
    !isIdentifier(input.actorUserId) ||
    typeof input.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}(?![\s\S])/.test(input.idempotencyKey) ||
    typeof input.requestDigest !== "string" ||
    !/^[a-f0-9]{64}(?![\s\S])/.test(input.requestDigest) ||
    input.outcome !== "completed" ||
    typeof input.documentCount !== "number" ||
    !Number.isInteger(input.documentCount) ||
    input.documentCount < 1 ||
    input.documentCount > RESEED_MAX_DOCUMENTS ||
    !isTimestamp(input.createdAt) ||
    !isTimestamp(input.completedAt) ||
    input.completedAt < input.createdAt
  ) {
    return { ok: false, error: "reseed_audit_record_invalid" };
  }
  return {
    ok: true,
    value: {
      operationId: input.operationId,
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      idempotencyKey: input.idempotencyKey,
      requestDigest: input.requestDigest,
      outcome: input.outcome,
      documentCount: input.documentCount,
      createdAt: input.createdAt,
      completedAt: input.completedAt,
    },
  };
}

export function validateTeamReseedResponse(input: unknown): ValidationResult<TeamReseedResponse> {
  if (!isObject(input) || !hasExactKeys(input, ["operation"])) {
    return { ok: false, error: "reseed_response_invalid" };
  }
  const operation = validateTeamReseedAuditRecord(input.operation);
  return operation.ok
    ? { ok: true, value: { operation: operation.value } }
    : { ok: false, error: "reseed_response_invalid" };
}

export function validateTeamReseedAuditListResponse(
  input: unknown,
): ValidationResult<TeamReseedAuditListResponse> {
  if (
    !isObject(input) ||
    !hasExactKeys(input, ["operations"]) ||
    !Array.isArray(input.operations)
  ) {
    return { ok: false, error: "reseed_audit_list_invalid" };
  }
  const operations: TeamReseedAuditRecord[] = [];
  for (const item of input.operations) {
    const operation = validateTeamReseedAuditRecord(item);
    if (!operation.ok) {
      return { ok: false, error: "reseed_audit_list_invalid" };
    }
    operations.push(operation.value);
  }
  return { ok: true, value: { operations } };
}

/** Validates the wire shape and size, not Yjs syntax or entity ownership. */
export function validateTeamReseedRequest(input: unknown): ValidationResult<TeamReseedRequest> {
  if (
    !isObject(input) ||
    !hasExactKeys(input, ["workspaceId", "confirm", "reason", "idempotencyKey", "documents"])
  ) {
    return { ok: false, error: "reseed_request_invalid" };
  }
  if (
    typeof input.workspaceId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(input.workspaceId) ||
    input.confirm !== true ||
    typeof input.reason !== "string" ||
    input.reason.trim().length === 0 ||
    input.reason.length > RESEED_REASON_MAX_LENGTH ||
    typeof input.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}(?![\s\S])/.test(input.idempotencyKey)
  ) {
    return { ok: false, error: "reseed_confirmation_invalid" };
  }
  if (
    !Array.isArray(input.documents) ||
    input.documents.length === 0 ||
    input.documents.length > RESEED_MAX_DOCUMENTS
  ) {
    return { ok: false, error: "reseed_documents_invalid" };
  }
  const documents: TeamReseedDocument[] = [];
  const names = new Set<string>();
  let totalBytes = 0;
  for (const document of input.documents) {
    if (
      !isObject(document) ||
      !hasExactKeys(document, ["docName", "update"]) ||
      typeof document.docName !== "string" ||
      !E2EE_DOC_NAME_PATTERN.test(document.docName) ||
      /[\r\n\u2028\u2029]/.test(document.docName) ||
      names.has(document.docName) ||
      (document.docName.startsWith("workspace:") &&
        document.docName !== `workspace:${input.workspaceId}`)
    ) {
      return { ok: false, error: "reseed_document_invalid" };
    }
    if (typeof document.update !== "string" || /[\r\n\u2028\u2029]/.test(document.update)) {
      return { ok: false, error: "reseed_update_invalid" };
    }
    const update = validateBase64(document.update, {
      minBytes: 1,
      maxBytes: RESEED_MAX_DOCUMENT_BYTES,
    });
    if (!update.ok) {
      return { ok: false, error: "reseed_update_invalid" };
    }
    totalBytes += base64DecodedByteLength(update.value);
    if (totalBytes > RESEED_MAX_TOTAL_BYTES) {
      return { ok: false, error: "reseed_total_size_exceeded" };
    }
    names.add(document.docName);
    documents.push({ docName: document.docName, update: update.value });
  }
  if (!names.has(`workspace:${input.workspaceId}`)) {
    return { ok: false, error: "reseed_workspace_document_required" };
  }
  return {
    ok: true,
    value: {
      workspaceId: input.workspaceId,
      confirm: true,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
      documents,
    },
  };
}
