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
import { createApp } from "../app";
import { migrations, openDatabase, runMigrations } from "../db";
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
  it("drills remote recovery of an active workspace without affecting live data on failure", async () => {
    const dir = temp();
    const attachments = join(dir, "attachments");
    const wallpapers = join(dir, "wallpapers");
    mkdirSync(attachments);
    mkdirSync(wallpapers);
    const attachment = "private drill attachment content";
    writeFileSync(join(attachments, "note.txt"), attachment);
    const db = openDatabase(join(dir, "live.db"));
    let restored: ReturnType<typeof openDatabase> | undefined;
    try {
      runMigrations(db);
      const app = createApp({ db, wallpapersDir: wallpapers, edition: "self_hosted" });
      const post = (body: unknown, token?: string): RequestInit => ({
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const registration = await app.request(
        "/api/auth/register",
        post({
          email: "drill@example.test",
          password: "correct-horse-battery",
          displayName: "Drill",
        }),
      );
      expect(registration.status).toBe(201);
      const { token, user } = (await registration.json()) as {
        token: string;
        user: { id: string; email: string };
      };
      const headers = { authorization: `Bearer ${token}` };
      const workspaceResponse = await app.request(
        "/api/workspaces",
        post({ name: "Drill team" }, token),
      );
      expect(workspaceResponse.status).toBe(201);
      const { workspace } = (await workspaceResponse.json()) as { workspace: { id: string } };
      const projectResponse = await app.request(
        `/api/workspaces/${workspace.id}/projects`,
        post({ name: "Recovery project", prefix: "REC" }, token),
      );
      expect(projectResponse.status).toBe(201);
      const { project } = (await projectResponse.json()) as { project: { id: string } };
      const taskResponse = await app.request(
        `/api/projects/${project.id}/tasks`,
        post({ title: "Recovery task" }, token),
      );
      expect(taskResponse.status).toBe(201);
      const { task } = (await taskResponse.json()) as { task: { id: string; title: string } };
      const secondTaskResponse = await app.request(
        `/api/projects/${project.id}/tasks`,
        post({ title: "Second recovery task" }, token),
      );
      expect(secondTaskResponse.status).toBe(201);
      const { task: secondTask } = (await secondTaskResponse.json()) as {
        task: { id: string; title: string };
      };
      const wallpaper = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]);
      const wallpaperResponse = await app.request(`/api/projects/${project.id}/wallpaper`, {
        method: "POST",
        headers: { ...headers, "content-type": "image/png" },
        body: wallpaper,
      });
      expect(wallpaperResponse.status).toBe(200);
      const wallpaperKey = (
        db
          .prepare("SELECT storage_key FROM project_wallpapers WHERE project_id = ?")
          .get(project.id) as { storage_key: string }
      ).storage_key;
      const userWallpaper = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0e,
      ]);
      const userWallpaperResponse = await app.request("/api/auth/wallpaper", {
        method: "PUT",
        headers: { ...headers, "content-type": "image/png" },
        body: userWallpaper,
      });
      expect(userWallpaperResponse.status).toBe(200);
      const userWallpaperKey = (
        db.prepare("SELECT storage_key FROM user_wallpapers WHERE user_id = ?").get(user.id) as {
          storage_key: string;
        }
      ).storage_key;
      const taskCover = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0f,
      ]);
      const taskCoverResponse = await app.request(`/api/tasks/${task.id}/cover`, {
        method: "PUT",
        headers: { ...headers, "content-type": "image/png" },
        body: taskCover,
      });
      expect(taskCoverResponse.status).toBe(200);
      const taskCoverKey = (
        db.prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?").get(task.id) as {
          storage_key: string;
        }
      ).storage_key;
      const drive = new MockDrive();
      await new BackupService({
        db,
        drive,
        attachments,
        wallpapers,
        passphrase: "drill phrase",
        retention: 1,
      }).run();
      expect(drive.files).toHaveLength(1);
      const id = drive.files[0]!.id;
      const archive = drive.contents.get(id)!;
      for (const plaintext of ["SQLite format 3", user.email, task.title, attachment]) {
        expect(archive.includes(Buffer.from(plaintext))).toBe(false);
      }

      const checkLive = () => {
        expect(db.prepare("SELECT email FROM users WHERE id = ?").get(user.id)).toEqual({
          email: user.email,
        });
        expect(db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id)).toEqual({
          title: task.title,
        });
        expect(readFileSync(join(attachments, "note.txt"), "utf8")).toBe(attachment);
        expect(readFileSync(join(wallpapers, wallpaperKey))).toEqual(Buffer.from(wallpaper));
        expect(readFileSync(join(wallpapers, userWallpaperKey))).toEqual(
          Buffer.from(userWallpaper),
        );
        expect(readFileSync(join(wallpapers, "task-covers", taskCoverKey))).toEqual(
          Buffer.from(taskCover),
        );
      };
      const wrong = join(dir, "wrong");
      await expect(restoreRemote(drive, id, wrong, "wrong phrase")).rejects.toThrow();
      expect(existsSync(wrong)).toBe(false);
      checkLive();
      const damaged = Buffer.from(archive);
      damaged[50] = damaged[50]! ^ 1;
      drive.contents.set(id, damaged);
      const corrupt = join(dir, "corrupt");
      await expect(restoreRemote(drive, id, corrupt, "drill phrase")).rejects.toThrow();
      expect(existsSync(corrupt)).toBe(false);
      checkLive();
      drive.contents.set(id, archive);
      await expect(restoreRemote(drive, id, dir, "drill phrase")).rejects.toThrow();
      checkLive();

      const destination = join(dir, "restored");
      await restoreRemote(drive, id, destination, "drill phrase");
      expect(readdirSync(destination).sort()).toEqual([
        "attachments",
        "database.sqlite",
        "wallpapers",
      ]);
      expect(readFileSync(join(destination, "attachments", "note.txt"), "utf8")).toBe(attachment);
      expect(readFileSync(join(destination, "wallpapers", wallpaperKey))).toEqual(
        Buffer.from(wallpaper),
      );
      expect(readFileSync(join(destination, "wallpapers", userWallpaperKey))).toEqual(
        Buffer.from(userWallpaper),
      );
      expect(readFileSync(join(destination, "wallpapers", "task-covers", taskCoverKey))).toEqual(
        Buffer.from(taskCover),
      );
      restored = openDatabase(join(destination, "database.sqlite"));
      expect(restored.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
      expect(restored.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(runMigrations(restored)).toEqual({
        applied: [],
        skipped: migrations.map((item) => item.version),
      });
      expect(runMigrations(restored).applied).toEqual([]);
      const recoveredApp = createApp({
        db: restored,
        wallpapersDir: join(destination, "wallpapers"),
        edition: "self_hosted",
      });
      const me = await recoveredApp.request("/api/auth/me", { headers });
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ user: { id: user.id, email: user.email } });
      const recoveredWorkspace = await recoveredApp.request(`/api/workspaces/${workspace.id}`, {
        headers,
      });
      expect(recoveredWorkspace.status).toBe(200);
      expect(await recoveredWorkspace.json()).toMatchObject({
        workspace: { id: workspace.id, name: "Drill team" },
      });
      const recoveredProject = await recoveredApp.request(`/api/projects/${project.id}`, {
        headers,
      });
      expect(recoveredProject.status).toBe(200);
      expect(await recoveredProject.json()).toMatchObject({
        project: { id: project.id, name: "Recovery project" },
      });
      const recoveredTask = await recoveredApp.request(`/api/tasks/${task.id}`, { headers });
      expect(recoveredTask.status).toBe(200);
      const recoveredCover = await recoveredApp.request(`/api/tasks/${task.id}/cover`, {
        headers,
      });
      expect(recoveredCover.status).toBe(200);
      expect(new Uint8Array(await recoveredCover.arrayBuffer())).toEqual(taskCover);
      expect(await recoveredTask.json()).toMatchObject({
        task: { id: task.id, title: task.title },
      });
      const recoveredSecondTask = await recoveredApp.request(`/api/tasks/${secondTask.id}`, {
        headers,
      });
      expect(recoveredSecondTask.status).toBe(200);
      expect(await recoveredSecondTask.json()).toMatchObject({
        task: { id: secondTask.id, title: secondTask.title },
      });
      const recoveredWallpaper = await recoveredApp.request(
        `/api/projects/${project.id}/wallpaper`,
        { headers },
      );
      expect(recoveredWallpaper.status).toBe(200);
      expect(new Uint8Array(await recoveredWallpaper.arrayBuffer())).toEqual(wallpaper);
      const recoveredUserWallpaper = await recoveredApp.request("/api/auth/wallpaper", { headers });
      expect(recoveredUserWallpaper.status).toBe(200);
      expect(new Uint8Array(await recoveredUserWallpaper.arrayBuffer())).toEqual(userWallpaper);
      checkLive();
    } finally {
      restored?.close();
      db.close();
    }
  });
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
  it.each([307, 308])("does not follow OAuth redirect %i with credentials", async (status) => {
    const requests: string[] = [];
    const request: typeof fetch = async (input, init) => {
      requests.push(String(input));
      expect(init?.redirect).toBe("error");
      const response = new Response(null, {
        status,
        headers: { location: "https://attacker.example/token" },
      });
      if (init?.redirect === "error") throw new TypeError("redirect blocked");
      requests.push(response.headers.get("location")!);
      return Response.json({ access_token: "token" });
    };
    const drive = new GoogleDrive(
      { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
      "test",
      request,
    );
    await expect(drive.list()).rejects.toThrow("redirect blocked");
    expect(requests).toEqual(["https://oauth2.googleapis.com/token"]);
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
