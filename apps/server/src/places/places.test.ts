import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  PLACE_ADDRESS_MAX_LENGTH,
  PLACE_NAME_MAX_LENGTH,
  type ActivityEventDto,
  type GeocodeReverseResponse,
  type GeocodeSearchResponse,
  type MapsConfigDto,
  type PlaceDto,
  type PlaceListResponse,
  type PlaceTasksResponse,
  type ProjectDto,
  type ProjectRoleDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createApp } from "../app";
import { loadMapsConfig } from "../config";
import { openDatabase, runMigrations } from "../db";
import { GEOCODER_MAX_RESPONSE_BYTES, GeocoderService } from "./geocoder";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (env: NodeJS.ProcessEnv = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-places-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-05-01T00:00:00.000Z") };
  const mapsConfig = loadMapsConfig(env);
  const app = createApp({ db, now: () => clock.current, mapsConfig });
  return { app, db, clock, mapsConfig };
};

afterEach(() => {
  vi.unstubAllGlobals();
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

const getTask = async (app: App, token: string, taskId: string): Promise<TaskDto> => {
  const response = await app.request(`/api/tasks/${taskId}`, { headers: authHeaders(token) });
  expect(response.status).toBe(200);
  return ((await response.json()) as { task: TaskDto }).task;
};

const createPlace = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<PlaceDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/places`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { place: PlaceDto }).place;
};

const getPersonalWorkspace = async (app: App, token: string): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", { headers: authHeaders(token) });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { workspaces: WorkspaceDto[] };
  const personal = body.workspaces.find((workspace) => workspace.kind === "personal");
  if (!personal) {
    throw new Error("missing personal workspace");
  }
  return personal;
};

const taskSnapshotFields = (db: DatabaseSync, taskId: string): Record<string, unknown> => {
  const row = db
    .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
    .get(`task:${taskId}`) as { state: Uint8Array } | undefined;
  if (!row) {
    throw new Error("missing task snapshot");
  }
  const doc = new Y.Doc();
  Y.applyUpdate(doc, row.state);
  const fields = doc.getMap("fields");
  const snapshot = {
    placeId: fields.get("placeId"),
    address: fields.get("address"),
    latitude: fields.get("latitude"),
    longitude: fields.get("longitude"),
  };
  doc.destroy();
  return snapshot;
};

const pageResponse = <T>(body: unknown): T => body as T;

describe("places REST API", () => {
  it("supports CRUD, pagination, team-only access and creator/admin permissions", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    const personal = await getPersonalWorkspace(app, owner.token);

    const personalCreate = await app.request(
      `/api/workspaces/${personal.id}/places`,
      jsonRequest({ name: "Home" }, owner.token),
    );
    expect(personalCreate.status).toBe(201);
    const personalPlace = ((await personalCreate.json()) as { place: { id: string } }).place;
    const outsiderPersonalPlaces = await app.request(`/api/workspaces/${personal.id}/places`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderPersonalPlaces.status).toBe(404);
    const outsiderPersonalPlace = await app.request(`/api/places/${personalPlace.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderPersonalPlace.status).toBe(404);

    const outsiderList = await app.request(`/api/workspaces/${team.id}/places`, {
      headers: authHeaders(bob.token),
    });
    expect(outsiderList.status).toBe(403);
    const missingList = await app.request("/api/workspaces/missing/places", {
      headers: authHeaders(owner.token),
    });
    expect(missingList.status).toBe(404);
    expect(await missingList.json()).toEqual({ error: "workspace_not_found" });

    const missingName = await app.request(
      `/api/workspaces/${team.id}/places`,
      jsonRequest({ name: "   " }, owner.token),
    );
    expect(missingName.status).toBe(400);
    const badLat = await app.request(
      `/api/workspaces/${team.id}/places`,
      jsonRequest({ name: "Bad", lat: 91, lon: 0 }, owner.token),
    );
    expect(badLat.status).toBe(400);
    const partialCoords = await app.request(
      `/api/workspaces/${team.id}/places`,
      jsonRequest({ name: "Bad", lat: 55.75 }, owner.token),
    );
    expect(partialCoords.status).toBe(400);
    const longAddress = await app.request(
      `/api/workspaces/${team.id}/places`,
      jsonRequest({ name: "Bad", address: "a".repeat(PLACE_ADDRESS_MAX_LENGTH + 1) }, owner.token),
    );
    expect(longAddress.status).toBe(400);
    const longName = await app.request(
      `/api/workspaces/${team.id}/places`,
      jsonRequest({ name: "a".repeat(PLACE_NAME_MAX_LENGTH + 1) }, owner.token),
    );
    expect(longName.status).toBe(400);

    const office = await createPlace(app, alice.token, team.id, {
      name: "  Office  ",
      address: " Main street 1 ",
      lat: 55.75,
      lon: 37.62,
    });
    expect(office).toMatchObject({
      workspaceId: team.id,
      name: "Office",
      address: "Main street 1",
      lat: 55.75,
      lon: 37.62,
      createdBy: alice.id,
    });
    const depot = await createPlace(app, owner.token, team.id, { name: "Depot" });
    expect(depot.address).toBeNull();
    expect(depot.lat).toBeNull();
    expect(depot.lon).toBeNull();

    const listRes = await app.request(`/api/workspaces/${team.id}/places`, {
      headers: authHeaders(alice.token),
    });
    expect(listRes.status).toBe(200);
    const list = pageResponse<PlaceListResponse>(await listRes.json());
    expect(list.total).toBe(2);
    expect(list.limit).toBe(50);
    expect(list.offset).toBe(0);
    expect(list.places.map((place) => place.id)).toEqual([depot.id, office.id]);

    const pagedRes = await app.request(`/api/workspaces/${team.id}/places?limit=1&offset=1`, {
      headers: authHeaders(bob.token),
    });
    expect(pagedRes.status).toBe(403);
    const ownerPagedRes = await app.request(`/api/workspaces/${team.id}/places?limit=1&offset=1`, {
      headers: authHeaders(owner.token),
    });
    const paged = pageResponse<PlaceListResponse>(await ownerPagedRes.json());
    expect(paged.total).toBe(2);
    expect(paged.limit).toBe(1);
    expect(paged.offset).toBe(1);
    expect(paged.places.map((place) => place.id)).toEqual([office.id]);
    const invalidPaged = await app.request(`/api/workspaces/${team.id}/places?limit=0`, {
      headers: authHeaders(owner.token),
    });
    expect(invalidPaged.status).toBe(400);

    const getOfficeRes = await app.request(`/api/places/${office.id}`, {
      headers: authHeaders(alice.token),
    });
    expect(getOfficeRes.status).toBe(200);
    expect(((await getOfficeRes.json()) as { place: PlaceDto }).place.id).toBe(office.id);
    const bobGet = await app.request(`/api/places/${office.id}`, {
      headers: authHeaders(bob.token),
    });
    expect(bobGet.status).toBe(404);
    expect(await bobGet.json()).toEqual({ error: "place_not_found" });
    const missingGet = await app.request("/api/places/missing", {
      headers: authHeaders(owner.token),
    });
    expect(missingGet.status).toBe(404);

    const alicePatchOwner = await app.request(
      `/api/places/${depot.id}`,
      methodRequest("PATCH", alice.token, { name: "Hijack" }),
    );
    expect(alicePatchOwner.status).toBe(403);
    const ownerPatchAlice = await app.request(
      `/api/places/${office.id}`,
      methodRequest("PATCH", owner.token, { address: null }),
    );
    expect(ownerPatchAlice.status).toBe(200);
    expect(((await ownerPatchAlice.json()) as { place: PlaceDto }).place.address).toBeNull();
    const alicePatchLat = await app.request(
      `/api/places/${office.id}`,
      methodRequest("PATCH", alice.token, { lat: 56 }),
    );
    expect(alicePatchLat.status).toBe(200);
    expect(await alicePatchLat.json()).toMatchObject({
      place: { lat: 56, lon: 37.62 },
    });
    const alicePatchBadLat = await app.request(
      `/api/places/${office.id}`,
      methodRequest("PATCH", alice.token, { lat: 91 }),
    );
    expect(alicePatchBadLat.status).toBe(400);

    const bobDelete = await app.request(`/api/places/${office.id}`, {
      method: "DELETE",
      headers: authHeaders(bob.token),
    });
    expect(bobDelete.status).toBe(404);
    const aliceDeleteOwner = await app.request(
      `/api/places/${depot.id}`,
      methodRequest("DELETE", alice.token),
    );
    expect(aliceDeleteOwner.status).toBe(403);
    const ownerDeleteAlice = await app.request(
      `/api/places/${office.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(ownerDeleteAlice.status).toBe(200);
    expect(await ownerDeleteAlice.json()).toEqual({ ok: true });
    const afterDelete = await app.request(`/api/places/${office.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(afterDelete.status).toBe(404);
    const aliceDeleteOwn = await app.request(
      `/api/places/${depot.id}`,
      methodRequest("DELETE", alice.token),
    );
    expect(aliceDeleteOwn.status).toBe(403);
  });

  it("links tasks via placeId or ad-hoc coordinates, enforces visibility and clears references on delete", async () => {
    const { app, db } = setup();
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
      name: "Places work",
      prefix: "PLC",
    });
    const roles = await listRoles(app, owner.token, project.id);
    const memberRoleId = roleByPreset(roles, "member").id;
    const viewerRoleId = roleByPreset(roles, "viewer").id;
    await addProjectMember(app, owner.token, project.id, alice.id, memberRoleId);
    await addProjectMember(app, owner.token, project.id, viewer.id, viewerRoleId);
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own places",
      flags: { view_project: true, edit_tasks: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, own.id, ownRole.id);

    const place = await createPlace(app, owner.token, team.id, {
      name: "Warehouse",
      address: "Warehouse road 5",
      lat: 55.75,
      lon: 37.62,
    });
    const otherTeam = await createTeam(app, owner.token, "Other team");
    const otherProject = await createProject(app, owner.token, otherTeam.id, {
      name: "Other",
      prefix: "OTH",
    });
    const otherPlace = await createPlace(app, owner.token, otherTeam.id, { name: "Foreign" });

    const linked = await createTask(app, owner.token, project.id, {
      title: "Deliver to warehouse",
      placeId: place.id,
      address: "Dock 2",
      latitude: 55.1,
      longitude: 37.1,
    });
    expect(linked.placeId).toBe(place.id);
    expect(linked.address).toBe("Dock 2");
    expect(linked.latitude).toBe(55.1);
    expect(linked.longitude).toBe(37.1);
    expect(taskSnapshotFields(db, linked.id)).toEqual({
      placeId: place.id,
      address: "Dock 2",
      latitude: 55.1,
      longitude: 37.1,
    });

    const aliceTask = await createTask(app, alice.token, project.id, {
      title: "Alice warehouse task",
      placeId: place.id,
    });
    const ownTask = await createTask(app, own.token, project.id, {
      title: "Own warehouse task",
      placeId: place.id,
    });
    const unlinked = await createTask(app, owner.token, project.id, { title: "No place" });

    const createForeign = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Foreign place", placeId: otherPlace.id }, owner.token),
    );
    expect(createForeign.status).toBe(404);
    expect(await createForeign.json()).toEqual({ error: "place_not_found" });
    const badCoordinates = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Bad coords", latitude: 10 }, owner.token),
    );
    expect(badCoordinates.status).toBe(400);
    const outOfRange = await app.request(
      `/api/projects/${project.id}/tasks`,
      jsonRequest({ title: "Bad coords", latitude: 91, longitude: 0 }, owner.token),
    );
    expect(outOfRange.status).toBe(400);
    const adHoc = await createTask(app, owner.token, project.id, {
      title: "Pop-up",
      address: "Temporary spot 1",
      latitude: -12.5,
      longitude: 130.1,
    });
    expect(adHoc.placeId).toBeNull();
    expect(adHoc.address).toBe("Temporary spot 1");
    expect(adHoc.latitude).toBe(-12.5);
    expect(adHoc.longitude).toBe(130.1);

    const filterRes = await app.request(`/api/projects/${project.id}/tasks?placeId=${place.id}`, {
      headers: authHeaders(owner.token),
    });
    const filtered = pageResponse<{ tasks: TaskDto[]; total: number }>(await filterRes.json());
    expect(filtered.total).toBe(3);
    expect(filtered.tasks.map((task) => task.id).sort()).toEqual(
      [linked.id, aliceTask.id, ownTask.id].sort(),
    );
    expect(filtered.tasks.some((task) => task.id === unlinked.id)).toBe(false);

    const placeTasksRes = await app.request(`/api/places/${place.id}/tasks`, {
      headers: authHeaders(owner.token),
    });
    expect(placeTasksRes.status).toBe(200);
    const placeTasks = pageResponse<PlaceTasksResponse>(await placeTasksRes.json());
    expect(placeTasks.total).toBe(3);
    expect(placeTasks.tasks.map((task) => task.id).sort()).toEqual(
      [linked.id, aliceTask.id, ownTask.id].sort(),
    );
    const pagedPlaceTasksRes = await app.request(`/api/places/${place.id}/tasks?limit=1&offset=1`, {
      headers: authHeaders(owner.token),
    });
    const pagedPlaceTasks = pageResponse<PlaceTasksResponse>(await pagedPlaceTasksRes.json());
    expect(pagedPlaceTasks.total).toBe(3);
    expect(pagedPlaceTasks.tasks).toHaveLength(1);
    expect(pagedPlaceTasks.limit).toBe(1);
    expect(pagedPlaceTasks.offset).toBe(1);

    const viewerPlaceTasksRes = await app.request(`/api/places/${place.id}/tasks`, {
      headers: authHeaders(viewer.token),
    });
    expect(viewerPlaceTasksRes.status).toBe(200);
    const viewerPlaceTasks = pageResponse<PlaceTasksResponse>(await viewerPlaceTasksRes.json());
    expect(viewerPlaceTasks.total).toBe(3);

    const ownPlaceTasksRes = await app.request(`/api/places/${place.id}/tasks`, {
      headers: authHeaders(own.token),
    });
    const ownPlaceTasks = pageResponse<PlaceTasksResponse>(await ownPlaceTasksRes.json());
    expect(ownPlaceTasks.tasks.map((task) => task.id)).toEqual([ownTask.id]);
    const bobPlaceTasksRes = await app.request(`/api/places/${place.id}/tasks`, {
      headers: authHeaders(bob.token),
    });
    expect(bobPlaceTasksRes.status).toBe(404);
    expect(await bobPlaceTasksRes.json()).toEqual({ error: "place_not_found" });
    const missingPlaceTasks = await app.request("/api/places/missing/tasks", {
      headers: authHeaders(owner.token),
    });
    expect(missingPlaceTasks.status).toBe(404);

    const patchRes = await app.request(
      `/api/tasks/${adHoc.id}`,
      methodRequest("PATCH", owner.token, { placeId: place.id }),
    );
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { task: TaskDto }).task.placeId).toBe(place.id);
    const patchForeignRes = await app.request(
      `/api/tasks/${adHoc.id}`,
      methodRequest("PATCH", owner.token, { placeId: otherPlace.id }),
    );
    expect(patchForeignRes.status).toBe(404);
    expect(await patchForeignRes.json()).toEqual({ error: "place_not_found" });
    const clearRes = await app.request(
      `/api/tasks/${adHoc.id}`,
      methodRequest("PATCH", owner.token, {
        placeId: null,
        address: null,
        latitude: null,
        longitude: null,
      }),
    );
    expect(clearRes.status).toBe(200);
    const cleared = ((await clearRes.json()) as { task: TaskDto }).task;
    expect(cleared.placeId).toBeNull();
    expect(cleared.address).toBeNull();
    expect(cleared.latitude).toBeNull();
    expect(cleared.longitude).toBeNull();

    const activityRes = await app.request(`/api/tasks/${adHoc.id}/activity`, {
      headers: authHeaders(owner.token),
    });
    const activity = ((await activityRes.json()) as { activity: ActivityEventDto[] }).activity;
    expect(activity.some((event) => event.changes.placeId?.to === place.id)).toBe(true);

    const deleteRes = await app.request(`/api/places/${place.id}`, {
      method: "DELETE",
      headers: authHeaders(owner.token),
    });
    expect(deleteRes.status).toBe(200);
    const afterDelete = await getTask(app, owner.token, linked.id);
    expect(afterDelete.placeId).toBeNull();
    expect(afterDelete.address).toBe("Dock 2");
    expect(afterDelete.latitude).toBe(55.1);
    expect(afterDelete.longitude).toBe(37.1);
    expect(taskSnapshotFields(db, linked.id)).toMatchObject({
      placeId: null,
      address: "Dock 2",
      latitude: 55.1,
      longitude: 37.1,
    });
    const dbRow = db.prepare("SELECT place_id FROM tasks WHERE id = ?").get(linked.id) as {
      place_id: string | null;
    };
    expect(dbRow.place_id).toBeNull();
    const otherTask = await createTask(app, owner.token, otherProject.id, { title: "Other task" });
    expect(otherTask.placeId).toBeNull();
  });
});

describe("maps config and geocoder proxy", () => {
  it("exposes authenticated maps config and disables geocoding by default", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");

    const unauthConfig = await app.request("/api/maps/config");
    expect(unauthConfig.status).toBe(401);
    const configRes = await app.request("/api/maps/config", {
      headers: authHeaders(owner.token),
    });
    expect(configRes.status).toBe(200);
    expect(await configRes.json()).toEqual({
      enabled: false,
      geocoderEnabled: false,
      tilesUrl: null,
    });

    const searchRes = await app.request("/api/geocode/search?q=Office", {
      headers: authHeaders(owner.token),
    });
    expect(searchRes.status).toBe(503);
    expect(await searchRes.json()).toEqual({ error: "maps_disabled" });
    const reverseRes = await app.request("/api/geocode/reverse?lat=55.75&lon=37.62", {
      headers: authHeaders(owner.token),
    });
    expect(reverseRes.status).toBe(503);
    expect(await reverseRes.json()).toEqual({ error: "maps_disabled" });
  });

  it("proxies Photon search and reverse with validation, cache and safe errors", async () => {
    const { app, mapsConfig } = setup({
      KANSET_GEOCODER_URL: "https://geo.test/",
      KANSET_MAP_TILES_URL: "https://tiles.test/{z}/{x}/{y}.png",
      KANSET_GEOCODER_PROVIDER: "photon",
      KANSET_GEOCODER_CACHE_TTL_MS: "60000",
    });
    const owner = await register(app, "owner@example.com", "Owner");

    const configRes = await app.request("/api/maps/config", {
      headers: authHeaders(owner.token),
    });
    expect(configRes.status).toBe(200);
    const mapsConfigDto = (await configRes.json()) as MapsConfigDto;
    expect(mapsConfigDto).toEqual({
      enabled: true,
      geocoderEnabled: true,
      tilesUrl: "https://tiles.test/{z}/{x}/{y}.png",
    });

    const photonSearchPayload = {
      features: [
        {
          geometry: { coordinates: [37.6173, 55.7558] },
          properties: {
            name: "Red Square",
            street: "Red Square",
            housenumber: "1",
            postcode: "109012",
            city: "Moscow",
            country: "Russia",
          },
        },
      ],
    };
    const urls: string[] = [];
    const fetchMock = vi.fn(
      async (
        input: unknown,
        init?: { headers?: Record<string, string> },
      ): Promise<{ ok: boolean; headers?: Headers; text: () => Promise<string> }> => {
        urls.push(String(input));
        expect(init?.headers?.Accept).toBe("application/json");
        expect(String(init?.headers?.["User-Agent"] ?? "")).toContain("KanSet/");
        return {
          ok: true,
          text: async () => JSON.stringify(photonSearchPayload),
        };
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const searchRes = await app.request("/api/geocode/search?q=Red%20Square", {
      headers: authHeaders(owner.token),
    });
    expect(searchRes.status).toBe(200);
    const search = (await searchRes.json()) as GeocodeSearchResponse;
    expect(search.results).toEqual([
      {
        name: "Red Square",
        address: "1 Red Square, 109012 Moscow, Russia",
        lat: 55.7558,
        lon: 37.6173,
      },
    ]);
    expect(urls[0]?.startsWith("https://geo.test/api/?")).toBe(true);
    expect(urls[0]?.includes("q=Red+Square")).toBe(true);
    expect(urls[0]?.includes("limit=5")).toBe(true);

    const cachedRes = await app.request("/api/geocode/search?q=Red%20Square", {
      headers: authHeaders(owner.token),
    });
    expect(cachedRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const reverseRes = await app.request("/api/geocode/reverse?lat=55.7558&lon=37.6173", {
      headers: authHeaders(owner.token),
    });
    expect(reverseRes.status).toBe(200);
    const reverse = (await reverseRes.json()) as GeocodeReverseResponse;
    expect(reverse.result?.name).toBe("Red Square");
    expect(urls[1]?.startsWith("https://geo.test/reverse?")).toBe(true);
    expect(urls[1]?.includes("lat=55.7558")).toBe(true);

    const badQuery = await app.request("/api/geocode/search?q=", {
      headers: authHeaders(owner.token),
    });
    expect(badQuery.status).toBe(400);
    expect(await badQuery.json()).toEqual({ error: "invalid_input" });
    const badLimit = await app.request("/api/geocode/search?q=Red&limit=0", {
      headers: authHeaders(owner.token),
    });
    expect(badLimit.status).toBe(400);
    const badLat = await app.request("/api/geocode/reverse?lat=91&lon=0", {
      headers: authHeaders(owner.token),
    });
    expect(badLat.status).toBe(400);
    const missingLon = await app.request("/api/geocode/reverse?lat=10", {
      headers: authHeaders(owner.token),
    });
    expect(missingLon.status).toBe(400);

    fetchMock.mockImplementation(async () => ({
      ok: false,
      text: async () => "secret internal https://geo.test/private",
    }));
    const upstreamError = await app.request("/api/geocode/search?q=Unique%20query", {
      headers: authHeaders(owner.token),
    });
    expect(upstreamError.status).toBe(502);
    const upstreamText = await upstreamError.text();
    expect(JSON.parse(upstreamText)).toEqual({ error: "geocoder_unavailable" });
    expect(upstreamText.includes("geo.test")).toBe(false);
    expect(upstreamText.includes("secret")).toBe(false);

    fetchMock.mockImplementation(async () => ({
      ok: true,
      text: async () => "not json",
    }));
    const malformed = await app.request("/api/geocode/search?q=Malformed", {
      headers: authHeaders(owner.token),
    });
    expect(malformed.status).toBe(502);
    expect(await malformed.json()).toEqual({ error: "geocoder_unavailable" });

    fetchMock.mockImplementation(async () => ({
      ok: true,
      text: async () => JSON.stringify({ unexpected: true }),
    }));
    const garbage = await app.request("/api/geocode/search?q=Garbage", {
      headers: authHeaders(owner.token),
    });
    expect(garbage.status).toBe(502);

    fetchMock.mockImplementation(async () => ({
      ok: true,
      headers: new Headers({ "content-length": String(GEOCODER_MAX_RESPONSE_BYTES + 1) }),
      text: async () => "{}",
    }));
    const declaredTooLarge = await app.request("/api/geocode/search?q=DeclaredLarge", {
      headers: authHeaders(owner.token),
    });
    expect(declaredTooLarge.status).toBe(502);

    fetchMock.mockImplementation(async () => ({
      ok: true,
      text: async () => "a".repeat(GEOCODER_MAX_RESPONSE_BYTES + 1),
    }));
    const tooLarge = await app.request("/api/geocode/search?q=Large", {
      headers: authHeaders(owner.token),
    });
    expect(tooLarge.status).toBe(502);
    expect(mapsConfig.geocoderEnabled).toBe(true);
  });

  it("supports Nominatim normalization and maps timeouts to 502", async () => {
    const { app } = setup({
      KANSET_GEOCODER_URL: "https://nominatim.test",
      KANSET_GEOCODER_PROVIDER: "nominatim",
      KANSET_GEOCODER_TIMEOUT_MS: "100",
    });
    const owner = await register(app, "owner@example.com", "Owner");
    const urls: string[] = [];
    let responsePayload: unknown = [];
    const fetchMock = vi.fn(async (input: unknown, init?: { signal?: AbortSignal }) => {
      if (urls.length === 0) {
        urls.push(String(input));
      }
      if (responsePayload === "hang") {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return {
        ok: true,
        text: async () => JSON.stringify(responsePayload),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    responsePayload = [
      {
        lat: "55.7558",
        lon: "37.6173",
        name: "Red Square",
        display_name: "Red Square, Moscow, Russia",
      },
    ];
    const searchRes = await app.request("/api/geocode/search?q=Red&limit=3", {
      headers: authHeaders(owner.token),
    });
    expect(searchRes.status).toBe(200);
    const search = (await searchRes.json()) as GeocodeSearchResponse;
    expect(search.results).toEqual([
      {
        name: "Red Square",
        address: "Red Square, Moscow, Russia",
        lat: 55.7558,
        lon: 37.6173,
      },
    ]);
    expect(urls[0]?.startsWith("https://nominatim.test/search?")).toBe(true);
    expect(urls[0]?.includes("format=jsonv2")).toBe(true);
    expect(urls[0]?.includes("limit=3")).toBe(true);

    urls.length = 0;
    responsePayload = {
      lat: "55.75",
      lon: "37.62",
      name: "Office",
      display_name: "Office, Moscow, Russia",
    };
    const reverseRes = await app.request("/api/geocode/reverse?lat=55.75&lon=37.62", {
      headers: authHeaders(owner.token),
    });
    expect(reverseRes.status).toBe(200);
    const reverse = (await reverseRes.json()) as GeocodeReverseResponse;
    expect(reverse.result).toEqual({
      name: "Office",
      address: "Office, Moscow, Russia",
      lat: 55.75,
      lon: 37.62,
    });
    expect(urls[0]?.startsWith("https://nominatim.test/reverse?")).toBe(true);

    urls.length = 0;
    responsePayload = "hang";
    const timeoutRes = await app.request("/api/geocode/search?q=Hang", {
      headers: authHeaders(owner.token),
    });
    expect(timeoutRes.status).toBe(502);
    expect(await timeoutRes.json()).toEqual({ error: "geocoder_unavailable" });
  });

  it("expires cached geocoder results after the configured TTL", async () => {
    const config = loadMapsConfig({
      KANSET_GEOCODER_URL: "https://geo.test",
      KANSET_GEOCODER_CACHE_TTL_MS: "1000",
    });
    let now = 1000;
    const geocoder = new GeocoderService({ config, now: () => now });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ features: [] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    await geocoder.search({ q: "Office" });
    await geocoder.search({ q: "Office" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    now = 2500;
    await geocoder.search({ q: "Office" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("streams geocoder responses with a strict byte limit and cancels on overflow", async () => {
    const config = loadMapsConfig({
      KANSET_GEOCODER_URL: "https://geo.test",
      KANSET_GEOCODER_PROVIDER: "photon",
    });
    const geocoder = new GeocoderService({ config });

    let pulls = 0;
    let cancelled = false;
    const textSpy = vi.fn(async () => {
      throw new Error("response.text() should not be called when body stream is present");
    });
    const chunk = new Uint8Array(600_000);
    const overflowStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls <= 3) {
            controller.enqueue(chunk);
            return;
          }
          controller.close();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        headers: new Headers(),
        body: overflowStream,
        text: textSpy,
      })),
    );
    await expect(geocoder.search({ q: "StreamOverflow" })).rejects.toMatchObject({
      code: "geocoder_unavailable",
      status: 502,
    });
    expect(cancelled).toBe(true);
    expect(pulls).toBe(2);
    expect(textSpy).not.toHaveBeenCalled();

    let headerCancelled = false;
    const headerCancelSpy = vi.fn(async () => {
      headerCancelled = true;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        headers: new Headers({ "content-length": String(GEOCODER_MAX_RESPONSE_BYTES + 1) }),
        body: { cancel: headerCancelSpy },
        text: textSpy,
      })),
    );
    await expect(geocoder.search({ q: "HeaderOverflow" })).rejects.toMatchObject({
      code: "geocoder_unavailable",
      status: 502,
    });
    expect(headerCancelled).toBe(true);
    expect(headerCancelSpy).toHaveBeenCalledTimes(1);
    expect(textSpy).not.toHaveBeenCalled();

    const encoded = new TextEncoder().encode(
      JSON.stringify({
        features: [
          {
            geometry: { coordinates: [37.6173, 55.7558] },
            properties: { name: "Кремль", city: "Москва" },
          },
        ],
      }),
    );
    const splitAt = encoded.findIndex((byte) => byte >= 0xc0) + 1;
    expect(splitAt).toBeGreaterThan(0);
    const utf8Stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.slice(0, splitAt));
        controller.enqueue(encoded.slice(splitAt));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        headers: new Headers(),
        body: utf8Stream,
        text: textSpy,
      })),
    );
    const result = await geocoder.search({ q: "Kremlin" });
    expect(result.results).toEqual([
      {
        name: "Кремль",
        address: "Москва",
        lat: 55.7558,
        lon: 37.6173,
      },
    ]);
    expect(textSpy).not.toHaveBeenCalled();
  });

  it("returns 502 without caching invalid non-empty Photon payloads and keeps empty list 200", async () => {
    const { app } = setup({
      KANSET_GEOCODER_URL: "https://geo.test",
      KANSET_GEOCODER_PROVIDER: "photon",
      KANSET_GEOCODER_CACHE_TTL_MS: "60000",
    });
    const owner = await register(app, "owner@example.com", "Owner");
    let payload: unknown = { features: [{}] };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify(payload),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const invalidSearch1 = await app.request("/api/geocode/search?q=BadPhoton", {
      headers: authHeaders(owner.token),
    });
    expect(invalidSearch1.status).toBe(502);
    expect(await invalidSearch1.json()).toEqual({ error: "geocoder_unavailable" });

    payload = {
      features: [
        {
          geometry: { coordinates: [37.6173, 55.7558] },
          properties: { name: "Recovered", city: "Moscow" },
        },
      ],
    };
    const recoveredSearch = await app.request("/api/geocode/search?q=BadPhoton", {
      headers: authHeaders(owner.token),
    });
    expect(recoveredSearch.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(((await recoveredSearch.json()) as GeocodeSearchResponse).results).toEqual([
      { name: "Recovered", address: "Moscow", lat: 55.7558, lon: 37.6173 },
    ]);

    payload = { features: [] };
    const emptySearch = await app.request("/api/geocode/search?q=EmptyPhoton", {
      headers: authHeaders(owner.token),
    });
    expect(emptySearch.status).toBe(200);
    expect(await emptySearch.json()).toEqual({ results: [] });

    payload = { features: [{}] };
    const invalidReverse1 = await app.request("/api/geocode/reverse?lat=10&lon=20", {
      headers: authHeaders(owner.token),
    });
    expect(invalidReverse1.status).toBe(502);
    expect(await invalidReverse1.json()).toEqual({ error: "geocoder_unavailable" });

    payload = { features: [] };
    const emptyReverse = await app.request("/api/geocode/reverse?lat=10&lon=20", {
      headers: authHeaders(owner.token),
    });
    expect(emptyReverse.status).toBe(200);
    expect(await emptyReverse.json()).toEqual({ result: null });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("returns 502 without caching invalid non-empty Nominatim payloads and keeps empty list 200", async () => {
    const { app } = setup({
      KANSET_GEOCODER_URL: "https://nominatim.test",
      KANSET_GEOCODER_PROVIDER: "nominatim",
      KANSET_GEOCODER_CACHE_TTL_MS: "60000",
    });
    const owner = await register(app, "owner@example.com", "Owner");
    let payload: unknown = [{}];
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify(payload),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const invalidSearch = await app.request("/api/geocode/search?q=BadNom", {
      headers: authHeaders(owner.token),
    });
    expect(invalidSearch.status).toBe(502);
    expect(await invalidSearch.json()).toEqual({ error: "geocoder_unavailable" });

    payload = [
      {
        lat: "55.7558",
        lon: "37.6173",
        name: "Recovered",
        display_name: "Recovered, Moscow",
      },
    ];
    const recoveredSearch = await app.request("/api/geocode/search?q=BadNom", {
      headers: authHeaders(owner.token),
    });
    expect(recoveredSearch.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(((await recoveredSearch.json()) as GeocodeSearchResponse).results).toEqual([
      { name: "Recovered", address: "Recovered, Moscow", lat: 55.7558, lon: 37.6173 },
    ]);

    payload = [];
    const emptySearch = await app.request("/api/geocode/search?q=EmptyNom", {
      headers: authHeaders(owner.token),
    });
    expect(emptySearch.status).toBe(200);
    expect(await emptySearch.json()).toEqual({ results: [] });

    payload = [{}];
    const invalidReverseArray = await app.request("/api/geocode/reverse?lat=10&lon=20", {
      headers: authHeaders(owner.token),
    });
    expect(invalidReverseArray.status).toBe(502);
    expect(await invalidReverseArray.json()).toEqual({ error: "geocoder_unavailable" });

    payload = { lat: "bad", lon: "bad", display_name: "Broken" };
    const invalidReverseObject = await app.request("/api/geocode/reverse?lat=10&lon=20", {
      headers: authHeaders(owner.token),
    });
    expect(invalidReverseObject.status).toBe(502);
    expect(await invalidReverseObject.json()).toEqual({ error: "geocoder_unavailable" });

    payload = [];
    const emptyReverse = await app.request("/api/geocode/reverse?lat=10&lon=20", {
      headers: authHeaders(owner.token),
    });
    expect(emptyReverse.status).toBe(200);
    expect(await emptyReverse.json()).toEqual({ result: null });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
