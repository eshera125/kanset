import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  E2EE_MAX_DOCUMENTS_PER_WORKSPACE,
  E2EE_MAX_UPDATES_PER_DOCUMENT,
  validateCreateEncryptionKeyRecordRequest,
  validateE2eeDocName,
  validateE2eeDocumentUpdateRequest,
  validateE2eeSnapshotRequest,
  validateE2eeUpdatesQuery,
  validateKdfParams,
  validateUpdateEncryptionKeyRecordRequest,
  type E2eeDocumentGetResponse,
  type E2eeDocumentListResponse,
  type E2eeDocumentSnapshotResponse,
  type E2eeDocumentStateDto,
  type E2eeDocumentSummaryDto,
  type E2eeDocumentUpdateDto,
  type E2eeDocumentUpdateResponse,
  type E2eeUpdatesQuery,
  type EncryptionKeyRecordDto,
  type KdfParams,
  type ValidationResult,
} from "@kanset/shared";
import { HttpError } from "../errors";

export type E2eeErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_personal"
  | "key_already_exists"
  | "key_not_found"
  | "key_version_conflict"
  | "key_not_initialized"
  | "e2ee_document_not_found"
  | "e2ee_document_limit_reached"
  | "e2ee_update_limit_reached"
  | "service_unavailable";

export class E2eeError extends HttpError {
  readonly code: E2eeErrorCode;

  constructor(code: E2eeErrorCode, status: number) {
    super(code, status);
    this.name = "E2eeError";
    this.code = code;
  }
}

export interface E2eeServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
}

interface WorkspaceRow {
  id: string;
  kind: string;
  owner_id: string;
}

interface KeyRecordRow {
  user_id: string;
  key_version: number;
  wrapped_account_key: Uint8Array;
  passphrase_salt: Uint8Array;
  passphrase_params: string;
  passphrase_iv: Uint8Array;
  wrapped_recovery_key: Uint8Array;
  recovery_salt: Uint8Array;
  recovery_params: string;
  recovery_iv: Uint8Array;
  created_at: string;
  updated_at: string;
}

interface E2eeDocumentRow {
  workspace_id: string;
  doc_name: string;
  snapshot_ciphertext: Uint8Array | null;
  snapshot_iv: Uint8Array | null;
  snapshot_key_version: number | null;
  snapshot_checksum: string | null;
  snapshot_byte_length: number | null;
  snapshot_seq: number;
  created_at: string;
  updated_at: string;
}

interface E2eeDocumentSummaryRow {
  doc_name: string;
  snapshot_seq: number;
  snapshot_byte_length: number | null;
  snapshot_key_version: number | null;
  max_update_seq: number | null;
  update_count: number | null;
  updated_at: string;
}

interface E2eeDocumentUpdateRow {
  seq: number;
  workspace_id: string;
  doc_name: string;
  device_id: string;
  key_version: number;
  ciphertext: Uint8Array;
  iv: Uint8Array;
  byte_length: number;
  checksum: string;
  created_at: string;
}

const KEY_SELECT =
  "SELECT user_id, key_version, wrapped_account_key, passphrase_salt, passphrase_params, " +
  "passphrase_iv, wrapped_recovery_key, recovery_salt, recovery_params, recovery_iv, " +
  "created_at, updated_at FROM encryption_key_records ";

const DOCUMENT_SELECT =
  "SELECT workspace_id, doc_name, snapshot_ciphertext, snapshot_iv, snapshot_key_version, " +
  "snapshot_checksum, snapshot_byte_length, snapshot_seq, created_at, updated_at " +
  "FROM e2ee_documents ";

const DOCUMENT_SUMMARY_SELECT =
  "SELECT d.doc_name, d.snapshot_seq, d.snapshot_byte_length, d.snapshot_key_version, " +
  "d.updated_at, " +
  "(SELECT MAX(u.seq) FROM e2ee_document_updates u " +
  "WHERE u.workspace_id = d.workspace_id AND u.doc_name = d.doc_name) AS max_update_seq, " +
  "(SELECT COUNT(*) FROM e2ee_document_updates u " +
  "WHERE u.workspace_id = d.workspace_id AND u.doc_name = d.doc_name) AS update_count " +
  "FROM e2ee_documents d WHERE d.workspace_id = ? ORDER BY d.doc_name ASC";

const UPDATE_SELECT =
  "SELECT seq, workspace_id, doc_name, device_id, key_version, ciphertext, iv, byte_length, " +
  "checksum, created_at FROM e2ee_document_updates ";

const invalidInput = (): never => {
  throw new E2eeError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const parseStoredParams = (raw: string): KdfParams => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("invalid stored kdf params");
  }
  const result = validateKdfParams(parsed);
  if (!result.ok) {
    throw new Error("invalid stored kdf params");
  }
  return result.value;
};

const blobToBase64 = (value: Uint8Array): string =>
  Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64");

const toKeyRecordDto = (row: KeyRecordRow): EncryptionKeyRecordDto => ({
  userId: row.user_id,
  keyVersion: Number(row.key_version),
  wrappedAccountKey: blobToBase64(row.wrapped_account_key),
  passphraseSalt: blobToBase64(row.passphrase_salt),
  passphraseParams: parseStoredParams(row.passphrase_params),
  passphraseIv: blobToBase64(row.passphrase_iv),
  wrappedRecoveryKey: blobToBase64(row.wrapped_recovery_key),
  recoverySalt: blobToBase64(row.recovery_salt),
  recoveryParams: parseStoredParams(row.recovery_params),
  recoveryIv: blobToBase64(row.recovery_iv),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toDocumentStateDto = (row: E2eeDocumentRow): E2eeDocumentStateDto => ({
  docName: row.doc_name,
  workspaceId: row.workspace_id,
  snapshotCiphertext:
    row.snapshot_ciphertext === null ? null : blobToBase64(row.snapshot_ciphertext),
  snapshotIv: row.snapshot_iv === null ? null : blobToBase64(row.snapshot_iv),
  snapshotKeyVersion: row.snapshot_key_version === null ? null : Number(row.snapshot_key_version),
  snapshotChecksum: row.snapshot_checksum,
  snapshotByteLength: row.snapshot_byte_length === null ? null : Number(row.snapshot_byte_length),
  snapshotSeq: Number(row.snapshot_seq),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toDocumentSummaryDto = (row: E2eeDocumentSummaryRow): E2eeDocumentSummaryDto => ({
  docName: row.doc_name,
  snapshotSeq: Number(row.snapshot_seq),
  snapshotByteLength: row.snapshot_byte_length === null ? null : Number(row.snapshot_byte_length),
  snapshotKeyVersion: row.snapshot_key_version === null ? null : Number(row.snapshot_key_version),
  latestSeq: Math.max(Number(row.snapshot_seq), Number(row.max_update_seq ?? 0)),
  updateCount: Number(row.update_count ?? 0),
  updatedAt: row.updated_at,
});

const toDocumentUpdateDto = (row: E2eeDocumentUpdateRow): E2eeDocumentUpdateDto => ({
  seq: Number(row.seq),
  docName: row.doc_name,
  workspaceId: row.workspace_id,
  deviceId: row.device_id,
  keyVersion: Number(row.key_version),
  ciphertext: blobToBase64(row.ciphertext),
  iv: blobToBase64(row.iv),
  byteLength: Number(row.byte_length),
  checksum: row.checksum,
  createdAt: row.created_at,
});

const decodeCiphertext = (
  base64: string,
): { bytes: Buffer; byteLength: number; checksum: string } => {
  const bytes = Buffer.from(base64, "base64");
  return {
    bytes,
    byteLength: bytes.byteLength,
    checksum: createHash("sha256").update(bytes).digest("hex"),
  };
};

export class E2eeService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private transactionDepth = 0;

  constructor({ db, now }: E2eeServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private transaction<T>(action: () => T): T {
    if (this.transactionDepth > 0) {
      return action();
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.transactionDepth += 1;
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.transactionDepth -= 1;
    }
  }

  private getKeyRow(userId: string): KeyRecordRow | undefined {
    return this.db.prepare(`${KEY_SELECT} WHERE user_id = ?`).get(userId) as unknown as
      KeyRecordRow | undefined;
  }

  private getDocumentRow(workspaceId: string, docName: string): E2eeDocumentRow | undefined {
    return this.db
      .prepare(`${DOCUMENT_SELECT} WHERE workspace_id = ? AND doc_name = ?`)
      .get(workspaceId, docName) as unknown as E2eeDocumentRow | undefined;
  }

  private getMaxUpdateSeq(workspaceId: string, docName: string): number {
    const row = this.db
      .prepare(
        "SELECT MAX(seq) AS max_seq FROM e2ee_document_updates " +
          "WHERE workspace_id = ? AND doc_name = ?",
      )
      .get(workspaceId, docName) as { max_seq: number | null } | undefined;
    return Number(row?.max_seq ?? 0);
  }

  assertPersonalWorkspace(userId: string, workspaceId: string): void {
    const row = this.db
      .prepare("SELECT id, kind, owner_id FROM workspaces WHERE id = ?")
      .get(workspaceId) as unknown as WorkspaceRow | undefined;
    if (!row || row.owner_id !== userId) {
      throw new E2eeError("workspace_not_found", 404);
    }
    if (row.kind !== "personal") {
      throw new E2eeError("workspace_not_personal", 400);
    }
  }

  private requireDocName(value: unknown): string {
    return unwrap(validateE2eeDocName(value));
  }

  private requireInitializedKey(userId: string): KeyRecordRow {
    const keyRow = this.getKeyRow(userId);
    if (!keyRow) {
      throw new E2eeError("key_not_initialized", 409);
    }
    return keyRow;
  }

  private assertKeyVersionAllowed(keyRow: KeyRecordRow, keyVersion: number): void {
    if (keyVersion > Number(keyRow.key_version)) {
      return invalidInput();
    }
  }

  getKeyRecord(userId: string): EncryptionKeyRecordDto | null {
    const row = this.getKeyRow(userId);
    return row ? toKeyRecordDto(row) : null;
  }

  createKeyRecord(userId: string, input: Record<string, unknown>): EncryptionKeyRecordDto {
    const request = unwrap(validateCreateEncryptionKeyRecordRequest(input));
    return this.transaction(() => {
      if (this.getKeyRow(userId)) {
        throw new E2eeError("key_already_exists", 409);
      }
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO encryption_key_records (user_id, key_version, wrapped_account_key, " +
            "passphrase_salt, passphrase_params, passphrase_iv, wrapped_recovery_key, " +
            "recovery_salt, recovery_params, recovery_iv, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          userId,
          request.keyVersion,
          Buffer.from(request.wrappedAccountKey, "base64"),
          Buffer.from(request.passphraseSalt, "base64"),
          JSON.stringify(request.passphraseParams),
          Buffer.from(request.passphraseIv, "base64"),
          Buffer.from(request.wrappedRecoveryKey, "base64"),
          Buffer.from(request.recoverySalt, "base64"),
          JSON.stringify(request.recoveryParams),
          Buffer.from(request.recoveryIv, "base64"),
          now,
          now,
        );
      const row = this.getKeyRow(userId);
      if (!row) {
        throw new Error("key record missing after insert");
      }
      return toKeyRecordDto(row);
    });
  }

  updateKeyRecord(userId: string, input: Record<string, unknown>): EncryptionKeyRecordDto {
    const request = unwrap(validateUpdateEncryptionKeyRecordRequest(input));
    return this.transaction(() => {
      const existing = this.getKeyRow(userId);
      if (!existing) {
        throw new E2eeError("key_not_found", 404);
      }
      if (Number(existing.key_version) !== request.expectedVersion) {
        throw new E2eeError("key_version_conflict", 409);
      }
      const now = this.nowIso();
      const wrappedAccountKey =
        request.wrappedAccountKey === undefined
          ? existing.wrapped_account_key
          : Buffer.from(request.wrappedAccountKey, "base64");
      const passphraseSalt =
        request.passphraseSalt === undefined
          ? existing.passphrase_salt
          : Buffer.from(request.passphraseSalt, "base64");
      const passphraseParams =
        request.passphraseParams === undefined
          ? existing.passphrase_params
          : JSON.stringify(request.passphraseParams);
      const passphraseIv =
        request.passphraseIv === undefined
          ? existing.passphrase_iv
          : Buffer.from(request.passphraseIv, "base64");
      const wrappedRecoveryKey =
        request.wrappedRecoveryKey === undefined
          ? existing.wrapped_recovery_key
          : Buffer.from(request.wrappedRecoveryKey, "base64");
      const recoverySalt =
        request.recoverySalt === undefined
          ? existing.recovery_salt
          : Buffer.from(request.recoverySalt, "base64");
      const recoveryParams =
        request.recoveryParams === undefined
          ? existing.recovery_params
          : JSON.stringify(request.recoveryParams);
      const recoveryIv =
        request.recoveryIv === undefined
          ? existing.recovery_iv
          : Buffer.from(request.recoveryIv, "base64");
      const result = this.db
        .prepare(
          "UPDATE encryption_key_records SET key_version = ?, wrapped_account_key = ?, " +
            "passphrase_salt = ?, passphrase_params = ?, passphrase_iv = ?, " +
            "wrapped_recovery_key = ?, recovery_salt = ?, recovery_params = ?, " +
            "recovery_iv = ?, updated_at = ? WHERE user_id = ? AND key_version = ?",
        )
        .run(
          request.keyVersion,
          wrappedAccountKey,
          passphraseSalt,
          passphraseParams,
          passphraseIv,
          wrappedRecoveryKey,
          recoverySalt,
          recoveryParams,
          recoveryIv,
          now,
          userId,
          existing.key_version,
        );
      if (Number(result.changes) !== 1) {
        throw new E2eeError("key_version_conflict", 409);
      }
      const updated = this.getKeyRow(userId);
      if (!updated) {
        throw new Error("key record missing after update");
      }
      return toKeyRecordDto(updated);
    });
  }

  listDocuments(userId: string, workspaceId: string): E2eeDocumentListResponse {
    this.assertPersonalWorkspace(userId, workspaceId);
    const rows = this.db
      .prepare(DOCUMENT_SUMMARY_SELECT)
      .all(workspaceId) as unknown as E2eeDocumentSummaryRow[];
    return { documents: rows.map(toDocumentSummaryDto) };
  }

  getDocument(
    userId: string,
    workspaceId: string,
    rawDocName: string,
    query: E2eeUpdatesQuery = {},
  ): E2eeDocumentGetResponse {
    this.assertPersonalWorkspace(userId, workspaceId);
    const docName = this.requireDocName(rawDocName);
    const parsedQuery = unwrap(validateE2eeUpdatesQuery(query));
    const documentRow = this.getDocumentRow(workspaceId, docName);
    if (!documentRow) {
      throw new E2eeError("e2ee_document_not_found", 404);
    }
    const latestSeq = Math.max(
      Number(documentRow.snapshot_seq),
      this.getMaxUpdateSeq(workspaceId, docName),
    );
    const updates = this.db
      .prepare(
        `${UPDATE_SELECT}WHERE workspace_id = ? AND doc_name = ? AND seq > ? ` +
          "ORDER BY seq ASC LIMIT ?",
      )
      .all(
        workspaceId,
        docName,
        parsedQuery.sinceSeq,
        parsedQuery.limit,
      ) as unknown as E2eeDocumentUpdateRow[];
    return {
      document: toDocumentStateDto(documentRow),
      updates: updates.map(toDocumentUpdateDto),
      latestSeq,
    };
  }

  createUpdate(
    userId: string,
    workspaceId: string,
    rawDocName: string,
    input: Record<string, unknown>,
  ): E2eeDocumentUpdateResponse {
    this.assertPersonalWorkspace(userId, workspaceId);
    const docName = this.requireDocName(rawDocName);
    const request = unwrap(validateE2eeDocumentUpdateRequest(input));
    return this.transaction(() => {
      const keyRow = this.requireInitializedKey(userId);
      this.assertKeyVersionAllowed(keyRow, request.keyVersion);
      const now = this.nowIso();
      const existingDocument = this.getDocumentRow(workspaceId, docName);
      if (!existingDocument) {
        const countRow = this.db
          .prepare("SELECT COUNT(*) AS count FROM e2ee_documents WHERE workspace_id = ?")
          .get(workspaceId) as { count: number } | undefined;
        if (Number(countRow?.count ?? 0) >= E2EE_MAX_DOCUMENTS_PER_WORKSPACE) {
          throw new E2eeError("e2ee_document_limit_reached", 409);
        }
        this.db
          .prepare(
            "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_seq, " +
              "created_at, updated_at) VALUES (?, ?, 0, ?, ?)",
          )
          .run(workspaceId, docName, now, now);
      }
      const updateCountRow = this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM e2ee_document_updates " +
            "WHERE workspace_id = ? AND doc_name = ?",
        )
        .get(workspaceId, docName) as { count: number } | undefined;
      if (Number(updateCountRow?.count ?? 0) >= E2EE_MAX_UPDATES_PER_DOCUMENT) {
        throw new E2eeError("e2ee_update_limit_reached", 409);
      }
      const { bytes, byteLength, checksum } = decodeCiphertext(request.ciphertext);
      const insertResult = this.db
        .prepare(
          "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, " +
            "key_version, ciphertext, iv, byte_length, checksum, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          workspaceId,
          docName,
          request.deviceId,
          request.keyVersion,
          bytes,
          Buffer.from(request.iv, "base64"),
          byteLength,
          checksum,
          now,
        );
      this.db
        .prepare("UPDATE e2ee_documents SET updated_at = ? WHERE workspace_id = ? AND doc_name = ?")
        .run(now, workspaceId, docName);
      const update: E2eeDocumentUpdateDto = {
        seq: Number(insertResult.lastInsertRowid),
        docName,
        workspaceId,
        deviceId: request.deviceId,
        keyVersion: request.keyVersion,
        ciphertext: request.ciphertext,
        iv: request.iv,
        byteLength,
        checksum,
        createdAt: now,
      };
      return { update };
    });
  }

  putSnapshot(
    userId: string,
    workspaceId: string,
    rawDocName: string,
    input: Record<string, unknown>,
  ): E2eeDocumentSnapshotResponse {
    this.assertPersonalWorkspace(userId, workspaceId);
    const docName = this.requireDocName(rawDocName);
    const request = unwrap(validateE2eeSnapshotRequest(input));
    return this.transaction(() => {
      const documentRow = this.getDocumentRow(workspaceId, docName);
      if (!documentRow) {
        throw new E2eeError("e2ee_document_not_found", 404);
      }
      const keyRow = this.requireInitializedKey(userId);
      this.assertKeyVersionAllowed(keyRow, request.keyVersion);
      const latestSeq = Math.max(
        Number(documentRow.snapshot_seq),
        this.getMaxUpdateSeq(workspaceId, docName),
      );
      if (request.coveredSeq < Number(documentRow.snapshot_seq) || request.coveredSeq > latestSeq) {
        return invalidInput();
      }
      const { bytes, byteLength, checksum } = decodeCiphertext(request.ciphertext);
      const now = this.nowIso();
      this.db
        .prepare(
          "UPDATE e2ee_documents SET snapshot_ciphertext = ?, snapshot_iv = ?, " +
            "snapshot_key_version = ?, snapshot_checksum = ?, snapshot_byte_length = ?, " +
            "snapshot_seq = ?, updated_at = ? WHERE workspace_id = ? AND doc_name = ?",
        )
        .run(
          bytes,
          Buffer.from(request.iv, "base64"),
          request.keyVersion,
          checksum,
          byteLength,
          request.coveredSeq,
          now,
          workspaceId,
          docName,
        );
      const pruneResult = this.db
        .prepare(
          "DELETE FROM e2ee_document_updates " +
            "WHERE workspace_id = ? AND doc_name = ? AND seq <= ?",
        )
        .run(workspaceId, docName, request.coveredSeq);
      const updated = this.getDocumentRow(workspaceId, docName);
      if (!updated) {
        throw new Error("document missing after snapshot");
      }
      return {
        document: toDocumentStateDto(updated),
        prunedUpdates: Number(pruneResult.changes),
      };
    });
  }

  deleteDocument(userId: string, workspaceId: string, rawDocName: string): { ok: true } {
    this.assertPersonalWorkspace(userId, workspaceId);
    const docName = this.requireDocName(rawDocName);
    const result = this.db
      .prepare("DELETE FROM e2ee_documents WHERE workspace_id = ? AND doc_name = ?")
      .run(workspaceId, docName);
    if (Number(result.changes) === 0) {
      throw new E2eeError("e2ee_document_not_found", 404);
    }
    return { ok: true };
  }
}
