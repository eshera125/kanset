import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../db";
import { createEncryptedArchive, restoreEncryptedArchive } from "./archive";
import { GoogleDrive, type BackupDrive, type DriveFile } from "./drive";
import { backupDue, BackupService } from "./service";
import { restoreRemote } from "./restore";
import { provisionBackupVolumes } from "./volumes";

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "kanset-backup-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class MockDrive implements BackupDrive {
  files: DriveFile[] = [];
  contents = new Map<string, Buffer>();
  failUpload = false;
  gate?: Promise<void>;
  deleted: string[] = [];
  lastSpool: string | undefined;
  async upload(path: string, name: string): Promise<DriveFile> {
    this.lastSpool = path;
    await this.gate;
    if (this.failUpload) throw new Error("upload failed");
    const file = { id: `id${this.files.length + 1}`, name, createdTime: new Date().toISOString() };
    this.contents.set(file.id, readFileSync(path));
    this.files.push(file);
    return file;
  }
  async list(): Promise<DriveFile[]> {
    return [...this.files];
  }
  async download(id: string): Promise<Response> {
    return new Response(this.contents.get(id));
  }
  async delete(id: string): Promise<void> {
    this.deleted.push(id);
    this.files = this.files.filter((file) => file.id !== id);
  }
}

describe("encrypted remote backups", () => {
  it.each(["canceled", "suspended"])("runs backups when subscription is %s", async (status) => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    db.prepare(
      "INSERT INTO instance_entitlements " +
        "(id, plan_id, billing_cycle, status, provider, updated_at) VALUES (1, ?, ?, ?, ?, ?)",
    ).run("team", "monthly", status, "static_cloud", "2026-01-01T00:00:00.000Z");
    mkdirSync(join(dir, "attachments"));
    mkdirSync(join(dir, "wallpapers"));
    const drive = new MockDrive();
    const service = new BackupService({
      db,
      drive,
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 1,
    });
    await service.run();
    expect(drive.files).toHaveLength(1);
    db.close();
  });

  it("marks an expired lease as failed when its owner encounters an error", async () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    mkdirSync(join(dir, "attachments"));
    mkdirSync(join(dir, "wallpapers"));
    let time = Date.parse("2026-12-28T12:00:00.000Z");
    const drive = new MockDrive();
    drive.upload = async () => {
      time += 16 * 60_000;
      throw new Error("upload failed");
    };
    const service = new BackupService({
      db,
      drive,
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 1,
      now: () => new Date(time),
    });
    await expect(service.run()).rejects.toThrow("upload failed");
    expect(db.prepare("SELECT last_status, lease_owner FROM backup_job").get()).toEqual({
      last_status: "failed",
      lease_owner: null,
    });
    db.close();
  });
  it("recovers an expired lease and preserves the next scheduled run", async () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    mkdirSync(join(dir, "attachments"));
    mkdirSync(join(dir, "wallpapers"));
    const now = new Date("2026-12-28T12:00:00.000Z");
    db.prepare(
      "UPDATE backup_job SET last_status = 'running', last_started_at = ?, lease_owner = 'old', lease_expires_at = ? WHERE id = 1",
    ).run("2026-12-28T11:00:00.000Z", "2026-12-28T11:15:00.000Z");
    const state = db
      .prepare("SELECT last_status, last_started_at, lease_expires_at FROM backup_job")
      .get() as {
      last_status: string;
      last_started_at: string | null;
      lease_expires_at: string | null;
    };
    expect(backupDue(state, now.getTime(), 86_400_000)).toBe(true);
    const service = new BackupService({
      db,
      drive: new MockDrive(),
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 1,
      now: () => now,
    });
    await service.run();
    const completed = db
      .prepare("SELECT last_status, last_started_at, lease_expires_at FROM backup_job")
      .get() as typeof state;
    expect(completed.last_status).toBe("success");
    expect(backupDue(completed, now.getTime(), 86_400_000)).toBe(false);
    expect(backupDue(completed, now.getTime() + 86_400_000, 86_400_000)).toBe(true);
    db.close();
  });
  it("does not overwrite a new owner after losing its lease", async () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    mkdirSync(join(dir, "attachments"));
    mkdirSync(join(dir, "wallpapers"));
    const drive = new MockDrive();
    let release!: () => void;
    drive.gate = new Promise((resolve) => {
      release = resolve;
    });
    const service = new BackupService({
      db,
      drive,
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 1,
    });
    const running = service.run();
    db.exec("UPDATE backup_job SET lease_owner = 'new-owner' WHERE id = 1");
    release();
    await expect(running).rejects.toThrow("lease lost");
    expect(db.prepare("SELECT last_status, lease_owner FROM backup_job").get()).toEqual({
      last_status: "running",
      lease_owner: "new-owner",
    });
    expect(existsSync(drive.lastSpool!)).toBe(false);
    db.close();
  });
  it("cleans the spool when Drive upload initiation times out", async () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    mkdirSync(join(dir, "attachments"));
    mkdirSync(join(dir, "wallpapers"));
    const request: typeof fetch = async (input, init) => {
      if (String(input).includes("oauth2.googleapis.com"))
        return Response.json({ access_token: "token" });
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
      });
    };
    const drive = new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
      10,
    );
    let spool: string | undefined;
    const upload = drive.upload.bind(drive);
    drive.upload = (path, name) => {
      spool = path;
      return upload(path, name);
    };
    const service = new BackupService({
      db,
      drive,
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 1,
    });
    await expect(service.run()).rejects.toThrow("timeout");
    expect(spool).toBeDefined();
    expect(existsSync(spool!)).toBe(false);
    expect(existsSync(`${spool}.sqlite`)).toBe(false);
    expect(db.prepare("SELECT last_status FROM backup_job").get()).toEqual({
      last_status: "failed",
    });
    db.close();
  });
  it("provisions fresh volumes but rejects missing or changed registered volumes", () => {
    const dir = temp();
    const db = openDatabase(join(dir, "database"));
    runMigrations(db);
    const volumes = { attachments: join(dir, "attachments"), wallpapers: join(dir, "wallpapers") };
    expect(() => provisionBackupVolumes(db, volumes, false)).toThrow();
    provisionBackupVolumes(db, volumes, true);
    expect(existsSync(volumes.attachments)).toBe(true);
    provisionBackupVolumes(db, volumes, false);
    expect(() =>
      provisionBackupVolumes(db, { ...volumes, attachments: join(dir, "other") }, true),
    ).toThrow();
    rmSync(volumes.attachments, { recursive: true });
    expect(() => provisionBackupVolumes(db, volumes, true)).toThrow();
    expect(existsSync(volumes.attachments)).toBe(false);
    db.close();
  });
  it("rejects authenticated archive entries that escape the destination", () => {
    const dir = temp();
    const archive = join(dir, "malicious");
    const header = Buffer.concat([Buffer.from("KANSETB1"), randomBytes(16), randomBytes(12)]);
    const cipher = createCipheriv(
      "aes-256-gcm",
      scryptSync("phrase", header.subarray(8, 24), 32),
      header.subarray(24),
    );
    cipher.setAAD(header);
    const record = (value: unknown) => {
      const body = Buffer.from(JSON.stringify(value));
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length);
      return Buffer.concat([size, body]);
    };
    const payload = Buffer.concat([
      record({ format: 1, schemaVersion: 22 }),
      record({ path: "attachments/../../escape", size: 4 }),
      Buffer.from("evil"),
      Buffer.alloc(4),
    ]);
    writeFileSync(
      archive,
      Buffer.concat([header, cipher.update(payload), cipher.final(), cipher.getAuthTag()]),
    );
    expect(() => restoreEncryptedArchive(archive, join(dir, "target"), "phrase")).toThrow(
      "Invalid backup entry",
    );
    expect(existsSync(join(dir, "escape"))).toBe(false);
    expect(existsSync(join(dir, "target"))).toBe(false);
  });
  it("captures WAL data and files, authenticates before restore, and refuses overwrite", () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    const attachments = join(dir, "attachments");
    const wallpapers = join(dir, "wallpapers");
    mkdirSync(attachments);
    mkdirSync(wallpapers);
    writeFileSync(join(attachments, "note.txt"), "private attachment");
    writeFileSync(join(wallpapers, "wall.png"), "wallpaper");
    db.prepare(
      "INSERT INTO users (id,email,display_name,password_hash) VALUES ('u', 'a@example.test', 'A', 'hash')",
    ).run();
    const archive = join(dir, "archive");
    createEncryptedArchive(db, { attachments, wallpapers }, archive, "example recovery phrase");
    expect(readFileSync(archive).includes(Buffer.from("private attachment"))).toBe(false);
    const destination = join(dir, "restored");
    expect(() => restoreEncryptedArchive(archive, destination, "wrong passphrase")).toThrow();
    expect(readdirSync(dir).filter((name) => name.startsWith(".kanset-restore-"))).toEqual([]);
    restoreEncryptedArchive(archive, destination, "example recovery phrase");
    expect(readFileSync(join(destination, "attachments", "note.txt"), "utf8")).toBe(
      "private attachment",
    );
    const restored = openDatabase(join(destination, "database.sqlite"));
    expect(restored.prepare("SELECT email FROM users WHERE id='u'").get()).toEqual({
      email: "a@example.test",
    });
    restored.close();
    expect(() =>
      restoreEncryptedArchive(archive, destination, "example recovery phrase"),
    ).toThrow();
    const bytes = readFileSync(archive);
    bytes[50] = bytes[50]! ^ 1;
    writeFileSync(archive, bytes);
    expect(() =>
      restoreEncryptedArchive(archive, join(dir, "tampered"), "example recovery phrase"),
    ).toThrow();
    db.close();
  });
  it("keeps retention after successful upload only and rejects concurrent runs", async () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    const drive = new MockDrive();
    mkdirSync(join(dir, "attachments"));
    mkdirSync(join(dir, "wallpapers"));
    drive.files = [
      { id: "old1", name: "old", createdTime: "2020-01-01T00:00:00Z" },
      { id: "old2", name: "old", createdTime: "2021-01-01T00:00:00Z" },
    ];
    const service = new BackupService({
      db,
      drive,
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 2,
    });
    drive.failUpload = true;
    await expect(service.run()).rejects.toThrow();
    expect(drive.deleted).toEqual([]);
    expect(existsSync(drive.lastSpool!)).toBe(false);
    drive.failUpload = false;
    let release!: () => void;
    drive.gate = new Promise((resolve) => {
      release = resolve;
    });
    const running = service.run();
    await expect(service.run()).rejects.toThrow("already running");
    const secondDb = openDatabase(join(dir, "live.db"));
    const another = new BackupService({
      db: secondDb,
      drive,
      attachments: join(dir, "attachments"),
      wallpapers: join(dir, "wallpapers"),
      passphrase: "phrase",
      retention: 2,
    });
    await expect(another.run()).rejects.toThrow("already running");
    secondDb.close();
    release();
    await running;
    expect(drive.deleted).toEqual(["old1"]);
    expect(db.prepare("SELECT last_status FROM backup_job").get()).toEqual({
      last_status: "success",
    });
    expect([...drive.contents.values()][0]!.includes(Buffer.from("SQLite format 3"))).toBe(false);
    expect(existsSync(drive.lastSpool!)).toBe(false);
    const target = join(dir, "remote-restore");
    await restoreRemote(
      drive,
      drive.files.find((file) => file.id.startsWith("id"))!.id,
      target,
      "phrase",
    );
    const restored = openDatabase(join(target, "database.sqlite"));
    expect(restored.prepare("SELECT last_status FROM backup_job").get()).toEqual({
      last_status: "failed",
    });
    restored.close();
    await expect(restoreRemote(drive, "unknown", join(dir, "nope"), "phrase")).rejects.toThrow();
    db.close();
  });
  it("rejects symbolic links in a volume", () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    const attachments = join(dir, "attachments");
    mkdirSync(attachments);
    mkdirSync(join(dir, "wallpapers"));
    symlinkSync(join(dir, "live.db"), join(attachments, "link"));
    expect(() =>
      createEncryptedArchive(
        db,
        { attachments, wallpapers: join(dir, "wallpapers") },
        join(dir, "archive"),
        "phrase",
      ),
    ).toThrow("Symbolic links");
    db.close();
  });
  it("fails closed when a volume is missing", async () => {
    const dir = temp();
    const db = openDatabase(join(dir, "live.db"));
    runMigrations(db);
    const drive = new MockDrive();
    drive.files = [{ id: "old", name: "old", createdTime: "2020-01-01T00:00:00Z" }];
    const service = new BackupService({
      db,
      drive,
      attachments: join(dir, "missing"),
      wallpapers: join(dir, "also-missing"),
      passphrase: "phrase",
      retention: 1,
    });
    await expect(service.run()).rejects.toThrow("volume is missing");
    expect(drive.deleted).toEqual([]);
    expect(drive.contents.size).toBe(0);
    db.close();
  });
  it("uploads chunks and resumes after an interrupted request", async () => {
    const dir = temp();
    const path = join(dir, "data");
    writeFileSync(path, Buffer.alloc(300000, 7));
    const ranges: string[] = [];
    let fail = true;
    const request: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "token" });
      if (init?.method === "POST")
        return new Response(null, {
          status: 200,
          headers: { location: "https://www.googleapis.com/upload/session" },
        });
      const range = headers.get("content-range")!;
      ranges.push(range);
      if (fail && range.startsWith("bytes 0-")) {
        fail = false;
        throw new Error("network");
      }
      if (range.startsWith("bytes */"))
        return new Response(null, { status: 308, headers: { range: "bytes=0-262143" } });
      return Response.json({ id: "new", name: "backup", createdTime: "2026-01-01T00:00:00Z" });
    };
    const drive = new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
    );
    expect((await drive.upload(path, "backup")).id).toBe("new");
    expect(ranges).toEqual([
      "bytes 0-262143/300000",
      "bytes */300000",
      "bytes 262144-299999/300000",
    ]);
  });
  it("refreshes an expired upload token and queries its session", async () => {
    const dir = temp();
    const path = join(dir, "data");
    writeFileSync(path, Buffer.alloc(300000));
    let tokens = 0;
    const ranges: string[] = [];
    const request: typeof fetch = async (input, init) => {
      expect(init?.signal).toBeDefined();
      if (String(input).includes("oauth2.googleapis.com"))
        return Response.json({ access_token: `token${++tokens}` });
      if (init?.method === "POST")
        return new Response(null, {
          status: 200,
          headers: { location: "https://www.googleapis.com/upload/session" },
        });
      const headers = new Headers(init?.headers);
      const range = headers.get("content-range")!;
      ranges.push(range);
      if (headers.get("authorization") === "Bearer token1")
        return new Response(null, { status: 401 });
      if (range.startsWith("bytes */"))
        return new Response(null, { status: 308, headers: { range: "bytes=0-262143" } });
      return Response.json({ id: "id", name: "backup", createdTime: "2026-01-01T00:00:00Z" });
    };
    await new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
    ).upload(path, "backup");
    expect(tokens).toBe(2);
    expect(ranges).toEqual([
      "bytes 0-262143/300000",
      "bytes */300000",
      "bytes 262144-299999/300000",
    ]);
  });
  it("bounds consecutive upload authorization failures", async () => {
    const path = join(temp(), "data");
    writeFileSync(path, "data");
    let uploads = 0;
    const request: typeof fetch = async (input, init) => {
      if (String(input).includes("oauth2.googleapis.com"))
        return Response.json({ access_token: "token" });
      if (init?.method === "POST")
        return new Response(null, {
          headers: { location: "https://www.googleapis.com/upload/session" },
        });
      uploads++;
      return new Response(null, { status: 401 });
    };
    const drive = new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
    );
    await expect(drive.upload(path, "backup")).rejects.toThrow("retries exhausted");
    expect(uploads).toBe(5);
  });
  it("stops listing after 100 pages", async () => {
    let pages = 0;
    const request: typeof fetch = async (input) => {
      if (String(input).includes("oauth2.googleapis.com"))
        return Response.json({ access_token: "token" });
      return Response.json({ files: [], nextPageToken: String(++pages) });
    };
    const drive = new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
    );
    await expect(drive.list()).rejects.toThrow("pagination limit exceeded");
    expect(pages).toBe(100);
  });
  it("times out while reading a stalled response body", async () => {
    const request: typeof fetch = async (_input, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.error(new Error("timeout")), {
            once: true,
          });
        },
      });
      return new Response(body);
    };
    const drive = new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
      10,
    );
    await expect(drive.list()).rejects.toThrow("timeout");
  });
});
