import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  ActivityEventDto,
  BoardDto,
  ColumnDto,
  ProjectDto,
  ProjectRoleDto,
  SavedViewDto,
  SavedViewTasksResponse,
  TagDto,
  TaskDto,
  TaskListResponse,
  WorkspaceDto,
  WorkspaceRole,
  WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import {
  resolveSummaryCreateColumnId,
  resolveSummaryMoveColumnId,
  summaryColumnKeyForName,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): { app: App; db: DatabaseSync; clock: { current: Date } } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-views-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-02-01T00:00:00.000Z") };
  const app = createApp({ db, now: () => clock.current });
  return { app, db, clock };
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
  method: "POST" | "PATCH" | "PUT" | "DELETE",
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

const addWorkspaceMember = async (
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

const createTag = async (
  app: App,
  token: string,
  workspaceId: string,
  name: string,
  color: string | null = null,
): Promise<TagDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/tags`,
    jsonRequest({ name, color }, token),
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

const getTask = async (app: App, token: string, taskId: string): Promise<TaskDto> => {
  const body = await getJson<{ task: TaskDto }>(app, `/api/tasks/${taskId}`, token);
  return body.task;
};

const getBoard = async (
  app: App,
  token: string,
  projectId: string,
  query = "",
): Promise<BoardDto> => {
  const body = await getJson<{ board: BoardDto }>(
    app,
    `/api/projects/${projectId}/board${query}`,
    token,
  );
  return body.board;
};

const getSummaryBoard = async (
  app: App,
  token: string,
  workspaceId: string,
  query = "",
): Promise<WorkspaceSummaryBoardDto> => {
  const body = await getJson<{ board: WorkspaceSummaryBoardDto }>(
    app,
    `/api/workspaces/${workspaceId}/summary-board${query}`,
    token,
  );
  return body.board;
};

const patchColumn = async (
  app: App,
  token: string,
  projectId: string,
  columnId: string,
  body: Record<string, unknown>,
): Promise<ColumnDto> => {
  const response = await app.request(
    `/api/projects/${projectId}/columns/${columnId}`,
    methodRequest("PATCH", token, body),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { column: ColumnDto }).column;
};

const listActivity = async (
  app: App,
  token: string,
  taskId: string,
): Promise<ActivityEventDto[]> => {
  const body = await getJson<{ activity: ActivityEventDto[] }>(
    app,
    `/api/tasks/${taskId}/activity`,
    token,
  );
  return body.activity;
};

const getPersonalWorkspace = async (app: App, token: string): Promise<WorkspaceDto> => {
  const body = await getJson<{ workspaces: WorkspaceDto[] }>(app, "/api/workspaces", token);
  const personal = body.workspaces.find((item) => item.kind === "personal");
  if (!personal) {
    throw new Error("missing personal workspace");
  }
  return personal;
};

describe("board grouping and move", () => {
  it("groups tasks by status, priority, assignee, tag and responsible", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);

    const project = await createProject(app, owner.token, team.id, {
      name: "Board",
      prefix: "BRD",
    });
    const columns = await listColumns(app, owner.token, project.id);
    const todo = columns[0] as ColumnDto;
    const inProgress = columns[1] as ColumnDto;
    const done = columns[2] as ColumnDto;

    const patchDone = await app.request(
      `/api/projects/${project.id}/columns/${done.id}`,
      methodRequest("PATCH", owner.token, { hidden: true }),
    );
    expect(patchDone.status).toBe(200);
    expect(((await patchDone.json()) as { column: ColumnDto }).column.hidden).toBe(true);

    const bugTag = await createTag(app, owner.token, team.id, "Bug", "#e5484d");
    const uxTag = await createTag(app, owner.token, team.id, "UX", "#3e63dd");

    const t1 = await createTask(app, owner.token, project.id, {
      title: "Fix login",
      columnId: todo.id,
      priority: "urgent",
      assignees: [alice.id, bob.id],
      responsible: alice.id,
      tags: [bugTag.id, uxTag.id],
      position: 1,
    });
    const t2 = await createTask(app, owner.token, project.id, {
      title: "Draft docs",
      columnId: inProgress.id,
      priority: "none",
      assignees: [],
      responsible: null,
      tags: [],
      position: 0,
    });
    const archived = await createTask(app, owner.token, project.id, {
      title: "Old task",
      columnId: done.id,
      priority: "low",
      assignees: [bob.id],
    });
    await app.request(`/api/tasks/${archived.id}/archive`, methodRequest("POST", owner.token));

    const statusBoard = await getBoard(app, owner.token, project.id);
    expect(statusBoard.groupBy).toBe("status");
    expect(statusBoard.columns.map((col) => col.id)).toEqual([todo.id, inProgress.id, done.id]);
    expect(statusBoard.columns.map((col) => col.hidden)).toEqual([false, false, true]);
    expect(statusBoard.columns.map((col) => col.isDone)).toEqual([false, false, true]);
    expect(statusBoard.columns[0]?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(statusBoard.columns[1]?.tasks.map((task) => task.id)).toEqual([t2.id]);
    expect(statusBoard.columns[2]?.tasks).toEqual([]);

    const withArchived = await getBoard(app, owner.token, project.id, "?includeArchived=true");
    expect(withArchived.columns[2]?.tasks.map((task) => task.id)).toEqual([archived.id]);

    const patchProject = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", owner.token, { boardSettings: { defaultGroupField: "priority" } }),
    );
    expect(patchProject.status).toBe(200);

    const defaultPriorityBoard = await getBoard(app, owner.token, project.id);
    expect(defaultPriorityBoard.groupBy).toBe("priority");
    expect(defaultPriorityBoard.boardSettings.defaultGroupField).toBe("priority");
    expect(defaultPriorityBoard.columns.map((col) => col.title)).toEqual([
      "Срочный",
      "Высокий",
      "Средний",
      "Низкий",
      "Без приоритета",
    ]);
    const urgentGroup = defaultPriorityBoard.columns.find((col) => col.key === "urgent");
    const nonePriorityGroup = defaultPriorityBoard.columns.find((col) => col.key === "none");
    expect(urgentGroup?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(nonePriorityGroup?.tasks.map((task) => task.id)).toEqual([t2.id]);

    const assigneeBoard = await getBoard(app, owner.token, project.id, "?groupBy=assignee");
    const aliceGroup = assigneeBoard.columns.find((col) => col.key === alice.id);
    const bobGroup = assigneeBoard.columns.find((col) => col.key === bob.id);
    const unassignedGroup = assigneeBoard.columns.find((col) => col.key === "none");
    expect(aliceGroup?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(bobGroup?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(unassignedGroup?.tasks.map((task) => task.id)).toEqual([t2.id]);

    const tagBoard = await getBoard(app, owner.token, project.id, "?groupBy=tag");
    const bugGroup = tagBoard.columns.find((col) => col.key === bugTag.id);
    const uxGroup = tagBoard.columns.find((col) => col.key === uxTag.id);
    const noTagGroup = tagBoard.columns.find((col) => col.key === "none");
    expect(bugGroup?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(uxGroup?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(noTagGroup?.tasks.map((task) => task.id)).toEqual([t2.id]);

    const respBoard = await getBoard(app, owner.token, project.id, "?groupBy=responsible");
    const respAlice = respBoard.columns.find((col) => col.key === alice.id);
    const respNone = respBoard.columns.find((col) => col.key === "none");
    expect(respAlice?.tasks.map((task) => task.id)).toEqual([t1.id]);
    expect(respNone?.tasks.map((task) => task.id)).toEqual([t2.id]);

    const badGroup = await app.request(`/api/projects/${project.id}/board?groupBy=invalid`, {
      headers: authHeaders(owner.token),
    });
    expect(badGroup.status).toBe(400);

    const patchCustomDefault = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", owner.token, { boardSettings: { defaultGroupField: "custom" } }),
    );
    expect(patchCustomDefault.status).toBe(200);

    const fallbackBoard = await getBoard(app, owner.token, project.id);
    expect(fallbackBoard.groupBy).toBe("status");
    expect(fallbackBoard.boardSettings.defaultGroupField).toBe("custom");
    expect(fallbackBoard.columns.map((col) => col.id)).toEqual([todo.id, inProgress.id, done.id]);
  });

  it("moves person custom field tasks to none after a workspace member is removed", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Person grouping",
      prefix: "PSN",
    });
    const fieldRes = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Reviewer", type: "person" }, owner.token),
    );
    expect(fieldRes.status).toBe(201);
    const field = ((await fieldRes.json()) as { field: { id: string } }).field;
    const enableRes = await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PUT", owner.token, { fields: [{ fieldId: field.id }] }),
    );
    expect(enableRes.status).toBe(200);
    const aliceTask = await createTask(app, owner.token, project.id, { title: "Alice task" });
    const bobTask = await createTask(app, owner.token, project.id, { title: "Bob task" });
    const setReviewer = async (taskId: string, userId: string) => {
      const response = await app.request(
        `/api/tasks/${taskId}/fields`,
        methodRequest("PUT", owner.token, { values: { [field.id]: userId } }),
      );
      expect(response.status).toBe(200);
    };
    await setReviewer(aliceTask.id, alice.id);
    await setReviewer(bobTask.id, bob.id);

    const before = await getBoard(app, owner.token, project.id, `?groupBy=field:${field.id}`);
    expect(before.columns.find((group) => group.key === alice.id)?.tasks.map((t) => t.id)).toEqual([
      aliceTask.id,
    ]);
    expect(before.columns.find((group) => group.key === bob.id)?.tasks.map((t) => t.id)).toEqual([
      bobTask.id,
    ]);

    const removeAlice = await app.request(`/api/workspaces/${team.id}/members/${alice.id}`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(removeAlice.status).toBe(200);

    const after = await getBoard(app, owner.token, project.id, `?groupBy=field:${field.id}`);
    expect(after.columns.find((group) => group.key === alice.id)).toBeUndefined();
    expect(after.columns.find((group) => group.key === bob.id)?.tasks.map((t) => t.id)).toEqual([
      bobTask.id,
    ]);
    expect(after.columns.find((group) => group.key === "none")?.tasks.map((t) => t.id)).toEqual([
      aliceTask.id,
    ]);
  });

  it("moves tasks across groups via updateTask, logs activity and enforces own_only", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);

    const project = await createProject(app, owner.token, team.id, {
      name: "Move",
      prefix: "MOV",
    });
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own editor",
      flags: { view_project: true, edit_tasks: true, comment: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, alice.id, ownRole.id);

    const columns = await listColumns(app, owner.token, project.id);
    const todo = columns[0] as ColumnDto;
    const inProgress = columns[1] as ColumnDto;
    const tagA = await createTag(app, owner.token, team.id, "Backend");
    const tagB = await createTag(app, owner.token, team.id, "API");

    const task = await createTask(app, owner.token, project.id, {
      title: "Owned task",
      columnId: todo.id,
      priority: "low",
      assignees: [alice.id],
      responsible: null,
      tags: [tagA.id],
    });
    const otherTask = await createTask(app, owner.token, project.id, {
      title: "Other task",
      columnId: todo.id,
      assignees: [bob.id],
    });

    const moveStatus = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, columnId: inProgress.id, position: 5 }, alice.token),
    );
    expect(moveStatus.status).toBe(200);
    expect(((await moveStatus.json()) as { task: TaskDto }).task).toMatchObject({
      columnId: inProgress.id,
      position: 5,
    });

    const hiddenMove = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: otherTask.id, columnId: inProgress.id }, alice.token),
    );
    expect(hiddenMove.status).toBe(404);

    const selfUnassign = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest(
        { taskId: task.id, groupBy: "assignee", from: alice.id, to: bob.id, position: 99 },
        alice.token,
      ),
    );
    expect(selfUnassign.status).toBe(403);
    const untouched = await getTask(app, owner.token, task.id);
    expect(untouched.assignees).toEqual([alice.id]);
    expect(untouched.position).toBe(5);

    const swapAdd = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, groupBy: "assignee", from: "none", to: bob.id }, owner.token),
    );
    expect(swapAdd.status).toBe(200);
    expect(((await swapAdd.json()) as { task: TaskDto }).task.assignees.sort()).toEqual(
      [alice.id, bob.id].sort(),
    );

    const replaceMode = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest(
        {
          taskId: task.id,
          groupBy: "assignee",
          from: bob.id,
          to: alice.id,
          mode: "replace",
        },
        owner.token,
      ),
    );
    expect(replaceMode.status).toBe(200);
    expect(((await replaceMode.json()) as { task: TaskDto }).task.assignees).toEqual([alice.id]);

    const swapTag = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, groupBy: "tag", from: tagA.id, to: tagB.id }, alice.token),
    );
    expect(swapTag.status).toBe(200);
    expect(((await swapTag.json()) as { task: TaskDto }).task.tagIds).toEqual([tagB.id]);

    const movePriority = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, groupBy: "priority", to: "urgent" }, alice.token),
    );
    expect(movePriority.status).toBe(200);
    expect(((await movePriority.json()) as { task: TaskDto }).task.priority).toBe("urgent");

    const moveResp = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, groupBy: "responsible", to: bob.id }, owner.token),
    );
    expect(moveResp.status).toBe(200);
    expect(((await moveResp.json()) as { task: TaskDto }).task.responsible).toBe(bob.id);

    const activity = await listActivity(app, owner.token, task.id);
    expect(activity.some((event) => event.changes.status !== undefined)).toBe(true);
    expect(activity.some((event) => event.changes.position !== undefined)).toBe(true);
    expect(activity.some((event) => event.changes.assignees !== undefined)).toBe(true);
    expect(activity.some((event) => event.changes.priority !== undefined)).toBe(true);
    expect(activity.some((event) => event.changes.tags !== undefined)).toBe(true);
    expect(activity.some((event) => event.changes.responsible !== undefined)).toBe(true);

    const swapRemoveOnly = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest(
        { taskId: task.id, groupBy: "assignee", mode: "swap", from: alice.id },
        owner.token,
      ),
    );
    expect(swapRemoveOnly.status).toBe(200);
    expect(((await swapRemoveOnly.json()) as { task: TaskDto }).task.assignees).toEqual([]);

    const missingColumn = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, groupBy: "status", to: "none" }, owner.token),
    );
    expect(missingColumn.status).toBe(404);

    const ambiguousMove = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: task.id, columnId: todo.id, priority: "low" }, owner.token),
    );
    expect(ambiguousMove.status).toBe(400);

    const personal = await getPersonalWorkspace(app, owner.token);
    const personalProject = await createProject(app, owner.token, personal.id, { name: "Priv" });
    const personalBoard = await app.request(`/api/projects/${personalProject.id}/board`, {
      headers: authHeaders(owner.token),
    });
    expect(personalBoard.status).toBe(400);
    expect(await personalBoard.json()).toEqual({ error: "workspace_not_team" });
  });

  it("handles viewer move, cross-project move and null status group", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, viewer.id);
    const p1 = await createProject(app, owner.token, team.id, { name: "P1", prefix: "ONE" });
    const p2 = await createProject(app, owner.token, team.id, { name: "P2", prefix: "TWO" });
    const roles = await listRoles(app, owner.token, p1.id);
    await addProjectMember(app, owner.token, p1.id, viewer.id, roleByPreset(roles, "viewer").id);

    const t1 = await createTask(app, owner.token, p1.id, { title: "Task 1" });
    const t2 = await createTask(app, owner.token, p2.id, { title: "Task 2" });

    const viewerMove = await app.request(
      `/api/projects/${p1.id}/board/move`,
      jsonRequest({ taskId: t1.id, groupBy: "priority", to: "high" }, viewer.token),
    );
    expect(viewerMove.status).toBe(403);

    const wrongProjectMove = await app.request(
      `/api/projects/${p1.id}/board/move`,
      jsonRequest({ taskId: t2.id, groupBy: "priority", to: "high" }, owner.token),
    );
    expect(wrongProjectMove.status).toBe(404);

    db.prepare("UPDATE tasks SET column_id = NULL WHERE id = ?").run(t1.id);
    const board = await getBoard(app, owner.token, p1.id);
    const noneGroup = board.columns.find((col) => col.key === "none");
    expect(noneGroup?.tasks.map((task) => task.id)).toEqual([t1.id]);
  });
});

describe("table filters, sorting and pagination", () => {
  it("filters, sorts and paginates after enforcing own_only visibility", async () => {
    const { app, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);

    const project = await createProject(app, owner.token, team.id, {
      name: "Table",
      prefix: "TBL",
    });
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own only",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, alice.id, ownRole.id);

    const columns = await listColumns(app, owner.token, project.id);
    const todo = columns[0] as ColumnDto;
    const inProgress = columns[1] as ColumnDto;
    const urgentTag = await createTag(app, owner.token, team.id, "Urgent");

    clock.current = new Date("2026-02-01T10:00:00.000Z");
    const root = await createTask(app, owner.token, project.id, {
      title: "Bravo search",
      description: "alpha keyword",
      columnId: todo.id,
      priority: "medium",
      dueDate: "2026-03-10",
      assignees: [alice.id],
      responsible: null,
      tags: [urgentTag.id],
      position: 2,
    });
    clock.current = new Date("2026-02-02T10:00:00.000Z");
    const child = await createTask(app, owner.token, project.id, {
      title: "Alpha child",
      description: "plain",
      columnId: inProgress.id,
      priority: "urgent",
      dueDate: "2026-03-01",
      assignees: [],
      responsible: alice.id,
      parentId: root.id,
      position: 1,
    });
    clock.current = new Date("2026-02-03T10:00:00.000Z");
    const hidden = await createTask(app, owner.token, project.id, {
      title: "Charlie secret",
      description: "alpha keyword",
      columnId: todo.id,
      priority: "urgent",
      dueDate: "2026-02-20",
      assignees: [bob.id],
      responsible: bob.id,
      position: 0,
    });
    clock.current = new Date("2026-02-04T10:00:00.000Z");
    const noDue = await createTask(app, owner.token, project.id, {
      title: "Delta no due",
      columnId: todo.id,
      priority: "low",
      assignees: [alice.id],
      responsible: alice.id,
      position: 3,
    });

    const aliceAll = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?sort=dueDate:asc&limit=2&offset=0`,
      alice.token,
    );
    expect(aliceAll.total).toBe(3);
    expect(aliceAll.tasks.map((task) => task.id)).toEqual([child.id, root.id]);

    const alicePage2 = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?sort=dueDate:asc&limit=2&offset=2`,
      alice.token,
    );
    expect(alicePage2.tasks.map((task) => task.id)).toEqual([noDue.id]);

    const dueDesc = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?sort=dueDate:desc`,
      alice.token,
    );
    expect(dueDesc.tasks.map((task) => task.id)).toEqual([root.id, child.id, noDue.id]);

    const bySearch = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?q=alpha`,
      alice.token,
    );
    expect(bySearch.tasks.map((task) => task.id).sort()).toEqual([child.id, root.id].sort());

    const byRespNone = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?responsible=none`,
      alice.token,
    );
    expect(byRespNone.tasks.map((task) => task.id)).toEqual([root.id]);

    const byDueRange = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?dueFrom=2026-03-01&dueTo=2026-03-05`,
      owner.token,
    );
    expect(byDueRange.tasks.map((task) => task.id)).toEqual([child.id]);

    const byParent = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?parent=root`,
      owner.token,
    );
    expect(byParent.tasks.map((task) => task.id)).toEqual([hidden.id, root.id, noDue.id]);

    const byPrioritySort = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?sort=priority:desc,title:asc`,
      owner.token,
    );
    expect(byPrioritySort.tasks.map((task) => task.id)).toEqual([
      child.id,
      hidden.id,
      root.id,
      noDue.id,
    ]);

    const wsTasks = await getJson<TaskListResponse>(
      app,
      `/api/workspaces/${team.id}/tasks?priority=urgent&sort=createdAt:asc`,
      owner.token,
    );
    expect(wsTasks.tasks.map((task) => task.id)).toEqual([child.id, hidden.id]);

    const aliceHiddenSearch = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?q=Charlie`,
      alice.token,
    );
    expect(aliceHiddenSearch.total).toBe(0);
    expect(aliceHiddenSearch.tasks).toEqual([]);

    const aliceForeignAssignee = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?assignee=${bob.id}`,
      alice.token,
    );
    expect(aliceForeignAssignee.total).toBe(0);

    const byTag = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?tag=${urgentTag.id}`,
      owner.token,
    );
    expect(byTag.tasks.map((task) => task.id)).toEqual([root.id]);

    const byParentId = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?parent=${root.id}`,
      owner.token,
    );
    expect(byParentId.tasks.map((task) => task.id)).toEqual([child.id]);

    const byStatusCsv = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?status=${todo.id},${inProgress.id}&sort=position:asc`,
      owner.token,
    );
    expect(byStatusCsv.tasks.map((task) => task.id)).toEqual([
      hidden.id,
      child.id,
      root.id,
      noDue.id,
    ]);

    const badSort = await app.request(`/api/projects/${project.id}/tasks?sort=bogus`, {
      headers: authHeaders(owner.token),
    });
    expect(badSort.status).toBe(400);

    const extraSortPart = await app.request(
      `/api/projects/${project.id}/tasks?sort=title:asc:invalid`,
      { headers: authHeaders(owner.token) },
    );
    expect(extraSortPart.status).toBe(400);

    const personal = await getPersonalWorkspace(app, owner.token);
    const personalWsTasks = await app.request(`/api/workspaces/${personal.id}/tasks`, {
      headers: authHeaders(owner.token),
    });
    expect(personalWsTasks.status).toBe(400);
    expect(await personalWsTasks.json()).toEqual({ error: "workspace_not_team" });
  });
});

describe("saved views CRUD, validation and Subset privacy", () => {
  it("supports CRUD, pinning, validation and prevents ID leaks or filter widening", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const outsider = await register(app, "out@example.com", "Out");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);

    const p1 = await createProject(app, owner.token, team.id, { name: "P1", prefix: "P1" });
    const p2 = await createProject(app, owner.token, team.id, { name: "P2", prefix: "P2" });
    const p1Roles = await listRoles(app, owner.token, p1.id);
    const p2Roles = await listRoles(app, owner.token, p2.id);
    await addProjectMember(app, owner.token, p1.id, alice.id, roleByPreset(p1Roles, "member").id);
    await addProjectMember(app, owner.token, p2.id, bob.id, roleByPreset(p2Roles, "manager").id);

    const p1Task = await createTask(app, owner.token, p1.id, {
      title: "P1 urgent",
      priority: "urgent",
    });
    const p2Task = await createTask(app, owner.token, p2.id, {
      title: "P2 urgent",
      priority: "urgent",
    });

    const badKind = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest({ name: "Bad", kind: "gantt" }, owner.token),
    );
    expect(badKind.status).toBe(400);

    const badTableGrouping = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest({ name: "Bad", kind: "table", groupingField: "status" }, owner.token),
    );
    expect(badTableGrouping.status).toBe(400);

    const badAnchor = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest(
        { name: "Bad", kind: "table", scopeKind: "selected_projects", scopeProjectIds: [p2.id] },
        owner.token,
      ),
    );
    expect(badAnchor.status).toBe(400);

    const createMulti = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        {
          name: "Shared Urgent",
          kind: "table",
          scopeKind: "selected_projects",
          scopeProjectIds: [p1.id, p2.id],
          filters: { priorities: ["urgent"], projectIds: [p1.id, p2.id] },
          sort: [{ field: "title", direction: "asc" }],
          hiddenColumns: ["description"],
          columnOrder: ["title", "priority"],
          pinned: true,
        },
        owner.token,
      ),
    );
    expect(createMulti.status).toBe(201);
    const multiView = ((await createMulti.json()) as { view: SavedViewDto }).view;
    expect(multiView.scopeProjectIds).toEqual([p1.id, p2.id]);
    expect(multiView.pinned).toBe(true);

    const createProjectBoard = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest({ name: "P1 Board", kind: "board", groupingField: "priority" }, alice.token),
    );
    expect(createProjectBoard.status).toBe(201);
    const p1View = ((await createProjectBoard.json()) as { view: SavedViewDto }).view;

    const createSecretFilterView = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        {
          name: "Only P2",
          kind: "calendar",
          scopeKind: "workspace",
          filters: { projectIds: [p2.id] },
        },
        owner.token,
      ),
    );
    expect(createSecretFilterView.status).toBe(201);
    const secretFilterView = ((await createSecretFilterView.json()) as { view: SavedViewDto }).view;

    const aliceMulti = await getJson<{ view: SavedViewDto }>(
      app,
      `/api/views/${multiView.id}`,
      alice.token,
    );
    expect(aliceMulti.view.scopeProjectIds).toEqual([p1.id]);
    expect(aliceMulti.view.filters.projectIds).toEqual([p1.id]);

    const aliceMultiTasks = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${multiView.id}/tasks`,
      alice.token,
    );
    expect(aliceMultiTasks.tasks.map((task) => task.id)).toEqual([p1Task.id]);

    const aliceSecretTasks = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${secretFilterView.id}/tasks`,
      alice.token,
    );
    expect(aliceSecretTasks.view.filters.projectIds).toBeUndefined();
    expect(aliceSecretTasks.tasks).toEqual([]);
    expect(aliceSecretTasks.total).toBe(0);

    const ownerMultiTasks = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${multiView.id}/tasks`,
      owner.token,
    );
    expect(ownerMultiTasks.tasks.map((task) => task.id)).toEqual([p1Task.id, p2Task.id]);

    const aliceWsViews = await getJson<{ views: SavedViewDto[] }>(
      app,
      `/api/workspaces/${team.id}/views`,
      alice.token,
    );
    expect(aliceWsViews.views[0]?.id).toBe(multiView.id);

    const outsiderView = await app.request(`/api/views/${multiView.id}`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderView.status).toBe(404);

    const aliceEditMulti = await app.request(
      `/api/views/${multiView.id}`,
      methodRequest("PATCH", alice.token, { name: "Hijack" }),
    );
    expect(aliceEditMulti.status).toBe(403);

    const bobEditP1View = await app.request(
      `/api/views/${p1View.id}`,
      methodRequest("PATCH", bob.token, { name: "Hijack" }),
    );
    expect(bobEditP1View.status).toBe(404);

    const aliceEditOwn = await app.request(
      `/api/views/${p1View.id}`,
      methodRequest("PATCH", alice.token, { name: "P1 Priority Board", pinned: true }),
    );
    expect(aliceEditOwn.status).toBe(200);
    expect(((await aliceEditOwn.json()) as { view: SavedViewDto }).view).toMatchObject({
      name: "P1 Priority Board",
      pinned: true,
    });

    const deleteRes = await app.request(
      `/api/views/${p1View.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteRes.status).toBe(200);
    const afterDelete = await app.request(`/api/views/${p1View.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(afterDelete.status).toBe(404);
  });

  it("lists project views, enforces scope validation and manage_board permissions", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const manager = await register(app, "manager@example.com", "Manager");
    const member = await register(app, "member@example.com", "Member");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, creator.id);
    await addWorkspaceMember(app, owner.token, team.id, manager.id);
    await addWorkspaceMember(app, owner.token, team.id, member.id);

    const p1 = await createProject(app, owner.token, team.id, { name: "P1", prefix: "P1" });
    const p2 = await createProject(app, owner.token, team.id, { name: "P2", prefix: "P2" });
    const p1Roles = await listRoles(app, owner.token, p1.id);
    const p2Roles = await listRoles(app, owner.token, p2.id);
    await addProjectMember(app, owner.token, p1.id, creator.id, roleByPreset(p1Roles, "member").id);
    await addProjectMember(app, owner.token, p2.id, creator.id, roleByPreset(p2Roles, "member").id);
    await addProjectMember(
      app,
      owner.token,
      p1.id,
      manager.id,
      roleByPreset(p1Roles, "manager").id,
    );
    await addProjectMember(app, owner.token, p1.id, member.id, roleByPreset(p1Roles, "member").id);

    const badWsScope = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        { name: "Bad", kind: "table", scopeKind: "workspace", scopeProjectIds: [p1.id] },
        owner.token,
      ),
    );
    expect(badWsScope.status).toBe(400);

    const badEmptyMulti = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        { name: "Bad", kind: "table", scopeKind: "selected_projects", scopeProjectIds: [] },
        owner.token,
      ),
    );
    expect(badEmptyMulti.status).toBe(400);

    const createMulti = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        {
          name: "Both",
          kind: "board",
          scopeKind: "selected_projects",
          scopeProjectIds: [p1.id, p2.id],
          groupingField: "priority",
          filters: { projectIds: [p2.id] },
          pinned: true,
        },
        creator.token,
      ),
    );
    expect(createMulti.status).toBe(201);
    const multiView = ((await createMulti.json()) as { view: SavedViewDto }).view;

    const createWs = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest({ name: "WS", kind: "table", scopeKind: "workspace" }, owner.token),
    );
    expect(createWs.status).toBe(201);
    const wsView = ((await createWs.json()) as { view: SavedViewDto }).view;

    const projectViews = await getJson<{ views: SavedViewDto[] }>(
      app,
      `/api/projects/${p1.id}/views`,
      member.token,
    );
    expect(projectViews.views[0]?.id).toBe(multiView.id);
    expect(projectViews.views.map((view) => view.id).sort()).toEqual(
      [multiView.id, wsView.id].sort(),
    );

    await createTask(app, owner.token, p1.id, { title: "P1 task" });
    await createTask(app, owner.token, p2.id, { title: "P2 task" });
    const memberTasks = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${multiView.id}/tasks`,
      member.token,
    );
    expect(memberTasks.tasks).toEqual([]);
    expect(memberTasks.total).toBe(0);

    const partialManagerEdit = await app.request(
      `/api/views/${multiView.id}`,
      methodRequest("PATCH", manager.token, { name: "No" }),
    );
    expect(partialManagerEdit.status).toBe(403);

    await addProjectMember(
      app,
      owner.token,
      p2.id,
      manager.id,
      roleByPreset(p2Roles, "manager").id,
    );
    const switchKind = await app.request(
      `/api/views/${multiView.id}`,
      methodRequest("PATCH", manager.token, { kind: "table" }),
    );
    expect(switchKind.status).toBe(200);
    expect(((await switchKind.json()) as { view: SavedViewDto }).view.groupingField).toBeNull();

    db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(
      p2.id,
      creator.id,
    );
    const creatorAfterRevoke = await getJson<{ view: SavedViewDto }>(
      app,
      `/api/views/${multiView.id}`,
      creator.token,
    );
    expect(creatorAfterRevoke.view.scopeProjectIds).toEqual([p1.id]);
    const creatorEditAfterRevoke = await app.request(
      `/api/views/${multiView.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(creatorEditAfterRevoke.status).toBe(403);

    const personal = await getPersonalWorkspace(app, owner.token);
    const personalViews = await app.request(`/api/workspaces/${personal.id}/views`, {
      headers: authHeaders(owner.token),
    });
    expect(personalViews.status).toBe(400);
    expect(await personalViews.json()).toEqual({ error: "workspace_not_team" });
  });

  it("forbids moving another user's view to a scope without manage permission", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const manager = await register(app, "manager@example.com", "Manager");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, creator.id);
    await addWorkspaceMember(app, owner.token, team.id, manager.id);

    const p1 = await createProject(app, owner.token, team.id, { name: "P1", prefix: "P1" });
    const p2 = await createProject(app, owner.token, team.id, { name: "P2", prefix: "P2" });
    const p1Roles = await listRoles(app, owner.token, p1.id);
    const p2Roles = await listRoles(app, owner.token, p2.id);
    await addProjectMember(app, owner.token, p1.id, creator.id, roleByPreset(p1Roles, "member").id);
    await addProjectMember(
      app,
      owner.token,
      p1.id,
      manager.id,
      roleByPreset(p1Roles, "manager").id,
    );
    await addProjectMember(app, owner.token, p2.id, manager.id, roleByPreset(p2Roles, "viewer").id);

    const created = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest({ name: "P1 Table", kind: "table" }, creator.token),
    );
    expect(created.status).toBe(201);
    const view = ((await created.json()) as { view: SavedViewDto }).view;

    const moveToProject = await app.request(
      `/api/views/${view.id}`,
      methodRequest("PATCH", manager.token, {
        scopeKind: "project",
        scopeProjectIds: [p2.id],
      }),
    );
    expect(moveToProject.status).toBe(403);

    const moveToMulti = await app.request(
      `/api/views/${view.id}`,
      methodRequest("PATCH", manager.token, {
        scopeKind: "selected_projects",
        scopeProjectIds: [p1.id, p2.id],
      }),
    );
    expect(moveToMulti.status).toBe(403);

    const moveToWorkspace = await app.request(
      `/api/views/${view.id}`,
      methodRequest("PATCH", manager.token, {
        scopeKind: "workspace",
        scopeProjectIds: [],
      }),
    );
    expect(moveToWorkspace.status).toBe(403);

    const unchanged = await getJson<{ view: SavedViewDto }>(
      app,
      `/api/views/${view.id}`,
      creator.token,
    );
    expect(unchanged.view.scopeKind).toBe("project");
    expect(unchanged.view.scopeProjectIds).toEqual([p1.id]);
  });

  it("strips inaccessible statusIds and invisible parentId without widening results", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);

    const p1 = await createProject(app, owner.token, team.id, { name: "P1", prefix: "P1" });
    const p2 = await createProject(app, owner.token, team.id, { name: "P2", prefix: "P2" });
    const ownRole = await createRole(app, owner.token, p1.id, {
      name: "Own viewer",
      flags: { view_project: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, p1.id, alice.id, ownRole.id);

    const p1Cols = await listColumns(app, owner.token, p1.id);
    const p2Cols = await listColumns(app, owner.token, p2.id);
    const p1Todo = p1Cols[0] as ColumnDto;
    const p2Todo = p2Cols[0] as ColumnDto;

    const p1Visible = await createTask(app, owner.token, p1.id, {
      title: "Alice visible",
      columnId: p1Todo.id,
      assignees: [alice.id],
    });
    const p1HiddenParent = await createTask(app, owner.token, p1.id, {
      title: "Bob hidden parent",
      columnId: p1Todo.id,
      assignees: [bob.id],
    });
    const p2SecretParent = await createTask(app, owner.token, p2.id, {
      title: "P2 secret parent",
      columnId: p2Todo.id,
    });

    const mixedStatusRes = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        {
          name: "Mixed statuses",
          kind: "table",
          scopeKind: "selected_projects",
          scopeProjectIds: [p1.id, p2.id],
          filters: { statusIds: [p1Todo.id, p2Todo.id] },
        },
        owner.token,
      ),
    );
    expect(mixedStatusRes.status).toBe(201);
    const mixedStatusView = ((await mixedStatusRes.json()) as { view: SavedViewDto }).view;

    const aliceMixed = await getJson<{ view: SavedViewDto }>(
      app,
      `/api/views/${mixedStatusView.id}`,
      alice.token,
    );
    expect(aliceMixed.view.filters.statusIds).toEqual([p1Todo.id]);

    const secretStatusRes = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        {
          name: "Secret status only",
          kind: "table",
          scopeKind: "workspace",
          filters: { statusIds: [p2Todo.id] },
        },
        owner.token,
      ),
    );
    expect(secretStatusRes.status).toBe(201);
    const secretStatusView = ((await secretStatusRes.json()) as { view: SavedViewDto }).view;

    const aliceSecretStatus = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${secretStatusView.id}/tasks`,
      alice.token,
    );
    expect(aliceSecretStatus.view.filters.statusIds).toBeUndefined();
    expect(aliceSecretStatus.total).toBe(0);
    expect(aliceSecretStatus.tasks).toEqual([]);

    const secretParentRes = await app.request(
      `/api/workspaces/${team.id}/views`,
      jsonRequest(
        {
          name: "Secret parent",
          kind: "table",
          scopeKind: "workspace",
          filters: { parentId: p2SecretParent.id },
        },
        owner.token,
      ),
    );
    expect(secretParentRes.status).toBe(201);
    const secretParentView = ((await secretParentRes.json()) as { view: SavedViewDto }).view;

    const aliceSecretParent = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${secretParentView.id}/tasks`,
      alice.token,
    );
    expect(aliceSecretParent.view.filters.parentId).toBeUndefined();
    expect(aliceSecretParent.total).toBe(0);
    expect(aliceSecretParent.tasks).toEqual([]);

    const hiddenParentRes = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest(
        {
          name: "Hidden own_only parent",
          kind: "table",
          filters: { parentId: p1HiddenParent.id },
        },
        owner.token,
      ),
    );
    expect(hiddenParentRes.status).toBe(201);
    const hiddenParentView = ((await hiddenParentRes.json()) as { view: SavedViewDto }).view;

    const aliceHiddenParent = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${hiddenParentView.id}/tasks`,
      alice.token,
    );
    expect(aliceHiddenParent.view.filters.parentId).toBeUndefined();
    expect(aliceHiddenParent.total).toBe(0);
    expect(aliceHiddenParent.tasks).toEqual([]);

    const visibleParentRes = await app.request(
      `/api/projects/${p1.id}/views`,
      jsonRequest(
        {
          name: "Visible own_only parent",
          kind: "table",
          filters: { parentId: p1Visible.id },
        },
        owner.token,
      ),
    );
    expect(visibleParentRes.status).toBe(201);
    const visibleParentView = ((await visibleParentRes.json()) as { view: SavedViewDto }).view;

    const aliceVisibleParent = await getJson<{ view: SavedViewDto }>(
      app,
      `/api/views/${visibleParentView.id}`,
      alice.token,
    );
    expect(aliceVisibleParent.view.filters.parentId).toBe(p1Visible.id);
  });

  it("hides hidden parent IDs from own_only users in lists, filters and history", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);

    const project = await createProject(app, owner.token, team.id, {
      name: "Parent leak",
      prefix: "LEAK",
    });
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own viewer",
      flags: { view_project: true, comment: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, alice.id, ownRole.id);

    const columns = await listColumns(app, owner.token, project.id);
    const todo = columns[0] as ColumnDto;

    const hiddenParent = await createTask(app, owner.token, project.id, {
      title: "Hidden parent",
      columnId: todo.id,
      assignees: [bob.id],
      responsible: bob.id,
    });
    const child = await createTask(app, owner.token, project.id, {
      title: "Alice child",
      columnId: todo.id,
      assignees: [alice.id],
      parentId: hiddenParent.id,
    });
    await createTask(app, owner.token, project.id, {
      title: "Bob child",
      columnId: todo.id,
      assignees: [bob.id],
      parentId: hiddenParent.id,
    });

    const ownerTask = await getTask(app, owner.token, child.id);
    expect(ownerTask.parentId).toBe(hiddenParent.id);

    const projectTasks = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks`,
      alice.token,
    );
    expect(projectTasks.tasks.map((task) => task.id)).toEqual([child.id]);
    expect(projectTasks.tasks[0]?.parentId).toBeNull();
    expect(JSON.stringify(projectTasks)).not.toContain(hiddenParent.id);

    const singleTask = await getTask(app, alice.token, child.id);
    expect(singleTask.parentId).toBeNull();

    const wsTasks = await getJson<TaskListResponse>(
      app,
      `/api/workspaces/${team.id}/tasks`,
      alice.token,
    );
    expect(wsTasks.tasks.map((task) => task.id)).toEqual([child.id]);
    expect(JSON.stringify(wsTasks)).not.toContain(hiddenParent.id);

    const myTasks = await getJson<TaskListResponse>(app, "/api/me/tasks", alice.token);
    expect(myTasks.tasks.map((task) => task.id)).toEqual([child.id]);
    expect(JSON.stringify(myTasks)).not.toContain(hiddenParent.id);

    const byHiddenParent = await getJson<TaskListResponse>(
      app,
      `/api/projects/${project.id}/tasks?parentId=${hiddenParent.id}`,
      alice.token,
    );
    expect(byHiddenParent.total).toBe(0);
    expect(byHiddenParent.tasks).toEqual([]);

    const board = await getBoard(app, alice.token, project.id);
    expect(board.columns.flatMap((group) => group.tasks).map((task) => task.id)).toEqual([
      child.id,
    ]);
    expect(JSON.stringify(board)).not.toContain(hiddenParent.id);

    const filterViewRes = await app.request(
      `/api/projects/${project.id}/views`,
      jsonRequest(
        { name: "Hidden parent filter", kind: "table", filters: { parentId: hiddenParent.id } },
        owner.token,
      ),
    );
    expect(filterViewRes.status).toBe(201);
    const filterView = ((await filterViewRes.json()) as { view: SavedViewDto }).view;

    const filteredTasks = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${filterView.id}/tasks`,
      alice.token,
    );
    expect(filteredTasks.view.filters.parentId).toBeUndefined();
    expect(filteredTasks.total).toBe(0);
    expect(filteredTasks.tasks).toEqual([]);
    expect(JSON.stringify(filteredTasks)).not.toContain(hiddenParent.id);

    const listViewRes = await app.request(
      `/api/projects/${project.id}/views`,
      jsonRequest({ name: "All project tasks", kind: "table" }, owner.token),
    );
    expect(listViewRes.status).toBe(201);
    const listView = ((await listViewRes.json()) as { view: SavedViewDto }).view;
    const viewTasks = await getJson<SavedViewTasksResponse>(
      app,
      `/api/views/${listView.id}/tasks`,
      alice.token,
    );
    expect(viewTasks.tasks.map((task) => task.id)).toEqual([child.id]);
    expect(viewTasks.tasks[0]?.parentId).toBeNull();
    expect(JSON.stringify(viewTasks)).not.toContain(hiddenParent.id);

    const activity = await listActivity(app, alice.token, child.id);
    expect(JSON.stringify(activity)).not.toContain(hiddenParent.id);
    const creationEvent = activity.find((event) => event.type === "task_created");
    expect(creationEvent?.changes.parentId).toEqual({ from: null, to: null });
    const history = await getJson<{ activity: ActivityEventDto[] }>(
      app,
      `/api/tasks/${child.id}/history`,
      alice.token,
    );
    expect(JSON.stringify(history)).not.toContain(hiddenParent.id);

    const badDueRange = await app.request(
      `/api/projects/${project.id}/views`,
      jsonRequest(
        {
          name: "Bad range",
          kind: "table",
          filters: { dueFrom: "2026-03-01", dueTo: "2026-02-01" },
        },
        owner.token,
      ),
    );
    expect(badDueRange.status).toBe(400);

    const badRootParent = await app.request(
      `/api/projects/${project.id}/views`,
      jsonRequest(
        {
          name: "Bad root",
          kind: "table",
          filters: { rootOnly: true, parentId: hiddenParent.id },
        },
        owner.token,
      ),
    );
    expect(badRootParent.status).toBe(400);
  });
});

describe("My tasks virtual view", () => {
  it("returns only accessible assigned or responsible tasks across team workspaces", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const ws1 = await createTeam(app, owner.token, "WS1");
    const ws2 = await createTeam(app, alice.token, "WS2");
    await addWorkspaceMember(app, owner.token, ws1.id, alice.id);
    await addWorkspaceMember(app, owner.token, ws1.id, bob.id);

    const p1 = await createProject(app, owner.token, ws1.id, { name: "Shared", prefix: "SH" });
    const p2 = await createProject(app, owner.token, ws1.id, { name: "Secret", prefix: "SC" });
    const p3 = await createProject(app, alice.token, ws2.id, { name: "Alice WS", prefix: "AL" });
    const p1Roles = await listRoles(app, owner.token, p1.id);
    await addProjectMember(app, owner.token, p1.id, alice.id, roleByPreset(p1Roles, "member").id);

    const tAssigned = await createTask(app, owner.token, p1.id, {
      title: "Assigned to Alice",
      priority: "high",
      assignees: [alice.id],
      responsible: bob.id,
    });
    const tResponsible = await createTask(app, owner.token, p1.id, {
      title: "Alice responsible",
      priority: "urgent",
      assignees: [bob.id],
      responsible: alice.id,
    });
    await createTask(app, owner.token, p1.id, {
      title: "Bob only",
      assignees: [bob.id],
    });
    await createTask(app, owner.token, p1.id, {
      title: "Bob responsible only",
      assignees: [bob.id],
      responsible: bob.id,
    });
    await createTask(app, owner.token, p2.id, {
      title: "Secret assigned",
      assignees: [alice.id],
    });
    const tWs2 = await createTask(app, alice.token, p3.id, {
      title: "WS2 task",
      priority: "low",
      assignees: [alice.id],
    });

    const personal = await getPersonalWorkspace(app, alice.token);
    const personalProject = await createProject(app, alice.token, personal.id, { name: "Mine" });
    const badWs = await app.request(`/api/me/tasks?workspaceId=${personal.id}`, {
      headers: authHeaders(alice.token),
    });
    expect(badWs.status).toBe(400);
    expect(await badWs.json()).toEqual({ error: "workspace_not_team" });
    expect(personalProject.workspaceId).toBe(personal.id);

    const otherPersonalViews = await app.request(`/api/workspaces/${personal.id}/views`, {
      headers: authHeaders(bob.token),
    });
    expect(otherPersonalViews.status).toBe(404);
    expect(await otherPersonalViews.json()).toEqual({ error: "workspace_not_found" });

    const otherPersonalTasks = await app.request(`/api/workspaces/${personal.id}/tasks`, {
      headers: authHeaders(bob.token),
    });
    expect(otherPersonalTasks.status).toBe(404);
    expect(await otherPersonalTasks.json()).toEqual({ error: "workspace_not_found" });

    const otherPersonalMyTasks = await app.request(`/api/me/tasks?workspaceId=${personal.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(otherPersonalMyTasks.status).toBe(404);
    expect(await otherPersonalMyTasks.json()).toEqual({ error: "workspace_not_found" });

    const allMine = await getJson<TaskListResponse>(
      app,
      "/api/me/tasks?sort=priority:desc",
      alice.token,
    );
    expect(allMine.total).toBe(3);
    expect(allMine.tasks.map((task) => task.id)).toEqual([tResponsible.id, tAssigned.id, tWs2.id]);

    const assigneeBob = await getJson<TaskListResponse>(
      app,
      `/api/me/tasks?sort=priority:desc&assignee=${bob.id}`,
      alice.token,
    );
    expect(assigneeBob.total).toBe(2);
    expect(assigneeBob.tasks.map((task) => task.id)).toEqual([tResponsible.id, tAssigned.id]);

    const responsibleBob = await getJson<TaskListResponse>(
      app,
      `/api/me/tasks?responsible=${bob.id}`,
      alice.token,
    );
    expect(responsibleBob.total).toBe(1);
    expect(responsibleBob.tasks.map((task) => task.id)).toEqual([tAssigned.id]);

    const responsibleAlice = await getJson<TaskListResponse>(
      app,
      `/api/me/tasks?responsible=${alice.id}`,
      alice.token,
    );
    expect(responsibleAlice.total).toBe(1);
    expect(responsibleAlice.tasks.map((task) => task.id)).toEqual([tResponsible.id]);

    const responsibleOwner = await getJson<TaskListResponse>(
      app,
      `/api/me/tasks?responsible=${owner.id}`,
      alice.token,
    );
    expect(responsibleOwner.total).toBe(0);
    expect(responsibleOwner.tasks).toEqual([]);

    const aliasWs1 = await getJson<TaskListResponse>(
      app,
      `/api/views/my-tasks?workspaceId=${ws1.id}&priority=urgent`,
      alice.token,
    );
    expect(aliasWs1.tasks.map((task) => task.id)).toEqual([tResponsible.id]);

    const pagedMine = await getJson<TaskListResponse>(
      app,
      "/api/me/tasks?sort=priority:desc&limit=1&offset=1",
      alice.token,
    );
    expect(pagedMine.total).toBe(3);
    expect(pagedMine.tasks.map((task) => task.id)).toEqual([tAssigned.id]);

    const outsiderWs = await app.request(`/api/me/tasks?workspaceId=${ws2.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderWs.status).toBe(403);
    const missingWs = await app.request("/api/me/tasks?workspaceId=missing-ws", {
      headers: authHeaders(alice.token),
    });
    expect(missingWs.status).toBe(404);
  });
});

describe("workspace summary board", () => {
  it("aggregates accessible projects, merges columns and enforces ACL", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);

    const p1 = await createProject(app, owner.token, team.id, { name: "Alpha", prefix: "ALP" });
    const p2 = await createProject(app, owner.token, team.id, { name: "Beta", prefix: "BET" });
    const secret = await createProject(app, owner.token, team.id, {
      name: "Secret",
      prefix: "SEC",
    });
    const p1Roles = await listRoles(app, owner.token, p1.id);
    const p2Roles = await listRoles(app, owner.token, p2.id);
    await addProjectMember(app, owner.token, p1.id, alice.id, roleByPreset(p1Roles, "member").id);
    await addProjectMember(app, owner.token, p2.id, alice.id, roleByPreset(p2Roles, "viewer").id);

    const p1Columns = await listColumns(app, owner.token, p1.id);
    const p2Columns = await listColumns(app, owner.token, p2.id);
    const c1 = p1Columns[0] as ColumnDto;
    const c2 = p1Columns[1] as ColumnDto;
    const c3 = p1Columns[2] as ColumnDto;
    const d1 = p2Columns[0] as ColumnDto;
    const d2 = p2Columns[1] as ColumnDto;
    const d3 = p2Columns[2] as ColumnDto;
    await patchColumn(app, owner.token, p1.id, c1.id, { name: "В работе", position: 0 });
    await patchColumn(app, owner.token, p1.id, c2.id, {
      name: "Готово",
      position: 1,
      isDoneColumn: true,
    });
    await patchColumn(app, owner.token, p1.id, c3.id, { name: "Только P1", position: 2 });
    await patchColumn(app, owner.token, p2.id, d1.id, { name: "  в работе  ", position: 0 });
    await patchColumn(app, owner.token, p2.id, d2.id, {
      name: "Готово",
      position: 1,
      isDoneColumn: true,
    });
    await patchColumn(app, owner.token, p2.id, d3.id, { name: "Только P2", position: 2 });

    const tP1 = await createTask(app, owner.token, p1.id, {
      title: "Alpha work",
      columnId: c1.id,
    });
    const tP2 = await createTask(app, owner.token, p2.id, {
      title: "Beta work",
      columnId: d1.id,
    });
    const tDone = await createTask(app, owner.token, p1.id, {
      title: "Alpha done",
      columnId: c2.id,
    });
    const tNone = await createTask(app, owner.token, p1.id, {
      title: "No column",
      columnId: c1.id,
    });
    db.prepare("UPDATE tasks SET column_id = NULL WHERE id = ?").run(tNone.id);
    const secretTask = await createTask(app, owner.token, secret.id, {
      title: "Secret task",
    });

    const aliceBoard = await getSummaryBoard(app, alice.token, team.id);
    expect(aliceBoard.workspaceId).toBe(team.id);
    expect(aliceBoard.projects.map((project) => project.id)).toEqual([p1.id, p2.id]);
    expect(aliceBoard.projects.map((project) => project.name)).toEqual(["Alpha", "Beta"]);
    expect(aliceBoard.projects.some((project) => project.id === secret.id)).toBe(false);
    expect(JSON.stringify(aliceBoard)).not.toContain("Secret task");
    expect(
      aliceBoard.projects.find((project) => project.id === p1.id)?.permissions.projectFlags
        .edit_tasks,
    ).toBe(true);
    expect(
      aliceBoard.projects.find((project) => project.id === p2.id)?.permissions.projectFlags
        .edit_tasks,
    ).toBe(false);
    expect(aliceBoard.columns.map((column) => column.title)).toEqual([
      "В работе",
      "Только P1",
      "Только P2",
      "Готово",
      "Без статуса",
    ]);
    const workColumn = aliceBoard.columns.find(
      (column) => column.key === summaryColumnKeyForName("В работе"),
    );
    expect(workColumn?.tasks.map((task) => task.id)).toEqual([tP1.id, tP2.id]);
    expect(
      aliceBoard.columns
        .find((column) => column.key === summaryColumnKeyForName("Готово"))
        ?.tasks.map((task) => task.id),
    ).toEqual([tDone.id]);
    expect(aliceBoard.columns.find((column) => column.key === "none")?.tasks).toHaveLength(1);
    expect(aliceBoard.columns.find((column) => column.key === "none")?.tasks[0]?.id).toBe(tNone.id);
    expect(
      aliceBoard.columns.find((column) => column.key === summaryColumnKeyForName("Только P1"))
        ?.tasks,
    ).toEqual([]);

    const ownerBoard = await getSummaryBoard(app, owner.token, team.id);
    expect(ownerBoard.projects.map((project) => project.id)).toEqual([p1.id, p2.id, secret.id]);
    expect(JSON.stringify(ownerBoard)).toContain(secretTask.id);

    const outsiderRes = await app.request(`/api/workspaces/${team.id}/summary-board`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderRes.status).toBe(403);
    expect(await outsiderRes.json()).toEqual({ error: "forbidden" });

    const p1Summary = aliceBoard.projects.find((project) => project.id === p1.id);
    const p2Summary = aliceBoard.projects.find((project) => project.id === p2.id);
    if (!p1Summary || !p2Summary) {
      throw new Error("missing summary projects");
    }
    expect(
      resolveSummaryMoveColumnId(p2Summary.columns, summaryColumnKeyForName("Только P1")),
    ).toBeNull();
    expect(resolveSummaryMoveColumnId(p1Summary.columns, summaryColumnKeyForName("Готово"))).toBe(
      c2.id,
    );
    expect(
      resolveSummaryCreateColumnId(p1Summary.columns, summaryColumnKeyForName("Нет такой колонки")),
    ).toBe(c1.id);

    const forbiddenCreate = await app.request(
      `/api/projects/${p2.id}/tasks`,
      jsonRequest({ title: "Forbidden" }, alice.token),
    );
    expect(forbiddenCreate.status).toBe(403);
    expect(await forbiddenCreate.json()).toEqual({ error: "forbidden" });

    const fallbackColumnId = resolveSummaryCreateColumnId(
      p1Summary.columns,
      summaryColumnKeyForName("Нет такой колонки"),
    );
    const fallbackTask = await createTask(app, alice.token, p1.id, {
      title: "Fallback task",
      ...(fallbackColumnId ? { columnId: fallbackColumnId } : {}),
    });
    expect(fallbackTask.columnId).toBe(c1.id);

    const matchedColumnId = resolveSummaryMoveColumnId(
      p1Summary.columns,
      summaryColumnKeyForName("Готово"),
    );
    const matchedTask = await createTask(app, alice.token, p1.id, {
      title: "Matched task",
      ...(matchedColumnId ? { columnId: matchedColumnId } : {}),
    });
    expect(matchedTask.columnId).toBe(c2.id);

    const summaryMove = await app.request(
      `/api/projects/${p1.id}/board/move`,
      jsonRequest(
        {
          taskId: tP1.id,
          groupBy: "status",
          columnId: resolveSummaryMoveColumnId(
            p1Summary.columns,
            summaryColumnKeyForName("Готово"),
          ),
        },
        alice.token,
      ),
    );
    expect(summaryMove.status).toBe(200);
    expect(((await summaryMove.json()) as { task: TaskDto }).task.columnId).toBe(c2.id);

    const missingTargetMove = await app.request(
      `/api/projects/${p1.id}/board/move`,
      jsonRequest({ taskId: tP1.id, groupBy: "status", columnId: d3.id }, alice.token),
    );
    expect(missingTargetMove.status).toBe(404);
  });

  it("applies own_only visibility and archived filters on the summary board", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, bob.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Private",
      prefix: "PRV",
    });
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own only",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, alice.id, ownRole.id);
    const columns = await listColumns(app, owner.token, project.id);
    const todo = columns[0] as ColumnDto;

    const assigned = await createTask(app, owner.token, project.id, {
      title: "Assigned to Alice",
      columnId: todo.id,
      assignees: [alice.id],
    });
    await createTask(app, owner.token, project.id, {
      title: "Hidden from Alice",
      columnId: todo.id,
      assignees: [bob.id],
      responsible: bob.id,
    });
    const archived = await createTask(app, owner.token, project.id, {
      title: "Archived Alice",
      columnId: todo.id,
      assignees: [alice.id],
    });
    const archiveRes = await app.request(
      `/api/tasks/${archived.id}/archive`,
      methodRequest("POST", owner.token),
    );
    expect(archiveRes.status).toBe(200);

    const activeBoard = await getSummaryBoard(app, alice.token, team.id);
    const activeTasks = activeBoard.columns.flatMap((column) => column.tasks);
    expect(activeTasks.map((task) => task.id)).toEqual([assigned.id]);
    expect(JSON.stringify(activeBoard)).not.toContain("Hidden from Alice");
    expect(activeBoard.projects).toHaveLength(1);

    const archivedBoard = await getSummaryBoard(app, alice.token, team.id, "?archived=archived");
    expect(archivedBoard.columns.flatMap((column) => column.tasks).map((task) => task.id)).toEqual([
      archived.id,
    ]);

    const allBoard = await getSummaryBoard(app, alice.token, team.id, "?includeArchived=true");
    expect(
      allBoard.columns
        .flatMap((column) => column.tasks)
        .map((task) => task.id)
        .sort(),
    ).toEqual([assigned.id, archived.id].sort());

    const personal = await getPersonalWorkspace(app, alice.token);
    const personalRes = await app.request(`/api/workspaces/${personal.id}/summary-board`, {
      headers: authHeaders(alice.token),
    });
    expect(personalRes.status).toBe(400);
    expect(await personalRes.json()).toEqual({ error: "workspace_not_team" });
  });

  it("returns tags and field data only for accessible projects and tasks", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    const visible = await createProject(app, owner.token, team.id, {
      name: "Visible",
      prefix: "VIS",
    });
    const secret = await createProject(app, owner.token, team.id, {
      name: "Secret",
      prefix: "SEC",
    });
    const roles = await listRoles(app, owner.token, visible.id);
    await addProjectMember(
      app,
      owner.token,
      visible.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const tag = await createTag(app, owner.token, team.id, "Urgent", "#e5484d");
    const fieldRes = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Срочно",
          type: "checkbox",
          color: "#ef4444",
          icon: "🔥",
          projectId: visible.id,
        },
        owner.token,
      ),
    );
    expect(fieldRes.status).toBe(201);
    const field = ((await fieldRes.json()) as { field: { id: string } }).field;
    const secretFieldRes = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Секретное поле",
          type: "checkbox",
          color: "#22c55e",
          icon: "🛡️",
          projectId: secret.id,
        },
        owner.token,
      ),
    );
    expect(secretFieldRes.status).toBe(201);
    const secretField = ((await secretFieldRes.json()) as { field: { id: string } }).field;

    const visibleTask = await createTask(app, owner.token, visible.id, {
      title: "Visible task",
      tags: [tag.id],
    });
    const secretTask = await createTask(app, owner.token, secret.id, {
      title: "Secret task",
    });
    const visibleValuesRes = await app.request(
      `/api/tasks/${visibleTask.id}/fields`,
      methodRequest("PATCH", owner.token, { [field.id]: true }),
    );
    expect(visibleValuesRes.status).toBe(200);
    const secretValuesRes = await app.request(
      `/api/tasks/${secretTask.id}/fields`,
      methodRequest("PATCH", owner.token, { [secretField.id]: true }),
    );
    expect(secretValuesRes.status).toBe(200);

    const aliceBoard = await getSummaryBoard(app, alice.token, team.id);
    expect(aliceBoard.tags.map((item) => item.id)).toEqual([tag.id]);
    expect(Object.keys(aliceBoard.fieldSettingsByProject)).toEqual([visible.id]);
    expect(aliceBoard.fieldSettingsByProject[visible.id]?.[0]?.field).toMatchObject({
      id: field.id,
      name: "Срочно",
      color: "#ef4444",
      icon: "🔥",
    });
    expect(aliceBoard.fieldValuesByTask).toEqual({ [visibleTask.id]: { [field.id]: true } });
    expect(
      aliceBoard.columns
        .flatMap((column) => column.tasks)
        .find((task) => task.id === visibleTask.id)
        ?.tags.map((item) => item.id),
    ).toEqual([tag.id]);
    expect(JSON.stringify(aliceBoard)).not.toContain("Секретное поле");
    expect(JSON.stringify(aliceBoard)).not.toContain(secretTask.id);

    const ownerBoard = await getSummaryBoard(app, owner.token, team.id);
    expect(ownerBoard.fieldSettingsByProject[secret.id]?.[0]?.field.name).toBe("Секретное поле");
    expect(ownerBoard.fieldValuesByTask[secretTask.id]).toEqual({ [secretField.id]: true });
  });

  it("hides archived projects from the active summary board and restores them on unarchive", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const active = await createProject(app, owner.token, team.id, {
      name: "Active",
      prefix: "ACT",
    });
    const archived = await createProject(app, owner.token, team.id, {
      name: "Archived",
      prefix: "ARC",
    });
    const activeTask = await createTask(app, owner.token, active.id, { title: "Active task" });
    const archivedTask = await createTask(app, owner.token, archived.id, {
      title: "Archived task",
    });

    const archiveResponse = await app.request(
      `/api/projects/${archived.id}/archive`,
      methodRequest("POST", owner.token),
    );
    expect(archiveResponse.status).toBe(200);

    const withoutArchived = await getSummaryBoard(app, owner.token, team.id);
    expect(withoutArchived.projects.map((project) => project.id)).toEqual([active.id]);
    expect(JSON.stringify(withoutArchived)).not.toContain(archivedTask.id);
    const activeTaskIds = withoutArchived.columns
      .flatMap((column) => column.tasks)
      .map((task) => task.id);
    expect(activeTaskIds).toEqual([activeTask.id]);

    const restoreResponse = await app.request(
      `/api/projects/${archived.id}/restore`,
      methodRequest("POST", owner.token),
    );
    expect(restoreResponse.status).toBe(200);
    const withRestored = await getSummaryBoard(app, owner.token, team.id);
    expect(withRestored.projects.map((project) => project.id)).toEqual([active.id, archived.id]);
    const restoredTaskIds = withRestored.columns
      .flatMap((column) => column.tasks)
      .map((task) => task.id)
      .sort();
    expect(restoredTaskIds).toEqual([activeTask.id, archivedTask.id].sort());
  });
});

describe("participant project isolation", () => {
  it("shows 5 and 3 projects to scoped members and all to owner/admin", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const five = await register(app, "five@example.com", "Five");
    const three = await register(app, "three@example.com", "Three");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    await addWorkspaceMember(app, owner.token, team.id, five.id);
    await addWorkspaceMember(app, owner.token, team.id, three.id);

    const projects: ProjectDto[] = [];
    for (let index = 1; index <= 7; index += 1) {
      projects.push(
        await createProject(app, owner.token, team.id, {
          name: `Project ${index}`,
          prefix: `P${index}`,
        }),
      );
    }
    for (const [index, project] of projects.entries()) {
      const roles = await listRoles(app, owner.token, project.id);
      const viewerRoleId = roleByPreset(roles, "viewer").id;
      if (index < 5) {
        await addProjectMember(app, owner.token, project.id, five.id, viewerRoleId);
      }
      if (index >= 4) {
        await addProjectMember(app, owner.token, project.id, three.id, viewerRoleId);
      }
    }
    for (const project of projects) {
      await createTask(app, owner.token, project.id, { title: `Task ${project.prefix}` });
      const noteResponse = await app.request(
        `/api/projects/${project.id}/notes`,
        jsonRequest(
          { title: `Note ${project.prefix}`, body: `Body ${project.prefix}` },
          owner.token,
        ),
      );
      expect(noteResponse.status).toBe(201);
    }

    const allProjectIds = projects.map((project) => project.id).sort();
    const fiveProjectIds = projects
      .slice(0, 5)
      .map((project) => project.id)
      .sort();
    const threeProjectIds = projects
      .slice(4, 7)
      .map((project) => project.id)
      .sort();

    const listUserProjects = async (token: string): Promise<string[]> => {
      const body = await getJson<{ projects: ProjectDto[] }>(
        app,
        `/api/workspaces/${team.id}/projects`,
        token,
      );
      return body.projects.map((project) => project.id).sort();
    };

    const assertIsolation = async (token: string, expectedProjectIds: string[]) => {
      expect(await listUserProjects(token)).toEqual(expectedProjectIds);

      const summary = await getSummaryBoard(app, token, team.id);
      expect(summary.projects.map((project) => project.id).sort()).toEqual(expectedProjectIds);
      for (const column of summary.columns) {
        for (const task of column.tasks) {
          expect(expectedProjectIds).toContain(task.projectId);
        }
      }

      for (const query of ["", "?search=Task"]) {
        const tasks = await getJson<TaskListResponse>(
          app,
          `/api/workspaces/${team.id}/tasks?limit=100${query ? `&${query.slice(1)}` : ""}`,
          token,
        );
        expect(tasks.total).toBe(expectedProjectIds.length);
        expect(tasks.tasks.every((task) => expectedProjectIds.includes(task.projectId))).toBe(true);
      }

      for (const query of ["", "?q=Note"]) {
        const notes = await getJson<{ notes: { projectId: string | null }[]; total: number }>(
          app,
          `/api/workspaces/${team.id}/notes?limit=100${query ? `&${query.slice(1)}` : ""}`,
          token,
        );
        expect(notes.total).toBe(expectedProjectIds.length);
        expect(
          notes.notes.every(
            (note) => note.projectId !== null && expectedProjectIds.includes(note.projectId),
          ),
        ).toBe(true);
      }
    };

    await assertIsolation(five.token, fiveProjectIds);
    await assertIsolation(three.token, threeProjectIds);
    await assertIsolation(owner.token, allProjectIds);
    await assertIsolation(admin.token, allProjectIds);

    const hiddenFromFive = await app.request(`/api/projects/${projects[5]!.id}/tasks`, {
      headers: authHeaders(five.token),
    });
    expect(hiddenFromFive.status).toBe(404);
    const hiddenNotesFromFive = await app.request(`/api/projects/${projects[5]!.id}/notes`, {
      headers: authHeaders(five.token),
    });
    expect(hiddenNotesFromFive.status).toBe(404);

    const membersResponse = await app.request(`/api/projects/${projects[4]!.id}/members`, {
      headers: authHeaders(owner.token),
    });
    expect(membersResponse.status).toBe(200);
    const membersBody = (await membersResponse.json()) as {
      members: { id: string; userId: string | null }[];
    };
    const projectMembers = membersBody.members;
    const fiveMembership = projectMembers.find((member) => member.userId === five.id);
    expect(fiveMembership).toBeDefined();
    const revoke = await app.request(
      `/api/projects/${projects[4]!.id}/members/${fiveMembership!.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(revoke.status).toBe(200);
    const remainingProjectIds = projects
      .slice(0, 4)
      .map((project) => project.id)
      .sort();
    await assertIsolation(five.token, remainingProjectIds);
    const revokedProject = await app.request(`/api/projects/${projects[4]!.id}`, {
      headers: authHeaders(five.token),
    });
    expect(revokedProject.status).toBe(404);
    expect(await listUserProjects(three.token)).toEqual(threeProjectIds);
  });
});
