import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import {
  type ActivityEventDto,
  type AutomationRunListResponse,
  type ColumnDto,
  type FieldDefinitionDto,
  type ProjectDto,
  type ProjectRoleDto,
  type TaskDto,
  type WorkspaceDto,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import {
  ConnectionRegistry,
  SqliteSyncPersistence,
  SyncGateway,
  SyncMaterializer,
  type SyncAccessRevoker,
} from "../sync";
import { AutomationsService } from "./service";

type App = ReturnType<typeof createApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (
  syncAccessRevoker?: SyncAccessRevoker,
): {
  app: App;
  db: DatabaseSync;
  clock: { current: Date };
  service: AutomationsService;
} => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-engine-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-04-01T00:00:00.000Z") };
  const now = () => clock.current;
  const app = createApp({ db, now, syncAccessRevoker });
  const service = new AutomationsService({ db, now });
  return { app, db, clock, service };
};

const createSpyRevoker = (): {
  revoker: SyncAccessRevoker;
  revokedTasks: string[];
  revokedTaskUsers: { taskId: string; userId: string }[];
} => {
  const revokedTasks: string[] = [];
  const revokedTaskUsers: { taskId: string; userId: string }[] = [];
  const noop = (): void => {};
  return {
    revokedTasks,
    revokedTaskUsers,
    revoker: {
      revokeWorkspace: noop,
      revokeUserInWorkspace: noop,
      revokeProject: noop,
      revokeUserInProject: noop,
      revokeTask: (taskId) => {
        revokedTasks.push(taskId);
      },
      revokeUserOnTask: (taskId, userId) => {
        revokedTaskUsers.push({ taskId, userId });
      },
      revokeView: noop,
      revokeNote: noop,
      revokeUser: noop,
      revokeSession: noop,
    },
  };
};

const createRole = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<ProjectRoleDto> => {
  const response = await apiJson<{ role: ProjectRoleDto }>(
    app,
    "POST",
    `/api/projects/${projectId}/roles`,
    token,
    body,
    201,
  );
  return response.role;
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

const methodRequest = (method: Method, token?: string, body?: unknown): RequestInit => ({
  method,
  headers: {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const apiJson = async <T>(
  app: App,
  method: Method,
  path: string,
  token: string,
  body?: unknown,
  expectedStatus = 200,
): Promise<T> => {
  const response = await app.request(path, methodRequest(method, token, body));
  expect(response.status).toBe(expectedStatus);
  return (await response.json()) as T;
};

const expectError = async (
  app: App,
  method: Method,
  path: string,
  token: string,
  body: unknown,
  expectedStatus: number,
  error: string,
): Promise<void> => {
  const response = await app.request(path, methodRequest(method, token, body));
  expect(response.status).toBe(expectedStatus);
  expect(await response.json()).toEqual({ error });
};

interface RegisteredUser {
  id: string;
  token: string;
}

const register = async (app: App, email: string): Promise<RegisteredUser> => {
  const response = await app.request(
    "/api/auth/register",
    methodRequest("POST", undefined, {
      email,
      password: "correct-horse-battery",
      displayName: email,
    }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token };
};

const createTeam = async (app: App, token: string): Promise<WorkspaceDto> => {
  const body = await apiJson<{ workspace: WorkspaceDto }>(
    app,
    "POST",
    "/api/workspaces",
    token,
    { name: "Team" },
    201,
  );
  return body.workspace;
};

const addWorkspaceMember = async (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
): Promise<void> => {
  await apiJson(
    app,
    "POST",
    `/api/workspaces/${workspaceId}/members`,
    token,
    {
      userId,
      role: "member",
    },
    201,
  );
};

const createProject = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<ProjectDto> => {
  const response = await apiJson<{ project: ProjectDto }>(
    app,
    "POST",
    `/api/workspaces/${workspaceId}/projects`,
    token,
    body,
    201,
  );
  return response.project;
};

const listRoles = async (app: App, token: string, projectId: string): Promise<ProjectRoleDto[]> => {
  const body = await apiJson<{ roles: ProjectRoleDto[] }>(
    app,
    "GET",
    `/api/projects/${projectId}/roles`,
    token,
  );
  return body.roles;
};

const addProjectMember = async (
  app: App,
  token: string,
  projectId: string,
  userId: string,
  roleId: string,
): Promise<void> => {
  await apiJson(app, "POST", `/api/projects/${projectId}/members`, token, { userId, roleId }, 201);
};

const createColumn = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<ColumnDto> => {
  const response = await apiJson<{ column: ColumnDto }>(
    app,
    "POST",
    `/api/projects/${projectId}/columns`,
    token,
    body,
    201,
  );
  return response.column;
};

const firstNonDoneColumnId = async (
  app: App,
  token: string,
  projectId: string,
  doneColumnId: string,
): Promise<string> => {
  const response = await apiJson<{ columns: ColumnDto[] }>(
    app,
    "GET",
    `/api/projects/${projectId}/columns`,
    token,
  );
  const fallback = response.columns.find(
    (column) => column.id !== doneColumnId && !column.isDoneColumn,
  );
  if (!fallback) {
    throw new Error("expected non-done fallback column");
  }
  return fallback.id;
};

const createField = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<FieldDefinitionDto> => {
  const response = await apiJson<{ field: FieldDefinitionDto }>(
    app,
    "POST",
    `/api/workspaces/${workspaceId}/fields`,
    token,
    body,
    201,
  );
  return response.field;
};

const putProjectFields = async (
  app: App,
  token: string,
  projectId: string,
  fieldIds: string[],
): Promise<void> => {
  await apiJson(app, "PUT", `/api/projects/${projectId}/fields`, token, {
    fields: fieldIds.map((fieldId) => ({ fieldId })),
  });
};

const createTask = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<TaskDto> => {
  const response = await apiJson<{ task: TaskDto }>(
    app,
    "POST",
    `/api/projects/${projectId}/tasks`,
    token,
    body,
    201,
  );
  return response.task;
};

const patchTask = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
): Promise<TaskDto> => {
  const response = await apiJson<{ task: TaskDto }>(
    app,
    "PATCH",
    `/api/tasks/${taskId}`,
    token,
    body,
  );
  return response.task;
};

const getTask = async (app: App, token: string, taskId: string): Promise<TaskDto> => {
  const body = await apiJson<{ task: TaskDto }>(app, "GET", `/api/tasks/${taskId}`, token);
  return body.task;
};

const taskAction = async (
  app: App,
  token: string,
  taskId: string,
  action: string,
): Promise<TaskDto> => {
  const body = await apiJson<{ task: TaskDto }>(
    app,
    "POST",
    `/api/tasks/${taskId}/${action}`,
    token,
  );
  return body.task;
};

interface ProviderEmitter {
  on(event: string, listener: (...args: unknown[]) => void): void;
}

const providerEmitter = (provider: HocuspocusProvider): ProviderEmitter =>
  provider as unknown as ProviderEmitter;

const waitForSynced = (provider: HocuspocusProvider): Promise<void> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      action();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("sync timeout"))), 5000);
    const emitter = providerEmitter(provider);
    if ((provider as unknown as { isSynced?: boolean }).isSynced === true) {
      finish(resolve);
      return;
    }
    emitter.on("synced", () => finish(resolve));
    emitter.on("authenticationFailed", (event: unknown) => {
      const reason =
        typeof event === "object" &&
        event !== null &&
        typeof (event as { reason?: unknown }).reason === "string"
          ? (event as { reason: string }).reason
          : "";
      finish(() => reject(new Error(reason ? `auth_failed:${reason}` : "auth_failed")));
    });
    emitter.on("close", () => finish(() => reject(new Error("closed"))));
    emitter.on("disconnect", () => finish(() => reject(new Error("disconnected"))));
  });

const waitForDisconnect = (provider: HocuspocusProvider): Promise<void> =>
  new Promise((resolve, reject) => {
    let settled = false;
    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new Error("not disconnected"));
    }, 5000);
    const emitter = providerEmitter(provider);
    emitter.on("close", done);
    emitter.on("disconnect", done);
    emitter.on("authenticationFailed", done);
  });

const listRuns = async (
  app: App,
  token: string,
  projectId: string,
  query = "",
): Promise<AutomationRunListResponse> =>
  apiJson<AutomationRunListResponse>(
    app,
    "GET",
    `/api/projects/${projectId}/automations/runs${query}`,
    token,
  );

describe("automation engine execution", () => {
  it("applies on-drop/transfer rules, records runs/activity and stays idempotent", async () => {
    const spy = createSpyRevoker();
    const { app } = setup(spy.revoker);
    const owner = await register(app, "owner@example.com");
    const member = await register(app, "member@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    const source = await createProject(app, owner.token, team.id, {
      name: "Source",
      prefix: "SRC",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "DST",
    });
    const sourceRoles = await listRoles(app, owner.token, source.id);
    const memberRole = sourceRoles.find((role) => role.preset === "member");
    expect(memberRole).toBeDefined();
    await addProjectMember(app, owner.token, source.id, member.id, memberRole!.id);
    const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
    const done = await createColumn(app, owner.token, source.id, { name: "Done" });
    const targetColumn = await createColumn(app, owner.token, target.id, { name: "Handoff" });
    await apiJson(app, "PATCH", `/api/projects/${source.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    const field = await createField(app, owner.token, team.id, { name: "Note", type: "text" });
    const targetField = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [{ id: "handoff", label: "Handoff" }],
    });
    await putProjectFields(app, owner.token, source.id, [field.id]);
    await putProjectFields(app, owner.token, target.id, [targetField.id]);
    await apiJson(app, "PATCH", `/api/projects/${source.id}/automations/settings`, owner.token, {
      autoCompleteOnDropToDone: true,
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: drop.id,
        dueDate: "2026-05-01",
        dueTime: "09:30",
        assigneeUserId: member.id,
        fieldValues: { [field.id]: "dropped" },
      },
      201,
    );
    const transferRule = await apiJson<{ rule: { id: string } }>(
      app,
      "POST",
      `/api/projects/${source.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [drop.id],
        targetProjectId: target.id,
        targetColumnId: targetColumn.id,
        addAssigneeIds: [member.id],
        fieldValues: { [targetField.id]: "handoff" },
      },
      201,
    );

    const task = await createTask(app, owner.token, source.id, {
      title: "Move me",
      status: inbox.id,
      fieldValues: { [field.id]: "initial" },
    });
    const child = await createTask(app, owner.token, source.id, {
      title: "Child task",
      status: inbox.id,
      parentId: task.id,
    });
    const moved = await patchTask(app, owner.token, task.id, { status: drop.id });
    expect(moved.projectId).toBe(target.id);
    expect(moved.humanId).toBe("DST-1");
    expect(moved.status).toBe(targetColumn.id);
    expect(moved.dueDate).toBe("2026-05-01");
    expect(moved.dueTime).toBe("09:30");
    expect(moved.assignees).toContain(member.id);
    expect((await getTask(app, owner.token, child.id)).parentId).toBeNull();
    expect(spy.revokedTasks).toContain(task.id);
    const movedFields = await apiJson<{ fieldValues: Record<string, unknown> }>(
      app,
      "GET",
      `/api/tasks/${task.id}/fields`,
      owner.token,
    );
    expect(movedFields.fieldValues).toEqual({ [targetField.id]: "handoff" });

    const runs = await listRuns(app, owner.token, source.id, `?taskId=${task.id}`);
    expect(runs.total).toBe(2);
    expect(runs.runs.map((run) => run.ruleKind).sort()).toEqual(["on_drop_rule", "transfer_rule"]);
    const transferRun = runs.runs.find((run) => run.ruleKind === "transfer_rule");
    expect(transferRun).toMatchObject({
      projectId: source.id,
      ruleId: transferRule.rule.id,
      status: "applied",
      actorId: owner.id,
    });
    expect(transferRun?.result).toMatchObject({
      fromProjectId: source.id,
      toProjectId: target.id,
      humanId: "DST-1",
    });
    expect((await listRuns(app, member.token, source.id)).total).toBe(2);
    await expectError(
      app,
      "GET",
      `/api/projects/${source.id}/automations/runs?ruleKind=bad`,
      owner.token,
      undefined,
      400,
      "invalid_input",
    );
    const activity = await apiJson<{ activity: ActivityEventDto[] }>(
      app,
      "GET",
      `/api/tasks/${task.id}/history`,
      owner.token,
    );
    expect(
      activity.activity.some(
        (event) =>
          event.type === "task_updated" &&
          event.changes.projectId?.to === target.id &&
          event.actorId === owner.id,
      ),
    ).toBe(true);
    expect(
      activity.activity.some((event) => event.type === "task_updated" && event.changes.dueDate),
    ).toBe(true);

    const again = await patchTask(app, owner.token, task.id, { status: targetColumn.id });
    expect(again.humanId).toBe("DST-1");
    expect((await listRuns(app, owner.token, source.id, `?taskId=${task.id}`)).total).toBe(2);

    const doneTask = await createTask(app, owner.token, source.id, {
      title: "Drop to done",
      status: inbox.id,
    });
    const droppedToDone = await patchTask(app, owner.token, doneTask.id, { status: done.id });
    expect(droppedToDone.completedAt).not.toBeNull();
    const completedRuns = await listRuns(
      app,
      owner.token,
      source.id,
      `?taskId=${doneTask.id}&ruleKind=board_settings`,
    );
    expect(completedRuns.runs.map((run) => run.ruleId)).toContain("auto_complete_on_drop");
    const repeatComplete = await taskAction(app, owner.token, doneTask.id, "complete");
    expect(repeatComplete.completedAt).toBe(droppedToDone.completedAt);
    const doneTaskRuns = await listRuns(app, owner.token, source.id, `?taskId=${doneTask.id}`);
    expect(doneTaskRuns.total).toBe(completedRuns.total);

    await apiJson(app, "PATCH", `/api/projects/${source.id}/automations/settings`, owner.token, {
      autoMoveOnComplete: false,
    });
    const manual = await createTask(app, owner.token, source.id, {
      title: "No auto move",
      status: inbox.id,
    });
    const completed = await taskAction(app, owner.token, manual.id, "complete");
    expect(completed.completedAt).not.toBeNull();
    expect(completed.status).toBe(inbox.id);

    const managerRoleId = sourceRoles.find((role) => role.preset === "manager")!.id;
    const sourceMembers = await apiJson<{
      members: { id: string; userId: string | null }[];
    }>(app, "GET", `/api/projects/${source.id}/members`, owner.token);
    const memberRow = sourceMembers.members.find((row) => row.userId === member.id);
    expect(memberRow).toBeDefined();
    await apiJson(
      app,
      "PATCH",
      `/api/projects/${source.id}/members/${memberRow!.id}`,
      owner.token,
      { roleId: managerRoleId },
    );
    const hiddenTarget = await createTask(app, owner.token, source.id, {
      title: "Member move",
      status: inbox.id,
    });
    const memberMove = await patchTask(app, member.token, hiddenTarget.id, { status: drop.id });
    expect(memberMove.projectId).toBe(source.id);
    expect(memberMove.status).toBe(drop.id);
    const skipped = await listRuns(app, owner.token, source.id, `?taskId=${hiddenTarget.id}`);
    const skippedTransfer = skipped.runs.find(
      (run) =>
        run.ruleKind === "transfer_rule" &&
        run.status === "skipped" &&
        run.result.reason === "target_project_inaccessible",
    );
    expect(skippedTransfer?.result).toEqual({ reason: "target_project_inaccessible" });
  });

  it("enforces on-create defaults, assignee mode and required fields", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com");
    const member = await register(app, "member@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Create",
      prefix: "CRT",
    });
    const field = await createField(app, owner.token, team.id, { name: "Required", type: "text" });
    const checkbox = await createField(app, owner.token, team.id, {
      name: "Flag",
      type: "checkbox",
    });
    await putProjectFields(app, owner.token, project.id, [field.id, checkbox.id]);
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateDefaultFieldIds: [checkbox.id],
      onCreateRequiredFieldIds: [field.id],
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: member.id,
    });
    await expectError(
      app,
      "POST",
      `/api/projects/${project.id}/tasks`,
      owner.token,
      { title: "Missing required" },
      400,
      "invalid_input",
    );
    const created = await createTask(app, owner.token, project.id, {
      title: "With required",
      fieldValues: { [field.id]: "yes" },
    });
    expect(created.assignees).toEqual([member.id]);
    const createdFields = await apiJson<{ fieldValues: Record<string, unknown> }>(
      app,
      "GET",
      `/api/tasks/${created.id}/fields`,
      owner.token,
    );
    expect(createdFields.fieldValues).toEqual({ [field.id]: "yes", [checkbox.id]: false });
    await expectError(
      app,
      "PATCH",
      `/api/tasks/${created.id}/fields`,
      owner.token,
      { [field.id]: null },
      400,
      "invalid_input",
    );
    await expectError(
      app,
      "PUT",
      `/api/tasks/${created.id}/fields`,
      owner.token,
      {},
      400,
      "invalid_input",
    );
    const runs = await listRuns(app, owner.token, project.id, `?taskId=${created.id}`);
    expect(runs.runs.map((run) => run.ruleId).sort()).toEqual([
      "on_create_assignee",
      "on_create_defaults",
    ]);
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateAssigneeMode: "author",
    });
    const authorCreated = await createTask(app, owner.token, project.id, {
      title: "Author assigned",
      assignees: [],
      fieldValues: { [field.id]: "ok" },
    });
    expect(authorCreated.assignees).toEqual([owner.id]);
  });

  it("stops repeated on-drop cycles with loop guard runs", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Loop",
      prefix: "LOOP",
    });
    const a = await createColumn(app, owner.token, project.id, { name: "A" });
    const b = await createColumn(app, owner.token, project.id, { name: "B" });
    const c = await createColumn(app, owner.token, project.id, { name: "C" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: a.id, setColumnId: b.id },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: b.id, setColumnId: a.id },
      201,
    );
    const task = await createTask(app, owner.token, project.id, { title: "Cyclic", status: c.id });
    const moved = await patchTask(app, owner.token, task.id, { status: a.id });
    expect(moved.status).toBe(a.id);
    const runs = await listRuns(app, owner.token, project.id, `?taskId=${task.id}`);
    expect(runs.total).toBeLessThanOrEqual(4);
    expect(
      runs.runs.some(
        (run) =>
          run.ruleKind === "board_settings" &&
          run.ruleId === "loop_guard" &&
          run.status === "skipped",
      ),
    ).toBe(true);
  });

  it("sweeps auto-archive on exact delay boundaries idempotently", async () => {
    const { app, clock, service } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Sweep",
      prefix: "SWP",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const done = await createColumn(app, owner.token, project.id, { name: "Done" });
    await apiJson(app, "PATCH", `/api/projects/${project.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      autoArchiveCompleted: true,
      autoArchiveDelayDays: 2,
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Archived later",
      status: inbox.id,
    });
    const completedAt = new Date("2026-04-01T00:00:00.000Z");
    clock.current = completedAt;
    await taskAction(app, owner.token, task.id, "complete");
    const deadline = completedAt.getTime() + 2 * 24 * 60 * 60 * 1000;
    const before = service.runScheduledAutomations(new Date(deadline - 1));
    expect(before.archivedTaskIds).toEqual([]);
    expect((await getTask(app, owner.token, task.id)).archivedAt).toBeNull();
    const at = service.runScheduledAutomations(new Date(deadline));
    expect(at.archivedTaskIds).toEqual([task.id]);
    expect((await getTask(app, owner.token, task.id)).archivedAt).toBe(
      new Date(deadline).toISOString(),
    );
    const repeated = service.runScheduledAutomations(new Date(deadline));
    expect(repeated.archivedTaskIds).toEqual([]);
    const runs = await listRuns(app, owner.token, project.id, `?taskId=${task.id}`);
    expect(
      runs.runs.filter(
        (run) => run.ruleKind === "board_settings" && run.ruleId === "auto_archive_completed",
      ),
    ).toHaveLength(1);
    const activity = await apiJson<{ activity: ActivityEventDto[] }>(
      app,
      "GET",
      `/api/tasks/${task.id}/history`,
      owner.token,
    );
    expect(
      activity.activity.some((event) => event.type === "task_archived" && event.actorId === null),
    ).toBe(true);
  });

  it("runs Yjs materialization automations idempotently across rebuildAll", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const member = await register(app, "member@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    const source = await createProject(app, owner.token, team.id, {
      name: "SyncSrc",
      prefix: "SYS",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "SyncDst",
      prefix: "SYD",
    });
    const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
    const done = await createColumn(app, owner.token, source.id, { name: "Done" });
    const targetCol = await createColumn(app, owner.token, target.id, { name: "Handoff" });
    await apiJson(app, "PATCH", `/api/projects/${source.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    const reqField = await createField(app, owner.token, team.id, { name: "Req", type: "text" });
    const flagField = await createField(app, owner.token, team.id, {
      name: "AutoFlag",
      type: "checkbox",
    });
    const targetField = await createField(app, owner.token, team.id, {
      name: "DstTag",
      type: "text",
    });
    await putProjectFields(app, owner.token, source.id, [reqField.id, flagField.id]);
    await putProjectFields(app, owner.token, target.id, [targetField.id]);
    await apiJson(app, "PATCH", `/api/projects/${source.id}/automations/settings`, owner.token, {
      autoMoveOnComplete: true,
      onCreateDefaultFieldIds: [flagField.id],
      onCreateRequiredFieldIds: [reqField.id],
      onCreateAssigneeMode: "author",
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: drop.id,
        dueDate: "2026-06-01",
        assigneeUserId: member.id,
      },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [drop.id],
        targetProjectId: target.id,
        targetColumnId: targetCol.id,
        removeAssigneeIds: [owner.id],
        addAssigneeIds: [member.id],
        fieldValues: { [targetField.id]: "synced" },
      },
      201,
    );

    const persistence = new SqliteSyncPersistence({ db, now: () => clock.current });
    const materializer = new SyncMaterializer({ db, now: () => clock.current });

    const missingReqDoc = new Y.Doc();
    const missingFields = missingReqDoc.getMap("fields");
    missingFields.set("projectId", source.id);
    missingFields.set("humanId", "SYS-10");
    missingFields.set("title", "Missing required");
    missingFields.set("columnId", inbox.id);
    missingFields.set("createdBy", owner.id);
    const rejected = materializer.materializeDocument(
      "task:missing-req",
      missingReqDoc,
      undefined,
      { automationActorId: owner.id },
    );
    expect(rejected.applied).toBe(false);
    expect(rejected.reason).toBe("required_fields_missing");
    expect(db.prepare("SELECT id FROM tasks WHERE id = 'missing-req'").get()).toBeUndefined();
    expect(
      db
        .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
        .get(source.id),
    ).toBeUndefined();

    const taskDoc = new Y.Doc();
    const fields = taskDoc.getMap("fields");
    fields.set("projectId", source.id);
    fields.set("humanId", "SYS-1");
    fields.set("title", "Offline task");
    fields.set("columnId", inbox.id);
    fields.set("createdBy", owner.id);
    taskDoc.getMap("fieldValues").set(reqField.id, "initial");
    const created = materializer.materializeDocument("task:offline-1", taskDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(created.applied).toBe(true);
    expect(created.automationsApplied).toBe(true);
    expect(taskDoc.getMap("fieldValues").get(flagField.id)).toBe(false);
    expect(taskDoc.getArray("assignees").toArray()).toEqual([owner.id]);

    taskDoc.getMap("fieldValues").set(reqField.id, null);
    materializer.normalizeTaskFieldValues("offline-1", taskDoc);
    expect(taskDoc.getMap("fieldValues").get(reqField.id)).toBe("initial");

    taskDoc.getMap("fieldValues").set(reqField.id, "  updated  ");
    materializer.normalizeTaskFieldValues("offline-1", taskDoc);
    expect(taskDoc.getMap("fieldValues").get(reqField.id)).toBe("updated");
    materializer.materializeDocument("task:offline-1", taskDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(
      (
        db
          .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
          .get("offline-1", reqField.id) as { value: string } | undefined
      )?.value,
    ).toBe('"updated"');

    const childTask = await createTask(app, owner.token, source.id, {
      title: "Offline child",
      status: inbox.id,
      parentId: "offline-1",
      fieldValues: { [reqField.id]: "child-ok" },
    });
    expect(childTask.humanId).toBe("SYS-2");
    const childDoc = new Y.Doc();
    materializer.hydrateDocument(`task:${childTask.id}`, childDoc, { syncFromReadModel: true });
    persistence.save(`task:${childTask.id}`, Y.encodeStateAsUpdate(childDoc));

    taskDoc.getMap("fields").set("columnId", drop.id);
    const originalMoveState = Y.encodeStateAsUpdate(taskDoc);
    const moved = materializer.materializeDocument("task:offline-1", taskDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(moved.applied).toBe(true);
    expect(moved.automationsApplied).toBe(true);
    expect(moved.revocations?.taskTransferred).toEqual(["offline-1"]);
    expect(moved.revocations?.taskUnassignedUsers).toContainEqual({
      taskId: "offline-1",
      userId: owner.id,
    });
    expect(taskDoc.getMap("fields").get("projectId")).toBe(target.id);
    expect(taskDoc.getMap("fields").get("humanId")).toBe("SYD-1");
    expect(taskDoc.getMap("fields").get("columnId")).toBe(targetCol.id);
    expect(taskDoc.getMap("fields").get("dueDate")).toBe("2026-06-01");
    expect(taskDoc.getMap("fieldValues").get(targetField.id)).toBe("synced");
    expect((await getTask(app, owner.token, childTask.id)).parentId).toBeNull();
    persistence.save("task:offline-1", Y.encodeStateAsUpdate(taskDoc));

    const runsBeforeReplay = (
      db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number }
    ).count;
    const replayDoc = new Y.Doc();
    Y.applyUpdate(replayDoc, originalMoveState);
    const replayed = materializer.materializeDocument("task:offline-1", replayDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(replayed.applied).toBe(true);
    expect(replayed.automationsApplied).toBeUndefined();
    expect(
      db
        .prepare("SELECT project_id, human_id, column_id, due_date FROM tasks WHERE id = ?")
        .get("offline-1"),
    ).toEqual({
      project_id: target.id,
      human_id: "SYD-1",
      column_id: targetCol.id,
      due_date: "2026-06-01",
    });
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsBeforeReplay);

    const completeDoc = new Y.Doc();
    completeDoc.getMap("fields").set("projectId", source.id);
    completeDoc.getMap("fields").set("humanId", "SYS-3");
    completeDoc.getMap("fields").set("title", "Complete offline");
    completeDoc.getMap("fields").set("columnId", inbox.id);
    completeDoc.getMap("fields").set("createdBy", owner.id);
    completeDoc.getMap("fieldValues").set(reqField.id, "ok");
    materializer.materializeDocument("task:offline-2", completeDoc, undefined, {
      automationActorId: owner.id,
    });
    completeDoc.getMap("fields").set("completedAt", "2026-04-02T00:00:00.000Z");
    const completed = materializer.materializeDocument("task:offline-2", completeDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(completed.applied).toBe(true);
    expect(completed.automationsApplied).toBe(true);
    expect(completeDoc.getMap("fields").get("columnId")).toBe(done.id);
    completeDoc.getMap("fields").set("completedAt", null);
    const uncompleted = materializer.materializeDocument("task:offline-2", completeDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(uncompleted.applied).toBe(true);
    expect(uncompleted.automationsApplied).toBe(true);
    expect(completeDoc.getMap("fields").get("columnId")).toBe(
      await firstNonDoneColumnId(app, owner.token, source.id, done.id),
    );
    persistence.save("task:offline-2", Y.encodeStateAsUpdate(completeDoc));

    const runsBeforeRebuild = (
      db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number }
    ).count;
    const counterBefore = (
      db
        .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
        .get(target.id) as { last_number: number }
    ).last_number;
    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.applied).toBeGreaterThanOrEqual(3);
    const restored = db
      .prepare("SELECT project_id, human_id, column_id, due_date FROM tasks WHERE id = ?")
      .get("offline-1") as {
      project_id: string;
      human_id: string;
      column_id: string;
      due_date: string;
    };
    expect(restored).toEqual({
      project_id: target.id,
      human_id: "SYD-1",
      column_id: targetCol.id,
      due_date: "2026-06-01",
    });
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsBeforeRebuild);
    expect(
      (
        db
          .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
          .get(target.id) as { last_number: number }
      ).last_number,
    ).toBe(counterBefore);

    const rebuiltAgain = materializer.rebuildAll();
    expect(rebuiltAgain.applied).toBeGreaterThanOrEqual(3);
    expect(
      db
        .prepare("SELECT project_id, human_id, column_id, due_date FROM tasks WHERE id = ?")
        .get("offline-1"),
    ).toEqual({
      project_id: target.id,
      human_id: "SYD-1",
      column_id: targetCol.id,
      due_date: "2026-06-01",
    });
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsBeforeRebuild);
    expect(
      (
        db
          .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
          .get(target.id) as { last_number: number }
      ).last_number,
    ).toBe(counterBefore);

    expect(
      (
        db
          .prepare(
            "SELECT task_id FROM automation_runs " +
              "WHERE rule_kind = 'transfer_rule' ORDER BY created_at ASC LIMIT 1",
          )
          .get() as { task_id: string | null }
      ).task_id,
    ).toBeNull();
    const postRebuildReplayDoc = new Y.Doc();
    Y.applyUpdate(postRebuildReplayDoc, originalMoveState);
    const postRebuildReplayed = materializer.materializeDocument(
      "task:offline-1",
      postRebuildReplayDoc,
      undefined,
      { automationActorId: owner.id },
    );
    expect(postRebuildReplayed.applied).toBe(true);
    expect(postRebuildReplayed.automationsApplied).toBeUndefined();
    expect(
      db
        .prepare("SELECT project_id, human_id, column_id, due_date FROM tasks WHERE id = ?")
        .get("offline-1"),
    ).toEqual({
      project_id: target.id,
      human_id: "SYD-1",
      column_id: targetCol.id,
      due_date: "2026-06-01",
    });
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsBeforeRebuild);
  });

  it("enforces member and own_only permissions on automations and run history", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com");
    const member = await register(app, "member@example.com");
    const ownOnlyUser = await register(app, "own@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    await addWorkspaceMember(app, owner.token, team.id, ownOnlyUser.id);
    const source = await createProject(app, owner.token, team.id, {
      name: "AclSrc",
      prefix: "ACS",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "AclDst",
      prefix: "ACD",
    });
    const sourceRoles = await listRoles(app, owner.token, source.id);
    const memberRole = sourceRoles.find((role) => role.preset === "member")!;
    const ownOnlySourceRole = await createRole(app, owner.token, source.id, {
      name: "Own Source",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    const ownOnlyTargetRole = await createRole(app, owner.token, target.id, {
      name: "Own Target",
      flags: { view_project: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, source.id, member.id, memberRole.id);
    await addProjectMember(app, owner.token, source.id, ownOnlyUser.id, ownOnlySourceRole.id);
    await addProjectMember(app, owner.token, target.id, ownOnlyUser.id, ownOnlyTargetRole.id);

    const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
    const targetCol = await createColumn(app, owner.token, target.id, { name: "Handoff" });
    await expectError(
      app,
      "PATCH",
      `/api/projects/${source.id}/automations/settings`,
      member.token,
      { autoMoveOnComplete: false },
      403,
      "forbidden",
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-07-01" },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [drop.id],
        targetProjectId: target.id,
        targetColumnId: targetCol.id,
        removeAssigneeIds: [ownOnlyUser.id],
      },
      201,
    );

    const otherTask = await createTask(app, owner.token, source.id, {
      title: "Other task",
      status: inbox.id,
      assignees: [member.id],
    });
    const memberMoved = await patchTask(app, member.token, otherTask.id, { status: drop.id });
    expect(memberMoved.dueDate).toBe("2026-07-01");

    const ownTask = await createTask(app, owner.token, source.id, {
      title: "Own task",
      status: inbox.id,
      assignees: [ownOnlyUser.id],
    });
    const ownMoved = await patchTask(app, ownOnlyUser.token, ownTask.id, { status: drop.id });
    expect(ownMoved.projectId).toBe(source.id);
    expect(ownMoved.dueDate).toBe("2026-07-01");
    const ownRuns = await listRuns(app, ownOnlyUser.token, source.id);
    expect(ownRuns.runs.length).toBeGreaterThan(0);
    expect(ownRuns.runs.every((run) => run.taskId === ownTask.id)).toBe(true);
    const ownSkipped = ownRuns.runs.find(
      (run) =>
        run.ruleKind === "transfer_rule" &&
        run.status === "skipped" &&
        run.result.reason === "target_project_inaccessible",
    );
    expect(ownSkipped?.result).toEqual({ reason: "target_project_inaccessible" });
    await expectError(
      app,
      "GET",
      `/api/projects/${source.id}/automations/runs?limit=1e2`,
      owner.token,
      undefined,
      400,
      "invalid_input",
    );
    await expectError(
      app,
      "GET",
      `/api/projects/${source.id}/automations/runs?offset=%20`,
      owner.token,
      undefined,
      400,
      "invalid_input",
    );
  });

  it("re-runs auto-complete, on-drop and transfer on repeat transitions", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const source = await createProject(app, owner.token, team.id, {
      name: "RepeatSrc",
      prefix: "RPT",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "RepeatDst",
      prefix: "RPD",
    });
    const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
    const done = await createColumn(app, owner.token, source.id, { name: "Done" });
    const targetCol = await createColumn(app, owner.token, target.id, { name: "Handoff" });
    const returnCol = await createColumn(app, owner.token, target.id, { name: "Return" });
    await apiJson(app, "PATCH", `/api/projects/${source.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    await apiJson(app, "PATCH", `/api/projects/${source.id}/automations/settings`, owner.token, {
      autoCompleteOnDropToDone: true,
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-08-01" },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [drop.id],
        targetProjectId: target.id,
        targetColumnId: targetCol.id,
      },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${target.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [returnCol.id],
        targetProjectId: source.id,
        targetColumnId: inbox.id,
      },
      201,
    );

    const doneTask = await createTask(app, owner.token, source.id, {
      title: "Done twice",
      status: inbox.id,
    });
    const firstDone = await patchTask(app, owner.token, doneTask.id, { status: done.id });
    expect(firstDone.completedAt).not.toBeNull();
    const reopened = await taskAction(app, owner.token, doneTask.id, "uncomplete");
    expect(reopened.completedAt).toBeNull();
    expect(reopened.status).toBe(await firstNonDoneColumnId(app, owner.token, source.id, done.id));
    const secondDone = await patchTask(app, owner.token, doneTask.id, { status: done.id });
    expect(secondDone.completedAt).not.toBeNull();
    const doneRuns = await listRuns(
      app,
      owner.token,
      source.id,
      `?taskId=${doneTask.id}&ruleKind=board_settings`,
    );
    expect(doneRuns.runs.filter((run) => run.ruleId === "auto_complete_on_drop")).toHaveLength(2);

    const task = await createTask(app, owner.token, source.id, {
      title: "Bounce twice",
      status: inbox.id,
    });
    const firstMove = await patchTask(app, owner.token, task.id, { status: drop.id });
    expect(firstMove.projectId).toBe(target.id);
    expect(firstMove.status).toBe(targetCol.id);
    expect(firstMove.dueDate).toBe("2026-08-01");
    const returned = await patchTask(app, owner.token, task.id, { status: returnCol.id });
    expect(returned.projectId).toBe(source.id);
    expect(returned.status).toBe(inbox.id);
    await patchTask(app, owner.token, task.id, { dueDate: null });
    const secondMove = await patchTask(app, owner.token, task.id, { status: drop.id });
    expect(secondMove.projectId).toBe(target.id);
    expect(secondMove.status).toBe(targetCol.id);
    expect(secondMove.humanId).not.toBe(firstMove.humanId);
    expect(secondMove.dueDate).toBe("2026-08-01");
    const sourceRuns = await listRuns(app, owner.token, source.id, `?taskId=${task.id}`);
    expect(
      sourceRuns.runs.filter((run) => run.ruleKind === "on_drop_rule" && run.status === "applied"),
    ).toHaveLength(2);
    expect(
      sourceRuns.runs.filter((run) => run.ruleKind === "transfer_rule" && run.status === "applied"),
    ).toHaveLength(2);
  });

  it("persists REST automations into Yjs snapshots and survives repeated rebuildAll", async () => {
    const { app, db, clock, service } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const source = await createProject(app, owner.token, team.id, {
      name: "RestSrc",
      prefix: "RSB",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "RestDst",
      prefix: "RTD",
    });
    const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
    const done = await createColumn(app, owner.token, source.id, { name: "Done" });
    const handoff = await createColumn(app, owner.token, target.id, { name: "Handoff" });
    await apiJson(app, "PATCH", `/api/projects/${source.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    const dstTag = await createField(app, owner.token, team.id, { name: "DstTag", type: "text" });
    await putProjectFields(app, owner.token, target.id, [dstTag.id]);
    await apiJson(app, "PATCH", `/api/projects/${source.id}/automations/settings`, owner.token, {
      autoArchiveCompleted: true,
      autoArchiveDelayDays: 1,
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-09-10" },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [drop.id],
        targetProjectId: target.id,
        targetColumnId: handoff.id,
        fieldValues: { [dstTag.id]: "from-rest" },
      },
      201,
    );

    const parent = await createTask(app, owner.token, source.id, {
      title: "REST parent",
      status: inbox.id,
    });
    const child = await createTask(app, owner.token, source.id, {
      title: "REST child",
      status: inbox.id,
      parentId: parent.id,
    });
    const archTask = await createTask(app, owner.token, source.id, {
      title: "REST archive",
      status: inbox.id,
    });
    expect(
      db
        .prepare("SELECT 1 AS ok FROM yjs_documents WHERE document_name = ?")
        .get(`task:${parent.id}`),
    ).toEqual({ ok: 1 });
    expect(
      db
        .prepare("SELECT 1 AS ok FROM yjs_documents WHERE document_name = ?")
        .get(`task:${child.id}`),
    ).toEqual({ ok: 1 });

    const moved = await patchTask(app, owner.token, parent.id, { status: drop.id });
    expect(moved.projectId).toBe(target.id);
    expect(moved.humanId).toBe("RTD-1");

    await taskAction(app, owner.token, archTask.id, "complete");
    const archiveAt = new Date(clock.current.getTime() + 24 * 60 * 60 * 1000);
    clock.current = archiveAt;
    expect(service.runScheduledAutomations(archiveAt).archivedTaskIds).toEqual([archTask.id]);

    const runsBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number }
    ).count;
    const counterBefore = (
      db
        .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
        .get(target.id) as { last_number: number }
    ).last_number;

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    const firstRebuild = materializer.rebuildAll();
    expect(firstRebuild.applied).toBeGreaterThanOrEqual(3);
    const secondRebuild = materializer.rebuildAll();
    expect(secondRebuild.applied).toBeGreaterThanOrEqual(3);

    expect(
      db
        .prepare("SELECT project_id, human_id, column_id, due_date FROM tasks WHERE id = ?")
        .get(parent.id),
    ).toEqual({
      project_id: target.id,
      human_id: "RTD-1",
      column_id: handoff.id,
      due_date: "2026-09-10",
    });
    expect(
      (
        db
          .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
          .get(parent.id, dstTag.id) as { value: string } | undefined
      )?.value,
    ).toBe('"from-rest"');
    expect(
      (db.prepare("SELECT parent_id FROM tasks WHERE id = ?").get(child.id) as { parent_id: null })
        .parent_id,
    ).toBeNull();
    expect(
      (
        db.prepare("SELECT archived_at FROM tasks WHERE id = ?").get(archTask.id) as {
          archived_at: string;
        }
      ).archived_at,
    ).toBe(archiveAt.toISOString());
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsBefore);
    expect(
      (
        db
          .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
          .get(target.id) as { last_number: number }
      ).last_number,
    ).toBe(counterBefore);
  });

  it("revokes live WS connections on automated transfer and syncs target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanset-engine-ws-"));
    const db = openDatabase(join(dir, "kanset.db"));
    runMigrations(db);
    const clock = { current: new Date("2026-04-01T00:00:00.000Z") };
    const now = () => clock.current;
    const registry = new ConnectionRegistry();
    const app = createApp({ db, now, syncAccessRevoker: registry });
    const gateway = new SyncGateway({ db, now, registry, debounce: 50 });
    const server = createServer();
    server.on("upgrade", (request, socket, head) => gateway.handleUpgrade(request, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/sync`;
    const providers: HocuspocusProvider[] = [];
    const sockets: HocuspocusProviderWebsocket[] = [];

    const connectClient = async (
      token: string,
      documentName: string,
    ): Promise<{ doc: Y.Doc; provider: HocuspocusProvider }> => {
      const doc = new Y.Doc();
      const socket = new HocuspocusProviderWebsocket({
        url: wsUrl,
        WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      });
      const provider = new HocuspocusProvider({
        websocketProvider: socket,
        name: documentName,
        document: doc,
        token,
      });
      sockets.push(socket);
      providers.push(provider);
      provider.attach();
      await waitForSynced(provider);
      return { doc, provider };
    };

    try {
      const owner = await register(app, "owner@example.com");
      const member = await register(app, "member@example.com");
      const team = await createTeam(app, owner.token);
      await addWorkspaceMember(app, owner.token, team.id, member.id);
      const source = await createProject(app, owner.token, team.id, {
        name: "WsSrc",
        prefix: "WSS",
      });
      const target = await createProject(app, owner.token, team.id, {
        name: "WsDst",
        prefix: "WST",
      });
      const sourceRoles = await listRoles(app, owner.token, source.id);
      const memberRole = sourceRoles.find((role) => role.preset === "member")!;
      await addProjectMember(app, owner.token, source.id, member.id, memberRole.id);
      const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
      const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
      const handoff = await createColumn(app, owner.token, target.id, { name: "Handoff" });
      await apiJson(
        app,
        "POST",
        `/api/projects/${source.id}/automations/transfer-rules`,
        owner.token,
        {
          sourceColumnIds: [drop.id],
          targetProjectId: target.id,
          targetColumnId: handoff.id,
        },
        201,
      );
      const task = await createTask(app, owner.token, source.id, {
        title: "Live WS transfer",
        status: inbox.id,
      });

      const ownerClient = await connectClient(owner.token, `task:${task.id}`);
      const memberClient = await connectClient(member.token, `task:${task.id}`);
      const ownerClosed = waitForDisconnect(ownerClient.provider);
      const memberClosed = waitForDisconnect(memberClient.provider);

      ownerClient.doc.getMap("fields").set("columnId", drop.id);
      await Promise.all([ownerClosed, memberClosed]);
      expect(memberClient.doc.getMap("fields").get("projectId")).toBe(source.id);
      expect(memberClient.doc.getMap("fields").get("humanId")).toBe(task.humanId);
      ownerClient.provider.destroy();
      memberClient.provider.destroy();

      await expect(connectClient(member.token, `task:${task.id}`)).rejects.toThrow(
        "auth_failed:document_not_found",
      );
      const ownerAfter = await connectClient(owner.token, `task:${task.id}`);
      expect(ownerAfter.doc.getMap("fields").get("projectId")).toBe(target.id);
      expect(ownerAfter.doc.getMap("fields").get("humanId")).toBe("WST-1");
      expect(ownerAfter.doc.getMap("fields").get("columnId")).toBe(handoff.id);
    } finally {
      for (const provider of providers) {
        try {
          provider.destroy();
        } catch {
          // already closed
        }
      }
      for (const socket of sockets) {
        try {
          socket.destroy();
        } catch {
          // already closed
        }
      }
      await gateway.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps original offline setColumnId redelivery idempotent", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const member = await register(app, "member@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "IdemCol",
      prefix: "IDC",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const trigger = await createColumn(app, owner.token, project.id, { name: "Trigger" });
    const finalCol = await createColumn(app, owner.token, project.id, { name: "Final" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: trigger.id,
        setColumnId: finalCol.id,
        dueDate: "2026-07-01",
        assigneeUserId: member.id,
      },
      201,
    );

    const task = await createTask(app, owner.token, project.id, {
      title: "Offline drop",
      status: inbox.id,
    });
    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    const offlineDoc = new Y.Doc();
    materializer.hydrateDocument(`task:${task.id}`, offlineDoc, { syncFromReadModel: true });
    offlineDoc.getMap("fields").set("columnId", trigger.id);
    const originalOfflineState = Y.encodeStateAsUpdate(offlineDoc);

    const first = materializer.materializeDocument(`task:${task.id}`, offlineDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(first.applied).toBe(true);
    expect(first.automationsApplied).toBe(true);
    expect(offlineDoc.getMap("fields").get("columnId")).toBe(finalCol.id);
    const runsAfterFirst = (
      db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number }
    ).count;

    const replayDoc = new Y.Doc();
    Y.applyUpdate(replayDoc, originalOfflineState);
    const replayed = materializer.materializeDocument(`task:${task.id}`, replayDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(replayed.applied).toBe(true);
    expect(replayed.automationsApplied).toBeUndefined();
    expect(db.prepare("SELECT column_id, due_date FROM tasks WHERE id = ?").get(task.id)).toEqual({
      column_id: finalCol.id,
      due_date: "2026-07-01",
    });
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsAfterFirst);
  });

  it("rolls back REST and sweep changes when snapshot persistence fails", async () => {
    const { app, db, clock, service } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Atomic",
      prefix: "ATM",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, project.id, { name: "Drop" });
    const done = await createColumn(app, owner.token, project.id, { name: "Done" });
    await apiJson(app, "PATCH", `/api/projects/${project.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      autoArchiveCompleted: true,
      autoArchiveDelayDays: 1,
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-08-01" },
      201,
    );

    const movedTask = await createTask(app, owner.token, project.id, {
      title: "Atomic move",
      status: inbox.id,
    });
    const archTask = await createTask(app, owner.token, project.id, {
      title: "Atomic archive",
      status: inbox.id,
    });
    await taskAction(app, owner.token, archTask.id, "complete");

    db.exec(
      "CREATE TRIGGER fail_yjs_update_initial BEFORE UPDATE ON yjs_documents " +
        "BEGIN SELECT RAISE(ABORT, 'sync_failed'); END;",
    );
    const moveRes = await app.request(`/api/tasks/${movedTask.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${owner.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: drop.id }),
    });
    expect(moveRes.status).toBe(500);
    expect(
      db.prepare("SELECT column_id, due_date FROM tasks WHERE id = ?").get(movedTask.id),
    ).toEqual({
      column_id: inbox.id,
      due_date: null,
    });
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_id = ?")
          .get(movedTask.id) as { count: number }
      ).count,
    ).toBe(0);
    db.exec("DROP TRIGGER fail_yjs_update_initial;");

    db.exec(
      "CREATE TRIGGER fail_yjs_update BEFORE UPDATE ON yjs_documents " +
        "BEGIN SELECT RAISE(ABORT, 'sync_failed'); END;",
    );
    const archiveAt = new Date(clock.current.getTime() + 24 * 60 * 60 * 1000);
    clock.current = archiveAt;
    expect(() => service.runScheduledAutomations(archiveAt)).toThrow("sync_failed");
    expect(
      (
        db.prepare("SELECT archived_at FROM tasks WHERE id = ?").get(archTask.id) as {
          archived_at: string | null;
        }
      ).archived_at,
    ).toBeNull();
    expect(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS count FROM automation_runs " +
              "WHERE task_id = ? AND rule_id = 'auto_archive_completed'",
          )
          .get(archTask.id) as { count: number }
      ).count,
    ).toBe(0);
    db.exec("DROP TRIGGER fail_yjs_update;");

    expect(service.runScheduledAutomations(archiveAt).archivedTaskIds).toEqual([archTask.id]);
    expect(
      (
        db.prepare("SELECT archived_at FROM tasks WHERE id = ?").get(archTask.id) as {
          archived_at: string | null;
        }
      ).archived_at,
    ).toBe(archiveAt.toISOString());
  });

  it("keeps repeated REST complete idempotent after done -> setColumnId", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "CompleteIdem",
      prefix: "CID",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const done = await createColumn(app, owner.token, project.id, { name: "Done" });
    const review = await createColumn(app, owner.token, project.id, { name: "Review" });
    await apiJson(app, "PATCH", `/api/projects/${project.id}`, owner.token, {
      boardSettings: { doneColumnId: done.id },
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: done.id, setColumnId: review.id, dueDate: "2026-09-01" },
      201,
    );

    const task = await createTask(app, owner.token, project.id, {
      title: "Complete once",
      status: inbox.id,
    });
    const completed = await taskAction(app, owner.token, task.id, "complete");
    expect(completed.completedAt).not.toBeNull();
    expect(completed.status).toBe(review.id);
    expect(completed.dueDate).toBe("2026-09-01");
    const runsAfterFirst = (
      db
        .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_id = ?")
        .get(task.id) as { count: number }
    ).count;
    expect(runsAfterFirst).toBe(2);

    await patchTask(app, owner.token, task.id, { dueDate: null });
    const repeated = await taskAction(app, owner.token, task.id, "complete");
    expect(repeated.completedAt).toBe(completed.completedAt);
    expect(repeated.status).toBe(review.id);
    expect(repeated.dueDate).toBeNull();
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_id = ?")
          .get(task.id) as { count: number }
      ).count,
    ).toBe(runsAfterFirst);

    const reopened = await taskAction(app, owner.token, task.id, "uncomplete");
    expect(reopened.completedAt).toBeNull();
    const completedAgain = await taskAction(app, owner.token, task.id, "complete");
    expect(completedAgain.completedAt).not.toBeNull();
    expect(completedAgain.status).toBe(review.id);
    expect(completedAgain.dueDate).toBe("2026-09-01");
  });

  it("does not let on-drop rules clear required fields via null", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "ReqDrop",
      prefix: "RQD",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, project.id, { name: "Drop" });
    const reqField = await createField(app, owner.token, team.id, { name: "Req", type: "text" });
    const optField = await createField(app, owner.token, team.id, { name: "Opt", type: "text" });
    await putProjectFields(app, owner.token, project.id, [reqField.id, optField.id]);
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateRequiredFieldIds: [reqField.id],
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: drop.id,
        fieldValues: { [reqField.id]: null, [optField.id]: null },
      },
      201,
    );

    const task = await createTask(app, owner.token, project.id, {
      title: "Protected required",
      status: inbox.id,
      fieldValues: { [reqField.id]: "keep", [optField.id]: "clear" },
    });
    await patchTask(app, owner.token, task.id, { status: drop.id });
    const fields = await apiJson<{ fieldValues: Record<string, unknown> }>(
      app,
      "GET",
      `/api/tasks/${task.id}/fields`,
      owner.token,
    );
    expect(fields.fieldValues).toEqual({ [reqField.id]: "keep" });
  });

  it("keeps own_only creator assigned in specific mode without explicit assignees", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com");
    const specific = await register(app, "specific@example.com");
    const creator = await register(app, "creator@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, specific.id);
    await addWorkspaceMember(app, owner.token, team.id, creator.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "OwnSpecific",
      prefix: "OSP",
    });
    const ownOnlyRole = await createRole(app, owner.token, project.id, {
      name: "Own Creator",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, creator.id, ownOnlyRole.id);
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: specific.id,
    });

    const created = await createTask(app, creator.token, project.id, {
      title: "Own created",
      status: inbox.id,
    });
    expect(created.assignees).toEqual(expect.arrayContaining([specific.id, creator.id]));
    const fetched = await getTask(app, creator.token, created.id);
    expect(fetched.id).toBe(created.id);
  });

  it("keeps Yjs create replay idempotent and re-runs rules on repeat transitions", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const assignee = await register(app, "assignee@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, assignee.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "YjsCreate",
      prefix: "YCR",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, project.id, { name: "Drop" });
    const numField = await createField(app, owner.token, team.id, {
      name: "Score",
      type: "number",
    });
    await putProjectFields(app, owner.token, project.id, [numField.id]);
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateDefaultFieldIds: [numField.id],
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: assignee.id,
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-10-01" },
      201,
    );

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    const createDoc = new Y.Doc();
    createDoc.getMap("fields").set("projectId", project.id);
    createDoc.getMap("fields").set("humanId", "YCR-1");
    createDoc.getMap("fields").set("title", "Offline create");
    createDoc.getMap("fields").set("columnId", inbox.id);
    createDoc.getMap("fields").set("createdBy", owner.id);
    createDoc.getMap("fields").set("createdAt", "2026-04-01T00:00:00.000Z");
    createDoc.getArray("assignees");
    createDoc.getMap("fieldValues");
    const originalCreateState = Y.encodeStateAsUpdate(createDoc);

    const first = materializer.materializeDocument("task:yjs-create-1", createDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(first.applied).toBe(true);
    expect(first.automationsApplied).toBe(true);
    expect(
      db.prepare("SELECT user_id FROM task_assignees WHERE task_id = 'yjs-create-1'").all() as {
        user_id: string;
      }[],
    ).toEqual([{ user_id: assignee.id }]);
    expect(
      db
        .prepare("SELECT field_id, value FROM task_field_values WHERE task_id = 'yjs-create-1'")
        .all() as { field_id: string; value: string }[],
    ).toEqual([{ field_id: numField.id, value: "0" }]);
    const createRuns = db
      .prepare(
        "SELECT idempotency_key, task_ref_id, result FROM automation_runs " +
          "WHERE task_ref_id = 'yjs-create-1' ORDER BY created_at ASC, rowid ASC",
      )
      .all() as { idempotency_key: string; task_ref_id: string; result: string }[];
    expect(createRuns.length).toBe(2);
    for (const run of createRuns) {
      expect(run.idempotency_key).toContain("|create:yjs:");
      expect(run.task_ref_id).toBe("yjs-create-1");
      expect(JSON.parse(run.result)).toMatchObject({
        columnId: inbox.id,
        createdAt: "2026-04-01T00:00:00.000Z",
        createdBy: owner.id,
      });
    }

    const replayDoc = new Y.Doc();
    Y.applyUpdate(replayDoc, originalCreateState);
    const replayed = materializer.materializeDocument("task:yjs-create-1", replayDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(replayed.applied).toBe(true);
    expect(replayed.automationsApplied).toBeUndefined();
    expect(
      db.prepare("SELECT user_id FROM task_assignees WHERE task_id = 'yjs-create-1'").all() as {
        user_id: string;
      }[],
    ).toEqual([{ user_id: assignee.id }]);
    expect(
      db
        .prepare("SELECT field_id, value FROM task_field_values WHERE task_id = 'yjs-create-1'")
        .all() as { field_id: string; value: string }[],
    ).toEqual([{ field_id: numField.id, value: "0" }]);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
          .get("yjs-create-1") as { count: number }
      ).count,
    ).toBe(2);

    createDoc.getMap("fields").set("columnId", drop.id);
    const dropOne = materializer.materializeDocument("task:yjs-create-1", createDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(dropOne.applied).toBe(true);
    expect(dropOne.automationsApplied).toBe(true);
    expect(
      (
        db.prepare("SELECT due_date FROM tasks WHERE id = 'yjs-create-1'").get() as {
          due_date: string | null;
        }
      ).due_date,
    ).toBe("2026-10-01");

    createDoc.getMap("fields").set("dueDate", null);
    createDoc.getMap("fields").set("columnId", inbox.id);
    materializer.materializeDocument("task:yjs-create-1", createDoc, undefined, {
      automationActorId: owner.id,
    });
    createDoc.getMap("fields").set("columnId", drop.id);
    const dropTwo = materializer.materializeDocument("task:yjs-create-1", createDoc, undefined, {
      automationActorId: owner.id,
    });
    expect(dropTwo.applied).toBe(true);
    expect(dropTwo.automationsApplied).toBe(true);
    const dropRuns = db
      .prepare(
        "SELECT idempotency_key FROM automation_runs " +
          "WHERE task_ref_id = 'yjs-create-1' AND rule_kind = 'on_drop_rule' " +
          "ORDER BY created_at ASC, rowid ASC",
      )
      .all() as { idempotency_key: string }[];
    expect(dropRuns.length).toBe(2);
    expect(dropRuns[0]?.idempotency_key).not.toBe(dropRuns[1]?.idempotency_key);
    expect(
      (
        db.prepare("SELECT due_date FROM tasks WHERE id = 'yjs-create-1'").get() as {
          due_date: string | null;
        }
      ).due_date,
    ).toBe("2026-10-01");
  });

  it("keeps runs filterable by taskId and own_only after clearing tasks and rebuild", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const ownUser = await register(app, "own-reb@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, ownUser.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "RebuildRuns",
      prefix: "RBR",
    });
    const ownOnlyRole = await createRole(app, owner.token, project.id, {
      name: "Own Reader",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, ownUser.id, ownOnlyRole.id);
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, project.id, { name: "Drop" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-11-01" },
      201,
    );

    const persistence = new SqliteSyncPersistence({ db, now: () => clock.current });
    const materializer = new SyncMaterializer({ db, now: () => clock.current });

    const ownDoc = new Y.Doc();
    ownDoc.getMap("fields").set("projectId", project.id);
    ownDoc.getMap("fields").set("humanId", "RBR-1");
    ownDoc.getMap("fields").set("title", "Own rebuilt task");
    ownDoc.getMap("fields").set("columnId", inbox.id);
    ownDoc.getMap("fields").set("createdBy", ownUser.id);
    ownDoc.getArray("assignees").insert(0, [ownUser.id]);
    materializer.materializeDocument("task:reb-own-1", ownDoc, undefined, {
      automationActorId: ownUser.id,
    });
    ownDoc.getMap("fields").set("columnId", drop.id);
    const originalMoveState = Y.encodeStateAsUpdate(ownDoc);
    materializer.materializeDocument("task:reb-own-1", ownDoc, undefined, {
      automationActorId: ownUser.id,
    });
    persistence.save("task:reb-own-1", Y.encodeStateAsUpdate(ownDoc));

    const otherDoc = new Y.Doc();
    otherDoc.getMap("fields").set("projectId", project.id);
    otherDoc.getMap("fields").set("humanId", "RBR-2");
    otherDoc.getMap("fields").set("title", "Other rebuilt task");
    otherDoc.getMap("fields").set("columnId", inbox.id);
    otherDoc.getMap("fields").set("createdBy", owner.id);
    otherDoc.getArray("assignees").insert(0, [owner.id]);
    materializer.materializeDocument("task:reb-other-1", otherDoc, undefined, {
      automationActorId: owner.id,
    });
    otherDoc.getMap("fields").set("columnId", drop.id);
    materializer.materializeDocument("task:reb-other-1", otherDoc, undefined, {
      automationActorId: owner.id,
    });
    persistence.save("task:reb-other-1", Y.encodeStateAsUpdate(otherDoc));

    const runsBefore = (
      db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number }
    ).count;
    expect(runsBefore).toBe(2);

    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    expect(
      db
        .prepare(
          "SELECT task_id, task_ref_id FROM automation_runs " +
            "WHERE task_ref_id = 'reb-own-1' LIMIT 1",
        )
        .get(),
    ).toEqual({ task_id: null, task_ref_id: "reb-own-1" });

    materializer.rebuildAll();

    const ownerFiltered = await listRuns(app, owner.token, project.id, "?taskId=reb-own-1");
    expect(ownerFiltered.total).toBe(1);
    expect(ownerFiltered.runs[0]?.taskId).toBe("reb-own-1");

    const ownHistory = await listRuns(app, ownUser.token, project.id);
    expect(ownHistory.total).toBe(1);
    expect(ownHistory.runs[0]?.taskId).toBe("reb-own-1");

    const replayDoc = new Y.Doc();
    Y.applyUpdate(replayDoc, originalMoveState);
    const replayed = materializer.materializeDocument("task:reb-own-1", replayDoc, undefined, {
      automationActorId: ownUser.id,
    });
    expect(replayed.applied).toBe(true);
    expect(replayed.automationsApplied).toBeUndefined();
    expect(
      db.prepare("SELECT column_id, due_date FROM tasks WHERE id = 'reb-own-1'").get(),
    ).toEqual({ column_id: drop.id, due_date: "2026-11-01" });
    expect(
      (db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
        .count,
    ).toBe(runsBefore);
  });

  it("deduplicates REST mutations by Idempotency-Key across replay", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const source = await createProject(app, owner.token, team.id, {
      name: "RestIdemSrc",
      prefix: "RIS",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "RestIdemDst",
      prefix: "RID",
    });
    const colA = await createColumn(app, owner.token, source.id, { name: "A" });
    const colB = await createColumn(app, owner.token, source.id, { name: "B" });
    const colC = await createColumn(app, owner.token, source.id, { name: "C" });
    const targetCol = await createColumn(app, owner.token, target.id, { name: "Handoff" });
    const returnCol = await createColumn(app, owner.token, target.id, { name: "Return" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: colB.id, dueDate: "2026-09-01" },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [colB.id],
        targetProjectId: target.id,
        targetColumnId: targetCol.id,
      },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${target.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [returnCol.id],
        targetProjectId: source.id,
        targetColumnId: colC.id,
      },
      201,
    );

    const task = await createTask(app, owner.token, source.id, {
      title: "Idempotent move",
      status: colA.id,
    });
    const patchWithKey = async (body: Record<string, unknown>, key: string): Promise<Response> =>
      app.request(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${owner.token}`,
          "idempotency-key": key,
        },
        body: JSON.stringify(body),
      });

    const firstRes = await patchWithKey({ status: colB.id }, "move-b-1");
    expect(firstRes.status).toBe(200);
    const first = ((await firstRes.json()) as { task: TaskDto }).task;
    expect(first.projectId).toBe(target.id);
    expect(first.status).toBe(targetCol.id);
    expect(first.dueDate).toBe("2026-09-01");

    const movedToC = await patchTask(app, owner.token, task.id, { status: returnCol.id });
    expect(movedToC.projectId).toBe(source.id);
    expect(movedToC.status).toBe(colC.id);
    await patchTask(app, owner.token, task.id, { dueDate: null });

    const runsBeforeReplay = (
      db
        .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
        .get(task.id) as { count: number }
    ).count;
    const eventsBeforeReplay = (
      db
        .prepare("SELECT COUNT(*) AS count FROM activity_events WHERE task_ref_id = ?")
        .get(task.id) as { count: number }
    ).count;

    const replayRes = await patchWithKey({ status: colB.id }, "move-b-1");
    expect(replayRes.status).toBe(200);
    const replayed = ((await replayRes.json()) as { task: TaskDto }).task;
    expect(replayed.projectId).toBe(source.id);
    expect(replayed.status).toBe(colC.id);
    expect(replayed.dueDate).toBeNull();
    expect(replayed.humanId).toBe(movedToC.humanId);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
          .get(task.id) as { count: number }
      ).count,
    ).toBe(runsBeforeReplay);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM activity_events WHERE task_ref_id = ?")
          .get(task.id) as { count: number }
      ).count,
    ).toBe(eventsBeforeReplay);

    const repeatNoKey = await patchTask(app, owner.token, task.id, { status: colB.id });
    expect(repeatNoKey.projectId).toBe(target.id);
    expect(repeatNoKey.status).toBe(targetCol.id);
    expect(repeatNoKey.dueDate).toBe("2026-09-01");
    expect(repeatNoKey.humanId).not.toBe(first.humanId);

    await patchTask(app, owner.token, task.id, { status: returnCol.id });
    await patchTask(app, owner.token, task.id, { dueDate: null });
    const repeatNewKeyRes = await patchWithKey({ status: colB.id }, "move-b-2");
    expect(repeatNewKeyRes.status).toBe(200);
    const repeatNewKey = ((await repeatNewKeyRes.json()) as { task: TaskDto }).task;
    expect(repeatNewKey.projectId).toBe(target.id);
    expect(repeatNewKey.status).toBe(targetCol.id);
    expect(repeatNewKey.dueDate).toBe("2026-09-01");

    const sourceRuns = await listRuns(app, owner.token, source.id, `?taskId=${task.id}`);
    expect(
      sourceRuns.runs.filter((run) => run.ruleKind === "on_drop_rule" && run.status === "applied"),
    ).toHaveLength(3);
    expect(
      sourceRuns.runs.filter((run) => run.ruleKind === "transfer_rule" && run.status === "applied"),
    ).toHaveLength(3);

    const invalidKeyRes = await patchWithKey({ title: "Too long key" }, "x".repeat(256));
    expect(invalidKeyRes.status).toBe(400);
    expect(await invalidKeyRes.json()).toEqual({ error: "invalid_input" });

    const completeRes = await app.request(`/api/tasks/${task.id}/complete`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.token}`, "idempotency-key": "cmp-1" },
    });
    expect(completeRes.status).toBe(200);
    const completed = ((await completeRes.json()) as { task: TaskDto }).task;
    expect(completed.completedAt).not.toBeNull();
    const uncompleteRes = await app.request(`/api/tasks/${task.id}/uncomplete`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.token}`, "idempotency-key": "uncmp-1" },
    });
    expect(uncompleteRes.status).toBe(200);
    const uncompleted = ((await uncompleteRes.json()) as { task: TaskDto }).task;
    expect(uncompleted.completedAt).toBeNull();
    const replayCompleteRes = await app.request(`/api/tasks/${task.id}/complete`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.token}`, "idempotency-key": "cmp-1" },
    });
    expect(replayCompleteRes.status).toBe(200);
    expect(((await replayCompleteRes.json()) as { task: TaskDto }).task.completedAt).toBeNull();
  });

  it("keeps task history available after clearing tasks and rebuildAll", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "HistoryRebuild",
      prefix: "HRB",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, project.id, { name: "Drop" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: drop.id, dueDate: "2026-12-15" },
      201,
    );

    const task = await createTask(app, owner.token, project.id, {
      title: "Keep history",
      status: inbox.id,
    });
    await patchTask(app, owner.token, task.id, { status: drop.id });

    const historyBefore = await apiJson<{
      activity: ActivityEventDto[];
      events: ActivityEventDto[];
    }>(app, "GET", `/api/tasks/${task.id}/history`, owner.token);
    expect(historyBefore.activity.length).toBeGreaterThanOrEqual(3);

    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    const orphaned = db
      .prepare("SELECT task_id, task_ref_id FROM activity_events WHERE task_ref_id = ?")
      .all(task.id) as { task_id: string | null; task_ref_id: string }[];
    expect(orphaned.length).toBe(historyBefore.activity.length);
    for (const row of orphaned) {
      expect(row.task_id).toBeNull();
      expect(row.task_ref_id).toBe(task.id);
    }

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    materializer.rebuildAll();

    const historyAfter = await apiJson<{
      activity: ActivityEventDto[];
      events: ActivityEventDto[];
    }>(app, "GET", `/api/tasks/${task.id}/history`, owner.token);
    expect(historyAfter.activity.map((event) => event.id)).toEqual(
      historyBefore.activity.map((event) => event.id),
    );
    expect(historyAfter.activity.every((event) => event.taskId === task.id)).toBe(true);
    const relinked = db
      .prepare("SELECT task_id FROM activity_events WHERE task_ref_id = ?")
      .all(task.id) as { task_id: string | null }[];
    expect(relinked.every((row) => row.task_id === task.id)).toBe(true);
  });

  it("persists canonical Yjs state atomically for materializeDocument(Uint8Array)", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const member = await register(app, "member@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "RawBytes",
      prefix: "RBY",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const trigger = await createColumn(app, owner.token, project.id, { name: "Trigger" });
    const finalCol = await createColumn(app, owner.token, project.id, { name: "Final" });
    const numField = await createField(app, owner.token, team.id, {
      name: "Points",
      type: "number",
    });
    await putProjectFields(app, owner.token, project.id, [numField.id]);
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateDefaultFieldIds: [numField.id],
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: member.id,
    });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: trigger.id,
        setColumnId: finalCol.id,
        dueDate: "2026-12-01",
        assigneeUserId: member.id,
      },
      201,
    );

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    const taskId = "raw-bytes-1";
    const doc = new Y.Doc();
    doc.getMap("fields").set("projectId", project.id);
    doc.getMap("fields").set("humanId", "RBY-1");
    doc.getMap("fields").set("title", "Offline raw bytes");
    doc.getMap("fields").set("columnId", inbox.id);
    doc.getMap("fields").set("createdBy", owner.id);
    doc.getArray("assignees");
    doc.getMap("fieldValues");

    const createResult = materializer.materializeDocument(
      `task:${taskId}`,
      Y.encodeStateAsUpdate(doc),
      undefined,
      { automationActorId: owner.id },
    );
    expect(createResult.applied).toBe(true);
    expect(createResult.automationsApplied).toBe(true);
    expect(
      db.prepare("SELECT version FROM yjs_documents WHERE document_name = ?").get(`task:${taskId}`),
    ).toEqual({ version: 1 });

    const storedAfterCreate = db
      .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
      .get(`task:${taskId}`) as { state: Uint8Array };
    const moveDoc = new Y.Doc();
    Y.applyUpdate(moveDoc, new Uint8Array(storedAfterCreate.state));
    moveDoc.getMap("fields").set("columnId", trigger.id);
    const moveBytes = Y.encodeStateAsUpdate(moveDoc);
    moveDoc.destroy();
    db.exec(
      "CREATE TRIGGER fail_raw_yjs_update BEFORE UPDATE ON yjs_documents " +
        "BEGIN SELECT RAISE(ABORT, 'sync_failed'); END;",
    );
    expect(() =>
      materializer.materializeDocument(`task:${taskId}`, moveBytes, undefined, {
        automationActorId: owner.id,
      }),
    ).toThrow(/sync_failed/);
    db.exec("DROP TRIGGER fail_raw_yjs_update;");
    expect(db.prepare("SELECT column_id, due_date FROM tasks WHERE id = ?").get(taskId)).toEqual({
      column_id: inbox.id,
      due_date: null,
    });
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
          .get(taskId) as { count: number }
      ).count,
    ).toBe(2);

    const moveResult = materializer.materializeDocument(`task:${taskId}`, moveBytes, undefined, {
      automationActorId: owner.id,
    });
    expect(moveResult.applied).toBe(true);
    expect(moveResult.automationsApplied).toBe(true);
    expect(
      db.prepare("SELECT version FROM yjs_documents WHERE document_name = ?").get(`task:${taskId}`),
    ).toEqual({ version: 2 });

    const runsBefore = (
      db
        .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
        .get(taskId) as { count: number }
    ).count;
    expect(runsBefore).toBe(3);

    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    materializer.rebuildAll();

    expect(db.prepare("SELECT column_id, due_date FROM tasks WHERE id = ?").get(taskId)).toEqual({
      column_id: finalCol.id,
      due_date: "2026-12-01",
    });
    expect(
      db.prepare("SELECT user_id FROM task_assignees WHERE task_id = ?").all(taskId) as {
        user_id: string;
      }[],
    ).toEqual([{ user_id: member.id }]);
    expect(
      db.prepare("SELECT field_id, value FROM task_field_values WHERE task_id = ?").all(taskId) as {
        field_id: string;
        value: string;
      }[],
    ).toEqual([{ field_id: numField.id, value: "0" }]);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
          .get(taskId) as { count: number }
      ).count,
    ).toBe(runsBefore);
  });

  it("deduplicates board/move by Idempotency-Key after auto-setColumnId and transfer", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "BoardIdem",
      prefix: "BID",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const trigger = await createColumn(app, owner.token, project.id, { name: "Trigger" });
    const finalCol = await createColumn(app, owner.token, project.id, { name: "Final" });
    const handoff = await createColumn(app, owner.token, project.id, { name: "Handoff" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: trigger.id, setColumnId: finalCol.id, dueDate: "2026-09-01" },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [finalCol.id],
        targetProjectId: project.id,
        targetColumnId: handoff.id,
      },
      201,
    );

    const task = await createTask(app, owner.token, project.id, {
      title: "Board idempotent",
      status: inbox.id,
    });
    const moveRequest = async (key?: string): Promise<Response> =>
      await app.request(`/api/projects/${project.id}/board/move`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${owner.token}`,
          ...(key === undefined ? {} : { "idempotency-key": key }),
        },
        body: JSON.stringify({ taskId: task.id, status: trigger.id }),
      });
    const taskRuns = (): number =>
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
          .get(task.id) as { count: number }
      ).count;

    const firstRes = await moveRequest("board-move-1");
    expect(firstRes.status).toBe(200);
    const first = ((await firstRes.json()) as { task: TaskDto }).task;
    expect(first.status).toBe(handoff.id);
    expect(first.dueDate).toBe("2026-09-01");
    const runsAfterFirst = taskRuns();
    expect(runsAfterFirst).toBe(2);

    const replayRes = await moveRequest("board-move-1");
    expect(replayRes.status).toBe(200);
    const replayed = ((await replayRes.json()) as { task: TaskDto }).task;
    expect(replayed.status).toBe(handoff.id);
    expect(replayed.dueDate).toBe("2026-09-01");
    expect(replayed.humanId).toBe(first.humanId);
    expect(taskRuns()).toBe(runsAfterFirst);

    await patchTask(app, owner.token, task.id, { dueDate: null });
    const noKeyRes = await moveRequest();
    expect(noKeyRes.status).toBe(200);
    const withoutKey = ((await noKeyRes.json()) as { task: TaskDto }).task;
    expect(withoutKey.status).toBe(handoff.id);
    expect(withoutKey.dueDate).toBe("2026-09-01");
    expect(taskRuns()).toBe(runsAfterFirst + 2);

    await patchTask(app, owner.token, task.id, { dueDate: null });
    const newKeyRes = await moveRequest("board-move-2");
    expect(newKeyRes.status).toBe(200);
    const withNewKey = ((await newKeyRes.json()) as { task: TaskDto }).task;
    expect(withNewKey.status).toBe(handoff.id);
    expect(withNewKey.dueDate).toBe("2026-09-01");
    expect(taskRuns()).toBe(runsAfterFirst + 4);
  });

  it("persists canonical Yjs state atomically for materializeDocument(Y.Doc)", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "YDocAtomic",
      prefix: "YDA",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const trigger = await createColumn(app, owner.token, project.id, { name: "Trigger" });
    const finalCol = await createColumn(app, owner.token, project.id, { name: "Final" });
    await apiJson(
      app,
      "POST",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      owner.token,
      { columnId: trigger.id, setColumnId: finalCol.id, dueDate: "2026-12-05" },
      201,
    );

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    const taskId = "ydoc-atomic-1";
    const doc = new Y.Doc();
    doc.getMap("fields").set("projectId", project.id);
    doc.getMap("fields").set("humanId", "YDA-1");
    doc.getMap("fields").set("title", "Offline Y.Doc");
    doc.getMap("fields").set("columnId", inbox.id);
    doc.getMap("fields").set("createdBy", owner.id);
    doc.getArray("assignees");
    doc.getMap("fieldValues");

    const created = materializer.materializeDocument(`task:${taskId}`, doc, undefined, {
      automationActorId: owner.id,
    });
    expect(created.applied).toBe(true);
    expect(created.automationsApplied).toBeUndefined();

    doc.getMap("fields").set("columnId", trigger.id);
    const moved = materializer.materializeDocument(`task:${taskId}`, doc, undefined, {
      automationActorId: owner.id,
    });
    expect(moved.applied).toBe(true);
    expect(moved.automationsApplied).toBe(true);
    expect(doc.getMap("fields").get("columnId")).toBe(finalCol.id);
    expect(doc.getMap("fields").get("dueDate")).toBe("2026-12-05");
    expect(
      db.prepare("SELECT version FROM yjs_documents WHERE document_name = ?").get(`task:${taskId}`),
    ).toEqual({ version: 1 });
    const runsBefore = (
      db
        .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
        .get(taskId) as { count: number }
    ).count;

    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    materializer.rebuildAll();

    expect(db.prepare("SELECT column_id, due_date FROM tasks WHERE id = ?").get(taskId)).toEqual({
      column_id: finalCol.id,
      due_date: "2026-12-05",
    });
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE task_ref_id = ?")
          .get(taskId) as { count: number }
      ).count,
    ).toBe(runsBefore);
  });

  it("persists REST-created task snapshots when no changing automation ran", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "RestSnapshot",
      prefix: "RSN",
    });
    const inbox = await createColumn(app, owner.token, project.id, { name: "Inbox" });
    const reqField = await createField(app, owner.token, team.id, { name: "Req", type: "text" });
    await putProjectFields(app, owner.token, project.id, [reqField.id]);
    await apiJson(app, "PATCH", `/api/projects/${project.id}/automations/settings`, owner.token, {
      onCreateRequiredFieldIds: [reqField.id],
    });

    const task = await createTask(app, owner.token, project.id, {
      title: "REST required snapshot",
      status: inbox.id,
      fieldValues: { [reqField.id]: "filled" },
    });
    expect(
      db
        .prepare("SELECT 1 AS ok FROM yjs_documents WHERE document_name = ?")
        .get(`task:${task.id}`),
    ).toEqual({ ok: 1 });
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS count FROM automation_runs WHERE status = 'applied'")
          .get() as { count: number }
      ).count,
    ).toBe(0);

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    db.exec("DELETE FROM task_field_values; DELETE FROM task_assignees; DELETE FROM tasks;");
    materializer.rebuildAll();

    expect(db.prepare("SELECT title, column_id FROM tasks WHERE id = ?").get(task.id)).toEqual({
      title: "REST required snapshot",
      column_id: inbox.id,
    });
    expect(
      db
        .prepare("SELECT field_id, value FROM task_field_values WHERE task_id = ?")
        .all(task.id) as { field_id: string; value: string }[],
    ).toEqual([{ field_id: reqField.id, value: '"filled"' }]);
  });

  it("syncs mirror content after on-drop automation changes", async () => {
    const { app } = setup();
    const owner = await register(app, "mirror-owner@example.com");
    const member = await register(app, "mirror-member@example.com");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, member.id);
    const source = await createProject(app, owner.token, team.id, {
      name: "Mirror Source",
      prefix: "MS",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Mirror Target",
      prefix: "MT",
    });
    const inbox = await createColumn(app, owner.token, source.id, { name: "Inbox" });
    const drop = await createColumn(app, owner.token, source.id, { name: "Drop" });
    const targetInbox = await createColumn(app, owner.token, target.id, { name: "Target Inbox" });
    const targetDrop = await createColumn(app, owner.token, target.id, { name: "Target Drop" });
    const field = await createField(app, owner.token, team.id, { name: "Stage", type: "text" });
    await putProjectFields(app, owner.token, source.id, [field.id]);
    await putProjectFields(app, owner.token, target.id, [field.id]);
    await apiJson(
      app,
      "POST",
      `/api/projects/${source.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: drop.id,
        dueDate: "2026-07-01",
        dueTime: "10:15",
        assigneeUserId: member.id,
        fieldValues: { [field.id]: "dropped" },
      },
      201,
    );
    await apiJson(
      app,
      "POST",
      `/api/projects/${target.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: targetDrop.id,
        dueDate: "2026-08-02",
        dueTime: "11:30",
        assigneeUserId: member.id,
        fieldValues: { [field.id]: "from-mirror" },
      },
      201,
    );
    const original = await createTask(app, owner.token, source.id, {
      title: "Original",
      status: inbox.id,
    });
    const mirror = (
      await apiJson<{ task: TaskDto }>(
        app,
        "POST",
        `/api/tasks/${original.id}/mirror`,
        owner.token,
        { projectId: target.id, columnId: targetInbox.id },
        201,
      )
    ).task;
    expect(mirror.mirrorOfTaskId).toBe(original.id);

    await patchTask(app, owner.token, original.id, { status: drop.id });
    const updatedOriginal = await getTask(app, owner.token, original.id);
    const updatedMirror = await getTask(app, owner.token, mirror.id);
    expect(updatedOriginal.dueDate).toBe("2026-07-01");
    expect(updatedMirror.dueDate).toBe("2026-07-01");
    expect(updatedMirror.dueTime).toBe("10:15");
    expect(updatedMirror.assignees).toEqual([owner.id, member.id].sort());
    const mirrorFields = await apiJson<{ fieldValues: Record<string, unknown> }>(
      app,
      "GET",
      `/api/tasks/${mirror.id}/fields`,
      owner.token,
    );
    expect(mirrorFields.fieldValues).toEqual({ [field.id]: "dropped" });

    await patchTask(app, owner.token, mirror.id, { status: targetDrop.id });
    const originalAfterMirrorDrop = await getTask(app, owner.token, original.id);
    expect(originalAfterMirrorDrop.dueDate).toBe("2026-08-02");
    expect(originalAfterMirrorDrop.dueTime).toBe("11:30");
    const originalFields = await apiJson<{ fieldValues: Record<string, unknown> }>(
      app,
      "GET",
      `/api/tasks/${original.id}/fields`,
      owner.token,
    );
    expect(originalFields.fieldValues).toEqual({ [field.id]: "from-mirror" });
  });
});
