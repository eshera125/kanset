import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { openDatabase, runMigrations } from "../db";
import { SyncMaterializer, isTaskImmutableFieldsTransitionAllowed } from "./materializer";
import { InMemorySyncPersistence, SqliteSyncPersistence, syncStateChecksum } from "./persistence";

const tempDirs: string[] = [];
const openDbs: DatabaseSync[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    db?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const FIXED_TIME = new Date("2026-03-01T00:00:00.000Z");

const createDb = (): DatabaseSync => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-materializer-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "kanset.db"));
  openDbs.push(db);
  runMigrations(db);
  return db;
};

const seedTeam = (db: DatabaseSync): void => {
  db.exec(`
    INSERT INTO users (id, email, display_name, password_hash) VALUES
      ('u1', 'u1@example.com', 'Owner', 'ph'),
      ('u2', 'u2@example.com', 'Member', 'ph');
    INSERT INTO workspaces (id, name, color, icon, kind, owner_id) VALUES
      ('w1', 'Team', NULL, NULL, 'team', 'u1'),
      ('wp', 'Personal', NULL, NULL, 'personal', 'u1');
    INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      ('w1', 'u1', 'owner'),
      ('w1', 'u2', 'member');
    INSERT INTO groups (id, workspace_id, name) VALUES ('g1', 'w1', 'Design');
    INSERT INTO group_members (group_id, workspace_id, user_id) VALUES ('g1', 'w1', 'u1');
    INSERT INTO projects (id, workspace_id, name, prefix, board_done_column_id) VALUES
      ('p1', 'w1', 'Project', 'KAN', 'c2');
    INSERT INTO project_roles
      (id, workspace_id, project_id, name, preset, builtin, view_project, edit_tasks,
       manage_board, manage_fields, manage_automations, manage_members, comment, own_only)
    VALUES
      ('r-manager', 'w1', 'p1', 'manager', 'manager', 1, 1, 1, 1, 1, 1, 1, 1, 0),
      ('r-member', 'w1', 'p1', 'member', 'member', 1, 1, 1, 0, 0, 0, 0, 1, 0),
      ('r-viewer', 'w1', 'p1', 'viewer', 'viewer', 1, 1, 0, 0, 0, 0, 0, 0, 0);
    INSERT INTO project_members
      (id, workspace_id, project_id, user_id, role_id) VALUES
      ('pm1', 'w1', 'p1', 'u1', 'r-manager');
    INSERT INTO columns (id, workspace_id, project_id, name, position, is_done_column, hidden) VALUES
      ('c1', 'w1', 'p1', 'To do', 0, 0, 0),
      ('c2', 'w1', 'p1', 'Done', 1, 1, 0);
    INSERT INTO tags (id, workspace_id, name) VALUES ('tag1', 'w1', 'Bug');
    INSERT INTO tasks
      (id, workspace_id, project_id, human_id, title, description, column_id, priority,
       created_by, position)
    VALUES ('t1', 'w1', 'p1', 'KAN-1', 'Old title', '', 'c1', 'none', 'u1', 0);
    INSERT INTO task_assignees (task_id, user_id) VALUES ('t1', 'u2');
    INSERT INTO saved_views
      (id, workspace_id, scope_kind, scope_project_ids, kind, name, grouping_field,
       filters, sort, hidden_columns, column_order, pinned, created_by)
    VALUES
      ('v1', 'w1', 'project', '["p1"]', 'board', 'Old view', 'status',
       '{}', '[]', '[]', '[]', 0, 'u1');
  `);
};

const getRow = <T>(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): T =>
  db.prepare(sql).get(...params) as unknown as T;

const count = (db: DatabaseSync, sql: string, ...params: (string | number | null)[]): number =>
  Number(getRow<{ count: number }>(db, sql, ...params).count);

const buildProjectDoc = (options: { name?: string } = {}): Y.Doc => {
  const doc = new Y.Doc();
  doc.getMap("meta").set("name", options.name ?? "Renamed project");
  doc.getMap("meta").set("description", "Project description");
  doc.getMap("meta").set("color", "#112233");
  doc.getMap("board").set("defaultGroupField", "priority");
  doc.getMap("board").set("doneColumnId", "c2");

  const columns = doc.getArray("columns");
  const c1 = new Y.Map<unknown>();
  c1.set("id", "c1");
  c1.set("name", "Backlog");
  c1.set("color", "#ff0000");
  c1.set("position", 0);
  c1.set("isDoneColumn", false);
  const c2 = new Y.Map<unknown>();
  c2.set("id", "c2");
  c2.set("name", "Done");
  c2.set("position", 2);
  c2.set("isDoneColumn", true);
  const c3 = new Y.Map<unknown>();
  c3.set("id", "c3");
  c3.set("name", "QA");
  c3.set("position", 1);
  c3.set("hidden", true);
  columns.push([c1, c2, c3]);

  const roles = doc.getArray("roles");
  const reviewer = new Y.Map<unknown>();
  reviewer.set("id", "r-reviewer");
  reviewer.set("name", "Reviewer");
  reviewer.set("preset", null);
  reviewer.set("flags", {
    view_project: true,
    edit_tasks: false,
    manage_board: false,
    manage_fields: false,
    manage_automations: false,
    manage_members: false,
    comment: true,
  });
  reviewer.set("ownOnly", true);
  roles.push([reviewer]);
  return doc;
};

const buildTaskDoc = (options: { title?: string; withChildren?: boolean } = {}): Y.Doc => {
  const doc = new Y.Doc();
  const fields = doc.getMap("fields");
  fields.set("projectId", "p1");
  fields.set("humanId", "KAN-1");
  fields.set("createdBy", "u1");
  fields.set("title", options.title ?? "New title");
  fields.set("description", "Task description");
  fields.set("columnId", "c1");
  fields.set("priority", "high");
  fields.set("position", 7);
  fields.set("responsible", "u2");
  fields.set("dueDate", "2026-04-01");
  fields.set("dueTime", "10:30");
  if (options.withChildren === false) {
    return doc;
  }
  doc.getArray("assignees").push(["u1", "u2", "missing-user"]);
  doc.getArray("tagIds").push(["tag1", "missing-tag"]);

  const checklists = doc.getArray("checklists");
  const checklist = new Y.Map<unknown>();
  checklist.set("id", "cl1");
  checklist.set("title", "Steps");
  checklist.set("position", 0);
  const items = new Y.Array<Y.Map<unknown>>();
  const item = new Y.Map<unknown>();
  item.set("id", "ci1");
  item.set("title", "Do it");
  item.set("done", true);
  item.set("position", 0);
  items.push([item]);
  checklist.set("items", items);
  checklists.push([checklist]);

  const comments = doc.getArray("comments");
  const comment = new Y.Map<unknown>();
  comment.set("id", "cm1");
  comment.set("authorId", "u1");
  comment.set("body", "Hello");
  comment.set("mentions", ["u1", "u2"]);
  comment.set("createdAt", "2026-03-02T00:00:00.000Z");
  comment.set("editedAt", null);
  comments.push([comment]);
  return doc;
};

const buildViewDoc = (options: { id: string; name: string; pinned: boolean }): Y.Doc => {
  const doc = new Y.Doc();
  const meta = doc.getMap("meta");
  meta.set("workspaceId", "w1");
  meta.set("scopeKind", "project");
  meta.set("scopeProjectIds", ["p1"]);
  meta.set("kind", "board");
  meta.set("name", options.name);
  meta.set("groupingField", "status");
  meta.set("filters", { priorities: ["high"] });
  meta.set("sort", [{ field: "title", direction: "asc" }]);
  meta.set("hiddenColumns", ["hidden"]);
  meta.set("columnOrder", ["c2", "c1"]);
  meta.set("pinned", options.pinned);
  meta.set("createdBy", "u1");
  return doc;
};

describe("SQLite sync persistence", () => {
  it("stores Yjs state with checksum and version and survives corrupt rows", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    expect(persistence.load("project:p1")).toBeNull();

    const first = new Y.Doc();
    first.getMap("meta").set("name", "State one");
    const firstState = Y.encodeStateAsUpdate(first);
    persistence.save("project:p1", firstState);

    const row = getRow<{ version: number; checksum: string; updated_at: string }>(
      db,
      "SELECT version, checksum, updated_at FROM yjs_documents WHERE document_name = ?",
      "project:p1",
    );
    expect(Number(row.version)).toBe(1);
    expect(row.checksum).toBe(syncStateChecksum(firstState));
    expect(row.updated_at).toBe(FIXED_TIME.toISOString());

    const loaded = persistence.load("project:p1");
    expect(loaded).not.toBeNull();
    const roundTrip = new Y.Doc();
    Y.applyUpdate(roundTrip, loaded as Uint8Array);
    expect(roundTrip.getMap("meta").get("name")).toBe("State one");

    const second = new Y.Doc();
    Y.applyUpdate(second, firstState);
    second.getMap("meta").set("name", "State two");
    persistence.save("project:p1", Y.encodeStateAsUpdate(second));
    expect(
      Number(
        getRow<{ version: number }>(
          db,
          "SELECT version FROM yjs_documents WHERE document_name = ?",
          "project:p1",
        ).version,
      ),
    ).toBe(2);
    const secondLoaded = persistence.load("project:p1");
    const secondRoundTrip = new Y.Doc();
    Y.applyUpdate(secondRoundTrip, secondLoaded as Uint8Array);
    expect(secondRoundTrip.getMap("meta").get("name")).toBe("State two");

    db.prepare("UPDATE yjs_documents SET checksum = 'bad' WHERE document_name = ?").run(
      "project:p1",
    );
    expect(persistence.load("project:p1")).toBeNull();

    const garbage = new Uint8Array([9, 9, 9, 9]);
    db.prepare("UPDATE yjs_documents SET state = ?, checksum = ? WHERE document_name = ?").run(
      garbage,
      syncStateChecksum(garbage),
      "project:p1",
    );
    expect(persistence.load("project:p1")).toEqual(garbage);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const corruptResult = materializer.rebuildDocument("project:p1");
    expect(corruptResult.applied).toBe(false);
    expect(corruptResult.reason).toBe("invalid_state");

    persistence.clear("project:p1");
    expect(persistence.load("project:p1")).toBeNull();
    expect(persistence.documentNames()).toEqual([]);

    const memory = new InMemorySyncPersistence();
    memory.save("task:t1", firstState);
    expect(memory.load("task:t1")).toEqual(firstState);
    memory.clear("task:t1");
    expect(memory.load("task:t1")).toBeNull();
  });

  it("rolls back yjs_documents when saveWithCallback fails", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });

    const first = new Y.Doc();
    first.getMap("meta").set("name", "Committed");
    const firstState = Y.encodeStateAsUpdate(first);
    persistence.save("project:p1", firstState);

    const second = new Y.Doc();
    Y.applyUpdate(second, firstState);
    second.getMap("meta").set("name", "Rolled back");
    const secondState = Y.encodeStateAsUpdate(second);

    expect(() =>
      persistence.saveWithCallback("project:p1", secondState, () => {
        throw new Error("materialize failed");
      }),
    ).toThrow("materialize failed");
    expect(
      Number(
        getRow<{ version: number }>(
          db,
          "SELECT version FROM yjs_documents WHERE document_name = ?",
          "project:p1",
        ).version,
      ),
    ).toBe(1);
    const roundTrip = new Y.Doc();
    Y.applyUpdate(roundTrip, persistence.load("project:p1") as Uint8Array);
    expect(roundTrip.getMap("meta").get("name")).toBe("Committed");

    expect(() =>
      persistence.saveWithCallback("project:new", firstState, () => {
        throw new Error("insert failed");
      }),
    ).toThrow("insert failed");
    expect(persistence.load("project:new")).toBeNull();
  });
});

describe("sync materializer", () => {
  it("materializes workspace metadata without touching auth tables", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const doc = new Y.Doc();
    doc.getMap("meta").set("name", "Renamed team");
    doc.getMap("meta").set("color", "#abcdef");
    doc.getMap("meta").set("icon", "team-icon");

    const result = materializer.materializeDocument("workspace:w1", doc);
    expect(result.applied).toBe(true);
    expect(
      getRow<{ name: string; color: string; icon: string }>(
        db,
        "SELECT name, color, icon FROM workspaces WHERE id = 'w1'",
      ),
    ).toEqual({ name: "Renamed team", color: "#abcdef", icon: "team-icon" });
    expect(count(db, "SELECT COUNT(*) AS count FROM workspace_members")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS count FROM groups")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM group_members")).toBe(1);

    const personalDoc = new Y.Doc();
    personalDoc.getMap("meta").set("name", "My Personal");
    const personalResult = materializer.materializeDocument("workspace:wp", personalDoc);
    expect(personalResult.applied).toBe(true);
    expect(getRow<{ name: string }>(db, "SELECT name FROM workspaces WHERE id = 'wp'").name).toBe(
      "My Personal",
    );
  });

  it("materializes project metadata, columns and roles idempotently", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const doc = buildProjectDoc();

    expect(materializer.materializeDocument("project:p1", doc).applied).toBe(true);
    const project = getRow<{
      name: string;
      description: string;
      color: string;
      board_default_group_field: string;
      board_done_column_id: string;
    }>(
      db,
      "SELECT name, description, color, board_default_group_field, board_done_column_id " +
        "FROM projects WHERE id = 'p1'",
    );
    expect(project.name).toBe("Renamed project");
    expect(project.description).toBe("Project description");
    expect(project.color).toBe("#112233");
    expect(project.board_default_group_field).toBe("priority");
    expect(project.board_done_column_id).toBe("c2");

    const columns = db
      .prepare(
        "SELECT id, name, position, is_done_column, hidden FROM columns " +
          "WHERE project_id = 'p1' ORDER BY position ASC",
      )
      .all() as unknown as {
      id: string;
      name: string;
      position: number;
      is_done_column: number;
      hidden: number;
    }[];
    expect(columns.map((column) => column.id)).toEqual(["c1", "c3", "c2"]);
    expect(columns[0]?.name).toBe("Backlog");
    expect(Number(columns[1]?.hidden)).toBe(1);
    expect(Number(columns[2]?.is_done_column)).toBe(1);

    const role = getRow<{
      name: string;
      preset: string | null;
      builtin: number;
      view_project: number;
      comment: number;
      edit_tasks: number;
      own_only: number;
    }>(
      db,
      "SELECT name, preset, builtin, view_project, comment, edit_tasks, own_only " +
        "FROM project_roles WHERE id = 'r-reviewer'",
    );
    expect(role.name).toBe("Reviewer");
    expect(role.preset).toBeNull();
    expect(Number(role.builtin)).toBe(0);
    expect(Number(role.view_project)).toBe(1);
    expect(Number(role.comment)).toBe(1);
    expect(Number(role.edit_tasks)).toBe(0);
    expect(Number(role.own_only)).toBe(1);

    materializer.materializeDocument("project:p1", doc);
    expect(count(db, "SELECT COUNT(*) AS count FROM columns WHERE project_id = 'p1'")).toBe(3);
    expect(count(db, "SELECT COUNT(*) AS count FROM project_roles WHERE project_id = 'p1'")).toBe(
      4,
    );

    const nextDoc = new Y.Doc();
    nextDoc.getMap("meta").set("name", "Project two");
    const nextColumns = nextDoc.getArray("columns");
    const onlyColumn = new Y.Map<unknown>();
    onlyColumn.set("id", "c1");
    onlyColumn.set("name", "Only column");
    nextColumns.push([onlyColumn]);
    nextDoc.getArray("roles").push([]);
    materializer.materializeDocument("project:p1", nextDoc);

    expect(getRow<{ name: string }>(db, "SELECT name FROM projects WHERE id = 'p1'").name).toBe(
      "Project two",
    );
    const remainingColumns = db
      .prepare("SELECT id FROM columns WHERE project_id = 'p1'")
      .all() as unknown as { id: string }[];
    expect(remainingColumns.map((column) => column.id)).toEqual(["c1"]);
    expect(
      getRow<{ board_done_column_id: string | null }>(
        db,
        "SELECT board_done_column_id FROM projects WHERE id = 'p1'",
      ).board_done_column_id,
    ).toBeNull();
    expect(count(db, "SELECT COUNT(*) AS count FROM project_roles WHERE id = 'r-reviewer'")).toBe(
      0,
    );
    expect(count(db, "SELECT COUNT(*) AS count FROM project_roles WHERE project_id = 'p1'")).toBe(
      3,
    );
    expect(count(db, "SELECT COUNT(*) AS count FROM project_members WHERE project_id = 'p1'")).toBe(
      1,
    );
  });

  it("materializes task fields and syncs assignees, tags, checklists and comments", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const doc = buildTaskDoc();

    expect(materializer.materializeDocument("task:t1", doc).applied).toBe(true);
    const task = getRow<{
      title: string;
      description: string;
      priority: string;
      column_id: string;
      position: number;
      responsible_user_id: string;
      due_date: string;
      due_time: string;
    }>(
      db,
      "SELECT title, description, priority, column_id, position, responsible_user_id, " +
        "due_date, due_time FROM tasks WHERE id = 't1'",
    );
    expect(task.title).toBe("New title");
    expect(task.description).toBe("Task description");
    expect(task.priority).toBe("high");
    expect(task.column_id).toBe("c1");
    expect(Number(task.position)).toBe(7);
    expect(task.responsible_user_id).toBe("u2");
    expect(task.due_date).toBe("2026-04-01");
    expect(task.due_time).toBe("10:30");

    const assignees = db
      .prepare("SELECT user_id FROM task_assignees WHERE task_id = 't1' ORDER BY user_id")
      .all() as unknown as { user_id: string }[];
    expect(assignees.map((row) => row.user_id)).toEqual(["u1", "u2"]);
    const tagRows = db
      .prepare("SELECT tag_id FROM task_tags WHERE task_id = 't1'")
      .all() as unknown as { tag_id: string }[];
    expect(tagRows.map((row) => row.tag_id)).toEqual(["tag1"]);
    expect(
      getRow<{ title: string; position: number }>(
        db,
        "SELECT title, position FROM checklists WHERE id = 'cl1'",
      ),
    ).toEqual({ title: "Steps", position: 0 });
    expect(
      getRow<{ title: string; done: number }>(
        db,
        "SELECT title, done FROM checklist_items WHERE id = 'ci1'",
      ),
    ).toEqual({ title: "Do it", done: 1 });
    const comment = getRow<{
      author_id: string;
      body: string;
      mentions: string;
      created_at: string;
    }>(db, "SELECT author_id, body, mentions, created_at FROM comments WHERE id = 'cm1'");
    expect(comment.author_id).toBe("u1");
    expect(comment.body).toBe("Hello");
    expect(comment.mentions).toBe('["u1","u2"]');

    materializer.materializeDocument("task:t1", doc);
    expect(count(db, "SELECT COUNT(*) AS count FROM task_assignees WHERE task_id = 't1'")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklists WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE task_id = 't1'")).toBe(1);

    const nextDoc = buildTaskDoc({ title: "Updated title", withChildren: false });
    nextDoc.getArray("assignees").push(["u1"]);
    nextDoc.getArray("tagIds");
    nextDoc.getArray("checklists");
    nextDoc.getArray("comments");
    materializer.materializeDocument("task:t1", nextDoc);

    expect(getRow<{ title: string }>(db, "SELECT title FROM tasks WHERE id = 't1'").title).toBe(
      "Updated title",
    );
    const remainingAssignees = db
      .prepare("SELECT user_id FROM task_assignees WHERE task_id = 't1'")
      .all() as unknown as { user_id: string }[];
    expect(remainingAssignees.map((row) => row.user_id)).toEqual(["u1"]);
    expect(count(db, "SELECT COUNT(*) AS count FROM task_tags WHERE task_id = 't1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklists WHERE task_id = 't1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklist_items WHERE task_id = 't1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE task_id = 't1'")).toBe(0);
  });

  it("materializes saved views from view documents", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const updateDoc = buildViewDoc({ id: "v1", name: "Renamed view", pinned: true });
    expect(materializer.materializeDocument("view:v1", updateDoc).applied).toBe(true);
    const view = getRow<{ name: string; pinned: number; filters: string; sort: string }>(
      db,
      "SELECT name, pinned, filters, sort FROM saved_views WHERE id = 'v1'",
    );
    expect(view.name).toBe("Renamed view");
    expect(Number(view.pinned)).toBe(1);
    expect(view.filters).toBe('{"priorities":["high"]}');
    expect(view.sort).toBe('[{"field":"title","direction":"asc"}]');

    const newDoc = buildViewDoc({ id: "v2", name: "New view", pinned: false });
    expect(materializer.materializeDocument("view:v2", newDoc).applied).toBe(true);
    expect(
      getRow<{ name: string; scope_kind: string; created_by: string }>(
        db,
        "SELECT name, scope_kind, created_by FROM saved_views WHERE id = 'v2'",
      ),
    ).toEqual({ name: "New view", scope_kind: "project", created_by: "u1" });
  });

  it("materializes root AbstractType entries produced by Y.applyUpdate", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const projectUpdate = Y.encodeStateAsUpdate(buildProjectDoc({ name: "From update" }));
    const projectDoc = new Y.Doc();
    Y.applyUpdate(projectDoc, projectUpdate);
    expect(projectDoc.share.get("meta")?.constructor).toBe(Y.AbstractType);
    expect(projectDoc.share.get("columns")?.constructor).toBe(Y.AbstractType);

    expect(materializer.materializeDocument("project:p1", projectDoc).applied).toBe(true);
    expect(
      getRow<{ name: string; board_done_column_id: string | null }>(
        db,
        "SELECT name, board_done_column_id FROM projects WHERE id = 'p1'",
      ),
    ).toEqual({ name: "From update", board_done_column_id: "c2" });
    expect(count(db, "SELECT COUNT(*) AS count FROM columns WHERE project_id = 'p1'")).toBe(3);

    const taskUpdate = Y.encodeStateAsUpdate(buildTaskDoc({ title: "From task update" }));
    expect(materializer.materializeDocument("task:t1", taskUpdate).applied).toBe(true);
    expect(
      getRow<{ title: string; priority: string }>(
        db,
        "SELECT title, priority FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({ title: "From task update", priority: "high" });
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE task_id = 't1'")).toBe(1);
    projectDoc.destroy();
  });
});

describe("sync read-model rebuild", () => {
  it("rebuilds read models from stored Yjs documents idempotently and keeps auth rows", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const workspaceDoc = new Y.Doc();
    workspaceDoc.getMap("meta").set("name", "Rebuilt team");
    const projectDoc = buildProjectDoc({ name: "Rebuilt project" });
    const taskDoc = buildTaskDoc({ title: "Rebuilt task" });
    const viewDoc = buildViewDoc({ id: "v1", name: "Rebuilt view", pinned: true });
    persistence.save("workspace:w1", Y.encodeStateAsUpdate(workspaceDoc));
    persistence.save("project:p1", Y.encodeStateAsUpdate(projectDoc));
    persistence.save("task:t1", Y.encodeStateAsUpdate(taskDoc));
    persistence.save("view:v1", Y.encodeStateAsUpdate(viewDoc));

    const garbage = new Uint8Array([9, 9, 9, 9]);
    db.prepare(
      "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
        "VALUES (?, ?, 1, ?, ?)",
    ).run("task:corrupt", garbage, syncStateChecksum(garbage), FIXED_TIME.toISOString());

    db.exec(`
      UPDATE workspaces SET name = 'Wiped team' WHERE id = 'w1';
      UPDATE projects SET name = 'Wiped project', description = '', board_done_column_id = NULL
        WHERE id = 'p1';
      DELETE FROM saved_views WHERE id = 'v1';
      DELETE FROM tasks WHERE id = 't1';
      DELETE FROM columns WHERE project_id = 'p1';
      DELETE FROM project_roles WHERE id = 'r-reviewer';
    `);
    expect(count(db, "SELECT COUNT(*) AS count FROM tasks WHERE id = 't1'")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS count FROM saved_views WHERE id = 'v1'")).toBe(0);

    const first = materializer.rebuildAll();
    expect(first.documents).toBe(5);
    expect(first.applied).toBe(4);
    expect(first.skipped).toEqual([{ documentName: "task:corrupt", reason: "invalid_state" }]);

    expect(getRow<{ name: string }>(db, "SELECT name FROM workspaces WHERE id = 'w1'").name).toBe(
      "Rebuilt team",
    );
    expect(
      getRow<{ name: string; board_done_column_id: string | null }>(
        db,
        "SELECT name, board_done_column_id FROM projects WHERE id = 'p1'",
      ),
    ).toEqual({ name: "Rebuilt project", board_done_column_id: "c2" });
    expect(count(db, "SELECT COUNT(*) AS count FROM columns WHERE project_id = 'p1'")).toBe(3);
    expect(
      getRow<{ name: string }>(db, "SELECT name FROM project_roles WHERE id = 'r-reviewer'").name,
    ).toBe("Reviewer");
    const task = getRow<{
      title: string;
      priority: string;
      column_id: string;
      human_id: string;
      created_by: string;
    }>(db, "SELECT title, priority, column_id, human_id, created_by FROM tasks WHERE id = 't1'");
    expect(task.title).toBe("Rebuilt task");
    expect(task.priority).toBe("high");
    expect(task.column_id).toBe("c1");
    expect(task.human_id).toBe("KAN-1");
    expect(task.created_by).toBe("u1");
    expect(count(db, "SELECT COUNT(*) AS count FROM task_assignees WHERE task_id = 't1'")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklists WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklist_items WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE task_id = 't1'")).toBe(1);
    expect(
      getRow<{ name: string; pinned: number }>(
        db,
        "SELECT name, pinned FROM saved_views WHERE id = 'v1'",
      ),
    ).toEqual({ name: "Rebuilt view", pinned: 1 });
    expect(count(db, "SELECT COUNT(*) AS count FROM workspace_members")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS count FROM project_members WHERE project_id = 'p1'")).toBe(
      1,
    );

    const snapshot = (): unknown[] => [
      db.prepare("SELECT name FROM workspaces WHERE id = 'w1'").get(),
      db.prepare("SELECT name, board_done_column_id FROM projects WHERE id = 'p1'").get(),
      db.prepare("SELECT id, name, position FROM columns ORDER BY id").all(),
      db.prepare("SELECT title, column_id, position FROM tasks ORDER BY id").all(),
      db.prepare("SELECT user_id FROM task_assignees ORDER BY user_id").all(),
      db.prepare("SELECT id, title, position FROM checklists ORDER BY id").all(),
      db.prepare("SELECT id, title, done FROM checklist_items ORDER BY id").all(),
      db.prepare("SELECT id, body, mentions FROM comments ORDER BY id").all(),
      db.prepare("SELECT id, name, pinned FROM saved_views ORDER BY id").all(),
    ];
    const beforeSecond = snapshot();
    const second = materializer.rebuildAll();
    expect(second.documents).toBe(first.documents);
    expect(second.applied).toBe(first.applied);
    expect(second.skipped).toEqual(first.skipped);
    expect(snapshot()).toEqual(beforeSecond);

    const single = materializer.rebuildDocument("project:p1");
    expect(single.applied).toBe(true);
    expect(materializer.rebuildDocument("task:missing")).toEqual({
      documentName: "task:missing",
      kind: "task",
      applied: false,
      reason: "missing_entity",
    });
  });

  it("isolates per-document constraint errors inside rebuildAll savepoints", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const validProject = buildProjectDoc({ name: "Valid rebuild" });
    const conflictProject = new Y.Doc();
    conflictProject.getMap("meta").set("workspaceId", "w1");
    conflictProject.getMap("meta").set("name", "Duplicate prefix");
    conflictProject.getMap("meta").set("prefix", "KAN");
    persistence.save("project:p1", Y.encodeStateAsUpdate(validProject));
    persistence.save("project:p2", Y.encodeStateAsUpdate(conflictProject));

    db.exec("UPDATE projects SET name = 'Wiped' WHERE id = 'p1'");
    const result = materializer.rebuildAll();
    expect(result.documents).toBe(2);
    expect(result.applied).toBe(1);
    expect(result.skipped).toEqual([{ documentName: "project:p2", reason: "invalid_data" }]);
    expect(getRow<{ name: string }>(db, "SELECT name FROM projects WHERE id = 'p1'").name).toBe(
      "Valid rebuild",
    );
    expect(count(db, "SELECT COUNT(*) AS count FROM projects WHERE id = 'p2'")).toBe(0);
  });

  it("restores task parent_id on the first rebuild when child sorts before parent", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const parentDoc = new Y.Doc();
    const parentFields = parentDoc.getMap("fields");
    parentFields.set("projectId", "p1");
    parentFields.set("humanId", "KAN-10");
    parentFields.set("createdBy", "u1");
    parentFields.set("title", "Parent task");
    parentFields.set("columnId", "c1");

    const childDoc = new Y.Doc();
    const childFields = childDoc.getMap("fields");
    childFields.set("projectId", "p1");
    childFields.set("humanId", "KAN-11");
    childFields.set("createdBy", "u1");
    childFields.set("title", "Child task");
    childFields.set("columnId", "c1");
    childFields.set("parentId", "z-parent");

    persistence.save("task:a-child", Y.encodeStateAsUpdate(childDoc));
    persistence.save("task:z-parent", Y.encodeStateAsUpdate(parentDoc));

    db.exec("DELETE FROM tasks");
    const first = materializer.rebuildAll();
    expect(first.applied).toBe(2);
    expect(first.skipped).toEqual([]);
    expect(
      getRow<{ parent_id: string | null }>(db, "SELECT parent_id FROM tasks WHERE id = 'a-child'")
        .parent_id,
    ).toBe("z-parent");
    expect(
      getRow<{ parent_id: string | null }>(db, "SELECT parent_id FROM tasks WHERE id = 'z-parent'")
        .parent_id,
    ).toBeNull();

    const second = materializer.rebuildAll();
    expect(second.applied).toBe(2);
    expect(second.skipped).toEqual([]);
    expect(
      getRow<{ parent_id: string | null }>(db, "SELECT parent_id FROM tasks WHERE id = 'a-child'")
        .parent_id,
    ).toBe("z-parent");
  });

  it("hydrates missing task fields and children without overwriting Yjs values", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO task_tags (task_id, tag_id) VALUES ('t1', 'tag1');
      INSERT INTO checklists (id, task_id, title, position) VALUES ('cl-h1', 't1', 'QA', 0);
      INSERT INTO checklist_items (id, checklist_id, task_id, title, done, position)
        VALUES ('ci-h1', 'cl-h1', 't1', 'Verify', 1, 0);
      INSERT INTO comments (id, task_id, author_id, body, mentions, created_at)
        VALUES ('cm-h1', 't1', 'u1', 'Note', '["u2"]', '2026-03-01T00:00:00.000Z');
    `);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const partial = new Y.Doc();
    partial.getMap("fields").set("title", "WS partial title");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(partial));
    expect(materializer.hydrateDocument("task:t1", doc)).toBe(true);
    expect(doc.getMap("fields").get("title")).toBe("WS partial title");
    expect(doc.getMap("fields").get("projectId")).toBe("p1");
    expect(doc.getMap("fields").get("humanId")).toBe("KAN-1");
    expect(doc.getMap("fields").get("createdBy")).toBe("u1");
    persistence.save("task:t1", Y.encodeStateAsUpdate(doc));

    db.exec("DELETE FROM tasks WHERE id = 't1'");
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.applied).toBe(1);
    expect(rebuilt.skipped).toEqual([]);
    expect(
      getRow<{ title: string; human_id: string; project_id: string; created_by: string }>(
        db,
        "SELECT title, human_id, project_id, created_by FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({
      title: "WS partial title",
      human_id: "KAN-1",
      project_id: "p1",
      created_by: "u1",
    });
    expect(count(db, "SELECT COUNT(*) AS count FROM task_assignees WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM task_tags WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklists WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM checklist_items WHERE task_id = 't1'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE task_id = 't1'")).toBe(1);
    doc.destroy();
    partial.destroy();
  });

  it("skips board, archive and role changes when disallowed by applyDocument options", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const doc = buildProjectDoc({ name: "Renamed only" });
    doc.getMap("meta").set("archivedAt", "2026-03-05T00:00:00.000Z");

    const result = materializer.materializeDocument("project:p1", doc, undefined, {
      allowBoardChanges: false,
      allowRoleChanges: false,
    });
    expect(result.applied).toBe(true);
    expect(
      getRow<{ name: string; archived_at: string | null }>(
        db,
        "SELECT name, archived_at FROM projects WHERE id = 'p1'",
      ),
    ).toEqual({ name: "Renamed only", archived_at: null });
    expect(count(db, "SELECT COUNT(*) AS count FROM columns WHERE project_id = 'p1'")).toBe(2);
    expect(count(db, "SELECT COUNT(*) AS count FROM project_roles WHERE id = 'r-reviewer'")).toBe(
      0,
    );
  });

  it("enforces comment ACL and never overwrites comment author_id", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO comments (id, task_id, author_id, body, mentions, created_at)
        VALUES ('cm-u1', 't1', 'u1', 'Original', '[]', '2026-03-01T00:00:00.000Z');
    `);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const doc = new Y.Doc();
    doc.getMap("fields").set("title", "Still updated");
    const comments = doc.getArray("comments");
    const edited = new Y.Map<unknown>();
    edited.set("id", "cm-u1");
    edited.set("authorId", "u2");
    edited.set("body", "Tampered");
    edited.set("mentions", []);
    edited.set("createdAt", "2026-03-01T00:00:00.000Z");
    edited.set("editedAt", "2026-03-02T00:00:00.000Z");
    const forged = new Y.Map<unknown>();
    forged.set("id", "cm-forged");
    forged.set("authorId", "u1");
    forged.set("body", "Forged");
    forged.set("mentions", []);
    forged.set("createdAt", "2026-03-02T00:00:00.000Z");
    forged.set("editedAt", null);
    comments.push([edited, forged]);

    const res = materializer.materializeDocument("task:t1", doc, undefined, {
      commentActor: { userId: "u2", canComment: true, canModerateComments: false },
    });
    expect(res.applied).toBe(true);
    expect(
      getRow<{ author_id: string; body: string }>(
        db,
        "SELECT author_id, body FROM comments WHERE id = 'cm-u1'",
      ),
    ).toEqual({ author_id: "u1", body: "Original" });
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE id = 'cm-forged'")).toBe(0);

    // Even without commentActor (e.g. rebuild), existing author_id is immutable.
    materializer.materializeDocument("task:t1", doc);
    expect(
      getRow<{ author_id: string; body: string }>(
        db,
        "SELECT author_id, body FROM comments WHERE id = 'cm-u1'",
      ),
    ).toEqual({ author_id: "u1", body: "Tampered" });

    // Unauthorized delete is skipped when commentActor lacks manage_board.
    const emptyCommentsDoc = new Y.Doc();
    emptyCommentsDoc.getArray("comments");
    materializer.materializeDocument("task:t1", emptyCommentsDoc, undefined, {
      commentActor: { userId: "u2", canComment: true, canModerateComments: false },
    });
    expect(count(db, "SELECT COUNT(*) AS count FROM comments WHERE id = 'cm-u1'")).toBe(1);
    doc.destroy();
    emptyCommentsDoc.destroy();
  });

  it("reports revocations for project archive, role permission changes and task unassignment", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO project_members (id, workspace_id, project_id, group_id, role_id)
        VALUES ('pm-g1', 'w1', 'p1', 'g1', 'r-member');
      INSERT INTO project_members (id, workspace_id, project_id, user_id, role_id)
        VALUES ('pm-u2', 'w1', 'p1', 'u2', 'r-member');
    `);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const projDoc = new Y.Doc();
    projDoc.getMap("meta").set("archivedAt", "2026-03-05T00:00:00.000Z");
    const role = new Y.Map<unknown>();
    role.set("id", "r-member");
    role.set("name", "member");
    role.set("preset", "member");
    role.set("flags", {
      view_project: true,
      edit_tasks: false,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: false,
    });
    role.set("ownOnly", false);
    projDoc.getArray("roles").push([role]);
    const projResult = materializer.materializeDocument("project:p1", projDoc);
    expect(projResult.applied).toBe(true);
    expect(projResult.revocations?.projectArchived).toBe("p1");
    const revokedUsers = (projResult.revocations?.projectRoleUsers ?? [])
      .map((entry) => entry.userId)
      .sort();
    expect(revokedUsers).toEqual(["u1", "u2"]);

    const taskDoc = new Y.Doc();
    taskDoc.getArray("assignees");
    const taskResult = materializer.materializeDocument("task:t1", taskDoc);
    expect(taskResult.applied).toBe(true);
    expect(taskResult.revocations?.taskUnassignedUsers).toEqual([{ taskId: "t1", userId: "u2" }]);
    projDoc.destroy();
    taskDoc.destroy();
  });

  it("refreshes stale Yjs task fields and children from SQLite when syncFromReadModel is true", () => {
    const db = createDb();
    seedTeam(db);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const stale = new Y.Doc();
    stale.getMap("fields").set("title", "Stale WS title");
    stale.getMap("fields").set("priority", "low");
    stale.getArray("assignees").push(["u1"]);

    db.exec("UPDATE tasks SET title = 'Fresh REST title', priority = 'urgent' WHERE id = 't1'");
    expect(materializer.hydrateDocument("task:t1", stale, { syncFromReadModel: true })).toBe(true);
    expect(stale.getMap("fields").get("title")).toBe("Fresh REST title");
    expect(stale.getMap("fields").get("priority")).toBe("urgent");
    expect(stale.getArray("assignees").toArray()).toEqual(["u2"]);
    stale.destroy();
  });

  it("merges concurrent REST and WS comments by ID", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO comments (id, task_id, author_id, body, mentions, created_at)
        VALUES ('cm-base', 't1', 'u1', 'Base', '[]', '2026-03-01T00:00:00.000Z');
    `);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const baseline = new Y.Doc();
    const baseComment = new Y.Map<unknown>();
    baseComment.set("id", "cm-base");
    baseComment.set("authorId", "u1");
    baseComment.set("body", "Base");
    baseComment.set("mentions", []);
    baseComment.set("createdAt", "2026-03-01T00:00:00.000Z");
    baseComment.set("editedAt", null);
    baseline.getArray("comments").push([baseComment]);

    const current = new Y.Doc();
    Y.applyUpdate(current, Y.encodeStateAsUpdate(baseline));
    const wsComment = new Y.Map<unknown>();
    wsComment.set("id", "cm-ws");
    wsComment.set("authorId", "u1");
    wsComment.set("body", "From WS");
    wsComment.set("mentions", []);
    wsComment.set("createdAt", "2026-03-01T00:01:00.000Z");
    wsComment.set("editedAt", null);
    current.getArray("comments").push([wsComment]);

    // REST adds a comment and edits the untouched baseline comment while WS adds cm-ws.
    db.exec(`
      UPDATE comments SET body = 'Base edited via REST', edited_at = '2026-03-01T00:02:00.000Z'
        WHERE id = 'cm-base';
      INSERT INTO comments (id, task_id, author_id, body, mentions, created_at)
        VALUES ('cm-rest', 't1', 'u2', 'From REST', '[]', '2026-03-01T00:03:00.000Z');
    `);

    const merged = new Y.Doc();
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(current));
    const res = materializer.mergeRestChangesIntoDoc("task:t1", baseline, current, merged);
    expect(res.restApplied).toBe(true);

    const applied = materializer.materializeDocument("task:t1", merged, undefined, {
      deletableCommentIds: new Set(["cm-base"]),
    });
    expect(applied.applied).toBe(true);

    const rows = db
      .prepare("SELECT id, body FROM comments WHERE task_id = 't1' ORDER BY id ASC")
      .all() as unknown as { id: string; body: string }[];
    expect(rows).toEqual([
      { id: "cm-base", body: "Base edited via REST" },
      { id: "cm-rest", body: "From REST" },
      { id: "cm-ws", body: "From WS" },
    ]);

    baseline.destroy();
    current.destroy();
    merged.destroy();
  });

  it("syncs existing yjs_documents snapshot from read model and removes deleted entities", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    // No-op when no snapshot exists.
    expect(materializer.syncDocumentFromReadModel("project:p1")).toBe(false);
    expect(persistence.documentNames()).toEqual([]);

    const projectDoc = buildProjectDoc({ name: "Old project" });
    projectDoc.getMap("meta").set("archived", true);
    db.exec(`
      INSERT INTO project_roles
        (id, workspace_id, project_id, name, preset, builtin, view_project, edit_tasks,
         manage_board, manage_fields, manage_automations, manage_members, comment, own_only)
      VALUES
        ('r-reviewer', 'w1', 'p1', 'Reviewer', NULL, 0, 1, 0, 0, 0, 0, 0, 1, 1);
    `);
    persistence.save("project:p1", Y.encodeStateAsUpdate(projectDoc));

    db.exec(`
      UPDATE projects SET name = 'REST project', archived_at = NULL WHERE id = 'p1';
      UPDATE project_roles SET edit_tasks = 0, comment = 0 WHERE id = 'r-reviewer';
    `);
    expect(materializer.syncDocumentFromReadModel("project:p1")).toBe(true);
    expect(materializer.syncDocumentFromReadModel("project:p1")).toBe(false);

    // Wiping role and project name then rebuilding must keep REST values (no rollback).
    db.exec(`
      UPDATE projects SET name = 'Wiped', archived_at = '2026-03-09T00:00:00.000Z' WHERE id = 'p1';
      DELETE FROM project_roles WHERE id = 'r-reviewer';
    `);
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      getRow<{ name: string; archived_at: string | null }>(
        db,
        "SELECT name, archived_at FROM projects WHERE id = 'p1'",
      ),
    ).toEqual({ name: "REST project", archived_at: null });
    expect(
      getRow<{ edit_tasks: number; comment: number }>(
        db,
        "SELECT edit_tasks, comment FROM project_roles WHERE id = 'r-reviewer'",
      ),
    ).toEqual({ edit_tasks: 0, comment: 0 });

    const viewDoc = buildViewDoc({ id: "v1", name: "Old view", pinned: false });
    persistence.save("view:v1", Y.encodeStateAsUpdate(viewDoc));
    db.exec("UPDATE saved_views SET name = 'REST view', pinned = 1 WHERE id = 'v1'");
    expect(materializer.syncDocumentFromReadModel("view:v1")).toBe(true);
    db.exec("DELETE FROM saved_views WHERE id = 'v1'");
    materializer.rebuildAll();
    expect(
      getRow<{ name: string; pinned: number }>(
        db,
        "SELECT name, pinned FROM saved_views WHERE id = 'v1'",
      ),
    ).toEqual({ name: "REST view", pinned: 1 });

    // Deleted entity removes stale snapshot so rebuild does not resurrect it.
    db.exec("DELETE FROM saved_views WHERE id = 'v1'");
    expect(materializer.syncDocumentFromReadModel("view:v1")).toBe(true);
    expect(persistence.load("view:v1")).toBeNull();
    materializer.rebuildAll();
    expect(count(db, "SELECT COUNT(*) AS count FROM saved_views WHERE id = 'v1'")).toBe(0);

    projectDoc.destroy();
    viewDoc.destroy();
  });

  it("protects task immutable fields on materialize, normalize and rebuild", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO projects (id, workspace_id, name, prefix) VALUES
        ('p2', 'w1', 'Other project', 'OTH');
      INSERT INTO workspaces (id, name, color, icon, kind, owner_id) VALUES
        ('w2', 'Foreign team', NULL, NULL, 'team', 'u2');
    `);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const tampered = new Y.Doc();
    const fields = tampered.getMap("fields");
    fields.set("id", "other-task");
    fields.set("workspaceId", "w2");
    fields.set("projectId", "p2");
    fields.set("project_id", "p2");
    fields.set("humanId", "FAKE-99");
    fields.set("human_id", "FAKE-99");
    fields.set("createdBy", "u2");
    fields.set("created_by", "u2");
    fields.set("title", "Updated title");

    // Existing task row ignores immutable field changes and never creates a copy in p2.
    expect(materializer.materializeDocument("task:t1", tampered).applied).toBe(true);
    expect(
      getRow<{
        id: string;
        workspace_id: string;
        project_id: string;
        human_id: string;
        created_by: string;
        title: string;
      }>(
        db,
        "SELECT id, workspace_id, project_id, human_id, created_by, title " +
          "FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({
      id: "t1",
      workspace_id: "w1",
      project_id: "p1",
      human_id: "KAN-1",
      created_by: "u1",
      title: "Updated title",
    });
    expect(count(db, "SELECT COUNT(*) AS count FROM tasks WHERE project_id = 'p2'")).toBe(0);

    // Normalizing against SQLite restores all immutable fields and removes tampered aliases.
    const normalized = materializer.normalizeTaskImmutableFields("t1", tampered);
    expect(normalized).toEqual({ valid: true, changed: true });
    expect(fields.get("projectId")).toBe("p1");
    expect(fields.get("humanId")).toBe("KAN-1");
    expect(fields.get("createdBy")).toBe("u1");
    expect(fields.get("id")).toBe("t1");
    expect(fields.get("workspaceId")).toBe("w1");
    expect(fields.has("project_id")).toBe(false);
    expect(fields.has("human_id")).toBe(false);
    expect(fields.has("created_by")).toBe(false);
    persistence.save("task:t1", Y.encodeStateAsUpdate(tampered));

    // Delete + rebuild restores the original task identity in p1.
    db.exec("DELETE FROM tasks WHERE id = 't1'");
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      getRow<{ project_id: string; human_id: string; created_by: string; title: string }>(
        db,
        "SELECT project_id, human_id, created_by, title FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({
      project_id: "p1",
      human_id: "KAN-1",
      created_by: "u1",
      title: "Updated title",
    });
    expect(count(db, "SELECT COUNT(*) AS count FROM tasks WHERE project_id = 'p2'")).toBe(0);

    // Conflicting aliases or mismatched id/workspaceId are rejected when restoring a missing row.
    const conflicting = new Y.Doc();
    const cf = conflicting.getMap("fields");
    cf.set("projectId", "p1");
    cf.set("project_id", "p2");
    cf.set("humanId", "KAN-2");
    cf.set("createdBy", "u1");
    cf.set("title", "Conflict");
    expect(materializer.materializeDocument("task:t-conflict", conflicting).reason).toBe(
      "invalid_data",
    );

    const wrongWorkspace = new Y.Doc();
    const wf = wrongWorkspace.getMap("fields");
    wf.set("workspaceId", "w2");
    wf.set("projectId", "p1");
    wf.set("humanId", "KAN-3");
    wf.set("createdBy", "u1");
    wf.set("title", "Wrong ws");
    expect(materializer.materializeDocument("task:t-wrong-ws", wrongWorkspace).reason).toBe(
      "invalid_data",
    );

    const wrongId = new Y.Doc();
    const idf = wrongId.getMap("fields");
    idf.set("id", "other");
    idf.set("projectId", "p1");
    idf.set("humanId", "KAN-4");
    idf.set("createdBy", "u1");
    idf.set("title", "Wrong id");
    expect(materializer.materializeDocument("task:t-wrong-id", wrongId).reason).toBe(
      "invalid_data",
    );

    // hydrateDocument removes stale mismatched aliases even when camelCase matches.
    const staleAlias = new Y.Doc();
    const sf = staleAlias.getMap("fields");
    sf.set("projectId", "p1");
    sf.set("project_id", "p2");
    sf.set("humanId", "KAN-1");
    sf.set("human_id", "FAKE-1");
    sf.set("createdBy", "u1");
    sf.set("created_by", "u2");
    sf.set("id", "other");
    sf.set("workspaceId", "w2");
    sf.set("workspace_id", "w2");
    expect(materializer.hydrateDocument("task:t1", staleAlias, { syncFromReadModel: true })).toBe(
      true,
    );
    expect(sf.has("project_id")).toBe(false);
    expect(sf.has("human_id")).toBe(false);
    expect(sf.has("created_by")).toBe(false);
    expect(sf.get("id")).toBe("t1");
    expect(sf.get("workspaceId")).toBe("w1");
    expect(sf.has("workspace_id")).toBe(false);

    tampered.destroy();
    conflicting.destroy();
    wrongWorkspace.destroy();
    wrongId.destroy();
    staleAlias.destroy();
  });

  it("excludes non-workspace members from task responsible and assignees", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO users (id, email, display_name, password_hash) VALUES
        ('u3', 'u3@example.com', 'Outsider', 'ph');
      INSERT INTO workspaces (id, name, color, icon, kind, owner_id) VALUES
        ('w2', 'Other team', NULL, NULL, 'team', 'u3');
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        ('w2', 'u3', 'owner');
    `);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const doc = new Y.Doc();
    const fields = doc.getMap("fields");
    fields.set("projectId", "p1");
    fields.set("humanId", "KAN-1");
    fields.set("createdBy", "u1");
    fields.set("title", "Isolated task");
    fields.set("responsible", "u3");
    doc.getArray("assignees").push(["u2", "u3"]);

    expect(materializer.materializeDocument("task:t1", doc).applied).toBe(true);
    expect(
      getRow<{ responsible_user_id: string | null }>(
        db,
        "SELECT responsible_user_id FROM tasks WHERE id = 't1'",
      ).responsible_user_id,
    ).toBeNull();
    expect(
      (
        db
          .prepare("SELECT user_id FROM task_assignees WHERE task_id = 't1' ORDER BY user_id")
          .all() as unknown as { user_id: string }[]
      ).map((row) => row.user_id),
    ).toEqual(["u2"]);

    persistence.save("task:t1", Y.encodeStateAsUpdate(doc));
    db.exec("DELETE FROM tasks WHERE id = 't1'");
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      getRow<{ responsible_user_id: string | null; title: string }>(
        db,
        "SELECT responsible_user_id, title FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({ responsible_user_id: null, title: "Isolated task" });
    expect(
      (
        db
          .prepare("SELECT user_id FROM task_assignees WHERE task_id = 't1' ORDER BY user_id")
          .all() as unknown as { user_id: string }[]
      ).map((row) => row.user_id),
    ).toEqual(["u2"]);

    const rebuiltAgain = materializer.rebuildAll();
    expect(rebuiltAgain).toEqual(rebuilt);
    expect(
      getRow<{ responsible_user_id: string | null }>(
        db,
        "SELECT responsible_user_id FROM tasks WHERE id = 't1'",
      ).responsible_user_id,
    ).toBeNull();
    expect(count(db, "SELECT COUNT(*) AS count FROM task_assignees WHERE user_id = 'u3'")).toBe(0);
    doc.destroy();
  });
});

describe("task parent cycles and createdAt protection", () => {
  it("prevents parent cycles when materializing task updates", () => {
    const db = createDb();
    seedTeam(db);
    db.exec(`
      INSERT INTO tasks
        (id, workspace_id, project_id, human_id, title, description, column_id, priority,
         created_by, position, parent_id)
      VALUES ('t2', 'w1', 'p1', 'KAN-2', 'Task 2', '', 'c1', 'none', 'u1', 1, 't1');
      UPDATE tasks SET parent_id = 't2' WHERE id = 't1';
    `);
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const doc = new Y.Doc();
    doc.getMap("fields").set("parentId", "t1");

    const result = materializer.materializeDocument("task:t2", doc);
    expect(result.applied).toBe(true);
    expect(
      getRow<{ parent_id: string | null }>(db, "SELECT parent_id FROM tasks WHERE id = 't2'")
        .parent_id,
    ).toBeNull();
    expect(
      getRow<{ parent_id: string | null }>(db, "SELECT parent_id FROM tasks WHERE id = 't1'")
        .parent_id,
    ).toBe("t2");
    doc.destroy();
  });

  it("prevents parent cycles during rebuildAll", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });
    const makeDoc = (humanId: string, parentId: string): Y.Doc => {
      const doc = new Y.Doc();
      const fields = doc.getMap("fields");
      fields.set("projectId", "p1");
      fields.set("humanId", humanId);
      fields.set("createdBy", "u1");
      fields.set("title", `Task ${humanId}`);
      fields.set("columnId", "c1");
      fields.set("parentId", parentId);
      return doc;
    };
    persistence.save("task:ca", Y.encodeStateAsUpdate(makeDoc("KAN-21", "cb")));
    persistence.save("task:cb", Y.encodeStateAsUpdate(makeDoc("KAN-22", "ca")));

    db.exec("DELETE FROM tasks");
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.applied).toBe(2);
    const rows = db
      .prepare("SELECT id, parent_id FROM tasks WHERE id IN ('ca', 'cb')")
      .all() as unknown as { id: string; parent_id: string | null }[];
    const parents = new Map(rows.map((row) => [row.id, row.parent_id]));
    expect(parents.get("ca") === "cb" && parents.get("cb") === "ca").toBe(false);
  });

  it("protects createdAt from Yjs tampering and restores it on rebuild", () => {
    const db = createDb();
    seedTeam(db);
    const original = getRow<{ created_at: string }>(
      db,
      "SELECT created_at FROM tasks WHERE id = 't1'",
    ).created_at;
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const before = new Y.Doc();
    before.getMap("fields").set("createdAt", original);
    const after = new Y.Doc();
    after.getMap("fields").set("createdAt", "1999-01-01T00:00:00.000Z");
    expect(
      isTaskImmutableFieldsTransitionAllowed(before, after, {
        id: "t1",
        workspaceId: "w1",
        projectId: "p1",
        humanId: "KAN-1",
        createdBy: "u1",
        createdAt: original,
      }),
    ).toBe(false);

    const doc = new Y.Doc();
    const fields = doc.getMap("fields");
    fields.set("projectId", "p1");
    fields.set("humanId", "KAN-1");
    fields.set("createdBy", "u1");
    fields.set("title", "Restored title");
    fields.set("columnId", "c1");
    fields.set("createdAt", "1999-01-01T00:00:00.000Z");
    fields.set("created_at", "1999-01-02T00:00:00.000Z");

    const normalized = materializer.normalizeTaskImmutableFields("t1", doc);
    expect(normalized).toEqual({ valid: true, changed: true });
    expect(fields.get("createdAt")).toBe(original);
    expect(fields.has("created_at")).toBe(false);
    persistence.save("task:t1", Y.encodeStateAsUpdate(doc));

    db.exec("DELETE FROM tasks WHERE id = 't1'");
    const rebuilt = materializer.rebuildDocument("task:t1");
    expect(rebuilt.applied).toBe(true);
    expect(
      getRow<{ created_at: string }>(db, "SELECT created_at FROM tasks WHERE id = 't1'").created_at,
    ).toBe(original);
    before.destroy();
    after.destroy();
    doc.destroy();
  });

  it("keeps project background REST-only while exporting it in snapshots", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    db.exec("UPDATE projects SET background = 'sunset' WHERE id = 'p1'");
    const initial = buildProjectDoc({ name: "Initial" });
    persistence.save("project:p1", Y.encodeStateAsUpdate(initial));
    expect(materializer.syncDocumentFromReadModel("project:p1")).toBe(true);

    const exported = new Y.Doc();
    Y.applyUpdate(exported, persistence.load("project:p1")!);
    expect(exported.getMap("meta").get("background")).toBe("sunset");

    const tamperedUpdate = buildProjectDoc({ name: "Renamed" });
    tamperedUpdate.getMap("meta").set("background", "upload:evil");
    expect(
      materializer.applyDocument("project:p1", tamperedUpdate, FIXED_TIME.toISOString()).applied,
    ).toBe(true);
    expect(
      getRow<{ name: string; background: string | null }>(
        db,
        "SELECT name, background FROM projects WHERE id = 'p1'",
      ),
    ).toEqual({ name: "Renamed", background: "sunset" });

    const createdFromYjs = new Y.Doc();
    const createdMeta = createdFromYjs.getMap("meta");
    createdMeta.set("workspaceId", "w1");
    createdMeta.set("name", "Created");
    createdMeta.set("prefix", "NEW");
    createdMeta.set("background", "upload:p2");
    expect(
      materializer.applyDocument("project:p2", createdFromYjs, FIXED_TIME.toISOString()).applied,
    ).toBe(true);
    expect(
      getRow<{ background: string | null }>(db, "SELECT background FROM projects WHERE id = 'p2'"),
    ).toEqual({ background: null });

    const absentDoc = new Y.Doc();
    absentDoc.getMap("meta").set("name", "Created");
    expect(materializer.normalizeProjectBackground("p2", absentDoc)).toEqual({ changed: false });
    expect(absentDoc.getMap("meta").has("background")).toBe(false);

    const forgedDoc = new Y.Doc();
    Y.applyUpdate(forgedDoc, Y.encodeStateAsUpdate(exported));
    forgedDoc.getMap("meta").set("background", "upload:evil");
    expect(materializer.normalizeProjectBackground("p1", forgedDoc)).toEqual({ changed: true });
    expect(forgedDoc.getMap("meta").get("background")).toBe("sunset");

    forgedDoc.getMap("meta").delete("background");
    expect(materializer.normalizeProjectBackground("p1", forgedDoc)).toEqual({ changed: true });
    expect(forgedDoc.getMap("meta").get("background")).toBe("sunset");

    const wsForged = new Y.Doc();
    Y.applyUpdate(wsForged, Y.encodeStateAsUpdate(exported));
    wsForged.getMap("meta").set("background", "upload:evil");
    const merged = new Y.Doc();
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(wsForged));
    const mergeResult = materializer.mergeRestChangesIntoDoc(
      "project:p1",
      exported,
      wsForged,
      merged,
    );
    expect(mergeResult.restApplied).toBe(true);
    expect(merged.getMap("meta").get("background")).toBe("sunset");

    persistence.save("project:p1", Y.encodeStateAsUpdate(wsForged));
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      getRow<{ background: string | null }>(db, "SELECT background FROM projects WHERE id = 'p1'"),
    ).toEqual({ background: "sunset" });

    initial.destroy();
    exported.destroy();
    tamperedUpdate.destroy();
    createdFromYjs.destroy();
    absentDoc.destroy();
    forgedDoc.destroy();
    wsForged.destroy();
    merged.destroy();
  });

  it("preserves confirmed SQLite comment origins on in-place rebuildDocument for legacy v19 and pre-v21 snapshots without falling back to contentProjectId", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    db.exec(
      "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('p2', 'w1', 'Two', 'TWO');" +
        "INSERT INTO columns (id, workspace_id, project_id, name, position) VALUES ('col-r1', 'w1', 'p2', 'To do', 0);" +
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, column_id, created_by) " +
        "VALUES ('t-r1', 'w1', 'p2', 'TWO-1', 'R1 Task', 'col-r1', 'u1');" +
        "INSERT INTO comments (id, task_id, project_id, content_project_id, body_project_id, mentions_project_id, author_id, body, mentions, created_at, edited_at) VALUES " +
        "('c-safe', 't-r1', 'p2', 'p2', 'p2', 'p2', 'u1', 'Accessible P2 comment', '[]', '2026-05-01T10:00:00.000Z', NULL)," +
        "('c-unproven', 't-r1', 'p2', NULL, NULL, 'p2', 'u1', 'P1 WS edited body', '[]', '2026-05-01T10:01:00.000Z', NULL);",
    );

    // Build a legacy v19 Yjs snapshot (contains projectId + contentProjectId, lacks bodyProjectId/mentionsProjectId)
    const v19Doc = new Y.Doc();
    v19Doc.transact(() => {
      const fields = v19Doc.getMap("fields");
      fields.set("projectId", "p2");
      fields.set("humanId", "TWO-1");
      fields.set("title", "R1 Task");
      fields.set("columnId", "col-r1");
      fields.set("createdBy", "u1");
      const comments = v19Doc.getArray<Y.Map<unknown>>("comments");
      const cm1 = new Y.Map<unknown>();
      cm1.set("id", "c-safe");
      cm1.set("authorId", "u1");
      cm1.set("body", "Accessible P2 comment");
      cm1.set("mentions", []);
      cm1.set("createdAt", "2026-05-01T10:00:00.000Z");
      cm1.set("editedAt", null);
      const cm2 = new Y.Map<unknown>();
      cm2.set("id", "c-unproven");
      cm2.set("authorId", "u1");
      cm2.set("body", "P1 WS edited body");
      cm2.set("mentions", []);
      cm2.set("createdAt", "2026-05-01T10:01:00.000Z");
      cm2.set("editedAt", null);
      comments.push([cm1, cm2]);
      const origin = v19Doc.getMap("serverOrigin");
      origin.set("dueEmailOrigin", "user");
      origin.set("responsibleOrigin", "user");
      origin.set("assigneeOrigins", {});
      origin.set("commentOrigins", {
        "c-safe": { projectId: "p2", contentProjectId: "p2" },
        "c-unproven": { projectId: "p2", contentProjectId: "p2" },
      });
    });
    persistence.save("task:t-r1", Y.encodeStateAsUpdate(v19Doc));
    v19Doc.destroy();

    // 1) In-place rebuildDocument without deleting rows preserves confirmed labels on c-safe
    //    AND keeps c-unproven.body_project_id NULL (never substituting contentProjectId)
    expect(materializer.rebuildDocument("task:t-r1").applied).toBe(true);
    expect(
      getRow<{
        project_id: string | null;
        body_project_id: string | null;
        mentions_project_id: string | null;
      }>(
        db,
        "SELECT project_id, body_project_id, mentions_project_id FROM comments WHERE id = 'c-safe'",
      ),
    ).toEqual({ project_id: "p2", body_project_id: "p2", mentions_project_id: "p2" });
    expect(
      getRow<{
        project_id: string | null;
        body_project_id: string | null;
        mentions_project_id: string | null;
      }>(
        db,
        "SELECT project_id, body_project_id, mentions_project_id FROM comments WHERE id = 'c-unproven'",
      ),
    ).toEqual({ project_id: "p2", body_project_id: null, mentions_project_id: "p2" });

    // 2) Stale unversioned v20 snapshot (missing commentOriginsVersion: 2) also cannot overwrite
    //    repaired NULL labels during in-place rebuildDocument
    const staleV20Doc = new Y.Doc();
    Y.applyUpdate(staleV20Doc, persistence.load("task:t-r1")!);
    staleV20Doc.transact(() => {
      staleV20Doc.getMap("serverOrigin").set("commentOrigins", {
        "c-safe": { projectId: "p2", bodyProjectId: "p2", mentionsProjectId: "p2" },
        "c-unproven": { projectId: "p2", bodyProjectId: "p2", mentionsProjectId: "p2" },
      });
    });
    persistence.save("task:t-r1", Y.encodeStateAsUpdate(staleV20Doc));
    staleV20Doc.destroy();

    expect(materializer.rebuildDocument("task:t-r1").applied).toBe(true);
    expect(
      getRow<{
        project_id: string | null;
        body_project_id: string | null;
        mentions_project_id: string | null;
      }>(
        db,
        "SELECT project_id, body_project_id, mentions_project_id FROM comments WHERE id = 'c-unproven'",
      ),
    ).toEqual({ project_id: "p2", body_project_id: null, mentions_project_id: "p2" });

    // 3) Full wipe + rebuildDocument on legacy/unversioned snapshot fails closed to NULL
    //    (never substituting contentProjectId or trusting stale v20 commentOrigins)
    db.exec("DELETE FROM comments WHERE task_id = 't-r1'");
    expect(materializer.rebuildDocument("task:t-r1").applied).toBe(true);
    expect(
      getRow<{
        project_id: string | null;
        body_project_id: string | null;
        mentions_project_id: string | null;
      }>(
        db,
        "SELECT project_id, body_project_id, mentions_project_id FROM comments WHERE id = 'c-unproven'",
      ),
    ).toEqual({ project_id: null, body_project_id: null, mentions_project_id: null });
  });

  it("materializes, preserves on omit, resets on null, hydrates, and rebuilds task color", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const createDoc = buildTaskDoc({ withChildren: false });
    createDoc.getMap("fields").set("color", "  #3e63dd  ");
    expect(materializer.materializeDocument("task:t1", createDoc).applied).toBe(true);
    expect(getRow<{ color: string | null }>(db, "SELECT color FROM tasks WHERE id = 't1'")).toEqual(
      { color: "#3e63dd" },
    );

    const omitDoc = buildTaskDoc({ withChildren: false, title: "Renamed" });
    expect(materializer.materializeDocument("task:t1", omitDoc).applied).toBe(true);
    expect(
      getRow<{ title: string; color: string | null }>(
        db,
        "SELECT title, color FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({ title: "Renamed", color: "#3e63dd" });

    const invalidDoc = buildTaskDoc({ withChildren: false, title: "Invalid color" });
    invalidDoc.getMap("fields").set("color", "a".repeat(33));
    expect(materializer.materializeDocument("task:t1", invalidDoc).applied).toBe(true);
    expect(getRow<{ color: string | null }>(db, "SELECT color FROM tasks WHERE id = 't1'")).toEqual(
      { color: "#3e63dd" },
    );
    expect(materializer.normalizeTaskColor("t1", invalidDoc)).toEqual({ changed: true });
    expect(invalidDoc.getMap("fields").get("color")).toBe("#3e63dd");
    expect(materializer.normalizeTaskColor("t1", invalidDoc)).toEqual({ changed: false });

    const invalidTypeDoc = buildTaskDoc({ withChildren: false, title: "Invalid color type" });
    invalidTypeDoc.getMap("fields").set("color", 123);
    expect(materializer.normalizeTaskColor("t1", invalidTypeDoc)).toEqual({ changed: true });
    expect(invalidTypeDoc.getMap("fields").get("color")).toBe("#3e63dd");

    const paddedDoc = buildTaskDoc({ withChildren: false, title: "Padded color" });
    paddedDoc.getMap("fields").set("color", "  #30a46c  ");
    expect(materializer.normalizeTaskColor("t1", paddedDoc)).toEqual({ changed: true });
    expect(paddedDoc.getMap("fields").get("color")).toBe("#30a46c");

    const blankDoc = buildTaskDoc({ withChildren: false, title: "Blank color" });
    blankDoc.getMap("fields").set("color", "   ");
    expect(materializer.normalizeTaskColor("t1", blankDoc)).toEqual({ changed: true });
    expect(blankDoc.getMap("fields").get("color")).toBeNull();

    expect(materializer.normalizeTaskColor("t1", omitDoc)).toEqual({ changed: false });
    expect(omitDoc.getMap("fields").has("color")).toBe(false);

    const hydrated = new Y.Doc();
    materializer.hydrateDocument("task:t1", hydrated, { syncFromReadModel: true });
    expect(hydrated.getMap("fields").get("color")).toBe("#3e63dd");

    persistence.save("task:t1", Y.encodeStateAsUpdate(hydrated));
    db.exec("UPDATE tasks SET color = NULL WHERE id = 't1'");
    expect(materializer.rebuildDocument("task:t1").applied).toBe(true);
    expect(getRow<{ color: string | null }>(db, "SELECT color FROM tasks WHERE id = 't1'")).toEqual(
      { color: "#3e63dd" },
    );

    const clearDoc = buildTaskDoc({ withChildren: false, title: "Cleared" });
    clearDoc.getMap("fields").set("color", null);
    expect(materializer.materializeDocument("task:t1", clearDoc).applied).toBe(true);
    expect(getRow<{ color: string | null }>(db, "SELECT color FROM tasks WHERE id = 't1'")).toEqual(
      { color: null },
    );

    materializer.hydrateDocument("task:t1", hydrated, { syncFromReadModel: true });
    expect(hydrated.getMap("fields").get("color")).toBeNull();

    createDoc.destroy();
    omitDoc.destroy();
    invalidDoc.destroy();
    invalidTypeDoc.destroy();
    paddedDoc.destroy();
    blankDoc.destroy();
    clearDoc.destroy();
    hydrated.destroy();
  });

  it("materializes, preserves on omit, normalizes, hydrates, and rebuilds task pinned", () => {
    const db = createDb();
    seedTeam(db);
    const persistence = new SqliteSyncPersistence({ db, now: () => FIXED_TIME });
    const materializer = new SyncMaterializer({ db, now: () => FIXED_TIME });

    const createDoc = buildTaskDoc({ withChildren: false });
    createDoc.getMap("fields").set("pinned", true);
    expect(materializer.materializeDocument("task:t1", createDoc).applied).toBe(true);
    expect(getRow<{ pinned: number }>(db, "SELECT pinned FROM tasks WHERE id = 't1'")).toEqual({
      pinned: 1,
    });

    const omitDoc = buildTaskDoc({ withChildren: false, title: "Renamed" });
    expect(materializer.materializeDocument("task:t1", omitDoc).applied).toBe(true);
    expect(
      getRow<{ title: string; pinned: number }>(
        db,
        "SELECT title, pinned FROM tasks WHERE id = 't1'",
      ),
    ).toEqual({ title: "Renamed", pinned: 1 });

    const invalidDoc = buildTaskDoc({ withChildren: false, title: "Invalid pinned" });
    invalidDoc.getMap("fields").set("pinned", "yes");
    expect(materializer.materializeDocument("task:t1", invalidDoc).applied).toBe(true);
    expect(getRow<{ pinned: number }>(db, "SELECT pinned FROM tasks WHERE id = 't1'")).toEqual({
      pinned: 1,
    });
    expect(materializer.normalizeTaskPinned("t1", invalidDoc)).toEqual({ changed: true });
    expect(invalidDoc.getMap("fields").get("pinned")).toBe(true);
    expect(materializer.normalizeTaskPinned("t1", invalidDoc)).toEqual({ changed: false });

    const hydrated = new Y.Doc();
    materializer.hydrateDocument("task:t1", hydrated, { syncFromReadModel: true });
    expect(hydrated.getMap("fields").get("pinned")).toBe(true);

    persistence.save("task:t1", Y.encodeStateAsUpdate(hydrated));
    db.exec("UPDATE tasks SET pinned = 0 WHERE id = 't1'");
    expect(materializer.rebuildDocument("task:t1").applied).toBe(true);
    expect(getRow<{ pinned: number }>(db, "SELECT pinned FROM tasks WHERE id = 't1'")).toEqual({
      pinned: 1,
    });

    const unpinDoc = buildTaskDoc({ withChildren: false, title: "Unpinned" });
    unpinDoc.getMap("fields").set("pinned", false);
    expect(materializer.materializeDocument("task:t1", unpinDoc).applied).toBe(true);
    expect(getRow<{ pinned: number }>(db, "SELECT pinned FROM tasks WHERE id = 't1'")).toEqual({
      pinned: 0,
    });

    createDoc.destroy();
    omitDoc.destroy();
    invalidDoc.destroy();
    unpinDoc.destroy();
    hydrated.destroy();
  });
});
