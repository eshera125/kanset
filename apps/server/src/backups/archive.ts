import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "../db/migrations";

const MAGIC = Buffer.from("KANSETB1");
const HEADER_SIZE = 8 + 16 + 12;
const TAG_SIZE = 16;
const CHUNK = 256 * 1024;
const MAX_METADATA = 65536;
const MAX_FILE = 1024 * 1024 * 1024 * 1024;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };

function schemaAtLeast22(value: unknown): boolean {
  return typeof value === "number" && value >= 22;
}
type Entry = { path: string; size: number };
function validEntryPath(path: string): boolean {
  if (path === "database.sqlite") return true;
  const parts = path.split("/");
  return (
    parts.length >= 2 &&
    (parts[0] === "attachments" || parts[0] === "wallpapers") &&
    parts
      .slice(1)
      .every(
        (part) => !!part && part !== "." && part !== ".." && !/[\\\u0000-\u001f\u007f]/.test(part),
      )
  );
}
function writeAll(fd: number, bytes: Buffer): void {
  let offset = 0;
  while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
}
function readExact(fd: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const count = readSync(fd, bytes, offset, length - offset, null);
    if (!count) throw new Error("Truncated backup");
    offset += count;
  }
  return bytes;
}
function entries(
  root: string,
  prefix: string,
): Array<{ path: string; file: string; size: number }> {
  if (!existsSync(root)) throw new Error("Backup volume is missing");
  const results: Array<{ path: string; file: string; size: number }> = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink())
        throw new Error("Symbolic links are not allowed in backup volumes");
      if (stat.isDirectory()) visit(file);
      else if (stat.isFile()) {
        if (stat.size > MAX_FILE) throw new Error("Backup file too large");
        results.push({
          path: `${prefix}/${relative(root, file).split(sep).join("/")}`,
          file,
          size: stat.size,
        });
      } else throw new Error("Unsupported backup volume entry");
    }
  };
  if (!lstatSync(root).isDirectory()) throw new Error("Backup volume is not a directory");
  visit(root);
  return results;
}

/** Synchronous capture keeps the single server event loop from modifying files between the DB and volume snapshot. */
export function createEncryptedArchive(
  db: DatabaseSync,
  volumes: { attachments: string; wallpapers: string },
  spool: string,
  passphrase: string,
): void {
  if (!passphrase) throw new Error("Backup passphrase is required");
  for (const volume of [volumes.attachments, volumes.wallpapers]) {
    const root = resolve(volume);
    const archive = resolve(spool);
    if (archive === root || archive.startsWith(root + sep)) {
      throw new Error("Backup spool overlaps a source volume");
    }
  }
  const snapshot = `${spool}.sqlite`;
  let output: number | undefined;
  try {
    db.prepare("VACUUM INTO ?").run(snapshot);
    const files = [
      { path: "database.sqlite", file: snapshot, size: lstatSync(snapshot).size },
      ...entries(volumes.attachments, "attachments"),
      ...entries(volumes.wallpapers, "wallpapers"),
    ];
    const snapDb = new DatabaseSync(snapshot, { readOnly: true });
    let schemaVersion: number;
    try {
      const integrity = snapDb.prepare("PRAGMA integrity_check").all();
      if (
        integrity.length !== 1 ||
        Object.values(integrity[0]!)[0] !== "ok" ||
        snapDb.prepare("PRAGMA foreign_key_check").all().length
      )
        throw new Error("Invalid SQLite snapshot");
      schemaVersion = Number(
        (
          snapDb.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
            version: number;
          }
        ).version,
      );
      const available = new Set(files.map((file) => file.path));
      for (const row of snapDb
        .prepare("SELECT storage_key FROM project_wallpapers")
        .all() as Array<{ storage_key: string }>) {
        if (!available.has(`wallpapers/${row.storage_key}`))
          throw new Error("Backup missing wallpaper");
      }
      if (schemaVersion >= 27) {
        for (const row of snapDb
          .prepare("SELECT storage_key FROM workspace_wallpapers")
          .all() as Array<{ storage_key: string }>) {
          if (!available.has(`wallpapers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
        }
      }
      if (schemaVersion >= 31) {
        for (const row of snapDb.prepare("SELECT storage_key FROM user_wallpapers").all() as Array<{
          storage_key: string;
        }>) {
          if (!available.has(`wallpapers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
        }
      }
      if (schemaVersion >= 37) {
        for (const row of snapDb
          .prepare("SELECT storage_key FROM task_cover_assets")
          .all() as Array<{
          storage_key: string;
        }>) {
          if (!available.has(`wallpapers/task-covers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
        }
      } else if (schemaVersion >= 35) {
        for (const row of snapDb.prepare("SELECT storage_key FROM task_covers").all() as Array<{
          storage_key: string;
        }>) {
          if (!available.has(`wallpapers/task-covers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
        }
      }
    } finally {
      snapDb.close();
    }
    const header = Buffer.concat([MAGIC, randomBytes(16), randomBytes(12)]);
    const key = scryptSync(passphrase, header.subarray(8, 24), 32, SCRYPT_OPTIONS);
    const cipher = createCipheriv("aes-256-gcm", key, header.subarray(24));
    cipher.setAAD(header);
    output = openSync(spool, "wx", 0o600);
    writeAll(output, header);
    const emit = (bytes: Buffer) => writeAll(output!, cipher.update(bytes));
    const metadata = Buffer.from(
      JSON.stringify({
        format: 1,
        createdAt: new Date().toISOString(),
        schemaVersion: schemaVersion,
      }),
    );
    const metaLength = Buffer.alloc(4);
    metaLength.writeUInt32BE(metadata.length);
    emit(metaLength);
    emit(metadata);
    for (const entry of files) {
      const record = Buffer.from(JSON.stringify({ path: entry.path, size: entry.size }));
      if (!validEntryPath(entry.path)) throw new Error("Invalid backup volume path");
      if (record.length > MAX_METADATA) throw new Error("Backup entry path too long");
      const length = Buffer.alloc(4);
      length.writeUInt32BE(record.length);
      emit(length);
      emit(record);
      const input = openSync(entry.file, "r");
      try {
        let remaining = entry.size;
        const buffer = Buffer.alloc(CHUNK);
        while (remaining > 0) {
          const count = readSync(input, buffer, 0, Math.min(remaining, buffer.length), null);
          if (!count) throw new Error("Backup file changed during capture");
          emit(buffer.subarray(0, count));
          remaining -= count;
        }
        if (readSync(input, buffer, 0, 1, null))
          throw new Error("Backup file changed during capture");
      } finally {
        closeSync(input);
      }
    }
    emit(Buffer.alloc(4));
    writeAll(output, cipher.final());
    writeAll(output, cipher.getAuthTag());
  } finally {
    if (output !== undefined) closeSync(output);
    rmSync(snapshot, { force: true });
  }
}

/** Authenticate completely before interpreting paths or writing restored data. */
export function restoreEncryptedArchive(
  archive: string,
  destination: string,
  passphrase: string,
): void {
  if (!passphrase) throw new Error("Backup passphrase is required");
  if (existsSync(destination)) throw new Error("Restore destination already exists");
  const parent = dirname(resolve(destination));
  const temporary = join(parent, `.kanset-restore-${randomBytes(16).toString("hex")}`);
  mkdirSync(temporary, { mode: 0o700 });
  const plain = join(temporary, ".verified");
  let input: number | undefined;
  let output: number | undefined;
  try {
    input = openSync(archive, "r");
    const size = lstatSync(archive).size;
    if (size < HEADER_SIZE + TAG_SIZE) throw new Error("Invalid backup header");
    const header = readExact(input, HEADER_SIZE);
    if (!header.subarray(0, 8).equals(MAGIC)) throw new Error("Invalid backup header");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      scryptSync(passphrase, header.subarray(8, 24), 32, SCRYPT_OPTIONS),
      header.subarray(24),
    );
    decipher.setAAD(header);
    output = openSync(plain, "wx", 0o600);
    let remaining = size - HEADER_SIZE - TAG_SIZE;
    while (remaining > 0) {
      const bytes = readExact(input, Math.min(remaining, CHUNK));
      remaining -= bytes.length;
      writeAll(output, decipher.update(bytes));
    }
    decipher.setAuthTag(readExact(input, TAG_SIZE));
    writeAll(output, decipher.final());
    closeSync(input);
    input = undefined;
    closeSync(output);
    output = undefined;
    input = openSync(plain, "r");
    const metadataLength = readExact(input, 4).readUInt32BE();
    if (!metadataLength || metadataLength > MAX_METADATA)
      throw new Error("Invalid backup metadata");
    const metadata = JSON.parse(readExact(input, metadataLength).toString("utf8")) as {
      format?: unknown;
      schemaVersion?: unknown;
    };
    if (
      metadata.format !== 1 ||
      !Number.isSafeInteger(metadata.schemaVersion) ||
      Number(metadata.schemaVersion) < 1
    )
      throw new Error("Unsupported backup metadata");
    const seen = new Set<string>();
    while (true) {
      const length = readExact(input, 4).readUInt32BE();
      if (!length) break;
      if (length > MAX_METADATA) throw new Error("Invalid backup entry");
      const entry = JSON.parse(readExact(input, length).toString("utf8")) as Entry;
      if (
        typeof entry.path !== "string" ||
        !Number.isSafeInteger(entry.size) ||
        entry.size < 0 ||
        entry.size > MAX_FILE ||
        !validEntryPath(entry.path) ||
        seen.has(entry.path)
      )
        throw new Error("Invalid backup entry");
      seen.add(entry.path);
      const target = join(temporary, entry.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      output = openSync(target, "wx", 0o600);
      let left = entry.size;
      while (left > 0) {
        const bytes = readExact(input, Math.min(left, CHUNK));
        writeAll(output, bytes);
        left -= bytes.length;
      }
      closeSync(output);
      output = undefined;
    }
    if (readSync(input, Buffer.alloc(1), 0, 1, null) !== 0 || !seen.has("database.sqlite"))
      throw new Error("Invalid backup contents");
    closeSync(input);
    input = undefined;
    mkdirSync(join(temporary, "attachments"), { recursive: true, mode: 0o700 });
    mkdirSync(join(temporary, "wallpapers"), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(temporary, "database.sqlite"), { readOnly: true });
    try {
      const integrity = db.prepare("PRAGMA integrity_check").all();
      if (
        integrity.length !== 1 ||
        Object.values(integrity[0]!)[0] !== "ok" ||
        db.prepare("PRAGMA foreign_key_check").all().length
      )
        throw new Error("Invalid SQLite snapshot");
      const schema = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as {
        version: number;
      };
      if (
        schema.version !== metadata.schemaVersion ||
        schema.version > migrations[migrations.length - 1]!.version
      )
        throw new Error("Backup schema mismatch");
      const wallpapers = db.prepare("SELECT storage_key FROM project_wallpapers").all() as Array<{
        storage_key: string;
      }>;
      for (const row of wallpapers)
        if (!seen.has(`wallpapers/${row.storage_key}`)) throw new Error("Backup missing wallpaper");
      if (Number(metadata.schemaVersion) >= 27) {
        const workspaceWallpapers = db
          .prepare("SELECT storage_key FROM workspace_wallpapers")
          .all() as Array<{ storage_key: string }>;
        for (const row of workspaceWallpapers)
          if (!seen.has(`wallpapers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
      }
      if (Number(metadata.schemaVersion) >= 31) {
        const userWallpapers = db
          .prepare("SELECT storage_key FROM user_wallpapers")
          .all() as Array<{ storage_key: string }>;
        for (const row of userWallpapers)
          if (!seen.has(`wallpapers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
      }
      if (Number(metadata.schemaVersion) >= 37) {
        const taskCovers = db.prepare("SELECT storage_key FROM task_cover_assets").all() as Array<{
          storage_key: string;
        }>;
        for (const row of taskCovers)
          if (!seen.has(`wallpapers/task-covers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
      } else if (Number(metadata.schemaVersion) >= 35) {
        const taskCovers = db.prepare("SELECT storage_key FROM task_covers").all() as Array<{
          storage_key: string;
        }>;
        for (const row of taskCovers)
          if (!seen.has(`wallpapers/task-covers/${row.storage_key}`))
            throw new Error("Backup missing wallpaper");
      }
    } finally {
      db.close();
    }
    const restoredDb = new DatabaseSync(join(temporary, "database.sqlite"));
    try {
      if (schemaAtLeast22(metadata.schemaVersion))
        restoredDb.exec(
          "UPDATE backup_job SET last_status = 'failed', last_error = 'restored_backup' WHERE id = 1 AND last_status = 'running'",
        );
    } finally {
      restoredDb.close();
    }
    rmSync(plain);
    // rename to a previously absent destination on the same filesystem; never replace a live instance.
    // mkdir is used as the no-clobber claim before renaming children below.
    mkdirSync(destination, { mode: 0o700 });
    try {
      for (const name of readdirSync(temporary))
        renameSync(join(temporary, name), join(destination, name));
    } catch (error) {
      rmSync(destination, { recursive: true, force: true });
      throw error;
    }
  } finally {
    if (input !== undefined) closeSync(input);
    if (output !== undefined) closeSync(output);
    rmSync(temporary, { recursive: true, force: true });
  }
}
