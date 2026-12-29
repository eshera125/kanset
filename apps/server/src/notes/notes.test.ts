import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  NoteDto,
  NoteLinkDto,
  NoteListResponse,
  ProjectDto,
  ProjectRoleDto,
  TaskDto,
  WorkspaceDto,
  WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (): { app: App; db: DatabaseSync; clock: { current: Date } } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-notes-"));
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

const listRoles = async (app: App, token: string, projectId: string): Promise<ProjectRoleDto[]> => {
  const response = await app.request(`/api/projects/${projectId}/roles`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { roles: ProjectRoleDto[] }).roles;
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

const createWorkspaceNote = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<NoteDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/notes`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { note: NoteDto }).note;
};

const createProjectNote = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<NoteDto> => {
  const response = await app.request(`/api/projects/${projectId}/notes`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { note: NoteDto }).note;
};

const getNote = async (app: App, token: string, noteId: string): Promise<NoteDto> => {
  const response = await app.request(`/api/notes/${noteId}`, { headers: authHeaders(token) });
  expect(response.status).toBe(200);
  return ((await response.json()) as { note: NoteDto }).note;
};

const getJson = async <T>(app: App, path: string, token: string): Promise<T> => {
  const response = await app.request(path, { headers: authHeaders(token) });
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};

describe("notes REST API", () => {
  it("creates, searches, pins, paginates and enforces permissions", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const own = await register(app, "own@example.com", "Own");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, viewer.id);
    await addWorkspaceMember(app, owner.token, team.id, own.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Docs",
      prefix: "DOC",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );
    await addProjectMember(
      app,
      owner.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own notes viewer",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, own.id, ownRole.id);

    const personalResponse = await app.request("/api/workspaces", {
      headers: authHeaders(owner.token),
    });
    const personalBody = (await personalResponse.json()) as { workspaces: WorkspaceDto[] };
    const personal = personalBody.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeTruthy();
    const personalCreate = await app.request(
      `/api/workspaces/${personal?.id ?? ""}/notes`,
      jsonRequest({ title: "Personal note" }, owner.token),
    );
    expect(personalCreate.status).toBe(201);
    const personalNote = ((await personalCreate.json()) as { note: { id: string } }).note;
    const outsiderPersonalList = await app.request(`/api/workspaces/${personal?.id ?? ""}/notes`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderPersonalList.status).toBe(404);
    const outsiderPersonalNote = await app.request(`/api/notes/${personalNote.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderPersonalNote.status).toBe(404);

    const outsiderList = await app.request(`/api/workspaces/${team.id}/notes`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderList.status).toBe(403);
    const outsiderNote = await createWorkspaceNote(app, owner.token, team.id, { title: "Hidden" });
    const outsiderGet = await app.request(`/api/notes/${outsiderNote.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderGet.status).toBe(404);
    expect(await outsiderGet.json()).toEqual({ error: "note_not_found" });
    const missingWorkspace = await app.request("/api/workspaces/missing/notes", {
      headers: authHeaders(owner.token),
    });
    expect(missingWorkspace.status).toBe(404);

    const badProjectId = await app.request(
      `/api/workspaces/${team.id}/notes`,
      jsonRequest({ title: "Nope", projectId: project.id }, owner.token),
    );
    expect(badProjectId.status).toBe(400);
    const emptyTitle = await app.request(
      `/api/workspaces/${team.id}/notes`,
      jsonRequest({ title: "   " }, owner.token),
    );
    expect(emptyTitle.status).toBe(400);

    const ownerNote = await createWorkspaceNote(app, owner.token, team.id, {
      title: "Owner note",
      body: "hello world",
    });
    expect(ownerNote.projectId).toBeNull();
    expect(ownerNote.createdBy).toBe(owner.id);
    expect(ownerNote.pinned).toBe(false);
    const aliceNote = await createWorkspaceNote(app, alice.token, team.id, {
      title: "Alice note",
      body: "Привет Мир",
    });

    await getNote(app, alice.token, ownerNote.id);
    const alicePatchOwner = await app.request(
      `/api/notes/${ownerNote.id}`,
      methodRequest("PATCH", alice.token, { title: "Hijack" }),
    );
    expect(alicePatchOwner.status).toBe(403);
    const ownerPatchAlice = await app.request(
      `/api/notes/${aliceNote.id}`,
      methodRequest("PATCH", owner.token, { pinned: true }),
    );
    expect(ownerPatchAlice.status).toBe(200);
    expect(((await ownerPatchAlice.json()) as { note: NoteDto }).note.pinned).toBe(true);

    const projectNoteA = await createProjectNote(app, owner.token, project.id, {
      title: "Project A",
      body: "Alpha beta",
    });
    const projectNoteB = await createProjectNote(app, alice.token, project.id, {
      title: "Project B",
      body: "Гамма луна",
      pinned: true,
    });
    expect(projectNoteA.projectId).toBe(project.id);

    const viewerList = await getJson<NoteListResponse>(
      app,
      `/api/projects/${project.id}/notes`,
      viewer.token,
    );
    expect(viewerList.total).toBe(2);
    expect(viewerList.notes.map((note) => note.id).sort()).toEqual(
      [projectNoteA.id, projectNoteB.id].sort(),
    );
    const viewerCreate = await app.request(
      `/api/projects/${project.id}/notes`,
      jsonRequest({ title: "Viewer note" }, viewer.token),
    );
    expect(viewerCreate.status).toBe(403);
    const viewerPatch = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", viewer.token, { title: "Nope" }),
    );
    expect(viewerPatch.status).toBe(403);
    const viewerDelete = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("DELETE", viewer.token),
    );
    expect(viewerDelete.status).toBe(403);

    const memberPatch = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", alice.token, { body: "updated by member" }),
    );
    expect(memberPatch.status).toBe(200);
    expect(((await memberPatch.json()) as { note: NoteDto }).note.body).toBe("updated by member");

    const bobNoteGet = await app.request(`/api/notes/${projectNoteA.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(bobNoteGet.status).toBe(404);
    const bobProjectList = await app.request(`/api/projects/${project.id}/notes`, {
      headers: authHeaders(bob.token),
    });
    expect(bobProjectList.status).toBe(404);

    await getNote(app, own.token, projectNoteA.id);
    const ownPatch = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", own.token, { title: "Own edit" }),
    );
    expect(ownPatch.status).toBe(403);
    const ownCreate = await app.request(
      `/api/projects/${project.id}/notes`,
      jsonRequest({ title: "Own note" }, own.token),
    );
    expect(ownCreate.status).toBe(403);

    const searchOwner = await getJson<NoteListResponse>(
      app,
      `/api/workspaces/${team.id}/notes?q=OWNER`,
      owner.token,
    );
    expect(searchOwner.notes.map((note) => note.id)).toEqual([ownerNote.id]);
    expect(searchOwner.total).toBe(1);
    const searchCyrillic = await getJson<NoteListResponse>(
      app,
      `/api/workspaces/${team.id}/notes?q=${encodeURIComponent("ПРИВЕТ")}`,
      alice.token,
    );
    expect(searchCyrillic.notes.map((note) => note.id)).toEqual([aliceNote.id]);

    const pinnedOnly = await getJson<NoteListResponse>(
      app,
      `/api/workspaces/${team.id}/notes?pinned=true`,
      owner.token,
    );
    expect(pinnedOnly.notes.map((note) => note.id).sort()).toEqual(
      [aliceNote.id, projectNoteB.id].sort(),
    );
    expect(pinnedOnly.notes[0]?.pinned).toBe(true);

    const page = await getJson<NoteListResponse>(
      app,
      `/api/workspaces/${team.id}/notes?limit=1&offset=1`,
      owner.token,
    );
    expect(page.notes).toHaveLength(1);
    expect(page.limit).toBe(1);
    expect(page.offset).toBe(1);
    expect(page.total).toBe(5);

    const projectOnly = await getJson<NoteListResponse>(
      app,
      `/api/workspaces/${team.id}/notes?projectId=${project.id}`,
      viewer.token,
    );
    expect(projectOnly.notes.map((note) => note.id).sort()).toEqual(
      [projectNoteA.id, projectNoteB.id].sort(),
    );

    const otherTeam = await createTeam(app, owner.token, "Other team");
    const otherProject = await createProject(app, owner.token, otherTeam.id, {
      name: "Foreign",
      prefix: "FRG",
    });
    const hiddenProjectFilter = await app.request(
      `/api/workspaces/${team.id}/notes?projectId=${otherProject.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(hiddenProjectFilter.status).toBe(404);

    const badQuery = await app.request(`/api/workspaces/${team.id}/notes?limit=0`, {
      headers: authHeaders(owner.token),
    });
    expect(badQuery.status).toBe(400);
    const badPinned = await app.request(`/api/workspaces/${team.id}/notes?pinned=maybe`, {
      headers: authHeaders(owner.token),
    });
    expect(badPinned.status).toBe(400);

    const moveStandalone = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", owner.token, { projectId: null }),
    );
    expect(moveStandalone.status).toBe(200);
    expect(((await moveStandalone.json()) as { note: NoteDto }).note.projectId).toBeNull();
    const alicePatchMoved = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", alice.token, { title: "Moved" }),
    );
    expect(alicePatchMoved.status).toBe(403);
    const moveBack = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", owner.token, { projectId: project.id }),
    );
    expect(moveBack.status).toBe(200);
    expect(((await moveBack.json()) as { note: NoteDto }).note.projectId).toBe(project.id);

    const moveForeign = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", owner.token, { projectId: otherProject.id }),
    );
    expect(moveForeign.status).toBe(404);
    const moveForeignMembership = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("PATCH", alice.token, { projectId: otherProject.id }),
    );
    expect(moveForeignMembership.status).toBe(404);

    const deleteNote = await app.request(
      `/api/notes/${projectNoteA.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteNote.status).toBe(200);
    expect(await deleteNote.json()).toEqual({ ok: true });
    const getDeleted = await app.request(`/api/notes/${projectNoteA.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(getDeleted.status).toBe(404);
    const deleteOwn = await app.request(
      `/api/notes/${aliceNote.id}`,
      methodRequest("DELETE", alice.token),
    );
    expect(deleteOwn.status).toBe(200);
    const deleteAliceByAlice = await createWorkspaceNote(app, alice.token, team.id, {
      title: "Alice second",
    });
    const aliceDeleteOwn = await app.request(
      `/api/notes/${deleteAliceByAlice.id}`,
      methodRequest("DELETE", alice.token),
    );
    expect(aliceDeleteOwn.status).toBe(200);
  });

  it("resolves wiki links and returns outgoing links and backlinks", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    const project = await createProject(app, owner.token, team.id, { name: "Wiki", prefix: "WIK" });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );
    const task = await createTask(app, owner.token, project.id, { title: "Wiki task" });
    expect(task.humanId).toBe("WIK-1");
    const targetNote = await createProjectNote(app, owner.token, project.id, {
      title: "Target Note",
    });
    const looseNote = await createWorkspaceNote(app, owner.token, team.id, {
      title: "Loose Note",
    });

    const projectBody =
      `[[note:${targetNote.id}]] [[task:${task.id}]] [[project:${project.id}]] ` +
      `[[${task.humanId}]] [[Target Note]] [[Loose Note]] [[note:missing]] [[bogus]]`;
    const sourceNote = await createProjectNote(app, owner.token, project.id, {
      title: "Source",
      body: projectBody,
    });
    const outgoing = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${sourceNote.id}/links`,
      owner.token,
    );
    expect(outgoing.links.map((link) => [link.targetKind, link.targetId])).toEqual([
      ["note", targetNote.id],
      ["task", task.id],
      ["project", project.id],
    ]);
    expect(outgoing.links[0]?.raw).toBe(`[[note:${targetNote.id}]]`);
    expect(outgoing.links[0]?.position).toBe(0);

    const noteBacklinks = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${targetNote.id}/backlinks`,
      owner.token,
    );
    expect(noteBacklinks.links.map((link) => link.sourceNoteId)).toEqual([sourceNote.id]);
    const taskBacklinks = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/tasks/${task.id}/backlinks`,
      owner.token,
    );
    expect(taskBacklinks.links).toHaveLength(1);
    expect(taskBacklinks.links[0]?.sourceNoteId).toBe(sourceNote.id);
    const projectBacklinks = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/projects/${project.id}/backlinks`,
      owner.token,
    );
    expect(projectBacklinks.links).toHaveLength(1);
    expect(projectBacklinks.links[0]?.sourceNoteId).toBe(sourceNote.id);

    const standaloneSource = await createWorkspaceNote(app, owner.token, team.id, {
      title: "Standalone Source",
      body: `[[Target Note]] [[Loose Note]] [[${task.humanId}]]`,
    });
    const standaloneLinks = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${standaloneSource.id}/links`,
      owner.token,
    );
    expect(standaloneLinks.links.map((link) => [link.targetKind, link.targetId])).toEqual([
      ["note", looseNote.id],
      ["task", task.id],
    ]);
    const targetBacklinksAfter = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${targetNote.id}/backlinks`,
      owner.token,
    );
    expect(targetBacklinksAfter.links.map((link) => link.sourceNoteId)).toEqual([sourceNote.id]);

    const renameTarget = await app.request(
      `/api/notes/${targetNote.id}`,
      methodRequest("PATCH", owner.token, { title: "Renamed Target" }),
    );
    expect(renameTarget.status).toBe(200);
    const idLinkAfterRename = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${sourceNote.id}/links`,
      owner.token,
    );
    expect(idLinkAfterRename.links.some((link) => link.targetId === targetNote.id)).toBe(true);

    const renameLoose = await app.request(
      `/api/notes/${looseNote.id}`,
      methodRequest("PATCH", owner.token, { title: "Loose Renamed" }),
    );
    expect(renameLoose.status).toBe(200);
    const looseBacklinksAfterRename = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${looseNote.id}/backlinks`,
      owner.token,
    );
    expect(looseBacklinksAfterRename.links).toEqual([]);

    const deleteTask = await app.request(
      `/api/tasks/${task.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteTask.status).toBe(200);
    const taskGone = await app.request(`/api/tasks/${task.id}/backlinks`, {
      headers: authHeaders(owner.token),
    });
    expect(taskGone.status).toBe(404);
    const linksAfterTaskDelete = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${sourceNote.id}/links`,
      owner.token,
    );
    expect(linksAfterTaskDelete.links.some((link) => link.targetKind === "task")).toBe(false);

    const deleteTarget = await app.request(
      `/api/notes/${targetNote.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteTarget.status).toBe(200);
    const linksAfterNoteDelete = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${sourceNote.id}/links`,
      owner.token,
    );
    expect(linksAfterNoteDelete.links.some((link) => link.targetKind === "note")).toBe(false);

    const deleteProject = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteProject.status).toBe(200);
    const keptNote = await getNote(app, owner.token, sourceNote.id);
    expect(keptNote.projectId).toBeNull();
    const linksAfterProjectDelete = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${sourceNote.id}/links`,
      owner.token,
    );
    expect(linksAfterProjectDelete.links.some((link) => link.targetKind === "project")).toBe(false);
  });

  it("syncs note Yjs snapshots from REST create, update and delete", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const note = await createWorkspaceNote(app, owner.token, team.id, {
      title: "Snapshot",
      body: "Initial body",
    });

    const readSnapshot = () => {
      const row = db
        .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
        .get(`note:${note.id}`) as { state: Uint8Array } | undefined;
      if (!row) {
        return null;
      }
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(row.state));
      const result = {
        title: doc.getMap("meta").get("title"),
        pinned: doc.getMap("meta").get("pinned"),
        body: doc.getText("body").toString(),
      };
      doc.destroy();
      return result;
    };

    expect(readSnapshot()).toEqual({ title: "Snapshot", pinned: false, body: "Initial body" });
    const patch = await app.request(
      `/api/notes/${note.id}`,
      methodRequest("PATCH", owner.token, {
        title: "Snapshot updated",
        pinned: true,
        body: "Updated body",
      }),
    );
    expect(patch.status).toBe(200);
    expect(readSnapshot()).toEqual({
      title: "Snapshot updated",
      pinned: true,
      body: "Updated body",
    });
    const remove = await app.request(`/api/notes/${note.id}`, methodRequest("DELETE", owner.token));
    expect(remove.status).toBe(200);
    const snapshotRow = db
      .prepare("SELECT 1 AS ok FROM yjs_documents WHERE document_name = ?")
      .get(`note:${note.id}`);
    expect(snapshotRow).toBeUndefined();
  });

  it("enforces admin/member standalone rights, visibility filtering and edge cases", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const admin = await register(app, "admin@example.com", "Admin");
    const alice = await register(app, "alice@example.com", "Alice");
    const viewer = await register(app, "viewer@example.com", "Viewer");
    const own = await register(app, "own@example.com", "Own");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, admin.id, "admin");
    await addWorkspaceMember(app, owner.token, team.id, alice.id, "member");
    await addWorkspaceMember(app, owner.token, team.id, viewer.id, "member");
    await addWorkspaceMember(app, owner.token, team.id, own.id, "member");

    const project = await createProject(app, owner.token, team.id, {
      name: "Secret",
      prefix: "SEC",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own task reader",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, own.id, ownRole.id);

    const assignedTask = await createTask(app, owner.token, project.id, {
      title: "Assigned task",
      responsibleUserId: own.id,
    });
    const hiddenTask = await createTask(app, owner.token, project.id, { title: "Hidden task" });
    const privateNote = await createProjectNote(app, owner.token, project.id, {
      title: "Private project note",
    });
    const aliceStandalone = await createWorkspaceNote(app, alice.token, team.id, {
      title: "Alice standalone",
    });
    const otherStandalone = await createWorkspaceNote(app, admin.token, team.id, {
      title: "Admin standalone",
      body: `[[task:${assignedTask.id}|Assigned]] [[task:${hiddenTask.id}]]`,
    });

    const aliceDeleteOther = await app.request(
      `/api/notes/${otherStandalone.id}`,
      methodRequest("DELETE", alice.token),
    );
    expect(aliceDeleteOther.status).toBe(403);
    const adminEditAlice = await app.request(
      `/api/notes/${aliceStandalone.id}`,
      methodRequest("PATCH", admin.token, { title: "Admin edited" }),
    );
    expect(adminEditAlice.status).toBe(200);
    const adminDeleteAlice = await app.request(
      `/api/notes/${aliceStandalone.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(adminDeleteAlice.status).toBe(200);

    const aliceWsList = await getJson<NoteListResponse>(
      app,
      `/api/workspaces/${team.id}/notes`,
      alice.token,
    );
    expect(aliceWsList.total).toBe(1);
    expect(aliceWsList.notes.map((note) => note.id)).toEqual([otherStandalone.id]);

    const ownerOutgoing = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${otherStandalone.id}/links`,
      owner.token,
    );
    expect(ownerOutgoing.links.map((link) => [link.targetId, link.label])).toEqual([
      [assignedTask.id, "Assigned"],
      [hiddenTask.id, null],
    ]);
    const aliceOutgoing = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${otherStandalone.id}/links`,
      alice.token,
    );
    expect(aliceOutgoing.links).toEqual([]);

    const ownAssignedBacklinks = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/tasks/${assignedTask.id}/backlinks`,
      own.token,
    );
    expect(ownAssignedBacklinks.links.map((link) => link.sourceNoteId)).toEqual([
      otherStandalone.id,
    ]);
    const ownHiddenBacklinks = await app.request(`/api/tasks/${hiddenTask.id}/backlinks`, {
      headers: authHeaders(own.token),
    });
    expect(ownHiddenBacklinks.status).toBe(404);
    const ownDeleteProjectNote = await app.request(
      `/api/notes/${privateNote.id}`,
      methodRequest("DELETE", own.token),
    );
    expect(ownDeleteProjectNote.status).toBe(403);

    const viewerStandalone = await createWorkspaceNote(app, viewer.token, team.id, {
      title: "Viewer standalone",
    });
    const viewerMoveDenied = await app.request(
      `/api/notes/${viewerStandalone.id}`,
      methodRequest("PATCH", viewer.token, { projectId: project.id }),
    );
    expect(viewerMoveDenied.status).toBe(403);

    await createWorkspaceNote(app, owner.token, team.id, { title: "Dup Title" });
    await createWorkspaceNote(app, owner.token, team.id, { title: "dup title" });
    const ambigSource = await createWorkspaceNote(app, owner.token, team.id, {
      title: "Ambiguous source",
      body: "[[Dup Title]]",
    });
    const ambigLinks = await getJson<{ links: NoteLinkDto[] }>(
      app,
      `/api/notes/${ambigSource.id}/links`,
      owner.token,
    );
    expect(ambigLinks.links).toEqual([]);

    const deleteSource = await app.request(
      `/api/notes/${otherStandalone.id}`,
      methodRequest("DELETE", admin.token),
    );
    expect(deleteSource.status).toBe(200);
    const remainingLinks = db
      .prepare("SELECT COUNT(*) AS count FROM note_links WHERE source_note_id = ?")
      .get(otherStandalone.id) as { count: number };
    expect(Number(remainingLinks.count)).toBe(0);

    const archiveRes = await app.request(
      `/api/projects/${project.id}/archive`,
      methodRequest("POST", owner.token),
    );
    expect(archiveRes.status).toBe(200);
    const archivedList = await app.request(`/api/projects/${project.id}/notes`, {
      headers: authHeaders(owner.token),
    });
    expect(archivedList.status).toBe(404);
    const archivedNote = await app.request(`/api/notes/${privateNote.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(archivedNote.status).toBe(404);
  });

  it("recalculates incoming title links on note create, delete and project delete", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);

    const getLinks = async (noteId: string) =>
      (await getJson<{ links: NoteLinkDto[] }>(app, `/api/notes/${noteId}/links`, owner.token))
        .links;

    const standaloneSource = await createWorkspaceNote(app, owner.token, team.id, {
      title: "Standalone source",
      body: "[[Alpha]] [[UniqueFromProject]]",
    });
    expect(await getLinks(standaloneSource.id)).toEqual([]);

    const alpha1 = await createWorkspaceNote(app, owner.token, team.id, { title: "Alpha" });
    expect((await getLinks(standaloneSource.id)).map((link) => link.targetId)).toEqual([alpha1.id]);

    const alpha2 = await createWorkspaceNote(app, owner.token, team.id, { title: "alpha" });
    expect(await getLinks(standaloneSource.id)).toEqual([]);

    const deleteAlpha2 = await app.request(
      `/api/notes/${alpha2.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteAlpha2.status).toBe(200);
    expect((await getLinks(standaloneSource.id)).map((link) => link.targetId)).toEqual([alpha1.id]);

    const project = await createProject(app, owner.token, team.id, {
      name: "Scoped",
      prefix: "SCP",
    });
    const projSource = await createProjectNote(app, owner.token, project.id, {
      title: "Project source",
      body: "[[Alpha]]",
    });
    const projAlpha = await createProjectNote(app, owner.token, project.id, { title: "Alpha" });
    const uniqueFromProject = await createProjectNote(app, owner.token, project.id, {
      title: "UniqueFromProject",
    });
    expect((await getLinks(projSource.id)).map((link) => link.targetId)).toEqual([projAlpha.id]);
    expect((await getLinks(standaloneSource.id)).map((link) => link.targetId)).toEqual([alpha1.id]);

    const deleteProject = await app.request(
      `/api/projects/${project.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteProject.status).toBe(200);

    // After project delete, projAlpha & uniqueFromProject are standalone:
    // [[Alpha]] is now ambiguous for both sources;
    // [[UniqueFromProject]] resolves for standaloneSource.
    expect((await getLinks(standaloneSource.id)).map((link) => link.targetId)).toEqual([
      uniqueFromProject.id,
    ]);
    expect(await getLinks(projSource.id)).toEqual([]);
  });

  it("hides personal workspace task backlinks from outsiders with 404", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const outsider = await register(app, "outsider@example.com", "Outsider");
    const workspacesResponse = await app.request("/api/workspaces", {
      headers: authHeaders(owner.token),
    });
    const workspacesBody = (await workspacesResponse.json()) as { workspaces: WorkspaceDto[] };
    const personal = workspacesBody.workspaces.find((workspace) => workspace.kind === "personal");
    expect(personal).toBeDefined();
    const personalId = personal!.id;

    const personalProject = await createProject(app, owner.token, personalId, {
      name: "Personal",
      prefix: "PER",
    });
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
        "column_id, priority, created_by) VALUES (?, ?, ?, ?, ?, '', NULL, 'none', ?)",
    ).run("personal-task-1", personalId, personalProject.id, "PER-1", "Private task", owner.id);

    const outsiderRes = await app.request("/api/tasks/personal-task-1/backlinks", {
      headers: authHeaders(outsider.token),
    });
    expect(outsiderRes.status).toBe(404);
    expect(await outsiderRes.json()).toEqual({ error: "task_not_found" });

    const ownerRes = await app.request("/api/tasks/personal-task-1/backlinks", {
      headers: authHeaders(owner.token),
    });
    expect(ownerRes.status).toBe(200);
    expect(await ownerRes.json()).toEqual({ links: [] });
  });
});
