import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { createEncryptedArchive } from "./archive";
import type { BackupDrive } from "./drive";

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
    let claim;
    try {
      claim = db
        .prepare(
          "UPDATE backup_job SET last_status = 'running', last_started_at = ?, last_error = NULL WHERE id = 1 AND last_status <> 'running'",
        )
        .run(now().toISOString());
    } catch (error) {
      this.running = false;
      throw error;
    }
    if (!claim.changes) {
      this.running = false;
      throw new Error("Backup already running or interrupted");
    }
    try {
      dir = mkdtempSync(join(tmpdir(), "kanset-backup-"));
      const spool = join(dir, "backup.enc");
      createEncryptedArchive(
        db,
        { attachments: this.options.attachments, wallpapers: this.options.wallpapers },
        spool,
        this.options.passphrase,
      );
      const name = `kanset-${now().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.kbackup`;
      const uploaded = await this.options.drive.upload(spool, name);
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
      const list = await this.options.drive.list();
      // Do not delete anything unless the successfully uploaded file is visible in the same scope.
      if (!list.some((file) => file.id === uploaded.id))
        throw new Error("Uploaded backup not visible in Drive listing");
      const ordered = list
        .filter((file) => file.id !== uploaded.id)
        .sort(
          (a, b) =>
            Date.parse(b.createdTime) - Date.parse(a.createdTime) || b.id.localeCompare(a.id),
        );
      for (const file of ordered.slice(this.options.retention - 1))
        await this.options.drive.delete(file.id);
      db.prepare(
        "UPDATE backup_job SET last_status = 'success', last_finished_at = ?, last_backup_id = ?, last_error = NULL WHERE id = 1",
      ).run(now().toISOString(), uploaded.id);
    } catch (error) {
      // Error text is intentionally not persisted: network errors can contain credentials or URLs.
      db.prepare(
        "UPDATE backup_job SET last_status = 'failed', last_finished_at = ?, last_error = 'backup_failed' WHERE id = 1",
      ).run(now().toISOString());
      throw error;
    } finally {
      try {
        if (dir) rmSync(dir, { recursive: true, force: true });
      } finally {
        this.running = false;
      }
    }
  }
}
