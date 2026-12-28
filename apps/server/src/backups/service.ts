import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { createEncryptedArchive } from "./archive";
import type { BackupDrive } from "./drive";

const LEASE_MS = 15 * 60_000;
const HEARTBEAT_MS = 60_000;

export function backupDue(
  state: { last_status: string; last_started_at: string | null; lease_expires_at: string | null },
  now: number,
  intervalMs: number,
): boolean {
  if (state.last_status === "running") {
    const expires = state.lease_expires_at ? Date.parse(state.lease_expires_at) : 0;
    return !Number.isFinite(expires) || expires <= now;
  }
  const last = state.last_started_at ? Date.parse(state.last_started_at) : 0;
  return !Number.isFinite(last) || now - last >= intervalMs;
}

export class BackupService {
  private running = false;
  constructor(
    private readonly options: {
      db: DatabaseSync;
      drive: BackupDrive;
      attachments: string;
      wallpapers: string;
      passphrase: string;
      retention: number;
      now?: () => Date;
    },
  ) {
    if (!Number.isInteger(options.retention) || options.retention < 1 || options.retention > 10000)
      throw new Error("Invalid backup retention");
    if (!options.passphrase) throw new Error("Backup passphrase is required");
  }
  async run(): Promise<void> {
    if (this.running) throw new Error("Backup already running");
    this.running = true;
    let dir: string | undefined;
    const now = this.options.now ?? (() => new Date());
    const db = this.options.db;
    const owner = randomUUID();
    const expires = () => new Date(now().getTime() + LEASE_MS).toISOString();
    let claim;
    try {
      claim = db
        .prepare(
          "UPDATE backup_job SET last_status = 'running', last_started_at = ?, last_error = NULL, lease_owner = ?, lease_expires_at = ? WHERE id = 1 AND (last_status <> 'running' OR julianday(lease_expires_at) IS NULL OR julianday(lease_expires_at) <= julianday(?))",
        )
        .run(now().toISOString(), owner, expires(), now().toISOString());
    } catch (error) {
      this.running = false;
      throw error;
    }
    if (!claim.changes) {
      this.running = false;
      throw new Error("Backup already running or interrupted");
    }
    const renew = () => {
      const result = db
        .prepare(
          "UPDATE backup_job SET lease_expires_at = ? WHERE id = 1 AND lease_owner = ? AND lease_expires_at > ?",
        )
        .run(expires(), owner, now().toISOString());
      if (!result.changes) throw new Error("Backup lease lost");
    };
    let leaseLost = false;
    const abort = new AbortController();
    const heartbeat = setInterval(() => {
      try {
        renew();
      } catch {
        leaseLost = true;
        abort.abort(new Error("Backup lease lost"));
      }
    }, HEARTBEAT_MS);
    heartbeat.unref();
    const checkLease = () => {
      if (leaseLost) throw new Error("Backup lease lost");
      renew();
    };
    try {
      dir = mkdtempSync(join(tmpdir(), "kanset-backup-"));
      const spool = join(dir, "backup.enc");
      createEncryptedArchive(
        db,
        { attachments: this.options.attachments, wallpapers: this.options.wallpapers },
        spool,
        this.options.passphrase,
      );
      checkLease();
      const name = `kanset-${now().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.kbackup`;
      const uploaded = await this.options.drive.upload(spool, name, abort.signal);
      checkLease();
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
      const list = await this.options.drive.list(abort.signal);
      checkLease();
      // Do not delete anything unless the successfully uploaded file is visible in the same scope.
      if (!list.some((file) => file.id === uploaded.id))
        throw new Error("Uploaded backup not visible in Drive listing");
      const ordered = list
        .filter((file) => file.id !== uploaded.id)
        .sort(
          (a, b) =>
            Date.parse(b.createdTime) - Date.parse(a.createdTime) || b.id.localeCompare(a.id),
        );
      for (const file of ordered.slice(this.options.retention - 1)) {
        checkLease();
        await this.options.drive.delete(file.id, abort.signal);
      }
      checkLease();
      const completed = db
        .prepare(
          "UPDATE backup_job SET last_status = 'success', last_finished_at = ?, last_backup_id = ?, last_error = NULL, lease_owner = NULL, lease_expires_at = NULL WHERE id = 1 AND lease_owner = ? AND lease_expires_at > ?",
        )
        .run(now().toISOString(), uploaded.id, owner, now().toISOString());
      if (!completed.changes) throw new Error("Backup lease lost");
    } catch (error) {
      // Error text is intentionally not persisted: network errors can contain credentials or URLs.
      db.prepare(
        "UPDATE backup_job SET last_status = 'failed', last_finished_at = ?, last_error = 'backup_failed', lease_owner = NULL, lease_expires_at = NULL WHERE id = 1 AND lease_owner = ?",
      ).run(now().toISOString(), owner);
      throw error;
    } finally {
      clearInterval(heartbeat);
      try {
        if (dir) rmSync(dir, { recursive: true, force: true });
      } finally {
        this.running = false;
      }
    }
  }
}
