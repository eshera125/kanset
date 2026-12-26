import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DATABASE_PATH, loadDatabaseConfig } from "./config";
import { openDatabase } from "./connection";
import { migrations } from "./migrations";
import { runMigrations } from "./runner";

const tempDirs: string[] = [];

const createTempDatabasePath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-db-"));
  tempDirs.push(dir);
  return join(dir, "nested", "kanset.db");
};

const run = (db: DatabaseSync, sql: string): void => {
  db.prepare(sql).run();
};

const columnNames = (db: DatabaseSync, table: string): string[] =>
  db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => String(row.name));

const tableNames = (db: DatabaseSync): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => String(row.name));

const count = (db: DatabaseSync, sql: string): number => {
  const row = db.prepare(sql).get();
  return Number(row?.count);
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("database config", () => {
  it("uses ./data/kanset.db by default", () => {
    expect(loadDatabaseConfig({}).path).toBe(join(process.cwd(), DEFAULT_DATABASE_PATH));
  });

  it("honors KANSET_DATABASE_PATH and ignores blank values", () => {
    expect(loadDatabaseConfig({ KANSET_DATABASE_PATH: "/tmp/custom.db" }).path).toBe(
      "/tmp/custom.db",
    );
    expect(loadDatabaseConfig({ KANSET_DATABASE_PATH: "  " }).path).toBe(
      join(process.cwd(), DEFAULT_DATABASE_PATH),
    );
  });
});

describe("migration runner", () => {
  it("applies migrations from scratch and creates the initial schema", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      const result = runMigrations(db);

      expect(result.applied).toEqual(migrations.map((m) => m.version));
      expect(result.skipped).toEqual([]);

      const tables = tableNames(db);
      for (const table of [
        "schema_migrations",
        "users",
        "sessions",
        "workspaces",
        "workspace_members",
        "invites",
        "groups",
        "group_members",
      ]) {
        expect(tables).toContain(table);
      }

      expect(columnNames(db, "users")).toEqual(
        expect.arrayContaining([
          "id",
          "email",
          "display_name",
          "password_hash",
          "state",
          "created_at",
        ]),
      );
      expect(columnNames(db, "sessions")).toEqual(
        expect.arrayContaining([
          "id",
          "user_id",
          "token_hash",
          "device_label",
          "last_seen_at",
          "expires_at",
          "created_at",
        ]),
      );
      expect(columnNames(db, "workspaces")).toEqual(
        expect.arrayContaining(["id", "name", "color", "icon", "kind", "owner_id", "created_at"]),
      );
      expect(columnNames(db, "workspace_members")).toEqual(
        expect.arrayContaining(["workspace_id", "user_id", "role", "created_at"]),
      );
      expect(columnNames(db, "invites")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "token_hash",
          "role",
          "expires_at",
          "created_by",
          "created_at",
          "used_at",
          "used_by",
          "revoked_at",
        ]),
      );
      expect(columnNames(db, "groups")).toEqual(
        expect.arrayContaining(["id", "workspace_id", "name", "created_at"]),
      );
      expect(columnNames(db, "group_members")).toEqual(
        expect.arrayContaining(["group_id", "workspace_id", "user_id", "created_at"]),
      );

      const applied = db
        .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
        .all()
        .map((row) => ({ version: Number(row.version), name: String(row.name) }));
      expect(applied).toEqual(migrations.map((m) => ({ version: m.version, name: m.name })));
    } finally {
      db.close();
    }
  });

  it("is idempotent on repeated runs", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);
      const second = runMigrations(db);

      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(migrations.map((m) => m.version));
      expect(count(db, "SELECT COUNT(*) AS count FROM schema_migrations")).toBe(migrations.length);
    } finally {
      db.close();
    }
  });

  it("enforces foreign keys, CHECK constraints and unique token hashes", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);

      expect(() =>
        run(db, "INSERT INTO sessions (id, user_id, token_hash) VALUES ('s1', 'nope', 'h1')"),
      ).toThrow();

      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u1', 'a@example.com', 'A', 'ph')",
      );
      expect(() =>
        run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'x', 'u1')"),
      ).toThrow();

      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'personal', 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u1', 'g')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) " +
          "VALUES ('w1', 'u1', 'owner')",
      );
      const inviteSql =
        "INSERT INTO invites (id, workspace_id, token_hash, expires_at, created_by) " +
        "VALUES (?, 'w1', 'token-hash', '2099-01-01T00:00:00.000Z', 'u1')";
      db.prepare(inviteSql).run("i1");
      expect(() => db.prepare(inviteSql).run("i2")).toThrow();
    } finally {
      db.close();
    }
  });

  it("cascades group memberships from groups and workspace memberships", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u1', 'a@example.com', 'A', 'ph')",
      );
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u2', 'b@example.com', 'B', 'ph')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u1', 'owner')",
      );
      run(db, "INSERT INTO groups (id, workspace_id, name) VALUES ('g1', 'w1', 'Design')");
      run(
        db,
        "INSERT INTO group_members (group_id, workspace_id, user_id) VALUES ('g1', 'w1', 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO group_members (group_id, workspace_id, user_id) " +
            "VALUES ('g1', 'w1', 'u2')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u2', 'member')",
      );
      run(
        db,
        "INSERT INTO group_members (group_id, workspace_id, user_id) VALUES ('g1', 'w1', 'u2')",
      );
      expect(count(db, "SELECT COUNT(*) AS count FROM group_members")).toBe(2);

      run(db, "DELETE FROM workspace_members WHERE workspace_id = 'w1' AND user_id = 'u2'");
      expect(count(db, "SELECT COUNT(*) AS count FROM group_members")).toBe(1);

      run(db, "DELETE FROM groups WHERE id = 'g1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM group_members")).toBe(0);

      run(db, "INSERT INTO groups (id, workspace_id, name) VALUES ('g2', 'w1', 'Ops')");
      run(
        db,
        "INSERT INTO group_members (group_id, workspace_id, user_id) VALUES ('g2', 'w1', 'u1')",
      );
      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM groups")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM group_members")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("rolls back a failing migration without recording it", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);
      const failing = [
        ...migrations,
        {
          version: 999,
          name: "broken",
          sql: "CREATE TABLE temp_table (id TEXT); INSERT INTO missing_table (id) VALUES ('x');",
        },
      ];

      expect(() => runMigrations(db, failing)).toThrow();
      expect(tableNames(db)).not.toContain("temp_table");
      expect(count(db, "SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 999")).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });
});
