import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  AcceptInviteResponse,
  CreateInviteResponse,
  InvitePreviewResponse,
  GroupDto,
  GroupMemberDto,
  ProjectDto,
  ProjectMemberDto,
  ProjectRoleDto,
  WorkspaceAccessMatrixResponse,
  WorkspaceDto,
  WorkspaceInviteDto,
  WorkspaceListResponse,
  WorkspaceMemberDto,
  WorkspaceRole,
  WorkspaceWallpaperResponse,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { hashToken } from "../auth";
import { openDatabase, runMigrations } from "../db";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): {
  app: App;
  db: DatabaseSync;
  clock: { current: Date };
  wallpapersDir: string;
} => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-workspaces-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-01-01T00:00:00.000Z") };
  const wallpapersDir = join(dir, "wallpapers");
  const app = createApp({ db, now: () => clock.current, wallpapersDir });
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
  const body = (await response.json()) as { workspace: WorkspaceDto };
  return body.workspace;
};

const listWorkspaces = async (app: App, token: string): Promise<WorkspaceDto[]> => {
  const response = await app.request("/api/workspaces", {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as WorkspaceListResponse;
  return body.workspaces;
};

const addWorkspaceMember = (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role?: WorkspaceRole,
) =>
  app.request(
    `/api/workspaces/${workspaceId}/members`,
    jsonRequest({ userId, ...(role ? { role } : {}) }, token),
  );

const listMembers = async (
  app: App,
  token: string,
  workspaceId: string,
): Promise<WorkspaceMemberDto[]> => {
  const response = await app.request(`/api/workspaces/${workspaceId}/members`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { members: WorkspaceMemberDto[] };
  return body.members;
};

const createProject = async (
  app: App,
  token: string,
  workspaceId: string,
  name: string,
): Promise<ProjectDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/projects`,
    jsonRequest({ name }, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectDto }).project;
};

const listProjectRoles = async (
  app: App,
  token: string,
  projectId: string,
): Promise<ProjectRoleDto[]> => {
  const response = await app.request(`/api/projects/${projectId}/roles`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { roles: ProjectRoleDto[] }).roles;
};

const listProjectMembers = async (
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

const getAccessMatrix = async (
  app: App,
  token: string,
  workspaceId: string,
): Promise<WorkspaceAccessMatrixResponse> => {
  const response = await app.request(`/api/workspaces/${workspaceId}/access-matrix`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as WorkspaceAccessMatrixResponse;
};

describe("personal workspace and workspace CRUD", () => {
  it("creates a personal workspace with owner membership on registration", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");

    const workspaces = await listWorkspaces(app, owner.token);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({
      name: "Личное",
      kind: "personal",
      ownerId: owner.id,
      role: "owner",
    });
    const personal = workspaces[0] as WorkspaceDto;

    const members = await listMembers(app, owner.token, personal.id);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      workspaceId: personal.id,
      userId: owner.id,
      role: "owner",
    });

    const stored = db
      .prepare("SELECT kind, owner_id FROM workspaces WHERE id = ? AND kind = 'personal'")
      .get(personal.id) as { kind: string; owner_id: string } | undefined;
    expect(stored?.owner_id).toBe(owner.id);

    const other = await register(app, "other@example.com", "Other");
    const addToPersonal = await addWorkspaceMember(app, owner.token, personal.id, other.id);
    expect(addToPersonal.status).toBe(400);
    expect(await addToPersonal.json()).toEqual({ error: "workspace_not_team" });

    const createGroup = await app.request(
      `/api/workspaces/${personal.id}/groups`,
      jsonRequest({ name: "Private" }, owner.token),
    );
    expect(createGroup.status).toBe(400);
    expect(await createGroup.json()).toEqual({ error: "workspace_not_team" });

    const createInvite = await app.request(
      `/api/workspaces/${personal.id}/invites`,
      jsonRequest({ role: "member" }, owner.token),
    );
    expect(createInvite.status).toBe(400);
    expect(await createInvite.json()).toEqual({ error: "workspace_not_team" });

    const listPersonalInvites = await app.request(`/api/workspaces/${personal.id}/invites`, {
      headers: authHeaders(owner.token),
    });
    expect(listPersonalInvites.status).toBe(400);
    expect(await listPersonalInvites.json()).toEqual({ error: "workspace_not_team" });

    const revokePersonalInvite = await app.request(
      `/api/workspaces/${personal.id}/invites/any-invite`,
      methodRequest("DELETE", owner.token),
    );
    expect(revokePersonalInvite.status).toBe(400);
    expect(await revokePersonalInvite.json()).toEqual({ error: "workspace_not_team" });

    const updated = await app.request(
      `/api/workspaces/${personal.id}`,
      methodRequest("PATCH", owner.token, { name: "My space", color: "#123456" }),
    );
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      workspace: { id: personal.id, name: "My space", color: "#123456", kind: "personal" },
    });

    const outsiderGetPersonal = await app.request(`/api/workspaces/${personal.id}`, {
      headers: authHeaders(other.token),
    });
    expect(outsiderGetPersonal.status).toBe(404);
    expect(await outsiderGetPersonal.json()).toEqual({ error: "workspace_not_found" });

    const outsiderInvitePersonal = await app.request(
      `/api/workspaces/${personal.id}/invites`,
      jsonRequest({ role: "member" }, other.token),
    );
    expect(outsiderInvitePersonal.status).toBe(404);
    expect(await outsiderInvitePersonal.json()).toEqual({ error: "workspace_not_found" });

    const outsiderDeletePersonal = await app.request(
      `/api/workspaces/${personal.id}`,
      methodRequest("DELETE", other.token),
    );
    expect(outsiderDeletePersonal.status).toBe(404);
    expect(await outsiderDeletePersonal.json()).toEqual({ error: "workspace_not_found" });

    const deletePersonal = await app.request(
      `/api/workspaces/${personal.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deletePersonal.status).toBe(200);
    expect(await deletePersonal.json()).toEqual({ ok: true });

    const afterDeletePersonal = await app.request(`/api/workspaces/${personal.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(afterDeletePersonal.status).toBe(404);
  });

  it("creates, lists, updates and deletes team workspaces for members only", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const other = await register(app, "other@example.com", "Other");

    const created = await app.request(
      "/api/workspaces",
      jsonRequest({ name: "  Team  ", color: "#aabbcc", icon: "briefcase" }, owner.token),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { workspace: WorkspaceDto };
    const team = createdBody.workspace;
    expect(team).toMatchObject({
      name: "Team",
      color: "#aabbcc",
      icon: "briefcase",
      kind: "team",
      ownerId: owner.id,
      role: "owner",
    });

    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id)).status).toBe(201);

    const ownerList = await listWorkspaces(app, owner.token);
    expect(ownerList.map((workspace) => workspace.id)).toEqual([expect.any(String), team.id]);
    const otherList = await listWorkspaces(app, other.token);
    expect(otherList).toHaveLength(1);
    expect(otherList[0]?.kind).toBe("personal");

    const invalid = await app.request("/api/workspaces", jsonRequest({ name: "   " }, owner.token));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_input" });

    const fetched = await app.request(`/api/workspaces/${team.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toMatchObject({ workspace: { id: team.id } });

    const byOther = await app.request(`/api/workspaces/${team.id}`, {
      headers: authHeaders(other.token),
    });
    expect(byOther.status).toBe(403);

    const unknown = await app.request("/api/workspaces/missing", {
      headers: authHeaders(owner.token),
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "workspace_not_found" });

    const unauthenticated = await app.request("/api/workspaces");
    expect(unauthenticated.status).toBe(401);

    const updated = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("PATCH", owner.token, { name: "Renamed", color: null, icon: null }),
    );
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      workspace: { id: team.id, name: "Renamed", color: null, icon: null },
    });

    const outsiderUpdate = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("PATCH", other.token, { name: "Hijack" }),
    );
    expect(outsiderUpdate.status).toBe(403);
    const adminUpdate = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("PATCH", admin.token, { name: "Hijack" }),
    );
    expect(adminUpdate.status).toBe(403);
    const memberUpdate = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("PATCH", member.token, { name: "Hijack" }),
    );
    expect(memberUpdate.status).toBe(403);

    const group = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Design" }, owner.token),
    );
    expect(group.status).toBe(201);
    const invite = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member" }, owner.token),
    );
    expect(invite.status).toBe(201);

    const outsiderDelete = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("DELETE", other.token),
    );
    expect(outsiderDelete.status).toBe(403);
    const adminDelete = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminDelete.status).toBe(403);
    const memberDelete = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(memberDelete.status).toBe(403);

    const deleted = await app.request(
      `/api/workspaces/${team.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });

    const afterDelete = await app.request(`/api/workspaces/${team.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(afterDelete.status).toBe(404);

    const remainingMembers = db
      .prepare("SELECT COUNT(*) AS count FROM workspace_members WHERE workspace_id = ?")
      .get(team.id);
    expect(Number(remainingMembers?.count)).toBe(0);
    const remainingGroups = db
      .prepare("SELECT COUNT(*) AS count FROM groups WHERE workspace_id = ?")
      .get(team.id);
    expect(Number(remainingGroups?.count)).toBe(0);
    const remainingInvites = db
      .prepare("SELECT COUNT(*) AS count FROM invites WHERE workspace_id = ?")
      .get(team.id);
    expect(Number(remainingInvites?.count)).toBe(0);
  });
});

describe("workspace members and role matrix", () => {
  it("enforces owner, admin and member permissions", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const extra = await register(app, "extra@example.com", "Extra");
    const extraAdmin = await register(app, "extra-admin@example.com", "Extra Admin");

    const team = await createTeam(app, owner.token);

    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id)).status).toBe(201);

    const members = await listMembers(app, member.token, team.id);
    expect(members.map((entry) => entry.userId).sort()).toEqual(
      [owner.id, admin.id, member.id].sort(),
    );

    const outsiderList = await app.request(`/api/workspaces/${team.id}/members`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(403);

    const memberAdd = await addWorkspaceMember(app, member.token, team.id, extra.id);
    expect(memberAdd.status).toBe(403);
    const memberUpdate = await app.request(
      `/api/workspaces/${team.id}/members/${admin.id}`,
      methodRequest("PATCH", member.token, { role: "member" }),
    );
    expect(memberUpdate.status).toBe(403);
    const memberRemove = await app.request(
      `/api/workspaces/${team.id}/members/${admin.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(memberRemove.status).toBe(403);

    const adminAddsMember = await addWorkspaceMember(app, admin.token, team.id, extra.id);
    expect(adminAddsMember.status).toBe(201);
    expect(await adminAddsMember.json()).toMatchObject({
      member: { userId: extra.id, role: "member" },
    });

    const adminAddsAdminRole = await addWorkspaceMember(
      app,
      admin.token,
      team.id,
      extraAdmin.id,
      "admin",
    );
    expect(adminAddsAdminRole.status).toBe(403);

    const adminAddsOwnerRole = await addWorkspaceMember(
      app,
      admin.token,
      team.id,
      extraAdmin.id,
      "owner",
    );
    expect(adminAddsOwnerRole.status).toBe(403);

    const ownerAddsAdmin = await addWorkspaceMember(
      app,
      owner.token,
      team.id,
      extraAdmin.id,
      "admin",
    );
    expect(ownerAddsAdmin.status).toBe(201);
    const adminDemotesAdmin = await app.request(
      `/api/workspaces/${team.id}/members/${extraAdmin.id}`,
      methodRequest("PATCH", admin.token, { role: "member" }),
    );
    expect(adminDemotesAdmin.status).toBe(403);
    const adminRemovesAdmin = await app.request(
      `/api/workspaces/${team.id}/members/${extraAdmin.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminRemovesAdmin.status).toBe(403);

    const adminPromotes = await app.request(
      `/api/workspaces/${team.id}/members/${member.id}`,
      methodRequest("PATCH", admin.token, { role: "admin" }),
    );
    expect(adminPromotes.status).toBe(403);

    const adminDemotesOwner = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("PATCH", admin.token, { role: "member" }),
    );
    expect(adminDemotesOwner.status).toBe(403);

    const adminRemovesOwner = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminRemovesOwner.status).toBe(403);

    const adminNoopMember = await app.request(
      `/api/workspaces/${team.id}/members/${member.id}`,
      methodRequest("PATCH", admin.token, { role: "member" }),
    );
    expect(adminNoopMember.status).toBe(200);

    const adminRemovesMember = await app.request(
      `/api/workspaces/${team.id}/members/${member.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminRemovesMember.status).toBe(200);

    const ownerPromotes = await app.request(
      `/api/workspaces/${team.id}/members/${extra.id}`,
      methodRequest("PATCH", owner.token, { role: "admin" }),
    );
    expect(ownerPromotes.status).toBe(200);
    expect(await ownerPromotes.json()).toMatchObject({
      member: { userId: extra.id, role: "admin" },
    });

    const ownerDemotes = await app.request(
      `/api/workspaces/${team.id}/members/${extra.id}`,
      methodRequest("PATCH", owner.token, { role: "member" }),
    );
    expect(ownerDemotes.status).toBe(200);

    const duplicate = await addWorkspaceMember(app, owner.token, team.id, admin.id, "member");
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "member_exists" });

    const missingUser = await addWorkspaceMember(app, owner.token, team.id, "missing-user");
    expect(missingUser.status).toBe(404);
    expect(await missingUser.json()).toEqual({ error: "user_not_found" });

    const invalidRole = await app.request(
      `/api/workspaces/${team.id}/members/${admin.id}`,
      methodRequest("PATCH", owner.token, { role: "viewer" }),
    );
    expect(invalidRole.status).toBe(400);

    const updateMissing = await app.request(
      `/api/workspaces/${team.id}/members/missing-user`,
      methodRequest("PATCH", owner.token, { role: "member" }),
    );
    expect(updateMissing.status).toBe(404);
    expect(await updateMissing.json()).toEqual({ error: "member_not_found" });

    const removeMissing = await app.request(
      `/api/workspaces/${team.id}/members/missing-user`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeMissing.status).toBe(404);
    expect(await removeMissing.json()).toEqual({ error: "member_not_found" });

    const outsiderRemove = await app.request(
      `/api/workspaces/${team.id}/members/${extra.id}`,
      methodRequest("DELETE", outsider.token),
    );
    expect(outsiderRemove.status).toBe(403);
  });

  it("prevents demoting or removing the last owner and transfers owner_id", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const second = await register(app, "second@example.com", "Second");
    const team = await createTeam(app, owner.token);

    expect((await addWorkspaceMember(app, owner.token, team.id, second.id, "owner")).status).toBe(
      201,
    );

    const demoteSecond = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("PATCH", owner.token, { role: "admin" }),
    );
    expect(demoteSecond.status).toBe(200);
    const demoteSelfLast = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("PATCH", owner.token, { role: "admin" }),
    );
    expect(demoteSelfLast.status).toBe(409);
    expect(await demoteSelfLast.json()).toEqual({ error: "last_owner" });
    const removeSelfLast = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeSelfLast.status).toBe(409);
    expect(await removeSelfLast.json()).toEqual({ error: "last_owner" });

    expect((await addWorkspaceMember(app, owner.token, team.id, second.id, "owner")).status).toBe(
      409,
    );
    const promoteSecond = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("PATCH", owner.token, { role: "owner" }),
    );
    expect(promoteSecond.status).toBe(200);

    const demoteOwner = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("PATCH", owner.token, { role: "member" }),
    );
    expect(demoteOwner.status).toBe(200);
    const storedOwner = db.prepare("SELECT owner_id FROM workspaces WHERE id = ?").get(team.id) as
      { owner_id: string } | undefined;
    expect(storedOwner?.owner_id).toBe(second.id);

    const fetched = await app.request(`/api/workspaces/${team.id}`, {
      headers: authHeaders(second.token),
    });
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toMatchObject({
      workspace: { id: team.id, ownerId: second.id, role: "owner" },
    });

    const lastOwnerDemote = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("PATCH", second.token, { role: "admin" }),
    );
    expect(lastOwnerDemote.status).toBe(409);
    const lastOwnerRemove = await app.request(
      `/api/workspaces/${team.id}/members/${second.id}`,
      methodRequest("DELETE", second.token),
    );
    expect(lastOwnerRemove.status).toBe(409);
  });

  it("transfers owner_id when the owning member removes themselves", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const second = await register(app, "second@example.com", "Second");
    const team = await createTeam(app, owner.token);

    expect((await addWorkspaceMember(app, owner.token, team.id, second.id, "owner")).status).toBe(
      201,
    );

    const leave = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(leave.status).toBe(200);

    const storedOwner = db.prepare("SELECT owner_id FROM workspaces WHERE id = ?").get(team.id) as
      { owner_id: string } | undefined;
    expect(storedOwner?.owner_id).toBe(second.id);

    const formerOwner = await app.request(`/api/workspaces/${team.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(formerOwner.status).toBe(403);
  });
});

describe("workspace access matrix", () => {
  it("combines workspace admin, direct and group project access sources", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const grouped = await register(app, "grouped@example.com", "Grouped");
    const team = await createTeam(app, owner.token);
    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id, "member")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, grouped.id, "member")).status).toBe(
      201,
    );

    const primary = await createProject(app, owner.token, team.id, "Primary");
    const secondary = await createProject(app, owner.token, team.id, "Secondary");
    const primaryRoles = await listProjectRoles(app, owner.token, primary.id);
    const memberRole = primaryRoles.find((role) => role.preset === "member");
    const viewerRole = primaryRoles.find((role) => role.preset === "viewer");
    expect(memberRole).toBeDefined();
    expect(viewerRole).toBeDefined();

    const directAdd = await app.request(
      `/api/projects/${primary.id}/members`,
      jsonRequest({ userId: member.id, roleId: memberRole!.id }, owner.token),
    );
    expect(directAdd.status).toBe(201);

    const group = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Design" }, owner.token),
    );
    expect(group.status).toBe(201);
    const groupId = ((await group.json()) as { group: GroupDto }).group.id;
    const groupMember = await app.request(
      `/api/workspaces/${team.id}/groups/${groupId}/members`,
      jsonRequest({ userId: grouped.id }, owner.token),
    );
    expect(groupMember.status).toBe(201);
    const groupProject = await app.request(
      `/api/projects/${primary.id}/members`,
      jsonRequest({ groupId, roleId: viewerRole!.id }, owner.token),
    );
    expect(groupProject.status).toBe(201);

    db.prepare("UPDATE users SET state = 'disabled' WHERE id = ?").run(grouped.id);

    const matrix = await getAccessMatrix(app, owner.token, team.id);
    expect(matrix.workspaceId).toBe(team.id);
    expect(matrix.canManage).toBe(true);
    expect(matrix.projects.map((project) => project.id).sort()).toEqual(
      [primary.id, secondary.id].sort(),
    );
    const primaryProject = matrix.projects.find((project) => project.id === primary.id);
    expect(primaryProject?.roles.map((role) => role.preset)).toEqual([
      "manager",
      "member",
      "viewer",
    ]);

    const ownerEntry = matrix.members.find((entry) => entry.userId === owner.id);
    expect(ownerEntry?.access).toHaveLength(2);
    const ownerPrimaryAccess = ownerEntry?.access.find((entry) => entry.projectId === primary.id);
    expect(ownerPrimaryAccess).toMatchObject({
      projectId: primary.id,
      source: "workspace_admin",
      roleId: "workspace_admin",
      roleName: "owner",
    });
    expect(ownerPrimaryAccess?.flags).toMatchObject({
      view_project: true,
      manage_members: true,
      comment: true,
    });

    const adminEntry = matrix.members.find((entry) => entry.userId === admin.id);
    expect(adminEntry?.access).toHaveLength(2);
    expect(adminEntry?.access.every((entry) => entry.source === "workspace_admin")).toBe(true);

    const memberEntry = matrix.members.find((entry) => entry.userId === member.id);
    expect(memberEntry?.status).toBe("active");
    expect(memberEntry?.access).toHaveLength(1);
    expect(memberEntry?.access[0]).toMatchObject({
      projectId: primary.id,
      roleId: memberRole!.id,
      rolePreset: "member",
      source: "direct",
    });
    expect(memberEntry?.access[0]?.projectMemberId).toEqual(expect.any(String));

    const groupedEntry = matrix.members.find((entry) => entry.userId === grouped.id);
    expect(groupedEntry?.status).toBe("disabled");
    expect(groupedEntry?.access).toHaveLength(1);
    expect(groupedEntry?.access[0]).toMatchObject({
      projectId: primary.id,
      roleId: viewerRole!.id,
      rolePreset: "viewer",
      source: "group",
      groupId,
      groupName: "Design",
      projectMemberId: null,
    });
    expect(groupedEntry?.access[0]?.flags.view_project).toBe(true);
  });

  it("isolates the access matrix to projects a member can access", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const member = await register(app, "member@example.com", "Member");
    const observer = await register(app, "observer@example.com", "Observer");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const team = await createTeam(app, owner.token);
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id, "member")).status).toBe(
      201,
    );
    expect(
      (await addWorkspaceMember(app, owner.token, team.id, observer.id, "member")).status,
    ).toBe(201);

    const visible = await createProject(app, owner.token, team.id, "Visible");
    const hidden = await createProject(app, owner.token, team.id, "Hidden");
    const visibleRoles = await listProjectRoles(app, owner.token, visible.id);
    const viewerRole = visibleRoles.find((role) => role.preset === "viewer");
    expect(viewerRole).toBeDefined();
    const grant = await app.request(
      `/api/projects/${visible.id}/members`,
      jsonRequest({ userId: member.id, roleId: viewerRole!.id }, owner.token),
    );
    expect(grant.status).toBe(201);

    const memberMatrix = await getAccessMatrix(app, member.token, team.id);
    expect(memberMatrix.canManage).toBe(false);
    expect(memberMatrix.projects.map((project) => project.id)).toEqual([visible.id]);
    expect(JSON.stringify(memberMatrix)).not.toContain(hidden.id);
    expect(JSON.stringify(memberMatrix)).not.toContain("Hidden");
    const memberRow = memberMatrix.members.find((entry) => entry.userId === member.id);
    expect(memberRow?.access.map((entry) => entry.projectId)).toEqual([visible.id]);
    const ownerRow = memberMatrix.members.find((entry) => entry.userId === owner.id);
    expect(ownerRow?.access.map((entry) => entry.projectId)).toEqual([visible.id]);

    const observerMatrix = await getAccessMatrix(app, observer.token, team.id);
    expect(observerMatrix.projects).toEqual([]);
    expect(observerMatrix.members.every((entry) => entry.access.length === 0)).toBe(true);

    const outsiderMatrix = await app.request(`/api/workspaces/${team.id}/access-matrix`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderMatrix.status).toBe(403);
  });

  it("applies project access mutations through existing endpoints with server guards", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const other = await register(app, "other@example.com", "Other");
    const team = await createTeam(app, owner.token);
    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id, "member")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, other.id, "member")).status).toBe(
      201,
    );
    const project = await createProject(app, owner.token, team.id, "Managed");
    const roles = await listProjectRoles(app, owner.token, project.id);
    const managerRole = roles.find((role) => role.preset === "manager")!;
    const memberRole = roles.find((role) => role.preset === "member")!;
    const viewerRole = roles.find((role) => role.preset === "viewer")!;

    const adminGrant = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: member.id, roleId: viewerRole.id }, admin.token),
    );
    expect(adminGrant.status).toBe(201);
    const granted = ((await adminGrant.json()) as { member: ProjectMemberDto }).member;

    const memberGrant = await app.request(
      `/api/projects/${project.id}/members`,
      jsonRequest({ userId: other.id, roleId: viewerRole.id }, member.token),
    );
    expect(memberGrant.status).toBe(403);

    const adminUpdate = await app.request(
      `/api/projects/${project.id}/members/${granted.id}`,
      methodRequest("PATCH", admin.token, { roleId: managerRole.id }),
    );
    expect(adminUpdate.status).toBe(200);
    let matrix = await getAccessMatrix(app, owner.token, team.id);
    expect(
      matrix.members
        .find((entry) => entry.userId === member.id)
        ?.access.find((entry) => entry.projectId === project.id),
    ).toMatchObject({ roleId: managerRole.id, rolePreset: "manager", source: "direct" });

    const adminRemove = await app.request(
      `/api/projects/${project.id}/members/${granted.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminRemove.status).toBe(200);
    matrix = await getAccessMatrix(app, owner.token, team.id);
    expect(matrix.members.find((entry) => entry.userId === member.id)?.access ?? []).toHaveLength(
      0,
    );

    const ownerMembership = (await listProjectMembers(app, owner.token, project.id)).find(
      (entry) => entry.userId === owner.id,
    );
    expect(ownerMembership).toBeDefined();
    const removeLastManager = await app.request(
      `/api/projects/${project.id}/members/${ownerMembership!.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeLastManager.status).toBe(409);
    expect(await removeLastManager.json()).toEqual({ error: "last_manager" });

    const lastOwnerDemote = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("PATCH", owner.token, { role: "admin" }),
    );
    expect(lastOwnerDemote.status).toBe(409);
    const lastOwnerRemove = await app.request(
      `/api/workspaces/${team.id}/members/${owner.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(lastOwnerRemove.status).toBe(409);
  });
});

describe("workspace groups", () => {
  it("manages groups and group memberships with owner/admin permissions", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const outsider = await register(app, "outsider@example.com", "Outsider");

    const team = await createTeam(app, owner.token);
    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id)).status).toBe(201);

    const memberCreate = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Nope" }, member.token),
    );
    expect(memberCreate.status).toBe(403);
    const outsiderCreate = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Nope" }, outsider.token),
    );
    expect(outsiderCreate.status).toBe(403);
    const invalidCreate = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "  " }, owner.token),
    );
    expect(invalidCreate.status).toBe(400);

    const createdByOwner = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "  Design  " }, owner.token),
    );
    expect(createdByOwner.status).toBe(201);
    const design = ((await createdByOwner.json()) as { group: GroupDto }).group;
    expect(design).toMatchObject({ workspaceId: team.id, name: "Design", memberCount: 0 });

    const createdByAdmin = await app.request(
      `/api/workspaces/${team.id}/groups`,
      jsonRequest({ name: "Ops" }, admin.token),
    );
    expect(createdByAdmin.status).toBe(201);
    const ops = ((await createdByAdmin.json()) as { group: GroupDto }).group;

    const memberList = await app.request(`/api/workspaces/${team.id}/groups`, {
      headers: authHeaders(member.token),
    });
    expect(memberList.status).toBe(200);
    const listed = (await memberList.json()) as { groups: GroupDto[] };
    expect(listed.groups.map((group) => group.id).sort()).toEqual([design.id, ops.id].sort());

    const outsiderList = await app.request(`/api/workspaces/${team.id}/groups`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(403);

    const renameByAdmin = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}`,
      methodRequest("PATCH", admin.token, { name: "Product Design" }),
    );
    expect(renameByAdmin.status).toBe(200);
    expect(await renameByAdmin.json()).toMatchObject({
      group: { id: design.id, name: "Product Design" },
    });
    const renameByMember = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}`,
      methodRequest("PATCH", member.token, { name: "Nope" }),
    );
    expect(renameByMember.status).toBe(403);
    const renameMissing = await app.request(
      `/api/workspaces/${team.id}/groups/missing`,
      methodRequest("PATCH", owner.token, { name: "Nope" }),
    );
    expect(renameMissing.status).toBe(404);
    expect(await renameMissing.json()).toEqual({ error: "group_not_found" });

    const addMember = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      jsonRequest({ userId: member.id }, owner.token),
    );
    expect(addMember.status).toBe(201);
    expect(await addMember.json()).toMatchObject({
      member: { groupId: design.id, userId: member.id },
    });

    const addDuplicate = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      jsonRequest({ userId: member.id }, admin.token),
    );
    expect(addDuplicate.status).toBe(409);
    expect(await addDuplicate.json()).toEqual({ error: "group_member_exists" });

    const addOutsider = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      jsonRequest({ userId: outsider.id }, owner.token),
    );
    expect(addOutsider.status).toBe(404);
    expect(await addOutsider.json()).toEqual({ error: "member_not_found" });

    const addByMember = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      jsonRequest({ userId: admin.id }, member.token),
    );
    expect(addByMember.status).toBe(403);

    const addAdminByAdmin = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      jsonRequest({ userId: admin.id }, admin.token),
    );
    expect(addAdminByAdmin.status).toBe(201);

    const groupMembers = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      { headers: authHeaders(member.token) },
    );
    expect(groupMembers.status).toBe(200);
    const groupMemberBody = (await groupMembers.json()) as { members: GroupMemberDto[] };
    expect(groupMemberBody.members.map((entry) => entry.userId).sort()).toEqual(
      [member.id, admin.id].sort(),
    );

    const outsiderGroupMembers = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      { headers: authHeaders(outsider.token) },
    );
    expect(outsiderGroupMembers.status).toBe(403);

    const removeMissing = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members/${owner.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeMissing.status).toBe(404);
    expect(await removeMissing.json()).toEqual({ error: "group_member_not_found" });

    const removeByMember = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members/${member.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(removeByMember.status).toBe(403);

    const removeByAdmin = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members/${member.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(removeByAdmin.status).toBe(200);

    const reAddForCascade = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      jsonRequest({ userId: member.id }, owner.token),
    );
    expect(reAddForCascade.status).toBe(201);
    const removeFromWorkspace = await app.request(
      `/api/workspaces/${team.id}/members/${member.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(removeFromWorkspace.status).toBe(200);
    const groupMembersAfterRemove = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      { headers: authHeaders(owner.token) },
    );
    const afterBody = (await groupMembersAfterRemove.json()) as {
      members: GroupMemberDto[];
    };
    expect(afterBody.members.map((entry) => entry.userId)).toEqual([admin.id]);

    const deleteByMember = await app.request(
      `/api/workspaces/${team.id}/groups/${ops.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(deleteByMember.status).toBe(403);
    const deleteByAdmin = await app.request(
      `/api/workspaces/${team.id}/groups/${ops.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(deleteByAdmin.status).toBe(200);

    const otherTeam = await createTeam(app, owner.token, "Other Team");
    const crossWorkspaceDeleteGroup = await app.request(
      `/api/workspaces/${otherTeam.id}/groups/${design.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(crossWorkspaceDeleteGroup.status).toBe(404);
    expect(await crossWorkspaceDeleteGroup.json()).toEqual({ error: "group_not_found" });

    const deleteDesign = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteDesign.status).toBe(200);
    const deletedMembers = await app.request(
      `/api/workspaces/${team.id}/groups/${design.id}/members`,
      { headers: authHeaders(owner.token) },
    );
    expect(deletedMembers.status).toBe(404);
  });
});

describe("workspace invite flow", () => {
  it("creates, lists and revokes invites without exposing token hashes", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const outsider = await register(app, "outsider@example.com", "Outsider");

    const team = await createTeam(app, owner.token);
    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id)).status).toBe(201);

    const created = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", expiresInHours: 24 }, owner.token),
    );
    expect(created.status).toBe(201);
    const invite = (await created.json()) as CreateInviteResponse;
    expect(invite).toMatchObject({
      workspaceId: team.id,
      role: "member",
      expiresAt: "2026-01-02T00:00:00.000Z",
      inviteUrl: `/invite/${invite.token}`,
    });
    expect(invite.token.length).toBeGreaterThan(20);

    const stored = db.prepare("SELECT token_hash FROM invites WHERE id = ?").get(invite.id) as
      { token_hash: string } | undefined;
    expect(stored?.token_hash).toBe(hashToken(invite.token));
    expect(JSON.stringify(db.prepare("SELECT * FROM invites").all())).not.toContain(invite.token);
    expect(JSON.stringify(db.prepare("SELECT * FROM sessions").all())).not.toContain(owner.token);

    const adminDeniedWorkspace = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "admin" }, admin.token),
    );
    expect(adminDeniedWorkspace.status).toBe(403);
    expect(await adminDeniedWorkspace.json()).toEqual({ error: "forbidden" });

    const adminDeniedLegacy = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: team.id, role: "admin" }, admin.token),
    );
    expect(adminDeniedLegacy.status).toBe(403);
    expect(await adminDeniedLegacy.json()).toEqual({ error: "forbidden" });

    const createdByAdmin = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member" }, admin.token),
    );
    expect(createdByAdmin.status).toBe(201);
    const adminMemberInvite = (await createdByAdmin.json()) as CreateInviteResponse;
    expect(adminMemberInvite.role).toBe("member");

    const createdAdminInviteByOwner = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "admin" }, owner.token),
    );
    expect(createdAdminInviteByOwner.status).toBe(201);
    const ownerAdminInvite = (await createdAdminInviteByOwner.json()) as CreateInviteResponse;
    expect(ownerAdminInvite.role).toBe("admin");

    const memberCreate = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member" }, member.token),
    );
    expect(memberCreate.status).toBe(403);
    const outsiderCreate = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member" }, outsider.token),
    );
    expect(outsiderCreate.status).toBe(403);
    const invalidRole = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "owner" }, owner.token),
    );
    expect(invalidRole.status).toBe(400);

    const list = await app.request(`/api/workspaces/${team.id}/invites`, {
      headers: authHeaders(admin.token),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { invites: WorkspaceInviteDto[] };
    expect(listBody.invites.map((entry) => entry.id).sort()).toEqual(
      [invite.id, adminMemberInvite.id, ownerAdminInvite.id].sort(),
    );
    const listJson = JSON.stringify(listBody);
    expect(listJson).not.toContain(invite.token);
    expect(listJson).not.toContain(hashToken(invite.token));
    expect(listJson).not.toContain("token_hash");

    const memberList = await app.request(`/api/workspaces/${team.id}/invites`, {
      headers: authHeaders(member.token),
    });
    expect(memberList.status).toBe(403);
    const outsiderList = await app.request(`/api/workspaces/${team.id}/invites`, {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderList.status).toBe(403);

    const revoke = await app.request(
      `/api/workspaces/${team.id}/invites/${invite.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(revoke.status).toBe(200);
    const revokedBody = (await revoke.json()) as { invite: WorkspaceInviteDto };
    expect(revokedBody.invite.revokedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(revokedBody.invite.usedAt).toBeNull();

    const revokeAgain = await app.request(
      `/api/workspaces/${team.id}/invites/${invite.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(revokeAgain.status).toBe(200);
    expect(((await revokeAgain.json()) as { invite: WorkspaceInviteDto }).invite.revokedAt).toBe(
      "2026-01-01T00:00:00.000Z",
    );

    const invitee = await register(app, "invitee@example.com", "Invitee");
    const acceptRevoked = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: invite.token }, invitee.token),
    );
    expect(acceptRevoked.status).toBe(410);
    expect(await acceptRevoked.json()).toEqual({ error: "invite_revoked" });

    const acceptActive = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: adminMemberInvite.token }, invitee.token),
    );
    expect(acceptActive.status).toBe(200);
    expect(await acceptActive.json()).toEqual({ workspaceId: team.id, role: "member" });

    const inviteeMembership = await listMembers(app, invitee.token, team.id);
    expect(inviteeMembership.find((entry) => entry.userId === invitee.id)?.role).toBe("member");

    const memberRevoke = await app.request(
      `/api/workspaces/${team.id}/invites/${ownerAdminInvite.id}`,
      methodRequest("DELETE", member.token),
    );
    expect(memberRevoke.status).toBe(403);
    const missingRevoke = await app.request(
      `/api/workspaces/${team.id}/invites/missing`,
      methodRequest("DELETE", owner.token),
    );
    expect(missingRevoke.status).toBe(404);
    expect(await missingRevoke.json()).toEqual({ error: "invite_not_found" });

    const otherTeam = await createTeam(app, owner.token, "Other Team");
    const crossWorkspaceRevoke = await app.request(
      `/api/workspaces/${otherTeam.id}/invites/${invite.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(crossWorkspaceRevoke.status).toBe(404);
    expect(await crossWorkspaceRevoke.json()).toEqual({ error: "invite_not_found" });

    const personal = (await listWorkspaces(app, owner.token)).find(
      (workspace) => workspace.kind === "personal",
    ) as WorkspaceDto;
    const personalCreate = await app.request(
      `/api/workspaces/${personal.id}/invites`,
      jsonRequest({ role: "member" }, owner.token),
    );
    expect(personalCreate.status).toBe(400);
    expect(await personalCreate.json()).toEqual({ error: "workspace_not_team" });
  });

  it("binds invites to a project role, previews without auth and guards project inputs", async () => {
    const { app, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token, "Studio");
    const project = await createProject(app, owner.token, team.id, "Alpha");
    const roles = await listProjectRoles(app, owner.token, project.id);
    const viewer = roles.find((role) => role.preset === "viewer");
    const memberRole = roles.find((role) => role.preset === "member");
    expect(viewer).toBeDefined();
    expect(memberRole).toBeDefined();

    const created = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest(
        {
          role: "member",
          projectId: project.id,
          projectRoleId: viewer!.id,
          expiresInHours: 24,
        },
        owner.token,
      ),
    );
    expect(created.status).toBe(201);
    const invite = (await created.json()) as CreateInviteResponse;
    expect(invite).toMatchObject({
      workspaceId: team.id,
      role: "member",
      projectId: project.id,
      projectName: "Alpha",
      projectRoleId: viewer!.id,
      projectRoleName: viewer!.name,
      projectRolePreset: "viewer",
      expiresAt: "2026-01-02T00:00:00.000Z",
    });

    const defaultProjectInviteResponse = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectId: project.id }, owner.token),
    );
    expect(defaultProjectInviteResponse.status).toBe(201);
    const defaultProjectInvite =
      (await defaultProjectInviteResponse.json()) as CreateInviteResponse;
    expect(defaultProjectInvite).toMatchObject({
      projectId: project.id,
      projectRoleId: memberRole!.id,
      projectRolePreset: "member",
    });

    const list = await app.request(`/api/workspaces/${team.id}/invites`, {
      headers: authHeaders(owner.token),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { invites: WorkspaceInviteDto[] };
    const listedInvite = listBody.invites.find((entry) => entry.id === invite.id);
    expect(listedInvite).toMatchObject({
      projectId: project.id,
      projectName: "Alpha",
      projectRoleId: viewer!.id,
      projectRoleName: viewer!.name,
      projectRolePreset: "viewer",
    });

    const previewResponse = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: invite.token }),
    );
    expect(previewResponse.status).toBe(200);
    const preview = (await previewResponse.json()) as InvitePreviewResponse;
    expect(preview).toEqual({
      workspaceName: "Studio",
      workspaceColor: null,
      workspaceIcon: null,
      role: "member",
      projectId: project.id,
      projectName: "Alpha",
      projectRoleId: viewer!.id,
      projectRoleName: viewer!.name,
      projectRolePreset: "viewer",
      expiresAt: "2026-01-02T00:00:00.000Z",
    });
    const previewJson = JSON.stringify(preview);
    expect(previewJson).not.toContain(invite.token);
    expect(previewJson).not.toContain(owner.email);
    expect(previewJson).not.toContain("token_hash");

    const otherTeam = await createTeam(app, owner.token, "Other");
    const otherProject = await createProject(app, owner.token, otherTeam.id, "OtherAlpha");
    const foreignProject = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectId: otherProject.id }, owner.token),
    );
    expect(foreignProject.status).toBe(400);
    const otherWorkspaceProject = await createProject(app, owner.token, team.id, "Beta");
    const foreignRole = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest(
        { role: "member", projectId: otherWorkspaceProject.id, projectRoleId: viewer!.id },
        owner.token,
      ),
    );
    expect(foreignRole.status).toBe(400);
    const roleWithoutProject = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectRoleId: viewer!.id }, owner.token),
    );
    expect(roleWithoutProject.status).toBe(400);

    const invalidPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: "not-a-real-token" }),
    );
    expect(invalidPreview.status).toBe(404);
    expect(await invalidPreview.json()).toEqual({ error: "invite_invalid" });

    clock.current = new Date("2026-01-02T01:00:00.000Z");
    const expiredPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: invite.token }),
    );
    expect(expiredPreview.status).toBe(410);
    expect(await expiredPreview.json()).toEqual({ error: "invite_expired" });
  });

  it("grants workspace and project access on accept and keeps used invites immutable", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token, "Studio");
    const project = await createProject(app, owner.token, team.id, "Alpha");
    const roles = await listProjectRoles(app, owner.token, project.id);
    const viewer = roles.find((role) => role.preset === "viewer");
    const memberRole = roles.find((role) => role.preset === "member");
    expect(viewer).toBeDefined();
    expect(memberRole).toBeDefined();

    const invitee = await register(app, "invitee@example.com", "Invitee");
    const created = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest(
        { role: "member", projectId: project.id, projectRoleId: viewer!.id },
        owner.token,
      ),
    );
    expect(created.status).toBe(201);
    const invite = (await created.json()) as CreateInviteResponse;

    const accepted = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: invite.token }, invitee.token),
    );
    expect(accepted.status).toBe(200);
    const acceptedBody = (await accepted.json()) as AcceptInviteResponse;
    expect(acceptedBody).toEqual({
      workspaceId: team.id,
      role: "member",
      projectId: project.id,
      projectRoleId: viewer!.id,
    });

    const projectMembers = await listProjectMembers(app, owner.token, project.id);
    const projectMember = projectMembers.find((member) => member.userId === invitee.id);
    expect(projectMember).toMatchObject({ roleId: viewer!.id, rolePreset: "viewer" });

    const usedPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: invite.token }),
    );
    expect(usedPreview.status).toBe(410);
    expect(await usedPreview.json()).toEqual({ error: "invite_used" });

    const revokeUsed = await app.request(
      `/api/workspaces/${team.id}/invites/${invite.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(revokeUsed.status).toBe(200);
    const revokedUsedBody = (await revokeUsed.json()) as { invite: WorkspaceInviteDto };
    expect(revokedUsedBody.invite.usedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(revokedUsedBody.invite.revokedAt).toBeNull();

    const existing = await register(app, "existing@example.com", "Existing");
    expect(
      (await addWorkspaceMember(app, owner.token, team.id, existing.id, "member")).status,
    ).toBe(201);
    const secondCreated = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectId: project.id }, owner.token),
    );
    expect(secondCreated.status).toBe(201);
    const secondInvite = (await secondCreated.json()) as CreateInviteResponse;
    expect(secondInvite.projectRoleId).toBe(memberRole!.id);
    const secondAccepted = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: secondInvite.token }, existing.token),
    );
    expect(secondAccepted.status).toBe(200);
    expect(await secondAccepted.json()).toEqual({
      workspaceId: team.id,
      role: "member",
      projectId: project.id,
      projectRoleId: memberRole!.id,
    });
    const updatedMembers = await listProjectMembers(app, owner.token, project.id);
    const existingProjectMember = updatedMembers.find((member) => member.userId === existing.id);
    expect(existingProjectMember).toMatchObject({ roleId: memberRole!.id, rolePreset: "member" });
  });

  it("rejects admin project bindings and clears terminal invite states", async () => {
    const { app, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const invitee = await register(app, "invitee@example.com", "Invitee");
    const other = await register(app, "other@example.com", "Other");
    const team = await createTeam(app, owner.token, "Studio");
    const project = await createProject(app, owner.token, team.id, "Alpha");

    for (const path of [`/api/workspaces/${team.id}/invites`, "/api/invites"]) {
      const body =
        path === "/api/invites"
          ? { workspaceId: team.id, role: "admin", projectId: project.id }
          : { role: "admin", projectId: project.id };
      const rejected = await app.request(path, jsonRequest(body, owner.token));
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toEqual({ error: "invalid_input" });
    }

    const adminInviteResponse = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "admin" }, owner.token),
    );
    expect(adminInviteResponse.status).toBe(201);
    const adminInvite = (await adminInviteResponse.json()) as CreateInviteResponse;
    expect(adminInvite).toMatchObject({ role: "admin", projectId: null });
    const adminPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: adminInvite.token }),
    );
    expect(adminPreview.status).toBe(200);
    expect(await adminPreview.json()).toMatchObject({ role: "admin", projectId: null });

    const revokedResponse = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectId: project.id }, owner.token),
    );
    expect(revokedResponse.status).toBe(201);
    const revokedInvite = (await revokedResponse.json()) as CreateInviteResponse;
    const revoke = await app.request(
      `/api/workspaces/${team.id}/invites/${revokedInvite.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(revoke.status).toBe(200);
    const revokedPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: revokedInvite.token }),
    );
    expect(revokedPreview.status).toBe(410);
    expect(await revokedPreview.json()).toEqual({ error: "invite_revoked" });
    const revokedAccept = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: revokedInvite.token }, invitee.token),
    );
    expect(revokedAccept.status).toBe(410);
    expect(await revokedAccept.json()).toEqual({ error: "invite_revoked" });

    const expiringResponse = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectId: project.id, expiresInHours: 1 }, owner.token),
    );
    expect(expiringResponse.status).toBe(201);
    const expiring = (await expiringResponse.json()) as CreateInviteResponse;
    clock.current = new Date("2026-01-01T02:00:00.000Z");
    const expiredPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: expiring.token }),
    );
    expect(expiredPreview.status).toBe(410);
    expect(await expiredPreview.json()).toEqual({ error: "invite_expired" });
    const expiredAccept = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: expiring.token }, invitee.token),
    );
    expect(expiredAccept.status).toBe(410);
    expect(await expiredAccept.json()).toEqual({ error: "invite_expired" });

    const activeResponse = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "member", projectId: project.id, expiresInHours: 24 }, owner.token),
    );
    expect(activeResponse.status).toBe(201);
    const active = (await activeResponse.json()) as CreateInviteResponse;
    const accepted = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: active.token }, invitee.token),
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      workspaceId: team.id,
      role: "member",
      projectId: project.id,
    });
    const usedPreview = await app.request(
      "/api/invites/preview",
      jsonRequest({ token: active.token }),
    );
    expect(usedPreview.status).toBe(410);
    expect(await usedPreview.json()).toEqual({ error: "invite_used" });
    const usedAccept = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: active.token }, other.token),
    );
    expect(usedAccept.status).toBe(410);
    expect(await usedAccept.json()).toEqual({ error: "invite_used" });
  });

  it("keeps the legacy /api/invites create and accept endpoints working", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const invitee = await register(app, "invitee@example.com", "Invitee");
    const team = await createTeam(app, owner.token);

    const created = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: team.id, role: "member", expiresInHours: 24 }, owner.token),
    );
    expect(created.status).toBe(201);
    const invite = (await created.json()) as CreateInviteResponse;
    expect(invite.workspaceId).toBe(team.id);

    const accepted = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: invite.token }, invitee.token),
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ workspaceId: team.id, role: "member" });

    const fetched = await app.request(`/api/workspaces/${team.id}`, {
      headers: authHeaders(invitee.token),
    });
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toMatchObject({
      workspace: { id: team.id, role: "member" },
    });
  });

  it("enforces guest read-only role, member management and private project isolation", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const member = await register(app, "member@example.com", "Member");
    const guest = await register(app, "guest@example.com", "Guest");
    const outsiderGuest = await register(app, "outside-guest@example.com", "Outside Guest");
    const team = await createTeam(app, owner.token);

    expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
      201,
    );
    expect((await addWorkspaceMember(app, owner.token, team.id, member.id, "member")).status).toBe(
      201,
    );
    const adminAddsGuest = await addWorkspaceMember(app, admin.token, team.id, guest.id, "guest");
    expect(adminAddsGuest.status).toBe(201);
    expect(await adminAddsGuest.json()).toMatchObject({
      member: { userId: guest.id, role: "guest" },
    });
    expect(
      (await addWorkspaceMember(app, admin.token, team.id, outsiderGuest.id, "guest")).status,
    ).toBe(201);
    expect(
      (
        await app.request(
          `/api/workspaces/${team.id}/members/${guest.id}`,
          methodRequest("PATCH", admin.token, { role: "member" }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/api/workspaces/${team.id}/members/${guest.id}`,
          methodRequest("PATCH", admin.token, { role: "guest" }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `/api/workspaces/${team.id}/members/${guest.id}`,
          methodRequest("PATCH", admin.token, { role: "admin" }),
        )
      ).status,
    ).toBe(403);

    const adminGuestInvite = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest({ role: "guest" }, admin.token),
    );
    expect(adminGuestInvite.status).toBe(201);
    expect(((await adminGuestInvite.json()) as CreateInviteResponse).role).toBe("guest");
    expect(
      (
        await app.request(
          `/api/workspaces/${team.id}/invites`,
          jsonRequest({ role: "admin" }, admin.token),
        )
      ).status,
    ).toBe(403);

    const mainProject = await createProject(app, owner.token, team.id, "Main");
    const privateProject = await createProject(app, owner.token, team.id, "Secret");
    const roles = await listProjectRoles(app, owner.token, mainProject.id);
    const managerRole = roles.find((role) => role.preset === "manager")!;
    const viewerRole = roles.find((role) => role.preset === "viewer")!;

    const guestGrant = await app.request(
      `/api/projects/${mainProject.id}/members`,
      jsonRequest({ userId: guest.id, roleId: managerRole.id }, owner.token),
    );
    expect(guestGrant.status).toBe(201);

    const visibleProjects = await app.request(`/api/workspaces/${team.id}/projects`, {
      headers: authHeaders(guest.token),
    });
    expect(visibleProjects.status).toBe(200);
    const visibleBody = (await visibleProjects.json()) as { projects: ProjectDto[] };
    expect(visibleBody.projects.map((project) => project.id)).toEqual([mainProject.id]);
    expect(JSON.stringify(visibleBody)).not.toContain("Secret");

    expect(
      (await app.request(`/api/projects/${mainProject.id}`, { headers: authHeaders(guest.token) }))
        .status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/projects/${privateProject.id}`, {
          headers: authHeaders(guest.token),
        })
      ).status,
    ).toBe(404);
    const permissionsResponse = await app.request(`/api/projects/${mainProject.id}/permissions`, {
      headers: authHeaders(guest.token),
    });
    expect(permissionsResponse.status).toBe(200);
    const permissionsBody = (await permissionsResponse.json()) as {
      permissions: {
        workspaceRole: string;
        projectFlags: Record<string, boolean>;
        taskFlags: { assigned: Record<string, boolean>; unassigned: Record<string, boolean> };
      };
    };
    expect(permissionsBody.permissions.workspaceRole).toBe("guest");
    expect(permissionsBody.permissions.projectFlags).toMatchObject({
      view_project: true,
      edit_tasks: false,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: false,
    });
    expect(permissionsBody.permissions.taskFlags.assigned.edit_tasks).toBe(false);
    expect(permissionsBody.permissions.taskFlags.assigned.comment).toBe(false);
    expect(
      (
        await app.request(`/api/projects/${privateProject.id}/permissions`, {
          headers: authHeaders(guest.token),
        })
      ).status,
    ).toBe(404);

    const matrixResponse = await app.request(`/api/workspaces/${team.id}/access-matrix`, {
      headers: authHeaders(guest.token),
    });
    expect(matrixResponse.status).toBe(200);
    const matrix = (await matrixResponse.json()) as WorkspaceAccessMatrixResponse;
    expect(matrix.canManage).toBe(false);
    expect(matrix.projects.map((project) => project.id)).toEqual([mainProject.id]);
    expect(
      matrix.members.find((entry) => entry.userId === guest.id)?.access[0]?.flags,
    ).toMatchObject({
      view_project: true,
      edit_tasks: false,
      manage_board: false,
      comment: false,
    });
    expect(
      (
        await app.request(`/api/workspaces/${team.id}/access-matrix`, {
          headers: authHeaders(outsiderGuest.token),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/projects/${privateProject.id}`, {
          headers: authHeaders(outsiderGuest.token),
        })
      ).status,
    ).toBe(404);

    const createTaskAsOwner = await app.request(
      `/api/projects/${mainProject.id}/tasks`,
      jsonRequest({ title: "Owner task" }, owner.token),
    );
    expect(createTaskAsOwner.status).toBe(201);
    const taskBody = (await createTaskAsOwner.json()) as { task: { id: string } };
    const createNoteAsOwner = await app.request(
      `/api/workspaces/${team.id}/notes`,
      jsonRequest({ title: "Owner note" }, owner.token),
    );
    expect(createNoteAsOwner.status).toBe(201);
    const noteBody = (await createNoteAsOwner.json()) as { note: { id: string } };
    const createPlaceAsOwner = await app.request(
      `/api/workspaces/${team.id}/places`,
      jsonRequest({ name: "Owner place" }, owner.token),
    );
    expect(createPlaceAsOwner.status).toBe(201);
    const placeBody = (await createPlaceAsOwner.json()) as { place: { id: string } };
    const createTagAsOwner = await app.request(
      `/api/workspaces/${team.id}/tags`,
      jsonRequest({ name: "Owner tag" }, owner.token),
    );
    expect(createTagAsOwner.status).toBe(201);
    const tagBody = (await createTagAsOwner.json()) as { tag: { id: string } };
    const createColumnAsOwner = await app.request(
      `/api/projects/${mainProject.id}/columns`,
      jsonRequest({ name: "Owner column" }, owner.token),
    );
    expect(createColumnAsOwner.status).toBe(201);
    const createViewAsOwner = await app.request(
      `/api/projects/${mainProject.id}/views`,
      jsonRequest({ name: "Owner view", kind: "board" }, owner.token),
    );
    expect(createViewAsOwner.status).toBe(201);
    const ownerViewBody = (await createViewAsOwner.json()) as { view: { id: string } };

    for (const path of [
      `/api/workspaces/${team.id}/members`,
      `/api/workspaces/${team.id}/access-matrix`,
      `/api/projects/${mainProject.id}/columns`,
      `/api/projects/${mainProject.id}/tasks`,
      `/api/tasks/${taskBody.task.id}`,
      `/api/tasks/${taskBody.task.id}/comments`,
      `/api/workspaces/${team.id}/notes`,
      `/api/notes/${noteBody.note.id}`,
      `/api/workspaces/${team.id}/places`,
      `/api/places/${placeBody.place.id}`,
      `/api/workspaces/${team.id}/tags`,
      `/api/workspaces/${team.id}/fields`,
      `/api/workspaces/${team.id}/views`,
      `/api/projects/${mainProject.id}/views`,
      `/api/views/${ownerViewBody.view.id}`,
      `/api/projects/${mainProject.id}/automations/settings`,
      `/api/calendar/events?workspaceId=${team.id}`,
    ]) {
      const response = await app.request(path, { headers: authHeaders(guest.token) });
      expect(response.status, path).toBe(200);
    }

    const forbiddenWrites: [string, RequestInit][] = [
      [`/api/workspaces/${team.id}/projects`, jsonRequest({ name: "Guest project" }, guest.token)],
      [`/api/projects/${mainProject.id}`, methodRequest("PATCH", guest.token, { name: "Changed" })],
      [`/api/projects/${mainProject.id}`, methodRequest("DELETE", guest.token)],
      [`/api/workspaces/${team.id}`, methodRequest("PATCH", guest.token, { background: "aurora" })],
      [
        `/api/projects/${mainProject.id}/columns`,
        jsonRequest({ name: "Guest column" }, guest.token),
      ],
      [
        `/api/projects/${mainProject.id}/columns/col-x`,
        methodRequest("PATCH", guest.token, { name: "Guest column" }),
      ],
      [`/api/projects/${mainProject.id}/tasks`, jsonRequest({ title: "Guest task" }, guest.token)],
      [`/api/tasks/${taskBody.task.id}`, methodRequest("PATCH", guest.token, { title: "Guest" })],
      [`/api/tasks/${taskBody.task.id}/complete`, methodRequest("POST", guest.token)],
      [`/api/tasks/${taskBody.task.id}/uncomplete`, methodRequest("POST", guest.token)],
      [`/api/tasks/${taskBody.task.id}`, methodRequest("DELETE", guest.token)],
      [
        `/api/tasks/${taskBody.task.id}/comments`,
        jsonRequest({ body: "Guest comment" }, guest.token),
      ],
      [
        `/api/tasks/${taskBody.task.id}/checklists`,
        jsonRequest({ title: "Guest checklist" }, guest.token),
      ],
      [`/api/workspaces/${team.id}/notes`, jsonRequest({ title: "Guest note" }, guest.token)],
      [`/api/notes/${noteBody.note.id}`, methodRequest("PATCH", guest.token, { title: "Guest" })],
      [`/api/notes/${noteBody.note.id}`, methodRequest("DELETE", guest.token)],
      [`/api/workspaces/${team.id}/places`, jsonRequest({ name: "Guest place" }, guest.token)],
      [`/api/places/${placeBody.place.id}`, methodRequest("PATCH", guest.token, { name: "Guest" })],
      [`/api/places/${placeBody.place.id}`, methodRequest("DELETE", guest.token)],
      [`/api/workspaces/${team.id}/tags`, jsonRequest({ name: "Guest tag" }, guest.token)],
      [
        `/api/workspaces/${team.id}/tags/${tagBody.tag.id}`,
        methodRequest("PATCH", guest.token, { name: "Guest tag" }),
      ],
      [`/api/workspaces/${team.id}/tags/${tagBody.tag.id}`, methodRequest("DELETE", guest.token)],
      [
        `/api/workspaces/${team.id}/fields`,
        jsonRequest({ name: "Guest field", type: "text" }, guest.token),
      ],
      [
        `/api/projects/${mainProject.id}/views`,
        jsonRequest({ name: "Guest view", kind: "board" }, guest.token),
      ],
      [
        `/api/workspaces/${team.id}/views`,
        jsonRequest({ name: "Guest workspace view", kind: "table" }, guest.token),
      ],
      [
        `/api/views/${ownerViewBody.view.id}`,
        methodRequest("PATCH", guest.token, { name: "Guest view edit" }),
      ],
      [`/api/views/${ownerViewBody.view.id}`, methodRequest("DELETE", guest.token)],
      [
        `/api/projects/${mainProject.id}/automations/settings`,
        methodRequest("PUT", guest.token, {}),
      ],
      [
        `/api/projects/${mainProject.id}/automations/settings`,
        methodRequest("PATCH", guest.token, {}),
      ],
      [
        `/api/projects/${mainProject.id}/members`,
        jsonRequest({ userId: outsiderGuest.id, roleId: viewerRole.id }, guest.token),
      ],
      [
        `/api/projects/${mainProject.id}/roles`,
        jsonRequest({ name: "Guest role", flags: {} }, guest.token),
      ],
      [
        `/api/workspaces/${team.id}/members`,
        jsonRequest({ userId: outsiderGuest.id, role: "member" }, guest.token),
      ],
      [
        `/api/workspaces/${team.id}/members/${guest.id}`,
        methodRequest("PATCH", guest.token, { role: "admin" }),
      ],
      [`/api/workspaces/${team.id}/members/${member.id}`, methodRequest("DELETE", guest.token)],
      [`/api/workspaces/${team.id}/invites`, jsonRequest({ role: "member" }, guest.token)],
      [`/api/workspaces/${team.id}/invites/i-x`, methodRequest("DELETE", guest.token)],
      [`/api/workspaces/${team.id}/groups`, jsonRequest({ name: "Guest group" }, guest.token)],
      [`/api/workspaces/${team.id}/groups/g-x`, methodRequest("DELETE", guest.token)],
      [
        `/api/calendar/subscriptions?workspaceId=${team.id}`,
        jsonRequest({ name: "Guest calendar", url: "https://example.com/guest.ics" }, guest.token),
      ],
      [
        `/api/calendar/feed-tokens?workspaceId=${team.id}`,
        jsonRequest({ label: "Guest" }, guest.token),
      ],
      [`/api/projects/${mainProject.id}/wallpaper`, methodRequest("POST", guest.token)],
    ];
    for (const [path, init] of forbiddenWrites) {
      const response = await app.request(path, init);
      expect(response.status, `${init.method ?? "GET"} ${path}`).toBe(403);
    }

    // Member and owner/admin keep their previous behavior.
    const memberProject = await createProject(app, owner.token, team.id, "Member project");
    expect(memberProject.id).toBeTruthy();
    const memberTask = await app.request(
      `/api/projects/${memberProject.id}/tasks`,
      jsonRequest({ title: "Member task" }, owner.token),
    );
    expect(memberTask.status).toBe(201);
  });

  it("accepts a guest invite with project binding without granting write access", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const invitee = await register(app, "invitee@example.com", "Invitee");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, "Guest invite project");
    const privateProject = await createProject(app, owner.token, team.id, "Private invite target");
    const roles = await listProjectRoles(app, owner.token, project.id);
    const managerRole = roles.find((role) => role.preset === "manager")!;
    const created = await app.request(
      `/api/workspaces/${team.id}/invites`,
      jsonRequest(
        {
          role: "guest",
          projectId: project.id,
          projectRoleId: managerRole.id,
          expiresInHours: 24,
        },
        owner.token,
      ),
    );
    expect(created.status).toBe(201);
    const invite = (await created.json()) as CreateInviteResponse;
    expect(invite.role).toBe("guest");
    expect(invite.projectRolePreset).toBe("manager");

    const accepted = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: invite.token }, invitee.token),
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      workspaceId: team.id,
      role: "guest",
      projectId: project.id,
    });

    const readProject = await app.request(`/api/projects/${project.id}`, {
      headers: authHeaders(invitee.token),
    });
    expect(readProject.status).toBe(200);
    const hiddenPrivate = await app.request(`/api/projects/${privateProject.id}`, {
      headers: authHeaders(invitee.token),
    });
    expect(hiddenPrivate.status).toBe(404);
    const permissions = await app.request(`/api/projects/${project.id}/permissions`, {
      headers: authHeaders(invitee.token),
    });
    expect(permissions.status).toBe(200);
    expect(await permissions.json()).toMatchObject({
      permissions: {
        workspaceRole: "guest",
        projectFlags: { view_project: true, edit_tasks: false, manage_board: false },
      },
    });
    const writeAttempt = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("PATCH", invitee.token, { name: "Changed by guest" }),
    );
    expect(writeAttempt.status).toBe(403);
  });

  describe("workspace wallpapers", () => {
    const PNG_FIXTURE = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const JPEG_FIXTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    const uploadWorkspaceWallpaper = (
      app: App,
      token: string,
      workspaceId: string,
      bytes: Uint8Array,
      contentType = "image/png",
    ) =>
      app.request(`/api/workspaces/${workspaceId}/wallpaper`, {
        method: "POST",
        headers: { "content-type": contentType, ...authHeaders(token) },
        body: bytes,
      });

    const getWorkspaceWallpaper = (
      app: App,
      token: string,
      workspaceId: string,
      headers: Record<string, string> = {},
    ) =>
      app.request(`/api/workspaces/${workspaceId}/wallpaper`, {
        headers: { ...authHeaders(token), ...headers },
      });

    const deleteWorkspaceWallpaper = (app: App, token: string, workspaceId: string) =>
      app.request(`/api/workspaces/${workspaceId}/wallpaper`, {
        method: "DELETE",
        headers: authHeaders(token),
      });

    const workspaceWallpaperKey = (db: DatabaseSync, workspaceId: string): string | null => {
      const row = db
        .prepare("SELECT storage_key FROM workspace_wallpapers WHERE workspace_id = ?")
        .get(workspaceId) as { storage_key: string } | undefined;
      return row?.storage_key ?? null;
    };

    it("supports owner/admin upload, read, preset changes and cleanup", async () => {
      const { app, db, wallpapersDir } = setup();
      const owner = await register(app, "owner@example.com", "Owner");
      const admin = await register(app, "admin@example.com", "Admin");
      const member = await register(app, "member@example.com", "Member");
      const outsider = await register(app, "outsider@example.com", "Outsider");
      const team = await createTeam(app, owner.token);
      expect((await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin")).status).toBe(
        201,
      );
      expect(
        (await addWorkspaceMember(app, owner.token, team.id, member.id, "member")).status,
      ).toBe(201);

      const memberUpload = await uploadWorkspaceWallpaper(app, member.token, team.id, PNG_FIXTURE);
      expect(memberUpload.status).toBe(403);
      const outsiderUpload = await uploadWorkspaceWallpaper(
        app,
        outsider.token,
        team.id,
        PNG_FIXTURE,
      );
      expect(outsiderUpload.status).toBe(403);

      const pngResponse = await uploadWorkspaceWallpaper(app, admin.token, team.id, PNG_FIXTURE);
      expect(pngResponse.status).toBe(200);
      const pngBody = (await pngResponse.json()) as WorkspaceWallpaperResponse;
      expect(pngBody.workspace.background).toBe(`upload:workspace:${team.id}`);
      expect(pngBody.wallpaper).toMatchObject({
        mime: "image/png",
        size: PNG_FIXTURE.length,
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      expect(pngBody.wallpaper.url).toBe(
        `/api/workspaces/${team.id}/wallpaper?v=${pngBody.wallpaper.checksum}`,
      );
      const pngKey = workspaceWallpaperKey(db, team.id);
      expect(pngKey).toBeTruthy();
      expect(existsSync(join(wallpapersDir, pngKey!))).toBe(true);
      expect(readdirSync(wallpapersDir)).toHaveLength(1);

      const getResponse = await getWorkspaceWallpaper(app, member.token, team.id);
      expect(getResponse.status).toBe(200);
      expect(getResponse.headers.get("content-type")).toBe("image/png");
      expect(getResponse.headers.get("etag")).toBe(`"${pngBody.wallpaper.checksum}"`);
      expect(getResponse.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await getResponse.arrayBuffer())).toEqual(PNG_FIXTURE);
      const cached = await getWorkspaceWallpaper(app, member.token, team.id, {
        "if-none-match": `"${pngBody.wallpaper.checksum}"`,
      });
      expect(cached.status).toBe(304);
      expect((await getWorkspaceWallpaper(app, outsider.token, team.id)).status).toBe(403);

      const memberPatch = await app.request(
        `/api/workspaces/${team.id}`,
        methodRequest("PATCH", member.token, { background: "sunset" }),
      );
      expect(memberPatch.status).toBe(403);
      const forgedMarker = await app.request(
        `/api/workspaces/${team.id}`,
        methodRequest("PATCH", owner.token, { background: `upload:workspace:${team.id}` }),
      );
      expect(forgedMarker.status).toBe(400);
      expect(await forgedMarker.json()).toEqual({ error: "invalid_input" });

      const presetPatch = await app.request(
        `/api/workspaces/${team.id}`,
        methodRequest("PATCH", admin.token, { background: "sunset" }),
      );
      expect(presetPatch.status).toBe(200);
      expect(((await presetPatch.json()) as { workspace: WorkspaceDto }).workspace.background).toBe(
        "sunset",
      );
      expect(workspaceWallpaperKey(db, team.id)).toBeNull();
      expect(existsSync(join(wallpapersDir, pngKey!))).toBe(false);

      const jpegResponse = await uploadWorkspaceWallpaper(
        app,
        owner.token,
        team.id,
        JPEG_FIXTURE,
        "image/jpeg",
      );
      expect(jpegResponse.status).toBe(200);
      const jpegKey = workspaceWallpaperKey(db, team.id);
      expect(jpegKey).toBeTruthy();
      expect(existsSync(join(wallpapersDir, jpegKey!))).toBe(true);

      const memberDelete = await deleteWorkspaceWallpaper(app, member.token, team.id);
      expect(memberDelete.status).toBe(403);
      const deleteResponse = await deleteWorkspaceWallpaper(app, admin.token, team.id);
      expect(deleteResponse.status).toBe(200);
      expect(
        ((await deleteResponse.json()) as { workspace: WorkspaceDto }).workspace.background,
      ).toBeNull();
      expect(workspaceWallpaperKey(db, team.id)).toBeNull();
      expect(existsSync(join(wallpapersDir, jpegKey!))).toBe(false);
      expect((await getWorkspaceWallpaper(app, member.token, team.id)).status).toBe(404);
      const repeatDelete = await deleteWorkspaceWallpaper(app, admin.token, team.id);
      expect(repeatDelete.status).toBe(404);
      expect(await repeatDelete.json()).toEqual({ error: "wallpaper_not_found" });

      const cleanupUpload = await uploadWorkspaceWallpaper(app, owner.token, team.id, PNG_FIXTURE);
      expect(cleanupUpload.status).toBe(200);
      const cleanupKey = workspaceWallpaperKey(db, team.id);
      expect(cleanupKey).toBeTruthy();
      expect(existsSync(join(wallpapersDir, cleanupKey!))).toBe(true);
      const deleteWorkspaceResponse = await app.request(`/api/workspaces/${team.id}`, {
        method: "DELETE",
        headers: authHeaders(owner.token),
      });
      expect(deleteWorkspaceResponse.status).toBe(200);
      expect(workspaceWallpaperKey(db, team.id)).toBeNull();
      expect(existsSync(join(wallpapersDir, cleanupKey!))).toBe(false);
    });

    it("validates wallpaper payloads and supports personal workspace backgrounds for owner only", async () => {
      const { app, db, wallpapersDir } = setup();
      const owner = await register(app, "owner@example.com", "Owner");
      const outsider = await register(app, "outsider@example.com", "Outsider");
      const team = await createTeam(app, owner.token);

      const wrongType = await uploadWorkspaceWallpaper(
        app,
        owner.token,
        team.id,
        PNG_FIXTURE,
        "image/jpeg",
      );
      expect(wrongType.status).toBe(400);
      expect(await wrongType.json()).toEqual({ error: "wallpaper_type_invalid" });
      expect(workspaceWallpaperKey(db, team.id)).toBeNull();

      const personal = (await listWorkspaces(app, owner.token)).find(
        (workspace) => workspace.kind === "personal",
      ) as WorkspaceDto;
      const personalUpload = await uploadWorkspaceWallpaper(
        app,
        owner.token,
        personal.id,
        PNG_FIXTURE,
      );
      expect(personalUpload.status).toBe(200);
      const personalKey = workspaceWallpaperKey(db, personal.id);
      expect(personalKey).toBeTruthy();
      expect((await getWorkspaceWallpaper(app, owner.token, personal.id)).status).toBe(200);
      expect((await getWorkspaceWallpaper(app, outsider.token, personal.id)).status).toBe(404);
      expect((await deleteWorkspaceWallpaper(app, outsider.token, personal.id)).status).toBe(404);
      expect((await deleteWorkspaceWallpaper(app, owner.token, personal.id)).status).toBe(200);
      expect(workspaceWallpaperKey(db, personal.id)).toBeNull();
      const personalPatch = await app.request(
        `/api/workspaces/${personal.id}`,
        methodRequest("PATCH", owner.token, { background: "sunset" }),
      );
      expect(personalPatch.status).toBe(200);
      expect(await personalPatch.json()).toMatchObject({
        workspace: { id: personal.id, background: "sunset" },
      });
      expect(existsSync(join(wallpapersDir, personalKey!))).toBe(false);
    });
  });
});
