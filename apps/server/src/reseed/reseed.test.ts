import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  MCP_TOKEN_PREFIX,
  validateTeamReseedAuditListResponse,
  validateTeamReseedResponse,
  type TeamReseedAuditListResponse,
  type TeamReseedDocument,
  type TeamReseedResponse,
} from "@kanset/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createApp } from "../app";
import { hashToken } from "../auth/crypto";
import { openDatabase, runMigrations } from "../db";
import type { Mailer, NotificationEmailMessage } from "../notifications";
import type { SyncAccessRevoker } from "../sync/registry";

const tempDirs: string[] = [];
const openDbs: DatabaseSync[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const createRevokerSpy = (): SyncAccessRevoker & {
  revokeWorkspace: ReturnType<typeof vi.fn<SyncAccessRevoker["revokeWorkspace"]>>;
} => ({
  revokeWorkspace: vi.fn<SyncAccessRevoker["revokeWorkspace"]>(),
  revokeUserInWorkspace: vi.fn<SyncAccessRevoker["revokeUserInWorkspace"]>(),
  revokeProject: vi.fn<SyncAccessRevoker["revokeProject"]>(),
  revokeUserInProject: vi.fn<SyncAccessRevoker["revokeUserInProject"]>(),
  revokeTask: vi.fn<SyncAccessRevoker["revokeTask"]>(),
  revokeUserOnTask: vi.fn<SyncAccessRevoker["revokeUserOnTask"]>(),
  revokeNote: vi.fn<SyncAccessRevoker["revokeNote"]>(),
  revokeView: vi.fn<SyncAccessRevoker["revokeView"]>(),
  revokeUser: vi.fn<SyncAccessRevoker["revokeUser"]>(),
  revokeSession: vi.fn<SyncAccessRevoker["revokeSession"]>(),
});

const createMailerSpy = (): Mailer & { sent: NotificationEmailMessage[] } => {
  const sent: NotificationEmailMessage[] = [];
  return {
    enabled: true,
    sent,
    async send(message) {
      sent.push(message);
    },
  };
};

interface TestEnv {
  readonly dir: string;
  readonly db: DatabaseSync;
  readonly revoker: SyncAccessRevoker & {
    revokeWorkspace: ReturnType<typeof vi.fn<SyncAccessRevoker["revokeWorkspace"]>>;
  };
  readonly mailer: Mailer & { sent: NotificationEmailMessage[] };
  readonly app: ReturnType<typeof createApp>;
  readonly setNow: (iso: string) => void;
}

const createTestEnv = (options: { maxBodyBytes?: number } = {}): TestEnv => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-reseed-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "kanset.db"));
  openDbs.push(db);
  runMigrations(db);
  const revoker = createRevokerSpy();
  const mailer = createMailerSpy();
  let currentTime = new Date("2026-06-01T10:00:00.000Z");
  const app = createApp({
    db,
    now: () => currentTime,
    secureCookies: false,
    syncAccessRevoker: revoker,
    mailer,
    wallpapersDir: join(dir, "wallpapers"),
    reseedMaxBodyBytes: options.maxBodyBytes,
  });
  return {
    dir,
    db,
    revoker,
    mailer,
    app,
    setNow: (iso: string) => {
      currentTime = new Date(iso);
    },
  };
};

const encodeDoc = (doc: Y.Doc): string => {
  try {
    return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
  } finally {
    doc.destroy();
  }
};

const buildWorkspaceDoc = (workspaceId: string, name: string): TeamReseedDocument => {
  const doc = new Y.Doc();
  const meta = doc.getMap("meta");
  meta.set("id", workspaceId);
  meta.set("name", name);
  meta.set("color", "#225588");
  return { docName: `workspace:${workspaceId}`, update: encodeDoc(doc) };
};

const buildProjectDoc = (options: {
  id: string;
  workspaceId?: string;
  name: string;
  prefix: string;
  columns?: Array<{ id: string; name: string; position: number; isDoneColumn?: boolean }>;
}): TeamReseedDocument => {
  const doc = new Y.Doc();
  const meta = doc.getMap("meta");
  meta.set("id", options.id);
  if (options.workspaceId !== undefined) {
    meta.set("workspaceId", options.workspaceId);
  }
  meta.set("name", options.name);
  meta.set("prefix", options.prefix);
  if (options.columns && options.columns.length > 0) {
    const cols = doc.getArray("columns");
    for (const col of options.columns) {
      const entry = new Y.Map<unknown>();
      entry.set("id", col.id);
      entry.set("name", col.name);
      entry.set("position", col.position);
      entry.set("isDoneColumn", col.isDoneColumn ?? false);
      cols.push([entry]);
    }
  }
  return { docName: `project:${options.id}`, update: encodeDoc(doc) };
};

const buildTaskDoc = (options: {
  id: string;
  workspaceId?: string;
  projectId: string;
  humanId: string;
  title: string;
  description?: string;
  columnId?: string;
  dueDate?: string;
  createdBy: string;
  responsibleUserId?: string;
  parentId?: string;
  assignees?: string[];
  checklists?: Array<{
    id: string;
    title: string;
    items: Array<{ id: string; title: string; done: boolean }>;
  }>;
  comments?: Array<{
    id: string;
    authorId: string;
    body: string;
    mentions?: string[];
    createdAt?: string;
  }>;
  serverOrigin?: Record<string, unknown>;
}): TeamReseedDocument => {
  const doc = new Y.Doc();
  const fields = doc.getMap("fields");
  fields.set("id", options.id);
  if (options.workspaceId !== undefined) {
    fields.set("workspaceId", options.workspaceId);
  }
  fields.set("projectId", options.projectId);
  fields.set("humanId", options.humanId);
  fields.set("title", options.title);
  fields.set("description", options.description ?? "");
  if (options.columnId !== undefined) {
    fields.set("columnId", options.columnId);
  }
  if (options.dueDate !== undefined) {
    fields.set("dueDate", options.dueDate);
  }
  fields.set("createdBy", options.createdBy);
  if (options.responsibleUserId !== undefined) {
    fields.set("responsibleUserId", options.responsibleUserId);
  }
  if (options.parentId !== undefined) {
    fields.set("parentId", options.parentId);
  }
  if (options.assignees) {
    doc.getArray("assignees").push(options.assignees);
  }
  if (options.checklists) {
    const checklists = doc.getArray("checklists");
    for (let i = 0; i < options.checklists.length; i += 1) {
      const cl = options.checklists[i]!;
      const clMap = new Y.Map<unknown>();
      clMap.set("id", cl.id);
      clMap.set("title", cl.title);
      clMap.set("position", i);
      const items = new Y.Array<unknown>();
      for (let j = 0; j < cl.items.length; j += 1) {
        const item = cl.items[j]!;
        const itemMap = new Y.Map<unknown>();
        itemMap.set("id", item.id);
        itemMap.set("title", item.title);
        itemMap.set("done", item.done);
        itemMap.set("position", j);
        items.push([itemMap]);
      }
      clMap.set("items", items);
      checklists.push([clMap]);
    }
  }
  if (options.comments) {
    const comments = doc.getArray("comments");
    for (const comment of options.comments) {
      const cMap = new Y.Map<unknown>();
      cMap.set("id", comment.id);
      cMap.set("authorId", comment.authorId);
      cMap.set("body", comment.body);
      cMap.set("mentions", comment.mentions ?? []);
      cMap.set("createdAt", comment.createdAt ?? "2026-06-01T09:00:00.000Z");
      comments.push([cMap]);
    }
  }
  if (options.serverOrigin) {
    const origin = doc.getMap("serverOrigin");
    for (const [key, value] of Object.entries(options.serverOrigin)) {
      origin.set(key, value);
    }
  }
  return { docName: `task:${options.id}`, update: encodeDoc(doc) };
};

const buildNoteDoc = (options: {
  id: string;
  workspaceId?: string;
  projectId: string | null;
  title: string;
  body: string;
  createdBy: string;
}): TeamReseedDocument => {
  const doc = new Y.Doc();
  const meta = doc.getMap("meta");
  meta.set("id", options.id);
  if (options.workspaceId !== undefined) {
    meta.set("workspaceId", options.workspaceId);
  }
  meta.set("projectId", options.projectId);
  meta.set("title", options.title);
  meta.set("createdBy", options.createdBy);
  doc.getText("body").insert(0, options.body);
  return { docName: `note:${options.id}`, update: encodeDoc(doc) };
};

const buildViewDoc = (options: {
  id: string;
  workspaceId?: string;
  name: string;
  kind?: "board" | "table" | "calendar";
  scopeKind?: "project" | "selected_projects" | "workspace";
  scopeProjectIds?: string[];
  createdBy: string;
}): TeamReseedDocument => {
  const doc = new Y.Doc();
  const meta = doc.getMap("meta");
  meta.set("id", options.id);
  if (options.workspaceId !== undefined) {
    meta.set("workspaceId", options.workspaceId);
  }
  meta.set("name", options.name);
  meta.set("kind", options.kind ?? "board");
  meta.set("scopeKind", options.scopeKind ?? "workspace");
  meta.set("scopeProjectIds", options.scopeProjectIds ?? []);
  meta.set("createdBy", options.createdBy);
  return { docName: `view:${options.id}`, update: encodeDoc(doc) };
};

const registerUser = async (
  app: ReturnType<typeof createApp>,
  email: string,
  displayName: string,
): Promise<{ userId: string; token: string; personalWorkspaceId: string }> => {
  const res = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "correct-horse-battery-staple", displayName }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    user: { id: string };
    token: string;
    personalWorkspace?: { id: string };
    workspace?: { id: string };
  };
  const wsRes = await app.request("/api/workspaces", {
    headers: { authorization: `Bearer ${body.token}` },
  });
  expect(wsRes.status).toBe(200);
  const wsBody = (await wsRes.json()) as {
    workspaces: Array<{ id: string; kind: string }>;
  };
  const personal = wsBody.workspaces.find((ws) => ws.kind === "personal");
  expect(personal).toBeDefined();
  return {
    userId: body.user.id,
    token: body.token,
    personalWorkspaceId: personal!.id,
  };
};

const createTeamWorkspace = async (
  app: ReturnType<typeof createApp>,
  token: string,
  name: string,
): Promise<string> => {
  const res = await app.request("/api/workspaces", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ name }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { workspace: { id: string } };
  return body.workspace.id;
};

const addTeamMember = (
  db: DatabaseSync,
  workspaceId: string,
  userId: string,
  role: "admin" | "member",
): void => {
  db.prepare("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)").run(
    workspaceId,
    userId,
    role,
  );
};

const postReseed = async (
  app: ReturnType<typeof createApp>,
  token: string,
  workspaceId: string,
  payload: Record<string, unknown>,
): Promise<Response> =>
  app.request(`/api/workspaces/${workspaceId}/reseed`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

const getRow = <T>(db: DatabaseSync, sql: string, ...params: (string | number | null)[]): T =>
  db.prepare(sql).get(...params) as unknown as T;

const count = (db: DatabaseSync, sql: string, ...params: (string | number | null)[]): number =>
  Number(getRow<{ count: number }>(db, sql, ...params).count);

describe("team workspace client re-seed", () => {
  it("restores workspace, projects, columns, tasks, checklists, comments, notes, and views on a fresh server", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const member = await registerUser(env.app, "member@example.com", "Member");
    const wsId = await createTeamWorkspace(env.app, owner.token, "Old Team");
    addTeamMember(env.db, wsId, member.userId, "member");

    const documents: TeamReseedDocument[] = [
      buildViewDoc({
        id: "v-restored",
        workspaceId: wsId,
        name: "Sprint Board",
        kind: "board",
        scopeKind: "selected_projects",
        scopeProjectIds: ["p-restored"],
        createdBy: owner.userId,
      }),
      buildNoteDoc({
        id: "n-restored",
        workspaceId: wsId,
        projectId: "p-restored",
        title: "Runbook",
        body: "See [[KAN-5]] for context.",
        createdBy: owner.userId,
      }),
      buildTaskDoc({
        id: "t-child",
        workspaceId: wsId,
        projectId: "p-restored",
        humanId: "KAN-6",
        title: "Child task",
        columnId: "c-todo",
        createdBy: owner.userId,
        parentId: "t-parent",
      }),
      buildTaskDoc({
        id: "t-parent",
        workspaceId: wsId,
        projectId: "p-restored",
        humanId: "KAN-5",
        title: "Parent task",
        description: "Recovered description",
        columnId: "c-todo",
        dueDate: "2026-06-15",
        createdBy: owner.userId,
        responsibleUserId: member.userId,
        assignees: [member.userId],
        checklists: [
          {
            id: "cl-1",
            title: "Checklist",
            items: [{ id: "ci-1", title: "Verify backup", done: true }],
          },
        ],
        comments: [
          {
            id: "cm-1",
            authorId: owner.userId,
            body: "Restored comment",
            mentions: [member.userId],
          },
        ],
      }),
      buildProjectDoc({
        id: "p-restored",
        workspaceId: wsId,
        name: "Core",
        prefix: "KAN",
        columns: [
          { id: "c-todo", name: "To Do", position: 0 },
          { id: "c-done", name: "Done", position: 1, isDoneColumn: true },
        ],
      }),
      buildWorkspaceDoc(wsId, "Restored Team"),
    ];

    const res = await postReseed(env.app, owner.token, wsId, {
      workspaceId: wsId,
      confirm: true,
      reason: "Disaster recovery from client",
      idempotencyKey: "reseed-fresh-1",
      documents,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as TeamReseedResponse;
    expect(validateTeamReseedResponse(json).ok).toBe(true);
    expect(json.operation.documentCount).toBe(documents.length);
    expect(json.operation.outcome).toBe("completed");
    expect("reason" in json.operation).toBe(false);
    expect(env.revoker.revokeWorkspace).toHaveBeenCalledTimes(1);
    expect(env.revoker.revokeWorkspace).toHaveBeenCalledWith(wsId);
    expect(env.mailer.sent).toEqual([]);

    const wsRes = await env.app.request(`/api/workspaces/${wsId}`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(wsRes.status).toBe(200);
    expect(((await wsRes.json()) as { workspace: { name: string } }).workspace.name).toBe(
      "Restored Team",
    );

    const projectsRes = await env.app.request(`/api/workspaces/${wsId}/projects`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(projectsRes.status).toBe(200);
    const projects = (await projectsRes.json()) as {
      projects: Array<{ id: string; name: string }>;
    };
    expect(projects.projects.map((p) => p.id)).toEqual(["p-restored"]);

    const colsRes = await env.app.request("/api/projects/p-restored/columns", {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(colsRes.status).toBe(200);
    const cols = (await colsRes.json()) as { columns: Array<{ id: string; name: string }> };
    expect(cols.columns.map((c) => c.id)).toEqual(["c-todo", "c-done"]);

    const taskRes = await env.app.request("/api/tasks/t-parent", {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(taskRes.status).toBe(200);
    const taskJson = (await taskRes.json()) as { task: { title: string; humanId: string } };
    expect(taskJson.task.title).toBe("Parent task");
    expect(taskJson.task.humanId).toBe("KAN-5");

    const childRes = await env.app.request("/api/tasks/t-child", {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(childRes.status).toBe(200);
    expect(((await childRes.json()) as { task: { parentId: string | null } }).task.parentId).toBe(
      "t-parent",
    );

    const checklistsRes = await env.app.request("/api/tasks/t-parent/checklists", {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(checklistsRes.status).toBe(200);
    const checklists = (await checklistsRes.json()) as {
      checklists: Array<{ id: string; title: string }>;
    };
    expect(checklists.checklists.map((cl) => cl.id)).toEqual(["cl-1"]);

    const commentsRes = await env.app.request("/api/tasks/t-parent/comments", {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(commentsRes.status).toBe(200);
    const comments = (await commentsRes.json()) as {
      comments: Array<{ id: string; body: string }>;
    };
    expect(comments.comments.map((cm) => cm.body)).toEqual(["Restored comment"]);

    const notesRes = await env.app.request(`/api/workspaces/${wsId}/notes`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(notesRes.status).toBe(200);
    const notes = (await notesRes.json()) as { notes: Array<{ id: string; title: string }> };
    expect(notes.notes.map((n) => n.id)).toEqual(["n-restored"]);

    const viewsRes = await env.app.request(`/api/workspaces/${wsId}/views`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(viewsRes.status).toBe(200);
    const views = (await viewsRes.json()) as { views: Array<{ id: string; name: string }> };
    expect(views.views.map((v) => v.id)).toEqual(["v-restored"]);
  });

  it("overwrites older server state with newer client edits and keeps project_task_counters continuous", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const wsId = await createTeamWorkspace(env.app, owner.token, "Backup Team");

    const createProject = await env.app.request(`/api/workspaces/${wsId}/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: "App", prefix: "APP" }),
    });
    expect(createProject.status).toBe(201);
    const projectId = ((await createProject.json()) as { project: { id: string } }).project.id;

    const createTask = await env.app.request(`/api/projects/${projectId}/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ title: "Older server title" }),
    });
    expect(createTask.status).toBe(201);
    const firstTask = ((await createTask.json()) as { task: { id: string; humanId: string } }).task;
    expect(firstTask.humanId).toBe("APP-1");

    const res = await postReseed(env.app, owner.token, wsId, {
      workspaceId: wsId,
      confirm: true,
      reason: "Client ahead of restored backup",
      idempotencyKey: "reseed-overwrite-1",
      documents: [
        buildWorkspaceDoc(wsId, "Backup Team Updated"),
        buildProjectDoc({ id: projectId, workspaceId: wsId, name: "App v2", prefix: "APP" }),
        buildTaskDoc({
          id: firstTask.id,
          workspaceId: wsId,
          projectId,
          humanId: "APP-1",
          title: "Newer client title",
          createdBy: owner.userId,
        }),
        buildTaskDoc({
          id: "t-newer-7",
          workspaceId: wsId,
          projectId,
          humanId: "APP-7",
          title: "Task seven from client",
          createdBy: owner.userId,
        }),
      ],
    });
    expect(res.status).toBe(200);

    const updatedTask = await env.app.request(`/api/tasks/${firstTask.id}`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(((await updatedTask.json()) as { task: { title: string } }).task.title).toBe(
      "Newer client title",
    );

    const counterRow = getRow<{ last_number: number }>(
      env.db,
      "SELECT last_number FROM project_task_counters WHERE project_id = ?",
      projectId,
    );
    expect(counterRow.last_number).toBe(7);

    const nextTaskRes = await env.app.request(`/api/projects/${projectId}/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ title: "After reseed" }),
    });
    expect(nextTaskRes.status).toBe(201);
    expect(((await nextTaskRes.json()) as { task: { humanId: string } }).task.humanId).toBe(
      "APP-8",
    );
  });

  it("strips forged serverOrigin and forces fail-closed provenance on insert and update", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const member = await registerUser(env.app, "member@example.com", "Member");
    const wsId = await createTeamWorkspace(env.app, owner.token, "Origin Team");
    addTeamMember(env.db, wsId, member.userId, "member");

    const createProject = await env.app.request(`/api/workspaces/${wsId}/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: "Sec", prefix: "SEC" }),
    });
    const projectId = ((await createProject.json()) as { project: { id: string } }).project.id;

    const createTask = await env.app.request(`/api/projects/${projectId}/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({
        title: "Existing task",
        dueDate: "2026-06-10",
        responsibleUserId: member.userId,
        assigneeIds: [member.userId],
      }),
    });
    const existingTaskId = ((await createTask.json()) as { task: { id: string } }).task.id;

    const createComment = await env.app.request(`/api/tasks/${existingTaskId}/comments`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ body: "Existing proven comment" }),
    });
    const existingCommentId = ((await createComment.json()) as { comment: { id: string } }).comment
      .id;

    const res = await postReseed(env.app, owner.token, wsId, {
      workspaceId: wsId,
      confirm: true,
      reason: "Attempt forged provenance",
      idempotencyKey: "reseed-forged-origin-1",
      documents: [
        buildWorkspaceDoc(wsId, "Origin Team"),
        buildProjectDoc({ id: projectId, workspaceId: wsId, name: "Sec", prefix: "SEC" }),
        buildTaskDoc({
          id: existingTaskId,
          workspaceId: wsId,
          projectId,
          humanId: "SEC-1",
          title: "Existing task",
          dueDate: "2026-06-10",
          createdBy: owner.userId,
          responsibleUserId: member.userId,
          assignees: [member.userId],
          comments: [
            {
              id: existingCommentId,
              authorId: owner.userId,
              body: "Existing proven comment",
              mentions: [],
            },
          ],
          serverOrigin: {
            notificationOriginsVersion: 1,
            dueEmailOrigin: "user",
            responsibleOrigin: "user",
            assigneeOrigins: { [member.userId]: "user" },
            commentOriginsVersion: 2,
            commentOrigins: {
              [existingCommentId]: {
                projectId,
                bodyProjectId: projectId,
                mentionsProjectId: projectId,
              },
            },
          },
        }),
        buildTaskDoc({
          id: "t-forged-new",
          workspaceId: wsId,
          projectId,
          humanId: "SEC-2",
          title: "Forged new task",
          dueDate: "2026-06-12",
          createdBy: owner.userId,
          responsibleUserId: member.userId,
          assignees: [member.userId],
          comments: [
            {
              id: "cm-forged-new",
              authorId: owner.userId,
              body: "Forged provenance comment",
              mentions: [member.userId],
            },
          ],
          serverOrigin: {
            notificationOriginsVersion: 1,
            dueEmailOrigin: "user",
            responsibleOrigin: "user",
            assigneeOrigins: { [member.userId]: "user" },
            commentOriginsVersion: 2,
            commentOrigins: {
              "cm-forged-new": {
                projectId,
                bodyProjectId: projectId,
                mentionsProjectId: projectId,
              },
            },
          },
        }),
      ],
    });
    expect(res.status).toBe(200);
    expect(env.mailer.sent).toEqual([]);

    for (const taskId of [existingTaskId, "t-forged-new"]) {
      const taskOrigin = getRow<{
        due_email_origin_known: number;
        responsible_origin_known: number;
      }>(
        env.db,
        "SELECT due_email_origin_known, responsible_origin_known FROM tasks WHERE id = ?",
        taskId,
      );
      expect(taskOrigin.due_email_origin_known).toBe(0);
      expect(taskOrigin.responsible_origin_known).toBe(0);

      const assigneeOrigin = getRow<{ origin_known: number }>(
        env.db,
        "SELECT origin_known FROM task_assignees WHERE task_id = ? AND user_id = ?",
        taskId,
        member.userId,
      );
      expect(assigneeOrigin.origin_known).toBe(0);

      const docRow = getRow<{ state: Uint8Array }>(
        env.db,
        "SELECT state FROM yjs_documents WHERE document_name = ?",
        `task:${taskId}`,
      );
      const decoded = new Y.Doc();
      try {
        Y.applyUpdate(decoded, new Uint8Array(docRow.state));
        expect(decoded.share.has("serverOrigin")).toBe(false);
      } finally {
        decoded.destroy();
      }
    }

    for (const commentId of [existingCommentId, "cm-forged-new"]) {
      const row = getRow<{
        project_id: string | null;
        content_project_id: string | null;
        body_project_id: string | null;
        mentions_project_id: string | null;
      }>(
        env.db,
        "SELECT project_id, content_project_id, body_project_id, mentions_project_id " +
          "FROM comments WHERE id = ?",
        commentId,
      );
      expect(row).toEqual({
        project_id: null,
        content_project_id: null,
        body_project_id: null,
        mentions_project_id: null,
      });
    }
  });

  it("handles exact idempotent replays and rejects conflicting payload reuse with 409", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const wsId = await createTeamWorkspace(env.app, owner.token, "Idem Team");

    const payload = {
      workspaceId: wsId,
      confirm: true,
      reason: "Initial reseed",
      idempotencyKey: "idem-key-1",
      documents: [buildWorkspaceDoc(wsId, "Idem Team Renamed")],
    };

    const first = await postReseed(env.app, owner.token, wsId, payload);
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as TeamReseedResponse;

    const replay = await postReseed(env.app, owner.token, wsId, payload);
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as TeamReseedResponse;
    expect(replayJson.operation.operationId).toBe(firstJson.operation.operationId);
    expect(count(env.db, "SELECT COUNT(*) AS count FROM reseed_operations")).toBe(1);
    expect(env.revoker.revokeWorkspace).toHaveBeenCalledTimes(1);

    const conflict = await postReseed(env.app, owner.token, wsId, {
      ...payload,
      documents: [buildWorkspaceDoc(wsId, "Different Name")],
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "reseed_idempotency_conflict" });
    expect(count(env.db, "SELECT COUNT(*) AS count FROM reseed_operations")).toBe(1);
  });

  it("enforces auth, workspace privacy gates, body size limit, and MCP token rejection", async () => {
    const env = createTestEnv({ maxBodyBytes: 512 });
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const admin = await registerUser(env.app, "admin@example.com", "Admin");
    const member = await registerUser(env.app, "member@example.com", "Member");
    const outsider = await registerUser(env.app, "outsider@example.com", "Outsider");
    const wsId = await createTeamWorkspace(env.app, owner.token, "Private Team");
    addTeamMember(env.db, wsId, admin.userId, "admin");
    addTeamMember(env.db, wsId, member.userId, "member");

    const mcpTokenPlain = `${MCP_TOKEN_PREFIX}reseed_blocked_token`;
    env.db
      .prepare(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope) " +
          "VALUES ('tok-1', ?, 'MCP', ?, 'agent')",
      )
      .run(owner.userId, hashToken(mcpTokenPlain));

    const validPayload = {
      workspaceId: wsId,
      confirm: true,
      reason: "Check gates",
      idempotencyKey: "gate-1",
      documents: [buildWorkspaceDoc(wsId, "Changed")],
    };

    const mcpPost = await postReseed(env.app, mcpTokenPlain, wsId, validPayload);
    expect(mcpPost.status).toBe(401);
    const mcpAudit = await env.app.request(`/api/workspaces/${wsId}/reseed/audit`, {
      headers: { authorization: `Bearer ${mcpTokenPlain}` },
    });
    expect(mcpAudit.status).toBe(401);

    const adminPost = await postReseed(env.app, admin.token, wsId, validPayload);
    expect(adminPost.status).toBe(403);
    expect(await adminPost.json()).toEqual({ error: "forbidden" });

    const memberPost = await postReseed(env.app, member.token, wsId, validPayload);
    expect(memberPost.status).toBe(403);

    const outsiderPost = await postReseed(env.app, outsider.token, wsId, validPayload);
    expect(outsiderPost.status).toBe(404);
    expect(await outsiderPost.json()).toEqual({ error: "workspace_not_found" });

    const personalOwnerPost = await postReseed(env.app, owner.token, owner.personalWorkspaceId, {
      ...validPayload,
      workspaceId: owner.personalWorkspaceId,
      documents: [buildWorkspaceDoc(owner.personalWorkspaceId, "Personal")],
    });
    expect(personalOwnerPost.status).toBe(400);
    expect(await personalOwnerPost.json()).toEqual({ error: "workspace_not_team" });

    const personalOutsiderPost = await postReseed(
      env.app,
      outsider.token,
      owner.personalWorkspaceId,
      {
        ...validPayload,
        workspaceId: owner.personalWorkspaceId,
        documents: [buildWorkspaceDoc(owner.personalWorkspaceId, "Personal")],
      },
    );
    expect(personalOutsiderPost.status).toBe(404);
    expect(await personalOutsiderPost.json()).toEqual({ error: "workspace_not_found" });

    const oversized = await postReseed(env.app, owner.token, wsId, {
      ...validPayload,
      reason: "x".repeat(400),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: "payload_too_large" });

    expect(
      (
        await env.app.request(`/api/workspaces/${wsId}/reseed/audit`, {
          headers: { authorization: `Bearer ${admin.token}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await env.app.request(`/api/workspaces/${wsId}/reseed/audit`, {
          headers: { authorization: `Bearer ${outsider.token}` },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await env.app.request(`/api/workspaces/${owner.personalWorkspaceId}/reseed/audit`, {
          headers: { authorization: `Bearer ${owner.token}` },
        })
      ).status,
    ).toBe(400);
  });

  it("rejects cross-workspace ID hijacks and corrupt Yjs updates atomically with zero DB changes", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const wsA = await createTeamWorkspace(env.app, owner.token, "Workspace A");
    const wsB = await createTeamWorkspace(env.app, owner.token, "Workspace B");

    const projBRes = await env.app.request(`/api/workspaces/${wsB}/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ name: "Secret B", prefix: "SECB" }),
    });
    const projBId = ((await projBRes.json()) as { project: { id: string } }).project.id;

    const taskBRes = await env.app.request(`/api/projects/${projBId}/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ title: "Task in B" }),
    });
    const taskBId = ((await taskBRes.json()) as { task: { id: string } }).task.id;

    const noteBRes = await env.app.request(`/api/projects/${projBId}/notes`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({ title: "Note in B", body: "Secret" }),
    });
    expect(noteBRes.status).toBe(201);
    const noteBId = ((await noteBRes.json()) as { note: { id: string } }).note.id;

    const viewBRes = await env.app.request(`/api/workspaces/${wsB}/views`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${owner.token}`,
      },
      body: JSON.stringify({
        name: "View in B",
        kind: "board",
        scopeKind: "workspace",
        scopeProjectIds: [],
      }),
    });
    const viewBId = ((await viewBRes.json()) as { view: { id: string } }).view.id;

    const hijackAttempts: Array<{ key: string; doc: TeamReseedDocument }> = [
      {
        key: "hijack-project",
        doc: buildProjectDoc({ id: projBId, workspaceId: wsA, name: "Hijacked", prefix: "SECB" }),
      },
      {
        key: "hijack-task",
        doc: buildTaskDoc({
          id: taskBId,
          workspaceId: wsA,
          projectId: projBId,
          humanId: "SECB-1",
          title: "Hijacked",
          createdBy: owner.userId,
        }),
      },
      {
        key: "hijack-note",
        doc: buildNoteDoc({
          id: noteBId,
          workspaceId: wsA,
          projectId: null,
          title: "Hijacked",
          body: "X",
          createdBy: owner.userId,
        }),
      },
      {
        key: "hijack-view",
        doc: buildViewDoc({
          id: viewBId,
          workspaceId: wsA,
          name: "Hijacked",
          createdBy: owner.userId,
        }),
      },
    ];

    for (const attempt of hijackAttempts) {
      const res = await postReseed(env.app, owner.token, wsA, {
        workspaceId: wsA,
        confirm: true,
        reason: "Cross-workspace attempt",
        idempotencyKey: attempt.key,
        documents: [buildWorkspaceDoc(wsA, "Should Not Apply"), attempt.doc],
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "reseed_cross_workspace_conflict" });
    }

    const corruptRes = await postReseed(env.app, owner.token, wsA, {
      workspaceId: wsA,
      confirm: true,
      reason: "Corrupt Yjs binary",
      idempotencyKey: "corrupt-1",
      documents: [
        buildWorkspaceDoc(wsA, "Should Not Apply"),
        {
          docName: "project:p-corrupt",
          update: Buffer.from([0xff, 0xfe, 0xfd]).toString("base64"),
        },
      ],
    });
    expect(corruptRes.status).toBe(400);
    expect(await corruptRes.json()).toEqual({ error: "reseed_invalid_yjs_update" });

    expect(
      getRow<{ name: string }>(env.db, "SELECT name FROM workspaces WHERE id = ?", wsA).name,
    ).toBe("Workspace A");
    expect(
      getRow<{ workspace_id: string }>(
        env.db,
        "SELECT workspace_id FROM saved_views WHERE id = ?",
        viewBId,
      ).workspace_id,
    ).toBe(wsB);
    expect(count(env.db, "SELECT COUNT(*) AS count FROM reseed_operations")).toBe(0);
    expect(env.revoker.revokeWorkspace).not.toHaveBeenCalled();
  });

  it("lists reseed audit entries newest first with bounded limit and offset", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "owner@example.com", "Owner");
    const wsId = await createTeamWorkspace(env.app, owner.token, "Audit Team");

    env.setNow("2026-06-01T10:00:00.000Z");
    const first = await postReseed(env.app, owner.token, wsId, {
      workspaceId: wsId,
      confirm: true,
      reason: "First",
      idempotencyKey: "audit-1",
      documents: [buildWorkspaceDoc(wsId, "Audit Team 1")],
    });
    expect(first.status).toBe(200);

    env.setNow("2026-06-01T11:00:00.000Z");
    const second = await postReseed(env.app, owner.token, wsId, {
      workspaceId: wsId,
      confirm: true,
      reason: "Second",
      idempotencyKey: "audit-2",
      documents: [buildWorkspaceDoc(wsId, "Audit Team 2")],
    });
    expect(second.status).toBe(200);

    const listRes = await env.app.request(`/api/workspaces/${wsId}/reseed/audit?limit=1&offset=0`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as TeamReseedAuditListResponse;
    expect(validateTeamReseedAuditListResponse(listJson).ok).toBe(true);
    expect(listJson.operations).toHaveLength(1);
    expect(listJson.operations[0]?.idempotencyKey).toBe("audit-2");

    const allRes = await env.app.request(`/api/workspaces/${wsId}/reseed/audit`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as TeamReseedAuditListResponse;
    expect(allJson.operations.map((op) => op.idempotencyKey)).toEqual(["audit-2", "audit-1"]);
    expect(env.revoker.revokeWorkspace).toHaveBeenCalledTimes(2);
  });
});

describe("personal E2EE re-seed relay", () => {
  it("restores ciphertext on a fresh server and rejects team re-seed", async () => {
    const env = createTestEnv();
    const owner = await registerUser(env.app, "personal-reseed@example.com", "Owner");
    const base64 = (length: number, byte: number): string =>
      Buffer.alloc(length, byte).toString("base64");
    const iv = base64(12, 1);
    const key = base64(48, 2);
    const salt = base64(16, 3);
    const params = { algorithm: "PBKDF2-SHA256", iterations: 210_000 };
    const headers = { authorization: `Bearer ${owner.token}`, "content-type": "application/json" };
    const keyResponse = await env.app.request("/api/me/e2ee/key", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        keyVersion: 1,
        wrappedAccountKey: key,
        passphraseSalt: salt,
        passphraseParams: params,
        passphraseIv: iv,
        wrappedRecoveryKey: key,
        recoverySalt: salt,
        recoveryParams: params,
        recoveryIv: iv,
      }),
    });
    expect(keyResponse.status).toBe(201);
    const path = `/api/workspaces/${owner.personalWorkspaceId}/e2ee/documents/task%3At`;
    const ciphertext = base64(32, 4);
    const snapshot = base64(32, 5);
    const updateResponse = await env.app.request(`${path}/updates`, {
      method: "POST",
      headers,
      body: JSON.stringify({ deviceId: "device-1", keyVersion: 1, ciphertext, iv }),
    });
    expect(updateResponse.status).toBe(201);
    const update = (await updateResponse.json()) as { update: { seq: number } };
    expect(update.update.seq).toBeGreaterThan(0);
    const snapshotResponse = await env.app.request(`${path}/snapshot`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ keyVersion: 1, ciphertext: snapshot, iv, coveredSeq: 0 }),
    });
    expect(snapshotResponse.status).toBe(200);
    const read = await env.app.request(path, { headers });
    expect(read.status).toBe(200);
    const state = (await read.json()) as {
      document: { snapshotCiphertext: string; snapshotSeq: number };
      updates: Array<{ ciphertext: string }>;
    };
    expect(state.document.snapshotCiphertext).toBe(snapshot);
    expect(state.document.snapshotSeq).toBe(0);
    expect(state.updates.map((item) => item.ciphertext)).toEqual([ciphertext]);
    const team = await postReseed(env.app, owner.token, owner.personalWorkspaceId, {
      workspaceId: owner.personalWorkspaceId,
      confirm: true,
      reason: "restore",
      idempotencyKey: "personal-recovery",
      documents: [buildWorkspaceDoc(owner.personalWorkspaceId, "Personal")],
    });
    expect(team.status).toBe(400);
    expect(await team.json()).toEqual({ error: "workspace_not_team" });
    const afterTeamReseed = await env.app.request(path, { headers });
    expect(await afterTeamReseed.json()).toEqual(state);
  });
});
