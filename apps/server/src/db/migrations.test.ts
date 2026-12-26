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
        "projects",
        "project_roles",
        "project_members",
        "columns",
        "project_task_counters",
        "tasks",
        "task_assignees",
        "checklists",
        "checklist_items",
        "tags",
        "task_tags",
        "comments",
        "activity_events",
        "saved_views",
        "yjs_documents",
        "sticker_definitions",
        "project_field_settings",
        "task_field_values",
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
      expect(columnNames(db, "projects")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "name",
          "color",
          "icon",
          "prefix",
          "description",
          "archived_at",
          "background",
          "board_default_group_field",
          "board_done_column_id",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "project_roles")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "name",
          "preset",
          "builtin",
          "view_project",
          "edit_tasks",
          "manage_board",
          "manage_fields",
          "manage_automations",
          "manage_members",
          "comment",
          "own_only",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "project_members")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "user_id",
          "group_id",
          "role_id",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "columns")).toEqual(expect.arrayContaining(["hidden"]));
      expect(columnNames(db, "saved_views")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "scope_kind",
          "scope_project_ids",
          "kind",
          "name",
          "grouping_field",
          "filters",
          "sort",
          "hidden_columns",
          "column_order",
          "pinned",
          "created_by",
          "created_at",
          "updated_at",
        ]),
      );

      expect(columnNames(db, "yjs_documents")).toEqual(
        expect.arrayContaining(["document_name", "state", "version", "checksum", "updated_at"]),
      );
      expect(columnNames(db, "sticker_definitions")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "name",
          "type",
          "options",
          "created_by",
          "created_at",
          "updated_at",
          "archived_at",
        ]),
      );
      expect(columnNames(db, "project_field_settings")).toEqual(
        expect.arrayContaining([
          "workspace_id",
          "project_id",
          "field_id",
          "position",
          "visible",
          "label",
          "color",
          "icon",
          "required",
          "show_on_card",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "task_field_values")).toEqual(
        expect.arrayContaining(["workspace_id", "task_id", "field_id", "value", "updated_at"]),
      );
      expect(migrations[migrations.length - 1]?.version).toBe(8);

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

  it("enforces project prefix, role and member constraints and cascades", () => {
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
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );

      expect(() =>
        run(
          db,
          "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w1', 'Two', 'kan')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin) " +
          "VALUES ('r-manager', 'w1', 'p1', 'manager', 'manager', 1)",
      );
      run(
        db,
        "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin) " +
          "VALUES ('r-member', 'w1', 'p1', 'member', 'member', 1)",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO project_roles (id, workspace_id, project_id, name, builtin) " +
            "VALUES ('r-bad', 'w1', 'p1', 'bad', 1)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin) " +
            "VALUES ('r-bad-2', 'w1', 'p1', 'bad-2', 'manager', 0)",
        ),
      ).toThrow();

      expect(() =>
        run(
          db,
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, group_id, role_id) " +
            "VALUES ('m-bad', 'w1', 'p1', 'u1', 'g1', 'r-manager')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO project_members (id, workspace_id, project_id, role_id) " +
            "VALUES ('m-bad-2', 'w1', 'p1', 'r-manager')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, role_id) " +
            "VALUES ('m-u2', 'w1', 'p1', 'u2', 'r-manager')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO project_members (id, workspace_id, project_id, user_id, role_id) " +
          "VALUES ('m1', 'w1', 'p1', 'u1', 'r-manager')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, role_id) " +
            "VALUES ('m-dup', 'w1', 'p1', 'u1', 'r-member')",
        ),
      ).toThrow();
      expect(() => run(db, "DELETE FROM project_roles WHERE id = 'r-manager'")).toThrow();
      expect(() => run(db, "DELETE FROM project_roles WHERE id = 'r-member'")).not.toThrow();

      run(
        db,
        "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin) " +
          "VALUES ('r-viewer', 'w1', 'p1', 'viewer', 'viewer', 1)",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO project_roles (id, workspace_id, project_id, name) " +
            "VALUES ('r-dup', 'w1', 'p1', 'VIEWER')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO project_members (id, workspace_id, project_id, group_id, role_id) " +
          "VALUES ('m-group', 'w1', 'p1', 'g1', 'r-viewer')",
      );
      run(db, "DELETE FROM groups WHERE id = 'g1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM project_members WHERE id = 'm-group'")).toBe(
        0,
      );

      run(db, "DELETE FROM projects WHERE id = 'p1'");
      expect(
        count(db, "SELECT COUNT(*) AS count FROM project_members WHERE project_id = 'p1'"),
      ).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM project_roles WHERE project_id = 'p1'")).toBe(
        0,
      );

      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w1', 'Two', 'DEV')",
      );
      run(
        db,
        "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin) " +
          "VALUES ('r2', 'w1', 'p2', 'manager', 'manager', 1)",
      );
      run(
        db,
        "INSERT INTO project_members (id, workspace_id, project_id, user_id, role_id) " +
          "VALUES ('m-ws', 'w1', 'p2', 'u1', 'r2')",
      );
      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM projects WHERE workspace_id = 'w1'")).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM project_roles WHERE workspace_id = 'w1'"),
      ).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM project_members WHERE workspace_id = 'w1'"),
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces v5 task, tag, checklist and activity constraints and cascades", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u1', 'a@example.com', 'A', 'ph')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position, is_done_column) " +
          "VALUES ('c1', 'w1', 'p1', 'To do', 0, 0)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'KAN-1', 'First', 'c1', 'u1')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t2', 'w1', 'p1', 'KAN-2', 'Second', 'c1', 'u1')",
      );

      expect(() =>
        run(
          db,
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
            "VALUES ('t3', 'w1', 'p1', 'KAN-1', 'Dup', 'u1')",
        ),
      ).toThrow();

      run(db, "INSERT INTO tags (id, workspace_id, name) VALUES ('tag1', 'w1', 'Bug')");
      expect(() =>
        run(db, "INSERT INTO tags (id, workspace_id, name) VALUES ('tag2', 'w1', 'bug')"),
      ).toThrow();

      run(db, "INSERT INTO checklists (id, task_id, title) VALUES ('cl1', 't1', 'Steps')");
      expect(() =>
        run(
          db,
          "INSERT INTO checklist_items (id, checklist_id, task_id, title) " +
            "VALUES ('ci-bad', 'cl1', 't2', 'Wrong task')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO checklist_items (id, checklist_id, task_id, title) " +
          "VALUES ('ci1', 'cl1', 't1', 'Valid')",
      );

      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, actor_id, type) " +
          "VALUES ('ev1', 'w1', 'p1', 't1', 'u1', 'task_created')",
      );
      run(db, "DELETE FROM columns WHERE id = 'c1'");
      expect(
        (db.prepare("SELECT column_id FROM tasks WHERE id = 't1'").get() as { column_id: null })
          .column_id,
      ).toBeNull();

      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM checklists WHERE id = 'cl1'")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM checklist_items WHERE id = 'ci1'")).toBe(0);
      expect(
        (
          db.prepare("SELECT task_id FROM activity_events WHERE id = 'ev1'").get() as {
            task_id: null;
          }
        ).task_id,
      ).toBeNull();
    } finally {
      db.close();
    }
  });

  it("enforces v6 saved view constraints and cascades", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u1', 'a@example.com', 'A', 'ph')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );
      const insertView =
        "INSERT INTO saved_views (id, workspace_id, scope_kind, scope_project_ids, kind, " +
        "name, grouping_field, filters, sort, hidden_columns, column_order, pinned, created_by) " +
        "VALUES (?, 'w1', ?, '[\"p1\"]', ?, 'View', 'status', '{}', '[]', '[]', '[]', ?, 'u1')";
      db.prepare(insertView).run("v1", "project", "board", 1);
      expect(() => db.prepare(insertView).run("v2", "bogus", "board", 0)).toThrow();
      expect(() => db.prepare(insertView).run("v3", "project", "bogus", 0)).toThrow();
      expect(() => db.prepare(insertView).run("v4", "project", "table", 2)).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO saved_views (id, workspace_id, scope_kind, kind, name, created_by) " +
            "VALUES ('v5', 'w1', 'workspace', 'table', 'Missing user', 'nope')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'To do', 0)",
      );
      const hidden = db
        .prepare("SELECT hidden FROM columns WHERE project_id = 'p1' AND id = 'c1'")
        .get() as { hidden: number } | undefined;
      expect(Number(hidden?.hidden)).toBe(0);

      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM saved_views")).toBe(0);

      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u2', 'b@example.com', 'B', 'ph')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w2', 'W2', 'team', 'u1')",
      );
      db.prepare(
        "INSERT INTO saved_views (id, workspace_id, scope_kind, scope_project_ids, kind, " +
          "name, grouping_field, filters, sort, hidden_columns, column_order, pinned, " +
          "created_by) VALUES ('v6', 'w2', 'workspace', '[]', 'table', 'View', NULL, '{}', " +
          "'[]', '[]', '[]', 0, 'u2')",
      ).run();
      run(db, "DELETE FROM users WHERE id = 'u2'");
      expect(count(db, "SELECT COUNT(*) AS count FROM saved_views")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces v8 custom field constraints and cascades", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db);
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u1', 'a@example.com', 'A', 'ph')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w2', 'W2', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'To do', 0)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Task', 'c1', 'u1')",
      );
      run(
        db,
        "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
          "VALUES ('f1', 'w1', 'Stage', 'select', 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
            "VALUES ('f2', 'w1', 'stage', 'text', 'u1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
            "VALUES ('f3', 'w1', 'Bad', 'custom', 'u1')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
          "VALUES ('f4', 'w2', 'Foreign', 'text', 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO project_field_settings (workspace_id, project_id, field_id) " +
            "VALUES ('w1', 'p1', 'f4')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO project_field_settings (workspace_id, project_id, field_id, position) " +
          "VALUES ('w1', 'p1', 'f1', 0)",
      );
      run(
        db,
        "INSERT INTO task_field_values (workspace_id, task_id, field_id, value) " +
          "VALUES ('w1', 't1', 'f1', '\"todo\"')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO task_field_values (workspace_id, task_id, field_id, value) " +
            "VALUES ('w2', 't1', 'f4', '\"cross-workspace\"')",
        ),
      ).toThrow();
      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM task_field_values")).toBe(0);

      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t2', 'w1', 'p1', 'KAN-2', 'Task 2', 'c1', 'u1')",
      );
      run(
        db,
        "INSERT INTO task_field_values (workspace_id, task_id, field_id, value) " +
          "VALUES ('w1', 't2', 'f1', '\"done\"')",
      );
      run(db, "DELETE FROM sticker_definitions WHERE id = 'f1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM task_field_values")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM project_field_settings")).toBe(0);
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
