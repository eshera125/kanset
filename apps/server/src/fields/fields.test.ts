import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  TASK_FIELDS_BATCH_MAX_IDS,
  type BoardDto,
  type FieldDefinitionDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectRoleDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import { SyncMaterializer } from "../sync/materializer";
import { syncStateChecksum } from "../sync/persistence";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): { app: App; db: DatabaseSync; clock: { current: Date } } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-fields-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-04-01T00:00:00.000Z") };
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
    throw new Error(`missing preset: ${String(preset)}`);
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

const createField = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
  expectedStatus = 201,
): Promise<FieldDefinitionDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/fields`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(expectedStatus);
  return ((await response.json()) as { field: FieldDefinitionDto }).field;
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

const putTaskFields = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
  expectedStatus = 200,
): Promise<Record<string, unknown>> => {
  const response = await app.request(
    `/api/tasks/${taskId}/fields`,
    methodRequest("PUT", token, body),
  );
  expect(response.status).toBe(expectedStatus);
  if (expectedStatus !== 200) {
    return {};
  }
  return ((await response.json()) as { fieldValues: Record<string, unknown> }).fieldValues;
};

const patchTaskFields = async (
  app: App,
  token: string,
  taskId: string,
  body: Record<string, unknown>,
  expectedStatus = 200,
): Promise<Record<string, unknown>> => {
  const response = await app.request(
    `/api/tasks/${taskId}/fields`,
    methodRequest("PATCH", token, body),
  );
  expect(response.status).toBe(expectedStatus);
  if (expectedStatus !== 200) {
    return {};
  }
  return ((await response.json()) as { fieldValues: Record<string, unknown> }).fieldValues;
};

const getTaskFields = async (
  app: App,
  token: string,
  taskId: string,
  expectedStatus = 200,
): Promise<Record<string, unknown>> => {
  const body = await getJson<{ fieldValues: Record<string, unknown> }>(
    app,
    `/api/tasks/${taskId}/fields`,
    token,
    expectedStatus,
  );
  return body.fieldValues;
};

const putProjectFields = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
  expectedStatus = 200,
): Promise<ProjectFieldSettingDto[]> => {
  const response = await app.request(
    `/api/projects/${projectId}/fields`,
    methodRequest("PUT", token, body),
  );
  expect(response.status).toBe(expectedStatus);
  return ((await response.json()) as { fields: ProjectFieldSettingDto[] }).fields;
};

const patchProjectFields = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
  expectedStatus = 200,
): Promise<ProjectFieldSettingDto[]> => {
  const response = await app.request(
    `/api/projects/${projectId}/fields`,
    methodRequest("PATCH", token, body),
  );
  expect(response.status).toBe(expectedStatus);
  return ((await response.json()) as { fields: ProjectFieldSettingDto[] }).fields;
};

describe("field definitions", () => {
  it("supports all eight types and validates options and admin access", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);

    const memberCreate = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Nope", type: "text" }, member.token),
    );
    expect(memberCreate.status).toBe(403);
    const memberList = await getJson<{ fields: FieldDefinitionDto[] }>(
      app,
      `/api/workspaces/${team.id}/fields`,
      member.token,
    );
    expect(memberList.fields).toEqual([]);
    const outsiderList = await app.request(`/api/workspaces/${team.id}/fields`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(403);

    const workspaces = await getJson<{ workspaces: WorkspaceDto[] }>(
      app,
      "/api/workspaces",
      owner.token,
    );
    const personal = workspaces.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeDefined();
    const personalList = await app.request(`/api/workspaces/${personal!.id}/fields`, {
      headers: authHeaders(owner.token),
    });
    expect(personalList.status).toBe(400);
    expect(await personalList.json()).toEqual({ error: "workspace_not_team" });
    const personalCreate = await app.request(
      `/api/workspaces/${personal!.id}/fields`,
      jsonRequest({ name: "Private", type: "text" }, owner.token),
    );
    expect(personalCreate.status).toBe(400);
    expect(await personalCreate.json()).toEqual({ error: "workspace_not_team" });

    const outsiderPersonalList = await app.request(`/api/workspaces/${personal!.id}/fields`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderPersonalList.status).toBe(404);
    expect(await outsiderPersonalList.json()).toEqual({ error: "workspace_not_found" });
    const outsiderPersonalCreate = await app.request(
      `/api/workspaces/${personal!.id}/fields`,
      jsonRequest({ name: "Private", type: "text" }, outsider.token),
    );
    expect(outsiderPersonalCreate.status).toBe(404);
    expect(await outsiderPersonalCreate.json()).toEqual({ error: "workspace_not_found" });

    const personalProject = await createProject(app, owner.token, personal!.id, {
      name: "Personal board",
      prefix: "PRS",
    });
    const personalTaskId = "personal-task-fields";
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
        "VALUES (?, ?, ?, 'PRS-1', 'Personal task', ?)",
    ).run(personalTaskId, personal!.id, personalProject.id, owner.id);
    for (const method of ["GET", "PUT", "PATCH"] as const) {
      const body = method === "GET" ? undefined : { fields: [] };
      const projectRes = await app.request(
        `/api/projects/${personalProject.id}/fields`,
        method === "GET"
          ? { headers: authHeaders(owner.token) }
          : methodRequest(method, owner.token, body),
      );
      expect(projectRes.status).toBe(400);
      expect(await projectRes.json()).toEqual({ error: "workspace_not_team" });
      const outsiderProjectRes = await app.request(
        `/api/projects/${personalProject.id}/fields`,
        method === "GET"
          ? { headers: authHeaders(outsider.token) }
          : methodRequest(method, outsider.token, body),
      );
      expect(outsiderProjectRes.status).toBe(404);
      expect(await outsiderProjectRes.json()).toEqual({ error: "project_not_found" });
      const taskBody = method === "GET" ? undefined : {};
      const taskRes = await app.request(
        `/api/tasks/${personalTaskId}/fields`,
        method === "GET"
          ? { headers: authHeaders(owner.token) }
          : methodRequest(method, owner.token, taskBody),
      );
      expect(taskRes.status).toBe(400);
      expect(await taskRes.json()).toEqual({ error: "workspace_not_team" });
      const outsiderTaskRes = await app.request(
        `/api/tasks/${personalTaskId}/fields`,
        method === "GET"
          ? { headers: authHeaders(outsider.token) }
          : methodRequest(method, outsider.token, taskBody),
      );
      expect(outsiderTaskRes.status).toBe(404);
      expect(await outsiderTaskRes.json()).toEqual({ error: "task_not_found" });
    }

    const options = [
      { id: "low", label: "Low", color: "#30a46c", icon: null },
      { id: "high", label: "High", color: "#e5484d", icon: "up" },
    ];
    const text = await createField(app, owner.token, team.id, { name: "Notes", type: "text" });
    const number = await createField(app, owner.token, team.id, {
      name: "Estimate",
      type: "number",
    });
    const date = await createField(app, owner.token, team.id, { name: "Start", type: "date" });
    const select = await createField(app, owner.token, team.id, {
      name: "Priority field",
      type: "select",
      options,
    });
    const multi = await createField(app, owner.token, team.id, {
      name: "Labels field",
      type: "multi_select",
      options,
    });
    const checkbox = await createField(app, owner.token, team.id, {
      name: "Flag",
      type: "checkbox",
    });
    const link = await createField(app, owner.token, team.id, { name: "Link", type: "link" });
    const person = await createField(app, owner.token, team.id, { name: "Owner", type: "person" });
    expect(text.type).toBe("text");
    expect(number.type).toBe("number");
    expect(date.type).toBe("date");
    expect(select.options).toEqual(options);
    expect(multi.type).toBe("multi_select");
    expect(checkbox.type).toBe("checkbox");
    expect(link.type).toBe("link");
    expect(person.type).toBe("person");

    const badType = await createField(
      app,
      owner.token,
      team.id,
      { name: "Bad", type: "custom" },
      400,
    );
    expect(badType).toBeUndefined();
    const badOptions = await createField(
      app,
      owner.token,
      team.id,
      {
        name: "Bad select",
        type: "select",
        options: [
          { id: "a", label: "A" },
          { id: "a", label: "Dup" },
        ],
      },
      400,
    );
    expect(badOptions).toBeUndefined();
    const optionsOnText = await createField(
      app,
      owner.token,
      team.id,
      { name: "Bad text", type: "text", options },
      400,
    );
    expect(optionsOnText).toBeUndefined();
    const duplicateName = await app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "  notes ", type: "text" }, owner.token),
    );
    expect(duplicateName.status).toBe(409);
    expect(await duplicateName.json()).toEqual({ error: "field_name_taken" });

    const listed = await getJson<{ fields: FieldDefinitionDto[] }>(
      app,
      `/api/workspaces/${team.id}/fields`,
      owner.token,
    );
    expect(listed.fields).toHaveLength(8);

    const rename = await app.request(
      `/api/fields/${text.id}`,
      methodRequest("PATCH", owner.token, { name: "Note text" }),
    );
    expect(rename.status).toBe(200);
    const renamed = ((await rename.json()) as { field: FieldDefinitionDto }).field;
    expect(renamed).toMatchObject({ name: "Note text", type: "text", options: [] });

    const replaceOptions = await app.request(
      `/api/fields/${select.id}`,
      methodRequest("PATCH", owner.token, {
        options: [...options, { id: "urgent", label: "Urgent", color: "#f76b15", icon: "bolt" }],
      }),
    );
    expect(replaceOptions.status).toBe(200);
    const updatedSelect = ((await replaceOptions.json()) as { field: FieldDefinitionDto }).field;
    expect(updatedSelect.options.map((option) => option.id)).toEqual(["low", "high", "urgent"]);

    const memberPatch = await app.request(
      `/api/fields/${text.id}`,
      methodRequest("PATCH", member.token, { name: "Hack" }),
    );
    expect(memberPatch.status).toBe(403);

    const outsiderPatch = await app.request(
      `/api/fields/${text.id}`,
      methodRequest("PATCH", outsider.token, { name: "Hack" }),
    );
    expect(outsiderPatch.status).toBe(404);
    expect(await outsiderPatch.json()).toEqual({ error: "field_not_found" });
    const outsiderDelete = await app.request(
      `/api/fields/${text.id}`,
      methodRequest("DELETE", outsider.token),
    );
    expect(outsiderDelete.status).toBe(404);
    expect(await outsiderDelete.json()).toEqual({ error: "field_not_found" });

    const adminField = await createField(app, admin.token, team.id, {
      name: "Admin field",
      type: "text",
    });
    const adminPatch = await app.request(
      `/api/fields/${adminField.id}`,
      methodRequest("PATCH", admin.token, { name: "Admin renamed" }),
    );
    expect(adminPatch.status).toBe(200);
    expect(((await adminPatch.json()) as { field: FieldDefinitionDto }).field.name).toBe(
      "Admin renamed",
    );
    const adminDelete = await app.request(
      `/api/fields/${adminField.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminDelete.status).toBe(200);

    const archive = await app.request(
      `/api/fields/${date.id}`,
      methodRequest("PATCH", owner.token, { archived: true }),
    );
    expect(archive.status).toBe(200);
    const archivedField = ((await archive.json()) as { field: FieldDefinitionDto }).field;
    expect(archivedField.archivedAt).not.toBeNull();
    const active = await getJson<{ fields: FieldDefinitionDto[] }>(
      app,
      `/api/workspaces/${team.id}/fields`,
      owner.token,
    );
    expect(active.fields.map((field) => field.id)).not.toContain(date.id);
    const all = await getJson<{ fields: FieldDefinitionDto[] }>(
      app,
      `/api/workspaces/${team.id}/fields?includeArchived=true`,
      owner.token,
    );
    expect(all.fields.map((field) => field.id)).toContain(date.id);

    const deleted = await app.request(
      `/api/fields/${link.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleted.status).toBe(200);
    const missingPatch = await app.request(
      `/api/fields/${link.id}`,
      methodRequest("PATCH", owner.token, { name: "Ghost" }),
    );
    expect(missingPatch.status).toBe(404);
    expect(await missingPatch.json()).toEqual({ error: "field_not_found" });
  });
});

describe("project field settings", () => {
  it("enforces manage_fields, orders enabled fields and stores overrides", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const member = await register(app, "member@example.com", "Member");
    const fieldsAdmin = await register(app, "fields-admin@example.com", "Fields Admin");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const foreignOwner = await register(app, "foreign@example.com", "Foreign");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, viewer.id);
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);
    await ensureWorkspaceMember(app, owner.token, team.id, fieldsAdmin.id);
    const foreignTeam = await createTeam(app, foreignOwner.token, "Foreign Team");
    const foreignField = await createField(app, foreignOwner.token, foreignTeam.id, {
      name: "Foreign",
      type: "text",
    });

    const project = await createProject(app, owner.token, team.id, {
      name: "Board",
      prefix: "BRD",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    await addProjectMember(
      app,
      owner.token,
      project.id,
      member.id,
      roleByPreset(roles, "member").id,
    );
    const fieldsRole = await createRole(app, owner.token, project.id, {
      name: "Fields manager",
      flags: { view_project: true, manage_fields: true },
    });
    await addProjectMember(app, owner.token, project.id, fieldsAdmin.id, fieldsRole.id);

    const f1 = await createField(app, owner.token, team.id, { name: "One", type: "text" });
    const f2 = await createField(app, owner.token, team.id, { name: "Two", type: "number" });
    const f3 = await createField(app, owner.token, team.id, { name: "Three", type: "checkbox" });

    const viewerSettings = await getJson<{ fields: ProjectFieldSettingDto[] }>(
      app,
      `/api/projects/${project.id}/fields`,
      viewer.token,
    );
    expect(viewerSettings.fields).toEqual([]);

    const memberPut = await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PUT", member.token, { fields: [{ fieldId: f1.id }] }),
    );
    expect(memberPut.status).toBe(403);
    const viewerPut = await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PUT", viewer.token, { fields: [{ fieldId: f1.id }] }),
    );
    expect(viewerPut.status).toBe(403);

    const configured = await putProjectFields(app, fieldsAdmin.token, project.id, {
      fields: [
        {
          fieldId: f2.id,
          position: 1,
          label: "  Second  ",
          color: "#123456",
          icon: "hash",
          required: true,
          showOnCard: false,
        },
        { fieldId: f1.id, position: 0, visible: false },
      ],
    });
    expect(configured.map((item) => item.fieldId)).toEqual([f1.id, f2.id]);
    expect(configured[0]).toMatchObject({ visible: false, required: false, showOnCard: true });
    expect(configured[1]).toMatchObject({
      label: "Second",
      color: "#123456",
      icon: "hash",
      required: true,
      showOnCard: false,
      field: { id: f2.id, name: "Two" },
    });

    const patched = await patchProjectFields(app, fieldsAdmin.token, project.id, {
      fields: [
        { fieldId: f1.id, position: 2, visible: true, label: "First", showOnCard: true },
        { fieldId: f3.id, position: 3 },
      ],
    });
    expect(patched.map((item) => item.fieldId)).toEqual([f2.id, f1.id, f3.id]);
    expect(patched[1]).toMatchObject({
      fieldId: f1.id,
      position: 2,
      visible: true,
      label: "First",
      showOnCard: true,
    });
    expect(patched[2]).toMatchObject({
      fieldId: f3.id,
      position: 3,
      visible: true,
      required: false,
      showOnCard: true,
    });

    const memberList = await getJson<{ fields: ProjectFieldSettingDto[] }>(
      app,
      `/api/projects/${project.id}/fields`,
      member.token,
    );
    expect(memberList.fields).toHaveLength(3);

    const replaced = await putProjectFields(app, owner.token, project.id, {
      fields: [{ fieldId: f1.id }],
    });
    expect(replaced.map((item) => item.fieldId)).toEqual([f1.id]);

    await app.request(
      `/api/fields/${f2.id}`,
      methodRequest("PATCH", owner.token, { archived: true }),
    );
    const archivedEnable = await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PUT", owner.token, { fields: [{ fieldId: f2.id }] }),
    );
    expect(archivedEnable.status).toBe(400);
    expect(await archivedEnable.json()).toEqual({ error: "invalid_input" });

    const foreignEnable = await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PUT", owner.token, { fields: [{ fieldId: foreignField.id }] }),
    );
    expect(foreignEnable.status).toBe(400);

    const outsiderList = await app.request(`/api/projects/${project.id}/fields`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(404);
    expect(await outsiderList.json()).toEqual({ error: "project_not_found" });
  });
});

describe("task field values", () => {
  it("stores typed values with validation, cascades and edit permissions", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const personUser = await register(app, "person@example.com", "Person");
    const limited = await register(app, "limited@example.com", "Limited");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    for (const user of [member, viewer, personUser, limited]) {
      await ensureWorkspaceMember(app, owner.token, team.id, user.id);
    }
    const project = await createProject(app, owner.token, team.id, {
      name: "Tasks",
      prefix: "TSK",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      member.id,
      roleByPreset(roles, "member").id,
    );
    await addProjectMember(
      app,
      owner.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    const ownOnlyRole = await createRole(app, owner.token, project.id, {
      name: "Own editor",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, limited.id, ownOnlyRole.id);

    const options = [
      { id: "todo", label: "To do", color: "#ff0000", icon: null },
      { id: "done", label: "Done", color: "#00ff00", icon: null },
    ];
    const selectField = await createField(app, owner.token, team.id, {
      name: "Status",
      type: "select",
      options,
    });
    const multiField = await createField(app, owner.token, team.id, {
      name: "Tags",
      type: "multi_select",
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    });
    const numberField = await createField(app, owner.token, team.id, {
      name: "Estimate",
      type: "number",
    });
    const dateField = await createField(app, owner.token, team.id, { name: "Due", type: "date" });
    const checkboxField = await createField(app, owner.token, team.id, {
      name: "Flag",
      type: "checkbox",
    });
    const linkField = await createField(app, owner.token, team.id, { name: "Link", type: "link" });
    const personField = await createField(app, owner.token, team.id, {
      name: "Person",
      type: "person",
    });
    const textField = await createField(app, owner.token, team.id, { name: "Notes", type: "text" });
    const extraField = await createField(app, owner.token, team.id, {
      name: "Not enabled",
      type: "text",
    });

    await putProjectFields(app, owner.token, project.id, {
      fields: [
        { fieldId: selectField.id },
        { fieldId: multiField.id },
        { fieldId: numberField.id },
        { fieldId: dateField.id },
        { fieldId: checkboxField.id },
        { fieldId: linkField.id },
        { fieldId: personField.id },
        { fieldId: textField.id },
      ],
    });

    const task = await createTask(app, owner.token, project.id, {
      title: "Field task",
      assignees: [owner.id],
    });
    expect(await getTaskFields(app, owner.token, task.id)).toEqual({});

    const stored = await putTaskFields(app, owner.token, task.id, {
      values: {
        [selectField.id]: "todo",
        [multiField.id]: ["a", "b"],
        [numberField.id]: 5,
        [dateField.id]: "2026-02-10",
        [checkboxField.id]: true,
        [linkField.id]: "https://example.com/x",
        [personField.id]: personUser.id,
        [textField.id]: "  note  ",
      },
    });
    expect(stored).toEqual({
      [selectField.id]: "todo",
      [multiField.id]: ["a", "b"],
      [numberField.id]: 5,
      [dateField.id]: "2026-02-10",
      [checkboxField.id]: true,
      [linkField.id]: "https://example.com/x",
      [personField.id]: personUser.id,
      [textField.id]: "note",
    });
    expect(await getTaskFields(app, member.token, task.id)).toEqual(stored);

    const otherProject = await createProject(app, owner.token, team.id, {
      name: "Other tasks",
      prefix: "OTH",
    });
    const otherTask = await createTask(app, owner.token, otherProject.id, {
      title: "Other project task",
    });
    const batch = await app.request(
      "/api/task-fields/batch",
      jsonRequest({ taskIds: [task.id, task.id, otherTask.id] }, owner.token),
    );
    expect(batch.status).toBe(200);
    expect(await batch.json()).toEqual({
      fieldValuesByTask: { [task.id]: stored, [otherTask.id]: {} },
    });
    const outsiderBatch = await app.request(
      "/api/task-fields/batch",
      jsonRequest({ taskIds: [task.id] }, outsider.token),
    );
    expect(outsiderBatch.status).toBe(200);
    expect(await outsiderBatch.json()).toEqual({ fieldValuesByTask: {} });
    const invalidBatch = await app.request(
      "/api/task-fields/batch",
      jsonRequest({ taskIds: [task.id, 1] }, member.token),
    );
    expect(invalidBatch.status).toBe(400);

    const maxBatchIds = [
      task.id,
      ...Array.from({ length: TASK_FIELDS_BATCH_MAX_IDS - 1 }, (_, index) => `missing-${index}`),
    ];
    const maxBatch = await app.request(
      "/api/task-fields/batch",
      jsonRequest({ taskIds: maxBatchIds }, owner.token),
    );
    expect(maxBatch.status).toBe(200);
    expect(await maxBatch.json()).toEqual({ fieldValuesByTask: { [task.id]: stored } });

    const oversizedBatch = await app.request(
      "/api/task-fields/batch",
      jsonRequest({ taskIds: [...maxBatchIds, "missing-overflow"] }, owner.token),
    );
    expect(oversizedBatch.status).toBe(400);
    expect(await oversizedBatch.json()).toEqual({ error: "invalid_input" });

    const patched = await patchTaskFields(app, member.token, task.id, {
      fieldValues: { [numberField.id]: 8, [textField.id]: null },
    });
    expect(patched[numberField.id]).toBe(8);
    expect(patched[textField.id]).toBeUndefined();
    expect(patched[selectField.id]).toBe("todo");

    const replaced = await putTaskFields(app, member.token, task.id, {
      values: { [selectField.id]: "done" },
    });
    expect(replaced).toEqual({ [selectField.id]: "done" });

    const invalidCases: Record<string, unknown>[] = [
      { [selectField.id]: "nope" },
      { [multiField.id]: ["a", "a"] },
      { [multiField.id]: "a" },
      { [numberField.id]: "5" },
      { [dateField.id]: "not-a-date" },
      { [checkboxField.id]: "true" },
      { [linkField.id]: "ftp://example.com" },
      { [personField.id]: outsider.id },
      { [personField.id]: "missing-user" },
      { [extraField.id]: "not enabled" },
      { "missing-field": "x" },
      { [textField.id]: "x".repeat(5001) },
    ];
    for (const body of invalidCases) {
      const response = await app.request(
        `/api/tasks/${task.id}/fields`,
        methodRequest("PATCH", owner.token, body),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_input" });
    }

    const viewerPatch = await app.request(
      `/api/tasks/${task.id}/fields`,
      methodRequest("PATCH", viewer.token, { [numberField.id]: 2 }),
    );
    expect(viewerPatch.status).toBe(403);
    const outsiderGet = await app.request(`/api/tasks/${task.id}/fields`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderGet.status).toBe(404);
    expect(await outsiderGet.json()).toEqual({ error: "task_not_found" });

    const assignedTask = await createTask(app, owner.token, project.id, {
      title: "Assigned to limited",
      assignees: [limited.id],
    });
    expect(await getTaskFields(app, limited.token, assignedTask.id)).toEqual({});
    const limitedWrite = await patchTaskFields(app, limited.token, assignedTask.id, {
      [numberField.id]: 3,
    });
    expect(limitedWrite).toEqual({ [numberField.id]: 3 });

    const hiddenTask = await createTask(app, owner.token, project.id, {
      title: "Hidden from limited",
      assignees: [owner.id],
    });
    const hiddenValues = await patchTaskFields(app, owner.token, hiddenTask.id, {
      [numberField.id]: 9,
    });
    expect(hiddenValues).toEqual({ [numberField.id]: 9 });
    const hiddenGet = await app.request(`/api/tasks/${hiddenTask.id}/fields`, {
      headers: authHeaders(limited.token),
    });
    expect(hiddenGet.status).toBe(404);
    expect(await hiddenGet.json()).toEqual({ error: "task_not_found" });
    const mixedBatch = await app.request(
      "/api/task-fields/batch",
      jsonRequest({ taskIds: [hiddenTask.id, assignedTask.id, "missing-task"] }, limited.token),
    );
    expect(mixedBatch.status).toBe(200);
    expect(await mixedBatch.json()).toEqual({
      fieldValuesByTask: { [assignedTask.id]: { [numberField.id]: 3 } },
    });
    const limitedHiddenWrite = await app.request(
      `/api/tasks/${hiddenTask.id}/fields`,
      methodRequest("PATCH", limited.token, { [numberField.id]: 4 }),
    );
    expect(limitedHiddenWrite.status).toBe(404);

    await app.request(
      `/api/fields/${textField.id}`,
      methodRequest("PATCH", owner.token, { archived: true }),
    );
    const archivedValue = await app.request(
      `/api/tasks/${task.id}/fields`,
      methodRequest("PATCH", owner.token, { [textField.id]: "nope" }),
    );
    expect(archivedValue.status).toBe(400);

    const deleteFieldRes = await app.request(
      `/api/fields/${numberField.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteFieldRes.status).toBe(200);
    expect(
      Number(
        (
          db
            .prepare("SELECT COUNT(*) AS count FROM task_field_values WHERE field_id = ?")
            .get(numberField.id) as { count: number }
        ).count,
      ),
    ).toBe(0);
    expect(
      Number(
        (
          db
            .prepare("SELECT COUNT(*) AS count FROM project_field_settings WHERE field_id = ?")
            .get(numberField.id) as { count: number }
        ).count,
      ),
    ).toBe(0);

    const hardDelete = await app.request(
      `/api/tasks/${task.id}?hard=true`,
      methodRequest("DELETE", owner.token),
    );
    expect(hardDelete.status).toBe(200);
    expect(
      Number(
        (
          db
            .prepare("SELECT COUNT(*) AS count FROM task_field_values WHERE task_id = ?")
            .get(task.id) as { count: number }
        ).count,
      ),
    ).toBe(0);
  });
});

describe("board grouping by custom fields", () => {
  it("groups by select, multi_select, scalar values and built-ins", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const limited = await register(app, "limited@example.com", "Limited");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, limited.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Grouped",
      prefix: "GRP",
    });
    const ownOnlyRole = await createRole(app, owner.token, project.id, {
      name: "Own viewer",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, limited.id, ownOnlyRole.id);
    const selectField = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "low", label: "Low", color: "#30a46c", icon: null },
        { id: "high", label: "High", color: "#e5484d", icon: null },
      ],
    });
    const multiField = await createField(app, owner.token, team.id, {
      name: "Scopes",
      type: "multi_select",
      options: [
        { id: "front", label: "Frontend" },
        { id: "back", label: "Backend" },
      ],
    });
    const numberField = await createField(app, owner.token, team.id, {
      name: "Points",
      type: "number",
    });
    const disabledField = await createField(app, owner.token, team.id, {
      name: "Disabled",
      type: "text",
    });

    await putProjectFields(app, owner.token, project.id, {
      fields: [
        { fieldId: selectField.id },
        { fieldId: multiField.id },
        { fieldId: numberField.id },
      ],
    });

    const task1 = await createTask(app, owner.token, project.id, {
      title: "One",
      assignees: [limited.id],
    });
    const task2 = await createTask(app, owner.token, project.id, {
      title: "Two",
      assignees: [owner.id],
    });
    const task3 = await createTask(app, owner.token, project.id, { title: "Three" });
    await putTaskFields(app, owner.token, task1.id, {
      values: {
        [selectField.id]: "low",
        [multiField.id]: ["front", "back"],
        [numberField.id]: 5,
      },
    });
    await putTaskFields(app, owner.token, task2.id, {
      values: { [selectField.id]: "high" },
    });

    const selectBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${selectField.id}`,
      owner.token,
    );
    expect(selectBoard.board.groupBy).toBe(`field:${selectField.id}`);
    expect(selectBoard.board.columns.map((group) => group.key)).toEqual(["low", "high", "none"]);
    expect(selectBoard.board.columns[0]).toMatchObject({ title: "Low", color: "#30a46c" });
    expect(selectBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([task1.id]);
    expect(selectBoard.board.columns[1]?.tasks.map((item) => item.id)).toEqual([task2.id]);
    expect(selectBoard.board.columns[2]?.tasks.map((item) => item.id)).toEqual([task3.id]);

    const multiBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${multiField.id}`,
      owner.token,
    );
    expect(multiBoard.board.columns.map((group) => group.key)).toEqual(["front", "back", "none"]);
    expect(multiBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([task1.id]);
    expect(multiBoard.board.columns[1]?.tasks.map((item) => item.id)).toEqual([task1.id]);
    expect(multiBoard.board.columns[2]?.tasks.map((item) => item.id)).toEqual([task2.id, task3.id]);

    const numberBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${numberField.id}`,
      owner.token,
    );
    expect(numberBoard.board.columns.map((group) => group.key)).toEqual(["5", "none"]);
    expect(numberBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([task1.id]);
    expect(numberBoard.board.columns[1]?.tasks.map((item) => item.id)).toEqual([
      task2.id,
      task3.id,
    ]);

    const disabledGroup = await app.request(
      `/api/projects/${project.id}/board?groupBy=field:${disabledField.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(disabledGroup.status).toBe(400);
    expect(await disabledGroup.json()).toEqual({ error: "invalid_input" });

    const statusBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=status`,
      owner.token,
    );
    expect(statusBoard.board.groupBy).toBe("status");
    expect(statusBoard.board.columns.every((group) => group.kind === "column")).toBe(true);
    const statusTaskCount = statusBoard.board.columns
      .map((group) => group.tasks.length)
      .reduce((a, b) => a + b, 0);
    expect(statusTaskCount).toBe(3);

    const ownBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${selectField.id}`,
      limited.token,
    );
    expect(ownBoard.board.columns.map((group) => group.key)).toEqual(["low", "high", "none"]);
    expect(ownBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([task1.id]);
    expect(ownBoard.board.columns[1]?.tasks).toEqual([]);
    expect(ownBoard.board.columns[2]?.tasks).toEqual([]);
  });

  it("avoids none group key collisions and rejects custom field move", async () => {
    const { app } = setup();
    const owner = await register(app, "collision@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Collision",
      prefix: "COL",
    });
    const selectField = await createField(app, owner.token, team.id, {
      name: "Label",
      type: "select",
      options: [
        { id: "none", label: "Literal none" },
        { id: "value:none", label: "Prefixed none" },
        { id: "active", label: "Active" },
      ],
    });
    const multiField = await createField(app, owner.token, team.id, {
      name: "Flags",
      type: "multi_select",
      options: [{ id: "none", label: "None flag" }],
    });
    const textField = await createField(app, owner.token, team.id, {
      name: "Note",
      type: "text",
    });
    await putProjectFields(app, owner.token, project.id, {
      fields: [{ fieldId: selectField.id }, { fieldId: multiField.id }, { fieldId: textField.id }],
    });

    const literalTask = await createTask(app, owner.token, project.id, { title: "Literal" });
    const prefixedTask = await createTask(app, owner.token, project.id, { title: "Prefixed" });
    const emptyTask = await createTask(app, owner.token, project.id, { title: "Empty" });
    await putTaskFields(app, owner.token, literalTask.id, {
      values: {
        [selectField.id]: "none",
        [multiField.id]: ["none"],
        [textField.id]: "none",
      },
    });
    await putTaskFields(app, owner.token, prefixedTask.id, {
      values: {
        [selectField.id]: "value:none",
        [textField.id]: "value:none",
      },
    });

    const selectBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${selectField.id}`,
      owner.token,
    );
    const selectKeys = selectBoard.board.columns.map((group) => group.key);
    expect(selectKeys).toEqual(["value:none", "value:value:none", "active", "none"]);
    expect(new Set(selectKeys).size).toBe(selectKeys.length);
    expect(selectBoard.board.columns[0]).toMatchObject({ title: "Literal none" });
    expect(selectBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([literalTask.id]);
    expect(selectBoard.board.columns[1]).toMatchObject({ title: "Prefixed none" });
    expect(selectBoard.board.columns[1]?.tasks.map((item) => item.id)).toEqual([prefixedTask.id]);
    expect(selectBoard.board.columns[3]?.tasks.map((item) => item.id)).toEqual([emptyTask.id]);

    const multiBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${multiField.id}`,
      owner.token,
    );
    expect(multiBoard.board.columns.map((group) => group.key)).toEqual(["value:none", "none"]);
    expect(multiBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([literalTask.id]);
    expect(multiBoard.board.columns[1]?.tasks.map((item) => item.id)).toEqual([
      prefixedTask.id,
      emptyTask.id,
    ]);

    const textBoard = await getJson<{ board: BoardDto }>(
      app,
      `/api/projects/${project.id}/board?groupBy=field:${textField.id}`,
      owner.token,
    );
    const textKeys = textBoard.board.columns.map((group) => group.key);
    expect(textKeys).toEqual(["value:none", "value:value:none", "none"]);
    expect(new Set(textKeys).size).toBe(textKeys.length);
    expect(textBoard.board.columns[0]).toMatchObject({ title: "none" });
    expect(textBoard.board.columns[0]?.tasks.map((item) => item.id)).toEqual([literalTask.id]);
    expect(textBoard.board.columns[1]).toMatchObject({ title: "value:none" });
    expect(textBoard.board.columns[1]?.tasks.map((item) => item.id)).toEqual([prefixedTask.id]);
    expect(textBoard.board.columns[2]?.tasks.map((item) => item.id)).toEqual([emptyTask.id]);

    const customMove = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest(
        {
          taskId: emptyTask.id,
          groupBy: `field:${selectField.id}`,
          to: "value:none",
        },
        owner.token,
      ),
    );
    expect(customMove.status).toBe(400);
    expect(await customMove.json()).toEqual({ error: "invalid_input" });
    expect(await getTaskFields(app, owner.token, emptyTask.id)).toEqual({});

    const builtInMove = await app.request(
      `/api/projects/${project.id}/board/move`,
      jsonRequest({ taskId: literalTask.id, groupBy: "priority", to: "high" }, owner.token),
    );
    expect(builtInMove.status).toBe(200);
    expect(((await builtInMove.json()) as { task: TaskDto }).task.priority).toBe("high");
    expect(await getTaskFields(app, owner.token, literalTask.id)).toMatchObject({
      [selectField.id]: "none",
      [textField.id]: "none",
    });
  });
});

describe("field Yjs materialization", () => {
  it("round-trips fieldSettings and fieldValues through materializer and rebuild", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, { name: "Sync", prefix: "SYN" });
    const field = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Sync task",
      assignees: [owner.id],
    });

    const projectDocName = `project:${project.id}`;
    const projectDoc = new Y.Doc();
    const fieldMap = new Y.Map<unknown>();
    fieldMap.set("fieldId", field.id);
    fieldMap.set("position", 0);
    fieldMap.set("visible", false);
    fieldMap.set("label", "Override");
    fieldMap.set("color", "#abcdef");
    fieldMap.set("icon", "star");
    fieldMap.set("required", true);
    fieldMap.set("showOnCard", false);
    const unknownMap = new Y.Map<unknown>();
    unknownMap.set("fieldId", "missing-field");
    unknownMap.set("position", 1);
    projectDoc.getArray("fieldSettings").push([fieldMap, unknownMap]);
    const projectState = Y.encodeStateAsUpdate(projectDoc);
    db.prepare(
      "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
        "VALUES (?, ?, 1, ?, ?)",
    ).run(
      projectDocName,
      projectState,
      syncStateChecksum(projectState),
      clock.current.toISOString(),
    );

    const taskDocName = `task:${task.id}`;
    const taskDoc = new Y.Doc();
    const valuesMap = taskDoc.getMap("fieldValues");
    valuesMap.set(field.id, "high");
    valuesMap.set("missing-field", "ignored");
    valuesMap.set("invalid-field", { nested: true });
    const taskState = Y.encodeStateAsUpdate(taskDoc);
    db.prepare(
      "INSERT OR REPLACE INTO yjs_documents " +
        "(document_name, state, version, checksum, updated_at) VALUES (?, ?, 1, ?, ?)",
    ).run(taskDocName, taskState, syncStateChecksum(taskState), clock.current.toISOString());

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    expect(materializer.materializeDocument(projectDocName, projectDoc).applied).toBe(true);
    expect(materializer.materializeDocument(taskDocName, taskDoc).applied).toBe(true);

    const setting = db
      .prepare(
        "SELECT position, visible, label, color, icon, required, show_on_card " +
          "FROM project_field_settings WHERE project_id = ? AND field_id = ?",
      )
      .get(project.id, field.id) as
      | {
          position: number;
          visible: number;
          label: string | null;
          color: string | null;
          icon: string | null;
          required: number;
          show_on_card: number;
        }
      | undefined;
    expect(setting).toEqual({
      position: 0,
      visible: 0,
      label: "Override",
      color: "#abcdef",
      icon: "star",
      required: 1,
      show_on_card: 0,
    });
    expect(
      db
        .prepare("SELECT 1 AS ok FROM project_field_settings WHERE field_id = 'missing-field'")
        .get(),
    ).toBeUndefined();
    expect(
      db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field.id),
    ).toEqual({ value: '"high"' });
    expect(
      db.prepare("SELECT 1 AS ok FROM task_field_values WHERE field_id = 'missing-field'").get(),
    ).toBeUndefined();

    const restPatch = await app.request(
      `/api/projects/${project.id}/fields`,
      methodRequest("PATCH", owner.token, { fields: [{ fieldId: field.id, label: "REST label" }] }),
    );
    expect(restPatch.status).toBe(200);
    const updatedRow = db
      .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
      .get(projectDocName) as { state: Uint8Array };
    const decoded = new Y.Doc();
    Y.applyUpdate(decoded, new Uint8Array(updatedRow.state));
    const synced = decoded
      .getArray("fieldSettings")
      .toArray()
      .map((entry) => (entry as Y.Map<unknown>).toJSON());
    expect(synced).toContainEqual(
      expect.objectContaining({ fieldId: field.id, label: "REST label" }),
    );
    decoded.destroy();

    db.prepare("DELETE FROM project_field_settings WHERE project_id = ?").run(project.id);
    db.prepare("DELETE FROM task_field_values WHERE task_id = ?").run(task.id);
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      db
        .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
        .get(project.id, field.id),
    ).toEqual({ label: "REST label" });
    expect(
      db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field.id),
    ).toEqual({ value: '"high"' });

    const hydratedProject = new Y.Doc();
    materializer.hydrateDocument(projectDocName, hydratedProject);
    const hydratedSettings = hydratedProject
      .getArray("fieldSettings")
      .toArray()
      .map((entry) => (entry as Y.Map<unknown>).toJSON());
    expect(hydratedSettings).toContainEqual(
      expect.objectContaining({ fieldId: field.id, label: "REST label" }),
    );
    hydratedProject.destroy();

    const hydratedTask = new Y.Doc();
    materializer.hydrateDocument(taskDocName, hydratedTask);
    expect(hydratedTask.getMap("fieldValues").get(field.id)).toBe("high");
    hydratedTask.destroy();
  });

  it("ignores invalid person field values and skips personal workspace documents", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Person sync",
      prefix: "PSY",
    });
    const personField = await createField(app, owner.token, team.id, {
      name: "Reviewer",
      type: "person",
    });
    await putProjectFields(app, owner.token, project.id, {
      fields: [{ fieldId: personField.id }],
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Person task",
      assignees: [owner.id],
    });

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    const invalidDoc = new Y.Doc();
    invalidDoc.getMap("fieldValues").set(personField.id, outsider.id);
    expect(materializer.materializeDocument(`task:${task.id}`, invalidDoc).applied).toBe(true);
    expect(
      db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, personField.id),
    ).toBeUndefined();
    invalidDoc.getMap("fieldValues").set(personField.id, "missing-user");
    expect(materializer.materializeDocument(`task:${task.id}`, invalidDoc).applied).toBe(true);
    expect(
      db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, personField.id),
    ).toBeUndefined();
    invalidDoc.getMap("fieldValues").set(personField.id, member.id);
    expect(materializer.materializeDocument(`task:${task.id}`, invalidDoc).applied).toBe(true);
    expect(
      db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, personField.id),
    ).toEqual({ value: JSON.stringify(member.id) });
    invalidDoc.destroy();

    const workspaces = await getJson<{ workspaces: WorkspaceDto[] }>(
      app,
      "/api/workspaces",
      owner.token,
    );
    const personal = workspaces.workspaces.find((workspace) => workspace.kind === "personal")!;
    const personalProject = await createProject(app, owner.token, personal.id, {
      name: "Personal",
      prefix: "PRN",
    });
    const personalFieldId = "personal-field-id";
    const personalTaskId = "personal-task-id";
    db.prepare(
      "INSERT INTO sticker_definitions (id, workspace_id, name, type, created_by) " +
        "VALUES (?, ?, 'Private', 'text', ?)",
    ).run(personalFieldId, personal.id, owner.id);
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
        "VALUES (?, ?, ?, 'PRN-1', 'Private task', ?)",
    ).run(personalTaskId, personal.id, personalProject.id, owner.id);

    const pDoc = new Y.Doc();
    const pSetting = new Y.Map<unknown>();
    pSetting.set("fieldId", personalFieldId);
    pSetting.set("position", 0);
    pDoc.getArray("fieldSettings").push([pSetting]);
    const pState = Y.encodeStateAsUpdate(pDoc);
    db.prepare(
      "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
        "VALUES (?, ?, 1, ?, ?)",
    ).run(
      `project:${personalProject.id}`,
      pState,
      syncStateChecksum(pState),
      clock.current.toISOString(),
    );

    const tDoc = new Y.Doc();
    tDoc.getMap("fieldValues").set(personalFieldId, "secret");
    const tState = Y.encodeStateAsUpdate(tDoc);
    db.prepare(
      "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
        "VALUES (?, ?, 1, ?, ?)",
    ).run(`task:${personalTaskId}`, tState, syncStateChecksum(tState), clock.current.toISOString());

    expect(materializer.materializeDocument(`project:${personalProject.id}`, pDoc)).toMatchObject({
      applied: false,
      reason: "not_team",
    });
    expect(materializer.materializeDocument(`task:${personalTaskId}`, tDoc)).toMatchObject({
      applied: false,
      reason: "not_team",
    });
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          documentName: `project:${personalProject.id}`,
          reason: "not_team",
        }),
        expect.objectContaining({
          documentName: `task:${personalTaskId}`,
          reason: "not_team",
        }),
      ]),
    );
    expect(
      db
        .prepare("SELECT 1 AS ok FROM project_field_settings WHERE project_id = ?")
        .get(personalProject.id),
    ).toBeUndefined();
    expect(
      db.prepare("SELECT 1 AS ok FROM task_field_values WHERE task_id = ?").get(personalTaskId),
    ).toBeUndefined();
    expect(materializer.hydrateDocument(`project:${personalProject.id}`, new Y.Doc())).toBe(false);
    expect(materializer.hydrateDocument(`task:${personalTaskId}`, new Y.Doc())).toBe(false);
    pDoc.destroy();
    tDoc.destroy();
  });

  it("cleans task_field_values on options change and rebuilds consistently", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Options sync",
      prefix: "OPT",
    });
    const selectField = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "keep", label: "Keep" },
        { id: "drop", label: "Drop" },
      ],
    });
    const multiField = await createField(app, owner.token, team.id, {
      name: "Labels",
      type: "multi_select",
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    });
    await putProjectFields(app, owner.token, project.id, {
      fields: [{ fieldId: selectField.id }, { fieldId: multiField.id }],
    });
    const task1 = await createTask(app, owner.token, project.id, {
      title: "Mixed task",
      assignees: [owner.id],
    });
    const task2 = await createTask(app, owner.token, project.id, {
      title: "Cleared task",
      assignees: [owner.id],
    });
    expect(
      (
        await app.request(
          `/api/tasks/${task1.id}/fields`,
          methodRequest("PUT", owner.token, {
            values: { [selectField.id]: "drop", [multiField.id]: ["a", "b"] },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/api/tasks/${task2.id}/fields`,
          methodRequest("PUT", owner.token, {
            values: { [selectField.id]: "keep", [multiField.id]: ["b"] },
          }),
        )
      ).status,
    ).toBe(200);

    const materializer = new SyncMaterializer({ db, now: () => clock.current });
    for (const task of [task1, task2]) {
      const doc = new Y.Doc();
      expect(materializer.hydrateDocument(`task:${task.id}`, doc)).toBe(true);
      const state = Y.encodeStateAsUpdate(doc);
      db.prepare(
        "INSERT OR REPLACE INTO yjs_documents " +
          "(document_name, state, version, checksum, updated_at) VALUES (?, ?, 1, ?, ?)",
      ).run(`task:${task.id}`, state, syncStateChecksum(state), clock.current.toISOString());
      doc.destroy();
    }

    expect(
      (
        await app.request(
          `/api/fields/${selectField.id}`,
          methodRequest("PATCH", owner.token, { options: [{ id: "keep", label: "Keep" }] }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/api/fields/${multiField.id}`,
          methodRequest("PATCH", owner.token, { options: [{ id: "a", label: "A" }] }),
        )
      ).status,
    ).toBe(200);

    const rest1 = await getJson<{ fieldValues: Record<string, unknown> }>(
      app,
      `/api/tasks/${task1.id}/fields`,
      owner.token,
    );
    const rest2 = await getJson<{ fieldValues: Record<string, unknown> }>(
      app,
      `/api/tasks/${task2.id}/fields`,
      owner.token,
    );
    expect(rest1.fieldValues).toEqual({ [multiField.id]: ["a"] });
    expect(rest2.fieldValues).toEqual({ [selectField.id]: "keep" });

    db.prepare("DELETE FROM task_field_values").run();
    const rebuilt = materializer.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);

    const rebuiltRest1 = await getJson<{ fieldValues: Record<string, unknown> }>(
      app,
      `/api/tasks/${task1.id}/fields`,
      owner.token,
    );
    const rebuiltRest2 = await getJson<{ fieldValues: Record<string, unknown> }>(
      app,
      `/api/tasks/${task2.id}/fields`,
      owner.token,
    );
    expect(rebuiltRest1.fieldValues).toEqual(rest1.fieldValues);
    expect(rebuiltRest2.fieldValues).toEqual(rest2.fieldValues);
  });

  it("validates Yjs fieldSettings label, color and icon with shared rules", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Field setting validation",
      prefix: "FSV",
    });
    const validField = await createField(app, owner.token, team.id, {
      name: "Valid",
      type: "text",
    });
    const invalidField = await createField(app, owner.token, team.id, {
      name: "Invalid",
      type: "text",
    });
    const materializer = new SyncMaterializer({ db, now: () => clock.current });

    const initialDoc = new Y.Doc();
    const normalized = new Y.Map<unknown>();
    normalized.set("fieldId", validField.id);
    normalized.set("position", 0);
    normalized.set("label", "  Trimmed  ");
    normalized.set("color", "   ");
    normalized.set("icon", "  star  ");
    const tooLong = new Y.Map<unknown>();
    tooLong.set("fieldId", invalidField.id);
    tooLong.set("position", 1);
    tooLong.set("label", "x".repeat(101));
    initialDoc.getArray("fieldSettings").push([normalized, tooLong]);

    expect(materializer.materializeDocument(`project:${project.id}`, initialDoc).applied).toBe(
      true,
    );
    expect(
      db
        .prepare(
          "SELECT field_id, label, color, icon FROM project_field_settings " +
            "WHERE project_id = ? ORDER BY position",
        )
        .all(project.id),
    ).toEqual([{ field_id: validField.id, label: "Trimmed", color: null, icon: "star" }]);
    initialDoc.destroy();

    const invalidUpdateDoc = new Y.Doc();
    const badColor = new Y.Map<unknown>();
    badColor.set("fieldId", validField.id);
    badColor.set("position", 0);
    badColor.set("label", "Should not apply");
    badColor.set("color", "c".repeat(33));
    const badIcon = new Y.Map<unknown>();
    badIcon.set("fieldId", invalidField.id);
    badIcon.set("position", 1);
    badIcon.set("icon", "i".repeat(101));
    invalidUpdateDoc.getArray("fieldSettings").push([badColor, badIcon]);

    expect(
      materializer.materializeDocument(`project:${project.id}`, invalidUpdateDoc).applied,
    ).toBe(true);
    expect(
      db
        .prepare(
          "SELECT field_id, label, color, icon FROM project_field_settings " +
            "WHERE project_id = ? ORDER BY position",
        )
        .all(project.id),
    ).toEqual([{ field_id: validField.id, label: "Trimmed", color: null, icon: "star" }]);
    invalidUpdateDoc.destroy();
  });
});

describe("sticker appearance, usage and field filters", () => {
  it("stores appearance defaults, tracks usage, duplicates and attaches to projects", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Stickers",
      prefix: "STK",
    });

    const sticker = await createField(app, owner.token, team.id, {
      name: "Срочно",
      type: "checkbox",
      color: "#e5484d",
      icon: "🔥",
      projectId: project.id,
    });
    expect(sticker).toMatchObject({
      name: "Срочно",
      type: "checkbox",
      color: "#e5484d",
      icon: "🔥",
      usageCount: 0,
    });
    const initialSettings = await getJson<{ fields: ProjectFieldSettingDto[] }>(
      app,
      `/api/projects/${project.id}/fields`,
      owner.token,
    );
    expect(initialSettings.fields.map((item) => item.fieldId)).toEqual([sticker.id]);
    expect(initialSettings.fields[0]?.field).toMatchObject({
      color: "#e5484d",
      icon: "🔥",
    });

    const taskOne = await createTask(app, owner.token, project.id, { title: "One" });
    const taskTwo = await createTask(app, owner.token, project.id, { title: "Two" });
    await patchTaskFields(app, owner.token, taskOne.id, { [sticker.id]: true });
    await patchTaskFields(app, owner.token, taskTwo.id, { [sticker.id]: true });

    const withUsage = await getJson<{ fields: FieldDefinitionDto[] }>(
      app,
      `/api/workspaces/${team.id}/fields`,
      owner.token,
    );
    expect(withUsage.fields.find((field) => field.id === sticker.id)?.usageCount).toBe(2);

    await patchTaskFields(app, owner.token, taskTwo.id, { [sticker.id]: null });
    await patchTaskFields(app, owner.token, taskTwo.id, { [sticker.id]: false });
    const afterClear = await getJson<{ fields: FieldDefinitionDto[] }>(
      app,
      `/api/workspaces/${team.id}/fields`,
      owner.token,
    );
    expect(afterClear.fields.find((field) => field.id === sticker.id)?.usageCount).toBe(1);

    const updatedRes = await app.request(
      `/api/fields/${sticker.id}`,
      methodRequest("PATCH", owner.token, { color: "#22c55e", icon: "✅" }),
    );
    expect(updatedRes.status).toBe(200);
    expect(((await updatedRes.json()) as { field: FieldDefinitionDto }).field).toMatchObject({
      color: "#22c55e",
      icon: "✅",
      usageCount: 1,
    });

    const badColor = await app.request(
      `/api/fields/${sticker.id}`,
      methodRequest("PATCH", owner.token, { color: "x".repeat(33) }),
    );
    expect(badColor.status).toBe(400);

    const duplicateRes = await app.request(
      `/api/fields/${sticker.id}/duplicate`,
      jsonRequest({ projectId: project.id }, owner.token),
    );
    expect(duplicateRes.status).toBe(201);
    const duplicated = ((await duplicateRes.json()) as { field: FieldDefinitionDto }).field;
    expect(duplicated).toMatchObject({
      name: "Срочно (копия)",
      type: "checkbox",
      color: "#22c55e",
      icon: "✅",
      usageCount: 0,
    });
    expect(duplicated.id).not.toBe(sticker.id);

    const duplicateAgainRes = await app.request(
      `/api/fields/${sticker.id}/duplicate`,
      jsonRequest({}, owner.token),
    );
    expect(duplicateAgainRes.status).toBe(201);
    expect(((await duplicateAgainRes.json()) as { field: FieldDefinitionDto }).field.name).toBe(
      "Срочно (копия 2)",
    );

    const projectFields = await getJson<{ fields: ProjectFieldSettingDto[] }>(
      app,
      `/api/projects/${project.id}/fields`,
      owner.token,
    );
    expect(projectFields.fields.map((item) => item.fieldId)).toEqual([sticker.id, duplicated.id]);

    const memberDuplicate = await app.request(
      `/api/fields/${sticker.id}/duplicate`,
      jsonRequest({ projectId: project.id }, member.token),
    );
    expect(memberDuplicate.status).toBe(403);
  });

  it("filters tasks by field values in task lists and saved views", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Filtered",
      prefix: "FLT",
    });
    const urgent = await createField(app, owner.token, team.id, {
      name: "Urgent",
      type: "checkbox",
      color: "#e5484d",
      icon: "🔥",
      projectId: project.id,
    });
    const stage = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      projectId: project.id,
    });
    const scopes = await createField(app, owner.token, team.id, {
      name: "Scopes",
      type: "multi_select",
      options: [
        { id: "front", label: "Frontend" },
        { id: "back", label: "Backend" },
      ],
      projectId: project.id,
    });
    const taskOne = await createTask(app, owner.token, project.id, { title: "One" });
    const taskTwo = await createTask(app, owner.token, project.id, { title: "Two" });
    const taskThree = await createTask(app, owner.token, project.id, { title: "Three" });
    await putTaskFields(app, owner.token, taskOne.id, {
      values: { [urgent.id]: true, [stage.id]: "low" },
    });
    await putTaskFields(app, owner.token, taskTwo.id, {
      values: { [stage.id]: "high" },
    });
    await putTaskFields(app, owner.token, taskThree.id, {
      values: { [scopes.id]: ["front"] },
    });

    const filterQuery = (fieldFilters: Record<string, string[]>): string =>
      `fieldFilters=${encodeURIComponent(JSON.stringify(fieldFilters))}`;

    const urgentTasks = await getJson<{ tasks: TaskDto[]; total: number }>(
      app,
      `/api/projects/${project.id}/tasks?${filterQuery({ [urgent.id]: ["true"] })}`,
      owner.token,
    );
    expect(urgentTasks.tasks.map((task) => task.id)).toEqual([taskOne.id]);
    expect(urgentTasks.total).toBe(1);

    const notUrgentTasks = await getJson<{ tasks: TaskDto[] }>(
      app,
      `/api/projects/${project.id}/tasks?${filterQuery({ [urgent.id]: ["false"] })}`,
      owner.token,
    );
    expect(notUrgentTasks.tasks.map((task) => task.id)).toEqual([taskTwo.id, taskThree.id]);

    const stageTasks = await getJson<{ tasks: TaskDto[] }>(
      app,
      `/api/projects/${project.id}/tasks?${filterQuery({ [stage.id]: ["low"] })}`,
      owner.token,
    );
    expect(stageTasks.tasks.map((task) => task.id)).toEqual([taskOne.id]);

    const scopeTasks = await getJson<{ tasks: TaskDto[] }>(
      app,
      `/api/projects/${project.id}/tasks?${filterQuery({ [scopes.id]: ["front"] })}`,
      owner.token,
    );
    expect(scopeTasks.tasks.map((task) => task.id)).toEqual([taskThree.id]);

    const invalidFilter = await app.request(
      `/api/projects/${project.id}/tasks?fieldFilters=not-json`,
      { headers: authHeaders(owner.token) },
    );
    expect(invalidFilter.status).toBe(400);

    const viewRes = await app.request(
      `/api/projects/${project.id}/views`,
      jsonRequest(
        {
          name: "Urgent view",
          kind: "table",
          filters: { fieldFilters: { [urgent.id]: ["true"] } },
        },
        owner.token,
      ),
    );
    expect(viewRes.status).toBe(201);
    const viewBody = (await viewRes.json()) as {
      view: { id: string; filters: Record<string, unknown> };
    };
    const view = viewBody.view;
    expect(view.filters.fieldFilters).toEqual({ [urgent.id]: ["true"] });
    const viewTasks = await getJson<{ tasks: TaskDto[]; total: number }>(
      app,
      `/api/views/${view.id}/tasks`,
      owner.token,
    );
    expect(viewTasks.tasks.map((task) => task.id)).toEqual([taskOne.id]);
    expect(viewTasks.total).toBe(1);

    const unknownViewRes = await app.request(
      `/api/projects/${project.id}/views`,
      jsonRequest(
        {
          name: "Unknown field view",
          kind: "table",
          filters: { fieldFilters: { "missing-field": ["x"] } },
        },
        owner.token,
      ),
    );
    expect(unknownViewRes.status).toBe(201);
    const unknownViewBody = (await unknownViewRes.json()) as {
      view: { filters: Record<string, unknown> };
    };
    expect(unknownViewBody.view.filters.fieldFilters).toBeUndefined();

    const archiveRes = await app.request(
      `/api/fields/${urgent.id}`,
      methodRequest("PATCH", owner.token, { archived: true }),
    );
    expect(archiveRes.status).toBe(200);
    const archivedTasks = await getJson<{ tasks: TaskDto[] }>(
      app,
      `/api/projects/${project.id}/tasks?${filterQuery({ [urgent.id]: ["true"] })}`,
      owner.token,
    );
    expect(archivedTasks.tasks).toEqual([]);
  });
});
