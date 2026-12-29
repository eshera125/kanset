import { describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "../db";
import { canWriteNoteProject, resolveSyncDocumentAccess } from "./acl";

const setup = () => {
  const db = openDatabase(":memory:");
  runMigrations(db);
  const now = "2026-01-01T00:00:00.000Z";
  db.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES " +
      "('owner', 'owner@example.com', 'Owner', 'h', ?), " +
      "('guest', 'guest@example.com', 'Guest', 'h', ?), " +
      "('member', 'member@example.com', 'Member', 'h', ?)",
  ).run(now, now, now);
  db.prepare(
    "INSERT INTO workspaces (id, name, kind, owner_id, created_at) " +
      "VALUES ('w1', 'Team', 'team', 'owner', ?)",
  ).run(now);
  db.prepare(
    "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES " +
      "('w1', 'owner', 'owner', ?), ('w1', 'guest', 'guest', ?), ('w1', 'member', 'member', ?)",
  ).run(now, now, now);
  db.prepare(
    "INSERT INTO projects (id, workspace_id, name, prefix, created_at, updated_at) VALUES " +
      "('p1', 'w1', 'Guest project', 'GST', ?, ?), ('p2', 'w1', 'Member project', 'MEM', ?, ?)",
  ).run(now, now, now, now);
  const flags =
    "view_project, edit_tasks, manage_board, manage_fields, manage_automations, " +
    "manage_members, comment";
  db.prepare(
    `INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin, ${flags}, ` +
      "own_only, created_at, updated_at) VALUES " +
      `('r1', 'w1', 'p1', 'manager', 'manager', 1, 1, 1, 1, 1, 1, 1, 1, 0, ?, ?), ` +
      `('r2', 'w1', 'p2', 'manager', 'manager', 1, 1, 1, 1, 1, 1, 1, 1, 0, ?, ?)`,
  ).run(now, now, now, now);
  db.prepare(
    "INSERT INTO project_members (id, workspace_id, project_id, user_id, group_id, role_id, " +
      "created_at, updated_at) VALUES ('pm1', 'w1', 'p1', 'guest', NULL, 'r1', ?, ?), " +
      "('pm2', 'w1', 'p2', 'member', NULL, 'r2', ?, ?)",
  ).run(now, now, now, now);
  db.prepare(
    "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by, created_at, updated_at) VALUES " +
      "('t1', 'w1', 'p1', 'GST-1', 'Guest task', 'owner', ?, ?), " +
      "('t2', 'w1', 'p2', 'MEM-1', 'Member task', 'owner', ?, ?)",
  ).run(now, now, now, now);
  db.prepare(
    "INSERT INTO notes (id, workspace_id, project_id, title, body, created_by, created_at, updated_at) VALUES " +
      "('n1', 'w1', NULL, 'Guest workspace note', '', 'guest', ?, ?), " +
      "('n2', 'w1', 'p1', 'Guest project note', '', 'guest', ?, ?), " +
      "('n3', 'w1', 'p2', 'Member project note', '', 'member', ?, ?)",
  ).run(now, now, now, now, now, now);
  return db;
};

describe("sync ACL guest read-only cap", () => {
  it("forces guest workspace, project, task and note access to read-only", () => {
    const db = setup();
    try {
      const workspace = resolveSyncDocumentAccess({
        db,
        userId: "guest",
        documentName: "workspace:w1",
      });
      expect(workspace).toMatchObject({ allowed: true, readOnly: true });

      const project = resolveSyncDocumentAccess({
        db,
        userId: "guest",
        documentName: "project:p1",
      });
      expect(project).toMatchObject({
        allowed: true,
        readOnly: true,
        canEditProject: false,
        canManageBoard: false,
        canManageRoles: false,
        canManageFields: false,
      });

      const task = resolveSyncDocumentAccess({ db, userId: "guest", documentName: "task:t1" });
      expect(task).toMatchObject({
        allowed: true,
        readOnly: true,
        canComment: false,
        canModerateComments: false,
      });

      const workspaceNote = resolveSyncDocumentAccess({
        db,
        userId: "guest",
        documentName: "note:n1",
      });
      expect(workspaceNote).toMatchObject({
        allowed: true,
        readOnly: true,
        canEditProject: false,
      });

      const projectNote = resolveSyncDocumentAccess({
        db,
        userId: "guest",
        documentName: "note:n2",
      });
      expect(projectNote).toMatchObject({
        allowed: true,
        readOnly: true,
        canEditProject: false,
      });

      expect(canWriteNoteProject(db, "guest", "w1", "p1")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("keeps member write access intact", () => {
    const db = setup();
    try {
      const project = resolveSyncDocumentAccess({
        db,
        userId: "member",
        documentName: "project:p2",
      });
      expect(project).toMatchObject({
        allowed: true,
        readOnly: false,
        canEditProject: true,
        canManageBoard: true,
      });
      const task = resolveSyncDocumentAccess({ db, userId: "member", documentName: "task:t2" });
      expect(task).toMatchObject({
        allowed: true,
        readOnly: false,
        canComment: true,
      });
      expect(canWriteNoteProject(db, "member", "w1", "p2")).toBe(true);
      const hidden = resolveSyncDocumentAccess({
        db,
        userId: "member",
        documentName: "project:p1",
      });
      expect(hidden).toEqual({ allowed: false, reason: "document_not_found" });
    } finally {
      db.close();
    }
  });
});
