import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  decodeBase64Bytes,
  RESEED_MAX_DOCUMENT_BYTES,
  RESEED_MAX_TOTAL_BYTES,
  validateParent,
  validateTeamReseedRequest,
  type TeamReseedAuditListResponse,
  type TeamReseedAuditRecord,
  type TeamReseedRequest,
} from "@kanset/shared";
import * as Y from "yjs";
import { HttpError } from "../errors";
import { recalculateWorkspaceNoteLinks } from "../notes/links";
import { parseDocumentName } from "../sync/acl";
import { stripTaskServerOrigin, SyncMaterializer } from "../sync/materializer";
import { syncStateChecksum } from "../sync/persistence";
import type { SyncAccessRevoker, SyncDocumentKind } from "../sync/registry";

export const RESEED_AUDIT_DEFAULT_LIMIT = 50;
export const RESEED_AUDIT_MAX_LIMIT = 200;
export const RESEED_BODY_MAX_BYTES = Math.ceil(RESEED_MAX_TOTAL_BYTES / 3) * 4 + 2 * 1024 * 1024;

export type ReseedErrorCode =
  | "invalid_input"
  | "payload_too_large"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "workspace_mismatch"
  | "reseed_request_invalid"
  | "reseed_confirmation_invalid"
  | "reseed_documents_invalid"
  | "reseed_document_invalid"
  | "reseed_update_invalid"
  | "reseed_total_size_exceeded"
  | "reseed_workspace_document_required"
  | "reseed_invalid_yjs_update"
  | "reseed_idempotency_conflict"
  | "reseed_cross_workspace_conflict"
  | "reseed_project_not_found"
  | "reseed_user_not_found"
  | "reseed_apply_failed"
  | "service_unavailable";

export class ReseedError extends HttpError {
  readonly code: ReseedErrorCode;

  constructor(code: ReseedErrorCode, status: number) {
    super(code, status);
    this.name = "ReseedError";
    this.code = code;
  }
}

export interface ReseedServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
}

export interface ReseedAuditListQuery {
  readonly limit?: string;
  readonly offset?: string;
}

export interface ReseedOperationResult {
  readonly operation: TeamReseedAuditRecord;
  readonly replayed: boolean;
}

interface WorkspaceAccessRow {
  id: string;
  kind: string;
  role: string | null;
}

interface ReseedOperationRow {
  operation_id: string;
  workspace_id: string;
  actor_user_id: string;
  idempotency_key: string;
  request_digest: string;
  outcome: "completed";
  document_count: number;
  created_at: string;
  completed_at: string;
}

interface ValidatedReseedDoc {
  readonly docName: string;
  readonly kind: SyncDocumentKind;
  readonly entityId: string;
  readonly rawBytes: Uint8Array;
  readonly storeBytes: Uint8Array;
  readonly doc: Y.Doc;
}

const RESEED_DOCUMENT_ORDER: Record<SyncDocumentKind, number> = {
  workspace: 0,
  project: 1,
  task: 2,
  note: 3,
  view: 4,
};

const VIEW_KINDS = new Set(["board", "table", "calendar"]);
const VIEW_SCOPE_KINDS = new Set(["project", "selected_projects", "workspace"]);

const RESEED_AUDIT_SELECT =
  "SELECT operation_id, workspace_id, actor_user_id, idempotency_key, request_digest, " +
  "outcome, document_count, created_at, completed_at FROM reseed_operations ";

const UPSERT_YJS_DOCUMENT_SQL =
  "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
  "VALUES (?, ?, 1, ?, ?) " +
  "ON CONFLICT(document_name) DO UPDATE SET " +
  "state = excluded.state, " +
  "version = yjs_documents.version + 1, " +
  "checksum = excluded.checksum, " +
  "updated_at = excluded.updated_at";

const toAuditDto = (row: ReseedOperationRow): TeamReseedAuditRecord => ({
  operationId: row.operation_id,
  workspaceId: row.workspace_id,
  actorUserId: row.actor_user_id,
  idempotencyKey: row.idempotency_key,
  requestDigest: row.request_digest,
  outcome: row.outcome,
  documentCount: Number(row.document_count),
  createdAt: row.created_at,
  completedAt: row.completed_at,
});

const has = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toPlain = (value: unknown): unknown => {
  if (value instanceof Y.Map) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of value.entries()) {
      result[key] = toPlain(item);
    }
    return result;
  }
  if (value instanceof Y.Array) {
    return value.toArray().map(toPlain);
  }
  return value;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  const plain = toPlain(value);
  return isRecord(plain) ? plain : null;
};

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const getSharedMap = (doc: Y.Doc, name: string): Y.Map<unknown> | null => {
  if (!doc.share.has(name)) {
    return null;
  }
  const type = doc.share.get(name);
  if (type instanceof Y.Map) {
    return type;
  }
  const raw = type as unknown as { ctor: unknown; _start?: unknown };
  raw.ctor = (type as unknown as { constructor: unknown }).constructor;
  if (raw.ctor === Y.AbstractType && raw._start === null) {
    return doc.getMap(name);
  }
  return null;
};

const getSharedArray = (doc: Y.Doc, name: string): Y.Array<unknown> | null => {
  if (!doc.share.has(name)) {
    return null;
  }
  const type = doc.share.get(name);
  if (type instanceof Y.Array) {
    return type;
  }
  const raw = type as unknown as { ctor: unknown; _map?: { size: number } };
  raw.ctor = (type as unknown as { constructor: unknown }).constructor;
  if (raw.ctor === Y.AbstractType && raw._map?.size === 0) {
    return doc.getArray(name);
  }
  return null;
};

const readConsistentString = (
  record: Record<string, unknown>,
  camelKey: string,
  snakeKey: string,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } => {
  const hasCamel = has(record, camelKey) && record[camelKey] !== undefined;
  const hasSnake = has(record, snakeKey) && record[snakeKey] !== undefined;
  if (!hasCamel && !hasSnake) {
    return { ok: true, value: undefined };
  }
  const camelVal = hasCamel ? nonEmptyString(record[camelKey]) : undefined;
  const snakeVal = hasSnake ? nonEmptyString(record[snakeKey]) : undefined;
  if (hasCamel && camelVal === undefined) {
    return { ok: false };
  }
  if (hasSnake && snakeVal === undefined) {
    return { ok: false };
  }
  if (hasCamel && hasSnake && camelVal !== snakeVal) {
    return { ok: false };
  }
  return { ok: true, value: camelVal ?? snakeVal };
};

const nullableId = (value: unknown): string | null | undefined => {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readStrictNullableProjectId = (
  meta: Record<string, unknown>,
): {
  readonly present: boolean;
  readonly valid: boolean;
  readonly value: string | null | undefined;
} => {
  const hasCamel = has(meta, "projectId");
  const hasSnake = has(meta, "project_id");
  if (!hasCamel && !hasSnake) {
    return { present: false, valid: true, value: undefined };
  }
  const camelVal = hasCamel ? nullableId(meta.projectId) : undefined;
  const snakeVal = hasSnake ? nullableId(meta.project_id) : undefined;
  if ((hasCamel && camelVal === undefined) || (hasSnake && snakeVal === undefined)) {
    return { present: true, valid: false, value: undefined };
  }
  if (hasCamel && hasSnake && camelVal !== snakeVal) {
    return { present: true, valid: false, value: undefined };
  }
  return { present: true, valid: true, value: hasCamel ? camelVal : snakeVal };
};

const parseScopeProjectIdList = (
  raw: unknown,
): { readonly ok: true; readonly ids: string[] } | { readonly ok: false } => {
  const plain = toPlain(raw);
  let items: unknown;
  if (Array.isArray(plain)) {
    items = plain;
  } else if (typeof plain === "string") {
    try {
      items = JSON.parse(plain) as unknown;
    } catch {
      return { ok: false };
    }
  } else {
    return { ok: false };
  }
  if (!Array.isArray(items)) {
    return { ok: false };
  }
  const ids: string[] = [];
  for (const item of items) {
    const id = nonEmptyString(item);
    if (!id) {
      return { ok: false };
    }
    ids.push(id);
  }
  return { ok: true, ids };
};

const parseScopeProjectIds = (
  meta: Record<string, unknown>,
): { readonly ok: true; readonly ids: string[] } | { readonly ok: false } => {
  const hasCamel = has(meta, "scopeProjectIds") && meta.scopeProjectIds !== undefined;
  const hasSnake = has(meta, "scope_project_ids") && meta.scope_project_ids !== undefined;
  if (!hasCamel && !hasSnake) {
    return { ok: true, ids: [] };
  }
  const camelParsed = hasCamel ? parseScopeProjectIdList(meta.scopeProjectIds) : null;
  if (camelParsed && !camelParsed.ok) {
    return { ok: false };
  }
  const snakeParsed = hasSnake ? parseScopeProjectIdList(meta.scope_project_ids) : null;
  if (snakeParsed && !snakeParsed.ok) {
    return { ok: false };
  }
  if (camelParsed && snakeParsed) {
    if (
      camelParsed.ids.length !== snakeParsed.ids.length ||
      camelParsed.ids.some((id, index) => id !== snakeParsed.ids[index])
    ) {
      return { ok: false };
    }
  }
  return camelParsed ?? snakeParsed ?? { ok: true, ids: [] };
};

const parseHumanIdNumberCaseInsensitive = (prefix: string, humanId: string): number | null => {
  const expectedPrefix = `${prefix.toUpperCase()}-`;
  const upperHumanId = humanId.toUpperCase();
  if (!upperHumanId.startsWith(expectedPrefix)) {
    return null;
  }
  const suffix = humanId.slice(expectedPrefix.length);
  if (!/^\d+$/.test(suffix)) {
    return null;
  }
  const parsed = Number(suffix);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
};

const extractPendingTaskParent = (taskId: string, doc: Y.Doc): string | null => {
  const fieldsType = getSharedMap(doc, "fields");
  const fields = fieldsType ? asRecord(fieldsType) : null;
  if (!fields || (!has(fields, "parentId") && !has(fields, "parent_id"))) {
    return null;
  }
  const raw =
    has(fields, "parentId") && fields.parentId !== undefined ? fields.parentId : fields.parent_id;
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed !== taskId ? trimmed : null;
};

const computeRequestDigest = (
  workspaceId: string,
  reason: string,
  sortedDocs: readonly { readonly docName: string; readonly rawBytes: Uint8Array }[],
): string => {
  const hash = createHash("sha256");
  const updatePart = (value: string | Uint8Array): void => {
    const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
    const len = Buffer.alloc(8);
    len.writeBigUInt64BE(BigInt(bytes.byteLength), 0);
    hash.update(len);
    hash.update(bytes);
  };
  updatePart("kanset-team-reseed-v1");
  updatePart(workspaceId);
  updatePart(reason);
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32BE(sortedDocs.length, 0);
  hash.update(countBuf);
  for (const doc of sortedDocs) {
    updatePart(doc.docName);
    updatePart(doc.rawBytes);
  }
  return hash.digest("hex");
};

const parseAuditPagination = (
  query: ReseedAuditListQuery,
): { readonly limit: number; readonly offset: number } => {
  let limit = RESEED_AUDIT_DEFAULT_LIMIT;
  if (query.limit !== undefined && query.limit.trim().length > 0) {
    const trimmed = query.limit.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ReseedError("invalid_input", 400);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > RESEED_AUDIT_MAX_LIMIT) {
      throw new ReseedError("invalid_input", 400);
    }
    limit = parsed;
  }
  let offset = 0;
  if (query.offset !== undefined && query.offset.trim().length > 0) {
    const trimmed = query.offset.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ReseedError("invalid_input", 400);
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new ReseedError("invalid_input", 400);
    }
    offset = parsed;
  }
  return { limit, offset };
};

export class ReseedService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;

  constructor(options: ReseedServiceOptions) {
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
    this.revoker = options.revoker;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private userExists(userId: string): boolean {
    return this.db.prepare("SELECT 1 AS ok FROM users WHERE id = ?").get(userId) !== undefined;
  }

  assertTeamOwner(userId: string, workspaceId: string): void {
    const row = this.db
      .prepare(
        "SELECT w.id, w.kind, wm.role FROM workspaces w " +
          "LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "WHERE w.id = ?",
      )
      .get(userId, workspaceId) as unknown as WorkspaceAccessRow | undefined;
    if (!row || row.role === null) {
      throw new ReseedError("workspace_not_found", 404);
    }
    if (row.kind !== "team") {
      throw new ReseedError("workspace_not_team", 400);
    }
    if (row.role !== "owner") {
      throw new ReseedError("forbidden", 403);
    }
  }

  private findOperationByIdempotencyKey(
    workspaceId: string,
    idempotencyKey: string,
  ): ReseedOperationRow | undefined {
    return this.db
      .prepare(`${RESEED_AUDIT_SELECT} WHERE workspace_id = ? AND idempotency_key = ?`)
      .get(workspaceId, idempotencyKey) as unknown as ReseedOperationRow | undefined;
  }

  listAudit(
    userId: string,
    workspaceId: string,
    query: ReseedAuditListQuery = {},
  ): TeamReseedAuditListResponse {
    this.assertTeamOwner(userId, workspaceId);
    const { limit, offset } = parseAuditPagination(query);
    const rows = this.db
      .prepare(
        `${RESEED_AUDIT_SELECT} WHERE workspace_id = ? ` +
          "ORDER BY created_at DESC, operation_id DESC LIMIT ? OFFSET ?",
      )
      .all(workspaceId, limit, offset) as unknown as ReseedOperationRow[];
    return { operations: rows.map(toAuditDto) };
  }

  reseedWorkspace(
    actorUserId: string,
    workspaceId: string,
    rawBody: unknown,
  ): ReseedOperationResult {
    this.assertTeamOwner(actorUserId, workspaceId);

    const validation = validateTeamReseedRequest(rawBody);
    if (!validation.ok) {
      throw new ReseedError(validation.error as ReseedErrorCode, 400);
    }
    const request: TeamReseedRequest = validation.value;
    if (request.workspaceId !== workspaceId) {
      throw new ReseedError("workspace_mismatch", 400);
    }

    const decodedEntries = request.documents
      .map((entry) => {
        const parsed = parseDocumentName(entry.docName);
        if (!parsed) {
          throw new ReseedError("reseed_document_invalid", 400);
        }
        let rawBytes: Uint8Array;
        try {
          rawBytes = decodeBase64Bytes(entry.update);
        } catch {
          throw new ReseedError("reseed_update_invalid", 400);
        }
        if (rawBytes.byteLength === 0 || rawBytes.byteLength > RESEED_MAX_DOCUMENT_BYTES) {
          throw new ReseedError("reseed_update_invalid", 400);
        }
        return {
          docName: entry.docName,
          kind: parsed.kind,
          entityId: parsed.id,
          rawBytes,
        };
      })
      .sort((a, b) => a.docName.localeCompare(b.docName));

    const requestDigest = computeRequestDigest(workspaceId, request.reason, decodedEntries);

    const existingBefore = this.findOperationByIdempotencyKey(workspaceId, request.idempotencyKey);
    if (existingBefore) {
      if (existingBefore.request_digest === requestDigest) {
        return { operation: toAuditDto(existingBefore), replayed: true };
      }
      throw new ReseedError("reseed_idempotency_conflict", 409);
    }

    const validatedDocs: ValidatedReseedDoc[] = [];
    const docsToDestroy: Y.Doc[] = [];
    try {
      for (const entry of decodedEntries) {
        const doc = new Y.Doc();
        docsToDestroy.push(doc);
        try {
          Y.applyUpdate(doc, entry.rawBytes);
        } catch {
          throw new ReseedError("reseed_invalid_yjs_update", 400);
        }
        validatedDocs.push({
          docName: entry.docName,
          kind: entry.kind,
          entityId: entry.entityId,
          rawBytes: entry.rawBytes,
          storeBytes: entry.rawBytes,
          doc,
        });
      }

      const bundleProjectIds = this.validateBundleOwnership(workspaceId, validatedDocs);

      // Strip any client-supplied serverOrigin from task snapshots before storing or materializing.
      const preparedDocs: ValidatedReseedDoc[] = validatedDocs.map((entry) => {
        if (entry.kind !== "task") {
          return entry;
        }
        const stripped = stripTaskServerOrigin(entry.doc);
        if (!stripped.stripped) {
          return entry;
        }
        if (stripped.ownsDoc) {
          docsToDestroy.push(stripped.doc);
        }
        const storeBytes = Y.encodeStateAsUpdate(stripped.doc);
        return {
          ...entry,
          storeBytes,
          doc: stripped.doc,
        };
      });

      const orderedDocs = [...preparedDocs].sort((left, right) => {
        const kindDiff = RESEED_DOCUMENT_ORDER[left.kind] - RESEED_DOCUMENT_ORDER[right.kind];
        if (kindDiff !== 0) {
          return kindDiff;
        }
        return left.docName.localeCompare(right.docName);
      });

      const timestamp = this.nowIso();
      const materializer = new SyncMaterializer({ db: this.db, now: () => new Date(timestamp) });
      let operation: TeamReseedAuditRecord;
      let replayed = false;

      this.db.exec("BEGIN IMMEDIATE");
      try {
        const existingInTx = this.findOperationByIdempotencyKey(
          workspaceId,
          request.idempotencyKey,
        );
        if (existingInTx) {
          this.db.exec("ROLLBACK");
          if (existingInTx.request_digest === requestDigest) {
            return { operation: toAuditDto(existingInTx), replayed: true };
          }
          throw new ReseedError("reseed_idempotency_conflict", 409);
        }

        const upsertDoc = this.db.prepare(UPSERT_YJS_DOCUMENT_SQL);
        for (const entry of orderedDocs) {
          const state = new Uint8Array(entry.storeBytes);
          const checksum = syncStateChecksum(state);
          upsertDoc.run(entry.docName, state, checksum, timestamp);
        }

        const pendingTaskParents: { taskId: string; parentId: string }[] = [];
        for (const entry of orderedDocs) {
          const result = materializer.applyDocument(entry.docName, entry.doc, timestamp, {
            skipAutomations: true,
            skipNotifications: true,
            skipNoteLinks: true,
            untrustedReseed: true,
            expectedWorkspaceId: workspaceId,
          });
          if (!result.applied) {
            if (result.reason === "workspace_mismatch") {
              throw new ReseedError("reseed_cross_workspace_conflict", 409);
            }
            throw new ReseedError("reseed_apply_failed", 400);
          }
          if (entry.kind === "task") {
            const parentId = extractPendingTaskParent(entry.entityId, entry.doc);
            if (parentId !== null) {
              pendingTaskParents.push({ taskId: entry.entityId, parentId });
            }
          }
        }

        const getTaskOwnership = this.db.prepare(
          "SELECT workspace_id, project_id, parent_id FROM tasks WHERE id = ?",
        );
        for (const pending of pendingTaskParents) {
          const task = getTaskOwnership.get(pending.taskId) as
            { workspace_id: string; project_id: string; parent_id: string | null } | undefined;
          const parent = getTaskOwnership.get(pending.parentId) as
            { workspace_id: string; project_id: string; parent_id: string | null } | undefined;
          if (
            task &&
            parent &&
            task.workspace_id === workspaceId &&
            parent.workspace_id === workspaceId &&
            parent.project_id === task.project_id &&
            task.parent_id !== pending.parentId &&
            validateParent({
              taskId: pending.taskId,
              parentId: pending.parentId,
              getParentId: (id) => {
                const row = getTaskOwnership.get(id) as
                  | { workspace_id: string; project_id: string; parent_id: string | null }
                  | undefined;
                return row && row.workspace_id === workspaceId ? row.parent_id : null;
              },
            }).ok
          ) {
            this.db
              .prepare("UPDATE tasks SET parent_id = ?, updated_at = ? WHERE id = ?")
              .run(pending.parentId, timestamp, pending.taskId);
          }
        }

        recalculateWorkspaceNoteLinks(this.db, workspaceId, timestamp);
        this.reconcileProjectTaskCounters(workspaceId, bundleProjectIds);

        const operationId = randomUUID();
        this.db
          .prepare(
            "INSERT INTO reseed_operations (operation_id, workspace_id, actor_user_id, " +
              "idempotency_key, request_digest, reason, outcome, document_count, created_at, " +
              "completed_at) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?)",
          )
          .run(
            operationId,
            workspaceId,
            actorUserId,
            request.idempotencyKey,
            requestDigest,
            request.reason,
            orderedDocs.length,
            timestamp,
            timestamp,
          );

        operation = {
          operationId,
          workspaceId,
          actorUserId,
          idempotencyKey: request.idempotencyKey,
          requestDigest,
          outcome: "completed",
          documentCount: orderedDocs.length,
          createdAt: timestamp,
          completedAt: timestamp,
        };
        replayed = false;

        this.db.exec("COMMIT");
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // rollback is best-effort when transaction is already closed
        }
        throw error;
      }

      if (!replayed) {
        this.revoker?.revokeWorkspace(workspaceId);
      }

      return { operation, replayed };
    } finally {
      for (const doc of docsToDestroy) {
        doc.destroy();
      }
    }
  }

  private assertProjectRefBelongsToWorkspace(
    projectId: string,
    targetWorkspaceId: string,
    bundleProjectIds: ReadonlySet<string>,
  ): void {
    if (bundleProjectIds.has(projectId)) {
      return;
    }
    const existing = this.db
      .prepare("SELECT workspace_id FROM projects WHERE id = ?")
      .get(projectId) as { workspace_id: string } | undefined;
    if (!existing) {
      throw new ReseedError("reseed_project_not_found", 400);
    }
    if (existing.workspace_id !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
  }

  private validateBundleOwnership(
    targetWorkspaceId: string,
    docs: readonly ValidatedReseedDoc[],
  ): Set<string> {
    const bundleProjectIds = new Set<string>();

    // Pass 1: validate workspace/project documents and collect declared project IDs.
    for (const entry of docs) {
      if (entry.kind === "workspace") {
        if (entry.entityId !== targetWorkspaceId) {
          throw new ReseedError("reseed_cross_workspace_conflict", 409);
        }
        if (entry.doc.share.has("meta")) {
          const metaMap = getSharedMap(entry.doc, "meta");
          if (!metaMap) {
            throw new ReseedError("reseed_document_invalid", 400);
          }
          const meta = asRecord(metaMap) ?? {};
          if (
            has(meta, "id") &&
            meta.id !== undefined &&
            nonEmptyString(meta.id) !== targetWorkspaceId
          ) {
            throw new ReseedError("reseed_document_invalid", 400);
          }
          const declaredWorkspace = readConsistentString(meta, "workspaceId", "workspace_id");
          if (!declaredWorkspace.ok) {
            throw new ReseedError("reseed_document_invalid", 400);
          }
          if (
            declaredWorkspace.value !== undefined &&
            declaredWorkspace.value !== targetWorkspaceId
          ) {
            throw new ReseedError("reseed_cross_workspace_conflict", 409);
          }
        }
        continue;
      }

      if (entry.kind === "project") {
        const existingProject = this.db
          .prepare("SELECT workspace_id FROM projects WHERE id = ?")
          .get(entry.entityId) as { workspace_id: string } | undefined;
        if (existingProject && existingProject.workspace_id !== targetWorkspaceId) {
          throw new ReseedError("reseed_cross_workspace_conflict", 409);
        }
        if (entry.doc.share.has("meta") && !getSharedMap(entry.doc, "meta")) {
          throw new ReseedError("reseed_document_invalid", 400);
        }
        const meta = asRecord(getSharedMap(entry.doc, "meta")) ?? {};
        if (
          has(meta, "id") &&
          meta.id !== undefined &&
          nonEmptyString(meta.id) !== entry.entityId
        ) {
          throw new ReseedError("reseed_document_invalid", 400);
        }
        const declaredWorkspace = readConsistentString(meta, "workspaceId", "workspace_id");
        if (!declaredWorkspace.ok) {
          throw new ReseedError("reseed_document_invalid", 400);
        }
        if (
          declaredWorkspace.value !== undefined &&
          declaredWorkspace.value !== targetWorkspaceId
        ) {
          throw new ReseedError("reseed_cross_workspace_conflict", 409);
        }
        if (!existingProject) {
          const name = nonEmptyString(meta.name);
          const prefix = nonEmptyString(meta.prefix);
          if (!name || !prefix) {
            throw new ReseedError("reseed_document_invalid", 400);
          }
        }
        if (entry.doc.share.has("columns")) {
          const columns = getSharedArray(entry.doc, "columns");
          if (!columns) {
            throw new ReseedError("reseed_document_invalid", 400);
          }
          for (const rawCol of columns.toArray()) {
            const col = asRecord(rawCol);
            const colId = col ? nonEmptyString(col.id ?? col.columnId) : undefined;
            if (!colId) {
              continue;
            }
            const existingCol = this.db
              .prepare("SELECT workspace_id, project_id FROM columns WHERE id = ?")
              .get(colId) as { workspace_id: string; project_id: string } | undefined;
            if (
              existingCol &&
              (existingCol.workspace_id !== targetWorkspaceId ||
                existingCol.project_id !== entry.entityId)
            ) {
              throw new ReseedError("reseed_cross_workspace_conflict", 409);
            }
          }
        }
        if (entry.doc.share.has("roles")) {
          const roles = getSharedArray(entry.doc, "roles");
          if (!roles) {
            throw new ReseedError("reseed_document_invalid", 400);
          }
          for (const rawRole of roles.toArray()) {
            const role = asRecord(rawRole);
            const roleId = role ? nonEmptyString(role.id) : undefined;
            if (!roleId) {
              continue;
            }
            const existingRole = this.db
              .prepare("SELECT workspace_id, project_id FROM project_roles WHERE id = ?")
              .get(roleId) as { workspace_id: string; project_id: string } | undefined;
            if (
              existingRole &&
              (existingRole.workspace_id !== targetWorkspaceId ||
                existingRole.project_id !== entry.entityId)
            ) {
              throw new ReseedError("reseed_cross_workspace_conflict", 409);
            }
          }
        }
        bundleProjectIds.add(entry.entityId);
      }
    }

    // Pass 2: validate task, note, and view ownership and cross-entity references.
    for (const entry of docs) {
      if (entry.kind === "task") {
        this.validateTaskOwnership(targetWorkspaceId, entry, bundleProjectIds);
      } else if (entry.kind === "note") {
        this.validateNoteOwnership(targetWorkspaceId, entry, bundleProjectIds);
      } else if (entry.kind === "view") {
        this.validateViewOwnership(targetWorkspaceId, entry, bundleProjectIds);
      }
    }

    return bundleProjectIds;
  }

  private validateTaskOwnership(
    targetWorkspaceId: string,
    entry: ValidatedReseedDoc,
    bundleProjectIds: ReadonlySet<string>,
  ): void {
    const existingTask = this.db
      .prepare("SELECT workspace_id, project_id FROM tasks WHERE id = ?")
      .get(entry.entityId) as { workspace_id: string; project_id: string } | undefined;
    if (existingTask && existingTask.workspace_id !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
    if (entry.doc.share.has("fields") && !getSharedMap(entry.doc, "fields")) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    const fields = asRecord(getSharedMap(entry.doc, "fields")) ?? {};
    if (
      has(fields, "id") &&
      fields.id !== undefined &&
      nonEmptyString(fields.id) !== entry.entityId
    ) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    const declaredWorkspace = readConsistentString(fields, "workspaceId", "workspace_id");
    if (!declaredWorkspace.ok) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    if (declaredWorkspace.value !== undefined && declaredWorkspace.value !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
    const declaredProject = readConsistentString(fields, "projectId", "project_id");
    if (!declaredProject.ok) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    if (existingTask) {
      if (
        declaredProject.value !== undefined &&
        declaredProject.value !== existingTask.project_id
      ) {
        this.assertProjectRefBelongsToWorkspace(
          declaredProject.value,
          targetWorkspaceId,
          bundleProjectIds,
        );
        throw new ReseedError("reseed_document_invalid", 400);
      }
    } else {
      if (!declaredProject.value) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      this.assertProjectRefBelongsToWorkspace(
        declaredProject.value,
        targetWorkspaceId,
        bundleProjectIds,
      );
      const humanId = readConsistentString(fields, "humanId", "human_id");
      const createdBy = readConsistentString(fields, "createdBy", "created_by");
      const title = nonEmptyString(fields.title);
      if (!humanId.ok || !humanId.value || !title || !createdBy.ok || !createdBy.value) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      if (!this.userExists(createdBy.value)) {
        throw new ReseedError("reseed_user_not_found", 400);
      }
    }

    if (entry.doc.share.has("checklists")) {
      const checklists = getSharedArray(entry.doc, "checklists");
      if (!checklists) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      for (const rawChecklist of checklists.toArray()) {
        const checklist = asRecord(rawChecklist);
        const checklistId = checklist ? nonEmptyString(checklist.id) : undefined;
        if (!checklistId) {
          continue;
        }
        const existingChecklist = this.db
          .prepare("SELECT task_id FROM checklists WHERE id = ?")
          .get(checklistId) as { task_id: string } | undefined;
        if (existingChecklist && existingChecklist.task_id !== entry.entityId) {
          throw new ReseedError("reseed_cross_workspace_conflict", 409);
        }
        const items = checklist ? toPlain(checklist.items) : undefined;
        if (Array.isArray(items)) {
          for (const rawItem of items) {
            const item = asRecord(rawItem);
            const itemId = item ? nonEmptyString(item.id) : undefined;
            if (!itemId) {
              continue;
            }
            const existingItem = this.db
              .prepare("SELECT task_id, checklist_id FROM checklist_items WHERE id = ?")
              .get(itemId) as { task_id: string; checklist_id: string } | undefined;
            if (
              existingItem &&
              (existingItem.task_id !== entry.entityId || existingItem.checklist_id !== checklistId)
            ) {
              throw new ReseedError("reseed_cross_workspace_conflict", 409);
            }
          }
        }
      }
    }

    if (entry.doc.share.has("comments")) {
      const comments = getSharedArray(entry.doc, "comments");
      if (!comments) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      for (const rawComment of comments.toArray()) {
        const comment = asRecord(rawComment);
        const commentId = comment ? nonEmptyString(comment.id) : undefined;
        if (!commentId) {
          continue;
        }
        const existingComment = this.db
          .prepare("SELECT task_id FROM comments WHERE id = ?")
          .get(commentId) as { task_id: string } | undefined;
        if (existingComment && existingComment.task_id !== entry.entityId) {
          throw new ReseedError("reseed_cross_workspace_conflict", 409);
        }
      }
    }
  }

  private validateNoteOwnership(
    targetWorkspaceId: string,
    entry: ValidatedReseedDoc,
    bundleProjectIds: ReadonlySet<string>,
  ): void {
    const existingNote = this.db
      .prepare("SELECT workspace_id FROM notes WHERE id = ?")
      .get(entry.entityId) as { workspace_id: string } | undefined;
    if (existingNote && existingNote.workspace_id !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
    if (entry.doc.share.has("meta") && !getSharedMap(entry.doc, "meta")) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    const meta = asRecord(getSharedMap(entry.doc, "meta")) ?? {};
    if (has(meta, "id") && meta.id !== undefined && nonEmptyString(meta.id) !== entry.entityId) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    const declaredWorkspace = readConsistentString(meta, "workspaceId", "workspace_id");
    if (!declaredWorkspace.ok) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    if (declaredWorkspace.value !== undefined && declaredWorkspace.value !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
    const projectField = readStrictNullableProjectId(meta);
    if (!projectField.valid) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    if (projectField.present && projectField.value !== null && projectField.value !== undefined) {
      this.assertProjectRefBelongsToWorkspace(
        projectField.value,
        targetWorkspaceId,
        bundleProjectIds,
      );
    }
    if (!existingNote) {
      if (!projectField.present) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      const createdBy = readConsistentString(meta, "createdBy", "created_by");
      const title = nonEmptyString(meta.title);
      if (!title || !createdBy.ok || !createdBy.value) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      if (!this.userExists(createdBy.value)) {
        throw new ReseedError("reseed_user_not_found", 400);
      }
    }
  }

  private validateViewOwnership(
    targetWorkspaceId: string,
    entry: ValidatedReseedDoc,
    bundleProjectIds: ReadonlySet<string>,
  ): void {
    const existingView = this.db
      .prepare("SELECT workspace_id FROM saved_views WHERE id = ?")
      .get(entry.entityId) as { workspace_id: string } | undefined;
    if (existingView && existingView.workspace_id !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
    if (entry.doc.share.has("meta") && !getSharedMap(entry.doc, "meta")) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    const meta = asRecord(getSharedMap(entry.doc, "meta")) ?? {};
    if (has(meta, "id") && meta.id !== undefined && nonEmptyString(meta.id) !== entry.entityId) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    const declaredWorkspace = readConsistentString(meta, "workspaceId", "workspace_id");
    if (!declaredWorkspace.ok) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    if (declaredWorkspace.value !== undefined && declaredWorkspace.value !== targetWorkspaceId) {
      throw new ReseedError("reseed_cross_workspace_conflict", 409);
    }
    const scopeProjectIds = parseScopeProjectIds(meta);
    if (!scopeProjectIds.ok) {
      throw new ReseedError("reseed_document_invalid", 400);
    }
    for (const pid of scopeProjectIds.ids) {
      this.assertProjectRefBelongsToWorkspace(pid, targetWorkspaceId, bundleProjectIds);
    }
    if (!existingView) {
      const name = nonEmptyString(meta.name);
      const kind = typeof meta.kind === "string" ? meta.kind : undefined;
      const scopeKind = readConsistentString(meta, "scopeKind", "scope_kind");
      const createdBy = readConsistentString(meta, "createdBy", "created_by");
      if (
        !name ||
        !kind ||
        !VIEW_KINDS.has(kind) ||
        !scopeKind.ok ||
        !scopeKind.value ||
        !VIEW_SCOPE_KINDS.has(scopeKind.value) ||
        !createdBy.ok ||
        !createdBy.value
      ) {
        throw new ReseedError("reseed_document_invalid", 400);
      }
      if (!this.userExists(createdBy.value)) {
        throw new ReseedError("reseed_user_not_found", 400);
      }
    }
  }

  private reconcileProjectTaskCounters(
    workspaceId: string,
    _bundleProjectIds: ReadonlySet<string>,
  ): void {
    const projects = this.db
      .prepare("SELECT id, prefix FROM projects WHERE workspace_id = ?")
      .all(workspaceId) as unknown as { id: string; prefix: string }[];
    const listTasks = this.db.prepare(
      "SELECT human_id FROM tasks WHERE project_id = ? AND workspace_id = ?",
    );
    const upsertCounter = this.db.prepare(
      "INSERT INTO project_task_counters (project_id, last_number) VALUES (?, ?) " +
        "ON CONFLICT(project_id) DO UPDATE " +
        "SET last_number = MAX(last_number, excluded.last_number)",
    );
    for (const project of projects) {
      const taskRows = listTasks.all(project.id, workspaceId) as unknown as {
        human_id: string;
      }[];
      let maxNumber = 0;
      for (const taskRow of taskRows) {
        const parsed = parseHumanIdNumberCaseInsensitive(project.prefix, taskRow.human_id);
        if (parsed !== null && parsed > maxNumber) {
          maxNumber = parsed;
        }
      }
      if (maxNumber > 0) {
        upsertCounter.run(project.id, maxNumber);
      }
    }
  }
}
