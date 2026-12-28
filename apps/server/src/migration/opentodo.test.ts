import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  ChecklistDto,
  ColumnDto,
  CommentDto,
  NoteDto,
  NoteLinkDto,
  ProjectDto,
  TagDto,
  TaskDto,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import { SyncMaterializer, syncStateChecksum } from "../sync";
import { parseOpenTodoCliArgs, runOpenTodoCli } from "./opentodo-cli";
import {
  deriveMigrationId,
  importOpenTodoBundle,
  OpenTodoMigrationError,
} from "./opentodo-importer";
import {
  OPENTODO_EXPORT_FORMAT,
  OPENTODO_EXPORT_VERSION,
  OPENTODO_MAX_BUNDLE_BYTES,
  parseOpenTodoExportJson,
  validateOpenTodoExport,
  type OpenTodoExportBundle,
} from "./opentodo-schema";

type App = ReturnType<typeof createApp>;

const openDatabases: DatabaseSync[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const FIXED_NOW = new Date("2026-07-01T12:00:00.000Z");

const createTestDb = (): { dir: string; dbPath: string; db: DatabaseSync; app: App } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-opentodo-"));
  tempDirs.push(dir);
  const dbPath = join(dir, "kanset.db");
  const db = openDatabase(dbPath);
  openDatabases.push(db);
  runMigrations(db);
  const app = createApp({ db, now: () => FIXED_NOW, secureCookies: false });
  return { dir, dbPath, db, app };
};

const jsonPost = (body: unknown, token?: string): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
  body: JSON.stringify(body),
});

const authGet = (token: string): RequestInit => ({
  method: "GET",
  headers: { authorization: `Bearer ${token}` },
});

const registerUser = async (
  app: App,
  email: string,
  displayName: string,
): Promise<{ id: string; token: string; personalWorkspaceId: string }> => {
  const response = await app.request(
    "/api/auth/register",
    jsonPost({ email, password: "synthetic-password-123", displayName }),
  );
  expect(response.status).toBe(201);
  const data = (await response.json()) as { user: { id: string }; token: string };
  const wsResponse = await app.request("/api/workspaces", authGet(data.token));
  expect(wsResponse.status).toBe(200);
  const wsBody = (await wsResponse.json()) as { workspaces: { id: string; kind: string }[] };
  const personal = wsBody.workspaces.find((ws) => ws.kind === "personal");
  expect(personal).toBeDefined();
  return { id: data.user.id, token: data.token, personalWorkspaceId: personal?.id ?? "" };
};

const makeSampleBundle = (): OpenTodoExportBundle => ({
  format: OPENTODO_EXPORT_FORMAT,
  version: OPENTODO_EXPORT_VERSION,
  workspace: {
    name: "Synthetic Team",
    color: "#336699",
    icon: "rocket",
  },
  members: [
    { externalId: "m-owner", email: "owner@example.test", displayName: "Owner Example" },
    { externalId: "m-alice", email: "ALICE@EXAMPLE.TEST", displayName: "Alice Example" },
    { externalId: "m-ghost", email: "ghost@example.test", displayName: "Ghost Example" },
  ],
  tags: [
    { externalId: "tag-backend", name: "Backend", color: "#00aa88" },
    { externalId: "tag-urgent", name: "Urgent", color: "#cc3344" },
  ],
  projects: [
    {
      externalId: "proj-core",
      name: "Core Platform",
      prefix: "CORE",
      description: "Synthetic core project",
      color: "#225588",
      icon: "layers",
      archivedAt: null,
      columns: [
        { externalId: "col-todo", name: "Backlog", color: null, position: 0, isDone: false },
        { externalId: "col-wip", name: "Doing", color: "#ffaa00", position: 1, isDone: false },
        { externalId: "col-done", name: "Shipped", color: "#00aa55", position: 2, isDone: true },
      ],
    },
    {
      externalId: "proj-ops",
      name: "Ops",
      prefix: null,
      description: null,
      color: null,
      icon: null,
      archivedAt: null,
      columns: [],
    },
  ],
  tasks: [
    // Child intentionally listed before parent to verify topological ordering.
    {
      externalId: "task-child",
      projectExternalId: "proj-core",
      parentExternalId: "task-parent",
      columnExternalId: "col-wip",
      title: "Subtask item",
      description: "Child task details",
      priority: "medium",
      dueDate: "2026-08-15",
      dueTime: "14:30",
      completedAt: null,
      archivedAt: null,
      position: 1,
      createdByExternalId: "m-ghost",
      createdAt: "2026-06-02T09:00:00.000Z",
      updatedAt: "2026-06-02T10:00:00.000Z",
      assigneeExternalIds: ["m-alice", "m-ghost"],
      responsibleExternalId: "m-ghost",
      tagExternalIds: ["tag-backend"],
      checklists: [
        {
          externalId: "cl-1",
          title: "Launch checks",
          position: 0,
          items: [
            { externalId: "cli-1", title: "Verify schema", done: true, position: 0 },
            { externalId: "cli-2", title: "Run smoke check", done: false, position: 1 },
          ],
        },
      ],
      comments: [
        {
          externalId: "cm-1",
          authorExternalId: "m-alice",
          body: "Synthetic comment by Alice",
          createdAt: "2026-06-03T11:00:00.000Z",
          editedAt: null,
        },
        {
          externalId: "cm-2",
          authorExternalId: "m-ghost",
          body: "Fallback author comment",
          createdAt: "2026-06-03T12:00:00.000Z",
          editedAt: null,
        },
      ],
    },
    {
      externalId: "task-parent",
      projectExternalId: "proj-core",
      parentExternalId: null,
      columnExternalId: "col-todo",
      title: "Parent task",
      description: "Root task description",
      priority: "high",
      dueDate: "2026-08-10",
      dueTime: null,
      completedAt: null,
      archivedAt: null,
      position: 0,
      createdByExternalId: "m-owner",
      createdAt: "2026-06-01T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
      assigneeExternalIds: ["m-owner", "m-alice"],
      responsibleExternalId: "m-alice",
      tagExternalIds: ["tag-backend", "tag-urgent"],
      checklists: [],
      comments: [],
    },
    {
      externalId: "task-ops-1",
      projectExternalId: "proj-ops",
      parentExternalId: null,
      columnExternalId: null,
      title: "Completed ops task",
      description: "",
      priority: "low",
      dueDate: null,
      dueTime: null,
      completedAt: "2026-06-10T15:00:00.000Z",
      archivedAt: null,
      position: 0,
      createdByExternalId: null,
      createdAt: "2026-06-05T10:00:00.000Z",
      updatedAt: "2026-06-10T15:00:00.000Z",
      assigneeExternalIds: [],
      responsibleExternalId: null,
      tagExternalIds: [],
      checklists: [],
      comments: [],
    },
  ],
  notes: [
    {
      externalId: "note-spec",
      projectExternalId: "proj-core",
      title: "Core Architecture",
      body: "Tracks [[CORE-1]] and links to [[Runbook]].",
      pinned: true,
      createdByExternalId: "m-alice",
      createdAt: "2026-06-04T09:00:00.000Z",
      updatedAt: "2026-06-04T10:00:00.000Z",
      archivedAt: null,
    },
    {
      externalId: "note-runbook",
      projectExternalId: "proj-core",
      title: "Runbook",
      body: "Fallback note author test.",
      pinned: false,
      createdByExternalId: "m-ghost",
      createdAt: "2026-06-04T11:00:00.000Z",
      updatedAt: "2026-06-04T11:00:00.000Z",
      archivedAt: null,
    },
    {
      externalId: "note-standalone",
      projectExternalId: null,
      title: "Team Handbook",
      body: "Standalone note referencing [[CORE-2]].",
      pinned: false,
      createdByExternalId: null,
      createdAt: "2026-06-05T12:00:00.000Z",
      updatedAt: "2026-06-05T12:00:00.000Z",
      archivedAt: null,
    },
  ],
});

const snapshotTableCounts = (db: DatabaseSync): Record<string, number> => {
  const tables = [
    "workspaces",
    "workspace_members",
    "projects",
    "project_roles",
    "project_members",
    "columns",
    "tags",
    "tasks",
    "task_assignees",
    "task_tags",
    "checklists",
    "checklist_items",
    "comments",
    "notes",
    "note_links",
    "project_task_counters",
    "yjs_documents",
  ];
  const result: Record<string, number> = {};
  for (const table of tables) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
    result[table] = Number(row.count);
  }
  return result;
};

describe("OpenTodo schema validation", () => {
  it("accepts a valid synthetic bundle", () => {
    const result = validateOpenTodoExport(makeSampleBundle());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.projects).toHaveLength(2);
      expect(result.value.tasks).toHaveLength(3);
      expect(result.value.notes).toHaveLength(3);
    }
  });

  it("rejects invalid format, version, and oversized JSON", () => {
    const badFormat = validateOpenTodoExport({ ...makeSampleBundle(), format: "other" });
    expect(badFormat.ok).toBe(false);
    if (!badFormat.ok) {
      expect(badFormat.errors.some((err) => err.code === "invalid_format")).toBe(true);
    }

    const badVersion = validateOpenTodoExport({ ...makeSampleBundle(), version: 2 });
    expect(badVersion.ok).toBe(false);
    if (!badVersion.ok) {
      expect(badVersion.errors.some((err) => err.code === "invalid_version")).toBe(true);
    }

    const tooLarge = parseOpenTodoExportJson("x".repeat(OPENTODO_MAX_BUNDLE_BYTES + 1));
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.errors[0]?.code).toBe("bundle_too_large");
    }
  });

  it("rejects duplicate externalIds across collections", () => {
    const base = makeSampleBundle();
    const dup = {
      ...base,
      members: [...base.members, { ...base.members[0]!, email: "dup@example.test" }],
      tags: [...base.tags, { ...base.tags[0]!, name: "DuplicateTag" }],
      projects: [...base.projects, { ...base.projects[0]!, prefix: "DUP" }],
      tasks: [...base.tasks, { ...base.tasks[0]! }],
      notes: [...base.notes, { ...base.notes[0]! }],
    };
    const result = validateOpenTodoExport(dup);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const dupPaths = result.errors
        .filter((err) => err.code === "duplicate_external_id")
        .map((err) => err.path);
      expect(dupPaths).toContain("members[3].externalId");
      expect(dupPaths).toContain("tags[2].externalId");
      expect(dupPaths).toContain("projects[2].externalId");
      expect(dupPaths).toContain("tasks[3].externalId");
      expect(dupPaths).toContain("notes[3].externalId");
    }
  });

  it("rejects dangling cross-references and cross-project parents", () => {
    const base = makeSampleBundle();
    const bad = {
      ...base,
      tasks: [
        {
          ...base.tasks[0]!,
          projectExternalId: "missing-proj",
          columnExternalId: "missing-col",
          parentExternalId: "missing-parent",
          tagExternalIds: ["missing-tag"],
        },
        {
          ...base.tasks[1]!,
          columnExternalId: "missing-col",
          parentExternalId: "task-ops-1",
        },
        base.tasks[2]!,
      ],
      notes: [{ ...base.notes[0]!, projectExternalId: "missing-proj" }],
    };
    const result = validateOpenTodoExport(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = result.errors.map((err) => err.code);
      expect(codes).toContain("dangling_reference");
      expect(codes).toContain("cross_project_parent");
    }
  });

  it("rejects self-parent and cyclic parentExternalId chains", () => {
    const base = makeSampleBundle();
    const selfParent = {
      ...base,
      tasks: [{ ...base.tasks[1]!, parentExternalId: "task-parent" }],
    };
    const selfResult = validateOpenTodoExport(selfParent);
    expect(selfResult.ok).toBe(false);
    if (!selfResult.ok) {
      expect(selfResult.errors.some((err) => err.code === "self_parent")).toBe(true);
    }

    const cycle = {
      ...base,
      tasks: [
        { ...base.tasks[1]!, externalId: "c-1", parentExternalId: "c-3" },
        { ...base.tasks[1]!, externalId: "c-2", parentExternalId: "c-1" },
        { ...base.tasks[1]!, externalId: "c-3", parentExternalId: "c-2" },
      ],
    };
    const cycleResult = validateOpenTodoExport(cycle);
    expect(cycleResult.ok).toBe(false);
    if (!cycleResult.ok) {
      expect(cycleResult.errors.some((err) => err.code === "parent_cycle")).toBe(true);
    }
  });

  it("rejects invalid dates, timestamps, priorities, and prefixes", () => {
    const base = makeSampleBundle();
    const bad = {
      ...base,
      projects: [{ ...base.projects[0]!, prefix: "123-BAD" }, base.projects[1]!],
      tasks: [
        {
          ...base.tasks[1]!,
          priority: "critical" as unknown as OpenTodoExportBundle["tasks"][number]["priority"],
          dueDate: "2026-02-30",
          dueTime: "25:99",
          completedAt: "not-a-timestamp",
        },
      ],
      notes: [],
    };
    const result = validateOpenTodoExport(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const paths = result.errors.map((err) => err.path);
      expect(paths).toContain("projects[0].prefix");
      expect(paths).toContain("tasks[0].priority");
      expect(paths).toContain("tasks[0].dueDate");
      expect(paths).toContain("tasks[0].dueTime");
      expect(paths).toContain("tasks[0].completedAt");
    }
  });

  it("rejects dueTime when dueDate is missing", () => {
    const base = makeSampleBundle();
    const withoutDueDate = {
      ...base,
      tasks: [{ ...base.tasks[1]!, dueDate: null, dueTime: "14:30" }],
      notes: [],
    };
    const result = validateOpenTodoExport(withoutDueDate);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toContainEqual(
        expect.objectContaining({ path: "tasks[0].dueTime", code: "due_date_required" }),
      );
    }

    const { dueDate: _omitted, ...taskWithoutDate } = base.tasks[1]!;
    const omittedResult = validateOpenTodoExport({
      ...base,
      tasks: [{ ...taskWithoutDate, dueTime: "09:15" }],
      notes: [],
    });
    expect(omittedResult.ok).toBe(false);
    if (!omittedResult.ok) {
      expect(omittedResult.errors).toContainEqual(
        expect.objectContaining({ path: "tasks[0].dueTime", code: "due_date_required" }),
      );
    }
  });
});

describe("OpenTodo importer", () => {
  it("performs dry-run with zero DB mutations and accurate counts/warnings", async () => {
    const { db, app } = createTestDb();
    await registerUser(app, "owner@example.test", "Owner");
    await registerUser(app, "alice@example.test", "Alice");
    const before = snapshotTableCounts(db);

    const report = importOpenTodoBundle({
      db,
      bundle: makeSampleBundle(),
      ownerEmail: "owner@example.test",
      createWorkspace: true,
      dryRun: true,
      now: () => FIXED_NOW,
    });

    expect(report.dryRun).toBe(true);
    expect(report.workspaceCreated).toBe(true);
    expect(report.mappedMembers).toBe(2);
    expect(report.unmappedMembers).toBe(1);
    expect(report.membershipsAdded).toBe(1);
    expect(report.counts.projects).toEqual({ created: 2, skipped: 0 });
    expect(report.counts.columns).toEqual({ created: 6, skipped: 0 });
    expect(report.counts.tags).toEqual({ created: 2, skipped: 0 });
    expect(report.counts.tasks).toEqual({ created: 3, skipped: 0 });
    expect(report.counts.checklists).toEqual({ created: 1, skipped: 0 });
    expect(report.counts.checklistItems).toEqual({ created: 2, skipped: 0 });
    expect(report.counts.comments).toEqual({ created: 2, skipped: 0 });
    expect(report.counts.notes).toEqual({ created: 3, skipped: 0 });
    expect(report.warnings.some((w) => w.code === "member_unmapped")).toBe(true);
    expect(report.warnings.some((w) => w.code === "assignee_unmapped")).toBe(true);
    expect(report.warnings.some((w) => w.code === "author_unmapped")).toBe(true);

    expect(snapshotTableCounts(db)).toEqual(before);
  });

  it("imports bundle, serves REST, allocates PREFIX-(N+1), and survives rebuildAll", async () => {
    const { db, app } = createTestDb();
    const owner = await registerUser(app, "owner@example.test", "Owner");
    const alice = await registerUser(app, "alice@example.test", "Alice");

    const report = importOpenTodoBundle({
      db,
      bundle: makeSampleBundle(),
      ownerEmail: "owner@example.test",
      createWorkspace: true,
      dryRun: false,
      now: () => FIXED_NOW,
    });

    expect(report.dryRun).toBe(false);
    expect(report.workspaceCreated).toBe(true);
    const workspaceId = report.workspaceId;

    // Mapped user added to workspace as member
    const memberRow = db
      .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .get(workspaceId, alice.id) as { role: string } | undefined;
    expect(memberRow?.role).toBe("member");

    // Verify projects via REST
    const projRes = await app.request(
      `/api/workspaces/${workspaceId}/projects`,
      authGet(owner.token),
    );
    expect(projRes.status).toBe(200);
    const { projects } = (await projRes.json()) as { projects: ProjectDto[] };
    const core = projects.find((p) => p.prefix === "CORE");
    const ops = projects.find((p) => p.prefix === "OPS");
    expect(core).toBeDefined();
    expect(ops).toBeDefined();

    // Verify columns (custom for Core, default 3 for Ops)
    const coreColsRes = await app.request(
      `/api/projects/${core!.id}/columns`,
      authGet(owner.token),
    );
    const { columns: coreCols } = (await coreColsRes.json()) as { columns: ColumnDto[] };
    expect(coreCols.map((c) => c.name)).toEqual(["Backlog", "Doing", "Shipped"]);

    const opsColsRes = await app.request(`/api/projects/${ops!.id}/columns`, authGet(owner.token));
    const { columns: opsCols } = (await opsColsRes.json()) as { columns: ColumnDto[] };
    expect(opsCols.map((c) => c.name)).toEqual(["To do", "In progress", "Done"]);

    // Verify tags via REST
    const tagsRes = await app.request(`/api/workspaces/${workspaceId}/tags`, authGet(owner.token));
    const { tags } = (await tagsRes.json()) as { tags: TagDto[] };
    expect(tags.map((t) => t.name).sort()).toEqual(["Backend", "Urgent"]);

    // Verify tasks and topological human IDs via REST
    const coreTasksRes = await app.request(`/api/projects/${core!.id}/tasks`, authGet(owner.token));
    const { tasks: coreTasks } = (await coreTasksRes.json()) as { tasks: TaskDto[] };
    const parentTask = coreTasks.find((t) => t.title === "Parent task");
    const childTask = coreTasks.find((t) => t.title === "Subtask item");
    expect(parentTask?.humanId).toBe("CORE-1");
    expect(childTask?.humanId).toBe("CORE-2");
    expect(childTask?.parentId).toBe(parentTask?.id);
    expect(childTask?.assignees.sort()).toEqual([alice.id]);
    expect(childTask?.responsible).toBeNull();
    expect(childTask?.createdBy).toBe(owner.id);

    // Completed ops task landed in Done column
    const opsTasksRes = await app.request(`/api/projects/${ops!.id}/tasks`, authGet(owner.token));
    const { tasks: opsTasks } = (await opsTasksRes.json()) as { tasks: TaskDto[] };
    const opsDoneCol = opsCols.find((c) => c.isDoneColumn);
    expect(opsTasks[0]?.columnId).toBe(opsDoneCol?.id);

    // Fail-closed origin flags on imported tasks and assignees
    const originRow = db
      .prepare("SELECT due_email_origin_known, responsible_origin_known FROM tasks WHERE id = ?")
      .get(parentTask!.id) as { due_email_origin_known: number; responsible_origin_known: number };
    expect(originRow.due_email_origin_known).toBe(0);
    expect(originRow.responsible_origin_known).toBe(0);

    const assigneeOriginRow = db
      .prepare("SELECT origin_known FROM task_assignees WHERE task_id = ? AND user_id = ?")
      .get(childTask!.id, alice.id) as { origin_known: number };
    expect(assigneeOriginRow.origin_known).toBe(0);

    // Checklists via REST
    const clRes = await app.request(`/api/tasks/${childTask!.id}/checklists`, authGet(owner.token));
    const { checklists } = (await clRes.json()) as { checklists: ChecklistDto[] };
    expect(checklists).toHaveLength(1);
    expect(checklists[0]?.progress).toEqual({ completed: 1, total: 2 });

    // Comments and provenance
    const cmRes = await app.request(`/api/tasks/${childTask!.id}/comments`, authGet(owner.token));
    const { comments } = (await cmRes.json()) as { comments: CommentDto[] };
    expect(comments).toHaveLength(2);
    expect(comments.find((c) => c.body === "Fallback author comment")?.authorId).toBe(owner.id);
    const cmProjRows = db
      .prepare(
        "SELECT project_id, content_project_id, body_project_id, mentions_project_id " +
          "FROM comments WHERE task_id = ?",
      )
      .all(childTask!.id) as {
      project_id: string;
      content_project_id: string;
      body_project_id: string;
      mentions_project_id: string;
    }[];
    for (const row of cmProjRows) {
      expect(row.project_id).toBe(core!.id);
      expect(row.content_project_id).toBe(core!.id);
      expect(row.body_project_id).toBe(core!.id);
      expect(row.mentions_project_id).toBe(core!.id);
    }

    // Notes and wiki backlinks via REST
    const notesRes = await app.request(
      `/api/workspaces/${workspaceId}/notes`,
      authGet(owner.token),
    );
    const { notes } = (await notesRes.json()) as { notes: NoteDto[] };
    expect(notes).toHaveLength(3);
    const runbook = notes.find((n) => n.title === "Runbook");
    expect(runbook?.createdBy).toBe(owner.id);

    const taskBacklinksRes = await app.request(
      `/api/tasks/${parentTask!.id}/backlinks`,
      authGet(owner.token),
    );
    const { links: taskBacklinks } = (await taskBacklinksRes.json()) as { links: NoteLinkDto[] };
    expect(taskBacklinks).toHaveLength(1);

    const noteBacklinksRes = await app.request(
      `/api/notes/${runbook!.id}/backlinks`,
      authGet(owner.token),
    );
    const { links: noteBacklinks } = (await noteBacklinksRes.json()) as { links: NoteLinkDto[] };
    expect(noteBacklinks).toHaveLength(1);

    // Post-migration REST task creation allocates CORE-3 cleanly
    const newTaskRes = await app.request(
      `/api/projects/${core!.id}/tasks`,
      jsonPost({ title: "Post-migration task" }, owner.token),
    );
    expect(newTaskRes.status).toBe(201);
    const { task: createdTask } = (await newTaskRes.json()) as { task: TaskDto };
    expect(createdTask.humanId).toBe("CORE-3");

    // Verify yjs_documents checksums and SyncMaterializer.rebuildAll()
    const docRows = db
      .prepare("SELECT document_name, state, checksum FROM yjs_documents")
      .all() as { document_name: string; state: Uint8Array; checksum: string }[];
    expect(docRows.some((r) => r.document_name === `workspace:${workspaceId}`)).toBe(true);
    expect(docRows.some((r) => r.document_name === `project:${core!.id}`)).toBe(true);
    expect(docRows.some((r) => r.document_name === `task:${parentTask!.id}`)).toBe(true);
    expect(docRows.some((r) => r.document_name === `note:${runbook!.id}`)).toBe(true);
    for (const row of docRows) {
      expect(syncStateChecksum(new Uint8Array(row.state))).toBe(row.checksum);
    }

    const rebuildResult = new SyncMaterializer({ db, now: () => FIXED_NOW }).rebuildAll();
    expect(rebuildResult.skipped).toHaveLength(0);
    expect(rebuildResult.applied).toBe(docRows.length);

    const rebuiltOrigin = db
      .prepare("SELECT due_email_origin_known, responsible_origin_known FROM tasks WHERE id = ?")
      .get(parentTask!.id) as { due_email_origin_known: number; responsible_origin_known: number };
    expect(rebuiltOrigin.due_email_origin_known).toBe(0);
    expect(rebuiltOrigin.responsible_origin_known).toBe(0);
  });

  it("imports into an existing team workspace and is idempotent on re-run", async () => {
    const { db, app } = createTestDb();
    const owner = await registerUser(app, "owner@example.test", "Owner");
    await registerUser(app, "alice@example.test", "Alice");

    const wsRes = await app.request(
      "/api/workspaces",
      jsonPost({ name: "Existing Team" }, owner.token),
    );
    expect(wsRes.status).toBe(201);
    const { workspace } = (await wsRes.json()) as { workspace: { id: string } };

    // Pre-create tag with same name to verify reuse without conflict
    const tagRes = await app.request(
      `/api/workspaces/${workspace.id}/tags`,
      jsonPost({ name: "Backend", color: "#112233" }, owner.token),
    );
    expect(tagRes.status).toBe(201);

    const first = importOpenTodoBundle({
      db,
      bundle: makeSampleBundle(),
      ownerEmail: "owner@example.test",
      workspaceId: workspace.id,
      dryRun: false,
      now: () => FIXED_NOW,
    });
    expect(first.workspaceCreated).toBe(false);
    expect(first.counts.tags).toEqual({ created: 1, skipped: 1 });
    expect(first.warnings.some((w) => w.code === "tag_reused_by_name")).toBe(true);
    expect(first.counts.tasks).toEqual({ created: 3, skipped: 0 });

    const countsAfterFirst = snapshotTableCounts(db);

    const second = importOpenTodoBundle({
      db,
      bundle: makeSampleBundle(),
      ownerEmail: "owner@example.test",
      workspaceId: workspace.id,
      dryRun: false,
      now: () => FIXED_NOW,
    });
    expect(second.counts.projects).toEqual({ created: 0, skipped: 2 });
    expect(second.counts.columns).toEqual({ created: 0, skipped: 6 });
    expect(second.counts.tags).toEqual({ created: 0, skipped: 2 });
    expect(second.counts.tasks).toEqual({ created: 0, skipped: 3 });
    expect(second.counts.checklists).toEqual({ created: 0, skipped: 1 });
    expect(second.counts.checklistItems).toEqual({ created: 0, skipped: 2 });
    expect(second.counts.comments).toEqual({ created: 0, skipped: 2 });
    expect(second.counts.notes).toEqual({ created: 0, skipped: 3 });
    expect(snapshotTableCounts(db)).toEqual(countsAfterFirst);

    expect(deriveMigrationId(workspace.id, "task", "task-parent")).toBe(
      deriveMigrationId(workspace.id, "task", "task-parent"),
    );
  });

  it("rejects personal workspaces and unknown owners fail-closed", async () => {
    const { db, app } = createTestDb();
    const owner = await registerUser(app, "owner@example.test", "Owner");
    const before = snapshotTableCounts(db);

    try {
      importOpenTodoBundle({
        db,
        bundle: makeSampleBundle(),
        ownerEmail: "owner@example.test",
        workspaceId: owner.personalWorkspaceId,
        dryRun: false,
      });
      expect.unreachable("should reject personal workspace");
    } catch (error) {
      expect(error).toBeInstanceOf(OpenTodoMigrationError);
      expect((error as OpenTodoMigrationError).code).toBe("workspace_not_team");
    }

    try {
      importOpenTodoBundle({
        db,
        bundle: makeSampleBundle(),
        ownerEmail: "missing@example.test",
        createWorkspace: true,
        dryRun: false,
      });
      expect.unreachable("should reject unknown owner");
    } catch (error) {
      expect(error).toBeInstanceOf(OpenTodoMigrationError);
      expect((error as OpenTodoMigrationError).code).toBe("owner_not_found");
    }

    expect(snapshotTableCounts(db)).toEqual(before);
  });

  it("rolls back the entire transaction when an error occurs before commit", async () => {
    const { db, app } = createTestDb();
    await registerUser(app, "owner@example.test", "Owner");
    const before = snapshotTableCounts(db);

    expect(() =>
      importOpenTodoBundle({
        db,
        bundle: makeSampleBundle(),
        ownerEmail: "owner@example.test",
        createWorkspace: true,
        dryRun: false,
        onBeforeCommit: () => {
          throw new Error("simulated failure");
        },
      }),
    ).toThrow("simulated failure");

    expect(snapshotTableCounts(db)).toEqual(before);
  });

  it("reserves explicit prefixes before deriving null-prefix project prefixes", async () => {
    const { db, app } = createTestDb();
    await registerUser(app, "owner@example.test", "Owner");
    const bundle: OpenTodoExportBundle = {
      format: OPENTODO_EXPORT_FORMAT,
      version: OPENTODO_EXPORT_VERSION,
      workspace: { name: "Prefix Team", color: null, icon: null },
      members: [],
      tags: [],
      projects: [
        {
          externalId: "p-derived",
          name: "Core",
          prefix: null,
          description: null,
          color: null,
          icon: null,
          archivedAt: null,
          columns: [],
        },
        {
          externalId: "p-explicit",
          name: "Platform",
          prefix: "CORE",
          description: null,
          color: null,
          icon: null,
          archivedAt: null,
          columns: [],
        },
      ],
      tasks: [],
      notes: [],
    };

    const report = importOpenTodoBundle({
      db,
      bundle,
      ownerEmail: "owner@example.test",
      createWorkspace: true,
      dryRun: false,
      now: () => FIXED_NOW,
    });
    const rows = db
      .prepare("SELECT name, prefix FROM projects WHERE workspace_id = ? ORDER BY name ASC")
      .all(report.workspaceId) as { name: string; prefix: string }[];
    expect(rows).toEqual([
      { name: "Core", prefix: "CORE2" },
      { name: "Platform", prefix: "CORE" },
    ]);
  });
});

describe("OpenTodo CLI", () => {
  it("defaults to --dry-run and enforces flag constraints", () => {
    const dryDefault = parseOpenTodoCliArgs([
      "--input",
      "bundle.json",
      "--owner-email",
      "owner@example.test",
      "--create-workspace",
    ]);
    expect(dryDefault.dryRun).toBe(true);
    expect(dryDefault.apply).toBe(false);

    const applyArgs = parseOpenTodoCliArgs([
      "--input=bundle.json",
      "--owner-email=owner@example.test",
      "--workspace-id=ws-1",
      "--apply",
      "--json",
    ]);
    expect(applyArgs.dryRun).toBe(false);
    expect(applyArgs.apply).toBe(true);
    expect(applyArgs.json).toBe(true);

    expect(() =>
      parseOpenTodoCliArgs([
        "--input",
        "bundle.json",
        "--owner-email",
        "owner@example.test",
        "--create-workspace",
        "--dry-run",
        "--apply",
      ]),
    ).toThrow();

    expect(() =>
      parseOpenTodoCliArgs([
        "--input",
        "bundle.json",
        "--owner-email",
        "owner@example.test",
        "--workspace-id",
        "ws-1",
        "--create-workspace",
      ]),
    ).toThrow();

    const helpArgs = parseOpenTodoCliArgs(["--help"]);
    expect(helpArgs.help).toBe(true);
  });

  it("runs dry-run safely and applies with JSON output on a temp database", async () => {
    const { dir, dbPath, db, app } = createTestDb();
    await registerUser(app, "owner@example.test", "Owner");
    await registerUser(app, "alice@example.test", "Alice");

    const bundlePath = join(dir, "export.json");
    writeFileSync(bundlePath, JSON.stringify(makeSampleBundle()), "utf8");

    const before = snapshotTableCounts(db);
    const dryResult = runOpenTodoCli(
      [
        "--input",
        bundlePath,
        "--owner-email",
        "owner@example.test",
        "--create-workspace",
        "--db",
        dbPath,
        "--json",
      ],
      { now: () => FIXED_NOW },
    );
    expect(dryResult.ok).toBe(true);
    expect(dryResult.exitCode).toBe(0);
    const dryJson = JSON.parse(dryResult.output) as {
      dryRun: boolean;
      counts: { tasks: { created: number } };
    };
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.counts.tasks.created).toBe(3);
    expect(snapshotTableCounts(db)).toEqual(before);

    const applyResult = runOpenTodoCli(
      [
        "--input",
        bundlePath,
        "--owner-email",
        "owner@example.test",
        "--create-workspace",
        "--db",
        dbPath,
        "--apply",
        "--json",
      ],
      { now: () => FIXED_NOW },
    );
    expect(applyResult.ok).toBe(true);
    expect(applyResult.exitCode).toBe(0);
    const applyJson = JSON.parse(applyResult.output) as { dryRun: boolean; workspaceId: string };
    expect(applyJson.dryRun).toBe(false);
    expect(applyJson.workspaceId.length).toBeGreaterThan(0);

    const after = snapshotTableCounts(db);
    expect(after.tasks).toBe(3);
    expect(after.notes).toBe(3);
  });
});
