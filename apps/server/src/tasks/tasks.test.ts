import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  TASK_COVER_MAX_SIZE_BYTES,
  type ActivityEventDto,
  type ArchiveDoneColumnResult,
  type ChecklistDto,
  type ChecklistItem,
  type ColumnDto,
  type CommentDto,
  type ProjectDto,
  type ProjectRoleDto,
  type TagDto,
  type TaskCoverResponse,
  type TaskDto,
  type TaskListResponse,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import type { SyncAccessRevoker } from "../sync";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (options?: {
  syncAccessRevoker?: SyncAccessRevoker;
}): {
  app: App;
  db: DatabaseSync;
  clock: { current: Date };
  wallpapersDir: string;
} => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-tasks-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-02-01T00:00:00.000Z") };
  const wallpapersDir = join(dir, "wallpapers");
  const app = createApp({
    db,
    now: () => clock.current,
    wallpapersDir,
    syncAccessRevoker: options?.syncAccessRevoker,
  });
  return { app, db, clock, wallpapersDir };
};

afterEach(() => {
  while (openDatabases.length > 0) {
    const entry = openDatabases.pop();
    if (entry) {
      entry.db.close();
      rmSync(entry.dir, { recursive: true, force: true });
    }
  }
});

const authHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

const jsonRequest = (body: unknown, token?: string): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(token ? authHeaders(token) : {}),
  },
  body: JSON.stringify(body),
});

const methodRequest = (
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  token?: string,
  body?: unknown,
): RequestInit => ({
  method,
  headers: {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...(token ? authHeaders(token) : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

interface RegisteredUser {
  id: string;
  token: string;
  email: string;
}

const register = async (app: App, email: string, displayName = "User"): Promise<RegisteredUser> => {
  const response = await app.request(
    "/api/auth/register",
    jsonRequest({ email, password: "correct-horse-battery", displayName }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token, email };
};

const createTeam = async (app: App, token: string, name = "Team"): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", jsonRequest({ name }, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { workspace: WorkspaceDto }).workspace;
};

const ensureWorkspaceMember = async (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "member",
): Promise<void> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/members`,
    jsonRequest({ userId, role }, token),
  );
  expect(response.status).toBe(201);
};

const createProject = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<ProjectDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/projects`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectDto }).project;
};

const getJson = async <T>(
  app: App,
  path: string,
  token: string,
  expectedStatus = 200,
): Promise<T> => {
  const response = await app.request(path, { headers: authHeaders(token) });
  expect(response.status).toBe(expectedStatus);
  return (await response.json()) as T;
};

const listRoles = async (app: App, token: string, projectId: string): Promise<ProjectRoleDto[]> => {
  const body = await getJson<{ roles: ProjectRoleDto[] }>(
    app,
    `/api/projects/${projectId}/roles`,
    token,
  );
  return body.roles;
};

const roleByPreset = (
  roles: ProjectRoleDto[],
  preset: ProjectRoleDto["preset"],
): ProjectRoleDto => {
  const role = roles.find((item) => item.preset === preset);
  if (!role) {
    throw new Error(`missing role preset: ${String(preset)}`);
  }
  return role;
};

const createRole = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<ProjectRoleDto> => {
  const response = await app.request(`/api/projects/${projectId}/roles`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { role: ProjectRoleDto }).role;
};

const addProjectMember = async (
  app: App,
  token: string,
  projectId: string,
  userId: string,
  roleId: string,
): Promise<void> => {
  const response = await app.request(
    `/api/projects/${projectId}/members`,
    jsonRequest({ userId, roleId }, token),
  );
  expect(response.status).toBe(201);
};

const listColumns = async (app: App, token: string, projectId: string): Promise<ColumnDto[]> => {
  const body = await getJson<{ columns: ColumnDto[] }>(
    app,
    `/api/projects/${projectId}/columns`,
    token,
  );
  return body.columns;
};

const createColumn = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<ColumnDto> => {
  const response = await app.request(
    `/api/projects/${projectId}/columns`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { column: ColumnDto }).column;
};

const createTag = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<TagDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/tags`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { tag: TagDto }).tag;
};

const createTask = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<TaskDto> => {
  const response = await app.request(`/api/projects/${projectId}/tasks`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { task: TaskDto }).task;
};

const getTask = async (
  app: App,
  token: string,
  taskId: string,
  expectedStatus = 200,
): Promise<TaskDto> => {
  const body = await getJson<{ task: TaskDto }>(app, `/api/tasks/${taskId}`, token, expectedStatus);
  return body.task;
};

const updateTask = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
  expectedStatus = 200,
): Promise<TaskDto> => {
  const response = await app.request(`/api/tasks/${taskId}`, methodRequest("PATCH", token, body));
  expect(response.status).toBe(expectedStatus);
  return ((await response.json()) as { task: TaskDto }).task;
};

const listTasks = async (
  app: App,
  token: string,
  projectId: string,
  query = "",
): Promise<TaskListResponse> =>
  getJson<TaskListResponse>(app, `/api/projects/${projectId}/tasks${query}`, token);

const taskAction = async (
  app: App,
  token: string,
  taskId: string,
  action: string,
  expectedStatus = 200,
): Promise<TaskDto> => {
  const response = await app.request(
    `/api/tasks/${taskId}/${action}`,
    methodRequest("POST", token),
  );
  expect(response.status).toBe(expectedStatus);
  return ((await response.json()) as { task: TaskDto }).task;
};

const archiveDoneColumn = async (
  app: App,
  token: string,
  projectId: string,
  columnId: string,
  expectedStatus = 200,
): Promise<ArchiveDoneColumnResult> => {
  const response = await app.request(
    `/api/projects/${projectId}/columns/${columnId}/archive-done`,
    methodRequest("POST", token),
  );
  expect(response.status).toBe(expectedStatus);
  return (await response.json()) as ArchiveDoneColumnResult;
};

const createChecklist = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
): Promise<ChecklistDto> => {
  const response = await app.request(`/api/tasks/${taskId}/checklists`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { checklist: ChecklistDto }).checklist;
};

const createChecklistItem = async (
  app: App,
  token: string,
  taskId: string,
  checklistId: string,
  body: Record<string, unknown>,
): Promise<ChecklistItem> => {
  const response = await app.request(
    `/api/tasks/${taskId}/checklists/${checklistId}/items`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { item: ChecklistItem }).item;
};

const listActivity = async (
  app: App,
  token: string,
  taskId: string,
): Promise<ActivityEventDto[]> => {
  const body = await getJson<{ activity: ActivityEventDto[]; events: ActivityEventDto[] }>(
    app,
    `/api/tasks/${taskId}/activity`,
    token,
  );
  expect(body.events).toEqual(body.activity);
  return body.activity;
};

describe("board columns and default board", () => {
  it("creates a done column without a color and preserves explicit color changes", async () => {
    const { app } = setup();
    const creator = await register(app, "done-color@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Board",
      prefix: "done",
    });
    const done = await createColumn(app, creator.token, project.id, {
      name: "Finished",
      isDoneColumn: true,
    });
    expect(done).toMatchObject({ isDoneColumn: true, color: null });
    const url = `/api/projects/${project.id}/columns/${done.id}`;
    const colored = await app.request(
      url,
      methodRequest("PATCH", creator.token, { color: "#123456" }),
    );
    expect(colored.status).toBe(200);
    expect((await colored.json()) as { column: ColumnDto }).toMatchObject({
      column: { isDoneColumn: true, color: "#123456" },
    });
    const cleared = await app.request(url, methodRequest("PATCH", creator.token, { color: null }));
    expect(cleared.status).toBe(200);
    expect((await cleared.json()) as { column: ColumnDto }).toMatchObject({
      column: { isDoneColumn: true, color: null },
    });
  });

  it("lazily creates default columns and supports CRUD, reorder and safe delete", async () => {
    const { app } = setup();
    const creator = await register(app, "creator@example.com", "Creator");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, viewer.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Board",
      prefix: "kan",
    });
    expect(project.boardSettings.doneColumnId).toBeNull();

    const roles = await listRoles(app, creator.token, project.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );

    const defaults = await listColumns(app, creator.token, project.id);
    expect(defaults.map((column) => column.name)).toEqual(["К выполнению", "В работе", "Готово"]);
    expect(defaults.map((column) => column.position)).toEqual([0, 1, 2]);
    expect(defaults.map((column) => column.isDoneColumn)).toEqual([false, false, true]);
    expect(defaults[2]?.color).toBeNull();
    const todo = defaults[0] as ColumnDto;
    const done = defaults[2] as ColumnDto;

    const projectAfterDefaults = await getJson<{ project: ProjectDto }>(
      app,
      `/api/projects/${project.id}`,
      creator.token,
    );
    expect(projectAfterDefaults.project.boardSettings.doneColumnId).toBe(done.id);

    const viewerCreate = await app.request(
      `/api/projects/${project.id}/columns`,
      jsonRequest({ name: "No" }, viewer.token),
    );
    expect(viewerCreate.status).toBe(403);
    expect((await listColumns(app, viewer.token, project.id)).length).toBe(3);

    const review = await createColumn(app, creator.token, project.id, {
      name: "Review",
      color: "#ff0000",
    });
    expect(review.position).toBe(3);
    expect(review.isDoneColumn).toBe(false);

    const renamedResponse = await app.request(
      `/api/projects/${project.id}/columns/${review.id}`,
      methodRequest("PATCH", creator.token, { name: "QA", color: "#00ff00", position: 2 }),
    );
    expect(renamedResponse.status).toBe(200);
    const renamed = ((await renamedResponse.json()) as { column: ColumnDto }).column;
    expect(renamed).toMatchObject({ name: "QA", color: "#00ff00", position: 2 });

    const reorderResponse = await app.request(
      `/api/projects/${project.id}/columns/reorder`,
      jsonRequest({ columnIds: [review.id, done.id, todo.id] }, creator.token),
    );
    expect(reorderResponse.status).toBe(200);
    const reordered = ((await reorderResponse.json()) as { columns: ColumnDto[] }).columns;
    expect(reordered.map((column) => column.id)).toEqual([
      review.id,
      done.id,
      todo.id,
      defaults[1]?.id,
    ]);

    const task = await createTask(app, creator.token, project.id, {
      title: "Move me",
      status: todo.id,
    });

    const deleteTodo = await app.request(
      `/api/projects/${project.id}/columns/${todo.id}?moveTo=${review.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleteTodo.status).toBe(200);
    expect(await deleteTodo.json()).toEqual({ ok: true });
    expect((await getTask(app, creator.token, task.id)).status).toBe(review.id);
    const afterDelete = await listColumns(app, creator.token, project.id);
    expect(afterDelete.some((column) => column.id === todo.id)).toBe(false);

    const markDoneResponse = await app.request(
      `/api/projects/${project.id}/columns/${review.id}`,
      methodRequest("PATCH", creator.token, { isDoneColumn: true }),
    );
    expect(markDoneResponse.status).toBe(200);
    const afterDoneChange = await listColumns(app, creator.token, project.id);
    const doneColumnIds = afterDoneChange
      .filter((column) => column.isDoneColumn)
      .map((column) => column.id);
    expect(doneColumnIds).toEqual([review.id]);
    const projectAfterDone = await getJson<{ project: ProjectDto }>(
      app,
      `/api/projects/${project.id}`,
      creator.token,
    );
    expect(projectAfterDone.project.boardSettings.doneColumnId).toBe(review.id);
  });
});

describe("tasks, tags and filters", () => {
  it("creates sequential human IDs, manages fields, assignees, tags and filters", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const teammate = await register(app, "teammate@example.com", "Teammate");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, teammate.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Tasks",
      prefix: "kan",
    });
    const otherProject = await createProject(app, creator.token, team.id, {
      name: "Other",
      prefix: "ops",
    });

    const tag = await createTag(app, owner.token, team.id, { name: "Bug", color: "#aa0000" });
    expect(tag).toMatchObject({ workspaceId: team.id, name: "Bug", color: "#aa0000" });
    const duplicateTag = await app.request(
      `/api/workspaces/${team.id}/tags`,
      jsonRequest({ name: "bug" }, creator.token),
    );
    expect(duplicateTag.status).toBe(409);
    expect(await duplicateTag.json()).toEqual({ error: "tag_name_taken" });

    const patchTag = await app.request(
      `/api/workspaces/${team.id}/tags/${tag.id}`,
      methodRequest("PATCH", owner.token, { name: "Defect", color: null }),
    );
    expect(patchTag.status).toBe(200);
    expect(((await patchTag.json()) as { tag: TagDto }).tag).toMatchObject({
      name: "Defect",
      color: null,
    });
    const listedTags = await getJson<{ tags: TagDto[] }>(
      app,
      `/api/workspaces/${team.id}/tags`,
      creator.token,
    );
    expect(listedTags.tags.map((item) => item.id)).toEqual([tag.id]);
    const outsiderTags = await app.request(`/api/workspaces/${team.id}/tags`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderTags.status).toBe(403);
    expect(
      (await app.request("/api/workspaces/missing/tags", { headers: authHeaders(creator.token) }))
        .status,
    ).toBe(404);

    const task1 = await createTask(app, creator.token, project.id, {
      title: "  Fix login  ",
      description: "  Details  ",
      priority: "high",
      dueDate: "2026-02-10",
      dueTime: "14:30",
      assignees: [teammate.id],
      responsible: teammate.id,
      tags: [tag.id],
      position: 0,
    });
    expect(task1).toMatchObject({
      projectId: project.id,
      humanId: "KAN-1",
      title: "Fix login",
      description: "Details",
      priority: "high",
      dueDate: "2026-02-10",
      dueTime: "14:30",
      createdBy: creator.id,
      assignees: [teammate.id],
      responsible: teammate.id,
      position: 0,
      completedAt: null,
      archivedAt: null,
      parentId: null,
    });
    expect(task1.status).toBe(task1.columnId);
    expect(task1.tagIds).toEqual([tag.id]);
    expect(task1.tags[0]).toMatchObject({ id: tag.id, name: "Defect" });

    const task2 = await createTask(app, creator.token, project.id, { title: "Second" });
    expect(task2.humanId).toBe("KAN-2");
    expect(task2.assignees).toEqual([creator.id]);
    expect(task2.position).toBe(1);

    const otherTask = await createTask(app, creator.token, otherProject.id, {
      title: "Other project",
    });
    expect(otherTask.humanId).toBe("OPS-1");

    const all = await listTasks(app, creator.token, project.id);
    expect(all.tasks.map((task) => task.id)).toEqual([task1.id, task2.id]);
    expect(all.total).toBe(2);
    expect(all.limit).toBe(100);
    expect(all.offset).toBe(0);

    const columns = await listColumns(app, creator.token, project.id);
    const todo = columns[0] as ColumnDto;
    const inProgress = columns[1] as ColumnDto;
    expect(
      (await listTasks(app, creator.token, project.id, `?status=${todo.id}`)).tasks.map(
        (task) => task.id,
      ),
    ).toEqual([task1.id, task2.id]);
    expect(
      (await listTasks(app, creator.token, project.id, `?assignee=${teammate.id}`)).tasks.map(
        (task) => task.id,
      ),
    ).toEqual([task1.id]);
    expect(
      (await listTasks(app, creator.token, project.id, `?tag=${tag.id}`)).tasks.map(
        (task) => task.id,
      ),
    ).toEqual([task1.id]);

    const paged = await listTasks(app, creator.token, project.id, "?limit=1&offset=1");
    expect(paged.total).toBe(2);
    expect(paged.limit).toBe(1);
    expect(paged.offset).toBe(1);
    expect(paged.tasks.map((task) => task.id)).toEqual([task2.id]);

    const updated = await updateTask(app, creator.token, task1.id, {
      title: "Fix login flow",
      status: inProgress.id,
      priority: "low",
      dueDate: null,
      dueTime: null,
      assignees: [creator.id, teammate.id],
      responsible: creator.id,
      tags: [],
      position: 5,
    });
    expect(updated).toMatchObject({
      title: "Fix login flow",
      status: inProgress.id,
      columnId: inProgress.id,
      priority: "low",
      dueDate: null,
      dueTime: null,
      responsible: creator.id,
      position: 5,
    });
    expect([...updated.assignees].sort()).toEqual([creator.id, teammate.id].sort());
    expect(updated.tagIds).toEqual([]);

    const invalidTask = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "   " }, creator.token),
    );
    expect(invalidTask.status).toBe(400);
    expect(await invalidTask.json()).toEqual({ error: "invalid_input" });

    const missingTask = await app.request("/api/tasks/missing", {
      headers: authHeaders(creator.token),
    });
    expect(missingTask.status).toBe(404);
    expect(await missingTask.json()).toEqual({ error: "task_not_found" });

    const deleteTag = await app.request(
      `/api/workspaces/${team.id}/tags/${tag.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteTag.status).toBe(200);
    const afterTagDelete = await getTask(app, creator.token, task1.id);
    expect(afterTagDelete.tagIds).toEqual([]);
  });
});

describe("subtasks and parent validation", () => {
  it("supports subtasks of any depth, filters by parent and rejects cycles", async () => {
    const { app } = setup();
    const creator = await register(app, "creator@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Tree",
      prefix: "TRE",
    });
    const otherProject = await createProject(app, creator.token, team.id, {
      name: "Other",
      prefix: "OTH",
    });

    const root = await createTask(app, creator.token, project.id, { title: "Root" });
    const child = await createTask(app, creator.token, project.id, {
      title: "Child",
      parentId: root.id,
    });
    const grandchild = await createTask(app, creator.token, project.id, {
      title: "Grandchild",
      parentId: child.id,
    });
    expect(child.parentId).toBe(root.id);
    expect(grandchild.parentId).toBe(child.id);

    const children = await listTasks(app, creator.token, project.id, `?parentId=${root.id}`);
    expect(children.tasks.map((task) => task.id)).toEqual([child.id]);
    const roots = await listTasks(app, creator.token, project.id, "?parentId=null");
    expect(roots.tasks.map((task) => task.id)).toEqual([root.id]);

    const selfParent = await app.request(
      `/api/tasks/${root.id}`,
      methodRequest("PATCH", creator.token, { parentId: root.id }),
    );
    expect(selfParent.status).toBe(400);
    expect(await selfParent.json()).toEqual({ error: "self_parent" });

    const cycle = await app.request(
      `/api/tasks/${root.id}`,
      methodRequest("PATCH", creator.token, { parentId: grandchild.id }),
    );
    expect(cycle.status).toBe(400);
    expect(await cycle.json()).toEqual({ error: "parent_cycle" });

    const missingParent = await app.request(
      `/api/tasks/${child.id}`,
      methodRequest("PATCH", creator.token, { parentId: "missing-parent" }),
    );
    expect(missingParent.status).toBe(404);
    expect(await missingParent.json()).toEqual({ error: "task_not_found" });

    const otherTask = await createTask(app, creator.token, otherProject.id, {
      title: "Cross-project",
    });
    const crossProject = await app.request(
      `/api/tasks/${root.id}`,
      methodRequest("PATCH", creator.token, { parentId: otherTask.id }),
    );
    expect(crossProject.status).toBe(404);
    expect(await crossProject.json()).toEqual({ error: "task_not_found" });

    const reparent = await updateTask(app, creator.token, grandchild.id, {
      parentId: root.id,
    });
    expect(reparent.parentId).toBe(root.id);
    const clearParent = await updateTask(app, creator.token, grandchild.id, { parentId: null });
    expect(clearParent.parentId).toBeNull();
  });
});

describe("task lifecycle, deletion and activity", () => {
  it("completes, uncompletes, archives, soft/hard deletes and records activity", async () => {
    const { app, db, clock } = setup();
    const creator = await register(app, "creator@example.com", "Creator");
    const member = await register(app, "member@example.com", "Member");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, member.id);
    await ensureWorkspaceMember(app, creator.token, team.id, viewer.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Lifecycle",
      prefix: "LIF",
    });
    const roles = await listRoles(app, creator.token, project.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      member.id,
      roleByPreset(roles, "member").id,
    );
    await addProjectMember(
      app,
      creator.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );

    const task = await createTask(app, creator.token, project.id, { title: "Lifecycle task" });
    const done = (await listColumns(app, creator.token, project.id)).find(
      (column) => column.isDoneColumn,
    ) as ColumnDto;
    const todo = (await listColumns(app, creator.token, project.id)).find(
      (column) => !column.isDoneColumn,
    ) as ColumnDto;

    const initialActivity = await listActivity(app, creator.token, task.id);
    expect(initialActivity).toHaveLength(1);
    expect(initialActivity[0]).toMatchObject({
      type: "task_created",
      actorId: creator.id,
      taskId: task.id,
      projectId: project.id,
    });
    expect(initialActivity[0]?.changes.humanId).toEqual({ from: null, to: "LIF-1" });

    clock.current = new Date("2026-02-02T00:00:00.000Z");
    const renamed = await updateTask(app, member.token, task.id, { title: "Renamed" });
    expect(renamed.title).toBe("Renamed");

    const completed = await taskAction(app, member.token, task.id, "complete");
    expect(completed.completedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(completed.status).toBe(done.id);

    const uncompleted = await taskAction(app, member.token, task.id, "uncomplete");
    expect(uncompleted.completedAt).toBeNull();
    expect(uncompleted.status).toBe(todo.id);

    const archived = await taskAction(app, member.token, task.id, "archive");
    expect(archived.archivedAt).toBe("2026-02-02T00:00:00.000Z");
    const defaultList = await listTasks(app, creator.token, project.id);
    expect(defaultList.tasks).toEqual([]);
    const archivedList = await listTasks(app, creator.token, project.id, "?archived=true");
    expect(archivedList.tasks.map((item) => item.id)).toEqual([task.id]);
    const includeList = await listTasks(app, creator.token, project.id, "?includeArchived=true");
    expect(includeList.tasks.map((item) => item.id)).toEqual([task.id]);

    const unarchived = await taskAction(app, member.token, task.id, "unarchive");
    expect(unarchived.archivedAt).toBeNull();

    const viewerUpdate = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("PATCH", viewer.token, { title: "Nope" }),
    );
    expect(viewerUpdate.status).toBe(403);
    const viewerCreate = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Nope" }, viewer.token),
    );
    expect(viewerCreate.status).toBe(403);

    const memberHardDelete = await app.request(
      `/api/tasks/${task.id}?hard=true`,
      methodRequest("DELETE", member.token),
    );
    expect(memberHardDelete.status).toBe(403);
    const viewerSoftDelete = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("DELETE", viewer.token),
    );
    expect(viewerSoftDelete.status).toBe(403);

    const softDelete = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(softDelete.status).toBe(200);
    expect((await getTask(app, creator.token, task.id)).archivedAt).not.toBeNull();

    const activity = await listActivity(app, creator.token, task.id);
    const types = activity.map((event) => event.type);
    expect(types).toContain("task_created");
    expect(types).toContain("task_updated");
    expect(types).toContain("task_completed");
    expect(types).toContain("task_uncompleted");
    expect(types).toContain("task_archived");
    expect(types).toContain("task_unarchived");
    expect(types).toContain("task_deleted");
    const updateEvent = activity.find((event) => event.type === "task_updated");
    expect(updateEvent).toMatchObject({ actorId: member.id });
    expect(updateEvent?.changes.title).toEqual({ from: "Lifecycle task", to: "Renamed" });

    const history = await getJson<{ activity: ActivityEventDto[]; events: ActivityEventDto[] }>(
      app,
      `/api/tasks/${task.id}/history`,
      creator.token,
    );
    expect(history.activity).toEqual(activity);
    expect(history.events).toEqual(activity);

    const hardDelete = await app.request(
      `/api/tasks/${task.id}?hard=true`,
      methodRequest("DELETE", creator.token),
    );
    expect(hardDelete.status).toBe(200);
    const missing = await app.request(`/api/tasks/${task.id}`, {
      headers: authHeaders(creator.token),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "task_not_found" });
    const detached = db
      .prepare(
        "SELECT COUNT(*) AS count FROM activity_events " +
          "WHERE project_id = ? AND task_id IS NULL AND type = 'task_deleted' " +
          "AND json_extract(changes, '$.hard.to') = 1",
      )
      .get(project.id) as { count: number } | undefined;
    expect(Number(detached?.count)).toBe(1);
  });
});

describe("checklists", () => {
  it("supports multiple checklists, item done toggle, progress, delete and activity", async () => {
    const { app } = setup();
    const creator = await register(app, "creator@example.com", "Creator");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, viewer.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Checklists",
      prefix: "CHK",
    });
    const roles = await listRoles(app, creator.token, project.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    const task = await createTask(app, creator.token, project.id, { title: "Checklist task" });

    const viewerChecklist = await app.request(
      `/api/tasks/${task.id}/checklists`,
      jsonRequest({ title: "No" }, viewer.token),
    );
    expect(viewerChecklist.status).toBe(403);

    const first = await createChecklist(app, creator.token, task.id, { title: "Plan" });
    const second = await createChecklist(app, creator.token, task.id, { title: "Review" });
    expect(first.position).toBe(0);
    expect(second.position).toBe(1);

    const item1 = await createChecklistItem(app, creator.token, task.id, first.id, {
      title: "Step 1",
    });
    const item2 = await createChecklistItem(app, creator.token, task.id, first.id, {
      title: "Step 2",
    });
    expect(item1.done).toBe(false);

    const itemDoneResponse = await app.request(
      `/api/tasks/${task.id}/checklists/${first.id}/items/${item1.id}`,
      methodRequest("PATCH", creator.token, { done: true }),
    );
    expect(itemDoneResponse.status).toBe(200);
    expect(((await itemDoneResponse.json()) as { item: ChecklistItem }).item.done).toBe(true);

    const checkerResponse = await app.request(
      `/api/tasks/${task.id}/checklists/${first.id}`,
      methodRequest("PATCH", creator.token, { title: "Plan v2", position: 4 }),
    );
    expect(checkerResponse.status).toBe(200);
    const updatedChecklist = ((await checkerResponse.json()) as { checklist: ChecklistDto })
      .checklist;
    expect(updatedChecklist).toMatchObject({ title: "Plan v2", position: 4 });
    expect(updatedChecklist.progress).toEqual({ completed: 1, total: 2 });

    const listed = await getJson<{ checklists: ChecklistDto[] }>(
      app,
      `/api/tasks/${task.id}/checklists`,
      viewer.token,
    );
    const byId = new Map(listed.checklists.map((checklist) => [checklist.id, checklist]));
    expect(byId.get(first.id)?.progress).toEqual({ completed: 1, total: 2 });
    expect(byId.get(second.id)?.progress).toEqual({ completed: 0, total: 0 });
    expect(byId.get(first.id)?.items.map((item) => item.id)).toEqual([item1.id, item2.id]);

    const taskDetail = await getTask(app, creator.token, task.id);
    expect(taskDetail.checklists).toHaveLength(2);

    const deleteItem = await app.request(
      `/api/tasks/${task.id}/checklists/${first.id}/items/${item2.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleteItem.status).toBe(200);
    const deleteChecklist = await app.request(
      `/api/tasks/${task.id}/checklists/${second.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleteChecklist.status).toBe(200);
    const checklistsAfter = await getJson<{ checklists: ChecklistDto[] }>(
      app,
      `/api/tasks/${task.id}/checklists`,
      creator.token,
    );
    expect(checklistsAfter.checklists).toHaveLength(1);
    expect(checklistsAfter.checklists[0]?.progress).toEqual({ completed: 1, total: 1 });

    const activity = await listActivity(app, creator.token, task.id);
    const types = activity.map((event) => event.type);
    expect(types).toContain("checklist_created");
    expect(types).toContain("checklist_updated");
    expect(types).toContain("checklist_item_created");
    expect(types).toContain("checklist_item_updated");
    expect(types).toContain("checklist_item_deleted");
    expect(types).toContain("checklist_deleted");
  });
});

describe("comments", () => {
  it("creates, edits and deletes comments with author, mentions and history", async () => {
    const { app, clock } = setup();
    const creator = await register(app, "creator@example.com", "Creator");
    const member = await register(app, "member@example.com", "Member");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, member.id);
    await ensureWorkspaceMember(app, creator.token, team.id, viewer.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Comments",
      prefix: "CMT",
    });
    const roles = await listRoles(app, creator.token, project.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      member.id,
      roleByPreset(roles, "member").id,
    );
    await addProjectMember(
      app,
      creator.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    const task = await createTask(app, creator.token, project.id, { title: "Discuss" });

    const viewerComment = await app.request(
      `/api/tasks/${task.id}/comments`,
      jsonRequest({ body: "No comment flag" }, viewer.token),
    );
    expect(viewerComment.status).toBe(403);

    const createResponse = await app.request(
      `/api/tasks/${task.id}/comments`,
      jsonRequest({ body: "  Hello  ", mentions: [creator.id, "@bob"] }, member.token),
    );
    expect(createResponse.status).toBe(201);
    const comment = ((await createResponse.json()) as { comment: CommentDto }).comment;
    expect(comment).toMatchObject({
      taskId: task.id,
      authorId: member.id,
      body: "Hello",
      mentions: [creator.id, "@bob"],
      editedAt: null,
    });

    clock.current = new Date("2026-02-03T00:00:00.000Z");
    const editResponse = await app.request(
      `/api/tasks/${task.id}/comments/${comment.id}`,
      methodRequest("PATCH", member.token, { body: "Edited", mentions: ["@alice"] }),
    );
    expect(editResponse.status).toBe(200);
    const edited = ((await editResponse.json()) as { comment: CommentDto }).comment;
    expect(edited).toMatchObject({
      body: "Edited",
      mentions: ["@alice"],
      editedAt: "2026-02-03T00:00:00.000Z",
    });

    const viewerEdit = await app.request(
      `/api/tasks/${task.id}/comments/${comment.id}`,
      methodRequest("PATCH", viewer.token, { body: "Nope" }),
    );
    expect(viewerEdit.status).toBe(403);

    const managerEditOther = await app.request(
      `/api/tasks/${task.id}/comments/${comment.id}`,
      methodRequest("PATCH", creator.token, { body: "Hijacked" }),
    );
    expect(managerEditOther.status).toBe(403);
    expect(await managerEditOther.json()).toEqual({ error: "forbidden" });

    const boardOnly = await register(app, "board-only@example.com", "Board Only");
    await ensureWorkspaceMember(app, creator.token, team.id, boardOnly.id);
    const boardOnlyRole = await createRole(app, creator.token, project.id, {
      name: "Board only",
      flags: { view_project: true, manage_board: true, comment: true },
    });
    await addProjectMember(app, creator.token, project.id, boardOnly.id, boardOnlyRole.id);
    const ownCommentRes = await app.request(
      `/api/tasks/${task.id}/comments`,
      jsonRequest({ body: "My own" }, boardOnly.token),
    );
    expect(ownCommentRes.status).toBe(201);
    const ownComment = ((await ownCommentRes.json()) as { comment: CommentDto }).comment;
    const dropCommentFlag = await app.request(
      `/api/projects/${project.id}/roles/${boardOnlyRole.id}`,
      methodRequest("PATCH", creator.token, { flags: { comment: false } }),
    );
    expect(dropCommentFlag.status).toBe(200);
    const boardOnlyEditOwn = await app.request(
      `/api/tasks/${task.id}/comments/${ownComment.id}`,
      methodRequest("PATCH", boardOnly.token, { body: "No comment flag" }),
    );
    expect(boardOnlyEditOwn.status).toBe(403);
    expect(await boardOnlyEditOwn.json()).toEqual({ error: "forbidden" });
    const boardOnlyEditOther = await app.request(
      `/api/tasks/${task.id}/comments/${comment.id}`,
      methodRequest("PATCH", boardOnly.token, { body: "No comment flag other" }),
    );
    expect(boardOnlyEditOther.status).toBe(403);
    expect(await boardOnlyEditOther.json()).toEqual({ error: "forbidden" });

    const listed = await getJson<{ comments: CommentDto[] }>(
      app,
      `/api/tasks/${task.id}/comments`,
      viewer.token,
    );
    expect(listed.comments).toHaveLength(2);
    expect(listed.comments[0]?.body).toBe("Edited");
    expect(listed.comments[1]?.body).toBe("My own");

    const deleteResponse = await app.request(
      `/api/tasks/${task.id}/comments/${comment.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleteResponse.status).toBe(200);
    const listedAfter = await getJson<{ comments: CommentDto[] }>(
      app,
      `/api/tasks/${task.id}/comments`,
      creator.token,
    );
    expect(listedAfter.comments).toHaveLength(1);
    expect(listedAfter.comments[0]).toMatchObject({ id: ownComment.id, body: "My own" });
    expect(listedAfter.comments.some((item) => item.id === comment.id)).toBe(false);

    const activity = await listActivity(app, creator.token, task.id);
    const types = activity.map((event) => event.type);
    expect(types).toContain("comment_created");
    expect(types).toContain("comment_updated");
    expect(types).toContain("comment_deleted");
    expect(activity.find((event) => event.type === "comment_created")?.actorId).toBe(member.id);
  });

  it("enforces comment flag and manage_board rules on delete", async () => {
    const { app } = setup();
    const creator = await register(app, "creator@example.com", "Creator");
    const author = await register(app, "author@example.com", "Author");
    const boardOnly = await register(app, "board-only@example.com", "Board Only");
    const moderator = await register(app, "moderator@example.com", "Moderator");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, author.id);
    await ensureWorkspaceMember(app, creator.token, team.id, boardOnly.id);
    await ensureWorkspaceMember(app, creator.token, team.id, moderator.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Comment Delete",
      prefix: "CDL",
    });
    const roles = await listRoles(app, creator.token, project.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      author.id,
      roleByPreset(roles, "member").id,
    );
    const boardOnlyRole = await createRole(app, creator.token, project.id, {
      name: "Board no comment",
      flags: { view_project: true, manage_board: true, comment: true },
    });
    await addProjectMember(app, creator.token, project.id, boardOnly.id, boardOnlyRole.id);
    const moderatorRole = await createRole(app, creator.token, project.id, {
      name: "Board moderator",
      flags: { view_project: true, manage_board: true, comment: true },
    });
    await addProjectMember(app, creator.token, project.id, moderator.id, moderatorRole.id);

    const task = await createTask(app, creator.token, project.id, { title: "Moderation" });

    const authorCommentRes = await app.request(
      `/api/tasks/${task.id}/comments`,
      jsonRequest({ body: "Author comment" }, author.token),
    );
    expect(authorCommentRes.status).toBe(201);
    const authorComment = ((await authorCommentRes.json()) as { comment: CommentDto }).comment;

    const boardOnlyOwnRes = await app.request(
      `/api/tasks/${task.id}/comments`,
      jsonRequest({ body: "Board own" }, boardOnly.token),
    );
    expect(boardOnlyOwnRes.status).toBe(201);
    const boardOnlyOwn = ((await boardOnlyOwnRes.json()) as { comment: CommentDto }).comment;

    const otherCommentRes = await app.request(
      `/api/tasks/${task.id}/comments`,
      jsonRequest({ body: "Creator comment" }, creator.token),
    );
    expect(otherCommentRes.status).toBe(201);
    const otherComment = ((await otherCommentRes.json()) as { comment: CommentDto }).comment;

    const dropCommentFlag = await app.request(
      `/api/projects/${project.id}/roles/${boardOnlyRole.id}`,
      methodRequest("PATCH", creator.token, { flags: { comment: false } }),
    );
    expect(dropCommentFlag.status).toBe(200);

    const boardOnlyDeleteOwn = await app.request(
      `/api/tasks/${task.id}/comments/${boardOnlyOwn.id}`,
      methodRequest("DELETE", boardOnly.token),
    );
    expect(boardOnlyDeleteOwn.status).toBe(403);
    expect(await boardOnlyDeleteOwn.json()).toEqual({ error: "forbidden" });

    const boardOnlyDeleteOther = await app.request(
      `/api/tasks/${task.id}/comments/${authorComment.id}`,
      methodRequest("DELETE", boardOnly.token),
    );
    expect(boardOnlyDeleteOther.status).toBe(403);
    expect(await boardOnlyDeleteOther.json()).toEqual({ error: "forbidden" });

    const authorDeleteOther = await app.request(
      `/api/tasks/${task.id}/comments/${otherComment.id}`,
      methodRequest("DELETE", author.token),
    );
    expect(authorDeleteOther.status).toBe(403);
    expect(await authorDeleteOther.json()).toEqual({ error: "forbidden" });

    const authorDeleteOwn = await app.request(
      `/api/tasks/${task.id}/comments/${authorComment.id}`,
      methodRequest("DELETE", author.token),
    );
    expect(authorDeleteOwn.status).toBe(200);

    const moderatorDeleteOther = await app.request(
      `/api/tasks/${task.id}/comments/${otherComment.id}`,
      methodRequest("DELETE", moderator.token),
    );
    expect(moderatorDeleteOther.status).toBe(200);

    const remaining = await getJson<{ comments: CommentDto[] }>(
      app,
      `/api/tasks/${task.id}/comments`,
      creator.token,
    );
    expect(remaining.comments).toHaveLength(1);
    expect(remaining.comments[0]).toMatchObject({ id: boardOnlyOwn.id, body: "Board own" });
  });
});

describe("permissions and own_only visibility", () => {
  it("hides unassigned tasks, keeps assigned/responsible visible and enforces flags", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const limited = await register(app, "limited@example.com", "Limited");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, limited.id);
    await ensureWorkspaceMember(app, owner.token, team.id, viewer.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Private board",
      prefix: "OWN",
    });
    const builtin = await listRoles(app, creator.token, project.id);
    const ownOnlyRole = await createRole(app, creator.token, project.id, {
      name: "Own tasks",
      flags: { view_project: true, edit_tasks: true, comment: true },
      ownOnly: true,
    });
    expect(ownOnlyRole.ownOnly).toBe(true);
    expect(ownOnlyRole.visibility).toBe("own_tasks");
    await addProjectMember(app, creator.token, project.id, limited.id, ownOnlyRole.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      viewer.id,
      roleByPreset(builtin, "viewer").id,
    );

    const ownTask = await createTask(app, limited.token, project.id, { title: "My task" });
    expect(ownTask.assignees).toEqual([limited.id]);
    expect(ownTask.createdBy).toBe(limited.id);

    const autoAssigned = await createTask(app, limited.token, project.id, {
      title: "Auto-keep author",
      assignees: [creator.id],
    });
    expect([...autoAssigned.assignees].sort()).toEqual([limited.id, creator.id].sort());

    const ownResponsible = await createTask(app, limited.token, project.id, {
      title: "Self responsible",
      assignees: [],
      responsible: limited.id,
    });
    expect(ownResponsible.assignees).toEqual([]);
    expect(ownResponsible.responsible).toBe(limited.id);

    const creatorTask = await createTask(app, creator.token, project.id, {
      title: "Creator task",
      assignees: [creator.id],
      responsible: creator.id,
    });
    const responsibleTask = await createTask(app, creator.token, project.id, {
      title: "Responsible task",
      assignees: [],
      responsible: limited.id,
    });

    expect((await getTask(app, limited.token, ownTask.id)).id).toBe(ownTask.id);
    expect((await getTask(app, limited.token, responsibleTask.id)).id).toBe(responsibleTask.id);
    const hiddenGet = await app.request(`/api/tasks/${creatorTask.id}`, {
      headers: authHeaders(limited.token),
    });
    expect(hiddenGet.status).toBe(404);
    expect(await hiddenGet.json()).toEqual({ error: "task_not_found" });

    const limitedList = await listTasks(app, limited.token, project.id);
    expect(limitedList.total).toBe(4);
    expect(limitedList.tasks.map((task) => task.id).sort()).toEqual(
      [ownTask.id, autoAssigned.id, ownResponsible.id, responsibleTask.id].sort(),
    );

    const hiddenUpdate = await app.request(
      `/api/tasks/${creatorTask.id}`,
      methodRequest("PATCH", limited.token, { title: "Nope" }),
    );
    expect(hiddenUpdate.status).toBe(404);
    const hiddenComment = await app.request(
      `/api/tasks/${creatorTask.id}/comments`,
      jsonRequest({ body: "Nope" }, limited.token),
    );
    expect(hiddenComment.status).toBe(404);
    const hiddenDelete = await app.request(
      `/api/tasks/${creatorTask.id}`,
      methodRequest("DELETE", limited.token),
    );
    expect(hiddenDelete.status).toBe(404);

    const ownUpdate = await updateTask(app, limited.token, ownTask.id, { title: "My task v2" });
    expect(ownUpdate.title).toBe("My task v2");
    const ownComplete = await taskAction(app, limited.token, ownTask.id, "complete");
    expect(ownComplete.completedAt).not.toBeNull();
    const ownComment = await app.request(
      `/api/tasks/${ownTask.id}/comments`,
      jsonRequest({ body: "Own comment" }, limited.token),
    );
    expect(ownComment.status).toBe(201);

    const ownHardDelete = await app.request(
      `/api/tasks/${ownTask.id}?hard=true`,
      methodRequest("DELETE", limited.token),
    );
    expect(ownHardDelete.status).toBe(403);

    const viewerList = await listTasks(app, viewer.token, project.id);
    expect(viewerList.total).toBe(5);
    expect((await listColumns(app, viewer.token, project.id)).length).toBe(3);
    const viewerCreateTask = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Nope" }, viewer.token),
    );
    expect(viewerCreateTask.status).toBe(403);
    const viewerUpdateTask = await app.request(
      `/api/tasks/${ownTask.id}`,
      methodRequest("PATCH", viewer.token, { title: "Nope" }),
    );
    expect(viewerUpdateTask.status).toBe(403);
    const viewerColumn = await app.request(
      `/api/projects/${project.id}/columns`,
      jsonRequest({ name: "Nope" }, viewer.token),
    );
    expect(viewerColumn.status).toBe(403);
    const viewerComment = await app.request(
      `/api/tasks/${ownTask.id}/comments`,
      jsonRequest({ body: "Nope" }, viewer.token),
    );
    expect(viewerComment.status).toBe(403);

    const outsiderList = await app.request(`/api/projects/${project.id}/tasks`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(404);
    expect(await outsiderList.json()).toEqual({ error: "project_not_found" });
    const outsiderTask = await app.request(`/api/tasks/${ownTask.id}`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderTask.status).toBe(404);
    expect(await outsiderTask.json()).toEqual({ error: "task_not_found" });
  });

  it("allows owner tasks, columns and tags in personal workspace while hiding them from outsiders", async () => {
    const { app } = setup();
    const owner = await register(app, "personal-owner@example.com", "Owner");
    const outsider = await register(app, "personal-outsider@example.com", "Outsider");
    const workspacesBody = await getJson<{ workspaces: WorkspaceDto[] }>(
      app,
      "/api/workspaces",
      owner.token,
    );
    const personal = workspacesBody.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeDefined();
    const personalId = personal!.id;
    const project = await createProject(app, owner.token, personalId, {
      name: "Personal",
      prefix: "per",
    });

    const columnsRes = await app.request(`/api/projects/${project.id}/columns`, {
      headers: authHeaders(owner.token),
    });
    expect(columnsRes.status).toBe(200);

    const createColumnRes = await app.request(
      `/api/projects/${project.id}/columns`,
      jsonRequest({ name: "Todo" }, owner.token),
    );
    expect(createColumnRes.status).toBe(201);
    const createdColumn = ((await createColumnRes.json()) as { column: ColumnDto }).column;

    const createTaskRes = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Plaintext personal task", columnId: createdColumn.id }, owner.token),
    );
    expect(createTaskRes.status).toBe(201);
    const createdTask = ((await createTaskRes.json()) as { task: TaskDto }).task;

    const listTasksRes = await app.request(`/api/projects/${project.id}/tasks`, {
      headers: authHeaders(owner.token),
    });
    expect(listTasksRes.status).toBe(200);
    const listTasksBody = (await listTasksRes.json()) as { tasks: TaskDto[] };
    expect(listTasksBody.tasks.map((task) => task.id)).toEqual([createdTask.id]);

    const createTagRes = await app.request(
      `/api/workspaces/${personalId}/tags`,
      jsonRequest({ name: "Private" }, owner.token),
    );
    expect(createTagRes.status).toBe(201);
    const listTagsRes = await app.request(`/api/workspaces/${personalId}/tags`, {
      headers: authHeaders(owner.token),
    });
    expect(listTagsRes.status).toBe(200);
    expect(((await listTagsRes.json()) as { tags: TagDto[] }).tags).toHaveLength(1);

    const ownerTaskRes = await app.request(`/api/tasks/${createdTask.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(ownerTaskRes.status).toBe(200);

    const outsiderRes = await app.request(`/api/projects/${project.id}/tasks`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderRes.status).toBe(404);
    expect(await outsiderRes.json()).toEqual({ error: "project_not_found" });

    const outsiderTagsRes = await app.request(`/api/workspaces/${personalId}/tags`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderTagsRes.status).toBe(404);
    expect(await outsiderTagsRes.json()).toEqual({ error: "workspace_not_found" });

    const outsiderTaskRes = await app.request(`/api/tasks/${createdTask.id}`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderTaskRes.status).toBe(404);
    expect(await outsiderTaskRes.json()).toEqual({ error: "task_not_found" });
  });

  it("prefers boardSettings.doneColumnId and keeps done column state consistent", async () => {
    const { app } = setup();
    const creator = await register(app, "done-creator@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Done settings",
      prefix: "dne",
    });

    const defaults = await listColumns(app, creator.token, project.id);
    const todo = defaults[0] as ColumnDto;
    const inProgress = defaults[1] as ColumnDto;
    const defaultDone = defaults[2] as ColumnDto;
    const review = await createColumn(app, creator.token, project.id, { name: "Review" });

    const patchDoneSetting = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, { boardSettings: { doneColumnId: review.id } }),
    );
    expect(patchDoneSetting.status).toBe(200);

    const afterSetting = await listColumns(app, creator.token, project.id);
    expect(afterSetting.filter((col) => col.isDoneColumn).map((col) => col.id)).toEqual([
      review.id,
    ]);

    const task = await createTask(app, creator.token, project.id, {
      title: "Ship it",
      status: todo.id,
    });
    const completed = await taskAction(app, creator.token, task.id, "complete");
    expect(completed.status).toBe(review.id);
    expect(completed.completedAt).not.toBeNull();

    const uncompleted = await taskAction(app, creator.token, task.id, "uncomplete");
    expect(uncompleted.status).toBe(todo.id);
    expect(uncompleted.completedAt).toBeNull();

    const renameOldDone = await app.request(
      `/api/projects/${project.id}/columns/${defaultDone.id}`,
      methodRequest("PATCH", creator.token, { name: "Legacy done" }),
    );
    expect(renameOldDone.status).toBe(200);
    const renamedOldDone = ((await renameOldDone.json()) as { column: ColumnDto }).column;
    expect(renamedOldDone.isDoneColumn).toBe(false);
    const projectCheck = await getJson<{ project: ProjectDto }>(
      app,
      `/api/projects/${project.id}`,
      creator.token,
    );
    expect(projectCheck.project.boardSettings.doneColumnId).toBe(review.id);

    const setFirstAsDone = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, { boardSettings: { doneColumnId: todo.id } }),
    );
    expect(setFirstAsDone.status).toBe(200);
    const completedToFirst = await taskAction(app, creator.token, task.id, "complete");
    expect(completedToFirst.status).toBe(todo.id);
    const uncompletedFromFirst = await taskAction(app, creator.token, task.id, "uncomplete");
    expect(uncompletedFromFirst.status).toBe(inProgress.id);
  });

  it("checks final assignment when viewer and own_only editor roles are combined", async () => {
    const { app } = setup();
    const owner = await register(app, "mix-owner@example.com", "Owner");
    const creator = await register(app, "mix-creator@example.com", "Creator");
    const combo = await register(app, "mix-combo@example.com", "Combo");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, combo.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Mixed roles",
      prefix: "mix",
    });

    const roles = await listRoles(app, creator.token, project.id);
    const ownOnlyEditor = await createRole(app, creator.token, project.id, {
      name: "Own editor",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    const viewerGroupResponse = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Viewers" }, owner.token),
    );
    expect(viewerGroupResponse.status).toBe(201);
    const viewerGroup = ((await viewerGroupResponse.json()) as { group: { id: string } }).group;
    const viewerGroupMember = await app.request(
      `/api/workspaces/${team.id}/groups/${viewerGroup.id}/members`,
      jsonRequest({ userId: combo.id }, owner.token),
    );
    expect(viewerGroupMember.status).toBe(201);
    const viewerGroupProjectMember = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest(
        { groupId: viewerGroup.id, roleId: roleByPreset(roles, "viewer").id },
        creator.token,
      ),
    );
    expect(viewerGroupProjectMember.status).toBe(201);
    await addProjectMember(app, creator.token, project.id, combo.id, ownOnlyEditor.id);

    const otherTask = await createTask(app, creator.token, project.id, {
      title: "Creator visible",
      assignees: [creator.id],
    });
    expect((await getTask(app, combo.token, otherTask.id)).id).toBe(otherTask.id);

    const createForOther = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Not allowed", assignees: [creator.id] }, combo.token),
    );
    expect(createForOther.status).toBe(403);
    expect(await createForOther.json()).toEqual({ error: "forbidden" });

    const createUnassigned = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "No assignee", assignees: [] }, combo.token),
    );
    expect(createUnassigned.status).toBe(403);
    expect(await createUnassigned.json()).toEqual({ error: "forbidden" });

    const createDefault = await createTask(app, combo.token, project.id, {
      title: "Default self",
    });
    expect(createDefault.humanId).toBe("MIX-2");
    expect(createDefault.assignees).toEqual([combo.id]);

    const createShared = await createTask(app, combo.token, project.id, {
      title: "Shared with self",
      assignees: [creator.id, combo.id],
    });
    expect([...createShared.assignees].sort()).toEqual([combo.id, creator.id].sort());

    const createSelfResponsible = await createTask(app, combo.token, project.id, {
      title: "Responsible self",
      assignees: [],
      responsible: combo.id,
    });
    expect(createSelfResponsible.assignees).toEqual([]);
    expect(createSelfResponsible.responsible).toBe(combo.id);
  });

  it("rejects PATCH that unassigns own_only editor and keeps preserved assignment", async () => {
    const { app, clock } = setup();
    const owner = await register(app, "patch-owner@example.com", "Owner");
    const creator = await register(app, "patch-creator@example.com", "Creator");
    const limited = await register(app, "patch-limited@example.com", "Limited");
    const combo = await register(app, "patch-combo@example.com", "Combo");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, limited.id);
    await ensureWorkspaceMember(app, owner.token, team.id, combo.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Patch own only",
      prefix: "po",
    });

    const roles = await listRoles(app, creator.token, project.id);
    const ownOnlyEditor = await createRole(app, creator.token, project.id, {
      name: "Own editor",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, creator.token, project.id, limited.id, ownOnlyEditor.id);
    const viewerGroupResponse = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Viewers" }, owner.token),
    );
    expect(viewerGroupResponse.status).toBe(201);
    const viewerGroup = ((await viewerGroupResponse.json()) as { group: { id: string } }).group;
    const viewerGroupMember = await app.request(
      `/api/workspaces/${team.id}/groups/${viewerGroup.id}/members`,
      jsonRequest({ userId: combo.id }, owner.token),
    );
    expect(viewerGroupMember.status).toBe(201);
    const viewerGroupProjectMember = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest(
        { groupId: viewerGroup.id, roleId: roleByPreset(roles, "viewer").id },
        creator.token,
      ),
    );
    expect(viewerGroupProjectMember.status).toBe(201);
    await addProjectMember(app, creator.token, project.id, combo.id, ownOnlyEditor.id);

    const task = await createTask(app, creator.token, project.id, {
      title: "Shared task",
      assignees: [limited.id, combo.id],
      responsible: limited.id,
    });
    const beforeTask = await getTask(app, creator.token, task.id);
    const beforeEvents = await listActivity(app, creator.token, task.id);

    clock.current = new Date("2026-02-07T00:00:00.000Z");
    const limitedRemoveSelf = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("PATCH", limited.token, {
        title: "Bypass",
        assignees: [combo.id],
        responsible: null,
      }),
    );
    expect(limitedRemoveSelf.status).toBe(403);
    expect(await limitedRemoveSelf.json()).toEqual({ error: "forbidden" });
    expect(await getTask(app, creator.token, task.id)).toEqual(beforeTask);
    expect(await listActivity(app, creator.token, task.id)).toHaveLength(beforeEvents.length);

    clock.current = new Date("2026-02-08T00:00:00.000Z");
    const comboRemoveSelf = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("PATCH", combo.token, {
        title: "Viewer bypass",
        assignees: [limited.id],
        responsible: limited.id,
      }),
    );
    expect(comboRemoveSelf.status).toBe(403);
    expect(await comboRemoveSelf.json()).toEqual({ error: "forbidden" });
    expect(await getTask(app, creator.token, task.id)).toEqual(beforeTask);
    expect(await listActivity(app, creator.token, task.id)).toHaveLength(beforeEvents.length);

    const comboTitleOnly = await updateTask(app, combo.token, task.id, {
      title: "Combo title",
    });
    expect(comboTitleOnly.title).toBe("Combo title");
    expect([...comboTitleOnly.assignees].sort()).toEqual([combo.id, limited.id].sort());
    expect(comboTitleOnly.responsible).toBe(limited.id);

    const comboKeepsSelf = await updateTask(app, combo.token, task.id, {
      assignees: [limited.id],
      responsible: combo.id,
    });
    expect(comboKeepsSelf.assignees).toEqual([limited.id]);
    expect(comboKeepsSelf.responsible).toBe(combo.id);

    const limitedTitleOnly = await updateTask(app, limited.token, task.id, {
      title: "Limited title",
    });
    expect(limitedTitleOnly.title).toBe("Limited title");
    expect(limitedTitleOnly.assignees).toEqual([limited.id]);
    expect(limitedTitleOnly.responsible).toBe(combo.id);

    const limitedResponsibleOnly = await updateTask(app, limited.token, task.id, {
      assignees: [],
      responsible: limited.id,
    });
    expect(limitedResponsibleOnly.assignees).toEqual([]);
    expect(limitedResponsibleOnly.responsible).toBe(limited.id);

    const stillResponsible = await updateTask(app, limited.token, task.id, {
      title: "Still responsible",
    });
    expect(stillResponsible.title).toBe("Still responsible");
    expect(stillResponsible.responsible).toBe(limited.id);

    const afterSuccessEvents = await listActivity(app, creator.token, task.id);
    const limitedRemoveResponsible = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("PATCH", limited.token, { responsible: null }),
    );
    expect(limitedRemoveResponsible.status).toBe(403);
    expect(await limitedRemoveResponsible.json()).toEqual({ error: "forbidden" });
    expect(await getTask(app, creator.token, task.id)).toEqual(stillResponsible);
    expect(await listActivity(app, creator.token, task.id)).toHaveLength(afterSuccessEvents.length);
  });

  it("restricts tag deletion to workspace owner/admin and logs task activity", async () => {
    const { app } = setup();
    const owner = await register(app, "tag-owner@example.com", "Owner");
    const admin = await register(app, "tag-admin@example.com", "Admin");
    const member = await register(app, "tag-member@example.com", "Member");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    await ensureWorkspaceMember(app, owner.token, team.id, member.id, "member");
    const visibleProject = await createProject(app, member.token, team.id, {
      name: "Visible",
      prefix: "vis",
    });
    const hiddenProject = await createProject(app, owner.token, team.id, {
      name: "Hidden",
      prefix: "hid",
    });
    const sharedTag = await createTag(app, owner.token, team.id, { name: "Shared" });
    const keptTag = await createTag(app, owner.token, team.id, { name: "Alpha" });
    const visibleTask = await createTask(app, member.token, visibleProject.id, {
      title: "Member task",
      tags: [sharedTag.id, keptTag.id],
    });
    const hiddenTask = await createTask(app, owner.token, hiddenProject.id, {
      title: "Secret task",
      tags: [sharedTag.id],
    });

    const memberDelete = await app.request(
      `/api/workspaces/${team.id}/tags/${sharedTag.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(memberDelete.status).toBe(403);
    expect(await memberDelete.json()).toEqual({ error: "forbidden" });
    expect((await getTask(app, owner.token, hiddenTask.id)).tagIds).toEqual([sharedTag.id]);
    expect((await getTask(app, member.token, visibleTask.id)).tagIds.sort()).toEqual(
      [keptTag.id, sharedTag.id].sort(),
    );

    const adminDelete = await app.request(
      `/api/workspaces/${team.id}/tags/${sharedTag.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminDelete.status).toBe(200);
    expect((await getTask(app, owner.token, hiddenTask.id)).tagIds).toEqual([]);
    expect((await getTask(app, member.token, visibleTask.id)).tagIds).toEqual([keptTag.id]);

    const visibleEvents = await listActivity(app, member.token, visibleTask.id);
    const visibleTagEvent = visibleEvents.find(
      (event) => event.type === "task_updated" && event.changes.tags !== undefined,
    );
    expect(visibleTagEvent).toMatchObject({
      actorId: admin.id,
      changes: { tags: { from: [keptTag.id, sharedTag.id], to: [keptTag.id] } },
    });

    const hiddenEvents = await listActivity(app, owner.token, hiddenTask.id);
    const hiddenTagEvent = hiddenEvents.find(
      (event) => event.type === "task_updated" && event.changes.tags !== undefined,
    );
    expect(hiddenTagEvent).toMatchObject({
      actorId: admin.id,
      changes: { tags: { from: [sharedTag.id], to: [] } },
    });
  });

  it("rejects dueTime without dueDate and clears dueTime when dueDate is cleared", async () => {
    const { app } = setup();
    const creator = await register(app, "due-creator@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Due dates",
      prefix: "due",
    });

    const createTimeOnly = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "No date", dueTime: "14:30" }, creator.token),
    );
    expect(createTimeOnly.status).toBe(400);
    expect(await createTimeOnly.json()).toEqual({ error: "invalid_input" });

    const createNullDateTime = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Null date", dueDate: null, dueTime: "14:30" }, creator.token),
    );
    expect(createNullDateTime.status).toBe(400);
    expect(await createNullDateTime.json()).toEqual({ error: "invalid_input" });

    const noDateTask = await createTask(app, creator.token, project.id, { title: "Undated" });
    const patchTimeOnly = await app.request(
      `/api/tasks/${noDateTask.id}`,
      methodRequest("PATCH", creator.token, { dueTime: "09:00" }),
    );
    expect(patchTimeOnly.status).toBe(400);
    expect(await patchTimeOnly.json()).toEqual({ error: "invalid_input" });
    expect((await getTask(app, creator.token, noDateTask.id)).dueTime).toBeNull();

    const scheduled = await createTask(app, creator.token, project.id, {
      title: "Scheduled",
      dueDate: "2026-02-10",
      dueTime: "14:30",
    });
    const clearDateKeepTime = await app.request(
      `/api/tasks/${scheduled.id}`,
      methodRequest("PATCH", creator.token, { dueDate: null, dueTime: "14:30" }),
    );
    expect(clearDateKeepTime.status).toBe(400);
    expect(await clearDateKeepTime.json()).toEqual({ error: "invalid_input" });
    expect(await getTask(app, creator.token, scheduled.id)).toMatchObject({
      dueDate: "2026-02-10",
      dueTime: "14:30",
    });

    const clearedDate = await updateTask(app, creator.token, scheduled.id, { dueDate: null });
    expect(clearedDate).toMatchObject({ dueDate: null, dueTime: null });
    const events = await listActivity(app, creator.token, scheduled.id);
    const clearEvent = events.find((event) => event.type === "task_updated");
    expect(clearEvent?.changes).toMatchObject({
      dueDate: { from: "2026-02-10", to: null },
      dueTime: { from: "14:30", to: null },
    });
  });

  it("blocks own_only manager from deleting a column with hidden tasks atomically", async () => {
    const { app } = setup();
    const creator = await register(app, "col-own-creator@example.com", "Creator");
    const limited = await register(app, "col-own-limited@example.com", "Limited");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, limited.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Column own only",
      prefix: "col",
    });

    const ownOnlyManager = await createRole(app, creator.token, project.id, {
      name: "Own manager",
      flags: { view_project: true, edit_tasks: true, manage_board: true },
      ownOnly: true,
    });
    await addProjectMember(app, creator.token, project.id, limited.id, ownOnlyManager.id);

    const defaults = await listColumns(app, creator.token, project.id);
    const todo = defaults[0] as ColumnDto;
    const inProgress = defaults[1] as ColumnDto;
    const ownTask = await createTask(app, limited.token, project.id, {
      title: "Own task",
      status: todo.id,
    });
    const hiddenTask = await createTask(app, creator.token, project.id, {
      title: "Hidden task",
      status: todo.id,
      assignees: [creator.id],
    });

    const blocked = await app.request(
      `/api/projects/${project.id}/columns/${todo.id}?moveTo=${inProgress.id}`,
      methodRequest("DELETE", limited.token),
    );
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: "forbidden" });

    const columnsAfterBlock = await listColumns(app, creator.token, project.id);
    expect(columnsAfterBlock.map((c) => c.id)).toContain(todo.id);
    expect((await getTask(app, creator.token, ownTask.id)).status).toBe(todo.id);
    expect((await getTask(app, creator.token, hiddenTask.id)).status).toBe(todo.id);
    expect(
      (await listActivity(app, creator.token, ownTask.id)).some(
        (event) => event.type === "task_updated" && event.changes.status !== undefined,
      ),
    ).toBe(false);
    expect(
      (await listActivity(app, creator.token, hiddenTask.id)).some(
        (event) => event.type === "task_updated" && event.changes.status !== undefined,
      ),
    ).toBe(false);

    const tempCol = await createColumn(app, limited.token, project.id, { name: "Temp" });
    const movedOwn = await updateTask(app, limited.token, ownTask.id, { status: tempCol.id });
    expect(movedOwn.status).toBe(tempCol.id);

    const allowed = await app.request(
      `/api/projects/${project.id}/columns/${tempCol.id}?moveTo=${inProgress.id}`,
      methodRequest("DELETE", limited.token),
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ ok: true });
    expect((await getTask(app, creator.token, ownTask.id)).status).toBe(inProgress.id);
    const columnsAfterAllowed = await listColumns(app, creator.token, project.id);
    expect(columnsAfterAllowed.map((c) => c.id)).not.toContain(tempCol.id);
  });

  it("checks child edit permissions and records parentId history on hard delete", async () => {
    const { app, db, clock } = setup();
    const creator = await register(app, "del-own-creator@example.com", "Creator");
    const limited = await register(app, "del-own-limited@example.com", "Limited");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, limited.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Hard delete own only",
      prefix: "hdl",
    });

    const ownOnlyManager = await createRole(app, creator.token, project.id, {
      name: "Own manager",
      flags: { view_project: true, edit_tasks: true, manage_board: true },
      ownOnly: true,
    });
    await addProjectMember(app, creator.token, project.id, limited.id, ownOnlyManager.id);

    const parent = await createTask(app, limited.token, project.id, { title: "Parent" });
    const ownChild = await createTask(app, limited.token, project.id, {
      title: "Own child",
      parentId: parent.id,
    });
    const hiddenChild = await createTask(app, creator.token, project.id, {
      title: "Hidden child",
      parentId: parent.id,
      assignees: [creator.id],
    });
    const initialOwnUpdatedAt = ownChild.updatedAt;
    const initialHiddenUpdatedAt = hiddenChild.updatedAt;

    clock.current = new Date("2026-02-05T00:00:00.000Z");
    const blocked = await app.request(
      `/api/tasks/${parent.id}?hard=true`,
      methodRequest("DELETE", limited.token),
    );
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: "forbidden" });

    expect((await getTask(app, creator.token, parent.id)).id).toBe(parent.id);
    const ownChildAfterBlock = await getTask(app, creator.token, ownChild.id);
    const hiddenChildAfterBlock = await getTask(app, creator.token, hiddenChild.id);
    expect(ownChildAfterBlock.parentId).toBe(parent.id);
    expect(ownChildAfterBlock.updatedAt).toBe(initialOwnUpdatedAt);
    expect(hiddenChildAfterBlock.parentId).toBe(parent.id);
    expect(hiddenChildAfterBlock.updatedAt).toBe(initialHiddenUpdatedAt);
    expect(
      (await listActivity(app, creator.token, ownChild.id)).some(
        (event) => event.type === "task_updated" && event.changes.parentId !== undefined,
      ),
    ).toBe(false);
    expect(
      (await listActivity(app, creator.token, hiddenChild.id)).some(
        (event) => event.type === "task_updated" && event.changes.parentId !== undefined,
      ),
    ).toBe(false);
    const deletedEventsAfterBlock = db
      .prepare("SELECT COUNT(*) AS count FROM activity_events WHERE type = 'task_deleted'")
      .get() as { count: number } | undefined;
    expect(Number(deletedEventsAfterBlock?.count)).toBe(0);

    const soloParent = await createTask(app, limited.token, project.id, { title: "Solo parent" });
    const allowedChild = await createTask(app, limited.token, project.id, {
      title: "Allowed child",
      parentId: soloParent.id,
    });

    clock.current = new Date("2026-02-06T00:00:00.000Z");
    const allowed = await app.request(
      `/api/tasks/${soloParent.id}?hard=true`,
      methodRequest("DELETE", limited.token),
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ ok: true });

    const missingParent = await app.request(`/api/tasks/${soloParent.id}`, {
      headers: authHeaders(limited.token),
    });
    expect(missingParent.status).toBe(404);
    expect(await missingParent.json()).toEqual({ error: "task_not_found" });

    const detachedChild = await getTask(app, limited.token, allowedChild.id);
    expect(detachedChild.parentId).toBeNull();
    expect(detachedChild.updatedAt).toBe("2026-02-06T00:00:00.000Z");
    const childEvents = await listActivity(app, limited.token, allowedChild.id);
    const detachEvent = childEvents.find(
      (event) => event.type === "task_updated" && event.changes.parentId !== undefined,
    );
    expect(detachEvent).toMatchObject({
      actorId: limited.id,
      changes: { parentId: { from: soloParent.id, to: null } },
    });
  });

  it("creates, validates, updates, records activity, and resets task color", async () => {
    const { app } = setup();
    const creator = await register(app, "color-creator@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Colors",
      prefix: "CLR",
    });

    const defaultTask = await createTask(app, creator.token, project.id, {
      title: "Default color",
    });
    expect(defaultTask.color).toBeNull();

    const colored = await createTask(app, creator.token, project.id, {
      title: "Colored task",
      color: "  #3e63dd  ",
    });
    expect(colored.color).toBe("#3e63dd");

    const invalidType = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Bad type", color: 123 }, creator.token),
    );
    expect(invalidType.status).toBe(400);
    expect(await invalidType.json()).toEqual({ error: "invalid_input" });

    const tooLong = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Too long", color: "a".repeat(33) }, creator.token),
    );
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual({ error: "invalid_input" });

    const updated = await updateTask(app, creator.token, defaultTask.id, { color: "#30a46c" });
    expect(updated.color).toBe("#30a46c");
    expect((await getTask(app, creator.token, defaultTask.id)).color).toBe("#30a46c");

    const invalidPatch = await app.request(
      `/api/tasks/${defaultTask.id}`,
      methodRequest("PATCH", creator.token, { color: "a".repeat(33) }),
    );
    expect(invalidPatch.status).toBe(400);
    expect(await invalidPatch.json()).toEqual({ error: "invalid_input" });
    expect((await getTask(app, creator.token, defaultTask.id)).color).toBe("#30a46c");

    const reset = await updateTask(app, creator.token, defaultTask.id, { color: null });
    expect(reset.color).toBeNull();
    expect((await getTask(app, creator.token, defaultTask.id)).color).toBeNull();

    const events = await listActivity(app, creator.token, defaultTask.id);
    expect(events.some((event) => event.changes.color?.to === "#30a46c")).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === "task_updated" &&
          event.changes.color?.from === "#30a46c" &&
          event.changes.color?.to === null,
      ),
    ).toBe(true);
  });

  it("persists pinned state, sorts pinned first, and duplicates tasks", async () => {
    const { app } = setup();
    const owner = await register(app, "dup-owner@example.com", "Owner");
    const reader = await register(app, "dup-reader@example.com", "Reader");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, reader.id, "member");
    const project = await createProject(app, owner.token, team.id, {
      name: "Duplicate & Pin",
      prefix: "DP",
    });
    const rolesRes = await app.request(`/api/projects/${project.id}/roles`, {
      headers: authHeaders(owner.token),
    });
    const rolesBody = (await rolesRes.json()) as { roles: { id: string; preset: string }[] };
    const viewerRole = rolesBody.roles.find((role) => role.preset === "viewer")!;
    await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: reader.id, roleId: viewerRole.id }, owner.token),
    );

    const tagRes = await app.request(
      `/api/workspaces/${team.id}/tags`,
      jsonRequest({ name: "Urgent", color: "#e5484d" }, owner.token),
    );
    const tag = ((await tagRes.json()) as { tag: { id: string } }).tag;

    const fieldRes = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Category", type: "text" }, owner.token),
    );
    const field = ((await fieldRes.json()) as { field: { id: string } }).field;
    await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PUT", owner.token, {
        fields: [{ fieldId: field.id, visible: true, showOnCard: true, position: 0 }],
      }),
    );

    const first = await createTask(app, owner.token, project.id, { title: "First task" });
    const second = await createTask(app, owner.token, project.id, {
      title: "Second task",
      description: "Detailed notes",
      priority: "high",
      color: "#3e63dd",
      dueDate: "2026-12-30",
      dueTime: "15:00",
      assignees: [owner.id, reader.id],
      responsible: owner.id,
      tagIds: [tag.id],
      pinned: false,
    });
    expect(first.pinned).toBe(false);
    expect(second.pinned).toBe(false);

    const invalidPin = await app.request(
      `/api/tasks/${second.id}`,
      methodRequest("PATCH", owner.token, { pinned: "yes" }),
    );
    expect(invalidPin.status).toBe(400);

    const pinnedSecond = await updateTask(app, owner.token, second.id, { pinned: true });
    expect(pinnedSecond.pinned).toBe(true);

    const boardRes = await app.request(`/api/projects/${project.id}/board`, {
      headers: authHeaders(owner.token),
    });
    expect(boardRes.status).toBe(200);
    const boardJson = (await boardRes.json()) as {
      board: { columns: { tasks: TaskDto[] }[] };
    };
    expect(boardJson.board.columns[0]?.tasks.map((item) => item.id)).toEqual([second.id, first.id]);

    const pinEvents = await listActivity(app, owner.token, second.id);
    expect(
      pinEvents.some(
        (event) =>
          event.type === "task_updated" &&
          event.changes.pinned?.from === false &&
          event.changes.pinned?.to === true,
      ),
    ).toBe(true);

    await app.request(
      `/api/tasks/${second.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "Backend" } }),
    );
    const clRes = await app.request(
      `/api/tasks/${second.id}/checklists`,
      jsonRequest({ title: "Release steps" }, owner.token),
    );
    const checklist = ((await clRes.json()) as { checklist: { id: string } }).checklist;
    await app.request(
      `/api/tasks/${second.id}/checklists/${checklist.id}/items`,
      jsonRequest({ title: "Run tests", done: true }, owner.token),
    );
    await app.request(
      `/api/tasks/${second.id}/comments`,
      jsonRequest({ body: "Should not be copied" }, owner.token),
    );

    const readerDup = await app.request(
      `/api/tasks/${second.id}/duplicate`,
      methodRequest("POST", reader.token, {}),
    );
    expect(readerDup.status).toBe(403);

    const dupRes = await app.request(
      `/api/tasks/${second.id}/duplicate`,
      methodRequest("POST", owner.token, {}),
    );
    expect(dupRes.status).toBe(201);
    const duplicated = ((await dupRes.json()) as { task: TaskDto }).task;
    expect(duplicated.id).not.toBe(second.id);
    expect(duplicated.humanId).not.toBe(second.humanId);
    expect(duplicated.title).toBe("Second task (копия)");
    expect(duplicated.description).toBe("Detailed notes");
    expect(duplicated.priority).toBe("high");
    expect(duplicated.color).toBe("#3e63dd");
    expect(duplicated.pinned).toBe(false);
    expect(duplicated.completedAt).toBeNull();
    expect(duplicated.archivedAt).toBeNull();
    expect(duplicated.columnId).toBe(second.columnId);
    expect(duplicated.dueDate).toBe("2026-12-30");
    expect(duplicated.dueTime).toBe("15:00");
    expect(duplicated.assignees).toEqual([owner.id, reader.id].sort());
    expect(duplicated.responsible).toBe(owner.id);
    expect(duplicated.tagIds).toEqual([tag.id]);
    expect(duplicated.checklists).toHaveLength(1);
    expect(duplicated.checklists[0]?.title).toBe("Release steps");
    expect(
      duplicated.checklists[0]?.items.map((item) => ({ title: item.title, done: item.done })),
    ).toEqual([{ title: "Run tests", done: true }]);

    const dupFieldsRes = await app.request(`/api/tasks/${duplicated.id}/fields`, {
      headers: authHeaders(owner.token),
    });
    expect(await dupFieldsRes.json()).toMatchObject({
      fieldValues: { [field.id]: "Backend" },
    });

    const dupCommentsRes = await app.request(`/api/tasks/${duplicated.id}/comments`, {
      headers: authHeaders(owner.token),
    });
    expect(await dupCommentsRes.json()).toEqual({ comments: [] });

    const dupActivity = await listActivity(app, owner.token, duplicated.id);
    expect(dupActivity).toHaveLength(1);
    expect(dupActivity[0]?.type).toBe("task_created");
  });

  it("uploads, serves with ETag, replaces, duplicates and cleans up task covers", async () => {
    const { app, db, wallpapersDir } = setup();
    const owner = await register(app, "cover-owner@example.com", "Owner");
    const reader = await register(app, "cover-reader@example.com", "Reader");
    const outsider = await register(app, "cover-outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token, "Cover Team");
    await ensureWorkspaceMember(app, owner.token, team.id, reader.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Cover Proj",
      prefix: "CVR",
    });
    const roles = await listRoles(app, owner.token, project.id);
    const viewerRole = roleByPreset(roles, "viewer");
    await addProjectMember(app, owner.token, project.id, reader.id, viewerRole.id);
    const task = await createTask(app, owner.token, project.id, { title: "Covered task" });
    expect(task.coverVersion).toBeNull();
    expect(task.coverUrl).toBeNull();

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    // Missing cover returns 404 on GET and DELETE
    const missingRes = await app.request(`/api/tasks/${task.id}/cover`, {
      headers: authHeaders(owner.token),
    });
    expect(missingRes.status).toBe(404);
    const missingDel = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(missingDel.status).toBe(404);

    // Permission checks: reader cannot upload, outsider gets 404
    const readerPut = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(reader.token), "content-type": "image/png" },
      body: png,
    });
    expect(readerPut.status).toBe(403);
    const outsiderGet = await app.request(`/api/tasks/${task.id}/cover`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderGet.status).toBe(404);

    // Invalid MIME / spoofed signature / oversized
    const badMime = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/gif" },
      body: png,
    });
    expect(badMime.status).toBe(400);
    const spoofed = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: jpeg,
    });
    expect(spoofed.status).toBe(400);
    const emptyBody = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: new Uint8Array(),
    });
    expect(emptyBody.status).toBe(400);
    const oversized = new Uint8Array(TASK_COVER_MAX_SIZE_BYTES + 1);
    oversized.set(png, 0);
    const tooLarge = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: oversized,
    });
    expect(tooLarge.status).toBe(413);

    // Upload valid PNG cover
    const putPng = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: png,
    });
    expect(putPng.status).toBe(200);
    const putPngJson = (await putPng.json()) as TaskCoverResponse;
    expect(putPngJson.cover.mime).toBe("image/png");
    expect(putPngJson.cover.size).toBe(png.length);
    expect(putPngJson.task.coverVersion).toBe(putPngJson.cover.checksum);
    expect(putPngJson.task.coverUrl).toBe(
      `/api/tasks/${task.id}/cover?v=${putPngJson.cover.checksum}`,
    );

    const coversDir = join(wallpapersDir, "task-covers");
    const pngKey = (
      db.prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?").get(task.id) as {
        storage_key: string;
      }
    ).storage_key;
    expect(existsSync(join(coversDir, pngKey))).toBe(true);
    expect(readdirSync(coversDir)).toHaveLength(1);

    // Reader can GET cover + ETag 304
    const getCover = await app.request(`/api/tasks/${task.id}/cover`, {
      headers: authHeaders(reader.token),
    });
    expect(getCover.status).toBe(200);
    expect(getCover.headers.get("content-type")).toBe("image/png");
    expect(getCover.headers.get("x-content-type-options")).toBe("nosniff");
    const etag = getCover.headers.get("etag");
    expect(etag).toBe(`"${putPngJson.cover.checksum}"`);
    expect(new Uint8Array(await getCover.arrayBuffer())).toEqual(png);

    const notModified = await app.request(`/api/tasks/${task.id}/cover`, {
      headers: { ...authHeaders(reader.token), "if-none-match": etag! },
    });
    expect(notModified.status).toBe(304);

    // Replace cover with JPEG removes old file
    const putJpeg = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/jpeg" },
      body: jpeg,
    });
    expect(putJpeg.status).toBe(200);
    const putJpegJson = (await putJpeg.json()) as TaskCoverResponse;
    const jpegKey = (
      db.prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?").get(task.id) as {
        storage_key: string;
      }
    ).storage_key;
    expect(jpegKey).not.toBe(pngKey);
    expect(existsSync(join(coversDir, pngKey))).toBe(false);
    expect(existsSync(join(coversDir, jpegKey))).toBe(true);
    expect(readdirSync(coversDir)).toHaveLength(1);

    // Duplicate task shares the cover storage reference with refcount.
    const dupRes = await app.request(
      `/api/tasks/${task.id}/duplicate`,
      methodRequest("POST", owner.token, {}),
    );
    expect(dupRes.status).toBe(201);
    const duplicated = ((await dupRes.json()) as { task: TaskDto }).task;
    expect(duplicated.coverVersion).toBe(putJpegJson.cover.checksum);
    expect(duplicated.coverUrl).toBe(
      `/api/tasks/${duplicated.id}/cover?v=${duplicated.coverVersion}`,
    );
    expect(readdirSync(coversDir)).toHaveLength(1);
    expect(
      db.prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?").get(duplicated.id),
    ).toEqual({ storage_key: jpegKey });
    expect(
      db.prepare("SELECT ref_count FROM task_cover_refs WHERE storage_key = ?").get(jpegKey),
    ).toEqual({ ref_count: 2 });

    // Delete cover on original keeps duplicate cover intact.
    const readerDelete = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "DELETE",
      headers: authHeaders(reader.token),
    });
    expect(readerDelete.status).toBe(403);
    const delCover = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(delCover.status).toBe(200);
    expect(((await delCover.json()) as { task: TaskDto }).task.coverUrl).toBeNull();
    expect(existsSync(join(coversDir, jpegKey))).toBe(true);
    expect(
      db.prepare("SELECT ref_count FROM task_cover_refs WHERE storage_key = ?").get(jpegKey),
    ).toEqual({ ref_count: 1 });
    expect(readdirSync(coversDir)).toHaveLength(1);

    // Upload valid WebP cover
    const putWebp = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/webp" },
      body: webp,
    });
    expect(putWebp.status).toBe(200);
    expect(((await putWebp.json()) as TaskCoverResponse).cover.mime).toBe("image/webp");
    expect(readdirSync(coversDir)).toHaveLength(2);
    const delWebp = await app.request(`/api/tasks/${task.id}/cover`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(delWebp.status).toBe(200);
    expect(readdirSync(coversDir)).toHaveLength(1);

    // Hard delete duplicate removes its cover file
    const hardDel = await app.request(`/api/tasks/${duplicated.id}?hard=true`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(hardDel.status).toBe(200);
    expect(readdirSync(coversDir)).toHaveLength(0);

    // Delete project and workspace clean up remaining task cover files
    const projectTask = await createTask(app, owner.token, project.id, { title: "Proj cleanup" });
    await app.request(`/api/tasks/${projectTask.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: png,
    });
    expect(readdirSync(coversDir)).toHaveLength(1);
    const delProj = await app.request(`/api/projects/${project.id}`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(delProj.status).toBe(200);
    expect(readdirSync(coversDir)).toHaveLength(0);

    const project2 = await createProject(app, owner.token, team.id, {
      name: "Cover Proj 2",
      prefix: "CV2",
    });
    const wsTask = await createTask(app, owner.token, project2.id, { title: "WS cleanup" });
    await app.request(`/api/tasks/${wsTask.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: png,
    });
    expect(readdirSync(coversDir)).toHaveLength(1);
    const delWs = await app.request(`/api/workspaces/${team.id}`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(delWs.status).toBe(200);
    expect(readdirSync(coversDir)).toHaveLength(0);
  });

  it("mirrors tasks with bidirectional content sync, permissions and workspace scope", async () => {
    const { app, db, wallpapersDir } = setup();
    const owner = await register(app, "mirror-owner@example.com", "Owner");
    const reader = await register(app, "mirror-reader@example.com", "Reader");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, reader.id, "member");
    const projectA = await createProject(app, owner.token, team.id, {
      name: "Mirror A",
      prefix: "MA",
    });
    const projectB = await createProject(app, owner.token, team.id, {
      name: "Mirror B",
      prefix: "MB",
    });
    const rolesA = await listRoles(app, owner.token, projectA.id);
    const rolesB = await listRoles(app, owner.token, projectB.id);
    await addProjectMember(
      app,
      owner.token,
      projectA.id,
      reader.id,
      roleByPreset(rolesA, "member").id,
    );
    await addProjectMember(
      app,
      owner.token,
      projectB.id,
      reader.id,
      roleByPreset(rolesB, "viewer").id,
    );
    const tagRes = await app.request(
      `/api/workspaces/${team.id}/tags`,
      jsonRequest({ name: "Shared tag", color: "#3e63dd" }, owner.token),
    );
    const tag = ((await tagRes.json()) as { tag: { id: string } }).tag;
    const fieldRes = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Platform", type: "text" }, owner.token),
    );
    const field = ((await fieldRes.json()) as { field: { id: string } }).field;
    for (const project of [projectA, projectB]) {
      await app.request(
        `/api/projects/${project.id}/fields`,
        methodRequest("PUT", owner.token, {
          fields: [{ fieldId: field.id, visible: true, showOnCard: true, position: 0 }],
        }),
      );
    }
    const placeholder = await createTask(app, owner.token, projectB.id, { title: "Placeholder" });
    expect(placeholder.mirrorOfTaskId).toBeNull();
    const columnsA = await listColumns(app, owner.token, projectA.id);
    const columnsB = await listColumns(app, owner.token, projectB.id);
    const original = await createTask(app, owner.token, projectA.id, {
      title: "Original",
      description: "Initial description",
      priority: "high",
      color: "#3e63dd",
      dueDate: "2026-12-31",
      dueTime: "12:30",
      assignees: [owner.id, reader.id],
      responsible: owner.id,
      tagIds: [tag.id],
      columnId: columnsA[0]!.id,
    });
    const coverPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const coverRes = await app.request(`/api/tasks/${original.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: coverPng,
    });
    expect(coverRes.status).toBe(200);
    const coverBody = (await coverRes.json()) as TaskCoverResponse;
    await app.request(
      `/api/tasks/${original.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "Backend" } }),
    );
    const mirrorRes = await app.request(
      `/api/tasks/${original.id}/mirror`,
      methodRequest("POST", owner.token, {
        projectId: projectB.id,
        columnId: columnsB[1]!.id,
      }),
    );
    expect(mirrorRes.status).toBe(201);
    const mirror = ((await mirrorRes.json()) as { task: TaskDto }).task;
    expect(mirror.id).not.toBe(original.id);
    expect(mirror.mirrorOfTaskId).toBe(original.id);
    expect(mirror.projectId).toBe(projectB.id);
    expect(mirror.columnId).toBe(columnsB[1]!.id);
    expect(mirror.title).toBe("Original");
    expect(mirror.description).toBe("Initial description");
    expect(mirror.priority).toBe("high");
    expect(mirror.color).toBe("#3e63dd");
    expect(mirror.dueDate).toBe("2026-12-31");
    expect(mirror.dueTime).toBe("12:30");
    expect(mirror.assignees).toEqual([owner.id, reader.id].sort());
    expect(mirror.responsible).toBe(owner.id);
    expect(mirror.tagIds).toEqual([tag.id]);
    expect(mirror.coverVersion).toBe(coverBody.cover.checksum);

    const mirrorFieldsRes = await app.request(`/api/tasks/${mirror.id}/fields`, {
      headers: authHeaders(owner.token),
    });
    expect(await mirrorFieldsRes.json()).toMatchObject({
      fieldValues: { [field.id]: "Backend" },
    });

    const coversDir = join(wallpapersDir, "task-covers");
    const mirrorCoverKey = (
      db
        .prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?")
        .get(original.id) as {
        storage_key: string;
      }
    ).storage_key;
    expect(
      db.prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?").get(mirror.id),
    ).toEqual({ storage_key: mirrorCoverKey });
    expect(
      db.prepare("SELECT ref_count FROM task_cover_refs WHERE storage_key = ?").get(mirrorCoverKey),
    ).toEqual({ ref_count: 2 });
    expect(readdirSync(coversDir)).toHaveLength(1);
    const sharedCoverPng = new Uint8Array([...coverPng, 1]);
    const sharedCoverRes = await app.request(`/api/tasks/${mirror.id}/cover`, {
      method: "PUT",
      headers: { ...authHeaders(owner.token), "content-type": "image/png" },
      body: sharedCoverPng,
    });
    expect(sharedCoverRes.status).toBe(200);
    const sharedCoverBody = (await sharedCoverRes.json()) as TaskCoverResponse;
    const sharedCoverKey = (
      db
        .prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?")
        .get(original.id) as {
        storage_key: string;
      }
    ).storage_key;
    expect(
      db.prepare("SELECT storage_key FROM task_cover_assets WHERE task_id = ?").get(mirror.id),
    ).toEqual({ storage_key: sharedCoverKey });
    expect(
      db.prepare("SELECT ref_count FROM task_cover_refs WHERE storage_key = ?").get(sharedCoverKey),
    ).toEqual({ ref_count: 2 });
    expect(existsSync(join(coversDir, mirrorCoverKey))).toBe(false);
    expect(readdirSync(coversDir)).toHaveLength(1);

    // A user who can view the mirror project but not the original project gets no root id leak.
    const hiddenReader = await register(app, "mirror-hidden@example.com", "Hidden");
    await ensureWorkspaceMember(app, owner.token, team.id, hiddenReader.id, "member");
    await addProjectMember(
      app,
      owner.token,
      projectB.id,
      hiddenReader.id,
      roleByPreset(rolesB, "viewer").id,
    );
    expect((await getTask(app, hiddenReader.token, mirror.id)).mirrorOfTaskId).toBeNull();
    const hiddenOriginal = await app.request(`/api/tasks/${original.id}`, {
      headers: authHeaders(hiddenReader.token),
    });
    expect(hiddenOriginal.status).toBe(404);
    const hiddenActivity = await listActivity(app, hiddenReader.token, mirror.id);
    const hiddenCreate = hiddenActivity.find(
      (event) => event.type === "task_created" && event.changes.mirrorOfTaskId !== undefined,
    );
    expect(hiddenCreate?.changes.mirrorOfTaskId).toEqual({ from: null, to: null });
    expect(sharedCoverBody.cover.checksum).toBeTruthy();

    // Repeated creation in the same target column is deduplicated.
    const repeatRes = await app.request(
      `/api/tasks/${original.id}/mirror`,
      methodRequest("POST", owner.token, {
        projectId: projectB.id,
        columnId: columnsB[1]!.id,
      }),
    );
    expect(repeatRes.status).toBe(201);
    expect(((await repeatRes.json()) as { task: TaskDto }).task.id).toBe(mirror.id);

    // A mirror cannot be used as the source for another mirror.
    const secondMirrorRes = await app.request(
      `/api/tasks/${mirror.id}/mirror`,
      methodRequest("POST", owner.token, {
        projectId: projectA.id,
        columnId: columnsA[1]!.id,
      }),
    );
    expect(secondMirrorRes.status).toBe(400);
    expect(await secondMirrorRes.json()).toMatchObject({ error: "mirror_not_root" });
    const rootMirrorRes = await app.request(
      `/api/tasks/${original.id}/mirror`,
      methodRequest("POST", owner.token, {
        projectId: projectA.id,
        columnId: columnsA[1]!.id,
      }),
    );
    expect(rootMirrorRes.status).toBe(201);
    const secondMirror = ((await rootMirrorRes.json()) as { task: TaskDto }).task;
    expect(secondMirror.mirrorOfTaskId).toBe(original.id);

    // Content syncs in both directions, independent status/completion.
    await updateTask(app, owner.token, original.id, {
      title: "Updated original",
      description: "Updated description",
      priority: "urgent",
      color: "#30a46c",
      dueDate: "2027-01-15",
      dueTime: "09:00",
    });
    const mirrorAfterOriginal = await getTask(app, owner.token, mirror.id);
    expect(mirrorAfterOriginal.title).toBe("Updated original");
    expect(mirrorAfterOriginal.description).toBe("Updated description");
    expect(mirrorAfterOriginal.priority).toBe("urgent");
    expect(mirrorAfterOriginal.color).toBe("#30a46c");
    expect(mirrorAfterOriginal.dueDate).toBe("2027-01-15");
    expect(mirrorAfterOriginal.dueTime).toBe("09:00");
    const secondAfterOriginal = await getTask(app, owner.token, secondMirror.id);
    expect(secondAfterOriginal.title).toBe("Updated original");

    await updateTask(app, owner.token, mirror.id, {
      title: "From mirror",
      color: "#e5484d",
    });
    expect((await getTask(app, owner.token, original.id)).title).toBe("From mirror");
    expect((await getTask(app, owner.token, original.id)).color).toBe("#e5484d");
    expect((await getTask(app, owner.token, mirror.id)).title).toBe("From mirror");

    // Field values sync through mirrors and only for enabled target fields.
    await app.request(
      `/api/tasks/${original.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "Platform" } }),
    );
    const mirrorFieldsAfter = await app.request(`/api/tasks/${mirror.id}/fields`, {
      headers: authHeaders(owner.token),
    });
    expect(await mirrorFieldsAfter.json()).toMatchObject({
      fieldValues: { [field.id]: "Platform" },
    });
    const mirrorFieldActivity = await listActivity(app, owner.token, mirror.id);
    expect(
      mirrorFieldActivity.some(
        (event) =>
          event.type === "task_updated" &&
          event.actorId === owner.id &&
          event.changes.fieldValues !== undefined &&
          JSON.stringify(event.changes.fieldValues.to) ===
            JSON.stringify({ [field.id]: "Platform" }),
      ),
    ).toBe(true);
    await app.request(
      `/api/tasks/${mirror.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "Mobile" } }),
    );
    const originalFieldsAfter = await app.request(`/api/tasks/${original.id}/fields`, {
      headers: authHeaders(owner.token),
    });
    expect(await originalFieldsAfter.json()).toMatchObject({
      fieldValues: { [field.id]: "Mobile" },
    });
    const originalFieldActivity = await listActivity(app, owner.token, original.id);
    expect(
      originalFieldActivity.some(
        (event) =>
          event.type === "task_updated" &&
          event.actorId === owner.id &&
          event.changes.fieldValues !== undefined &&
          JSON.stringify(event.changes.fieldValues.to) === JSON.stringify({ [field.id]: "Mobile" }),
      ),
    ).toBe(true);

    // Moving/completing the mirror does not affect the original.
    await updateTask(app, owner.token, mirror.id, { columnId: columnsB[0]!.id });
    await taskAction(app, owner.token, mirror.id, "complete");
    const originalIndependent = await getTask(app, owner.token, original.id);
    expect(originalIndependent.columnId).toBe(columnsA[0]!.id);
    expect(originalIndependent.completedAt).toBeNull();
    expect((await getTask(app, owner.token, mirror.id)).completedAt).not.toBeNull();

    // Viewer in target project cannot edit the mirror -> whole update rolls back.
    const denied = await app.request(
      `/api/tasks/${original.id}`,
      methodRequest("PATCH", reader.token, { title: "Should not apply" }),
    );
    expect(denied.status).toBe(403);
    expect((await getTask(app, owner.token, original.id)).title).toBe("From mirror");

    // Soft delete of the original is denied when the user cannot edit a mirror, without
    // detaching the group or writing activity into inaccessible projects.
    const mirrorActivityBeforeDelete = await listActivity(app, owner.token, mirror.id);
    const deniedDelete = await app.request(`/api/tasks/${original.id}`, {
      method: "DELETE",
      headers: authHeaders(reader.token),
    });
    expect(deniedDelete.status).toBe(403);
    expect((await getTask(app, owner.token, original.id)).archivedAt).toBeNull();
    expect((await getTask(app, owner.token, mirror.id)).mirrorOfTaskId).toBe(original.id);
    expect(await listActivity(app, owner.token, mirror.id)).toEqual(mirrorActivityBeforeDelete);

    // Cross-workspace mirrors are rejected.
    const otherTeam = await createTeam(app, owner.token, "Other Team");
    const otherProject = await createProject(app, owner.token, otherTeam.id, {
      name: "Other",
      prefix: "OTH",
    });
    const otherTask = await createTask(app, owner.token, otherProject.id, { title: "Other task" });
    const otherColumns = await listColumns(app, owner.token, otherProject.id);
    const crossRes = await app.request(
      `/api/tasks/${original.id}/mirror`,
      methodRequest("POST", owner.token, {
        projectId: otherProject.id,
        columnId: otherColumns[0]?.id ?? otherTask.columnId,
      }),
    );
    expect(crossRes.status).toBe(400);
    expect(await crossRes.json()).toEqual({ error: "mirror_cross_workspace" });

    // Hard delete breaks the relation through ON DELETE SET NULL without deleting mirrors.
    const deleteRes = await app.request(`/api/tasks/${original.id}?hard=true`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(deleteRes.status).toBe(200);
    const orphanMirror = await getTask(app, owner.token, mirror.id);
    expect(orphanMirror.mirrorOfTaskId).toBeNull();
    const orphanSecond = await getTask(app, owner.token, secondMirror.id);
    expect(orphanSecond.mirrorOfTaskId).toBeNull();
    expect(
      db.prepare("SELECT 1 AS ok FROM task_cover_refs WHERE storage_key = ?").get(sharedCoverKey),
    ).toEqual({ ok: 1 });
    expect(existsSync(join(coversDir, sharedCoverKey))).toBe(true);
    expect(existsSync(wallpapersDir)).toBe(true);
  });

  it("copies and synchronizes only fields enabled in both mirror projects", async () => {
    const { app, db } = setup();
    const owner = await register(app, "mirror-fields@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const sourceProject = await createProject(app, owner.token, team.id, {
      name: "Source",
      prefix: "SRC",
    });
    const targetProject = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "DST",
    });
    const response = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Secret", type: "text" }, owner.token),
    );
    const field = ((await response.json()) as { field: { id: string } }).field;
    const setting = db.prepare(
      "INSERT INTO project_field_settings (workspace_id, project_id, field_id) VALUES (?, ?, ?)",
    );
    setting.run(team.id, sourceProject.id, field.id);
    setting.run(team.id, targetProject.id, field.id);
    const original = await createTask(app, owner.token, sourceProject.id, { title: "Original" });
    await app.request(
      `/api/tasks/${original.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "secret" } }),
    );
    db.prepare("DELETE FROM project_field_settings WHERE project_id = ? AND field_id = ?").run(
      sourceProject.id,
      field.id,
    );
    const created = await app.request(
      `/api/tasks/${original.id}/mirror`,
      methodRequest("POST", owner.token, { projectId: targetProject.id }),
    );
    expect(created.status).toBe(201);
    const mirror = ((await created.json()) as { task: TaskDto }).task;
    const readValue = db.prepare(
      "SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?",
    );
    expect(readValue.get(mirror.id, field.id)).toBeUndefined();
    await app.request(
      `/api/tasks/${mirror.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "target" } }),
    );
    expect(readValue.get(original.id, field.id)).toEqual({ value: '"secret"' });
    setting.run(team.id, sourceProject.id, field.id);
    db.prepare("DELETE FROM project_field_settings WHERE project_id = ? AND field_id = ?").run(
      targetProject.id,
      field.id,
    );
    await app.request(
      `/api/tasks/${original.id}/fields`,
      methodRequest("PUT", owner.token, { values: { [field.id]: "source" } }),
    );
    expect(readValue.get(mirror.id, field.id)).toEqual({ value: '"target"' });
    setting.run(team.id, targetProject.id, field.id);
    await app.request(
      `/api/tasks/${original.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "shared" } }),
    );
    expect(readValue.get(mirror.id, field.id)).toEqual({ value: '"shared"' });
    await app.request(
      `/api/tasks/${mirror.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: "reverse" } }),
    );
    expect(readValue.get(original.id, field.id)).toEqual({ value: '"reverse"' });
    db.prepare(
      "INSERT OR IGNORE INTO board_automation_settings (workspace_id, project_id) VALUES (?, ?)",
    ).run(team.id, targetProject.id);
    db.prepare(
      "INSERT INTO board_automation_required_fields (workspace_id, project_id, field_id) VALUES (?, ?, ?)",
    ).run(team.id, targetProject.id, field.id);
    const cleared = await app.request(
      `/api/tasks/${original.id}/fields`,
      methodRequest("PATCH", owner.token, { values: { [field.id]: null } }),
    );
    expect(cleared.status).toBe(400);
    expect(readValue.get(original.id, field.id)).toEqual({ value: '"reverse"' });
    expect(readValue.get(mirror.id, field.id)).toEqual({ value: '"reverse"' });
    db.prepare("UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?").run(
      "Already synchronized",
      "2020-01-01T00:00:00.000Z",
      mirror.id,
    );
    await updateTask(app, owner.token, original.id, { title: "Already synchronized" });
    expect(db.prepare("SELECT updated_at FROM tasks WHERE id = ?").get(mirror.id)).toEqual({
      updated_at: "2020-01-01T00:00:00.000Z",
    });
  });

  it("revokes active task sessions across mirror peers when unassigning via a mirror", async () => {
    const revokedTaskUsers: { taskId: string; userId: string }[] = [];
    const revoker: SyncAccessRevoker = {
      revokeWorkspace: () => {},
      revokeUserInWorkspace: () => {},
      revokeProject: () => {},
      revokeUserInProject: () => {},
      revokeTask: () => {},
      revokeUserOnTask: (taskId, userId) => {
        revokedTaskUsers.push({ taskId, userId });
      },
      revokeNote: () => {},
      revokeView: () => {},
      revokeUser: () => {},
      revokeSession: () => {},
    };
    const { app } = setup({ syncAccessRevoker: revoker });
    const owner = await register(app, "mirror-rev-owner@example.com", "Owner");
    const worker = await register(app, "mirror-rev-worker@example.com", "Worker");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, worker.id, "member");
    const projectA = await createProject(app, owner.token, team.id, {
      name: "Revoke A",
      prefix: "RA",
    });
    const projectB = await createProject(app, owner.token, team.id, {
      name: "Revoke B",
      prefix: "RB",
    });
    const rolesA = await listRoles(app, owner.token, projectA.id);
    const rolesB = await listRoles(app, owner.token, projectB.id);
    await addProjectMember(
      app,
      owner.token,
      projectA.id,
      worker.id,
      roleByPreset(rolesA, "member").id,
    );
    await addProjectMember(
      app,
      owner.token,
      projectB.id,
      worker.id,
      roleByPreset(rolesB, "member").id,
    );
    const columnsB = await listColumns(app, owner.token, projectB.id);
    const original = await createTask(app, owner.token, projectA.id, {
      title: "Revoke original",
      assignees: [worker.id],
      responsible: worker.id,
    });
    const mirrorRes = await app.request(
      `/api/tasks/${original.id}/mirror`,
      methodRequest("POST", owner.token, {
        projectId: projectB.id,
        columnId: columnsB[0]!.id,
      }),
    );
    expect(mirrorRes.status).toBe(201);
    const mirror = ((await mirrorRes.json()) as { task: TaskDto }).task;

    await updateTask(app, owner.token, mirror.id, {
      assignees: [],
      responsible: null,
    });
    expect(revokedTaskUsers).toContainEqual({ taskId: mirror.id, userId: worker.id });
    expect(revokedTaskUsers).toContainEqual({ taskId: original.id, userId: worker.id });
  });
});

describe("done column archive batches", () => {
  it("archives active root done tasks with descendants in one batch and keeps old batches", async () => {
    const { app, clock } = setup();
    const creator = await register(app, "archive-creator@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Archive",
      prefix: "ARC",
    });
    const columns = await listColumns(app, creator.token, project.id);
    const todo = columns[0] as ColumnDto;
    const done = columns[2] as ColumnDto;

    const todoRoot = await createTask(app, creator.token, project.id, {
      title: "Todo root",
      columnId: todo.id,
    });
    const todoDoneChild = await createTask(app, creator.token, project.id, {
      title: "Child in done with todo parent",
      columnId: done.id,
      parentId: todoRoot.id,
    });
    const rootA = await createTask(app, creator.token, project.id, {
      title: "Done root A",
      columnId: done.id,
    });
    const childA = await createTask(app, creator.token, project.id, {
      title: "Child A",
      columnId: done.id,
      parentId: rootA.id,
    });
    const rootB = await createTask(app, creator.token, project.id, {
      title: "Done root B",
      columnId: done.id,
    });

    clock.current = new Date("2026-02-10T10:00:00.000Z");
    const first = await archiveDoneColumn(app, creator.token, project.id, done.id);
    expect(first.failures).toEqual([]);
    expect(first.archivedAt).toBe("2026-02-10T10:00:00.000Z");
    expect(first.archivedCount).toBe(3);
    expect([...first.archivedIds].sort()).toEqual([rootA.id, childA.id, rootB.id].sort());

    for (const id of [rootA.id, childA.id, rootB.id]) {
      expect((await getTask(app, creator.token, id)).archivedAt).toBe("2026-02-10T10:00:00.000Z");
    }
    expect((await getTask(app, creator.token, todoDoneChild.id)).archivedAt).toBeNull();
    expect((await getTask(app, creator.token, todoRoot.id)).archivedAt).toBeNull();
    expect(
      (await listActivity(app, creator.token, childA.id)).some(
        (event) =>
          event.type === "task_archived" &&
          event.actorId === creator.id &&
          event.taskId === childA.id,
      ),
    ).toBe(true);

    const rootC = await createTask(app, creator.token, project.id, {
      title: "Done root C",
      columnId: done.id,
    });
    clock.current = new Date("2026-02-11T10:00:00.000Z");
    const second = await archiveDoneColumn(app, creator.token, project.id, done.id);
    expect(second.failures).toEqual([]);
    expect(second.archivedCount).toBe(1);
    expect(second.archivedIds).toEqual([rootC.id]);
    expect(second.archivedAt).toBe("2026-02-11T10:00:00.000Z");
    expect((await getTask(app, creator.token, rootA.id)).archivedAt).toBe(
      "2026-02-10T10:00:00.000Z",
    );

    const archivedList = await listTasks(
      app,
      creator.token,
      project.id,
      `?archived=archived&status=${done.id}&sort=archivedAt:desc`,
    );
    expect(archivedList.total).toBe(4);
    expect(archivedList.tasks[0]?.id).toBe(rootC.id);
    expect(
      archivedList.tasks
        .slice(1)
        .map((item) => item.id)
        .sort(),
    ).toEqual([rootA.id, childA.id, rootB.id].sort());

    const repeat = await archiveDoneColumn(app, creator.token, project.id, done.id);
    expect(repeat).toEqual({
      archivedIds: [],
      archivedCount: 0,
      archivedAt: null,
      failures: [],
    });

    const restored = await taskAction(app, creator.token, rootA.id, "unarchive-tree");
    expect(restored.archivedAt).toBeNull();
    expect(restored.status).toBe(done.id);
    expect((await getTask(app, creator.token, childA.id)).archivedAt).toBeNull();
    const activeDone = await listTasks(
      app,
      creator.token,
      project.id,
      `?archived=active&status=${done.id}`,
    );
    expect(activeDone.tasks.map((item) => item.id).sort()).toEqual(
      [rootA.id, childA.id, todoDoneChild.id].sort(),
    );
    expect(
      (await listActivity(app, creator.token, childA.id)).some(
        (event) => event.type === "task_unarchived" && event.taskId === childA.id,
      ),
    ).toBe(true);
  });

  it("archives several summary sources with one operation timestamp and per-project rights", async () => {
    const { app, clock } = setup();
    const creator = await register(app, "archive-batch-owner@example.com", "Owner");
    const viewer = await register(app, "archive-batch-viewer@example.com", "Viewer");
    const teamA = await createTeam(app, creator.token, "Batch A");
    const teamB = await createTeam(app, creator.token, "Batch B");
    const projectA = await createProject(app, creator.token, teamA.id, {
      name: "Batch Alpha",
      prefix: "BTA",
    });
    const projectB = await createProject(app, creator.token, teamB.id, {
      name: "Batch Beta",
      prefix: "BTB",
    });
    const doneA = (await listColumns(app, creator.token, projectA.id)).find(
      (column) => column.isDoneColumn,
    ) as ColumnDto;
    const doneB = (await listColumns(app, creator.token, projectB.id)).find(
      (column) => column.isDoneColumn,
    ) as ColumnDto;
    const rootA = await createTask(app, creator.token, projectA.id, {
      title: "Batch A root",
      columnId: doneA.id,
    });
    const childA = await createTask(app, creator.token, projectA.id, {
      title: "Batch A child",
      columnId: doneA.id,
      parentId: rootA.id,
    });
    const rootB = await createTask(app, creator.token, projectB.id, {
      title: "Batch B root",
      columnId: doneB.id,
    });
    clock.current = new Date("2026-03-01T12:00:00.000Z");
    const response = await app.request(
      "/api/archive-done",
      methodRequest("POST", creator.token, {
        sources: [
          { projectId: projectA.id, columnId: doneA.id },
          { projectId: projectB.id, columnId: doneB.id },
          { projectId: projectA.id, columnId: doneA.id },
        ],
      }),
    );
    expect(response.status).toBe(200);
    const result = (await response.json()) as ArchiveDoneColumnResult;
    expect(result.failures).toEqual([]);
    expect(result.archivedAt).toBe("2026-03-01T12:00:00.000Z");
    expect(result.archivedCount).toBe(3);
    expect([...result.archivedIds].sort()).toEqual([rootA.id, childA.id, rootB.id].sort());
    for (const id of [rootA.id, childA.id, rootB.id]) {
      expect((await getTask(app, creator.token, id)).archivedAt).toBe(result.archivedAt);
    }

    await ensureWorkspaceMember(app, creator.token, teamA.id, viewer.id);
    const rolesA = await listRoles(app, creator.token, projectA.id);
    await addProjectMember(
      app,
      creator.token,
      projectA.id,
      viewer.id,
      roleByPreset(rolesA, "viewer").id,
    );
    const viewerRoot = await createTask(app, creator.token, projectA.id, {
      title: "Viewer cannot hide",
      columnId: doneA.id,
    });
    clock.current = new Date("2026-03-02T12:00:00.000Z");
    const viewerResponse = await app.request(
      "/api/archive-done",
      methodRequest("POST", viewer.token, {
        sources: [
          { projectId: projectA.id, columnId: doneA.id },
          { projectId: projectB.id, columnId: doneB.id },
        ],
      }),
    );
    expect(viewerResponse.status).toBe(200);
    const viewerResult = (await viewerResponse.json()) as ArchiveDoneColumnResult;
    expect(viewerResult.archivedCount).toBe(0);
    expect(viewerResult.archivedAt).toBeNull();
    expect(viewerResult.failures).toEqual([
      { taskId: viewerRoot.id, code: "forbidden" },
      { taskId: doneB.id, code: "project_not_found" },
    ]);
    expect((await getTask(app, creator.token, viewerRoot.id)).archivedAt).toBeNull();

    const invalid = await app.request(
      "/api/archive-done",
      methodRequest("POST", creator.token, { sources: [{ projectId: projectA.id }] }),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_input" });

    const restored = await taskAction(app, creator.token, rootA.id, "unarchive-tree");
    expect(restored.archivedAt).toBeNull();
    expect((await getTask(app, creator.token, childA.id)).archivedAt).toBeNull();
  });

  it("enforces per-task rights, reports partial failures, and rejects read-only users", async () => {
    const { app } = setup();
    const creator = await register(app, "archive-owner@example.com", "Owner");
    const limited = await register(app, "archive-limited@example.com", "Limited");
    const viewer = await register(app, "archive-viewer@example.com", "Viewer");
    const team = await createTeam(app, creator.token);
    await ensureWorkspaceMember(app, creator.token, team.id, limited.id);
    await ensureWorkspaceMember(app, creator.token, team.id, viewer.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Rights",
      prefix: "RGH",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const ownOnlyEditor = await createRole(app, creator.token, project.id, {
      name: "Own editor",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, creator.token, project.id, limited.id, ownOnlyEditor.id);
    await addProjectMember(
      app,
      creator.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    const done = (await listColumns(app, creator.token, project.id)).find(
      (column) => column.isDoneColumn,
    ) as ColumnDto;

    const rootOwn = await createTask(app, creator.token, project.id, {
      title: "Own root",
      columnId: done.id,
      assignees: [limited.id],
    });
    const childOwn = await createTask(app, creator.token, project.id, {
      title: "Own child",
      columnId: done.id,
      parentId: rootOwn.id,
      assignees: [limited.id],
    });
    const rootMixed = await createTask(app, creator.token, project.id, {
      title: "Mixed root",
      columnId: done.id,
      assignees: [limited.id],
    });
    const childHidden = await createTask(app, creator.token, project.id, {
      title: "Hidden child",
      columnId: done.id,
      parentId: rootMixed.id,
      assignees: [creator.id],
    });
    const rootHidden = await createTask(app, creator.token, project.id, {
      title: "Hidden root",
      columnId: done.id,
      assignees: [creator.id],
    });

    const partial = await archiveDoneColumn(app, limited.token, project.id, done.id);
    expect(partial.archivedCount).toBe(2);
    expect([...partial.archivedIds].sort()).toEqual([rootOwn.id, childOwn.id].sort());
    expect(partial.failures).toEqual([{ taskId: rootMixed.id, code: "forbidden" }]);
    expect((await getTask(app, creator.token, rootOwn.id)).archivedAt).not.toBeNull();
    expect((await getTask(app, creator.token, childOwn.id)).archivedAt).not.toBeNull();
    expect((await getTask(app, creator.token, rootMixed.id)).archivedAt).toBeNull();
    expect((await getTask(app, creator.token, childHidden.id)).archivedAt).toBeNull();
    expect((await getTask(app, creator.token, rootHidden.id)).archivedAt).toBeNull();

    const denied = await app.request(
      `/api/projects/${project.id}/columns/${done.id}/archive-done`,
      methodRequest("POST", viewer.token),
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "forbidden" });

    const missingColumn = await app.request(
      `/api/projects/${project.id}/columns/missing-column/archive-done`,
      methodRequest("POST", creator.token),
    );
    expect(missingColumn.status).toBe(404);
    expect(await missingColumn.json()).toEqual({ error: "column_not_found" });

    const viewerRestore = await app.request(
      `/api/tasks/${rootOwn.id}/unarchive-tree`,
      methodRequest("POST", viewer.token),
    );
    expect(viewerRestore.status).toBe(403);
    expect(await viewerRestore.json()).toEqual({ error: "forbidden" });

    const restoredOwn = await taskAction(app, limited.token, rootOwn.id, "unarchive-tree");
    expect(restoredOwn.archivedAt).toBeNull();
    expect((await getTask(app, limited.token, childOwn.id)).archivedAt).toBeNull();
  });

  it("rejects archiving a non-done column through the single-column endpoint", async () => {
    const { app } = setup();
    const creator = await register(app, "archive-non-done@example.com", "Creator");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Archive Non Done",
      prefix: "AND",
    });
    const columns = await listColumns(app, creator.token, project.id);
    const todo = columns.find((column) => !column.isDoneColumn) as ColumnDto;
    const task = await createTask(app, creator.token, project.id, {
      title: "Todo task must stay active",
      columnId: todo.id,
    });

    const response = await app.request(
      `/api/projects/${project.id}/columns/${todo.id}/archive-done`,
      methodRequest("POST", creator.token),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_input" });
    expect((await getTask(app, creator.token, task.id)).archivedAt).toBeNull();
  });

  it("archives active descendants below an already archived intermediate task", async () => {
    const { app } = setup();
    const creator = await register(app, "archive-chain@example.com", "Chain");
    const team = await createTeam(app, creator.token);
    const project = await createProject(app, creator.token, team.id, {
      name: "Chain",
      prefix: "CHN",
    });
    const done = (await listColumns(app, creator.token, project.id)).find(
      (column) => column.isDoneColumn,
    ) as ColumnDto;
    const root = await createTask(app, creator.token, project.id, {
      title: "Chain root",
      columnId: done.id,
    });
    const middle = await createTask(app, creator.token, project.id, {
      title: "Chain middle",
      columnId: done.id,
      parentId: root.id,
    });
    const leaf = await createTask(app, creator.token, project.id, {
      title: "Chain leaf",
      columnId: done.id,
      parentId: middle.id,
    });
    await taskAction(app, creator.token, middle.id, "archive");
    const result = await archiveDoneColumn(app, creator.token, project.id, done.id);
    expect(result.failures).toEqual([]);
    expect([...result.archivedIds].sort()).toEqual([root.id, leaf.id].sort());
    expect((await getTask(app, creator.token, leaf.id)).archivedAt).toBe(result.archivedAt);
  });
});
