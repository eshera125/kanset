import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  makeProjectPermissionFlags,
  PROJECT_PRESET_FLAGS,
  type GroupDto,
  type ProjectDto,
  type ProjectMemberDto,
  type ProjectPermissionsDto,
  type ProjectRoleDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import { resolveProjectPermissions } from "./permissions";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): { app: App; db: DatabaseSync; clock: { current: Date } } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-projects-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-01-01T00:00:00.000Z") };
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
  method: "POST" | "PATCH" | "DELETE",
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

const addWorkspaceMember = (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "member",
) => app.request(`/api/workspaces/${workspaceId}/members`, jsonRequest({ userId, role }, token));

const ensureWorkspaceMember = async (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "member",
): Promise<void> => {
  const response = await addWorkspaceMember(app, token, workspaceId, userId, role);
  expect(response.status).toBe(201);
};

const createGroup = async (
  app: App,
  token: string,
  workspaceId: string,
  name: string,
): Promise<GroupDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/groups`,
    jsonRequest({ name }, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { group: GroupDto }).group;
};

const addGroupMember = (
  app: App,
  token: string,
  workspaceId: string,
  groupId: string,
  userId: string,
) =>
  app.request(
    `/api/workspaces/${workspaceId}/groups/${groupId}/members`,
    jsonRequest({ userId }, token),
  );

const ensureGroupMember = async (
  app: App,
  token: string,
  workspaceId: string,
  groupId: string,
  userId: string,
): Promise<void> => {
  const response = await addGroupMember(app, token, workspaceId, groupId, userId);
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

const listProjects = async (
  app: App,
  token: string,
  workspaceId: string,
): Promise<ProjectDto[]> => {
  const response = await app.request(`/api/workspaces/${workspaceId}/projects`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { projects: ProjectDto[] }).projects;
};

const listRoles = async (app: App, token: string, projectId: string): Promise<ProjectRoleDto[]> => {
  const response = await app.request(`/api/projects/${projectId}/roles`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { roles: ProjectRoleDto[] }).roles;
};

const listMembers = async (
  app: App,
  token: string,
  projectId: string,
): Promise<ProjectMemberDto[]> => {
  const response = await app.request(`/api/projects/${projectId}/members`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { members: ProjectMemberDto[] }).members;
};

const getPermissions = async (
  app: App,
  token: string,
  projectId: string,
): Promise<ProjectPermissionsDto> => {
  const response = await app.request(`/api/projects/${projectId}/permissions`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { permissions: ProjectPermissionsDto }).permissions;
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

const memberByUser = (members: ProjectMemberDto[], userId: string): ProjectMemberDto => {
  const member = members.find((item) => item.userId === userId);
  if (!member) {
    throw new Error(`missing project member for user ${userId}`);
  }
  return member;
};

describe("project CRUD, privacy and access visibility", () => {
  it("creates private projects with built-in presets and a manager creator", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);

    const createdResponse = await app.request(
      `/api/workspaces/${team.id}/projects`,
      jsonRequest(
        {
          name: "  Roadmap  ",
          prefix: "kan",
          color: "#112233",
          icon: "kanban",
          description: "  Product roadmap  ",
          background: "wall-1",
          boardSettings: { defaultGroupField: "priority", doneColumnId: "done-col" },
        },
        creator.token,
      ),
    );
    expect(createdResponse.status).toBe(201);
    const project = ((await createdResponse.json()) as { project: ProjectDto }).project;
    expect(project).toMatchObject({
      workspaceId: team.id,
      name: "Roadmap",
      prefix: "KAN",
      color: "#112233",
      icon: "kanban",
      description: "Product roadmap",
      background: "wall-1",
      archivedAt: null,
      boardSettings: { defaultGroupField: "priority", doneColumnId: "done-col" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const roles = await listRoles(app, creator.token, project.id);
    expect(roles).toHaveLength(3);
    expect(roles.map((role) => role.preset)).toEqual(["manager", "member", "viewer"]);
    for (const role of roles) {
      expect(role.builtin).toBe(true);
      expect(role.ownOnly).toBe(false);
      expect(role.visibility).toBe("all_tasks");
      if (role.preset === null) {
        throw new Error("expected preset role");
      }
      expect(role.flags).toEqual(PROJECT_PRESET_FLAGS[role.preset]);
    }

    const members = await listMembers(app, creator.token, project.id);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      workspaceId: team.id,
      projectId: project.id,
      userId: creator.id,
      groupId: null,
      rolePreset: "manager",
    });

    const permissions = await getPermissions(app, creator.token, project.id);
    expect(permissions).toMatchObject({
      projectId: project.id,
      workspaceId: team.id,
      userId: creator.id,
      workspaceRole: "member",
      workspaceAdmin: false,
      ownOnly: false,
    });
    expect(permissions.projectFlags).toEqual(PROJECT_PRESET_FLAGS.manager);
    expect(permissions.taskFlags.assigned).toEqual(PROJECT_PRESET_FLAGS.manager);
    expect(permissions.taskFlags.unassigned).toEqual(PROJECT_PRESET_FLAGS.manager);

    const stored = db
      .prepare("SELECT COUNT(*) AS count FROM project_roles WHERE project_id = ?")
      .get(project.id) as { count: number } | undefined;
    expect(Number(stored?.count)).toBe(3);

    const duplicatePrefix = await app.request(
      `/api/workspaces/${team.id}/projects`,
      jsonRequest({ name: "Other", prefix: "kan" }, creator.token),
    );
    expect(duplicatePrefix.status).toBe(409);
    expect(await duplicatePrefix.json()).toEqual({ error: "prefix_taken" });

    const autoPrefixResponse = await app.request(
      `/api/workspaces/${team.id}/projects`,
      jsonRequest({ name: "Ops Board" }, owner.token),
    );
    expect(autoPrefixResponse.status).toBe(201);
    const autoProject = ((await autoPrefixResponse.json()) as { project: ProjectDto }).project;
    expect(autoProject.prefix).toMatch(/^[A-Z][A-Z0-9]{0,9}$/);
    expect(autoProject.boardSettings).toEqual({ defaultGroupField: "status", doneColumnId: null });

    const invalidPrefix = await app.request(
      `/api/workspaces/${team.id}/projects`,
      jsonRequest({ name: "Bad", prefix: "1-BAD" }, owner.token),
    );
    expect(invalidPrefix.status).toBe(400);
    expect(await invalidPrefix.json()).toEqual({ error: "invalid_input" });

    const emptyName = await app.request(
      `/api/workspaces/${team.id}/projects`,
      jsonRequest({ name: "   ", prefix: "OK" }, owner.token),
    );
    expect(emptyName.status).toBe(400);

    const outsider = await register(app, "outsider@example.com", "Outsider");
    const outsiderList = await app.request(`/api/workspaces/${team.id}/projects`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(403);
    const outsiderCreate = await app.request(
      `/api/workspaces/${team.id}/projects`,
      jsonRequest({ name: "Hijack", prefix: "HJK" }, outsider.token),
    );
    expect(outsiderCreate.status).toBe(403);

    const missingWorkspace = await app.request("/api/workspaces/missing/projects", {
      headers: authHeaders(owner.token),
    });
    expect(missingWorkspace.status).toBe(404);
    expect(await missingWorkspace.json()).toEqual({ error: "workspace_not_found" });

    const unauthenticated = await app.request(`/api/workspaces/${team.id}/projects`);
    expect(unauthenticated.status).toBe(401);
  });

  it("keeps private projects hidden and reveals them only to direct or group members and workspace admins", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const creator = await register(app, "creator@example.com", "Creator");
    const direct = await register(app, "direct@example.com", "Direct");
    const grouped = await register(app, "grouped@example.com", "Grouped");
    const hidden = await register(app, "hidden@example.com", "Hidden");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, direct.id);
    await ensureWorkspaceMember(app, owner.token, team.id, grouped.id);
    await ensureWorkspaceMember(app, owner.token, team.id, hidden.id);

    const project = await createProject(app, creator.token, team.id, {
      name: "Private",
      prefix: "PRV",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const viewerRole = roleByPreset(roles, "viewer");
    const memberRole = roleByPreset(roles, "member");
    const group = await createGroup(app, owner.token, team.id, "Design");
    await ensureGroupMember(app, owner.token, team.id, group.id, grouped.id);

    expect(await listProjects(app, hidden.token, team.id)).toEqual([]);
    const hiddenGet = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(hidden.token),
    });
    expect(hiddenGet.status).toBe(404);
    expect(await hiddenGet.json()).toEqual({ error: "project_not_found" });
    const hiddenPermissions = await app.request(`/api/projects/${project.id}/permissions`, {
      headers: authHeaders(hidden.token),
    });
    expect(hiddenPermissions.status).toBe(404);

    for (const token of [owner.token, admin.token]) {
      expect((await listProjects(app, token, team.id)).map((item) => item.id)).toEqual([
        project.id,
      ]);
      const fetched = await app.request(`/api/projects/${project.id}`, {
        headers: authHeaders(token),
      });
      expect(fetched.status).toBe(200);
      const permissions = await getPermissions(app, token, project.id);
      expect(permissions.workspaceAdmin).toBe(true);
      expect(permissions.taskFlags.unassigned).toEqual(PROJECT_PRESET_FLAGS.manager);
    }

    const outsiderList = await app.request(`/api/workspaces/${team.id}/projects`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(403);
    const outsiderGet = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderGet.status).toBe(404);

    const addDirect = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: direct.id, roleId: memberRole.id }, creator.token),
    );
    expect(addDirect.status).toBe(201);
    expect((await listProjects(app, direct.token, team.id)).map((item) => item.id)).toEqual([
      project.id,
    ]);
    expect(
      (
        await app.request(`/api/projects/${project.id}`, {
          headers: authHeaders(direct.token),
        })
      ).status,
    ).toBe(200);

    const addGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: group.id, roleId: viewerRole.id }, creator.token),
    );
    expect(addGroup.status).toBe(201);
    expect((await listProjects(app, grouped.token, team.id)).map((item) => item.id)).toEqual([
      project.id,
    ]);
    const groupedPermissions = await getPermissions(app, grouped.token, project.id);
    expect(groupedPermissions.roles).toContainEqual(
      expect.objectContaining({ preset: "viewer", source: "group", groupId: group.id }),
    );
    expect(groupedPermissions.projectFlags).toEqual(PROJECT_PRESET_FLAGS.viewer);

    const groupedUpdate = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", grouped.token, { name: "Nope" }),
    );
    expect(groupedUpdate.status).toBe(403);
    expect(await listProjects(app, hidden.token, team.id)).toEqual([]);

    const removeGroupMember = await app.request(
      `/api/workspaces/${team.id}/groups/${group.id}/members/${grouped.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeGroupMember.status).toBe(200);
    expect(await listProjects(app, grouped.token, team.id)).toEqual([]);
    const groupedAfterRemoval = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(grouped.token),
    });
    expect(groupedAfterRemoval.status).toBe(404);
  });

  it("updates metadata and board settings, archives/restores and deletes with cascades", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const viewerUser = await register(app, "viewer@example.com", "Viewer");
    const hiddenUser = await register(app, "hidden@example.com", "Hidden");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, viewerUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, hiddenUser.id);

    const project = await createProject(app, creator.token, team.id, {
      name: "Board",
      prefix: "BRD",
    });
    const otherProject = await createProject(app, creator.token, team.id, {
      name: "Other",
      prefix: "OTH",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const viewerRole = roleByPreset(roles, "viewer");
    const addViewer = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: viewerUser.id, roleId: viewerRole.id }, creator.token),
    );
    expect(addViewer.status).toBe(201);

    const hiddenUpdate = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", hiddenUser.token, { name: "Hidden" }),
    );
    expect(hiddenUpdate.status).toBe(404);

    clock.current = new Date("2026-01-02T00:00:00.000Z");
    const updatedResponse = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, {
        name: "Board v2",
        prefix: "brd2",
        color: null,
        icon: null,
        description: "Updated",
        background: "wall-2",
        boardSettings: { defaultGroupField: "assignee", doneColumnId: "col-done" },
      }),
    );
    expect(updatedResponse.status).toBe(200);
    const updated = ((await updatedResponse.json()) as { project: ProjectDto }).project;
    expect(updated).toMatchObject({
      name: "Board v2",
      prefix: "BRD2",
      color: null,
      icon: null,
      description: "Updated",
      background: "wall-2",
      boardSettings: { defaultGroupField: "assignee", doneColumnId: "col-done" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });

    const viewerUpdate = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", viewerUser.token, { name: "Nope" }),
    );
    expect(viewerUpdate.status).toBe(403);

    const conflictUpdate = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, { prefix: "oth" }),
    );
    expect(conflictUpdate.status).toBe(409);
    expect(await conflictUpdate.json()).toEqual({ error: "prefix_taken" });

    const partialBoard = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, { boardSettings: { doneColumnId: null } }),
    );
    expect(partialBoard.status).toBe(200);
    expect(await partialBoard.json()).toMatchObject({
      project: { boardSettings: { defaultGroupField: "assignee", doneColumnId: null } },
    });

    clock.current = new Date("2026-01-03T00:00:00.000Z");
    const archivedResponse = await app.request(
      `/api/projects/${project.id}/archive`,
      methodRequest("POST", creator.token),
    );
    expect(archivedResponse.status).toBe(200);
    expect(await archivedResponse.json()).toMatchObject({
      project: { archivedAt: "2026-01-03T00:00:00.000Z" },
    });

    const viewerArchive = await app.request(
      `/api/projects/${project.id}/archive`,
      methodRequest("POST", viewerUser.token),
    );
    expect(viewerArchive.status).toBe(403);
    const hiddenArchive = await app.request(
      `/api/projects/${project.id}/archive`,
      methodRequest("POST", hiddenUser.token),
    );
    expect(hiddenArchive.status).toBe(404);

    const restoredResponse = await app.request(
      `/api/projects/${project.id}/restore`,
      methodRequest("POST", creator.token),
    );
    expect(restoredResponse.status).toBe(200);
    expect(await restoredResponse.json()).toMatchObject({ project: { archivedAt: null } });

    const patchArchived = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, { archived: true }),
    );
    expect(patchArchived.status).toBe(200);
    expect(await patchArchived.json()).toMatchObject({
      project: { archivedAt: "2026-01-03T00:00:00.000Z" },
    });
    const patchRestored = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", creator.token, { archived: false }),
    );
    expect(patchRestored.status).toBe(200);
    expect(await patchRestored.json()).toMatchObject({ project: { archivedAt: null } });

    const viewerDelete = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("DELETE", viewerUser.token),
    );
    expect(viewerDelete.status).toBe(403);

    const deleted = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    const afterDelete = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(creator.token),
    });
    expect(afterDelete.status).toBe(404);

    const memberCount = db
      .prepare("SELECT COUNT(*) AS count FROM project_members WHERE project_id = ?")
      .get(project.id) as { count: number } | undefined;
    const roleCount = db
      .prepare("SELECT COUNT(*) AS count FROM project_roles WHERE project_id = ?")
      .get(project.id) as { count: number } | undefined;
    expect(Number(memberCount?.count)).toBe(0);
    expect(Number(roleCount?.count)).toBe(0);

    const ownerDelete = await app.request(
      `/api/projects/${otherProject.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(ownerDelete.status).toBe(200);
    const unauthenticated = await app.request(
      `/api/projects/${otherProject.id}`,
      methodRequest("DELETE"),
    );
    expect(unauthenticated.status).toBe(401);
  });
});

describe("project roles", () => {
  it("keeps built-in presets immutable and manages custom roles", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const target = await register(app, "target@example.com", "Target");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, target.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Roles",
      prefix: "ROL",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const managerRole = roleByPreset(roles, "manager");
    const memberRole = roleByPreset(roles, "member");
    const viewerRole = roleByPreset(roles, "viewer");

    const presetPatch = await app.request(
      `/api/projects/${project.id}/roles/${managerRole.id}`,
      methodRequest("PATCH", creator.token, { name: "Boss" }),
    );
    expect(presetPatch.status).toBe(403);
    expect(await presetPatch.json()).toEqual({ error: "role_immutable" });
    const presetDelete = await app.request(
      `/api/projects/${project.id}/roles/${memberRole.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(presetDelete.status).toBe(403);
    expect(await presetDelete.json()).toEqual({ error: "role_immutable" });

    const customRole = await createRole(app, creator.token, project.id, {
      name: "Own Editor",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    expect(customRole).toMatchObject({
      name: "Own Editor",
      preset: null,
      builtin: false,
      ownOnly: true,
      visibility: "own_tasks",
      flags: {
        view_project: true,
        edit_tasks: true,
        manage_board: false,
        manage_fields: false,
        manage_automations: false,
        manage_members: false,
        comment: false,
      },
    });

    const visibilityRole = await createRole(app, creator.token, project.id, {
      name: "All Viewer",
      flags: { view_project: true },
      visibility: "all_tasks",
    });
    expect(visibilityRole.ownOnly).toBe(false);
    expect(visibilityRole.visibility).toBe("all_tasks");

    const unknownFlag = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "Bad", flags: { unknown_flag: true } }, creator.token),
    );
    expect(unknownFlag.status).toBe(400);
    const badFlagType = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "Bad", flags: { view_project: "yes" } }, creator.token),
    );
    expect(badFlagType.status).toBe(400);
    const emptyRoleName = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "   " }, creator.token),
    );
    expect(emptyRoleName.status).toBe(400);
    const conflictingVisibility = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "Conflict", ownOnly: true, visibility: "all_tasks" }, creator.token),
    );
    expect(conflictingVisibility.status).toBe(400);
    const duplicateName = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "own editor" }, creator.token),
    );
    expect(duplicateName.status).toBe(409);
    expect(await duplicateName.json()).toEqual({ error: "role_name_taken" });
    const presetNameConflict = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "Manager" }, creator.token),
    );
    expect(presetNameConflict.status).toBe(409);

    const patchedRole = await app.request(
      `/api/projects/${project.id}/roles/${customRole.id}`,
      methodRequest("PATCH", creator.token, {
        name: "Editor",
        flags: { view_project: false, comment: true },
        visibility: "own_tasks",
      }),
    );
    expect(patchedRole.status).toBe(200);
    expect(await patchedRole.json()).toMatchObject({
      role: {
        id: customRole.id,
        name: "Editor",
        ownOnly: true,
        visibility: "own_tasks",
        flags: {
          view_project: false,
          edit_tasks: true,
          comment: true,
          manage_board: false,
        },
      },
    });
    const missingRolePatch = await app.request(
      `/api/projects/${project.id}/roles/missing`,
      methodRequest("PATCH", creator.token, { name: "Nope" }),
    );
    expect(missingRolePatch.status).toBe(404);
    expect(await missingRolePatch.json()).toEqual({ error: "role_not_found" });

    const addWithCustom = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: customRole.id }, creator.token),
    );
    expect(addWithCustom.status).toBe(201);
    const roleInUseDelete = await app.request(
      `/api/projects/${project.id}/roles/${customRole.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(roleInUseDelete.status).toBe(409);
    expect(await roleInUseDelete.json()).toEqual({ error: "role_in_use" });

    const members = await listMembers(app, creator.token, project.id);
    const targetMember = memberByUser(members, target.id);
    const reassign = await app.request(
      `/api/projects/${project.id}/members/${targetMember.id}`,
      methodRequest("PATCH", creator.token, { roleId: viewerRole.id }),
    );
    expect(reassign.status).toBe(200);
    const customDelete = await app.request(
      `/api/projects/${project.id}/roles/${customRole.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(customDelete.status).toBe(200);
    expect(await customDelete.json()).toEqual({ ok: true });
    const rolesAfterDelete = await listRoles(app, creator.token, project.id);
    expect(rolesAfterDelete.map((role) => role.id)).not.toContain(customRole.id);

    const missingRoleDelete = await app.request(
      `/api/projects/${project.id}/roles/missing`,
      methodRequest("DELETE", creator.token),
    );
    expect(missingRoleDelete.status).toBe(404);
  });

  it("enforces manage_board and manage_members action flags on custom roles", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const boardAdmin = await register(app, "board@example.com", "Board Admin");
    const memberAdmin = await register(app, "members@example.com", "Member Admin");
    const target = await register(app, "target@example.com", "Target");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, boardAdmin.id);
    await ensureWorkspaceMember(app, owner.token, team.id, memberAdmin.id);
    await ensureWorkspaceMember(app, owner.token, team.id, target.id);
    const project = await createProject(app, creator.token, team.id, {
      name: "Flags",
      prefix: "FLG",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const viewerRole = roleByPreset(roles, "viewer");
    const boardRole = await createRole(app, creator.token, project.id, {
      name: "Board Admin",
      flags: { view_project: true, manage_board: true },
    });
    const membersRole = await createRole(app, creator.token, project.id, {
      name: "Member Admin",
      flags: { view_project: true, manage_members: true },
    });
    const addBoard = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: boardAdmin.id, roleId: boardRole.id }, creator.token),
    );
    const addMembersAdmin = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: memberAdmin.id, roleId: membersRole.id }, creator.token),
    );
    expect(addBoard.status).toBe(201);
    expect(addMembersAdmin.status).toBe(201);

    const boardUpdate = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", boardAdmin.token, { name: "Board Renamed" }),
    );
    expect(boardUpdate.status).toBe(200);
    const boardCreateRole = await app.request(
      `/api/projects/${project.id}/roles`,
      jsonRequest({ name: "Nope" }, boardAdmin.token),
    );
    expect(boardCreateRole.status).toBe(403);
    const boardAddMember = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: viewerRole.id }, boardAdmin.token),
    );
    expect(boardAddMember.status).toBe(403);
    const boardDelete = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("DELETE", boardAdmin.token),
    );
    expect(boardDelete.status).toBe(403);

    const memberCreateRole = await createRole(app, memberAdmin.token, project.id, {
      name: "Member Created",
      flags: { view_project: true },
    });
    expect(memberCreateRole.builtin).toBe(false);
    const memberAddMember = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: viewerRole.id }, memberAdmin.token),
    );
    expect(memberAddMember.status).toBe(201);
    const memberUpdateRole = await app.request(
      `/api/projects/${project.id}/roles/${memberCreateRole.id}`,
      methodRequest("PATCH", memberAdmin.token, { name: "Member Renamed" }),
    );
    expect(memberUpdateRole.status).toBe(200);
    const memberProjectUpdate = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", memberAdmin.token, { name: "Nope" }),
    );
    expect(memberProjectUpdate.status).toBe(403);
  });
});

describe("project members and groups", () => {
  it("adds, updates and removes user and group memberships with validation", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const target = await register(app, "target@example.com", "Target");
    const hidden = await register(app, "hidden@example.com", "Hidden");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, target.id);
    await ensureWorkspaceMember(app, owner.token, team.id, hidden.id);
    const group = await createGroup(app, owner.token, team.id, "Design");
    const otherTeam = await createTeam(app, owner.token, "Other Team");
    const otherGroup = await createGroup(app, owner.token, otherTeam.id, "Other Group");

    const project = await createProject(app, creator.token, team.id, {
      name: "Members",
      prefix: "MEM",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const memberRole = roleByPreset(roles, "member");
    const viewerRole = roleByPreset(roles, "viewer");

    const addUser = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: viewerRole.id }, creator.token),
    );
    expect(addUser.status).toBe(201);
    expect(await addUser.json()).toMatchObject({
      member: {
        workspaceId: team.id,
        projectId: project.id,
        userId: target.id,
        groupId: null,
        roleId: viewerRole.id,
        roleName: "viewer",
        rolePreset: "viewer",
      },
    });

    const duplicateUser = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: memberRole.id }, creator.token),
    );
    expect(duplicateUser.status).toBe(409);
    expect(await duplicateUser.json()).toEqual({ error: "project_member_exists" });

    const addGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: group.id, roleId: memberRole.id }, creator.token),
    );
    expect(addGroup.status).toBe(201);
    expect(await addGroup.json()).toMatchObject({
      member: {
        userId: null,
        groupId: group.id,
        roleId: memberRole.id,
        roleName: "member",
        rolePreset: "member",
      },
    });
    const duplicateGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: group.id, roleId: viewerRole.id }, creator.token),
    );
    expect(duplicateGroup.status).toBe(409);

    const bothParticipants = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, groupId: group.id, roleId: viewerRole.id }, creator.token),
    );
    expect(bothParticipants.status).toBe(400);
    const noParticipant = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ roleId: viewerRole.id }, creator.token),
    );
    expect(noParticipant.status).toBe(400);
    const missingRoleId = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: hidden.id }, creator.token),
    );
    expect(missingRoleId.status).toBe(400);
    const unknownRole = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: hidden.id, roleId: "missing" }, creator.token),
    );
    expect(unknownRole.status).toBe(404);
    expect(await unknownRole.json()).toEqual({ error: "role_not_found" });
    const nonWorkspaceUser = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: outsider.id, roleId: viewerRole.id }, creator.token),
    );
    expect(nonWorkspaceUser.status).toBe(404);
    expect(await nonWorkspaceUser.json()).toEqual({ error: "member_not_found" });
    const missingGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: "missing", roleId: viewerRole.id }, creator.token),
    );
    expect(missingGroup.status).toBe(404);
    expect(await missingGroup.json()).toEqual({ error: "group_not_found" });
    const crossWorkspaceGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: otherGroup.id, roleId: viewerRole.id }, creator.token),
    );
    expect(crossWorkspaceGroup.status).toBe(404);
    expect(await crossWorkspaceGroup.json()).toEqual({ error: "group_not_found" });

    const viewerAdd = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: hidden.id, roleId: viewerRole.id }, target.token),
    );
    expect(viewerAdd.status).toBe(403);
    const hiddenAdd = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: hidden.id, roleId: viewerRole.id }, hidden.token),
    );
    expect(hiddenAdd.status).toBe(404);

    let members = await listMembers(app, creator.token, project.id);
    const targetMember = memberByUser(members, target.id);
    const updateRole = await app.request(
      `/api/projects/${project.id}/members/${targetMember.id}`,
      methodRequest("PATCH", creator.token, { roleId: memberRole.id }),
    );
    expect(updateRole.status).toBe(200);
    expect(await updateRole.json()).toMatchObject({
      member: { id: targetMember.id, roleId: memberRole.id, rolePreset: "member" },
    });
    const sameRole = await app.request(
      `/api/projects/${project.id}/members/${targetMember.id}`,
      methodRequest("PATCH", creator.token, { roleId: memberRole.id }),
    );
    expect(sameRole.status).toBe(200);
    const updateMissingMember = await app.request(
      `/api/projects/${project.id}/members/missing`,
      methodRequest("PATCH", creator.token, { roleId: memberRole.id }),
    );
    expect(updateMissingMember.status).toBe(404);
    expect(await updateMissingMember.json()).toEqual({ error: "project_member_not_found" });
    const updateMissingRole = await app.request(
      `/api/projects/${project.id}/members/${targetMember.id}`,
      methodRequest("PATCH", creator.token, { roleId: "missing" }),
    );
    expect(updateMissingRole.status).toBe(404);
    expect(await updateMissingRole.json()).toEqual({ error: "role_not_found" });

    const deleteMissingMember = await app.request(
      `/api/projects/${project.id}/members/missing`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleteMissingMember.status).toBe(404);
    const deleteTarget = await app.request(
      `/api/projects/${project.id}/members/${targetMember.id}`,
      methodRequest("DELETE", creator.token),
    );
    expect(deleteTarget.status).toBe(200);
    members = await listMembers(app, creator.token, project.id);
    expect(members.map((member) => member.userId)).not.toContain(target.id);

    const deleteGroup = await app.request(
      `/api/workspaces/${team.id}/groups/${group.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteGroup.status).toBe(200);
    members = await listMembers(app, creator.token, project.id);
    expect(members.map((member) => member.groupId)).not.toContain(group.id);

    const reAddUser = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: viewerRole.id }, creator.token),
    );
    expect(reAddUser.status).toBe(201);
    const removeWorkspaceMember = await app.request(
      `/api/workspaces/${team.id}/members/${target.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeWorkspaceMember.status).toBe(200);
    members = await listMembers(app, creator.token, project.id);
    expect(members.map((member) => member.userId)).not.toContain(target.id);

    const unauthenticated = await app.request(`/api/projects/${project.id}/members`);
    expect(unauthenticated.status).toBe(401);
  });

  it("prevents removing or demoting the last manager membership", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const second = await register(app, "second@example.com", "Second");
    const third = await register(app, "third@example.com", "Third");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, second.id);
    await ensureWorkspaceMember(app, owner.token, team.id, third.id);
    const group = await createGroup(app, owner.token, team.id, "Managers");

    const project = await createProject(app, creator.token, team.id, {
      name: "Guarded",
      prefix: "GRD",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const managerRole = roleByPreset(roles, "manager");
    const memberRole = roleByPreset(roles, "member");
    let members = await listMembers(app, owner.token, project.id);
    const creatorMember = memberByUser(members, creator.id);

    const demoteLast = await app.request(
      `/api/projects/${project.id}/members/${creatorMember.id}`,
      methodRequest("PATCH", owner.token, { roleId: memberRole.id }),
    );
    expect(demoteLast.status).toBe(409);
    expect(await demoteLast.json()).toEqual({ error: "last_manager" });
    const removeLast = await app.request(
      `/api/projects/${project.id}/members/${creatorMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeLast.status).toBe(409);
    expect(await removeLast.json()).toEqual({ error: "last_manager" });

    const addSecondManager = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: second.id, roleId: managerRole.id }, owner.token),
    );
    expect(addSecondManager.status).toBe(201);
    const demoteCreator = await app.request(
      `/api/projects/${project.id}/members/${creatorMember.id}`,
      methodRequest("PATCH", owner.token, { roleId: memberRole.id }),
    );
    expect(demoteCreator.status).toBe(200);

    members = await listMembers(app, owner.token, project.id);
    const secondMember = memberByUser(members, second.id);
    const demoteSecond = await app.request(
      `/api/projects/${project.id}/members/${secondMember.id}`,
      methodRequest("PATCH", owner.token, { roleId: memberRole.id }),
    );
    expect(demoteSecond.status).toBe(409);
    const removeSecond = await app.request(
      `/api/projects/${project.id}/members/${secondMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeSecond.status).toBe(409);

    const creatorCannotManage = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: third.id, roleId: memberRole.id }, creator.token),
    );
    expect(creatorCannotManage.status).toBe(403);

    const removeCreatorMember = await app.request(
      `/api/projects/${project.id}/members/${creatorMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeCreatorMember.status).toBe(200);
    const addThirdManager = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: third.id, roleId: managerRole.id }, owner.token),
    );
    expect(addThirdManager.status).toBe(201);
    const removeSecondWithReplacement = await app.request(
      `/api/projects/${project.id}/members/${secondMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeSecondWithReplacement.status).toBe(200);

    members = await listMembers(app, owner.token, project.id);
    const thirdMember = memberByUser(members, third.id);
    const removeThirdLast = await app.request(
      `/api/projects/${project.id}/members/${thirdMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeThirdLast.status).toBe(409);

    const addGroupManager = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: group.id, roleId: managerRole.id }, owner.token),
    );
    expect(addGroupManager.status).toBe(201);
    const removeThirdWithEmptyGroup = await app.request(
      `/api/projects/${project.id}/members/${thirdMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeThirdWithEmptyGroup.status).toBe(409);
    expect(await removeThirdWithEmptyGroup.json()).toEqual({ error: "last_manager" });
    const demoteThirdWithEmptyGroup = await app.request(
      `/api/projects/${project.id}/members/${thirdMember.id}`,
      methodRequest("PATCH", owner.token, { roleId: memberRole.id }),
    );
    expect(demoteThirdWithEmptyGroup.status).toBe(409);
    expect(await demoteThirdWithEmptyGroup.json()).toEqual({ error: "last_manager" });

    await ensureGroupMember(app, owner.token, team.id, group.id, second.id);
    const removeThirdWithGroup = await app.request(
      `/api/projects/${project.id}/members/${thirdMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeThirdWithGroup.status).toBe(200);
    members = await listMembers(app, owner.token, project.id);
    const groupMember = members.find((member) => member.groupId === group.id);
    if (!groupMember) {
      throw new Error("missing group project member");
    }
    const demoteGroupLast = await app.request(
      `/api/projects/${project.id}/members/${groupMember.id}`,
      methodRequest("PATCH", owner.token, { roleId: memberRole.id }),
    );
    expect(demoteGroupLast.status).toBe(409);
    const removeGroupLast = await app.request(
      `/api/projects/${project.id}/members/${groupMember.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeGroupLast.status).toBe(409);

    const deleteGroupLast = await app.request(
      `/api/workspaces/${team.id}/groups/${group.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteGroupLast.status).toBe(409);
    expect(await deleteGroupLast.json()).toEqual({ error: "last_manager" });
    const removeLastGroupUser = await app.request(
      `/api/workspaces/${team.id}/groups/${group.id}/members/${second.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeLastGroupUser.status).toBe(409);
    expect(await removeLastGroupUser.json()).toEqual({ error: "last_manager" });
    const removeLastWorkspaceManager = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeLastWorkspaceManager.status).toBe(409);
    expect(await removeLastWorkspaceManager.json()).toEqual({ error: "last_manager" });

    const reAddSecondDirect = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: second.id, roleId: managerRole.id }, owner.token),
    );
    expect(reAddSecondDirect.status).toBe(201);
    const removeDualManagerFromWorkspace = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeDualManagerFromWorkspace.status).toBe(409);
    expect(await removeDualManagerFromWorkspace.json()).toEqual({ error: "last_manager" });

    const deleteGroupWithDirectManager = await app.request(
      `/api/workspaces/${team.id}/groups/${group.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteGroupWithDirectManager.status).toBe(200);
    const removeDirectOnlyFromWorkspace = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeDirectOnlyFromWorkspace.status).toBe(409);
    expect(await removeDirectOnlyFromWorkspace.json()).toEqual({ error: "last_manager" });

    const restoreThirdManager = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: third.id, roleId: managerRole.id }, owner.token),
    );
    expect(restoreThirdManager.status).toBe(201);
    const removeSecondWithBackup = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeSecondWithBackup.status).toBe(200);
    members = await listMembers(app, owner.token, project.id);
    expect(members.map((member) => member.userId)).toEqual([third.id]);
  });
});

describe("effective project permissions and own_only", () => {
  it("resolves workspace admin, preset roles and hidden projects", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const creator = await register(app, "creator@example.com", "Creator");
    const viewerUser = await register(app, "viewer@example.com", "Viewer");
    const memberUser = await register(app, "member@example.com", "Member");
    const hidden = await register(app, "hidden@example.com", "Hidden");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, viewerUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, memberUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, hidden.id);

    const project = await createProject(app, creator.token, team.id, {
      name: "Matrix",
      prefix: "MTX",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const viewerRole = roleByPreset(roles, "viewer");
    const memberRole = roleByPreset(roles, "member");

    const addViewer = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: viewerUser.id, roleId: viewerRole.id }, creator.token),
    );
    const addMember = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: memberUser.id, roleId: memberRole.id }, creator.token),
    );
    expect(addViewer.status).toBe(201);
    expect(addMember.status).toBe(201);

    for (const actor of [
      { user: owner, role: "owner" },
      { user: admin, role: "admin" },
    ]) {
      const permissions = await getPermissions(app, actor.user.token, project.id);
      expect(permissions).toMatchObject({
        userId: actor.user.id,
        workspaceRole: actor.role,
        workspaceAdmin: true,
        ownOnly: false,
      });
      expect(permissions.projectFlags).toEqual(PROJECT_PRESET_FLAGS.manager);
      expect(permissions.taskFlags.assigned).toEqual(PROJECT_PRESET_FLAGS.manager);
      expect(permissions.taskFlags.unassigned).toEqual(PROJECT_PRESET_FLAGS.manager);
      expect(permissions.roles).toContainEqual(
        expect.objectContaining({ source: "workspace_admin", ownOnly: false }),
      );
    }

    const viewerPermissions = await getPermissions(app, viewerUser.token, project.id);
    expect(viewerPermissions).toMatchObject({
      workspaceAdmin: false,
      workspaceRole: "member",
      ownOnly: false,
    });
    expect(viewerPermissions.projectFlags).toEqual(PROJECT_PRESET_FLAGS.viewer);
    expect(viewerPermissions.taskFlags.assigned).toEqual(PROJECT_PRESET_FLAGS.viewer);
    expect(viewerPermissions.taskFlags.unassigned).toEqual(PROJECT_PRESET_FLAGS.viewer);
    expect(viewerPermissions.roles).toContainEqual(
      expect.objectContaining({ preset: "viewer", source: "direct", groupId: null }),
    );

    const memberPermissions = await getPermissions(app, memberUser.token, project.id);
    expect(memberPermissions.projectFlags).toEqual(PROJECT_PRESET_FLAGS.member);
    expect(memberPermissions.taskFlags.assigned).toEqual(PROJECT_PRESET_FLAGS.member);
    expect(memberPermissions.taskFlags.unassigned).toEqual(PROJECT_PRESET_FLAGS.member);
    expect(memberPermissions.ownOnly).toBe(false);

    expect(await listProjects(app, hidden.token, team.id)).toEqual([]);
    const hiddenProject = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(hidden.token),
    });
    expect(hiddenProject.status).toBe(404);
    const hiddenPermissions = await app.request(`/api/projects/${project.id}/permissions`, {
      headers: authHeaders(hidden.token),
    });
    expect(hiddenPermissions.status).toBe(404);
  });

  it("uses a per-role resolver so own_only cannot escalate through other memberships", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const comboUser = await register(app, "combo@example.com", "Combo");
    const groupOnlyUser = await register(app, "group@example.com", "Group Only");
    const mixedUser = await register(app, "mixed@example.com", "Mixed");
    const blindUser = await register(app, "blind@example.com", "Blind");
    const blindOwnViewerUser = await register(
      app,
      "blind-own-viewer@example.com",
      "Blind Own Viewer",
    );
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    await ensureWorkspaceMember(app, owner.token, team.id, creator.id);
    await ensureWorkspaceMember(app, owner.token, team.id, comboUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, groupOnlyUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, mixedUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, blindUser.id);
    await ensureWorkspaceMember(app, owner.token, team.id, blindOwnViewerUser.id);

    const opsGroup = await createGroup(app, owner.token, team.id, "Ops");
    await ensureGroupMember(app, owner.token, team.id, opsGroup.id, comboUser.id);
    await ensureGroupMember(app, owner.token, team.id, opsGroup.id, groupOnlyUser.id);
    const mixedGroup = await createGroup(app, owner.token, team.id, "Mixed");
    await ensureGroupMember(app, owner.token, team.id, mixedGroup.id, mixedUser.id);

    const project = await createProject(app, creator.token, team.id, {
      name: "Own Only",
      prefix: "OWN",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const viewerRole = roleByPreset(roles, "viewer");
    const memberRole = roleByPreset(roles, "member");
    const ownEditorRole = await createRole(app, creator.token, project.id, {
      name: "Own Editor",
      flags: { view_project: true, edit_tasks: true, comment: true },
      ownOnly: true,
    });
    const ownViewerRole = await createRole(app, creator.token, project.id, {
      name: "Own Viewer",
      flags: { view_project: true },
      ownOnly: true,
    });
    const blindRole = await createRole(app, creator.token, project.id, {
      name: "Blind Editor",
      flags: { edit_tasks: true },
    });

    const addOwnEditor = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: comboUser.id, roleId: ownEditorRole.id }, creator.token),
    );
    const addOpsGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: opsGroup.id, roleId: viewerRole.id }, creator.token),
    );
    const addMixedGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: mixedGroup.id, roleId: ownViewerRole.id }, creator.token),
    );
    const addMixedMember = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: mixedUser.id, roleId: memberRole.id }, creator.token),
    );
    const addBlind = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: blindUser.id, roleId: blindRole.id }, creator.token),
    );
    const blindOwnGroup = await createGroup(app, owner.token, team.id, "Blind Own Viewers");
    await ensureGroupMember(app, owner.token, team.id, blindOwnGroup.id, blindOwnViewerUser.id);
    const addBlindOwnViewerGroup = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ groupId: blindOwnGroup.id, roleId: ownViewerRole.id }, creator.token),
    );
    const addBlindOwnViewerDirect = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: blindOwnViewerUser.id, roleId: blindRole.id }, creator.token),
    );
    expect(addOwnEditor.status).toBe(201);
    expect(addOpsGroup.status).toBe(201);
    expect(addMixedGroup.status).toBe(201);
    expect(addMixedMember.status).toBe(201);
    expect(addBlind.status).toBe(201);
    expect(addBlindOwnViewerGroup.status).toBe(201);
    expect(addBlindOwnViewerDirect.status).toBe(201);

    const normalEditor = makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]);
    const viewerFlags = PROJECT_PRESET_FLAGS.viewer;
    const comboPermissions = await getPermissions(app, comboUser.token, project.id);
    expect(comboPermissions.projectFlags).toEqual(
      makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]),
    );
    expect(comboPermissions.taskFlags.assigned).toEqual(normalEditor);
    expect(comboPermissions.taskFlags.unassigned).toEqual(viewerFlags);
    expect(comboPermissions.roles).toContainEqual(
      expect.objectContaining({ name: "Own Editor", source: "direct", ownOnly: true }),
    );
    expect(comboPermissions.roles).toContainEqual(
      expect.objectContaining({
        name: "viewer",
        source: "group",
        groupId: opsGroup.id,
        ownOnly: false,
      }),
    );

    const resolved = resolveProjectPermissions({
      db,
      projectId: project.id,
      userId: comboUser.id,
    });
    if (!resolved) {
      throw new Error("expected combo permissions");
    }
    expect(resolved.can("edit_tasks", false)).toBe(false);
    expect(resolved.can("edit_tasks", true)).toBe(true);
    expect(resolved.can("comment", false)).toBe(false);
    expect(resolved.can("comment", true)).toBe(true);
    expect(resolved.can("view_project", false)).toBe(true);
    expect(resolved.can("manage_members", true)).toBe(false);
    expect(resolved.canProject("edit_tasks")).toBe(true);
    expect(resolved.canView()).toBe(true);

    const groupPermissions = await getPermissions(app, groupOnlyUser.token, project.id);
    expect(groupPermissions.taskFlags.assigned).toEqual(viewerFlags);
    expect(groupPermissions.taskFlags.unassigned).toEqual(viewerFlags);
    expect(groupPermissions.roles).toHaveLength(1);
    expect(groupPermissions.roles[0]).toMatchObject({
      preset: "viewer",
      source: "group",
      groupId: opsGroup.id,
    });

    const mixedPermissions = await getPermissions(app, mixedUser.token, project.id);
    expect(mixedPermissions.taskFlags.assigned).toEqual(PROJECT_PRESET_FLAGS.member);
    expect(mixedPermissions.taskFlags.unassigned).toEqual(PROJECT_PRESET_FLAGS.member);
    expect(mixedPermissions.ownOnly).toBe(false);
    expect(mixedPermissions.roles).toContainEqual(
      expect.objectContaining({ name: "Own Viewer", source: "group", ownOnly: true }),
    );

    const blindProject = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(blindUser.token),
    });
    expect(blindProject.status).toBe(404);
    expect(await listProjects(app, blindUser.token, team.id)).toEqual([]);
    const blindPermissions = resolveProjectPermissions({
      db,
      projectId: project.id,
      userId: blindUser.id,
    });
    expect(blindPermissions?.canView()).toBe(false);
    expect(blindPermissions?.can("edit_tasks", false)).toBe(false);
    expect(blindPermissions?.can("edit_tasks", true)).toBe(false);
    expect(blindPermissions?.taskFlags.assigned).toEqual(makeProjectPermissionFlags());
    expect(blindPermissions?.taskFlags.unassigned).toEqual(makeProjectPermissionFlags());

    const blindOwnViewerDto = await getPermissions(app, blindOwnViewerUser.token, project.id);
    expect(blindOwnViewerDto.ownOnly).toBe(true);
    expect(blindOwnViewerDto.taskFlags.unassigned).toEqual(makeProjectPermissionFlags());
    expect(blindOwnViewerDto.taskFlags.assigned).toEqual(
      makeProjectPermissionFlags(["view_project", "edit_tasks"]),
    );
    const blindOwnViewerPermissions = resolveProjectPermissions({
      db,
      projectId: project.id,
      userId: blindOwnViewerUser.id,
    });
    if (!blindOwnViewerPermissions) {
      throw new Error("expected blind own-viewer permissions");
    }
    expect(blindOwnViewerPermissions.canView()).toBe(true);
    expect(blindOwnViewerPermissions.can("view_project", false)).toBe(false);
    expect(blindOwnViewerPermissions.can("edit_tasks", false)).toBe(false);
    expect(blindOwnViewerPermissions.can("view_project", true)).toBe(true);
    expect(blindOwnViewerPermissions.can("edit_tasks", true)).toBe(true);

    const outsiderPermissions = resolveProjectPermissions({
      db,
      projectId: project.id,
      userId: outsider.id,
    });
    expect(outsiderPermissions).toBeNull();

    const removeGroupMember = await app.request(
      `/api/workspaces/${team.id}/groups/${opsGroup.id}/members/${groupOnlyUser.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeGroupMember.status).toBe(200);
    const groupOnlyAfterRemoval = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(groupOnlyUser.token),
    });
    expect(groupOnlyAfterRemoval.status).toBe(404);
    expect(await listProjects(app, groupOnlyUser.token, team.id)).toEqual([]);
  });

  it("prevents privilege escalation when managing roles and members", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const memberAdmin = await register(app, "memberadmin@example.com", "Member Admin");
    const ownAdmin = await register(app, "ownadmin@example.com", "Own Admin");
    const groupAdmin = await register(app, "groupadmin@example.com", "Group Admin");
    const target = await register(app, "target@example.com", "Target");
    const team = await createTeam(app, owner.token);
    for (const user of [creator, memberAdmin, ownAdmin, groupAdmin, target]) {
      await ensureWorkspaceMember(app, owner.token, team.id, user.id);
    }

    const adminGroup = await createGroup(app, owner.token, team.id, "Member Admins");
    await ensureGroupMember(app, owner.token, team.id, adminGroup.id, groupAdmin.id);
    const viewerGroup = await createGroup(app, owner.token, team.id, "Own Viewers");
    await ensureGroupMember(app, owner.token, team.id, viewerGroup.id, memberAdmin.id);
    await ensureGroupMember(app, owner.token, team.id, viewerGroup.id, ownAdmin.id);

    const project = await createProject(app, creator.token, team.id, {
      name: "Escalation",
      prefix: "ESC",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const managerRole = roleByPreset(roles, "manager");
    const viewerRole = roleByPreset(roles, "viewer");

    const boardRole = await createRole(app, creator.token, project.id, {
      name: "Board Role",
      flags: { view_project: true, manage_board: true },
    });
    const memberAdminRole = await createRole(app, creator.token, project.id, {
      name: "Member Admin Role",
      flags: { view_project: true, manage_members: true },
    });
    const ownAdminRole = await createRole(app, creator.token, project.id, {
      name: "Own Admin Role",
      flags: { view_project: true, edit_tasks: true, manage_members: true },
      ownOnly: true,
    });
    const ownGroupAdminRole = await createRole(app, creator.token, project.id, {
      name: "Own Group Admin",
      flags: { view_project: true, manage_members: true },
      ownOnly: true,
    });
    const ownViewerRole = await createRole(app, creator.token, project.id, {
      name: "Own Viewer",
      flags: { view_project: true },
      ownOnly: true,
    });
    const allViewerGroup = await createGroup(app, owner.token, team.id, "All Viewers");
    await ensureGroupMember(app, owner.token, team.id, allViewerGroup.id, ownAdmin.id);

    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: memberAdmin.id, roleId: memberAdminRole.id }, creator.token),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: ownAdmin.id, roleId: ownAdminRole.id }, creator.token),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: adminGroup.id, roleId: ownGroupAdminRole.id }, creator.token),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: viewerGroup.id, roleId: ownViewerRole.id }, creator.token),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: allViewerGroup.id, roleId: viewerRole.id }, creator.token),
        )
      ).status,
    ).toBe(201);

    const members = await listMembers(app, creator.token, project.id);
    const memberAdminMembership = memberByUser(members, memberAdmin.id);
    const adminGroupMembership = members.find((member) => member.groupId === adminGroup.id);
    const viewerGroupMembership = members.find((member) => member.groupId === viewerGroup.id);
    if (!adminGroupMembership || !viewerGroupMembership) {
      throw new Error("missing expected group memberships");
    }

    // 1. Self-promotion to manager.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members/${memberAdminMembership.id}`,
          methodRequest("PATCH", memberAdmin.token, { roleId: managerRole.id }),
        )
      ).status,
    ).toBe(403);

    // 2. Granting self manage_board on own role.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles/${memberAdminRole.id}`,
          methodRequest("PATCH", memberAdmin.token, { flags: { manage_board: true } }),
        )
      ).status,
    ).toBe(403);

    // 3. Removing ownOnly from own role (direct and via group, even with another all-viewer role).
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles/${ownAdminRole.id}`,
          methodRequest("PATCH", ownAdmin.token, { ownOnly: false }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles/${ownViewerRole.id}`,
          methodRequest("PATCH", memberAdmin.token, { ownOnly: false }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members/${viewerGroupMembership.id}`,
          methodRequest("PATCH", memberAdmin.token, { roleId: viewerRole.id }),
        )
      ).status,
    ).toBe(403);

    // 4. Assigning manager or manage_board role to another member.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: target.id, roleId: managerRole.id }, memberAdmin.token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: target.id, roleId: boardRole.id }, memberAdmin.token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles`,
          jsonRequest(
            { name: "Illegal Board", flags: { view_project: true, manage_board: true } },
            memberAdmin.token,
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles/${boardRole.id}`,
          methodRequest("PATCH", memberAdmin.token, { name: "Renamed Board" }),
        )
      ).status,
    ).toBe(403);

    // 5. Own-only admin with all-tasks viewer cannot mint all-tasks edit/manage_members roles.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles`,
          jsonRequest(
            {
              name: "All Editor",
              flags: { view_project: true, edit_tasks: true },
              ownOnly: false,
            },
            ownAdmin.token,
          ),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles`,
          jsonRequest(
            {
              name: "Own Editor Allowed",
              flags: { view_project: true, edit_tasks: true },
              ownOnly: true,
            },
            ownAdmin.token,
          ),
        )
      ).status,
    ).toBe(201);

    // 6. Escalation via group membership.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members/${adminGroupMembership.id}`,
          methodRequest("PATCH", groupAdmin.token, { roleId: managerRole.id }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles/${ownGroupAdminRole.id}`,
          methodRequest("PATCH", groupAdmin.token, { ownOnly: false }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/roles/${ownGroupAdminRole.id}`,
          methodRequest("PATCH", groupAdmin.token, { flags: { manage_board: true } }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: groupAdmin.id, roleId: managerRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);

    // Allowed: assigning a subset role within own effective rights, and workspace owner control.
    const addTargetViewer = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: target.id, roleId: viewerRole.id }, memberAdmin.token),
    );
    expect(addTargetViewer.status).toBe(201);
    const targetMember = ((await addTargetViewer.json()) as { member: ProjectMemberDto }).member;
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members/${targetMember.id}`,
          methodRequest("PATCH", memberAdmin.token, { roleId: boardRole.id }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members/${targetMember.id}`,
          methodRequest("PATCH", owner.token, { roleId: managerRole.id }),
        )
      ).status,
    ).toBe(200);
  });

  it("blocks self-assignment and own-group assignment via addMember", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const creator = await register(app, "creator@example.com", "Creator");
    const groupAdmin = await register(app, "groupadmin@example.com", "Group Admin");
    const otherMember = await register(app, "other@example.com", "Other");
    const team = await createTeam(app, owner.token);
    for (const user of [creator, groupAdmin, otherMember]) {
      await ensureWorkspaceMember(app, owner.token, team.id, user.id);
    }

    const adminGroup = await createGroup(app, owner.token, team.id, "Member Admins");
    await ensureGroupMember(app, owner.token, team.id, adminGroup.id, groupAdmin.id);
    const otherSelfGroup = await createGroup(app, owner.token, team.id, "Other Self Group");
    await ensureGroupMember(app, owner.token, team.id, otherSelfGroup.id, groupAdmin.id);
    const otherGroup = await createGroup(app, owner.token, team.id, "Other Group");
    await ensureGroupMember(app, owner.token, team.id, otherGroup.id, otherMember.id);

    const project = await createProject(app, creator.token, team.id, {
      name: "Self Add",
      prefix: "SLF",
    });
    const roles = await listRoles(app, creator.token, project.id);
    const managerRole = roleByPreset(roles, "manager");
    const viewerRole = roleByPreset(roles, "viewer");
    const groupAdminRole = await createRole(app, creator.token, project.id, {
      name: "Group Member Admin",
      flags: { view_project: true, manage_members: true },
    });

    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: adminGroup.id, roleId: groupAdminRole.id }, creator.token),
        )
      ).status,
    ).toBe(201);
    const addDirect = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: groupAdmin.id, roleId: viewerRole.id }, creator.token),
    );
    expect(addDirect.status).toBe(201);
    const directMembership = ((await addDirect.json()) as { member: ProjectMemberDto }).member;

    // Direct self-assignment (broader and same role) and own-group assignment are forbidden.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: groupAdmin.id, roleId: managerRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: groupAdmin.id, roleId: groupAdminRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: otherSelfGroup.id, roleId: groupAdminRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: adminGroup.id, roleId: groupAdminRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);

    // Removing own direct membership and re-adding self is also forbidden.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members/${directMembership.id}`,
          methodRequest("DELETE", groupAdmin.token),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: groupAdmin.id, roleId: groupAdminRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: groupAdmin.id, roleId: viewerRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(403);
    const membersAfter = await listMembers(app, creator.token, project.id);
    expect(membersAfter.some((member) => member.userId === groupAdmin.id)).toBe(false);

    // Assigning the same role to another member and adding another group still work.
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: otherMember.id, roleId: groupAdminRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ groupId: otherGroup.id, roleId: groupAdminRole.id }, groupAdmin.token),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/projects/${project.id}/members`,
          jsonRequest({ userId: owner.id, roleId: viewerRole.id }, owner.token),
        )
      ).status,
    ).toBe(201);
  });
});
