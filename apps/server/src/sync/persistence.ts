import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface SyncPersistence {
  load(documentName: string): Promise<Uint8Array | null> | Uint8Array | null;
  save(documentName: string, update: Uint8Array): Promise<void> | void;
  clear?(documentName?: string): Promise<void> | void;
}

export class InMemorySyncPersistence implements SyncPersistence {
  private readonly documents = new Map<string, Uint8Array>();

  load(documentName: string): Uint8Array | null {
    const state = this.documents.get(documentName);
    return state ? new Uint8Array(state) : null;
  }

  save(documentName: string, update: Uint8Array): void {
    this.documents.set(documentName, new Uint8Array(update));
  }

  clear(documentName?: string): void {
    if (documentName === undefined) {
      this.documents.clear();
      return;
    }
    this.documents.delete(documentName);
  }
}

export const syncStateChecksum = (state: Uint8Array): string =>
  createHash("sha256").update(state).digest("hex");

export interface SqliteSyncPersistenceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
}

interface YjsDocumentRow {
  state: unknown;
  checksum: string;
}

const UPSERT_DOCUMENT_SQL =
  "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
  "VALUES (?, ?, 1, ?, ?) " +
  "ON CONFLICT(document_name) DO UPDATE SET " +
  "state = excluded.state, " +
  "version = yjs_documents.version + 1, " +
  "checksum = excluded.checksum, " +
  "updated_at = excluded.updated_at";

export class SqliteSyncPersistence implements SyncPersistence {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;

  constructor(options: SqliteSyncPersistenceOptions | DatabaseSync) {
    if (typeof (options as DatabaseSync).prepare === "function") {
      this.db = options as DatabaseSync;
      this.now = () => new Date();
    } else {
      const { db, now } = options as SqliteSyncPersistenceOptions;
      this.db = db;
      this.now = now ?? (() => new Date());
    }
  }

  load(documentName: string): Uint8Array | null {
    try {
      const row = this.db
        .prepare("SELECT state, checksum FROM yjs_documents WHERE document_name = ?")
        .get(documentName) as unknown as YjsDocumentRow | undefined;
      if (!row || !(row.state instanceof Uint8Array) || row.state.length === 0) {
        return null;
      }
      const state = new Uint8Array(row.state);
      if (typeof row.checksum !== "string" || syncStateChecksum(state) !== row.checksum) {
        return null;
      }
      return state;
    } catch {
      return null;
    }
  }

  save(documentName: string, update: Uint8Array): void {
    this.saveWithCallback(documentName, update);
  }

  saveWithCallback(
    documentName: string,
    update: Uint8Array,
    onSaved?: () => void | Uint8Array,
  ): void {
    const updatedAt = this.now().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const returned = onSaved?.();
      const state =
        returned instanceof Uint8Array && returned.length > 0
          ? new Uint8Array(returned)
          : new Uint8Array(update);
      const checksum = syncStateChecksum(state);
      this.db.prepare(UPSERT_DOCUMENT_SQL).run(documentName, state, checksum, updatedAt);
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // rollback is best-effort when the transaction cannot be recovered
      }
      throw error;
    }
  }

  clear(documentName?: string): void {
    if (documentName === undefined) {
      this.db.prepare("DELETE FROM yjs_documents").run();
      return;
    }
    this.db.prepare("DELETE FROM yjs_documents WHERE document_name = ?").run(documentName);
  }

  documentNames(): string[] {
    const rows = this.db
      .prepare("SELECT document_name FROM yjs_documents ORDER BY document_name ASC")
      .all() as unknown as { document_name: string }[];
    return rows.map((row) => row.document_name);
  }
}
