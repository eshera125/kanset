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
        "board_automation_settings",
        "board_automation_default_fields",
        "board_automation_required_fields",
        "transfer_rules",
        "transfer_rule_source_columns",
        "transfer_rule_add_assignees",
        "transfer_rule_remove_assignees",
        "transfer_rule_field_values",
        "on_drop_rules",
        "on_drop_rule_field_values",
        "automation_runs",
        "task_idempotency_keys",
        "notes",
        "note_links",
        "places",
        "calendar_feed_tokens",
        "calendar_subscriptions",
        "notification_preferences",
        "notifications",
        "task_due_reminders",
        "project_wallpapers",
        "workspace_wallpapers",
        "user_wallpapers",
        "task_covers",
        "task_cover_assets",
        "task_cover_refs",
        "encryption_key_records",
        "e2ee_documents",
        "e2ee_document_updates",
        "mcp_user_settings",
        "mcp_tokens",
        "mcp_audit_events",
        "reseed_operations",
        "instance_entitlements",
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
          "background",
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
        expect.arrayContaining([
          "id",
          "name",
          "color",
          "icon",
          "kind",
          "owner_id",
          "created_at",
          "background",
        ]),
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
          "project_id",
          "project_role_id",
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
          "color",
          "icon",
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
      expect(columnNames(db, "board_automation_settings")).toEqual(
        expect.arrayContaining([
          "workspace_id",
          "project_id",
          "auto_move_on_complete",
          "auto_complete_on_drop_to_done",
          "auto_archive_completed",
          "auto_archive_delay_days",
          "on_create_assignee_mode",
          "on_create_assignee_user_id",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "board_automation_default_fields")).toEqual(
        expect.arrayContaining(["workspace_id", "project_id", "field_id", "position"]),
      );
      expect(columnNames(db, "board_automation_required_fields")).toEqual(
        expect.arrayContaining(["workspace_id", "project_id", "field_id", "position"]),
      );
      expect(columnNames(db, "transfer_rules")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "target_project_id",
          "target_column_id",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "transfer_rule_source_columns")).toEqual(
        expect.arrayContaining(["rule_id", "workspace_id", "project_id", "column_id", "position"]),
      );
      expect(columnNames(db, "transfer_rule_add_assignees")).toEqual(
        expect.arrayContaining(["rule_id", "workspace_id", "project_id", "user_id"]),
      );
      expect(columnNames(db, "transfer_rule_remove_assignees")).toEqual(
        expect.arrayContaining(["rule_id", "workspace_id", "project_id", "user_id"]),
      );
      expect(columnNames(db, "transfer_rule_field_values")).toEqual(
        expect.arrayContaining(["rule_id", "workspace_id", "project_id", "field_id", "value"]),
      );
      expect(columnNames(db, "on_drop_rules")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "column_id",
          "set_column_id",
          "due_date",
          "due_time",
          "assignee_user_id",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "on_drop_rule_field_values")).toEqual(
        expect.arrayContaining(["rule_id", "workspace_id", "project_id", "field_id", "value"]),
      );
      expect(columnNames(db, "activity_events")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "task_id",
          "task_ref_id",
          "actor_id",
          "type",
          "changes",
          "created_at",
        ]),
      );
      expect(columnNames(db, "task_idempotency_keys")).toEqual(
        expect.arrayContaining([
          "workspace_id",
          "task_id",
          "action",
          "idempotency_key",
          "actor_id",
          "created_at",
        ]),
      );
      expect(columnNames(db, "automation_runs")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "idempotency_key",
          "rule_kind",
          "rule_id",
          "task_id",
          "task_ref_id",
          "actor_id",
          "status",
          "result",
          "created_at",
        ]),
      );
      expect(columnNames(db, "notes")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "project_id",
          "title",
          "body",
          "pinned",
          "created_by",
          "created_at",
          "updated_at",
          "archived_at",
        ]),
      );
      expect(columnNames(db, "note_links")).toEqual(
        expect.arrayContaining([
          "source_note_id",
          "workspace_id",
          "target_kind",
          "target_id",
          "raw",
          "label",
          "position",
          "created_at",
        ]),
      );
      expect(columnNames(db, "places")).toEqual(
        expect.arrayContaining([
          "id",
          "workspace_id",
          "name",
          "address",
          "lat",
          "lon",
          "created_by",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "tasks")).toEqual(
        expect.arrayContaining([
          "color",
          "pinned",
          "mirror_of_task_id",
          "place_id",
          "address",
          "latitude",
          "longitude",
        ]),
      );
      expect(columnNames(db, "calendar_feed_tokens")).toEqual(
        expect.arrayContaining([
          "id",
          "user_id",
          "label",
          "token_hash",
          "created_at",
          "revoked_at",
          "last_used_at",
        ]),
      );
      expect(columnNames(db, "calendar_subscriptions")).toEqual(
        expect.arrayContaining([
          "id",
          "user_id",
          "name",
          "url",
          "color",
          "enabled",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "notification_preferences")).toEqual(
        expect.arrayContaining([
          "user_id",
          "in_app_assignment",
          "email_assignment",
          "in_app_mention",
          "email_mention",
          "in_app_comment",
          "email_comment",
          "in_app_due_reminder",
          "email_due_reminder",
          "due_reminder_before_minutes",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "notifications")).toEqual(
        expect.arrayContaining([
          "id",
          "user_id",
          "workspace_id",
          "project_id",
          "task_id",
          "comment_id",
          "actor_id",
          "kind",
          "title",
          "body",
          "data",
          "in_app",
          "dedupe_key",
          "read_at",
          "email_status",
          "email_sent_at",
          "email_error",
          "created_at",
        ]),
      );
      expect(columnNames(db, "task_due_reminders")).toEqual(
        expect.arrayContaining([
          "id",
          "task_id",
          "user_id",
          "reminder_kind",
          "due_occurrence",
          "sent_at",
        ]),
      );
      expect(columnNames(db, "project_wallpapers")).toEqual(
        expect.arrayContaining([
          "project_id",
          "storage_key",
          "filename",
          "mime",
          "size_bytes",
          "checksum",
          "uploaded_by",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "workspace_wallpapers")).toEqual(
        expect.arrayContaining([
          "workspace_id",
          "storage_key",
          "filename",
          "mime",
          "size_bytes",
          "checksum",
          "uploaded_by",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "encryption_key_records")).toEqual(
        expect.arrayContaining([
          "user_id",
          "key_version",
          "wrapped_account_key",
          "passphrase_salt",
          "passphrase_params",
          "passphrase_iv",
          "wrapped_recovery_key",
          "recovery_salt",
          "recovery_params",
          "recovery_iv",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "e2ee_documents")).toEqual(
        expect.arrayContaining([
          "workspace_id",
          "doc_name",
          "snapshot_ciphertext",
          "snapshot_iv",
          "snapshot_key_version",
          "snapshot_checksum",
          "snapshot_byte_length",
          "snapshot_seq",
          "created_at",
          "updated_at",
        ]),
      );
      expect(columnNames(db, "e2ee_document_updates")).toEqual(
        expect.arrayContaining([
          "seq",
          "workspace_id",
          "doc_name",
          "device_id",
          "key_version",
          "ciphertext",
          "iv",
          "byte_length",
          "checksum",
          "created_at",
        ]),
      );
      expect(columnNames(db, "mcp_user_settings")).toEqual(
        expect.arrayContaining(["user_id", "write_enabled", "updated_at"]),
      );
      expect(columnNames(db, "mcp_tokens")).toEqual(
        expect.arrayContaining([
          "id",
          "user_id",
          "label",
          "token_hash",
          "scope",
          "workspace_ids",
          "project_ids",
          "metadata",
          "expires_at",
          "created_at",
          "revoked_at",
          "last_used_at",
        ]),
      );
      expect(columnNames(db, "mcp_audit_events")).toEqual(
        expect.arrayContaining([
          "id",
          "user_id",
          "token_id",
          "action",
          "target_type",
          "target_id",
          "workspace_id",
          "project_id",
          "outcome",
          "error_code",
          "operation_id",
          "metadata",
          "created_at",
        ]),
      );
      expect(columnNames(db, "reseed_operations")).toEqual([
        "operation_id",
        "workspace_id",
        "actor_user_id",
        "idempotency_key",
        "request_digest",
        "reason",
        "outcome",
        "document_count",
        "created_at",
        "completed_at",
      ]);
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get("idx_reseed_operations_workspace_created"),
      ).toBeDefined();
      expect(migrations[migrations.length - 1]?.version).toBe(38);
      expect(columnNames(db, "instance_entitlements")).toEqual([
        "id",
        "plan_id",
        "billing_cycle",
        "status",
        "seat_limit",
        "storage_limit_bytes",
        "current_period_end",
        "provider",
        "external_subscription_id",
        "updated_at",
      ]);
      const insertEntitlements = db.prepare(
        "INSERT INTO instance_entitlements " +
          "(id, plan_id, billing_cycle, status, seat_limit, storage_limit_bytes, provider, updated_at) " +
          "VALUES (?, 'team', 'monthly', 'active', ?, ?, 'static', '2026-01-01T00:00:00Z')",
      );
      expect(() => insertEntitlements.run(2, 1, 0)).toThrow();
      expect(() => insertEntitlements.run(1, 0, 0)).toThrow();
      expect(() => insertEntitlements.run(1, 1, -1)).toThrow();
      insertEntitlements.run(1, 1, 0);
      expect(() => insertEntitlements.run(1, 1, 0)).toThrow();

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

  it("enforces v9 automation constraints and cascades", () => {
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
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w2', 'W2', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u1', 'owner')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u2', 'member')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w1', 'Two', 'DEV')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'To do', 0)",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c2', 'w1', 'p1', 'Done', 1)",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c3', 'w1', 'p2', 'Inbox', 0)",
      );
      run(
        db,
        "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
          "VALUES ('f1', 'w1', 'Stage', 'select', 'u1')",
      );
      run(
        db,
        "INSERT INTO project_field_settings (workspace_id, project_id, field_id, position) " +
          "VALUES ('w1', 'p1', 'f1', 0)",
      );

      run(
        db,
        "INSERT INTO board_automation_settings " +
          "(workspace_id, project_id, auto_archive_delay_days) VALUES ('w1', 'p1', 3)",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO board_automation_settings " +
            "(workspace_id, project_id, auto_archive_delay_days) VALUES ('w1', 'p2', -1)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO board_automation_settings " +
            "(workspace_id, project_id, on_create_assignee_mode) " +
            "VALUES ('w1', 'p2', 'someone')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO board_automation_default_fields " +
          "(workspace_id, project_id, field_id, position) VALUES ('w1', 'p1', 'f1', 0)",
      );

      run(
        db,
        "INSERT INTO transfer_rules " +
          "(id, workspace_id, project_id, target_project_id, target_column_id) " +
          "VALUES ('tr1', 'w1', 'p1', 'p2', 'c3')",
      );
      run(
        db,
        "INSERT INTO transfer_rule_source_columns " +
          "(rule_id, workspace_id, project_id, column_id, position) " +
          "VALUES ('tr1', 'w1', 'p1', 'c1', 0)",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO transfer_rule_source_columns " +
            "(rule_id, workspace_id, project_id, column_id, position) " +
            "VALUES ('tr1', 'w1', 'p1', 'c3', 1)",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO transfer_rule_add_assignees (rule_id, workspace_id, project_id, user_id) " +
          "VALUES ('tr1', 'w1', 'p1', 'u2')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO transfer_rule_field_values " +
            "(rule_id, workspace_id, project_id, field_id, value) " +
            "VALUES ('tr1', 'w1', 'p2', 'f1', '\"todo\"')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO transfer_rule_field_values " +
          "(rule_id, workspace_id, project_id, field_id, value) " +
          "VALUES ('tr1', 'w1', 'p1', 'f1', '\"todo\"')",
      );

      run(
        db,
        "INSERT INTO on_drop_rules " +
          "(id, workspace_id, project_id, column_id, set_column_id, assignee_user_id) " +
          "VALUES ('dr1', 'w1', 'p1', 'c1', 'c2', 'u2')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id) " +
            "VALUES ('dr2', 'w1', 'p1', 'c1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id) " +
            "VALUES ('dr3', 'w1', 'p1', 'c3')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, set_column_id) " +
            "VALUES ('dr-bad-set-proj', 'w1', 'p1', 'c2', 'c3')",
        ),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        run(db, "UPDATE on_drop_rules SET set_column_id = 'c3' WHERE id = 'dr1'"),
      ).toThrow(/FOREIGN KEY constraint failed/);
      run(
        db,
        "INSERT INTO on_drop_rule_field_values " +
          "(rule_id, workspace_id, project_id, field_id, value) " +
          "VALUES ('dr1', 'w1', 'p1', 'f1', '\"todo\"')",
      );

      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Task', 'c1', 'u1')",
      );
      run(
        db,
        "INSERT INTO automation_runs " +
          "(id, workspace_id, project_id, idempotency_key, rule_kind, rule_id, task_id, " +
          "actor_id, status, result) " +
          "VALUES ('run1', 'w1', 'p1', 'key-1', 'transfer_rule', 'tr1', 't1', 'u1', " +
          "'applied', '{}')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO automation_runs " +
            "(id, workspace_id, project_id, idempotency_key, rule_kind, status) " +
            "VALUES ('run2', 'w1', 'p1', 'key-1', 'transfer_rule', 'applied')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO automation_runs " +
            "(id, workspace_id, project_id, idempotency_key, rule_kind, status) " +
            "VALUES ('run3', 'w1', 'p1', 'key-3', 'bogus', 'applied')",
        ),
      ).toThrow();

      run(db, "DELETE FROM columns WHERE id = 'c3'");
      expect(count(db, "SELECT COUNT(*) AS count FROM transfer_rules")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM transfer_rule_source_columns")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM transfer_rule_add_assignees")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM transfer_rule_field_values")).toBe(0);

      run(db, "DELETE FROM columns WHERE id = 'c2'");
      expect(
        (
          db.prepare("SELECT set_column_id FROM on_drop_rules WHERE id = 'dr1'").get() as {
            set_column_id: null;
          }
        ).set_column_id,
      ).toBeNull();

      run(db, "DELETE FROM columns WHERE id = 'c1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM on_drop_rules")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM on_drop_rule_field_values")).toBe(0);

      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(
        (
          db.prepare("SELECT task_id FROM automation_runs WHERE id = 'run1'").get() as {
            task_id: null;
          }
        ).task_id,
      ).toBeNull();

      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c4', 'w1', 'p2', 'Done', 1)",
      );
      run(
        db,
        "INSERT INTO transfer_rules " +
          "(id, workspace_id, project_id, target_project_id, target_column_id) " +
          "VALUES ('tr2', 'w1', 'p1', 'p2', 'c4')",
      );
      run(
        db,
        "INSERT INTO transfer_rule_field_values " +
          "(rule_id, workspace_id, project_id, field_id, value) " +
          "VALUES ('tr2', 'w1', 'p1', 'f1', '\"done\"')",
      );
      run(db, "DELETE FROM sticker_definitions WHERE id = 'f1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM transfer_rule_field_values")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM board_automation_default_fields")).toBe(0);

      run(
        db,
        "INSERT INTO transfer_rules " +
          "(id, workspace_id, project_id, target_project_id, target_column_id) " +
          "VALUES ('tr3', 'w1', 'p1', 'p2', 'c4')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c5', 'w1', 'p1', 'Review', 2)",
      );
      run(
        db,
        "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id) " +
          "VALUES ('dr2', 'w1', 'p1', 'c5')",
      );
      run(db, "DELETE FROM projects WHERE id = 'p1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM board_automation_settings")).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM transfer_rules WHERE project_id = 'p1'"),
      ).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM on_drop_rules")).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM automation_runs WHERE project_id = 'p1'"),
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces workspace member assignees and cleans up empty rules", () => {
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
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u3', 'c@example.com', 'C', 'ph')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W1', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w2', 'W2', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u1', 'owner')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u2', 'member')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w2', 'u1', 'owner')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w2', 'u2', 'member')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'ONE')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w2', 'Two', 'TWO')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'Source', 0)",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c2', 'w1', 'p1', 'Next', 1)",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c3', 'w1', 'p1', 'Extra', 2)",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c4', 'w2', 'p2', 'Other', 0)",
      );
      run(
        db,
        "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
          "VALUES ('f1', 'w1', 'Tag', 'text', 'u1')",
      );

      expect(() =>
        run(
          db,
          "INSERT INTO board_automation_settings " +
            "(workspace_id, project_id, on_create_assignee_mode, on_create_assignee_user_id) " +
            "VALUES ('w1', 'p1', 'specific', 'u3')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO board_automation_settings " +
            "(workspace_id, project_id, on_create_assignee_mode) " +
            "VALUES ('w1', 'p1', 'specific')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO board_automation_settings " +
            "(workspace_id, project_id, on_create_assignee_mode, on_create_assignee_user_id) " +
            "VALUES ('w1', 'p1', 'author', 'u2')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, assignee_user_id) " +
            "VALUES ('bad-drop', 'w1', 'p1', 'c1', 'u3')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, set_column_id) " +
            "VALUES ('bad-drop-ws', 'w1', 'p1', 'c3', 'c4')",
        ),
      ).toThrow(/FOREIGN KEY constraint failed/);

      run(
        db,
        "INSERT INTO board_automation_settings " +
          "(workspace_id, project_id, on_create_assignee_mode, on_create_assignee_user_id) " +
          "VALUES ('w1', 'p1', 'specific', 'u2')",
      );
      run(
        db,
        "INSERT INTO board_automation_settings " +
          "(workspace_id, project_id, on_create_assignee_mode, on_create_assignee_user_id) " +
          "VALUES ('w2', 'p2', 'specific', 'u2')",
      );
      run(
        db,
        "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, assignee_user_id) " +
          "VALUES ('dr-only-user', 'w1', 'p1', 'c1', 'u2')",
      );
      run(
        db,
        "INSERT INTO on_drop_rules " +
          "(id, workspace_id, project_id, column_id, due_date, assignee_user_id) " +
          "VALUES ('dr-keep', 'w1', 'p1', 'c2', '2026-05-01', 'u2')",
      );
      run(
        db,
        "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, assignee_user_id) " +
          "VALUES ('dr-w2', 'w2', 'p2', 'c4', 'u2')",
      );
      expect(() =>
        run(db, "UPDATE on_drop_rules SET set_column_id = 'c4' WHERE id = 'dr-keep'"),
      ).toThrow(/FOREIGN KEY constraint failed/);

      run(db, "DELETE FROM workspace_members WHERE workspace_id = 'w1' AND user_id = 'u2'");
      expect(
        db
          .prepare(
            "SELECT on_create_assignee_mode AS mode, on_create_assignee_user_id AS userId " +
              "FROM board_automation_settings WHERE project_id = 'p1'",
          )
          .get(),
      ).toEqual({ mode: "none", userId: null });
      expect(
        db
          .prepare(
            "SELECT on_create_assignee_mode AS mode, on_create_assignee_user_id AS userId " +
              "FROM board_automation_settings WHERE project_id = 'p2'",
          )
          .get(),
      ).toEqual({ mode: "specific", userId: "u2" });
      expect(
        count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = 'dr-only-user'"),
      ).toBe(0);
      expect(
        (
          db.prepare("SELECT assignee_user_id FROM on_drop_rules WHERE id = 'dr-keep'").get() as {
            assignee_user_id: null;
          }
        ).assignee_user_id,
      ).toBeNull();
      expect(
        (
          db.prepare("SELECT assignee_user_id FROM on_drop_rules WHERE id = 'dr-w2'").get() as {
            assignee_user_id: string;
          }
        ).assignee_user_id,
      ).toBe("u2");

      run(db, "DELETE FROM users WHERE id = 'u2'");
      expect(
        db
          .prepare(
            "SELECT on_create_assignee_mode AS mode, on_create_assignee_user_id AS userId " +
              "FROM board_automation_settings WHERE project_id = 'p2'",
          )
          .get(),
      ).toEqual({ mode: "none", userId: null });
      expect(count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = 'dr-w2'")).toBe(0);

      run(
        db,
        "INSERT INTO transfer_rules " +
          "(id, workspace_id, project_id, target_project_id, target_column_id) " +
          "VALUES ('tr-last-src', 'w1', 'p1', 'p1', 'c2')",
      );
      run(
        db,
        "INSERT INTO transfer_rule_source_columns " +
          "(rule_id, workspace_id, project_id, column_id, position) " +
          "VALUES ('tr-last-src', 'w1', 'p1', 'c1', 0)",
      );
      run(
        db,
        "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, set_column_id) " +
          "VALUES ('dr-only-col', 'w1', 'p1', 'c3', 'c1')",
      );
      run(db, "DELETE FROM columns WHERE id = 'c1'");
      expect(
        count(db, "SELECT COUNT(*) AS count FROM transfer_rules WHERE id = 'tr-last-src'"),
      ).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = 'dr-only-col'"),
      ).toBe(0);

      run(
        db,
        "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id) " +
          "VALUES ('dr-only-field', 'w1', 'p1', 'c3')",
      );
      run(
        db,
        "INSERT INTO on_drop_rule_field_values " +
          "(rule_id, workspace_id, project_id, field_id, value) " +
          "VALUES ('dr-only-field', 'w1', 'p1', 'f1', '\"v\"')",
      );
      run(db, "DELETE FROM sticker_definitions WHERE id = 'f1'");
      expect(
        count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = 'dr-only-field'"),
      ).toBe(0);

      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1b', 'w1', 'OneB', 'ONB')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1b', 'w1', 'p1b', 'Todo', 0)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t-w1', 'w1', 'p1', 'ONE-1', 'W1 Task', 'c2', 'u1')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t-p1b', 'w1', 'p1b', 'ONB-1', 'P1B Task', 'c1b', 'u1')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t-w2', 'w2', 'p2', 'TWO-1', 'W2 Task', 'c4', 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO automation_runs " +
            "(id, workspace_id, project_id, idempotency_key, rule_kind, task_id, status) " +
            "VALUES ('run-foreign-ws', 'w1', 'p1', 'key-foreign-ws', 'board_settings', " +
            "'t-w2', 'applied')",
        ),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        run(
          db,
          "INSERT INTO automation_runs " +
            "(id, workspace_id, project_id, idempotency_key, rule_kind, task_id, status) " +
            "VALUES ('run-other-proj', 'w1', 'p1', 'key-other-proj', 'board_settings', " +
            "'t-p1b', 'applied')",
        ),
      ).toThrow(/FOREIGN KEY constraint failed/);
      run(
        db,
        "INSERT INTO automation_runs " +
          "(id, workspace_id, project_id, idempotency_key, rule_kind, task_id, status) " +
          "VALUES ('run-valid-w1', 'w1', 'p1', 'key-valid-w1', 'board_settings', " +
          "'t-w1', 'applied')",
      );
      expect(() =>
        run(db, "UPDATE automation_runs SET task_id = 't-w2' WHERE id = 'run-valid-w1'"),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        run(db, "UPDATE automation_runs SET task_id = 't-p1b' WHERE id = 'run-valid-w1'"),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        run(db, "UPDATE automation_runs SET project_id = 'p1b' WHERE id = 'run-valid-w1'"),
      ).toThrow(/FOREIGN KEY constraint failed/);
      run(db, "DELETE FROM tasks WHERE id = 't-w1'");
      expect(
        db
          .prepare("SELECT id, task_id, task_ref_id FROM automation_runs WHERE id = 'run-valid-w1'")
          .get(),
      ).toEqual({ id: "run-valid-w1", task_id: null, task_ref_id: "t-w1" });
      expect(() =>
        run(db, "UPDATE automation_runs SET task_ref_id = 'other' WHERE id = 'run-valid-w1'"),
      ).toThrow(/automation_runs\.task_ref_id is immutable/);
    } finally {
      db.close();
    }
  });

  it("backfills automation_runs.task_ref_id when upgrading from v9 to v10", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      const upToV9 = migrations.filter((migration) => migration.version <= 9);
      runMigrations(db, upToV9);
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) " +
          "VALUES ('u1', 'a@b.c', 'h', 'A')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) " +
          "VALUES ('w1', 'Team', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) " +
          "VALUES ('p1', 'w1', 'One', 'ONE')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'Todo', 1)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'ONE-1', 'Task', 'c1', 'u1')",
      );
      run(
        db,
        "INSERT INTO automation_runs " +
          "(id, workspace_id, project_id, idempotency_key, rule_kind, task_id, status) " +
          "VALUES ('run-v9', 'w1', 'p1', 'key-v9', 'board_settings', 't1', 'applied')",
      );
      run(
        db,
        "INSERT INTO activity_events " +
          "(id, workspace_id, project_id, task_id, actor_id, type) " +
          "VALUES ('ev-v9', 'w1', 'p1', 't1', 'u1', 'task_created')",
      );

      const upgraded = runMigrations(db, migrations);
      expect(upgraded.applied).toEqual([
        10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
        33, 34, 35, 36, 37, 38,
      ]);
      expect(
        db
          .prepare("SELECT id, task_id, task_ref_id FROM automation_runs WHERE id = 'run-v9'")
          .get(),
      ).toEqual({ id: "run-v9", task_id: "t1", task_ref_id: "t1" });
      expect(
        db.prepare("SELECT id, task_id, task_ref_id FROM activity_events WHERE id = 'ev-v9'").get(),
      ).toEqual({ id: "ev-v9", task_id: "t1", task_ref_id: "t1" });
      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(
        db
          .prepare("SELECT id, task_id, task_ref_id FROM automation_runs WHERE id = 'run-v9'")
          .get(),
      ).toEqual({ id: "run-v9", task_id: null, task_ref_id: "t1" });
      expect(
        db.prepare("SELECT id, task_id, task_ref_id FROM activity_events WHERE id = 'ev-v9'").get(),
      ).toEqual({ id: "ev-v9", task_id: null, task_ref_id: "t1" });
      expect(() =>
        run(db, "UPDATE activity_events SET task_ref_id = 'other' WHERE id = 'ev-v9'"),
      ).toThrow(/activity_events\.task_ref_id is immutable/);
    } finally {
      db.close();
    }
  });

  it("enforces v11 note and note_links constraints and cascades", () => {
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
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W1', 'team', 'u1')",
      );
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
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w2', 'Two', 'TWO')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'Todo', 0)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Task', 'c1', 'u1')",
      );

      run(
        db,
        "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by) " +
          "VALUES ('n1', 'w1', NULL, 'Note 1', '', 0, 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO notes (id, workspace_id, project_id, title, created_by) " +
            "VALUES ('n-bad', 'w1', 'p2', 'Cross workspace', 'u1')",
        ),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() => run(db, "UPDATE notes SET project_id = 'p2' WHERE id = 'n1'")).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      expect(() =>
        run(
          db,
          "INSERT INTO notes (id, workspace_id, project_id, title, pinned, created_by) " +
            "VALUES ('n-bad-pin', 'w1', NULL, 'Pinned', 2, 'u1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO notes (id, workspace_id, project_id, title, created_by) " +
            "VALUES ('n-bad-user', 'w1', NULL, 'No user', 'missing')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by) " +
          "VALUES ('n2', 'w1', 'p1', 'Project note', '', 1, 'u1')",
      );
      run(
        db,
        "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by) " +
          "VALUES ('n3', 'w1', NULL, 'Note 3', '', 0, 'u1')",
      );
      const insertLink =
        "INSERT INTO note_links (source_note_id, workspace_id, target_kind, target_id, raw, " +
        "label, position) VALUES (?, 'w1', ?, ?, ?, ?, ?)";
      db.prepare(insertLink).run("n1", "note", "n2", "[[Project note]]", null, 0);
      db.prepare(insertLink).run("n1", "task", "t1", "[[KAN-1]]", "KAN-1", 1);
      db.prepare(insertLink).run("n1", "project", "p1", "[[project:p1]]", null, 2);
      expect(() =>
        db.prepare(insertLink).run("n1", "note", "n2", "[[Project note]]", null, 3),
      ).toThrow();
      expect(() => db.prepare(insertLink).run("n1", "bogus", "x", "[[bogus]]", null, 4)).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO note_links (source_note_id, workspace_id, target_kind, target_id, raw) " +
            "VALUES ('missing', 'w1', 'note', 'n3', '[[Note 3]]')",
        ),
      ).toThrow();

      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(
        count(
          db,
          "SELECT COUNT(*) AS count FROM note_links " +
            "WHERE target_kind = 'task' AND target_id = 't1'",
        ),
      ).toBe(0);

      db.prepare(insertLink).run("n2", "note", "n3", "[[Note 3]]", null, 0);
      run(db, "DELETE FROM notes WHERE id = 'n2'");
      expect(
        count(db, "SELECT COUNT(*) AS count FROM note_links WHERE source_note_id = 'n2'"),
      ).toBe(0);
      expect(
        count(
          db,
          "SELECT COUNT(*) AS count FROM note_links " +
            "WHERE target_kind = 'note' AND target_id = 'n2'",
        ),
      ).toBe(0);

      run(
        db,
        "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by) " +
          "VALUES ('n5', 'w1', 'p1', 'Kept note', '', 0, 'u1')",
      );
      run(db, "DELETE FROM projects WHERE id = 'p1'");
      expect(
        (
          db.prepare("SELECT project_id FROM notes WHERE id = 'n5'").get() as {
            project_id: string | null;
          }
        ).project_id,
      ).toBeNull();
      expect(
        count(
          db,
          "SELECT COUNT(*) AS count FROM note_links " +
            "WHERE target_kind = 'project' AND target_id = 'p1'",
        ),
      ).toBe(0);

      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM notes WHERE workspace_id = 'w1'")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM note_links WHERE workspace_id = 'w1'")).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });

  it("enforces v12 place and task location constraints, cascades and SET NULL references", () => {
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
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W1', 'team', 'u1')",
      );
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
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w2', 'Two', 'TWO')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'Todo', 0)",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c2', 'w2', 'p2', 'Todo', 0)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Task', 'c1', 'u1')",
      );

      run(
        db,
        "INSERT INTO places (id, workspace_id, name, address, lat, lon, created_by) " +
          "VALUES ('pl1', 'w1', 'Office', 'Main street 1', 55.75, 37.62, 'u1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO places (id, workspace_id, name, lat, lon, created_by) " +
            "VALUES ('pl-bad-lat', 'w1', 'Bad', 91, 0, 'u1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO places (id, workspace_id, name, lat, lon, created_by) " +
            "VALUES ('pl-bad-lon', 'w1', 'Bad', 0, 181, 'u1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO places (id, workspace_id, name, lat, created_by) " +
            "VALUES ('pl-bad-pair', 'w1', 'Bad', 10, 'u1')",
        ),
      ).toThrow();
      const longAddress = "a".repeat(501);
      const longAddressSql =
        "INSERT INTO places (id, workspace_id, name, address, created_by) " +
        `VALUES ('pl-bad-address', 'w1', 'Bad', '${longAddress}', 'u1')`;
      expect(() => run(db, longAddressSql)).toThrow();

      run(
        db,
        "INSERT INTO places (id, workspace_id, name, created_by) " +
          "VALUES ('pl2', 'w2', 'Other', 'u1')",
      );

      expect(() =>
        run(
          db,
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
            "created_by, place_id) VALUES ('t-bad', 'w1', 'p1', 'KAN-BAD', 'Bad', 'c1', " +
            "'u1', 'pl2')",
        ),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() => run(db, "UPDATE tasks SET place_id = 'pl2' WHERE id = 't1'")).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      expect(() => run(db, "UPDATE tasks SET latitude = 10 WHERE id = 't1'")).toThrow();
      expect(() =>
        run(db, "UPDATE tasks SET latitude = 91, longitude = 0 WHERE id = 't1'"),
      ).toThrow();
      const updateLongAddressSql =
        "UPDATE tasks SET address = '" + longAddress + "' WHERE id = 't1'";
      expect(() => run(db, updateLongAddressSql)).toThrow();

      run(
        db,
        "UPDATE tasks SET place_id = 'pl1', address = 'Main street 1', latitude = 55.75, " +
          "longitude = 37.62 WHERE id = 't1'",
      );
      const locatedRow = db
        .prepare("SELECT place_id, address, latitude, longitude FROM tasks WHERE id = 't1'")
        .get();
      expect(locatedRow).toEqual({
        place_id: "pl1",
        address: "Main street 1",
        latitude: 55.75,
        longitude: 37.62,
      });

      expect(() => run(db, "UPDATE places SET workspace_id = 'w2' WHERE id = 'pl1'")).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      expect(db.prepare("SELECT workspace_id FROM places WHERE id = 'pl1'").get()).toEqual({
        workspace_id: "w1",
      });

      run(db, "UPDATE places SET workspace_id = 'w1' WHERE id = 'pl2'");
      expect(db.prepare("SELECT workspace_id FROM places WHERE id = 'pl2'").get()).toEqual({
        workspace_id: "w1",
      });

      run(db, "DELETE FROM places WHERE id = 'pl1'");
      const clearedRow = db.prepare("SELECT place_id FROM tasks WHERE id = 't1'").get();
      expect(clearedRow).toEqual({ place_id: null });

      run(
        db,
        "INSERT INTO places (id, workspace_id, name, created_by) " +
          "VALUES ('pl3', 'w1', 'Kept', 'u1')",
      );
      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM places WHERE workspace_id = 'w1'")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces v13 calendar constraints, cascades and unique URLs", () => {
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
        "INSERT INTO calendar_feed_tokens (id, user_id, label, token_hash) " +
          "VALUES ('ft1', 'u1', 'Laptop', 'hash-1')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_feed_tokens (id, user_id, token_hash) " +
            "VALUES ('ft-dup', 'u1', 'hash-1')",
        ),
      ).toThrow(/UNIQUE constraint failed/);
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_feed_tokens (id, user_id, label, token_hash) " +
            `VALUES ('ft-long', 'u1', '${"a".repeat(201)}', 'hash-long')`,
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_feed_tokens (id, user_id, label, token_hash) " +
            "VALUES ('ft-empty', 'u1', '', 'hash-empty')",
        ),
      ).toThrow();
      expect(() =>
        run(db, "UPDATE calendar_feed_tokens SET token_hash = 'hash-1' WHERE id = 'ft1'"),
      ).not.toThrow();
      run(
        db,
        "UPDATE calendar_feed_tokens SET revoked_at = '2026-05-01T00:00:00.000Z' WHERE id = 'ft1'",
      );
      const feedRow = db
        .prepare("SELECT label, revoked_at FROM calendar_feed_tokens WHERE id = 'ft1'")
        .get();
      expect(feedRow).toEqual({ label: "Laptop", revoked_at: "2026-05-01T00:00:00.000Z" });

      run(
        db,
        "INSERT INTO calendar_subscriptions (id, user_id, name, url, color, enabled) " +
          "VALUES ('sub1', 'u1', 'Work', 'https://example.com/cal.ics', '#336699', 1)",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_subscriptions (id, user_id, name, url) " +
            "VALUES ('sub-dup', 'u1', 'Dup', 'https://example.com/cal.ics')",
        ),
      ).toThrow(/UNIQUE constraint failed/);
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_subscriptions (id, user_id, name, url, enabled) " +
            "VALUES ('sub-enabled', 'u1', 'Bad', 'https://example.com/2.ics', 2)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_subscriptions (id, user_id, name, url) " +
            `VALUES ('sub-long', 'u1', '${"a".repeat(201)}', 'https://example.com/3.ics')`,
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO calendar_subscriptions (id, user_id, name, url, color) " +
            `VALUES ('sub-color', 'u1', 'C', 'https://example.com/4.ics', '${"a".repeat(33)}')`,
        ),
      ).toThrow();

      run(db, "DELETE FROM users WHERE id = 'u1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM calendar_feed_tokens")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM calendar_subscriptions")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces v14 notification preferences, notifications and due reminders", () => {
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
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W1', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) " +
          "VALUES ('w1', 'u1', 'owner')",
      );
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) " +
          "VALUES ('w1', 'u2', 'member')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, position) " +
          "VALUES ('c1', 'w1', 'p1', 'Todo', 0)",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, " +
          "created_by) VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Task', 'c1', 'u1')",
      );

      run(db, "INSERT INTO notification_preferences (user_id) VALUES ('u1')");
      const preferences = db
        .prepare(
          "SELECT in_app_assignment, email_assignment, in_app_mention, email_mention, " +
            "in_app_comment, email_comment, in_app_due_reminder, email_due_reminder, " +
            "due_reminder_before_minutes FROM notification_preferences WHERE user_id = 'u1'",
        )
        .get();
      expect(preferences).toEqual({
        in_app_assignment: 0,
        email_assignment: 0,
        in_app_mention: 0,
        email_mention: 0,
        in_app_comment: 0,
        email_comment: 0,
        in_app_due_reminder: 0,
        email_due_reminder: 0,
        due_reminder_before_minutes: 60,
      });
      expect(() =>
        run(
          db,
          "UPDATE notification_preferences SET due_reminder_before_minutes = 43201 " +
            "WHERE user_id = 'u1'",
        ),
      ).toThrow();
      expect(() =>
        run(db, "UPDATE notification_preferences SET in_app_assignment = 2 WHERE user_id = 'u1'"),
      ).toThrow();

      run(
        db,
        "INSERT INTO notifications (id, user_id, workspace_id, project_id, task_id, actor_id, " +
          "kind, title, body, dedupe_key) VALUES ('n1', 'u1', 'w1', 'p1', 't1', 'u2', " +
          "'assignment', 'Assigned', 'Body', 'assignment:1')",
      );
      expect(
        db
          .prepare("SELECT in_app, data, email_status, read_at FROM notifications WHERE id = 'n1'")
          .get(),
      ).toEqual({ in_app: 1, data: "{}", email_status: null, read_at: null });
      expect(() =>
        run(
          db,
          "INSERT INTO notifications (id, user_id, workspace_id, kind, title, body, dedupe_key) " +
            "VALUES ('n1-dup', 'u1', 'w1', 'assignment', 'T', 'B', 'assignment:1')",
        ),
      ).toThrow(/UNIQUE constraint failed/);
      expect(() =>
        run(
          db,
          "INSERT INTO notifications (id, user_id, workspace_id, kind, title, body, dedupe_key) " +
            "VALUES ('n-bad-kind', 'u1', 'w1', 'bogus', 'T', 'B', 'bad-kind')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO notifications (id, user_id, workspace_id, kind, title, body, dedupe_key, " +
            "email_status) VALUES ('n-bad-status', 'u1', 'w1', 'comment', 'T', 'B', " +
            "'bad-status', 'bogus')",
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO task_due_reminders (id, task_id, user_id, reminder_kind, due_occurrence) " +
          "VALUES ('r1', 't1', 'u1', 'before', '2026-05-01T00:00:00.000Z')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO task_due_reminders (id, task_id, user_id, reminder_kind, due_occurrence) " +
            "VALUES ('r2', 't1', 'u1', 'before', '2026-05-01T00:00:00.000Z')",
        ),
      ).toThrow(/UNIQUE constraint failed/);
      expect(() =>
        run(
          db,
          "INSERT INTO task_due_reminders (id, task_id, user_id, reminder_kind, due_occurrence) " +
            "VALUES ('r3', 't1', 'u1', 'bogus', '2026-05-02T00:00:00.000Z')",
        ),
      ).toThrow();

      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(db.prepare("SELECT task_id FROM notifications WHERE id = 'n1'").get()).toEqual({
        task_id: null,
      });
      expect(count(db, "SELECT COUNT(*) AS count FROM task_due_reminders")).toBe(0);

      run(db, "UPDATE workspaces SET owner_id = 'u2' WHERE id = 'w1'");
      run(db, "DELETE FROM users WHERE id = 'u1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM notifications WHERE user_id = 'u1'")).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM notification_preferences WHERE user_id = 'u1'"),
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces project wallpaper constraints and cascades", () => {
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
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );

      expect(() =>
        run(
          db,
          "INSERT INTO project_wallpapers (project_id, storage_key, filename, mime, size_bytes, " +
            "checksum, uploaded_by) VALUES ('p1', 'k1.png', 'a.png', 'image/svg+xml', 10, 'c', 'u1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO project_wallpapers (project_id, storage_key, filename, mime, size_bytes, " +
            "checksum, uploaded_by) VALUES ('p1', 'k1.png', 'a.png', 'image/png', 0, 'c', 'u1')",
        ),
      ).toThrow();
      run(
        db,
        "INSERT INTO project_wallpapers (project_id, storage_key, filename, mime, size_bytes, " +
          "checksum, uploaded_by) VALUES ('p1', 'k1.png', 'a.png', 'image/png', 10, 'c', 'u2')",
      );
      run(db, "DELETE FROM users WHERE id = 'u2'");
      expect(
        db.prepare("SELECT uploaded_by FROM project_wallpapers WHERE project_id = 'p1'").get(),
      ).toEqual({ uploaded_by: null });
      run(db, "DELETE FROM projects WHERE id = 'p1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM project_wallpapers")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces v16 E2EE key record, document snapshot and update constraints and cascades", () => {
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
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'P', 'personal', 'u1')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w2', 'P2', 'personal', 'u2')",
      );

      const insertKey =
        "INSERT INTO encryption_key_records (user_id, key_version, wrapped_account_key, " +
        "passphrase_salt, passphrase_params, passphrase_iv, wrapped_recovery_key, " +
        "recovery_salt, recovery_params, recovery_iv) " +
        "VALUES (?, ?, X'01020304', X'05060708', '{\"algorithm\":\"PBKDF2-SHA256\"," +
        "\"iterations\":210000}', X'000000000000000000000000', X'090a0b0c', X'0d0e0f10', " +
        '\'{"algorithm":"Argon2id","memoryKiB":65536,"iterations":3,"parallelism":1}\', ' +
        "X'1112131415161718191a1b1c')";
      db.prepare(insertKey).run("u1", 1);
      expect(() => db.prepare(insertKey).run("u1", 1)).toThrow();
      expect(() => db.prepare(insertKey).run("u2", 0)).toThrow();
      expect(() => db.prepare(insertKey).run("missing", 1)).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO encryption_key_records (user_id, key_version, wrapped_account_key, " +
            "passphrase_salt, passphrase_params, passphrase_iv, wrapped_recovery_key, " +
            "recovery_salt, recovery_params, recovery_iv) VALUES ('u2', 1, 'text', " +
            "X'05060708', '{}', X'000000000000000000000000', X'090a0b0c', X'0d0e0f10', " +
            "'{}', X'1112131415161718191a1b1c')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO encryption_key_records (user_id, key_version, wrapped_account_key, " +
            "passphrase_salt, passphrase_params, passphrase_iv, wrapped_recovery_key, " +
            "recovery_salt, recovery_params, recovery_iv) VALUES ('u2', 1, X'01020304', " +
            "X'05060708', '{}', X'0000', X'090a0b0c', X'0d0e0f10', '{}', " +
            "X'1112131415161718191a1b1c')",
        ),
      ).toThrow();

      run(db, "INSERT INTO e2ee_documents (workspace_id, doc_name) VALUES ('w1', 'task:t1')");
      expect(
        db
          .prepare(
            "SELECT snapshot_seq, snapshot_ciphertext, snapshot_iv, snapshot_key_version, " +
              "snapshot_checksum, snapshot_byte_length FROM e2ee_documents " +
              "WHERE workspace_id = 'w1' AND doc_name = 'task:t1'",
          )
          .get(),
      ).toEqual({
        snapshot_seq: 0,
        snapshot_ciphertext: null,
        snapshot_iv: null,
        snapshot_key_version: null,
        snapshot_checksum: null,
        snapshot_byte_length: null,
      });
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_seq) " +
            "VALUES ('w1', 'task:bad-seq', 1)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_ciphertext, " +
            "snapshot_seq) VALUES ('w1', 'task:partial', X'01', 1)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_ciphertext, snapshot_iv, " +
            "snapshot_key_version, snapshot_checksum, snapshot_byte_length, snapshot_seq) " +
            "VALUES ('w1', 'task:bad-len', X'0102', X'000000000000000000000000', 1, 'c', 3, 1)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_ciphertext, snapshot_iv, " +
            "snapshot_key_version, snapshot_checksum, snapshot_byte_length, snapshot_seq) " +
            "VALUES ('w1', 'task:bad-iv', X'0102', X'00', 1, 'c', 2, 1)",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_ciphertext, snapshot_iv, " +
            "snapshot_key_version, snapshot_checksum, snapshot_byte_length, snapshot_seq) " +
            "VALUES ('missing', 'task:bad-ws', X'0102', X'000000000000000000000000', 1, 'c', 2, 1)",
        ),
      ).toThrow();
      run(
        db,
        "UPDATE e2ee_documents SET snapshot_ciphertext = X'0102', " +
          "snapshot_iv = X'000000000000000000000000', snapshot_key_version = 1, " +
          "snapshot_checksum = 'checksum', snapshot_byte_length = 2, snapshot_seq = 1 " +
          "WHERE workspace_id = 'w1' AND doc_name = 'task:t1'",
      );

      const insertUpdate =
        "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
        "ciphertext, iv, byte_length, checksum) VALUES ('w1', 'task:t1', 'device-1', 1, " +
        "X'01020304', X'000000000000000000000000', 4, 'checksum-1')";
      run(db, insertUpdate);
      const firstSeq = Number(
        (
          db
            .prepare(
              "SELECT seq FROM e2ee_document_updates WHERE workspace_id = 'w1' " +
                "AND doc_name = 'task:t1'",
            )
            .get() as { seq: number }
        ).seq,
      );
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
            "ciphertext, iv, byte_length, checksum) VALUES ('w1', 'missing', 'device-1', 1, " +
            "X'01', X'000000000000000000000000', 1, 'c')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
            "ciphertext, iv, byte_length, checksum) VALUES ('w1', 'task:t1', 'device-1', 0, " +
            "X'01', X'000000000000000000000000', 1, 'c')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
            "ciphertext, iv, byte_length, checksum) VALUES ('w1', 'task:t1', 'device-1', 1, " +
            "X'0102', X'000000000000000000000000', 3, 'c')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
            "ciphertext, iv, byte_length, checksum) VALUES ('w1', 'task:t1', 'device-1', 1, " +
            "X'0102', X'0000', 2, 'c')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
            "ciphertext, iv, byte_length, checksum) VALUES ('w1', 'task:t1', '', 1, " +
            "X'01', X'000000000000000000000000', 1, 'c')",
        ),
      ).toThrow();

      run(db, "INSERT INTO e2ee_documents (workspace_id, doc_name) VALUES ('w2', 'note:n1')");
      run(db, "DELETE FROM e2ee_documents WHERE workspace_id = 'w1' AND doc_name = 'task:t1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM e2ee_document_updates")).toBe(0);
      run(
        db,
        "INSERT INTO e2ee_documents (workspace_id, doc_name, snapshot_ciphertext, snapshot_iv, " +
          "snapshot_key_version, snapshot_checksum, snapshot_byte_length, snapshot_seq) " +
          "VALUES ('w2', 'task:t2', X'01', X'000000000000000000000000', 1, 'c', 1, 1)",
      );
      run(
        db,
        "INSERT INTO e2ee_document_updates (workspace_id, doc_name, device_id, key_version, " +
          "ciphertext, iv, byte_length, checksum) VALUES ('w2', 'task:t2', 'device-1', 1, " +
          "X'01', X'000000000000000000000000', 1, 'c')",
      );
      const nextSeq = Number(
        (
          db
            .prepare(
              "SELECT seq FROM e2ee_document_updates WHERE workspace_id = 'w2' " +
                "AND doc_name = 'task:t2'",
            )
            .get() as { seq: number }
        ).seq,
      );
      expect(nextSeq).toBeGreaterThan(firstSeq);
      run(db, "DELETE FROM workspaces WHERE id = 'w2'");
      expect(
        count(db, "SELECT COUNT(*) AS count FROM e2ee_documents WHERE workspace_id = 'w2'"),
      ).toBe(0);
      expect(
        count(db, "SELECT COUNT(*) AS count FROM e2ee_document_updates WHERE workspace_id = 'w2'"),
      ).toBe(0);

      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
        .all("e2ee_document_updates")
        .map((row) => String(row.name));
      expect(indexes).toContain("idx_e2ee_document_updates_workspace_doc_seq");

      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      run(db, "DELETE FROM users WHERE id = 'u1'");
      expect(
        count(db, "SELECT COUNT(*) AS count FROM encryption_key_records WHERE user_id = 'u1'"),
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it("enforces v17 MCP settings, token and audit constraints and cascades", () => {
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
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'Team', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );

      const validHash = "a".repeat(64);
      const validHash2 = "b".repeat(64);

      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u2', 'b@example.com', 'B', 'ph')",
      );
      run(db, "INSERT INTO mcp_user_settings (user_id, write_enabled) VALUES ('u1', 1)");
      expect(() =>
        run(db, "INSERT INTO mcp_user_settings (user_id, write_enabled) VALUES ('u2', 2)"),
      ).toThrow(/CHECK/i);
      expect(() =>
        run(db, "INSERT INTO mcp_user_settings (user_id, write_enabled) VALUES ('missing', 0)"),
      ).toThrow();

      run(
        db,
        `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, workspace_ids, project_ids, metadata) ` +
          `VALUES ('tok1', 'u1', 'CLI', '${validHash}', 'read', '["w1"]', '["p1"]', '{"client":"cli"}')`,
      );
      // Duplicate token_hash rejected
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) ` +
            `VALUES ('tok2', 'u1', 'Dup', '${validHash}', 'read')`,
        ),
      ).toThrow();
      // Non-64-char token_hash rejected
      expect(() =>
        run(
          db,
          "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) " +
            "VALUES ('tok-short', 'u1', 'Short', 'abc', 'read')",
        ),
      ).toThrow();
      // Invalid scope rejected
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) ` +
            `VALUES ('tok-scope', 'u1', 'Bad', '${validHash2}', 'admin')`,
        ),
      ).toThrow();

      run(
        db,
        "INSERT INTO mcp_audit_events (id, user_id, token_id, action, target_type, target_id, " +
          "workspace_id, project_id, outcome, error_code, metadata) " +
          "VALUES ('ev1', 'u1', 'tok1', 'tool:list_tasks', 'task', 't1', 'w1', 'p1', 'allowed', NULL, '{}')",
      );
      expect(() =>
        run(
          db,
          "INSERT INTO mcp_audit_events (id, user_id, token_id, action, outcome) " +
            "VALUES ('ev-bad', 'u1', 'tok1', 'tool:x', 'bogus')",
        ),
      ).toThrow();

      // Deleting project/workspace/token preserves audit row with SET NULL
      run(db, "DELETE FROM projects WHERE id = 'p1'");
      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      run(db, "DELETE FROM mcp_tokens WHERE id = 'tok1'");
      const evAfter = db
        .prepare("SELECT token_id, workspace_id, project_id FROM mcp_audit_events WHERE id = 'ev1'")
        .get() as { token_id: null; workspace_id: null; project_id: null };
      expect(evAfter).toEqual({ token_id: null, workspace_id: null, project_id: null });

      // Deleting user cascades settings & tokens, sets audit user_id NULL
      run(
        db,
        `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) ` +
          `VALUES ('tok3', 'u1', 'Agent', '${validHash2}', 'agent')`,
      );
      run(db, "DELETE FROM users WHERE id = 'u1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM mcp_user_settings")).toBe(0);
      expect(count(db, "SELECT COUNT(*) AS count FROM mcp_tokens")).toBe(0);
      const evAfterUser = db
        .prepare("SELECT user_id FROM mcp_audit_events WHERE id = 'ev1'")
        .get() as { user_id: null };
      expect(evAfterUser.user_id).toBeNull();
    } finally {
      db.close();
    }
  });

  it("enforces v18 MCP JSON/hash triggers, origin checks, and comment project_id backfill", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(db, migrations.slice(0, 17));
      run(
        db,
        "INSERT INTO users (id, email, display_name, password_hash) " +
          "VALUES ('u1', 'a@example.com', 'A', 'ph')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'Team', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'One', 'KAN')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Legacy', 'u1')",
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body) VALUES ('c1', 't1', 'u1', 'hello')",
      );

      const upgraded = runMigrations(db, migrations);
      expect(upgraded.applied).toEqual([
        18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);

      const backfilled = db.prepare("SELECT project_id FROM comments WHERE id = 'c1'").get() as {
        project_id: string | null;
      };
      expect(backfilled.project_id).toBe("p1");

      const h1 = "c".repeat(64);
      const h2 = "d".repeat(64);
      // Reject non-hex token_hash
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) ` +
            `VALUES ('bad-hex', 'u1', 'BadHex', '${"z".repeat(64)}', 'read')`,
        ),
      ).toThrow(/invalid_mcp_token_hash/);
      // Reject non-array JSON workspace_ids / project_ids / empty array / non-string items
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, workspace_ids) ` +
            `VALUES ('bad-ws-obj', 'u1', 'Bad', '${h1}', 'read', '{}')`,
        ),
      ).toThrow(/invalid_mcp_workspace_ids/);
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, workspace_ids) ` +
            `VALUES ('bad-ws-empty', 'u1', 'Bad', '${h1}', 'read', '[]')`,
        ),
      ).toThrow(/invalid_mcp_workspace_ids/);
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids) ` +
            `VALUES ('bad-proj-num', 'u1', 'Bad', '${h1}', 'read', '[123]')`,
        ),
      ).toThrow(/invalid_mcp_project_ids/);
      expect(() =>
        run(
          db,
          `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, metadata) ` +
            `VALUES ('bad-meta', 'u1', 'Bad', '${h1}', 'read', '[]')`,
        ),
      ).toThrow(/invalid_mcp_metadata/);

      // Valid insert succeeds, invalid UPDATE rejected by trigger
      run(
        db,
        `INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, workspace_ids, project_ids, metadata) ` +
          `VALUES ('good-tok', 'u1', 'Good', '${h2}', 'read', '["w1"]', '["p1"]', '{}')`,
      );
      expect(() =>
        run(db, "UPDATE mcp_tokens SET workspace_ids = '{}' WHERE id = 'good-tok'"),
      ).toThrow(/invalid_mcp_workspace_ids/);

      // Origin CHECK constraints on tasks, task_assignees, activity_events
      expect(() =>
        run(db, "UPDATE tasks SET due_email_origin = 'other' WHERE id = 't1'"),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO activity_events (id, workspace_id, project_id, task_id, actor_id, type, source) " +
            "VALUES ('ev-bad-src', 'w1', 'p1', 't1', 'u1', 'task_updated', 'bot')",
        ),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("repairs transferred-task comment origins across v16->v19, already-upgraded v18->v19, and repeated transfers", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      const upToV16 = migrations.filter((m) => m.version <= 16);
      runMigrations(db, upToV16);

      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) " +
          "VALUES ('u1', 'u1@example.com', 'hash', 'User')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'Team', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'P1', 'ONE')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w1', 'P2', 'TWO')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p3', 'w1', 'P3', 'THR')",
      );

      // Task 1: transferred P1 -> P2 -> P3 with provable comments in P1/P2/P3 and one unproven comment.
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t-moved', 'w1', 'p3', 'THR-1', 'Moved', 'u1')",
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-p1-provable', 't-moved', 'u1', 'P1 secret body', '2026-01-01T10:00:00.000Z', NULL)",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-c-p1', 'w1', 'p1', 't-moved', 't-moved', 'u1', 'comment_created', " +
          `'{"body":{"from":null,"to":"P1 secret body"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:00:00.000Z')`,
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-p1-unproven', 't-moved', 'u1', 'Unproven Yjs comment', '2026-01-01T10:01:00.000Z', NULL)",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-move-1', 'w1', 'p2', 't-moved', 't-moved', 'u1', 'task_updated', " +
          `'{"projectId":{"from":"p1","to":"p2"}}', '2026-01-01T10:02:00.000Z')`,
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-p2-provable', 't-moved', 'u1', 'P2 body', '2026-01-01T10:03:00.000Z', NULL)",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-c-p2', 'w1', 'p2', 't-moved', 't-moved', 'u1', 'comment_created', " +
          `'{"body":{"from":null,"to":"P2 body"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:03:00.000Z')`,
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-move-2', 'w1', 'p3', 't-moved', 't-moved', 'u1', 'task_updated', " +
          `'{"projectId":{"from":"p2","to":"p3"}}', '2026-01-01T10:04:00.000Z')`,
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-p3-provable', 't-moved', 'u1', 'P3 body', '2026-01-01T10:05:00.000Z', NULL)",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-c-p3', 'w1', 'p3', 't-moved', 't-moved', 'u1', 'comment_created', " +
          `'{"body":{"from":null,"to":"P3 body"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:05:00.000Z')`,
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-del-moved', 'w1', 'p3', 't-moved', 't-moved', 'u1', 'comment_deleted', " +
          `'{"body":{"from":"Deleted P1 secret","to":null}}', '2026-01-01T10:06:00.000Z')`,
      );

      // Task 2: never transferred -> comment origin and edit event source_project_id are provably p1.
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t-static', 'w1', 'p1', 'ONE-2', 'Static', 'u1')",
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-static', 't-static', 'u1', 'Static comment', '2026-01-01T10:00:00.000Z', NULL)",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-upd-static', 'w1', 'p1', 't-static', 't-static', 'u1', 'comment_updated', " +
          `'{"body":{"from":"old","to":"new"}}', '2026-01-01T10:01:00.000Z')`,
      );

      // Step 1: Upgrade to v18 first (simulating an already-upgraded v18 DB where v18 misattributed comments to p3).
      const upToV18 = migrations.filter((m) => m.version <= 18);
      expect(runMigrations(db, upToV18).applied).toEqual([17, 18]);
      expect(
        (
          db.prepare("SELECT project_id FROM comments WHERE id = 'c-p1-provable'").get() as {
            project_id: string | null;
          }
        ).project_id,
      ).toBe("p3");

      // Step 2: Upgrade v18 -> v21 repairs all transferred-task comments and sets activity source_project_id.
      expect(runMigrations(db, migrations).applied).toEqual([
        19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      const getCommentOrigin = (id: string) =>
        db.prepare("SELECT project_id, content_project_id FROM comments WHERE id = ?").get(id) as {
          project_id: string | null;
          content_project_id: string | null;
        };

      expect(getCommentOrigin("c-p1-provable")).toEqual({
        project_id: "p1",
        content_project_id: "p1",
      });
      expect(getCommentOrigin("c-p1-unproven")).toEqual({
        project_id: null,
        content_project_id: null,
      });
      expect(getCommentOrigin("c-p2-provable")).toEqual({
        project_id: "p2",
        content_project_id: "p2",
      });
      expect(getCommentOrigin("c-p3-provable")).toEqual({
        project_id: "p3",
        content_project_id: "p3",
      });
      expect(getCommentOrigin("c-static")).toEqual({
        project_id: "p1",
        content_project_id: "p1",
      });

      const delMovedSource = db
        .prepare("SELECT source_project_id FROM activity_events WHERE id = 'ev-del-moved'")
        .get() as { source_project_id: string | null };
      expect(delMovedSource.source_project_id).toBeNull();

      const updStaticSource = db
        .prepare("SELECT source_project_id FROM activity_events WHERE id = 'ev-upd-static'")
        .get() as { source_project_id: string | null };
      expect(updStaticSource.source_project_id).toBe("p1");

      // Origin-known CHECK constraints reject invalid values
      expect(() =>
        run(db, "UPDATE tasks SET due_email_origin_known = 2 WHERE id = 't-static'"),
      ).toThrow();
      expect(() =>
        run(db, "UPDATE tasks SET responsible_origin_known = -1 WHERE id = 't-static'"),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("repairs independent body/mentions provenance and transferred-task activity sources across v16->v19->v20", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      const upToV16 = migrations.filter((m) => m.version <= 16);
      runMigrations(db, upToV16);

      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice'), ('u2', 'b@example.com', 'h', 'Bob')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'Team', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) " +
          "VALUES ('p1', 'w1', 'Proj 1', 'ONE'), ('p2', 'w1', 'Proj 2', 'TWO')",
      );

      // Task 1: round-trip P2 -> P1 -> P2
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t-rt', 'w1', 'p2', 'TWO-1', 'RoundTrip', 'u1')",
      );

      // Order 1 (B2a): created in P2 with mention -> moved P2->P1 -> edited ONLY body in P1 -> moved P1->P2 -> removed mention in P2
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
          "VALUES ('c-order1', 't-rt', 'u1', 'P1 secret body', '[]', '2026-01-01T10:00:00.000Z', '2026-01-01T10:04:00.000Z')",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
          "('ev-o1-create', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"P2 initial\"},\"mentions\":{\"from\":[],\"to\":[\"u2\"]}}', '2026-01-01T10:00:00.000Z')," +
          "('ev-rt-move1', 'w1', 'p1', 't-rt', 't-rt', 'u1', 'task_updated', '{\"projectId\":{\"from\":\"p2\",\"to\":\"p1\"}}', '2026-01-01T10:01:00.000Z')," +
          "('ev-o1-p1-body', 'w1', 'p1', 't-rt', 't-rt', 'u1', 'comment_updated', '{\"body\":{\"from\":\"P2 initial\",\"to\":\"P1 secret body\"}}', '2026-01-01T10:02:00.000Z')," +
          "('ev-rt-move2', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'task_updated', '{\"projectId\":{\"from\":\"p1\",\"to\":\"p2\"}}', '2026-01-01T10:03:00.000Z')," +
          "('ev-o1-p2-ment', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_updated', '{\"mentions\":{\"from\":[\"u2\"],\"to\":[]}}', '2026-01-01T10:04:00.000Z')",
      );

      // Order 2 (B2a): created in P2 -> edited ONLY mentions in P1 -> edited ONLY body in P2
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
          "VALUES ('c-order2', 't-rt', 'u1', 'P2 updated body', '[\"u2\"]', '2026-01-01T10:00:30.000Z', '2026-01-01T10:05:00.000Z')",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
          "('ev-o2-create', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"P2 orig\"},\"mentions\":{\"from\":[],\"to\":[]}}', '2026-01-01T10:00:30.000Z')," +
          "('ev-o2-p1-ment', 'w1', 'p1', 't-rt', 't-rt', 'u1', 'comment_updated', '{\"mentions\":{\"from\":[],\"to\":[\"u2\"]}}', '2026-01-01T10:02:30.000Z')," +
          "('ev-o2-p2-body', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_updated', '{\"body\":{\"from\":\"P2 orig\",\"to\":\"P2 updated body\"}}', '2026-01-01T10:05:00.000Z')",
      );

      // Ambiguous edited comment: no matching comment_updated event at edited_at -> must stay NULL
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-ambig', 't-rt', 'u1', 'Unproven edit', '2026-01-01T10:00:45.000Z', '2026-01-01T10:06:00.000Z')",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
          "('ev-ambig-create', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"orig\"},\"mentions\":{\"from\":[],\"to\":[]}}', '2026-01-01T10:00:45.000Z')",
      );

      // Unedited comment created in P2 on transferred task -> inherits project_id='p2' for both fields
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-unedited', 't-rt', 'u1', 'Unedited P2', '2026-01-01T10:07:00.000Z', NULL)",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
          "('ev-uned-create', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"Unedited P2\"},\"mentions\":{\"from\":[],\"to\":[]}}', '2026-01-01T10:07:00.000Z')",
      );

      // Task 2: never transferred -> all 4 comment columns and all 3 activity source columns = p1
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t-static', 'w1', 'p1', 'ONE-1', 'Static', 'u1')",
      );
      run(
        db,
        "INSERT INTO comments (id, task_id, author_id, body, created_at, edited_at) " +
          "VALUES ('c-static', 't-static', 'u1', 'Static comment', '2026-01-01T10:00:00.000Z', '2026-01-01T10:01:00.000Z')",
      );
      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
          "('ev-static-upd', 'w1', 'p1', 't-static', 't-static', 'u1', 'comment_updated', '{\"body\":{\"from\":\"a\",\"to\":\"Static comment\"}}', '2026-01-01T10:01:00.000Z')",
      );

      // Step 1: Upgrade v16 -> v19 first (reproducing the v19 bug where content_project_id became p2)
      const upToV19 = migrations.filter((m) => m.version <= 19);
      expect(runMigrations(db, upToV19).applied).toEqual([17, 18, 19]);
      expect(
        (
          db.prepare("SELECT content_project_id FROM comments WHERE id = 'c-order1'").get() as {
            content_project_id: string | null;
          }
        ).content_project_id,
      ).toBe("p2");

      // Simulate v19 runtime misattributing source_project_id = 'p2' on a transferred task's comment_updated event
      run(db, "UPDATE activity_events SET source_project_id = 'p2' WHERE id = 'ev-o1-p2-ment'");

      // Step 2: Upgrade v19 -> v21 repairs both field-level comment provenance and transferred-task activity sources
      expect(runMigrations(db, migrations).applied).toEqual([
        20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);

      const getComment = (id: string) =>
        db
          .prepare(
            "SELECT project_id, body_project_id, mentions_project_id FROM comments WHERE id = ?",
          )
          .get(id) as {
          project_id: string | null;
          body_project_id: string | null;
          mentions_project_id: string | null;
        };

      // Order 1: body written in P1, mentions written in P2 -> body_project_id = p1, mentions_project_id = p2
      expect(getComment("c-order1")).toEqual({
        project_id: "p2",
        body_project_id: "p1",
        mentions_project_id: "p2",
      });
      // Order 2: mentions written in P1, body written in P2 -> body_project_id = p2, mentions_project_id = p1
      expect(getComment("c-order2")).toEqual({
        project_id: "p2",
        body_project_id: "p2",
        mentions_project_id: "p1",
      });
      // Ambiguous edit -> fail-closed NULL for edited fields
      expect(getComment("c-ambig")).toEqual({
        project_id: "p2",
        body_project_id: null,
        mentions_project_id: null,
      });
      // Unedited comment -> inherits p2
      expect(getComment("c-unedited")).toEqual({
        project_id: "p2",
        body_project_id: "p2",
        mentions_project_id: "p2",
      });
      // Never-transferred task -> all p1
      expect(getComment("c-static")).toEqual({
        project_id: "p1",
        body_project_id: "p1",
        mentions_project_id: "p1",
      });

      const getEventSources = (id: string) =>
        db
          .prepare(
            "SELECT source_project_id, body_source_project_id, mentions_source_project_id FROM activity_events WHERE id = ?",
          )
          .get(id) as {
          source_project_id: string | null;
          body_source_project_id: string | null;
          mentions_source_project_id: string | null;
        };

      // Transferred task activity event cleared to NULL even if v19 wrote p2
      expect(getEventSources("ev-o1-p2-ment")).toEqual({
        source_project_id: null,
        body_source_project_id: null,
        mentions_source_project_id: null,
      });
      // Never-transferred task activity event retains p1 across all 3 columns
      expect(getEventSources("ev-static-upd")).toEqual({
        source_project_id: "p1",
        body_source_project_id: "p1",
        mentions_source_project_id: "p1",
      });
    } finally {
      db.close();
    }
  });

  it("verifies body and mentions separately even when edited_at IS NULL across v16->v21, v19->v21, and v20->v21 repair", () => {
    const seedTransferredWsEditedComments = (
      db: DatabaseSync,
      options: { readonly withV19ProjectIds?: boolean; readonly withPollutedV20?: boolean },
    ) => {
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice'), ('u2', 'b@example.com', 'h', 'Bob')",
      );
      run(
        db,
        "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'Team', 'team', 'u1')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) " +
          "VALUES ('p1', 'w1', 'Secret P1', 'ONE'), ('p2', 'w1', 'Public P2', 'TWO')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t-rt', 'w1', 'p2', 'TWO-1', 'RoundTrip WS', 'u1')",
      );

      // c-ws-body: created in P2, moved to P1, ONLY body edited via WS (edited_at stays NULL)
      // c-ws-mentions: created in P2, moved to P1, ONLY mentions edited via WS (edited_at stays NULL)
      // c-p2-clean: created in P2, never modified (edited_at NULL) -> positive control
      if (options.withPollutedV20) {
        run(
          db,
          "INSERT INTO comments (id, task_id, project_id, content_project_id, body_project_id, mentions_project_id, author_id, body, mentions, created_at, edited_at) VALUES " +
            "('c-ws-body', 't-rt', 'p2', 'p2', 'p2', 'p2', 'u1', 'P1 WS SECRET BODY', '[]', '2026-01-01T10:00:00.000Z', NULL)," +
            "('c-ws-mentions', 't-rt', 'p2', 'p2', 'p2', 'p2', 'u1', 'P2 orig 2', '[\"u2\"]', '2026-01-01T10:00:10.000Z', NULL)," +
            "('c-p2-clean', 't-rt', 'p2', 'p2', 'p2', 'p2', 'u1', 'P2 clean comment', '[]', '2026-01-01T10:05:00.000Z', NULL)",
        );
      } else if (options.withV19ProjectIds) {
        run(
          db,
          "INSERT INTO comments (id, task_id, project_id, content_project_id, author_id, body, mentions, created_at, edited_at) VALUES " +
            "('c-ws-body', 't-rt', 'p2', 'p1', 'u1', 'P1 WS SECRET BODY', '[]', '2026-01-01T10:00:00.000Z', NULL)," +
            "('c-ws-mentions', 't-rt', 'p2', 'p1', 'u1', 'P2 orig 2', '[\"u2\"]', '2026-01-01T10:00:10.000Z', NULL)," +
            "('c-p2-clean', 't-rt', 'p2', 'p2', 'u1', 'P2 clean comment', '[]', '2026-01-01T10:05:00.000Z', NULL)",
        );
      } else {
        run(
          db,
          "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) VALUES " +
            "('c-ws-body', 't-rt', 'u1', 'P1 WS SECRET BODY', '[]', '2026-01-01T10:00:00.000Z', NULL)," +
            "('c-ws-mentions', 't-rt', 'u1', 'P2 orig 2', '[\"u2\"]', '2026-01-01T10:00:10.000Z', NULL)," +
            "('c-p2-clean', 't-rt', 'u1', 'P2 clean comment', '[]', '2026-01-01T10:05:00.000Z', NULL)",
        );
      }

      run(
        db,
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
          "('ev-c1', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"P2 orig 1\"},\"mentions\":{\"from\":[],\"to\":[]}}', '2026-01-01T10:00:00.000Z')," +
          "('ev-c2', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"P2 orig 2\"},\"mentions\":{\"from\":[],\"to\":[]}}', '2026-01-01T10:00:10.000Z')," +
          "('ev-m1', 'w1', 'p1', 't-rt', 't-rt', 'u1', 'task_updated', '{\"projectId\":{\"from\":\"p2\",\"to\":\"p1\"}}', '2026-01-01T10:01:00.000Z')," +
          "('ev-m2', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'task_updated', '{\"projectId\":{\"from\":\"p1\",\"to\":\"p2\"}}', '2026-01-01T10:03:00.000Z')," +
          "('ev-c3', 'w1', 'p2', 't-rt', 't-rt', 'u1', 'comment_created', '{\"body\":{\"from\":null,\"to\":\"P2 clean comment\"},\"mentions\":{\"from\":[],\"to\":[]}}', '2026-01-01T10:05:00.000Z')",
      );

      if (options.withPollutedV20) {
        // Simulate TaskService writing polluted activity_events on buggy v20 before v21 repair
        run(
          db,
          "INSERT INTO activity_events (id, workspace_id, project_id, source_project_id, body_source_project_id, mentions_source_project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES " +
            "('ev-v20-del', 'w1', 'p2', 'p2', 'p2', 'p2', 't-rt', 't-rt', 'u1', 'comment_deleted', '{\"body\":{\"from\":\"P1 WS SECRET BODY\",\"to\":null}}', '2026-01-01T10:06:00.000Z')," +
            "('ev-v20-upd', 'w1', 'p2', 'p2', NULL, 'p2', 't-rt', 't-rt', 'u1', 'comment_updated', '{\"mentions\":{\"from\":[\"u2\"],\"to\":[]}}', '2026-01-01T10:06:10.000Z')",
        );
      }
    };

    const assertRepaired = (db: DatabaseSync, expectedUnprovenProjectId: string | null) => {
      const getComment = (id: string) =>
        db
          .prepare(
            "SELECT project_id, body_project_id, mentions_project_id, content_project_id FROM comments WHERE id = ?",
          )
          .get(id) as {
          project_id: string | null;
          body_project_id: string | null;
          mentions_project_id: string | null;
          content_project_id: string | null;
        };

      expect(getComment("c-ws-body")).toEqual({
        project_id: expectedUnprovenProjectId,
        body_project_id: null,
        mentions_project_id: "p2",
        content_project_id: null,
      });
      expect(getComment("c-ws-mentions")).toEqual({
        project_id: expectedUnprovenProjectId,
        body_project_id: "p2",
        mentions_project_id: null,
        content_project_id: null,
      });
      expect(getComment("c-p2-clean")).toEqual({
        project_id: "p2",
        body_project_id: "p2",
        mentions_project_id: "p2",
        content_project_id: "p2",
      });
    };

    // 1) v16 -> v21
    const dbV16 = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        dbV16,
        migrations.filter((m) => m.version <= 16),
      );
      seedTransferredWsEditedComments(dbV16, {});
      expect(runMigrations(dbV16, migrations).applied).toEqual([
        17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      assertRepaired(dbV16, null);
    } finally {
      dbV16.close();
    }

    // 2) v19 -> v21
    const dbV19 = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        dbV19,
        migrations.filter((m) => m.version <= 19),
      );
      seedTransferredWsEditedComments(dbV19, { withV19ProjectIds: true });
      expect(runMigrations(dbV19, migrations).applied).toEqual([
        20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      assertRepaired(dbV19, "p2");
    } finally {
      dbV19.close();
    }

    // 3) Already-upgraded polluted v20 -> v21 forward-only repair
    const dbV20 = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        dbV20,
        migrations.filter((m) => m.version <= 20),
      );
      seedTransferredWsEditedComments(dbV20, { withPollutedV20: true });
      expect(runMigrations(dbV20, migrations).applied).toEqual([
        21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      assertRepaired(dbV20, "p2");

      const getEvent = (id: string) =>
        dbV20
          .prepare(
            "SELECT source_project_id, body_source_project_id, mentions_source_project_id FROM activity_events WHERE id = ?",
          )
          .get(id);
      expect(getEvent("ev-v20-del")).toEqual({
        source_project_id: null,
        body_source_project_id: null,
        mentions_source_project_id: null,
      });
      expect(getEvent("ev-v20-upd")).toEqual({
        source_project_id: null,
        body_source_project_id: null,
        mentions_source_project_id: null,
      });
    } finally {
      dbV20.close();
    }
  });

  it("upgrades v26 to v27 preserving workspaces and cascades workspace wallpapers", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 26),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      expect(runMigrations(db, migrations).applied).toEqual([
        27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      expect(columnNames(db, "workspaces")).toContain("background");
      expect(db.prepare("SELECT background FROM workspaces WHERE id = 'w1'").get()).toEqual({
        background: null,
      });
      run(
        db,
        "INSERT INTO workspace_wallpapers (workspace_id, storage_key, filename, mime, size_bytes, checksum) " +
          "VALUES ('w1', 'k.png', 'a.png', 'image/png', 10, 'c')",
      );
      run(db, "DELETE FROM workspaces WHERE id = 'w1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM workspace_wallpapers")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("upgrades v27 to v28 adding nullable field appearance defaults", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 27),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
          "VALUES ('f1', 'w1', 'Sticker', 'checkbox', 'u1')",
      );
      expect(runMigrations(db, migrations).applied).toEqual([
        28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      expect(
        db.prepare("SELECT id, color, icon FROM sticker_definitions WHERE id = 'f1'").get(),
      ).toEqual({ id: "f1", color: null, icon: null });
    } finally {
      db.close();
    }
  });

  it("upgrades v28 to v29 adding optional invite project binding", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 28),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO invites (id, workspace_id, token_hash, role, expires_at, created_by) " +
          "VALUES ('i1', 'w1', 'hash-1', 'member', '2027-01-01T00:00:00.000Z', 'u1')",
      );
      expect(runMigrations(db, migrations).applied).toEqual([
        29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);
      expect(
        db.prepare("SELECT project_id, project_role_id FROM invites WHERE id = 'i1'").get(),
      ).toEqual({ project_id: null, project_role_id: null });
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get("idx_invites_project_id"),
      ).toBeDefined();
    } finally {
      db.close();
    }
  });

  it("localizes only exact legacy default column names forward-only", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 29),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Legacy', 'LEG')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w1', 'Custom', 'CUS')",
      );
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p3', 'w1', 'Collision', 'COL')",
      );
      run(
        db,
        `INSERT INTO columns (id, workspace_id, project_id, name, position, is_done_column) VALUES
          ('c1', 'w1', 'p1', 'To do', 0, 0),
          ('c2', 'w1', 'p1', 'In progress', 1, 0),
          ('c3', 'w1', 'p1', 'Done', 2, 1),
          ('c4', 'w1', 'p1', 'To do later', 3, 0),
          ('c5', 'w1', 'p1', 'to do', 4, 0),
          ('c6', 'w1', 'p1', 'Моя колонка', 5, 0),
          ('c7', 'w1', 'p2', 'In progress', 0, 0),
          ('c8', 'w1', 'p3', 'To do', 0, 0),
          ('c9', 'w1', 'p3', 'К выполнению', 1, 0),
          ('c10', 'w1', 'p3', 'In progress', 2, 0),
          ('c11', 'w1', 'p3', 'В работе', 3, 0),
          ('c12', 'w1', 'p3', 'Done', 4, 1),
          ('c13', 'w1', 'p3', 'Готово', 5, 1)`,
      );

      expect(runMigrations(db, migrations).applied).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38]);
      const names = (projectId: string) => {
        const rows = db
          .prepare("SELECT id, name FROM columns WHERE project_id = ? ORDER BY position ASC")
          .all(projectId) as unknown as { id: string; name: string }[];
        return rows.map((row) => ({ id: row.id, name: row.name }));
      };
      expect(names("p1")).toEqual([
        { id: "c1", name: "К выполнению" },
        { id: "c2", name: "В работе" },
        { id: "c3", name: "Готово" },
        { id: "c4", name: "To do later" },
        { id: "c5", name: "to do" },
        { id: "c6", name: "Моя колонка" },
      ]);
      expect(names("p2")).toEqual([{ id: "c7", name: "В работе" }]);
      expect(names("p3")).toEqual([
        { id: "c8", name: "To do" },
        { id: "c9", name: "К выполнению" },
        { id: "c10", name: "In progress" },
        { id: "c11", name: "В работе" },
        { id: "c12", name: "Done" },
        { id: "c13", name: "Готово" },
      ]);

      expect(runMigrations(db, migrations).applied).toEqual([]);
      expect(names("p1")[0]).toEqual({ id: "c1", name: "К выполнению" });
    } finally {
      db.close();
    }
  });

  it("upgrades v30 to v31 preserving users and cascading user wallpapers", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 30),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      expect(runMigrations(db, migrations).applied).toEqual([31, 32, 33, 34, 35, 36, 37, 38]);
      expect(columnNames(db, "users")).toContain("background");
      expect(db.prepare("SELECT background FROM users WHERE id = 'u1'").get()).toEqual({
        background: null,
      });
      run(
        db,
        "INSERT INTO user_wallpapers (user_id, storage_key, filename, mime, size_bytes, checksum) " +
          "VALUES ('u1', 'u-key.png', 'wall.png', 'image/png', 10, 'chk')",
      );
      run(db, "DELETE FROM users WHERE id = 'u1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM user_wallpapers")).toBe(0);
    } finally {
      db.close();
    }
  });

  it("upgrades v31 to v32 allowing guest roles while preserving members, invites, FKs and triggers", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 31),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES " +
          "('u1', 'a@example.com', 'h', 'Alice'), ('u2', 'b@example.com', 'h', 'Bob')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u1', 'owner')",
      );
      run(
        db,
        "INSERT INTO invites (id, workspace_id, token_hash, role, expires_at, created_by) " +
          "VALUES ('i1', 'w1', 'hash-1', 'member', '2027-01-01T00:00:00.000Z', 'u1')",
      );
      run(db, "INSERT INTO groups (id, workspace_id, name) VALUES ('g1', 'w1', 'Design')");
      run(
        db,
        "INSERT INTO group_members (group_id, workspace_id, user_id) VALUES ('g1', 'w1', 'u1')",
      );

      expect(runMigrations(db, migrations).applied).toEqual([32, 33, 34, 35, 36, 37, 38]);
      expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });

      run(
        db,
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('w1', 'u2', 'guest')",
      );
      run(
        db,
        "UPDATE workspace_members SET role = 'guest' WHERE workspace_id = 'w1' AND user_id = 'u1'",
      );
      run(
        db,
        "INSERT INTO invites (id, workspace_id, token_hash, role, expires_at, created_by) " +
          "VALUES ('i2', 'w1', 'hash-2', 'guest', '2027-01-01T00:00:00.000Z', 'u1')",
      );
      expect(() =>
        run(
          db,
          "UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = 'w1' AND user_id = 'u2'",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO invites (id, workspace_id, token_hash, role, expires_at, created_by) " +
            "VALUES ('i3', 'w1', 'hash-3', 'viewer', '2027-01-01T00:00:00.000Z', 'u1')",
        ),
      ).toThrow();
      expect(() =>
        run(
          db,
          "INSERT INTO group_members (group_id, workspace_id, user_id) " +
            "VALUES ('g1', 'w1', 'missing')",
        ),
      ).toThrow();
      const schemaObject = (type: "trigger" | "index", name: string) =>
        db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get(type, name);
      expect(schemaObject("trigger", "trg_workspace_members_cleanup_automations")).toBeDefined();
      expect(schemaObject("index", "idx_workspace_members_user_id")).toBeDefined();
      expect(schemaObject("index", "idx_invites_project_id")).toBeDefined();
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("upgrades v32 to v33 adding nullable task color column", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 32),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Proj', 'PRJ')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t1', 'w1', 'p1', 'PRJ-1', 'Existing task', 'u1')",
      );

      expect(runMigrations(db, migrations).applied).toEqual([33, 34, 35, 36, 37, 38]);
      expect(columnNames(db, "tasks")).toContain("color");
      expect(db.prepare("SELECT color FROM tasks WHERE id = 't1'").get()).toEqual({ color: null });
      run(db, "UPDATE tasks SET color = '#30a46c' WHERE id = 't1'");
      expect(db.prepare("SELECT color FROM tasks WHERE id = 't1'").get()).toEqual({
        color: "#30a46c",
      });
      run(db, "UPDATE tasks SET color = NULL WHERE id = 't1'");
      expect(db.prepare("SELECT color FROM tasks WHERE id = 't1'").get()).toEqual({ color: null });
    } finally {
      db.close();
    }
  });

  it("upgrades v33 to v34 adding task pinned column with default 0 and boolean check", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 33),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Proj', 'PRJ')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t1', 'w1', 'p1', 'PRJ-1', 'Existing task', 'u1')",
      );

      expect(runMigrations(db, migrations).applied).toEqual([34, 35, 36, 37, 38]);
      expect(columnNames(db, "tasks")).toContain("pinned");
      expect(db.prepare("SELECT pinned FROM tasks WHERE id = 't1'").get()).toEqual({ pinned: 0 });
      run(db, "UPDATE tasks SET pinned = 1 WHERE id = 't1'");
      expect(db.prepare("SELECT pinned FROM tasks WHERE id = 't1'").get()).toEqual({ pinned: 1 });
      expect(() => run(db, "UPDATE tasks SET pinned = 2 WHERE id = 't1'")).toThrow();
    } finally {
      db.close();
    }
  });

  it("upgrades v34 to v35 creating task_covers table and cascading on task delete", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 34),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Proj', 'PRJ')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t1', 'w1', 'p1', 'PRJ-1', 'Existing task', 'u1')",
      );

      expect(runMigrations(db, migrations).applied).toEqual([35, 36, 37, 38]);
      expect(tableNames(db)).toContain("task_covers");
      expect(columnNames(db, "task_covers")).toEqual([
        "task_id",
        "storage_key",
        "filename",
        "mime",
        "size_bytes",
        "checksum",
        "uploaded_by",
        "created_at",
        "updated_at",
      ]);
      run(
        db,
        "INSERT INTO task_covers " +
          "(task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by) " +
          "VALUES ('t1', 'cover-1.png', 'cover.png', 'image/png', 42, 'chk-1', 'u1')",
      );
      expect(count(db, "SELECT COUNT(*) AS count FROM task_covers")).toBe(1);
      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM task_covers")).toBe(0);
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

  it("upgrades v35 to v36 adding task mirror reference with ON DELETE SET NULL", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 35),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Proj', 'PRJ')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t1', 'w1', 'p1', 'PRJ-1', 'Original', 'u1')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t2', 'w1', 'p1', 'PRJ-2', 'Mirror', 'u1')",
      );

      expect(runMigrations(db, migrations).applied).toEqual([36, 37, 38]);
      expect(columnNames(db, "tasks")).toContain("mirror_of_task_id");
      run(db, "UPDATE tasks SET mirror_of_task_id = 't1' WHERE id = 't2'");
      run(db, "DELETE FROM tasks WHERE id = 't1'");
      expect(db.prepare("SELECT mirror_of_task_id FROM tasks WHERE id = 't2'").get()).toEqual({
        mirror_of_task_id: null,
      });
      expect(count(db, "SELECT COUNT(*) AS count FROM tasks")).toBe(1);
    } finally {
      db.close();
    }
  });

  it("clears only the legacy done column color when upgrading v37", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 37),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Proj', 'PRJ')",
      );
      run(
        db,
        "INSERT INTO columns (id, workspace_id, project_id, name, color, is_done_column) VALUES " +
          "('c1', 'w1', 'p1', 'Done', '#22c55e', 1), " +
          "('c2', 'w1', 'p1', 'Custom', '#123456', 1), " +
          "('c3', 'w1', 'p1', 'Green', '#22c55e', 0)",
      );
      expect(runMigrations(db, migrations).applied).toEqual([38]);
      expect(db.prepare("SELECT id, color FROM columns ORDER BY id").all()).toEqual([
        { id: "c1", color: null },
        { id: "c2", color: "#123456" },
        { id: "c3", color: "#22c55e" },
      ]);
    } finally {
      db.close();
    }
  });

  it("upgrades v36 to v37 with shared task cover references and refcounts", () => {
    const db = openDatabase(createTempDatabasePath());
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 36),
      );
      run(
        db,
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ('u1', 'a@example.com', 'h', 'Alice')",
      );
      run(db, "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('w1', 'W', 'team', 'u1')");
      run(
        db,
        "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p1', 'w1', 'Proj', 'PRJ')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t1', 'w1', 'p1', 'PRJ-1', 'Original', 'u1')",
      );
      run(
        db,
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
          "VALUES ('t2', 'w1', 'p1', 'PRJ-2', 'Mirror', 'u1')",
      );
      run(
        db,
        "INSERT INTO task_covers " +
          "(task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by) " +
          "VALUES ('t1', 'cover-1.png', 'cover.png', 'image/png', 42, 'chk-1', 'u1')",
      );

      expect(runMigrations(db, migrations).applied).toEqual([37, 38]);
      expect(tableNames(db)).toContain("task_covers");
      expect(tableNames(db)).toContain("task_cover_assets");
      expect(db.prepare("SELECT task_id, storage_key FROM task_covers").all()).toEqual([
        { task_id: "t1", storage_key: "cover-1.png" },
      ]);
      expect(db.prepare("SELECT storage_key, ref_count FROM task_cover_refs").all()).toEqual([
        { storage_key: "cover-1.png", ref_count: 1 },
      ]);
      run(
        db,
        "INSERT INTO task_cover_assets " +
          "(task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by) " +
          "VALUES ('t2', 'cover-1.png', 'cover.png', 'image/png', 42, 'chk-1', 'u1')",
      );
      expect(db.prepare("SELECT storage_key, ref_count FROM task_cover_refs").all()).toEqual([
        { storage_key: "cover-1.png", ref_count: 2 },
      ]);
      run(db, "DELETE FROM task_cover_assets WHERE task_id = 't1'");
      expect(db.prepare("SELECT storage_key, ref_count FROM task_cover_refs").all()).toEqual([
        { storage_key: "cover-1.png", ref_count: 1 },
      ]);
      run(db, "DELETE FROM task_cover_assets WHERE task_id = 't2'");
      expect(count(db, "SELECT COUNT(*) AS count FROM task_cover_refs")).toBe(0);
      run(
        db,
        "INSERT INTO task_cover_assets " +
          "(task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by) " +
          "VALUES ('t1', 'cover-2.png', 'cover.png', 'image/png', 42, 'chk-2', 'u1')",
      );
      run(db, "UPDATE task_cover_assets SET storage_key = 'cover-3.png' WHERE task_id = 't1'");
      expect(db.prepare("SELECT storage_key, ref_count FROM task_cover_refs").all()).toEqual([
        { storage_key: "cover-3.png", ref_count: 1 },
      ]);
      run(db, "DELETE FROM task_cover_assets WHERE task_id = 't1'");
      expect(count(db, "SELECT COUNT(*) AS count FROM task_cover_refs")).toBe(0);
    } finally {
      db.close();
    }
  });
});
