import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_BOARD_AUTOMATION_SETTINGS,
  type BoardAutomationSettingsDto,
  type ColumnDto,
  type FieldDefinitionDto,
  type OnDropRuleDto,
  type ProjectDto,
  type ProjectRoleDto,
  type TransferRuleDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";

type App = ReturnType<typeof createApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): { app: App; db: DatabaseSync } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-automations-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-04-01T00:00:00.000Z") };
  const app = createApp({ db, now: () => clock.current });
  return { app, db };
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

const methodRequest = (method: Method, token?: string, body?: unknown): RequestInit => ({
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
    methodRequest("POST", undefined, {
      email,
      password: "correct-horse-battery",
      displayName,
    }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token, email };
};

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

const createTeam = async (app: App, token: string, name = "Team"): Promise<WorkspaceDto> => {
  const body = await apiJson<{ workspace: WorkspaceDto }>(
    app,
    "POST",
    "/api/workspaces",
    token,
    { name },
    201,
  );
  return body.workspace;
};

const ensureWorkspaceMember = async (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "member",
): Promise<void> => {
  await apiJson(
    app,
    "POST",
    `/api/workspaces/${workspaceId}/members`,
    token,
    { userId, role },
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

const archiveField = async (app: App, token: string, fieldId: string): Promise<void> => {
  await apiJson(app, "PATCH", `/api/fields/${fieldId}`, token, { archived: true });
};

const deleteField = async (app: App, token: string, fieldId: string): Promise<void> => {
  await apiJson(app, "DELETE", `/api/fields/${fieldId}`, token);
};

const deleteColumn = async (
  app: App,
  token: string,
  projectId: string,
  columnId: string,
): Promise<void> => {
  await apiJson(app, "DELETE", `/api/projects/${projectId}/columns/${columnId}`, token);
};

const getSettings = async (
  app: App,
  token: string,
  projectId: string,
): Promise<BoardAutomationSettingsDto> => {
  const body = await apiJson<{ settings: BoardAutomationSettingsDto }>(
    app,
    "GET",
    `/api/projects/${projectId}/automations/settings`,
    token,
  );
  return body.settings;
};

const putSettings = async (
  app: App,
  token: string,
  projectId: string,
  body: unknown,
  expectedStatus = 200,
): Promise<BoardAutomationSettingsDto> => {
  const response = await apiJson<{ settings: BoardAutomationSettingsDto }>(
    app,
    "PUT",
    `/api/projects/${projectId}/automations/settings`,
    token,
    body,
    expectedStatus,
  );
  return response.settings;
};

const patchSettings = async (
  app: App,
  token: string,
  projectId: string,
  body: unknown,
  expectedStatus = 200,
): Promise<BoardAutomationSettingsDto> => {
  const response = await apiJson<{ settings: BoardAutomationSettingsDto }>(
    app,
    "PATCH",
    `/api/projects/${projectId}/automations/settings`,
    token,
    body,
    expectedStatus,
  );
  return response.settings;
};

const listTransferRules = async (
  app: App,
  token: string,
  projectId: string,
): Promise<TransferRuleDto[]> => {
  const body = await apiJson<{ rules: TransferRuleDto[] }>(
    app,
    "GET",
    `/api/projects/${projectId}/automations/transfer-rules`,
    token,
  );
  return body.rules;
};

const createTransferRule = async (
  app: App,
  token: string,
  projectId: string,
  body: unknown,
  expectedStatus = 201,
): Promise<TransferRuleDto> => {
  const response = await apiJson<{ rule: TransferRuleDto }>(
    app,
    "POST",
    `/api/projects/${projectId}/automations/transfer-rules`,
    token,
    body,
    expectedStatus,
  );
  return response.rule;
};

const patchTransferRule = async (
  app: App,
  token: string,
  projectId: string,
  ruleId: string,
  body: unknown,
  expectedStatus = 200,
): Promise<TransferRuleDto> => {
  const response = await apiJson<{ rule: TransferRuleDto }>(
    app,
    "PATCH",
    `/api/projects/${projectId}/automations/transfer-rules/${ruleId}`,
    token,
    body,
    expectedStatus,
  );
  return response.rule;
};

const listOnDropRules = async (
  app: App,
  token: string,
  projectId: string,
): Promise<OnDropRuleDto[]> => {
  const body = await apiJson<{ rules: OnDropRuleDto[] }>(
    app,
    "GET",
    `/api/projects/${projectId}/automations/on-drop-rules`,
    token,
  );
  return body.rules;
};

const createOnDropRule = async (
  app: App,
  token: string,
  projectId: string,
  body: unknown,
  expectedStatus = 201,
): Promise<OnDropRuleDto> => {
  const response = await apiJson<{ rule: OnDropRuleDto }>(
    app,
    "POST",
    `/api/projects/${projectId}/automations/on-drop-rules`,
    token,
    body,
    expectedStatus,
  );
  return response.rule;
};

const patchOnDropRule = async (
  app: App,
  token: string,
  projectId: string,
  ruleId: string,
  body: unknown,
  expectedStatus = 200,
): Promise<OnDropRuleDto> => {
  const response = await apiJson<{ rule: OnDropRuleDto }>(
    app,
    "PATCH",
    `/api/projects/${projectId}/automations/on-drop-rules/${ruleId}`,
    token,
    body,
    expectedStatus,
  );
  return response.rule;
};

const count = (db: DatabaseSync, sql: string, ...params: string[]): number => {
  const row = db.prepare(sql).get(...params);
  return Number(row?.count ?? 0);
};

describe("board automation settings", () => {
  it("returns defaults, updates, validates and enforces permissions", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const automationsUser = await register(app, "automations@example.com", "Automations");
    const ownOnlyUser = await register(app, "ownonly@example.com", "Own Only");
    const flagOnlyUser = await register(app, "flagonly@example.com", "Flag Only");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const foreignOwner = await register(app, "foreign@example.com", "Foreign");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    for (const user of [member, viewer, automationsUser, ownOnlyUser, flagOnlyUser]) {
      await ensureWorkspaceMember(app, owner.token, team.id, user.id);
    }
    const foreignTeam = await createTeam(app, foreignOwner.token, "Foreign Team");
    const foreignField = await createField(app, foreignOwner.token, foreignTeam.id, {
      name: "Foreign",
      type: "text",
    });
    const project = await createProject(app, owner.token, team.id, {
      name: "Automated",
      prefix: "AUT",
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
    const automationsRole = await createRole(app, owner.token, project.id, {
      name: "Automations",
      flags: { view_project: true, manage_automations: true },
    });
    await addProjectMember(app, owner.token, project.id, automationsUser.id, automationsRole.id);
    const ownOnlyRole = await createRole(app, owner.token, project.id, {
      name: "Own automations",
      flags: { view_project: true, manage_automations: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, ownOnlyUser.id, ownOnlyRole.id);
    const flagOnlyRole = await createRole(app, owner.token, project.id, {
      name: "Automations no view",
      flags: { manage_automations: true },
    });
    await addProjectMember(app, owner.token, project.id, flagOnlyUser.id, flagOnlyRole.id);

    const f1 = await createField(app, owner.token, team.id, { name: "One", type: "text" });
    const f2 = await createField(app, owner.token, team.id, { name: "Two", type: "number" });
    const f3 = await createField(app, owner.token, team.id, { name: "Three", type: "checkbox" });
    const extraField = await createField(app, owner.token, team.id, {
      name: "Not enabled",
      type: "text",
    });
    const archivedField = await createField(app, owner.token, team.id, {
      name: "Archived",
      type: "text",
    });
    await putProjectFields(app, owner.token, project.id, [f1.id, f2.id, f3.id, archivedField.id]);
    await archiveField(app, owner.token, archivedField.id);

    const defaults = await getSettings(app, viewer.token, project.id);
    expect(defaults).toMatchObject({
      projectId: project.id,
      workspaceId: team.id,
      ...DEFAULT_BOARD_AUTOMATION_SETTINGS,
    });
    expect(defaults.createdAt).toBe("2026-04-01T00:00:00.000Z");

    const updated = await putSettings(app, automationsUser.token, project.id, {
      autoMoveOnComplete: false,
      autoCompleteOnDropToDone: true,
      autoArchiveCompleted: true,
      autoArchiveDelayDays: 14,
      onCreateDefaultFieldIds: [f2.id, f1.id],
      onCreateRequiredFieldIds: [f3.id],
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: member.id,
    });
    expect(updated).toMatchObject({
      autoMoveOnComplete: false,
      autoCompleteOnDropToDone: true,
      autoArchiveCompleted: true,
      autoArchiveDelayDays: 14,
      onCreateDefaultFieldIds: [f2.id, f1.id],
      onCreateRequiredFieldIds: [f3.id],
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: member.id,
    });
    expect((await getSettings(app, viewer.token, project.id)).onCreateDefaultFieldIds).toEqual([
      f2.id,
      f1.id,
    ]);

    const patched = await patchSettings(app, automationsUser.token, project.id, {
      autoArchiveDelayDays: 5,
      onCreateAssigneeMode: "author",
    });
    expect(patched).toMatchObject({
      autoArchiveDelayDays: 5,
      onCreateAssigneeMode: "author",
      onCreateAssigneeUserId: null,
      onCreateDefaultFieldIds: [f2.id, f1.id],
    });
    await expectError(
      app,
      "PATCH",
      `/api/projects/${project.id}/automations/settings`,
      automationsUser.token,
      { onCreateAssigneeUserId: member.id },
      400,
      "invalid_input",
    );
    const specific = await patchSettings(app, automationsUser.token, project.id, {
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: viewer.id,
    });
    expect(specific.onCreateAssigneeUserId).toBe(viewer.id);
    const cleared = await patchSettings(app, automationsUser.token, project.id, {
      onCreateAssigneeMode: "none",
    });
    expect(cleared).toMatchObject({ onCreateAssigneeMode: "none", onCreateAssigneeUserId: null });

    const reset = await putSettings(app, automationsUser.token, project.id, {});
    expect(reset).toMatchObject(DEFAULT_BOARD_AUTOMATION_SETTINGS);

    const invalidInputs: unknown[] = [
      { onCreateDefaultFieldIds: [extraField.id] },
      { onCreateRequiredFieldIds: [archivedField.id] },
      { onCreateRequiredFieldIds: [foreignField.id] },
      { onCreateAssigneeMode: "specific", onCreateAssigneeUserId: foreignOwner.id },
      { onCreateAssigneeMode: "specific" },
      { onCreateAssigneeMode: "author", onCreateAssigneeUserId: member.id },
      { autoArchiveDelayDays: 3651 },
      { autoArchiveDelayDays: -1 },
      { onCreateDefaultFieldIds: [f1.id, f1.id] },
      { onCreateDefaultFieldIds: ["missing-field"] },
      { unknown: true },
    ];
    for (const invalid of invalidInputs) {
      await expectError(
        app,
        "PUT",
        `/api/projects/${project.id}/automations/settings`,
        owner.token,
        invalid,
        400,
        "invalid_input",
      );
    }

    expect((await getSettings(app, member.token, project.id)).autoMoveOnComplete).toBe(true);
    await expectError(
      app,
      "PUT",
      `/api/projects/${project.id}/automations/settings`,
      member.token,
      {},
      403,
      "forbidden",
    );
    await expectError(
      app,
      "PATCH",
      `/api/projects/${project.id}/automations/settings`,
      viewer.token,
      {},
      403,
      "forbidden",
    );
    expect(
      (await patchSettings(app, ownOnlyUser.token, project.id, { autoMoveOnComplete: false }))
        .autoMoveOnComplete,
    ).toBe(false);
    await expectError(
      app,
      "PUT",
      `/api/projects/${project.id}/automations/settings`,
      flagOnlyUser.token,
      {},
      404,
      "project_not_found",
    );
    await expectError(
      app,
      "GET",
      `/api/projects/${project.id}/automations/settings`,
      outsider.token,
      undefined,
      404,
      "project_not_found",
    );
    const adminSettings = await putSettings(app, admin.token, project.id, {
      autoMoveOnComplete: true,
    });
    expect(adminSettings.autoMoveOnComplete).toBe(true);

    const workspaces = await apiJson<{ workspaces: WorkspaceDto[] }>(
      app,
      "GET",
      "/api/workspaces",
      owner.token,
    );
    const personal = workspaces.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeDefined();
    const personalProject = await createProject(app, owner.token, personal!.id, {
      name: "Personal",
      prefix: "PRN",
    });
    const personalSettings = await getSettings(app, owner.token, personalProject.id);
    expect(typeof personalSettings.autoMoveOnComplete).toBe("boolean");
    await expectError(
      app,
      "GET",
      `/api/projects/${personalProject.id}/automations/settings`,
      member.token,
      undefined,
      404,
      "project_not_found",
    );
  });
});

describe("transfer automation rules", () => {
  it("supports CRUD, validation, permissions and cascades", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const managerUser = await register(app, "manager@example.com", "Manager");
    const member = await register(app, "member@example.com", "Member");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const foreignOwner = await register(app, "foreign@example.com", "Foreign");
    const team = await createTeam(app, owner.token);
    for (const user of [managerUser, member, viewer]) {
      await ensureWorkspaceMember(app, owner.token, team.id, user.id);
    }
    const foreignTeam = await createTeam(app, foreignOwner.token, "Foreign Team");
    const foreignProject = await createProject(app, foreignOwner.token, foreignTeam.id, {
      name: "Foreign",
      prefix: "FRN",
    });
    const foreignColumn = await createColumn(app, foreignOwner.token, foreignProject.id, {
      name: "Foreign",
    });
    const foreignField = await createField(app, foreignOwner.token, foreignTeam.id, {
      name: "Foreign",
      type: "text",
    });

    const project = await createProject(app, owner.token, team.id, {
      name: "Source",
      prefix: "SRC",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    const hiddenTarget = await createProject(app, owner.token, team.id, {
      name: "Hidden",
      prefix: "HID",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      managerUser.id,
      roleByPreset(roles, "manager").id,
    );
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
    const targetRoles = await listRoles(app, owner.token, target.id);
    await addProjectMember(
      app,
      owner.token,
      target.id,
      managerUser.id,
      roleByPreset(targetRoles, "viewer").id,
    );

    const c1 = await createColumn(app, owner.token, project.id, { name: "C1" });
    const c2 = await createColumn(app, owner.token, project.id, { name: "C2" });
    const c3 = await createColumn(app, owner.token, project.id, { name: "C3" });
    const t1 = await createColumn(app, owner.token, target.id, { name: "T1" });
    const t2 = await createColumn(app, owner.token, target.id, { name: "T2" });
    const hiddenColumn = await createColumn(app, owner.token, hiddenTarget.id, {
      name: "Hidden col",
    });

    const fSelect = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "todo", label: "To do" },
        { id: "done", label: "Done" },
      ],
    });
    const fNumber = await createField(app, owner.token, team.id, {
      name: "Estimate",
      type: "number",
    });
    const fPerson = await createField(app, owner.token, team.id, { name: "Owner", type: "person" });
    const fText = await createField(app, owner.token, team.id, { name: "Note", type: "text" });
    const fUnenabled = await createField(app, owner.token, team.id, {
      name: "Disabled",
      type: "text",
    });
    const fArchived = await createField(app, owner.token, team.id, {
      name: "Archived",
      type: "text",
    });
    await putProjectFields(app, owner.token, target.id, [
      fSelect.id,
      fNumber.id,
      fPerson.id,
      fText.id,
      fArchived.id,
    ]);
    await archiveField(app, owner.token, fArchived.id);

    const base = `/api/projects/${project.id}/automations/transfer-rules`;
    const created = await createTransferRule(app, managerUser.token, project.id, {
      sourceColumnIds: [c1.id, c2.id],
      targetProjectId: target.id,
      targetColumnId: t1.id,
      addAssigneeIds: [member.id],
      removeAssigneeIds: [viewer.id],
      fieldValues: { [fSelect.id]: "todo", [fNumber.id]: 3, [fText.id]: "  Note  " },
    });
    expect(created).toMatchObject({
      projectId: project.id,
      workspaceId: team.id,
      sourceColumnIds: [c1.id, c2.id],
      targetProjectId: target.id,
      targetColumnId: t1.id,
      addAssigneeIds: [member.id],
      removeAssigneeIds: [viewer.id],
      fieldValues: { [fSelect.id]: "todo", [fNumber.id]: 3, [fText.id]: "Note" },
    });
    expect(await listTransferRules(app, viewer.token, project.id)).toHaveLength(1);

    const patched = await patchTransferRule(app, managerUser.token, project.id, created.id, {
      sourceColumnIds: [c2.id, c3.id],
      addAssigneeIds: [viewer.id],
      removeAssigneeIds: [],
      fieldValues: { [fSelect.id]: "done", [fText.id]: null, [fPerson.id]: member.id },
    });
    expect(patched).toMatchObject({
      sourceColumnIds: [c2.id, c3.id],
      addAssigneeIds: [viewer.id],
      removeAssigneeIds: [],
      fieldValues: { [fSelect.id]: "done", [fText.id]: null, [fPerson.id]: member.id },
    });
    await expectError(
      app,
      "PATCH",
      `${base}/${created.id}`,
      managerUser.token,
      { addAssigneeIds: [member.id], removeAssigneeIds: [member.id] },
      400,
      "invalid_input",
    );

    const invalidCreates: unknown[] = [
      { sourceColumnIds: [], targetProjectId: target.id, targetColumnId: t1.id },
      { sourceColumnIds: [c1.id, c1.id], targetProjectId: target.id, targetColumnId: t1.id },
      { sourceColumnIds: [t1.id], targetProjectId: target.id, targetColumnId: t1.id },
      { sourceColumnIds: [c1.id], targetProjectId: target.id, targetColumnId: c1.id },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: hiddenTarget.id,
        targetColumnId: hiddenColumn.id,
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: foreignProject.id,
        targetColumnId: foreignColumn.id,
      },
      { sourceColumnIds: [c1.id], targetProjectId: target.id, targetColumnId: "missing" },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        addAssigneeIds: [foreignOwner.id],
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        fieldValues: { [fUnenabled.id]: "x" },
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        fieldValues: { [fArchived.id]: "x" },
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        fieldValues: { [foreignField.id]: "x" },
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        fieldValues: { [fSelect.id]: "bogus" },
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        fieldValues: { [fNumber.id]: "3" },
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        fieldValues: { [fPerson.id]: foreignOwner.id },
      },
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
        watchers: [member.id],
      },
    ];
    for (const invalid of invalidCreates) {
      await expectError(app, "POST", base, managerUser.token, invalid, 400, "invalid_input");
    }

    await expectError(
      app,
      "POST",
      base,
      member.token,
      {
        sourceColumnIds: [c1.id],
        targetProjectId: target.id,
        targetColumnId: t1.id,
      },
      403,
      "forbidden",
    );
    await expectError(
      app,
      "PATCH",
      `${base}/${created.id}`,
      viewer.token,
      { targetColumnId: t2.id },
      403,
      "forbidden",
    );
    await expectError(
      app,
      "DELETE",
      `${base}/${created.id}`,
      viewer.token,
      undefined,
      403,
      "forbidden",
    );
    await expectError(
      app,
      "GET",
      `/api/projects/${project.id}/automations/transfer-rules`,
      outsider.token,
      undefined,
      404,
      "project_not_found",
    );
    await expectError(
      app,
      "PATCH",
      `/api/projects/${target.id}/automations/transfer-rules/${created.id}`,
      owner.token,
      { targetColumnId: t2.id },
      404,
      "rule_not_found",
    );
    await expectError(
      app,
      "DELETE",
      `/api/projects/${project.id}/automations/transfer-rules/missing`,
      owner.token,
      undefined,
      404,
      "rule_not_found",
    );

    const workspaces = await apiJson<{ workspaces: WorkspaceDto[] }>(
      app,
      "GET",
      "/api/workspaces",
      owner.token,
    );
    const personal = workspaces.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeDefined();
    const personalProject = await createProject(app, owner.token, personal!.id, {
      name: "Personal",
      prefix: "PRN",
    });
    const personalTransferRules = await listTransferRules(app, owner.token, personalProject.id);
    expect(personalTransferRules).toEqual([]);
    await expectError(
      app,
      "GET",
      `/api/projects/${personalProject.id}/automations/transfer-rules`,
      member.token,
      undefined,
      404,
      "project_not_found",
    );

    await deleteColumn(app, owner.token, project.id, c2.id);
    const afterSourceDelete = await listTransferRules(app, managerUser.token, project.id);
    expect(afterSourceDelete).toHaveLength(1);
    expect(afterSourceDelete[0]?.sourceColumnIds).toEqual([c3.id]);

    await deleteColumn(app, owner.token, target.id, t1.id);
    expect(await listTransferRules(app, managerUser.token, project.id)).toEqual([]);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_source_columns WHERE rule_id = ?",
        created.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_field_values WHERE rule_id = ?",
        created.id,
      ),
    ).toBe(0);

    const second = await createTransferRule(app, managerUser.token, project.id, {
      sourceColumnIds: [c1.id],
      targetProjectId: target.id,
      targetColumnId: t2.id,
      addAssigneeIds: [member.id],
      removeAssigneeIds: [viewer.id],
      fieldValues: { [fSelect.id]: "todo", [fText.id]: "Keep" },
    });
    await deleteField(app, owner.token, fSelect.id);
    const afterFieldDelete = await listTransferRules(app, managerUser.token, project.id);
    expect(afterFieldDelete).toHaveLength(1);
    expect(afterFieldDelete[0]).toMatchObject({
      id: second.id,
      fieldValues: { [fText.id]: "Keep" },
    });
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_field_values WHERE rule_id = ?",
        second.id,
      ),
    ).toBe(1);

    const deleted = await apiJson<{ ok: boolean }>(
      app,
      "DELETE",
      `${base}/${second.id}`,
      managerUser.token,
    );
    expect(deleted).toEqual({ ok: true });
    expect(await listTransferRules(app, managerUser.token, project.id)).toEqual([]);
    expect(count(db, "SELECT COUNT(*) AS count FROM transfer_rules WHERE id = ?", second.id)).toBe(
      0,
    );
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_source_columns WHERE rule_id = ?",
        second.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_add_assignees WHERE rule_id = ?",
        second.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_remove_assignees WHERE rule_id = ?",
        second.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_field_values WHERE rule_id = ?",
        second.id,
      ),
    ).toBe(0);

    const capProject = await createProject(app, owner.token, team.id, {
      name: "Cap",
      prefix: "CAP",
    });
    const capColumn = await createColumn(app, owner.token, capProject.id, { name: "Cap" });
    const capDropColumn = await createColumn(app, owner.token, capProject.id, {
      name: "Cap drop",
    });
    const insertRule = db.prepare(
      "INSERT INTO transfer_rules " +
        "(id, workspace_id, project_id, target_project_id, target_column_id, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (let index = 0; index < 98; index += 1) {
      insertRule.run(
        `cap-${index}`,
        team.id,
        capProject.id,
        target.id,
        t2.id,
        "2026-04-01T00:00:00.000Z",
        "2026-04-01T00:00:00.000Z",
      );
    }
    db.prepare(
      "INSERT INTO on_drop_rules " +
        "(id, workspace_id, project_id, column_id, due_date, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "cap-drop-0",
      team.id,
      capProject.id,
      capDropColumn.id,
      "2026-05-01",
      "2026-04-01T00:00:00.000Z",
      "2026-04-01T00:00:00.000Z",
    );
    await createTransferRule(app, owner.token, capProject.id, {
      sourceColumnIds: [capColumn.id],
      targetProjectId: target.id,
      targetColumnId: t2.id,
    });
    await expectError(
      app,
      "POST",
      `/api/projects/${capProject.id}/automations/transfer-rules`,
      owner.token,
      {
        sourceColumnIds: [capColumn.id],
        targetProjectId: target.id,
        targetColumnId: t2.id,
      },
      400,
      "invalid_input",
    );
    await expectError(
      app,
      "POST",
      `/api/projects/${capProject.id}/automations/on-drop-rules`,
      owner.token,
      {
        columnId: capColumn.id,
        dueDate: "2026-05-01",
      },
      400,
      "invalid_input",
    );
  });
});

describe("on-drop automation rules", () => {
  it("supports CRUD, validation, permissions and cascades", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const managerUser = await register(app, "manager@example.com", "Manager");
    const ownOnlyUser = await register(app, "ownonly@example.com", "Own Only");
    const member = await register(app, "member@example.com", "Member");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const foreignOwner = await register(app, "foreign@example.com", "Foreign");
    const team = await createTeam(app, owner.token);
    for (const user of [managerUser, ownOnlyUser, member, viewer]) {
      await ensureWorkspaceMember(app, owner.token, team.id, user.id);
    }
    const foreignTeam = await createTeam(app, foreignOwner.token, "Foreign Team");
    const foreignField = await createField(app, foreignOwner.token, foreignTeam.id, {
      name: "Foreign",
      type: "text",
    });
    const project = await createProject(app, owner.token, team.id, {
      name: "Drops",
      prefix: "DRP",
    });
    const other = await createProject(app, owner.token, team.id, {
      name: "Other",
      prefix: "OTH",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      managerUser.id,
      roleByPreset(roles, "manager").id,
    );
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
      name: "Own automations",
      flags: { view_project: true, manage_automations: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, ownOnlyUser.id, ownOnlyRole.id);

    const c1 = await createColumn(app, owner.token, project.id, { name: "C1" });
    const c2 = await createColumn(app, owner.token, project.id, { name: "C2" });
    const c3 = await createColumn(app, owner.token, project.id, { name: "C3" });
    const c4 = await createColumn(app, owner.token, project.id, { name: "C4" });
    const c5 = await createColumn(app, owner.token, project.id, { name: "C5" });
    const otherColumn = await createColumn(app, owner.token, other.id, { name: "Other" });

    const fSelect = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "todo", label: "To do" },
        { id: "done", label: "Done" },
      ],
    });
    const fNumber = await createField(app, owner.token, team.id, {
      name: "Estimate",
      type: "number",
    });
    const fPerson = await createField(app, owner.token, team.id, { name: "Owner", type: "person" });
    const fUnenabled = await createField(app, owner.token, team.id, {
      name: "Disabled",
      type: "text",
    });
    const fArchived = await createField(app, owner.token, team.id, {
      name: "Archived",
      type: "text",
    });
    await putProjectFields(app, owner.token, project.id, [
      fSelect.id,
      fNumber.id,
      fPerson.id,
      fArchived.id,
    ]);
    await archiveField(app, owner.token, fArchived.id);

    const base = `/api/projects/${project.id}/automations/on-drop-rules`;
    const created = await createOnDropRule(app, managerUser.token, project.id, {
      columnId: c1.id,
      setColumnId: c2.id,
      dueDate: "2026-05-01",
      dueTime: "09:30",
      assigneeUserId: member.id,
      fieldValues: { [fSelect.id]: "todo", [fNumber.id]: 2 },
    });
    expect(created).toMatchObject({
      projectId: project.id,
      workspaceId: team.id,
      columnId: c1.id,
      setColumnId: c2.id,
      dueDate: "2026-05-01",
      dueTime: "09:30",
      assigneeUserId: member.id,
      fieldValues: { [fSelect.id]: "todo", [fNumber.id]: 2 },
    });
    expect(await listOnDropRules(app, viewer.token, project.id)).toHaveLength(1);
    await expectError(
      app,
      "POST",
      base,
      managerUser.token,
      { columnId: c1.id, setColumnId: c3.id },
      409,
      "rule_conflict",
    );

    await deleteColumn(app, owner.token, project.id, c2.id);
    const afterSetColumnDelete = await listOnDropRules(app, managerUser.token, project.id);
    expect(afterSetColumnDelete[0]).toMatchObject({
      id: created.id,
      setColumnId: null,
      dueDate: "2026-05-01",
      assigneeUserId: member.id,
    });

    const patched = await patchOnDropRule(app, managerUser.token, project.id, created.id, {
      setColumnId: c3.id,
      dueDate: null,
      dueTime: null,
      assigneeUserId: null,
      fieldValues: { [fPerson.id]: viewer.id },
    });
    expect(patched).toMatchObject({
      setColumnId: c3.id,
      dueDate: null,
      dueTime: null,
      assigneeUserId: null,
      fieldValues: { [fPerson.id]: viewer.id },
    });
    await expectError(
      app,
      "PATCH",
      `${base}/${created.id}`,
      managerUser.token,
      { setColumnId: null, fieldValues: {} },
      400,
      "invalid_input",
    );

    const second = await createOnDropRule(app, ownOnlyUser.token, project.id, {
      columnId: c3.id,
      assigneeUserId: viewer.id,
      fieldValues: { [fSelect.id]: "done" },
    });
    expect(second.assigneeUserId).toBe(viewer.id);
    await expectError(
      app,
      "PATCH",
      `${base}/${created.id}`,
      managerUser.token,
      { columnId: c3.id },
      409,
      "rule_conflict",
    );

    const invalidCreates: unknown[] = [
      { columnId: c1.id },
      { columnId: c1.id, dueTime: "10:00" },
      { columnId: c1.id, dueDate: "2026-02-30", dueTime: "10:00" },
      { columnId: c1.id, dueDate: "2026-05-01", dueTime: "25:00" },
      { columnId: c1.id, assigneeUserId: foreignOwner.id },
      { columnId: c1.id, setColumnId: otherColumn.id },
      { columnId: otherColumn.id, setColumnId: c1.id },
      { columnId: c1.id, fieldValues: { [fUnenabled.id]: "x" } },
      { columnId: c1.id, fieldValues: { [fArchived.id]: "x" } },
      { columnId: c1.id, fieldValues: { [foreignField.id]: "x" } },
      { columnId: c1.id, fieldValues: { [fSelect.id]: "bogus" } },
      { columnId: c1.id, fieldValues: { [fNumber.id]: "2" } },
      { columnId: c1.id, fieldValues: { [fPerson.id]: foreignOwner.id } },
      { columnId: c1.id, setColumnId: c1.id, extra: true },
    ];
    for (const invalid of invalidCreates) {
      await expectError(app, "POST", base, managerUser.token, invalid, 400, "invalid_input");
    }

    await expectError(
      app,
      "POST",
      base,
      member.token,
      { columnId: c4.id, setColumnId: c5.id },
      403,
      "forbidden",
    );
    await expectError(
      app,
      "PATCH",
      `${base}/${created.id}`,
      viewer.token,
      { setColumnId: c5.id },
      403,
      "forbidden",
    );
    await expectError(
      app,
      "DELETE",
      `${base}/${created.id}`,
      viewer.token,
      undefined,
      403,
      "forbidden",
    );
    await expectError(
      app,
      "GET",
      `/api/projects/${project.id}/automations/on-drop-rules`,
      outsider.token,
      undefined,
      404,
      "project_not_found",
    );
    await expectError(
      app,
      "PATCH",
      `/api/projects/${other.id}/automations/on-drop-rules/${created.id}`,
      owner.token,
      { setColumnId: otherColumn.id },
      404,
      "rule_not_found",
    );
    await expectError(
      app,
      "DELETE",
      `${base}/missing`,
      owner.token,
      undefined,
      404,
      "rule_not_found",
    );

    const workspaces = await apiJson<{ workspaces: WorkspaceDto[] }>(
      app,
      "GET",
      "/api/workspaces",
      owner.token,
    );
    const personal = workspaces.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeDefined();
    const personalProject = await createProject(app, owner.token, personal!.id, {
      name: "Personal",
      prefix: "PRN",
    });
    const personalOnDropRules = await listOnDropRules(app, owner.token, personalProject.id);
    expect(personalOnDropRules).toEqual([]);
    await expectError(
      app,
      "GET",
      `/api/projects/${personalProject.id}/automations/on-drop-rules`,
      member.token,
      undefined,
      404,
      "project_not_found",
    );

    await deleteField(app, owner.token, fSelect.id);
    const afterFieldDelete = await listOnDropRules(app, managerUser.token, project.id);
    expect(afterFieldDelete.find((rule) => rule.id === second.id)?.fieldValues).toEqual({});

    await deleteColumn(app, owner.token, project.id, c1.id);
    const afterDropDelete = await listOnDropRules(app, managerUser.token, project.id);
    expect(afterDropDelete.some((rule) => rule.id === created.id)).toBe(false);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM on_drop_rule_field_values WHERE rule_id = ?",
        created.id,
      ),
    ).toBe(0);

    await apiJson(app, "DELETE", `${base}/${second.id}`, managerUser.token);
    expect(await listOnDropRules(app, managerUser.token, project.id)).toEqual([]);
  });
});

describe("automation cascade cleanup", () => {
  it("removes settings, rules and runs when a project is deleted", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Delete me",
      prefix: "DEL",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    const sourceColumn = await createColumn(app, owner.token, project.id, { name: "Source" });
    const targetColumn = await createColumn(app, owner.token, target.id, { name: "Target" });
    const field = await createField(app, owner.token, team.id, { name: "Field", type: "text" });
    await putProjectFields(app, owner.token, project.id, [field.id]);
    await putProjectFields(app, owner.token, target.id, [field.id]);
    await putSettings(app, owner.token, project.id, {
      autoArchiveCompleted: true,
      onCreateDefaultFieldIds: [field.id],
    });
    const transferRule = await createTransferRule(app, owner.token, project.id, {
      sourceColumnIds: [sourceColumn.id],
      targetProjectId: target.id,
      targetColumnId: targetColumn.id,
      fieldValues: { [field.id]: "value" },
    });
    const onDropRule = await createOnDropRule(app, owner.token, project.id, {
      columnId: sourceColumn.id,
      fieldValues: { [field.id]: "value" },
    });
    db.prepare(
      "INSERT INTO automation_runs " +
        "(id, workspace_id, project_id, idempotency_key, rule_kind, status, result) " +
        "VALUES ('run-1', ?, ?, 'project-delete-key', 'board_settings', 'applied', '{}')",
    ).run(team.id, project.id);

    await apiJson(app, "DELETE", `/api/projects/${project.id}`, owner.token);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM board_automation_settings WHERE project_id = ?",
        project.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM board_automation_default_fields WHERE project_id = ?",
        project.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM board_automation_required_fields WHERE project_id = ?",
        project.id,
      ),
    ).toBe(0);
    expect(
      count(db, "SELECT COUNT(*) AS count FROM transfer_rules WHERE project_id = ?", project.id),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_source_columns WHERE rule_id = ?",
        transferRule.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_add_assignees WHERE rule_id = ?",
        transferRule.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_remove_assignees WHERE rule_id = ?",
        transferRule.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_field_values WHERE rule_id = ?",
        transferRule.id,
      ),
    ).toBe(0);
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE project_id = ?", project.id),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM on_drop_rule_field_values WHERE rule_id = ?",
        onDropRule.id,
      ),
    ).toBe(0);
    expect(
      count(db, "SELECT COUNT(*) AS count FROM automation_runs WHERE project_id = ?", project.id),
    ).toBe(0);
  });

  it("preserves retained default and required fields when PUT replaces board fields", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Fields",
      prefix: "FLD",
    });
    const kept = await createField(app, owner.token, team.id, { name: "Kept", type: "text" });
    const removed = await createField(app, owner.token, team.id, { name: "Removed", type: "text" });
    const added = await createField(app, owner.token, team.id, { name: "Added", type: "text" });
    await putProjectFields(app, owner.token, project.id, [kept.id, removed.id]);
    await putSettings(app, owner.token, project.id, {
      onCreateDefaultFieldIds: [kept.id, removed.id],
      onCreateRequiredFieldIds: [kept.id, removed.id],
    });

    await putProjectFields(app, owner.token, project.id, [kept.id, added.id]);
    const settings = await getSettings(app, owner.token, project.id);
    expect(settings.onCreateDefaultFieldIds).toEqual([kept.id]);
    expect(settings.onCreateRequiredFieldIds).toEqual([kept.id]);
  });

  it("cleans up rules that lose their last source column or action", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Cleanup",
      prefix: "CLN",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    const c1 = await createColumn(app, owner.token, project.id, { name: "C1" });
    const c2 = await createColumn(app, owner.token, project.id, { name: "C2" });
    const c3 = await createColumn(app, owner.token, project.id, { name: "C3" });
    const c4 = await createColumn(app, owner.token, project.id, { name: "C4" });
    const c5 = await createColumn(app, owner.token, project.id, { name: "C5" });
    const t1 = await createColumn(app, owner.token, target.id, { name: "T1" });
    const field = await createField(app, owner.token, team.id, { name: "Stage", type: "text" });
    const otherField = await createField(app, owner.token, team.id, { name: "Note", type: "text" });
    await putProjectFields(app, owner.token, project.id, [field.id, otherField.id]);

    const transferRule = await createTransferRule(app, owner.token, project.id, {
      sourceColumnIds: [c1.id],
      targetProjectId: target.id,
      targetColumnId: t1.id,
      addAssigneeIds: [member.id],
    });
    const patchedTransfer = await patchTransferRule(app, owner.token, project.id, transferRule.id, {
      sourceColumnIds: [c2.id],
    });
    expect(patchedTransfer.sourceColumnIds).toEqual([c2.id]);
    await deleteColumn(app, owner.token, project.id, c2.id);
    expect(await listTransferRules(app, owner.token, project.id)).toEqual([]);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_source_columns WHERE rule_id = ?",
        transferRule.id,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        "SELECT COUNT(*) AS count FROM transfer_rule_add_assignees WHERE rule_id = ?",
        transferRule.id,
      ),
    ).toBe(0);

    const dropSetOnly = await createOnDropRule(app, owner.token, project.id, {
      columnId: c1.id,
      setColumnId: c3.id,
    });
    await deleteColumn(app, owner.token, project.id, c3.id);
    expect(
      (await listOnDropRules(app, owner.token, project.id)).some(
        (rule) => rule.id === dropSetOnly.id,
      ),
    ).toBe(false);

    const dropFieldOnly = await createOnDropRule(app, owner.token, project.id, {
      columnId: c4.id,
      fieldValues: { [field.id]: "initial" },
    });
    const patchedDrop = await patchOnDropRule(app, owner.token, project.id, dropFieldOnly.id, {
      fieldValues: { [otherField.id]: "updated" },
    });
    expect(patchedDrop.fieldValues).toEqual({ [otherField.id]: "updated" });
    await deleteField(app, owner.token, otherField.id);
    expect(
      (await listOnDropRules(app, owner.token, project.id)).some(
        (rule) => rule.id === dropFieldOnly.id,
      ),
    ).toBe(false);

    const dropAssigneeOnly = await createOnDropRule(app, owner.token, project.id, {
      columnId: c5.id,
      assigneeUserId: member.id,
    });
    const dropWithFallback = await createOnDropRule(app, owner.token, project.id, {
      columnId: c1.id,
      assigneeUserId: member.id,
      dueDate: "2026-05-01",
    });
    await putSettings(app, owner.token, project.id, {
      onCreateAssigneeMode: "specific",
      onCreateAssigneeUserId: member.id,
    });
    await apiJson(app, "DELETE", `/api/workspaces/${team.id}/members/${member.id}`, owner.token);

    const settings = await getSettings(app, owner.token, project.id);
    expect(settings).toMatchObject({
      onCreateAssigneeMode: "none",
      onCreateAssigneeUserId: null,
    });
    const remainingDropRules = await listOnDropRules(app, owner.token, project.id);
    expect(remainingDropRules.map((rule) => rule.id)).toEqual([dropWithFallback.id]);
    expect(remainingDropRules[0]).toMatchObject({
      id: dropWithFallback.id,
      assigneeUserId: null,
      dueDate: "2026-05-01",
    });
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = ?", dropAssigneeOnly.id),
    ).toBe(0);
  });

  it("cleans up field references when a board field is disabled or archived", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const source = await createProject(app, owner.token, team.id, {
      name: "Source",
      prefix: "SRC",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    const s1 = await createColumn(app, owner.token, source.id, { name: "S1" });
    const s2 = await createColumn(app, owner.token, source.id, { name: "S2" });
    const s3 = await createColumn(app, owner.token, source.id, { name: "S3" });
    const s4 = await createColumn(app, owner.token, source.id, { name: "S4" });
    const t1 = await createColumn(app, owner.token, target.id, { name: "T1" });
    const t2 = await createColumn(app, owner.token, target.id, { name: "T2" });

    const fDisabled = await createField(app, owner.token, team.id, {
      name: "DisabledField",
      type: "text",
    });
    const fArchived = await createField(app, owner.token, team.id, {
      name: "ArchivedField",
      type: "text",
    });
    const fKept = await createField(app, owner.token, team.id, {
      name: "KeptField",
      type: "text",
    });

    await putProjectFields(app, owner.token, source.id, [fDisabled.id, fArchived.id, fKept.id]);
    await putProjectFields(app, owner.token, target.id, [fDisabled.id, fArchived.id, fKept.id]);

    await putSettings(app, owner.token, source.id, {
      onCreateDefaultFieldIds: [fDisabled.id, fArchived.id, fKept.id],
      onCreateRequiredFieldIds: [fDisabled.id, fArchived.id, fKept.id],
    });
    const transferRule = await createTransferRule(app, owner.token, source.id, {
      sourceColumnIds: [s1.id],
      targetProjectId: target.id,
      targetColumnId: t1.id,
      fieldValues: {
        [fDisabled.id]: "drop-on-disable",
        [fArchived.id]: "drop-on-archive",
        [fKept.id]: "keep",
      },
    });
    const dropDisableOnly = await createOnDropRule(app, owner.token, source.id, {
      columnId: s1.id,
      fieldValues: { [fDisabled.id]: "only-disabled" },
    });
    const dropKeepOnDisable = await createOnDropRule(app, owner.token, source.id, {
      columnId: s2.id,
      dueDate: "2026-05-01",
      fieldValues: { [fDisabled.id]: "bye", [fKept.id]: "stay" },
    });
    const dropArchiveOnly = await createOnDropRule(app, owner.token, source.id, {
      columnId: s3.id,
      fieldValues: { [fArchived.id]: "only-archived" },
    });
    const dropKeepOnArchive = await createOnDropRule(app, owner.token, source.id, {
      columnId: s4.id,
      dueDate: "2026-05-02",
      fieldValues: { [fArchived.id]: "bye", [fKept.id]: "stay" },
    });

    await putProjectFields(app, owner.token, source.id, [fArchived.id, fKept.id]);
    expect(await getSettings(app, owner.token, source.id)).toMatchObject({
      onCreateDefaultFieldIds: [fArchived.id, fKept.id],
      onCreateRequiredFieldIds: [fArchived.id, fKept.id],
    });
    expect((await listTransferRules(app, owner.token, source.id))[0]?.fieldValues).toEqual({
      [fDisabled.id]: "drop-on-disable",
      [fArchived.id]: "drop-on-archive",
      [fKept.id]: "keep",
    });
    const afterSourceDisable = await listOnDropRules(app, owner.token, source.id);
    expect(afterSourceDisable.some((rule) => rule.id === dropDisableOnly.id)).toBe(false);
    expect(
      afterSourceDisable.find((rule) => rule.id === dropKeepOnDisable.id)?.fieldValues,
    ).toEqual({ [fKept.id]: "stay" });
    expect(
      await patchOnDropRule(app, owner.token, source.id, dropKeepOnDisable.id, {
        dueDate: "2026-05-10",
      }),
    ).toMatchObject({
      id: dropKeepOnDisable.id,
      dueDate: "2026-05-10",
      fieldValues: { [fKept.id]: "stay" },
    });

    await putProjectFields(app, owner.token, target.id, [fArchived.id, fKept.id]);
    expect((await listTransferRules(app, owner.token, source.id))[0]?.fieldValues).toEqual({
      [fArchived.id]: "drop-on-archive",
      [fKept.id]: "keep",
    });
    expect(
      await patchTransferRule(app, owner.token, source.id, transferRule.id, {
        targetColumnId: t2.id,
      }),
    ).toMatchObject({
      id: transferRule.id,
      targetColumnId: t2.id,
      fieldValues: {
        [fArchived.id]: "drop-on-archive",
        [fKept.id]: "keep",
      },
    });

    await archiveField(app, owner.token, fArchived.id);
    expect(await getSettings(app, owner.token, source.id)).toMatchObject({
      onCreateDefaultFieldIds: [fKept.id],
      onCreateRequiredFieldIds: [fKept.id],
    });
    expect(
      await patchSettings(app, owner.token, source.id, { autoArchiveCompleted: true }),
    ).toMatchObject({
      autoArchiveCompleted: true,
      onCreateDefaultFieldIds: [fKept.id],
      onCreateRequiredFieldIds: [fKept.id],
    });
    expect((await listTransferRules(app, owner.token, source.id))[0]?.fieldValues).toEqual({
      [fKept.id]: "keep",
    });
    expect(
      await patchTransferRule(app, owner.token, source.id, transferRule.id, {
        sourceColumnIds: [s2.id],
      }),
    ).toMatchObject({
      id: transferRule.id,
      sourceColumnIds: [s2.id],
      fieldValues: { [fKept.id]: "keep" },
    });
    const afterArchive = await listOnDropRules(app, owner.token, source.id);
    expect(afterArchive.some((rule) => rule.id === dropArchiveOnly.id)).toBe(false);
    expect(afterArchive.find((rule) => rule.id === dropKeepOnArchive.id)?.fieldValues).toEqual({
      [fKept.id]: "stay",
    });
    expect(
      await patchOnDropRule(app, owner.token, source.id, dropKeepOnArchive.id, {
        dueDate: "2026-05-12",
      }),
    ).toMatchObject({
      id: dropKeepOnArchive.id,
      dueDate: "2026-05-12",
      fieldValues: { [fKept.id]: "stay" },
    });
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = ?", dropDisableOnly.id),
    ).toBe(0);
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = ?", dropArchiveOnly.id),
    ).toBe(0);
  });

  it("cleans up person field values when a workspace member is removed", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, member.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Source",
      prefix: "SRC",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    const c1 = await createColumn(app, owner.token, project.id, { name: "C1" });
    const c2 = await createColumn(app, owner.token, project.id, { name: "C2" });
    const t1 = await createColumn(app, owner.token, target.id, { name: "T1" });
    const fPerson = await createField(app, owner.token, team.id, { name: "Owner", type: "person" });
    const fText = await createField(app, owner.token, team.id, { name: "Note", type: "text" });
    await putProjectFields(app, owner.token, project.id, [fPerson.id, fText.id]);
    await putProjectFields(app, owner.token, target.id, [fPerson.id, fText.id]);

    const transferRule = await createTransferRule(app, owner.token, project.id, {
      sourceColumnIds: [c1.id],
      targetProjectId: target.id,
      targetColumnId: t1.id,
      fieldValues: { [fPerson.id]: member.id, [fText.id]: "keep" },
    });
    const dropPersonOnly = await createOnDropRule(app, owner.token, project.id, {
      columnId: c1.id,
      fieldValues: { [fPerson.id]: member.id },
    });
    const dropWithOther = await createOnDropRule(app, owner.token, project.id, {
      columnId: c2.id,
      fieldValues: { [fPerson.id]: member.id, [fText.id]: "stay" },
    });

    await apiJson(app, "DELETE", `/api/workspaces/${team.id}/members/${member.id}`, owner.token);

    expect(await getSettings(app, owner.token, project.id)).toBeDefined();
    expect((await listTransferRules(app, owner.token, project.id))[0]?.fieldValues).toEqual({
      [fText.id]: "keep",
    });
    const remainingDropRules = await listOnDropRules(app, owner.token, project.id);
    expect(remainingDropRules.map((rule) => rule.id)).toEqual([dropWithOther.id]);
    expect(remainingDropRules[0]?.fieldValues).toEqual({ [fText.id]: "stay" });
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = ?", dropPersonOnly.id),
    ).toBe(0);
    expect(
      await patchSettings(app, owner.token, project.id, { autoArchiveCompleted: true }),
    ).toMatchObject({ autoArchiveCompleted: true });
    expect(
      await patchTransferRule(app, owner.token, project.id, transferRule.id, {
        sourceColumnIds: [c2.id],
      }),
    ).toMatchObject({ id: transferRule.id, sourceColumnIds: [c2.id] });
  });

  it("cleans up automation field values when select options are removed", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Source",
      prefix: "SRC",
    });
    const target = await createProject(app, owner.token, team.id, {
      name: "Target",
      prefix: "TGT",
    });
    const c1 = await createColumn(app, owner.token, project.id, { name: "C1" });
    const c2 = await createColumn(app, owner.token, project.id, { name: "C2" });
    const c3 = await createColumn(app, owner.token, project.id, { name: "C3" });
    const t1 = await createColumn(app, owner.token, target.id, { name: "T1" });
    const t2 = await createColumn(app, owner.token, target.id, { name: "T2" });
    const fSelect = await createField(app, owner.token, team.id, {
      name: "Stage",
      type: "select",
      options: [
        { id: "keep", label: "Keep" },
        { id: "drop", label: "Drop" },
      ],
    });
    const fMulti = await createField(app, owner.token, team.id, {
      name: "Tags",
      type: "multi_select",
      options: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    });
    const fText = await createField(app, owner.token, team.id, { name: "Note", type: "text" });
    await putProjectFields(app, owner.token, project.id, [fSelect.id, fMulti.id, fText.id]);
    await putProjectFields(app, owner.token, target.id, [fSelect.id, fMulti.id, fText.id]);

    const transferRule = await createTransferRule(app, owner.token, project.id, {
      sourceColumnIds: [c1.id],
      targetProjectId: target.id,
      targetColumnId: t1.id,
      fieldValues: {
        [fSelect.id]: "drop",
        [fMulti.id]: ["a", "b"],
        [fText.id]: "keep",
      },
    });
    db.prepare(
      "UPDATE transfer_rule_field_values SET value = ? WHERE rule_id = ? AND field_id = ?",
    ).run(JSON.stringify(["a", "a", "b"]), transferRule.id, fMulti.id);
    const dropSelectOnly = await createOnDropRule(app, owner.token, project.id, {
      columnId: c1.id,
      fieldValues: { [fSelect.id]: "drop" },
    });
    const dropMultiOnly = await createOnDropRule(app, owner.token, project.id, {
      columnId: c2.id,
      fieldValues: { [fMulti.id]: ["b"] },
    });
    const dropMixed = await createOnDropRule(app, owner.token, project.id, {
      columnId: c3.id,
      fieldValues: {
        [fSelect.id]: "drop",
        [fMulti.id]: ["a", "b"],
        [fText.id]: "stay",
      },
    });

    await apiJson(app, "PATCH", `/api/fields/${fSelect.id}`, owner.token, {
      options: [{ id: "keep", label: "Keep" }],
    });
    await apiJson(app, "PATCH", `/api/fields/${fMulti.id}`, owner.token, {
      options: [{ id: "a", label: "A" }],
    });

    expect(await getSettings(app, owner.token, project.id)).toBeDefined();
    expect((await listTransferRules(app, owner.token, project.id))[0]?.fieldValues).toEqual({
      [fMulti.id]: ["a"],
      [fText.id]: "keep",
    });
    const remainingDropRules = await listOnDropRules(app, owner.token, project.id);
    expect(remainingDropRules.map((rule) => rule.id)).toEqual([dropMixed.id]);
    expect(remainingDropRules[0]?.fieldValues).toEqual({
      [fMulti.id]: ["a"],
      [fText.id]: "stay",
    });
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = ?", dropSelectOnly.id),
    ).toBe(0);
    expect(
      count(db, "SELECT COUNT(*) AS count FROM on_drop_rules WHERE id = ?", dropMultiOnly.id),
    ).toBe(0);
    expect(
      await patchSettings(app, owner.token, project.id, { autoArchiveCompleted: true }),
    ).toMatchObject({ autoArchiveCompleted: true });
    expect(
      await patchTransferRule(app, owner.token, project.id, transferRule.id, {
        targetColumnId: t2.id,
      }),
    ).toMatchObject({ id: transferRule.id, targetColumnId: t2.id });
  });
});
