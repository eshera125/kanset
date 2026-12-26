import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  GroupDto,
  ProjectDto,
  ProjectRoleDto,
  SavedViewDto,
  TaskDto,
  WorkspaceDto,
  WorkspaceRole,
} from "@kanset/shared";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import { SyncGateway } from "./gateway";
import { SyncMaterializer, type ApplyDocumentOptions } from "./materializer";
import { InMemorySyncPersistence, syncStateChecksum, type SyncPersistence } from "./persistence";
import { ConnectionRegistry } from "./registry";

type App = ReturnType<typeof createApp>;

interface TestContext {
  app: App;
  db: DatabaseSync;
  clock: { current: Date };
  registry: ConnectionRegistry;
  gateway: SyncGateway;
  server: HttpServer;
  wsUrl: string;
  dir: string;
  providers: HocuspocusProvider[];
  sockets: HocuspocusProviderWebsocket[];
}

interface RegisteredUser {
  id: string;
  token: string;
  email: string;
}

interface ProviderEmitter {
  on(event: string, listener: (...args: unknown[]) => void): void;
}

const contexts: TestContext[] = [];

const setup = async (options?: {
  debounce?: number;
  persistence?: SyncPersistence;
  createMaterializer?: (db: DatabaseSync, now: () => Date) => SyncMaterializer;
}): Promise<TestContext> => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-sync-"));
  const db = openDatabase(join(dir, "kanset.db"));
  runMigrations(db);
  const clock = { current: new Date("2026-03-01T00:00:00.000Z") };
  const now = () => clock.current;
  const registry = new ConnectionRegistry();
  const app = createApp({ db, now, syncAccessRevoker: registry });
  const materializer = options?.createMaterializer?.(db, now);
  const gateway = new SyncGateway({
    db,
    now,
    registry,
    debounce: options?.debounce,
    persistence: options?.persistence,
    materializer,
  });
  const server = createServer();
  server.on("upgrade", (request, socket, head) => gateway.handleUpgrade(request, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const context: TestContext = {
    app,
    db,
    clock,
    registry,
    gateway,
    server,
    wsUrl: `ws://127.0.0.1:${port}/sync`,
    dir,
    providers: [],
    sockets: [],
  };
  contexts.push(context);
  return context;
};

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (!context) {
      continue;
    }
    for (const provider of context.providers) {
      try {
        provider.destroy();
      } catch {
        // already closed
      }
    }
    for (const socket of context.sockets) {
      try {
        socket.destroy();
      } catch {
        // already closed
      }
    }
    await context.gateway.destroy();
    await new Promise<void>((resolve) => {
      context.server.close(() => resolve());
      context.server.closeAllConnections();
    });
    context.db.close();
    rmSync(context.dir, { recursive: true, force: true });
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

const addProjectMember = async (
  app: App,
  token: string,
  projectId: string,
  userId: string,
  roleId: string,
): Promise<{ id: string }> => {
  const response = await app.request(
    `/api/projects/${projectId}/members`,
    jsonRequest({ userId, roleId }, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { member: { id: string } }).member;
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

const addGroupMember = async (
  app: App,
  token: string,
  workspaceId: string,
  groupId: string,
  userId: string,
): Promise<void> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/groups/${groupId}/members`,
    jsonRequest({ userId }, token),
  );
  expect(response.status).toBe(201);
};

const addProjectGroupMember = async (
  app: App,
  token: string,
  projectId: string,
  groupId: string,
  roleId: string,
): Promise<{ id: string }> => {
  const response = await app.request(
    `/api/projects/${projectId}/members`,
    jsonRequest({ groupId, roleId }, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { member: { id: string } }).member;
};

const createProjectView = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<SavedViewDto> => {
  const response = await app.request(`/api/projects/${projectId}/views`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { view: SavedViewDto }).view;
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

const connect = async (
  context: TestContext,
  token: string,
  documentName: string,
  url = context.wsUrl,
): Promise<{ doc: Y.Doc; provider: HocuspocusProvider; socket: HocuspocusProviderWebsocket }> => {
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({
    url,
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
  });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: documentName,
    document: doc,
    token,
  });
  context.sockets.push(socket);
  context.providers.push(provider);
  provider.attach();
  await waitForSynced(provider);
  return { doc, provider, socket };
};

const headerWebSocket = (headers: Record<string, string>): typeof globalThis.WebSocket =>
  class extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      super(address, protocols, { headers });
    }
  } as unknown as typeof globalThis.WebSocket;

const connectWithHeaders = async (
  context: TestContext,
  headers: Record<string, string>,
  documentName: string,
  url = context.wsUrl,
): Promise<{ doc: Y.Doc; provider: HocuspocusProvider; socket: HocuspocusProviderWebsocket }> => {
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({
    url,
    WebSocketPolyfill: headerWebSocket(headers),
  });
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: documentName,
    document: doc,
  });
  context.sockets.push(socket);
  context.providers.push(provider);
  provider.attach();
  await waitForSynced(provider);
  return { doc, provider, socket };
};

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

const waitFor = async <T>(check: () => T | undefined | false | null): Promise<T> => {
  const started = Date.now();
  while (Date.now() - started < 5000) {
    const value = check();
    if (value) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition timeout");
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("sync gateway authentication and ACL", () => {
  it("syncs documents and rejects bad or foreign sessions", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const outsider = await register(context.app, "out@example.com", "Out");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Sync",
      prefix: "SYNC",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const aliceClient = await connect(context, alice.token, `project:${project.id}`);

    ownerClient.doc.getMap("meta").set("name", "From owner");
    await waitFor(() => aliceClient.doc.getMap("meta").get("name") === "From owner");

    aliceClient.doc.getMap("meta").set("name", "From alice");
    await waitFor(() => ownerClient.doc.getMap("meta").get("name") === "From alice");

    await expect(connect(context, "not-a-session", `project:${project.id}`)).rejects.toThrow(
      "auth_failed:unauthorized",
    );
    await expect(connect(context, outsider.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, owner.token, "task:missing-task")).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, owner.token, "note:reserved-id")).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, owner.token, "bad:document")).rejects.toThrow(
      "auth_failed:document_not_found",
    );

    const aliceWorkspace = await connect(context, alice.token, `workspace:${team.id}`);
    expect(aliceWorkspace.provider).toBeTruthy();
    await expect(connect(context, outsider.token, `workspace:${team.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );

    const headerClient = await connectWithHeaders(
      context,
      { authorization: `Bearer ${owner.token}` },
      `project:${project.id}`,
    );
    expect(headerClient.provider).toBeTruthy();

    const bearerForeignOriginClient = await connectWithHeaders(
      context,
      {
        authorization: `Bearer ${owner.token}`,
        origin: "http://evil.example.com",
      },
      `project:${project.id}`,
    );
    expect(bearerForeignOriginClient.provider).toBeTruthy();

    const cookieClient = await connectWithHeaders(
      context,
      {
        cookie: `kanset_session=${owner.token}`,
        origin: `http://${new URL(context.wsUrl).host}`,
      },
      `project:${project.id}`,
    );
    expect(cookieClient.provider).toBeTruthy();

    await expect(
      connectWithHeaders(
        context,
        {
          cookie: `kanset_session=${owner.token}`,
          origin: "http://evil.example.com",
        },
        `project:${project.id}`,
      ),
    ).rejects.toThrow("auth_failed:forbidden");

    await expect(
      connectWithHeaders(
        context,
        { cookie: `kanset_session=${owner.token}` },
        `project:${project.id}`,
      ),
    ).rejects.toThrow("auth_failed:unauthorized");

    await expect(
      connect(
        context,
        "",
        `project:${project.id}`,
        `${context.wsUrl}?token=${encodeURIComponent(owner.token)}`,
      ),
    ).rejects.toThrow("auth_failed:unauthorized");
  });

  it("rejects plaintext sync for personal/E2EE workspaces", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const personal = await getPersonalWorkspace(context.app, owner.token);
    const project = await createProject(context.app, owner.token, personal.id, {
      name: "Private",
      prefix: "PRIV",
    });

    await expect(connect(context, owner.token, `workspace:${personal.id}`)).rejects.toThrow(
      "auth_failed:workspace_not_team",
    );
    await expect(connect(context, owner.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:workspace_not_team",
    );
  });

  it("marks viewers read-only and blocks their writes", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const viewer = await register(context.app, "viewer@example.com", "Viewer");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, viewer.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Read-only",
      prefix: "RO",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const viewerClient = await connect(context, viewer.token, `project:${project.id}`);

    ownerClient.doc.getMap("meta").set("name", "Owner value");
    await waitFor(() => viewerClient.doc.getMap("meta").get("name") === "Owner value");

    viewerClient.doc.getMap("meta").set("name", "Viewer value");
    await delay(250);
    expect(ownerClient.doc.getMap("meta").get("name")).toBe("Owner value");
  });

  it("enforces own_only visibility and write access on task documents", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Own tasks",
      prefix: "OWN",
    });
    const ownRole = await createRole(context.app, owner.token, project.id, {
      name: "Own only",
      flags: { view_project: true, edit_tasks: true, comment: true },
      ownOnly: true,
    });
    await addProjectMember(context.app, owner.token, project.id, alice.id, ownRole.id);

    const aliceTask = await createTask(context.app, owner.token, project.id, {
      title: "Alice task",
      assignees: [alice.id],
    });
    const responsibleTask = await createTask(context.app, owner.token, project.id, {
      title: "Alice responsible",
      assignees: [bob.id],
      responsible: alice.id,
    });
    const bobTask = await createTask(context.app, owner.token, project.id, {
      title: "Bob task",
      assignees: [bob.id],
    });

    const ownerClient = await connect(context, owner.token, `task:${aliceTask.id}`);
    const aliceClient = await connect(context, alice.token, `task:${aliceTask.id}`);
    aliceClient.doc.getMap("fields").set("title", "Alice edited");
    await waitFor(() => ownerClient.doc.getMap("fields").get("title") === "Alice edited");

    const responsibleClient = await connect(context, alice.token, `task:${responsibleTask.id}`);
    expect(responsibleClient.provider).toBeTruthy();

    const aliceProjectClient = await connect(context, alice.token, `project:${project.id}`);
    const ownerProjectClient = await connect(context, owner.token, `project:${project.id}`);
    ownerProjectClient.doc.getMap("meta").set("name", "Owner project");
    await waitFor(() => aliceProjectClient.doc.getMap("meta").get("name") === "Owner project");
    aliceProjectClient.doc.getMap("meta").set("name", "Alice project");
    await delay(250);
    expect(ownerProjectClient.doc.getMap("meta").get("name")).toBe("Owner project");

    await expect(connect(context, alice.token, `task:${bobTask.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });

  it("delivers initial state to fresh clients without unauthorized error", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Initial sync",
      prefix: "INI",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    ownerClient.doc.getMap("meta").set("name", "Seeded value");
    await delay(100);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const freshClient = await connect(context, alice.token, `project:${project.id}`);
      await waitFor(() => freshClient.doc.getMap("meta").get("name") === "Seeded value");
      await delay(25);
      expect(context.registry.count()).toBe(2);
      freshClient.provider.destroy();
      freshClient.socket.destroy();
      await waitFor(() => context.registry.count() === 1);
    }
  });

  it("keeps own_only + manage_board read-only while manage_board writes", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Manage board",
      prefix: "MGB",
    });
    const ownManageRole = await createRole(context.app, owner.token, project.id, {
      name: "Own manage board",
      flags: { view_project: true, manage_board: true },
      ownOnly: true,
    });
    const manageRole = await createRole(context.app, owner.token, project.id, {
      name: "Manage board",
      flags: { view_project: true, manage_board: true },
      ownOnly: false,
    });
    await addProjectMember(context.app, owner.token, project.id, alice.id, ownManageRole.id);
    await addProjectMember(context.app, owner.token, project.id, bob.id, manageRole.id);

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const bobClient = await connect(context, bob.token, `project:${project.id}`);

    ownerClient.doc.getMap("meta").set("name", "Owner baseline");
    await waitFor(() => aliceClient.doc.getMap("meta").get("name") === "Owner baseline");
    await waitFor(() => bobClient.doc.getMap("meta").get("name") === "Owner baseline");

    aliceClient.doc.getMap("meta").set("name", "Alice blocked");
    await delay(250);
    expect(ownerClient.doc.getMap("meta").get("name")).toBe("Owner baseline");

    bobClient.doc.getMap("meta").set("name", "Bob allowed");
    await waitFor(() => ownerClient.doc.getMap("meta").get("name") === "Bob allowed");
  });

  it("allows only workspace owners to write workspace documents", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const coOwner = await register(context.app, "coowner@example.com", "CoOwner");
    const admin = await register(context.app, "admin@example.com", "Admin");
    const member = await register(context.app, "member@example.com", "Member");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, coOwner.id, "owner");
    await addWorkspaceMember(context.app, owner.token, team.id, admin.id, "admin");
    await addWorkspaceMember(context.app, owner.token, team.id, member.id, "member");

    const ownerClient = await connect(context, owner.token, `workspace:${team.id}`);
    const coOwnerClient = await connect(context, coOwner.token, `workspace:${team.id}`);
    const adminClient = await connect(context, admin.token, `workspace:${team.id}`);
    const memberClient = await connect(context, member.token, `workspace:${team.id}`);

    ownerClient.doc.getMap("meta").set("name", "Owner value");
    await waitFor(() => coOwnerClient.doc.getMap("meta").get("name") === "Owner value");
    await waitFor(() => adminClient.doc.getMap("meta").get("name") === "Owner value");
    await waitFor(() => memberClient.doc.getMap("meta").get("name") === "Owner value");

    coOwnerClient.doc.getMap("meta").set("name", "CoOwner value");
    await waitFor(() => ownerClient.doc.getMap("meta").get("name") === "CoOwner value");
    await waitFor(() => adminClient.doc.getMap("meta").get("name") === "CoOwner value");
    await waitFor(() => memberClient.doc.getMap("meta").get("name") === "CoOwner value");

    adminClient.doc.getMap("meta").set("name", "Admin blocked");
    memberClient.doc.getMap("meta").set("name", "Member blocked");
    await delay(250);
    expect(ownerClient.doc.getMap("meta").get("name")).toBe("CoOwner value");
    expect(coOwnerClient.doc.getMap("meta").get("name")).toBe("CoOwner value");
  });

  it("keeps view documents reserved while REST saved views work", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Reserved view",
      prefix: "RSV",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );
    const view = await createProjectView(context.app, owner.token, project.id, {
      name: "Board view",
      kind: "board",
      scopeKind: "project",
    });

    const restResponse = await context.app.request(`/api/views/${view.id}`, {
      headers: authHeaders(owner.token),
    });
    expect(restResponse.status).toBe(200);

    await expect(connect(context, owner.token, `view:${view.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, alice.token, `view:${view.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, owner.token, "view:reserved-id")).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });
});

describe("sync gateway connection revocation", () => {
  it("closes sessions on project member role change and removal and blocks reconnect", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Revoke",
      prefix: "REV",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    const membership = await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const disconnectedOnRole = waitForDisconnect(aliceClient.provider);

    const roleResponse = await context.app.request(
      `/api/projects/${project.id}/members/${membership.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...authHeaders(owner.token) },
        body: JSON.stringify({ roleId: roleByPreset(roles, "viewer").id }),
      },
    );
    expect(roleResponse.status).toBe(200);
    await disconnectedOnRole;
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const viewerClient = await connect(context, alice.token, `project:${project.id}`);
    const disconnectedOnRemove = waitForDisconnect(viewerClient.provider);
    const removeResponse = await context.app.request(
      `/api/projects/${project.id}/members/${membership.id}`,
      { method: "DELETE", headers: authHeaders(owner.token) },
    );
    expect(removeResponse.status).toBe(200);
    await disconnectedOnRemove;
    ownerClient.doc.getMap("meta").set("name", "After project remove");
    await delay(250);
    expect(viewerClient.doc.getMap("meta").get("name")).not.toBe("After project remove");
    viewerClient.provider.destroy();
    viewerClient.socket.destroy();

    await expect(connect(context, alice.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });

  it("closes sessions on workspace member removal and project archive", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Archive",
      prefix: "ARC",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Archive task",
    });

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const ownerTaskClient = await connect(context, owner.token, `task:${task.id}`);
    const archiveClose = waitForDisconnect(ownerClient.provider);
    const archiveTaskClose = waitForDisconnect(ownerTaskClient.provider);
    const archiveResponse = await context.app.request(`/api/projects/${project.id}/archive`, {
      method: "POST",
      headers: authHeaders(owner.token),
    });
    expect(archiveResponse.status).toBe(200);
    await Promise.all([archiveClose, archiveTaskClose]);
    ownerClient.provider.destroy();
    ownerClient.socket.destroy();
    ownerTaskClient.provider.destroy();
    ownerTaskClient.socket.destroy();

    await expect(connect(context, owner.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, alice.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    await expect(connect(context, owner.token, `task:${task.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );

    const restoreResponse = await context.app.request(`/api/projects/${project.id}/restore`, {
      method: "POST",
      headers: authHeaders(owner.token),
    });
    expect(restoreResponse.status).toBe(200);

    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const wsOwnerClient = await connect(context, owner.token, `project:${project.id}`);
    const removeClose = waitForDisconnect(aliceClient.provider);
    const removeResponse = await context.app.request(
      `/api/workspaces/${team.id}/members/${alice.id}`,
      { method: "DELETE", headers: authHeaders(owner.token) },
    );
    expect(removeResponse.status).toBe(200);
    await removeClose;
    wsOwnerClient.doc.getMap("meta").set("name", "After workspace remove");
    await delay(250);
    expect(aliceClient.doc.getMap("meta").get("name")).not.toBe("After workspace remove");
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    await expect(connect(context, alice.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });

  it("closes affected sessions on project role flag changes", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Flags",
      prefix: "FLG",
    });
    const customRole = await createRole(context.app, owner.token, project.id, {
      name: "Custom",
      flags: { view_project: true, edit_tasks: true, comment: true },
    });
    await addProjectMember(context.app, owner.token, project.id, alice.id, customRole.id);

    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const disconnected = waitForDisconnect(aliceClient.provider);
    const patchResponse = await context.app.request(
      `/api/projects/${project.id}/roles/${customRole.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...authHeaders(owner.token) },
        body: JSON.stringify({ flags: { edit_tasks: false } }),
      },
    );
    expect(patchResponse.status).toBe(200);
    await disconnected;
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    ownerClient.doc.getMap("meta").set("name", "Owner only");
    const downgradedClient = await connect(context, alice.token, `project:${project.id}`);
    await waitFor(() => downgradedClient.doc.getMap("meta").get("name") === "Owner only");
    downgradedClient.doc.getMap("meta").set("name", "Alice blocked");
    await delay(250);
    expect(ownerClient.doc.getMap("meta").get("name")).toBe("Owner only");
  });

  it("closes active sessions on logout and rejects expired sessions", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Sessions",
      prefix: "SES",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    const memberRole = roleByPreset(roles, "member");
    await addProjectMember(context.app, owner.token, project.id, alice.id, memberRole.id);
    await addProjectMember(context.app, owner.token, project.id, bob.id, memberRole.id);

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const logoutClose = waitForDisconnect(aliceClient.provider);
    const logoutResponse = await context.app.request("/api/auth/logout", {
      method: "POST",
      headers: authHeaders(alice.token),
    });
    expect(logoutResponse.status).toBe(200);
    await logoutClose;
    ownerClient.doc.getMap("meta").set("name", "After logout");
    await delay(250);
    expect(aliceClient.doc.getMap("meta").get("name")).not.toBe("After logout");
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    await expect(connect(context, alice.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:unauthorized",
    );

    const bobClient = await connect(context, bob.token, `project:${project.id}`);
    const expiredClose = waitForDisconnect(bobClient.provider);
    context.db
      .prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
      .run("2026-02-28T23:59:59.000Z", bob.id);
    bobClient.doc.getMap("meta").set("name", "Expired write");
    await expiredClose;
    await delay(250);
    expect(ownerClient.doc.getMap("meta").get("name")).toBe("After logout");
    bobClient.provider.destroy();
    bobClient.socket.destroy();

    await expect(connect(context, bob.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:unauthorized",
    );
  });

  it("revokes passive sessions when expires_at elapses without outgoing messages", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Passive expiry",
      prefix: "EXP",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const expiryTime = new Date(context.clock.current.getTime() + 500);
    context.db
      .prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
      .run(expiryTime.toISOString(), alice.id);

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const passiveExpiredClose = waitForDisconnect(aliceClient.provider);
    ownerClient.doc.getMap("meta").set("name", "Before passive expiry");
    await waitFor(() => aliceClient.doc.getMap("meta").get("name") === "Before passive expiry");

    await passiveExpiredClose;
    expect(context.registry.count()).toBe(1);
    ownerClient.doc.getMap("meta").set("name", "After passive expiry");
    await delay(250);
    expect(aliceClient.doc.getMap("meta").get("name")).toBe("Before passive expiry");
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    context.clock.current = new Date(expiryTime.getTime() + 1);
    await expect(connect(context, alice.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:unauthorized",
    );
  });

  it("grants project access via group and stops broadcasts on group removal", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const group = await createGroup(context.app, owner.token, team.id, "Editors");
    await addGroupMember(context.app, owner.token, team.id, group.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Group sync",
      prefix: "GRP",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectGroupMember(
      context.app,
      owner.token,
      project.id,
      group.id,
      roleByPreset(roles, "member").id,
    );
    const independent = await createProject(context.app, owner.token, team.id, {
      name: "Independent",
      prefix: "IND",
    });
    const independentRoles = await listRoles(context.app, owner.token, independent.id);
    await addProjectMember(
      context.app,
      owner.token,
      independent.id,
      alice.id,
      roleByPreset(independentRoles, "member").id,
    );

    const ownerClient = await connect(context, owner.token, `project:${project.id}`);
    const aliceClient = await connect(context, alice.token, `project:${project.id}`);
    const ownerIndependentClient = await connect(context, owner.token, `project:${independent.id}`);
    const aliceIndependentClient = await connect(context, alice.token, `project:${independent.id}`);
    ownerClient.doc.getMap("meta").set("name", "Group shared");
    await waitFor(() => aliceClient.doc.getMap("meta").get("name") === "Group shared");

    const disconnected = waitForDisconnect(aliceClient.provider);
    const removeResponse = await context.app.request(
      `/api/workspaces/${team.id}/groups/${group.id}/members/${alice.id}`,
      { method: "DELETE", headers: authHeaders(owner.token) },
    );
    expect(removeResponse.status).toBe(200);
    await disconnected;
    ownerClient.doc.getMap("meta").set("name", "After group removal");
    await delay(250);
    expect(aliceClient.doc.getMap("meta").get("name")).toBe("Group shared");
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    expect(context.registry.count()).toBe(3);
    ownerIndependentClient.doc.getMap("meta").set("name", "Independent still live");
    await waitFor(
      () => aliceIndependentClient.doc.getMap("meta").get("name") === "Independent still live",
    );
    aliceIndependentClient.provider.destroy();
    aliceIndependentClient.socket.destroy();
    ownerIndependentClient.provider.destroy();
    ownerIndependentClient.socket.destroy();

    await expect(connect(context, alice.token, `project:${project.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });

  it("revokes own_only task connection on unassignment and stops broadcasts", async () => {
    const context = await setup();
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Unassign",
      prefix: "UNA",
    });
    const ownRole = await createRole(context.app, owner.token, project.id, {
      name: "Own only",
      flags: { view_project: true, edit_tasks: true, comment: true },
      ownOnly: true,
    });
    await addProjectMember(context.app, owner.token, project.id, alice.id, ownRole.id);
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Alice task",
      assignees: [alice.id],
    });

    const ownerClient = await connect(context, owner.token, `task:${task.id}`);
    const aliceClient = await connect(context, alice.token, `task:${task.id}`);
    ownerClient.doc.getMap("fields").set("title", "Before unassign");
    await waitFor(() => aliceClient.doc.getMap("fields").get("title") === "Before unassign");

    const disconnected = waitForDisconnect(aliceClient.provider);
    const patchResponse = await context.app.request(`/api/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ assignees: [bob.id] }),
    });
    expect(patchResponse.status).toBe(200);
    await disconnected;
    ownerClient.doc.getMap("fields").set("title", "After unassign");
    await delay(250);
    expect(aliceClient.doc.getMap("fields").get("title")).toBe("Before unassign");
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    await expect(connect(context, alice.token, `task:${task.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });
});

describe("sync SQLite persistence, materialization and rebuild", () => {
  it("materializes WS edits, survives gateway restart and rebuilds read models", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Before WS",
      prefix: "WS",
    });
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Before task",
      priority: "high",
      assignees: [owner.id],
    });

    const projectClient = await connect(context, owner.token, `project:${project.id}`);
    const taskClient = await connect(context, owner.token, `task:${task.id}`);
    projectClient.doc.getMap("meta").set("name", "WS project name");
    taskClient.doc.getMap("fields").set("title", "WS task title");

    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "WS project name",
    );
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as
            { title?: string } | undefined
        )?.title === "WS task title",
    );
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM yjs_documents WHERE document_name = ?")
        .get(`project:${project.id}`),
    ).toBeTruthy();

    projectClient.provider.destroy();
    projectClient.socket.destroy();
    taskClient.provider.destroy();
    taskClient.socket.destroy();
    const oldServer = context.server;
    await context.gateway.destroy();
    await new Promise<void>((resolve) => {
      oldServer.close(() => resolve());
      oldServer.closeAllConnections();
    });

    const restarted = new SyncGateway({
      db: context.db,
      now: () => context.clock.current,
      debounce: 50,
    });
    const server = createServer();
    server.on("upgrade", (request, socket, head) => restarted.handleUpgrade(request, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    context.gateway = restarted;
    context.server = server;
    context.wsUrl = `ws://127.0.0.1:${port}/sync`;

    const freshProject = await connect(context, owner.token, `project:${project.id}`);
    await waitFor(() => freshProject.doc.getMap("meta").get("name") === "WS project name");
    const freshTask = await connect(context, owner.token, `task:${task.id}`);
    await waitFor(() => freshTask.doc.getMap("fields").get("title") === "WS task title");
    expect(freshTask.doc.getMap("fields").get("projectId")).toBe(project.id);
    expect(freshTask.doc.getMap("fields").get("humanId")).toBe(task.humanId);
    expect(freshTask.doc.getMap("fields").get("createdBy")).toBe(owner.id);

    context.db.prepare("UPDATE projects SET name = 'Wiped' WHERE id = ?").run(project.id);
    context.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
    expect(
      context.db.prepare("SELECT 1 AS ok FROM tasks WHERE id = ?").get(task.id),
    ).toBeUndefined();
    expect(
      context.db.prepare("SELECT 1 AS ok FROM task_assignees WHERE task_id = ?").get(task.id),
    ).toBeUndefined();

    const rebuilt = restarted.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(rebuilt.applied).toBeGreaterThanOrEqual(2);
    const rebuiltProject = context.db
      .prepare("SELECT name FROM projects WHERE id = ?")
      .get(project.id) as { name: string };
    const rebuiltTask = context.db
      .prepare(
        "SELECT id, project_id, human_id, title, created_by, priority FROM tasks WHERE id = ?",
      )
      .get(task.id) as {
      id: string;
      project_id: string;
      human_id: string;
      title: string;
      created_by: string;
      priority: string;
    };
    const rebuiltAssignees = context.db
      .prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
      .all(task.id) as unknown as { user_id: string }[];
    expect(rebuiltProject.name).toBe("WS project name");
    expect(rebuiltTask).toEqual({
      id: task.id,
      project_id: project.id,
      human_id: task.humanId,
      title: "WS task title",
      created_by: owner.id,
      priority: "high",
    });
    expect(rebuiltAssignees.map((row) => row.user_id)).toEqual([owner.id]);

    const rebuiltAgain = restarted.rebuildAll();
    expect(rebuiltAgain).toEqual(rebuilt);
    expect(
      context.db
        .prepare(
          "SELECT id, project_id, human_id, title, created_by, priority FROM tasks WHERE id = ?",
        )
        .get(task.id),
    ).toEqual(rebuiltTask);
    expect(
      (
        context.db
          .prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
          .all(task.id) as unknown as { user_id: string }[]
      ).map((row) => row.user_id),
    ).toEqual([owner.id]);
  });

  it("does not materialize read-only writes and loads fresh after corrupt state", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const viewer = await register(context.app, "viewer@example.com", "Viewer");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, viewer.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Corrupt load",
      prefix: "CRP",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      viewer.id,
      roleByPreset(roles, "viewer").id,
    );

    const garbage = new Uint8Array([1, 2, 3, 4, 5]);
    const documentName = `project:${project.id}`;
    context.db
      .prepare(
        "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
          "VALUES (?, ?, 1, ?, ?)",
      )
      .run(documentName, garbage, syncStateChecksum(garbage), context.clock.current.toISOString());

    const viewerClient = await connect(context, viewer.token, documentName);
    viewerClient.doc.getMap("meta").set("name", "Viewer blocked");
    await delay(250);
    const afterViewerProject = context.db
      .prepare("SELECT name FROM projects WHERE id = ?")
      .get(project.id) as { name: string };
    const afterViewerDoc = context.db
      .prepare("SELECT version FROM yjs_documents WHERE document_name = ?")
      .get(documentName) as { version: number };
    expect(afterViewerProject.name).toBe("Corrupt load");
    expect(Number(afterViewerDoc.version)).toBe(1);

    const ownerClient = await connect(context, owner.token, documentName);
    ownerClient.doc.getMap("meta").set("name", "Owner persisted");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Owner persisted",
    );
    expect(
      Number(
        (
          context.db
            .prepare("SELECT version FROM yjs_documents WHERE document_name = ?")
            .get(documentName) as { version: number }
        ).version,
      ),
    ).toBe(2);
  });

  it("keeps InMemorySyncPersistence working without writing yjs_documents", async () => {
    const persistence = new InMemorySyncPersistence();
    const context = await setup({ debounce: 50, persistence });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Memory initial",
      prefix: "MEM",
    });

    const documentName = `project:${project.id}`;
    const client = await connect(context, owner.token, documentName);
    client.doc.getMap("meta").set("name", "Memory updated");

    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Memory updated",
    );
    expect(persistence.load(documentName)).not.toBeNull();
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM yjs_documents WHERE document_name = ?")
        .get(documentName),
    ).toBeUndefined();
  });

  it("blocks project role changes from writers without manage_members", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Role guard",
      prefix: "RGD",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const documentName = `project:${project.id}`;
    const ownerClient = await connect(context, owner.token, documentName);
    const initialRole = new Y.Map<unknown>();
    initialRole.set("id", "r-initial");
    initialRole.set("name", "Reviewer");
    initialRole.set("preset", null);
    initialRole.set("flags", {
      view_project: true,
      edit_tasks: false,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: true,
    });
    initialRole.set("ownOnly", false);
    ownerClient.doc.getArray("roles").push([initialRole]);
    await waitFor(() =>
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-initial", project.id),
    );

    const aliceClient = await connect(context, alice.token, documentName);
    await waitFor(() => aliceClient.doc.getArray("roles").length === 1);
    const aliceDisconnected = waitForDisconnect(aliceClient.provider);
    const evilRole = new Y.Map<unknown>();
    evilRole.set("id", "r-evil");
    evilRole.set("name", "Escalated");
    evilRole.set("preset", null);
    evilRole.set("flags", {
      view_project: true,
      edit_tasks: true,
      manage_board: true,
      manage_fields: true,
      manage_automations: true,
      manage_members: true,
      comment: true,
    });
    evilRole.set("ownOnly", false);
    aliceClient.doc.getArray("roles").push([evilRole]);
    await aliceDisconnected;
    aliceClient.provider.destroy();
    aliceClient.socket.destroy();

    expect(ownerClient.doc.getArray("roles").length).toBe(1);
    expect(
      (ownerClient.doc.getArray("roles").get(0) as Y.Map<unknown> | undefined)?.get("id"),
    ).toBe("r-initial");

    // Subsequent owner edit must not persist the rejected role change.
    ownerClient.doc.getMap("meta").set("name", "Owner after blocked role");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Owner after blocked role",
    );
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-evil", project.id),
    ).toBeUndefined();
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-initial", project.id),
    ).toBeTruthy();

    // SyncStep2 with an unauthorized role change is also rejected before entering the shared doc.
    const offlineDoc = new Y.Doc();
    const offlineEvilRole = new Y.Map<unknown>();
    offlineEvilRole.set("id", "r-syncstep2-evil");
    offlineEvilRole.set("name", "Offline escalated");
    offlineEvilRole.set("preset", null);
    offlineEvilRole.set("flags", {
      view_project: true,
      edit_tasks: true,
      manage_board: true,
      manage_fields: true,
      manage_automations: true,
      manage_members: true,
      comment: true,
    });
    offlineEvilRole.set("ownOnly", false);
    offlineDoc.getArray("roles").push([offlineEvilRole]);
    const offlineSocket = new HocuspocusProviderWebsocket({
      url: context.wsUrl,
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    });
    const offlineProvider = new HocuspocusProvider({
      websocketProvider: offlineSocket,
      name: documentName,
      document: offlineDoc,
      token: alice.token,
    });
    context.sockets.push(offlineSocket);
    context.providers.push(offlineProvider);
    const offlineDisconnected = waitForDisconnect(offlineProvider);
    offlineProvider.attach();
    await offlineDisconnected;
    offlineProvider.destroy();
    offlineSocket.destroy();

    expect(ownerClient.doc.getArray("roles").length).toBe(1);
    ownerClient.doc.getMap("meta").set("name", "Owner after SyncStep2 block");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Owner after SyncStep2 block",
    );
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-syncstep2-evil", project.id),
    ).toBeUndefined();

    // edit_tasks without manage_board cannot change columns or archive the project.
    const columnClient = await connect(context, alice.token, documentName);
    const columnDisconnected = waitForDisconnect(columnClient.provider);
    const evilColumn = new Y.Map<unknown>();
    evilColumn.set("id", "c-evil");
    evilColumn.set("name", "Unauthorized column");
    evilColumn.set("position", 99);
    columnClient.doc.getArray("columns").push([evilColumn]);
    await columnDisconnected;
    columnClient.provider.destroy();
    columnClient.socket.destroy();

    expect(ownerClient.doc.getArray("columns").length).toBe(0);
    const archiveClient = await connect(context, alice.token, documentName);
    const archiveDisconnected = waitForDisconnect(archiveClient.provider);
    archiveClient.doc.getMap("meta").set("archivedAt", "2026-03-01T00:00:00.000Z");
    await archiveDisconnected;
    archiveClient.provider.destroy();
    archiveClient.socket.destroy();

    expect(ownerClient.doc.getMap("meta").get("archivedAt")).toBeUndefined();
    ownerClient.doc.getMap("meta").set("name", "Owner after board block");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Owner after board block",
    );
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM columns WHERE id = ? AND project_id = ?")
        .get("c-evil", project.id),
    ).toBeUndefined();
    expect(
      (
        context.db.prepare("SELECT archived_at FROM projects WHERE id = ?").get(project.id) as {
          archived_at: string | null;
        }
      ).archived_at,
    ).toBeNull();

    context.gateway.rebuildAll();
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-evil", project.id),
    ).toBeUndefined();
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-syncstep2-evil", project.id),
    ).toBeUndefined();
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM columns WHERE id = ? AND project_id = ?")
        .get("c-evil", project.id),
    ).toBeUndefined();

    ownerClient.provider.destroy();
    ownerClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);

    const cleanAlice = await connect(context, alice.token, documentName);
    await waitFor(() => cleanAlice.doc.getArray("roles").length === 1);
    cleanAlice.doc.getMap("meta").set("name", "Member renamed");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Member renamed",
    );
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM project_roles WHERE id = ? AND project_id = ?")
        .get("r-initial", project.id),
    ).toBeTruthy();
  });

  it("rolls back yjs_documents when materialization returns applied false", async () => {
    let shouldReject = false;
    class RejectingMaterializer extends SyncMaterializer {
      override applyDocument(
        documentName: string,
        document: Y.Doc,
        timestamp?: string,
        options?: ApplyDocumentOptions,
      ) {
        if (shouldReject) {
          return {
            documentName,
            kind: "project" as const,
            applied: false,
            reason: "rejected",
          };
        }
        return super.applyDocument(documentName, document, timestamp, options);
      }
    }

    const context = await setup({
      debounce: 50,
      createMaterializer: (db, now) => new RejectingMaterializer({ db, now }),
    });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Initial rollback",
      prefix: "RBK",
    });

    const documentName = `project:${project.id}`;
    const ownerClient = await connect(context, owner.token, documentName);
    ownerClient.doc.getMap("meta").set("name", "Committed state");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
            { name?: string } | undefined
        )?.name === "Committed state",
    );

    const beforeRow = context.db
      .prepare("SELECT version, state FROM yjs_documents WHERE document_name = ?")
      .get(documentName) as { version: number; state: Uint8Array };
    expect(Number(beforeRow.version)).toBe(1);

    shouldReject = true;
    ownerClient.doc.getMap("meta").set("name", "Should roll back");
    await delay(250);

    const afterRow = context.db
      .prepare("SELECT version, state FROM yjs_documents WHERE document_name = ?")
      .get(documentName) as { version: number; state: Uint8Array };
    expect(Number(afterRow.version)).toBe(1);
    const decoded = new Y.Doc();
    Y.applyUpdate(decoded, new Uint8Array(afterRow.state));
    expect(decoded.getMap("meta").get("name")).toBe("Committed state");
    decoded.destroy();
    expect(
      (
        context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as {
          name: string;
        }
      ).name,
    ).toBe("Committed state");
  });

  it("preserves newer REST edits across disconnected and connected WS edits", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Initial project",
      prefix: "MIX",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      bob.id,
      roleByPreset(roles, "member").id,
    );
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Initial task",
      priority: "low",
      assignees: [owner.id],
    });

    // Disconnected REST -> WS on task (same fixed clock as well as fresh state).
    const taskClient = await connect(context, owner.token, `task:${task.id}`);
    taskClient.doc.getMap("fields").set("title", "WS task v1");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
            title: string;
          }
        ).title === "WS task v1",
    );
    taskClient.provider.destroy();
    taskClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);

    const restTaskRes = await context.app.request(`/api/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({
        title: "REST task title",
        priority: "urgent",
        assignees: [bob.id],
      }),
    });
    expect(restTaskRes.status).toBe(200);

    const reconnectedTask = await connect(context, owner.token, `task:${task.id}`);
    await waitFor(() => reconnectedTask.doc.getMap("fields").get("title") === "REST task title");
    expect(reconnectedTask.doc.getMap("fields").get("priority")).toBe("urgent");
    expect(reconnectedTask.doc.getArray("assignees").toArray()).toEqual([bob.id]);

    reconnectedTask.doc.getMap("fields").set("description", "WS task desc");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT description FROM tasks WHERE id = ?").get(task.id) as {
            description: string;
          }
        ).description === "WS task desc",
    );
    const taskRow = context.db
      .prepare("SELECT title, priority, description FROM tasks WHERE id = ?")
      .get(task.id) as { title: string; priority: string; description: string };
    expect(taskRow).toEqual({
      title: "REST task title",
      priority: "urgent",
      description: "WS task desc",
    });
    const assigneeRows = context.db
      .prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
      .all(task.id) as unknown as { user_id: string }[];
    expect(assigneeRows.map((row) => row.user_id)).toEqual([bob.id]);

    // Connected REST -> WS on project (while WS client stays connected).
    const projectClient = await connect(context, owner.token, `project:${project.id}`);
    projectClient.doc.getMap("meta").set("name", "WS project v1");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as {
            name: string;
          }
        ).name === "WS project v1",
    );

    const restProjectRes = await context.app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ name: "REST project name" }),
    });
    expect(restProjectRes.status).toBe(200);

    projectClient.doc.getMap("meta").set("description", "WS project desc");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT description FROM projects WHERE id = ?").get(project.id) as {
            description: string | null;
          }
        ).description === "WS project desc",
    );
    await waitFor(() => projectClient.doc.getMap("meta").get("name") === "REST project name");
    const projectRow = context.db
      .prepare("SELECT name, description FROM projects WHERE id = ?")
      .get(project.id) as { name: string; description: string };
    expect(projectRow).toEqual({
      name: "REST project name",
      description: "WS project desc",
    });

    // Rebuild keeps merged REST + WS state.
    context.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
    context.db
      .prepare("UPDATE projects SET name = 'Wiped', description = NULL WHERE id = ?")
      .run(project.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      context.db
        .prepare("SELECT title, priority, description FROM tasks WHERE id = ?")
        .get(task.id),
    ).toEqual({
      title: "REST task title",
      priority: "urgent",
      description: "WS task desc",
    });
    expect(
      context.db.prepare("SELECT name, description FROM projects WHERE id = ?").get(project.id),
    ).toEqual({
      name: "REST project name",
      description: "WS project desc",
    });
  });

  it("enforces comment ACL before applying updates and during materialization", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const editorNoComment = await register(context.app, "editor@example.com", "Editor");
    const commenter = await register(context.app, "commenter@example.com", "Commenter");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, editorNoComment.id);
    await addWorkspaceMember(context.app, owner.token, team.id, commenter.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Comments ACL",
      prefix: "CML",
    });
    const noCommentRole = await createRole(context.app, owner.token, project.id, {
      name: "No comment editor",
      flags: { view_project: true, edit_tasks: true, comment: false },
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      editorNoComment.id,
      noCommentRole.id,
    );
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      commenter.id,
      roleByPreset(roles, "member").id,
    );
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Comment task",
    });

    const documentName = `task:${task.id}`;
    const ownerClient = await connect(context, owner.token, documentName);
    const ownerComment = new Y.Map<unknown>();
    ownerComment.set("id", "cm-owner");
    ownerComment.set("authorId", owner.id);
    ownerComment.set("body", "Owner note");
    ownerComment.set("mentions", []);
    ownerComment.set("createdAt", context.clock.current.toISOString());
    ownerComment.set("editedAt", null);
    ownerClient.doc.getArray("comments").push([ownerComment]);
    await waitFor(() =>
      context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-owner"),
    );

    // Editor without `comment` cannot spoof author, edit or delete owner's comment.
    const spoofClient = await connect(context, editorNoComment.token, documentName);
    await waitFor(() => spoofClient.doc.getArray("comments").length === 1);
    const spoofDisconnected = waitForDisconnect(spoofClient.provider);
    const spoofed = new Y.Map<unknown>();
    spoofed.set("id", "cm-spoof");
    spoofed.set("authorId", owner.id);
    spoofed.set("body", "Forged by editor");
    spoofed.set("mentions", []);
    spoofed.set("createdAt", context.clock.current.toISOString());
    spoofed.set("editedAt", null);
    spoofClient.doc.getArray("comments").push([spoofed]);
    await spoofDisconnected;
    spoofClient.provider.destroy();
    spoofClient.socket.destroy();

    const deleteClient = await connect(context, editorNoComment.token, documentName);
    await waitFor(() => deleteClient.doc.getArray("comments").length === 1);
    const deleteDisconnected = waitForDisconnect(deleteClient.provider);
    deleteClient.doc.getArray("comments").delete(0, 1);
    await deleteDisconnected;
    deleteClient.provider.destroy();
    deleteClient.socket.destroy();

    const editClient = await connect(context, editorNoComment.token, documentName);
    await waitFor(() => editClient.doc.getArray("comments").length === 1);
    const editDisconnected = waitForDisconnect(editClient.provider);
    (editClient.doc.getArray("comments").get(0) as Y.Map<unknown>).set(
      "authorId",
      editorNoComment.id,
    );
    await editDisconnected;
    editClient.provider.destroy();
    editClient.socket.destroy();

    // Editor without `comment` can still edit task fields without touching comments.
    const titleClient = await connect(context, editorNoComment.token, documentName);
    await waitFor(() => titleClient.doc.getArray("comments").length === 1);
    titleClient.doc.getMap("fields").set("title", "Edited by no-comment editor");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
            title: string;
          }
        ).title === "Edited by no-comment editor",
    );
    expect(ownerClient.doc.getArray("comments").length).toBe(1);
    expect(
      context.db.prepare("SELECT author_id, body FROM comments WHERE id = ?").get("cm-owner"),
    ).toEqual({ author_id: owner.id, body: "Owner note" });
    expect(
      context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-spoof"),
    ).toBeUndefined();

    // SyncStep2 with a forged comment is rejected before entering the shared Y.Doc.
    const offlineDoc = new Y.Doc();
    const offlineComment = new Y.Map<unknown>();
    offlineComment.set("id", "cm-offline-spoof");
    offlineComment.set("authorId", owner.id);
    offlineComment.set("body", "Offline spoof");
    offlineComment.set("mentions", []);
    offlineComment.set("createdAt", context.clock.current.toISOString());
    offlineComment.set("editedAt", null);
    offlineDoc.getArray("comments").push([offlineComment]);
    const offlineSocket = new HocuspocusProviderWebsocket({
      url: context.wsUrl,
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    });
    const offlineProvider = new HocuspocusProvider({
      websocketProvider: offlineSocket,
      name: documentName,
      document: offlineDoc,
      token: editorNoComment.token,
    });
    context.sockets.push(offlineSocket);
    context.providers.push(offlineProvider);
    const offlineDisconnected = waitForDisconnect(offlineProvider);
    offlineProvider.attach();
    await offlineDisconnected;
    offlineProvider.destroy();
    offlineSocket.destroy();
    expect(ownerClient.doc.getArray("comments").length).toBe(1);

    // Member with `comment` can add and edit own comment, but cannot change author or delete owner's.
    const memberClient = await connect(context, commenter.token, documentName);
    await waitFor(() => memberClient.doc.getArray("comments").length === 1);
    const memberComment = new Y.Map<unknown>();
    memberComment.set("id", "cm-member");
    memberComment.set("authorId", commenter.id);
    memberComment.set("body", "Member note");
    memberComment.set("mentions", []);
    memberComment.set("createdAt", context.clock.current.toISOString());
    memberComment.set("editedAt", null);
    memberClient.doc.getArray("comments").push([memberComment]);
    await waitFor(() =>
      context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-member"),
    );

    (memberClient.doc.getArray("comments").get(1) as Y.Map<unknown>).set("body", "Member edited");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT body FROM comments WHERE id = ?").get("cm-member") as {
            body: string;
          }
        ).body === "Member edited",
    );

    const reauthorDisconnected = waitForDisconnect(memberClient.provider);
    (memberClient.doc.getArray("comments").get(1) as Y.Map<unknown>).set("authorId", owner.id);
    await reauthorDisconnected;
    memberClient.provider.destroy();
    memberClient.socket.destroy();
    expect(
      context.db.prepare("SELECT author_id FROM comments WHERE id = ?").get("cm-member"),
    ).toEqual({ author_id: commenter.id });

    // Owner with manage_board can delete member's comment.
    await waitFor(() => ownerClient.doc.getArray("comments").length === 2);
    ownerClient.doc.getArray("comments").delete(1, 1);
    await waitFor(
      () =>
        context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-member") ===
        undefined,
    );
    expect(
      context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-owner"),
    ).toBeTruthy();
  });

  it("revokes passive connections after materialized role change, archive and unassignment", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const alice = await register(context.app, "alice@example.com", "Alice");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, alice.id);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);

    // 1. Role flag downgrade via WS revokes passive project & task connections.
    const roleProject = await createProject(context.app, owner.token, team.id, {
      name: "WS role revoke",
      prefix: "WRR",
    });
    const customRole = await createRole(context.app, owner.token, roleProject.id, {
      name: "Revocable",
      flags: { view_project: true, edit_tasks: true, comment: true },
    });
    await addProjectMember(context.app, owner.token, roleProject.id, alice.id, customRole.id);
    const roleTask = await createTask(context.app, owner.token, roleProject.id, {
      title: "Role task",
    });

    const ownerRoleProject = await connect(context, owner.token, `project:${roleProject.id}`);
    const aliceRoleProject = await connect(context, alice.token, `project:${roleProject.id}`);
    const aliceRoleTask = await connect(context, alice.token, `task:${roleTask.id}`);
    const aliceProjClose = waitForDisconnect(aliceRoleProject.provider);
    const aliceTaskClose = waitForDisconnect(aliceRoleTask.provider);

    const updatedRole = new Y.Map<unknown>();
    updatedRole.set("id", customRole.id);
    updatedRole.set("name", "Revocable");
    updatedRole.set("preset", null);
    updatedRole.set("flags", {
      view_project: false,
      edit_tasks: false,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: false,
    });
    updatedRole.set("ownOnly", false);
    ownerRoleProject.doc.getArray("roles").push([updatedRole]);

    await Promise.all([aliceProjClose, aliceTaskClose]);
    aliceRoleProject.provider.destroy();
    aliceRoleProject.socket.destroy();
    aliceRoleTask.provider.destroy();
    aliceRoleTask.socket.destroy();
    await expect(connect(context, alice.token, `project:${roleProject.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
    ownerRoleProject.provider.destroy();
    ownerRoleProject.socket.destroy();

    // 2. Project archive via WS revokes all passive connections in the project.
    const archiveProject = await createProject(context.app, owner.token, team.id, {
      name: "WS archive revoke",
      prefix: "WAR",
    });
    const archiveRoles = await listRoles(context.app, owner.token, archiveProject.id);
    await addProjectMember(
      context.app,
      owner.token,
      archiveProject.id,
      bob.id,
      roleByPreset(archiveRoles, "member").id,
    );
    const archiveTask = await createTask(context.app, owner.token, archiveProject.id, {
      title: "Archive task",
    });
    const ownerArchiveClient = await connect(context, owner.token, `project:${archiveProject.id}`);
    const bobArchiveClient = await connect(context, bob.token, `project:${archiveProject.id}`);
    const bobArchiveTaskClient = await connect(context, bob.token, `task:${archiveTask.id}`);
    const ownerArchiveClose = waitForDisconnect(ownerArchiveClient.provider);
    const bobArchiveClose = waitForDisconnect(bobArchiveClient.provider);
    const bobArchiveTaskClose = waitForDisconnect(bobArchiveTaskClient.provider);

    ownerArchiveClient.doc.getMap("meta").set("archivedAt", "2026-03-02T00:00:00.000Z");
    await Promise.all([ownerArchiveClose, bobArchiveClose, bobArchiveTaskClose]);
    ownerArchiveClient.provider.destroy();
    ownerArchiveClient.socket.destroy();
    bobArchiveClient.provider.destroy();
    bobArchiveClient.socket.destroy();
    bobArchiveTaskClient.provider.destroy();
    bobArchiveTaskClient.socket.destroy();
    await expect(connect(context, bob.token, `project:${archiveProject.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );

    // 3. Task unassignment via WS revokes passive own_only client.
    const unassignProject = await createProject(context.app, owner.token, team.id, {
      name: "WS unassign revoke",
      prefix: "WUR",
    });
    const ownRole = await createRole(context.app, owner.token, unassignProject.id, {
      name: "Own only WS",
      flags: { view_project: true, edit_tasks: true, comment: true },
      ownOnly: true,
    });
    await addProjectMember(context.app, owner.token, unassignProject.id, alice.id, ownRole.id);
    const unassignTask = await createTask(context.app, owner.token, unassignProject.id, {
      title: "Alice owned",
      assignees: [alice.id],
    });
    const ownerTaskClient = await connect(context, owner.token, `task:${unassignTask.id}`);
    const aliceTaskClient = await connect(context, alice.token, `task:${unassignTask.id}`);
    await waitFor(() => aliceTaskClient.doc.getArray("assignees").length === 1);
    const aliceUnassignClose = waitForDisconnect(aliceTaskClient.provider);

    ownerTaskClient.doc.getArray("assignees").delete(0, 1);
    await aliceUnassignClose;
    aliceTaskClient.provider.destroy();
    aliceTaskClient.socket.destroy();
    await expect(connect(context, alice.token, `task:${unassignTask.id}`)).rejects.toThrow(
      "auth_failed:document_not_found",
    );
  });

  it("merges REST-created comments with concurrent WS comment and field edits", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Comment merge",
      prefix: "CMG",
    });
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Initial",
    });

    const documentName = `task:${task.id}`;
    const ownerClient = await connect(context, owner.token, documentName);
    const firstComment = new Y.Map<unknown>();
    firstComment.set("id", "cm-ws-1");
    firstComment.set("authorId", owner.id);
    firstComment.set("body", "WS comment 1");
    firstComment.set("mentions", []);
    firstComment.set("createdAt", context.clock.current.toISOString());
    firstComment.set("editedAt", null);
    ownerClient.doc.getArray("comments").push([firstComment]);
    await waitFor(() =>
      context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-ws-1"),
    );

    const restCommentRes = await context.app.request(`/api/tasks/${task.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ body: "REST comment" }),
    });
    expect(restCommentRes.status).toBe(201);
    const restComment = ((await restCommentRes.json()) as { comment: { id: string } }).comment;

    // Connected WS client edits title and adds another comment before seeing the REST comment.
    ownerClient.doc.transact(() => {
      ownerClient.doc.getMap("fields").set("title", "WS updated title");
      const secondComment = new Y.Map<unknown>();
      secondComment.set("id", "cm-ws-2");
      secondComment.set("authorId", owner.id);
      secondComment.set("body", "WS comment 2");
      secondComment.set("mentions", []);
      secondComment.set("createdAt", context.clock.current.toISOString());
      secondComment.set("editedAt", null);
      ownerClient.doc.getArray("comments").push([secondComment]);
    });

    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
            title: string;
          }
        ).title === "WS updated title",
    );
    await waitFor(() => ownerClient.doc.getArray("comments").length === 3);

    const rows = context.db
      .prepare("SELECT id, body FROM comments WHERE task_id = ? ORDER BY id ASC")
      .all(task.id) as unknown as { id: string; body: string }[];
    const ids = rows.map((row) => row.id);
    expect(ids).toContain("cm-ws-1");
    expect(ids).toContain("cm-ws-2");
    expect(ids).toContain(restComment.id);

    // Rebuild keeps merged comments too.
    context.db.prepare("DELETE FROM comments WHERE task_id = ?").run(task.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    const rebuiltIds = (
      context.db
        .prepare("SELECT id FROM comments WHERE task_id = ? ORDER BY id ASC")
        .all(task.id) as unknown as { id: string }[]
    ).map((row) => row.id);
    expect(rebuiltIds).toEqual(ids);
  });

  it("keeps REST task, comment, role and archive changes across rebuildAll", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Initial project",
      prefix: "RBL",
    });
    const customRole = await createRole(context.app, owner.token, project.id, {
      name: "Lead",
      flags: { view_project: true, edit_tasks: true, manage_members: true, comment: true },
    });
    const tempRole = await createRole(context.app, owner.token, project.id, {
      name: "Temp",
      flags: { view_project: true, edit_tasks: true, comment: true },
    });
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Initial task",
      priority: "low",
    });

    const projectClient = await connect(context, owner.token, `project:${project.id}`);
    const leadRoleMap = new Y.Map<unknown>();
    leadRoleMap.set("id", customRole.id);
    leadRoleMap.set("name", customRole.name);
    leadRoleMap.set("preset", null);
    leadRoleMap.set("flags", customRole.flags);
    leadRoleMap.set("ownOnly", false);
    const tempRoleMap = new Y.Map<unknown>();
    tempRoleMap.set("id", tempRole.id);
    tempRoleMap.set("name", tempRole.name);
    tempRoleMap.set("preset", null);
    tempRoleMap.set("flags", tempRole.flags);
    tempRoleMap.set("ownOnly", false);
    projectClient.doc.getArray("roles").push([leadRoleMap, tempRoleMap]);
    projectClient.doc.getMap("meta").set("name", "WS project");

    const taskClient = await connect(context, owner.token, `task:${task.id}`);
    taskClient.doc.getMap("fields").set("title", "WS task");
    const wsComment = new Y.Map<unknown>();
    wsComment.set("id", "cm-ws-orig");
    wsComment.set("authorId", owner.id);
    wsComment.set("body", "WS original comment");
    wsComment.set("mentions", []);
    wsComment.set("createdAt", context.clock.current.toISOString());
    wsComment.set("editedAt", null);
    taskClient.doc.getArray("comments").push([wsComment]);

    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as {
            name: string;
          }
        ).name === "WS project",
    );
    await waitFor(() =>
      context.db.prepare("SELECT 1 AS ok FROM comments WHERE id = ?").get("cm-ws-orig"),
    );

    projectClient.provider.destroy();
    projectClient.socket.destroy();
    taskClient.provider.destroy();
    taskClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);

    // Mutate task, comments, roles and project via REST without any subsequent WS save.
    const patchTaskRes = await context.app.request(`/api/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ title: "REST updated task", priority: "urgent" }),
    });
    expect(patchTaskRes.status).toBe(200);
    const editCommentRes = await context.app.request(`/api/tasks/${task.id}/comments/cm-ws-orig`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ body: "REST edited comment" }),
    });
    expect(editCommentRes.status).toBe(200);
    const addCommentRes = await context.app.request(`/api/tasks/${task.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ body: "REST added comment" }),
    });
    expect(addCommentRes.status).toBe(201);
    const addedComment = ((await addCommentRes.json()) as { comment: { id: string } }).comment;

    const patchRoleRes = await context.app.request(
      `/api/projects/${project.id}/roles/${customRole.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...authHeaders(owner.token) },
        body: JSON.stringify({ flags: { manage_members: false, edit_tasks: false } }),
      },
    );
    expect(patchRoleRes.status).toBe(200);
    const deleteRoleRes = await context.app.request(
      `/api/projects/${project.id}/roles/${tempRole.id}`,
      {
        method: "DELETE",
        headers: authHeaders(owner.token),
      },
    );
    expect(deleteRoleRes.status).toBe(200);
    const patchProjectRes = await context.app.request(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ name: "REST project", archived: true }),
    });
    expect(patchProjectRes.status).toBe(200);

    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      context.db.prepare("SELECT title, priority FROM tasks WHERE id = ?").get(task.id),
    ).toEqual({ title: "REST updated task", priority: "urgent" });
    expect(context.db.prepare("SELECT body FROM comments WHERE id = ?").get("cm-ws-orig")).toEqual({
      body: "REST edited comment",
    });
    expect(
      context.db.prepare("SELECT body FROM comments WHERE id = ?").get(addedComment.id),
    ).toEqual({ body: "REST added comment" });
    expect(
      context.db
        .prepare("SELECT manage_members, edit_tasks FROM project_roles WHERE id = ?")
        .get(customRole.id),
    ).toEqual({ manage_members: 0, edit_tasks: 0 });
    expect(
      context.db.prepare("SELECT 1 AS ok FROM project_roles WHERE id = ?").get(tempRole.id),
    ).toBeUndefined();
    const rebuiltProject = context.db
      .prepare("SELECT name, archived_at FROM projects WHERE id = ?")
      .get(project.id) as { name: string; archived_at: string | null };
    expect(rebuiltProject.name).toBe("REST project");
    expect(rebuiltProject.archived_at).not.toBeNull();
  });

  it("clears gateway in-memory snapshot caches when documents unload", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Cache unload",
      prefix: "CCH",
    });
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Cache task",
    });
    const projectDocName = `project:${project.id}`;
    const taskDocName = `task:${task.id}`;

    const projectClient = await connect(context, owner.token, projectDocName);
    const taskClient = await connect(context, owner.token, taskDocName);
    projectClient.doc.getMap("meta").set("name", "Loaded project");
    taskClient.doc.getMap("fields").set("title", "Loaded task");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as {
            name: string;
          }
        ).name === "Loaded project",
    );
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
            title: string;
          }
        ).title === "Loaded task",
    );

    const caches = context.gateway as unknown as {
      acceptedDocumentStates: Map<string, Uint8Array>;
      acceptedProjectRoles: Map<string, string | null>;
      acceptedProjectBoard: Map<string, string>;
      pendingWrites: Map<string, unknown>;
      pendingCommentWriters: Map<string, unknown>;
    };
    expect(caches.acceptedDocumentStates.has(projectDocName)).toBe(true);
    expect(caches.acceptedProjectRoles.has(projectDocName)).toBe(true);
    expect(caches.acceptedProjectBoard.has(projectDocName)).toBe(true);
    expect(caches.acceptedDocumentStates.has(taskDocName)).toBe(true);

    projectClient.provider.destroy();
    projectClient.socket.destroy();
    taskClient.provider.destroy();
    taskClient.socket.destroy();

    await waitFor(
      () =>
        !caches.acceptedDocumentStates.has(projectDocName) &&
        !caches.acceptedProjectRoles.has(projectDocName) &&
        !caches.acceptedProjectBoard.has(projectDocName) &&
        !caches.acceptedDocumentStates.has(taskDocName),
    );
    expect(caches.pendingWrites.has(projectDocName)).toBe(false);
    expect(caches.pendingWrites.has(taskDocName)).toBe(false);
    expect(caches.pendingCommentWriters.has(taskDocName)).toBe(false);
  });

  it("blocks WS immutable task field changes and restores row on rebuild", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const bob = await register(context.app, "bob@example.com", "Bob");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, bob.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Source project",
      prefix: "SRC",
    });
    const otherProject = await createProject(context.app, owner.token, team.id, {
      name: "Target project",
      prefix: "TGT",
    });
    const roles = await listRoles(context.app, owner.token, project.id);
    await addProjectMember(
      context.app,
      owner.token,
      project.id,
      bob.id,
      roleByPreset(roles, "member").id,
    );
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Original task",
      assignees: [owner.id],
    });

    const documentName = `task:${task.id}`;
    const ownerClient = await connect(context, owner.token, documentName);
    await waitFor(() => ownerClient.doc.getMap("fields").get("projectId") === project.id);

    const attempts: readonly [string, unknown][] = [
      ["projectId", otherProject.id],
      ["project_id", otherProject.id],
      ["humanId", "TGT-999"],
      ["createdBy", bob.id],
      ["id", "forged-task-id"],
    ];
    for (const [key, value] of attempts) {
      const attacker = await connect(context, bob.token, documentName);
      await waitFor(() => attacker.doc.getMap("fields").get("projectId") === project.id);
      const disconnected = waitForDisconnect(attacker.provider);
      attacker.doc.getMap("fields").set(key, value);
      await disconnected;
      attacker.provider.destroy();
      attacker.socket.destroy();
    }

    // Offline SyncStep2 attempting to smuggle project_id is also rejected before applying.
    const offlineDoc = new Y.Doc();
    offlineDoc.getMap("fields").set("project_id", otherProject.id);
    const offlineSocket = new HocuspocusProviderWebsocket({
      url: context.wsUrl,
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    });
    const offlineProvider = new HocuspocusProvider({
      websocketProvider: offlineSocket,
      name: documentName,
      document: offlineDoc,
      token: bob.token,
    });
    context.sockets.push(offlineSocket);
    context.providers.push(offlineProvider);
    const offlineDisconnected = waitForDisconnect(offlineProvider);
    offlineProvider.attach();
    await offlineDisconnected;
    offlineProvider.destroy();
    offlineSocket.destroy();

    expect(ownerClient.doc.getMap("fields").get("projectId")).toBe(project.id);
    expect(ownerClient.doc.getMap("fields").get("project_id")).toBeUndefined();
    expect(ownerClient.doc.getMap("fields").get("humanId")).toBe(task.humanId);
    expect(ownerClient.doc.getMap("fields").get("createdBy")).toBe(owner.id);

    ownerClient.doc.getMap("fields").set("title", "Updated safely");
    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
            title: string;
          }
        ).title === "Updated safely",
    );

    const saved = context.db
      .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
      .get(documentName) as { state: Uint8Array };
    const decoded = new Y.Doc();
    Y.applyUpdate(decoded, new Uint8Array(saved.state));
    expect(decoded.getMap("fields").get("projectId")).toBe(project.id);
    expect(decoded.getMap("fields").get("project_id")).toBeUndefined();
    expect(decoded.getMap("fields").get("humanId")).toBe(task.humanId);
    expect(decoded.getMap("fields").get("createdBy")).toBe(owner.id);
    decoded.destroy();

    context.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      context.db
        .prepare("SELECT id, project_id, human_id, created_by, title FROM tasks WHERE id = ?")
        .get(task.id),
    ).toEqual({
      id: task.id,
      project_id: project.id,
      human_id: task.humanId,
      created_by: owner.id,
      title: "Updated safely",
    });
    expect(
      context.db.prepare("SELECT 1 AS ok FROM tasks WHERE project_id = ?").get(otherProject.id),
    ).toBeUndefined();

    const rebuiltAgain = context.gateway.rebuildAll();
    expect(rebuiltAgain).toEqual(rebuilt);
    expect(
      context.db.prepare("SELECT 1 AS ok FROM tasks WHERE project_id = ?").get(otherProject.id),
    ).toBeUndefined();
  });

  it("excludes non-workspace users from responsible and assignees on WS and rebuild", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const outsider = await register(context.app, "outsider@example.com", "Outsider");
    const team = await createTeam(context.app, owner.token);
    await createTeam(context.app, outsider.token, "Foreign team");
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Isolation",
      prefix: "ISO",
    });
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Scoped task",
      assignees: [owner.id],
    });

    const documentName = `task:${task.id}`;
    const ownerClient = await connect(context, owner.token, documentName);
    await waitFor(() => ownerClient.doc.getArray("assignees").length === 1);

    ownerClient.doc.transact(() => {
      ownerClient.doc.getMap("fields").set("responsible", outsider.id);
      ownerClient.doc.getArray("assignees").push([outsider.id]);
      ownerClient.doc.getMap("fields").set("title", "With outsider attempt");
    });

    await waitFor(
      () =>
        (
          context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
            title: string;
          }
        ).title === "With outsider attempt",
    );
    expect(
      (
        context.db.prepare("SELECT responsible_user_id FROM tasks WHERE id = ?").get(task.id) as {
          responsible_user_id: string | null;
        }
      ).responsible_user_id,
    ).toBeNull();
    expect(
      (
        context.db
          .prepare("SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id")
          .all(task.id) as unknown as { user_id: string }[]
      ).map((row) => row.user_id),
    ).toEqual([owner.id]);

    context.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      context.db.prepare("SELECT responsible_user_id, title FROM tasks WHERE id = ?").get(task.id),
    ).toEqual({
      responsible_user_id: null,
      title: "With outsider attempt",
    });
    expect(
      (
        context.db
          .prepare("SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id")
          .all(task.id) as unknown as { user_id: string }[]
      ).map((row) => row.user_id),
    ).toEqual([owner.id]);
  });
});

describe("sync custom fields materialization and ACL", () => {
  it("guards fieldSettings with manage_fields and materializes fieldValues", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const fieldManager = await register(context.app, "manager@example.com", "Manager");
    const editor = await register(context.app, "editor@example.com", "Editor");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, fieldManager.id);
    await addWorkspaceMember(context.app, owner.token, team.id, editor.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Fields sync",
      prefix: "FLD",
    });
    const managerRole = await createRole(context.app, owner.token, project.id, {
      name: "Fields manager",
      flags: { view_project: true, manage_fields: true },
    });
    const editorRole = await createRole(context.app, owner.token, project.id, {
      name: "Editor",
      flags: { view_project: true, edit_tasks: true },
    });
    await addProjectMember(context.app, owner.token, project.id, fieldManager.id, managerRole.id);
    await addProjectMember(context.app, owner.token, project.id, editor.id, editorRole.id);

    const fieldResponse = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Stage",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
        owner.token,
      ),
    );
    expect(fieldResponse.status).toBe(201);
    const field = ((await fieldResponse.json()) as { field: { id: string } }).field;
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Custom field task",
      assignees: [owner.id],
    });

    const projectDocName = `project:${project.id}`;
    const ownerProject = await connect(context, owner.token, projectDocName);
    const settingMap = new Y.Map<unknown>();
    settingMap.set("fieldId", field.id);
    settingMap.set("position", 0);
    settingMap.set("visible", true);
    settingMap.set("label", "WS label");
    settingMap.set("required", true);
    settingMap.set("showOnCard", false);
    ownerProject.doc.getArray("fieldSettings").push([settingMap]);
    await waitFor(() =>
      context.db
        .prepare(
          "SELECT label, required, show_on_card FROM project_field_settings " +
            "WHERE project_id = ? AND field_id = ?",
        )
        .get(project.id, field.id),
    );
    expect(
      context.db
        .prepare(
          "SELECT label, required, show_on_card FROM project_field_settings " +
            "WHERE project_id = ? AND field_id = ?",
        )
        .get(project.id, field.id),
    ).toEqual({ label: "WS label", required: 1, show_on_card: 0 });

    const managerProject = await connect(context, fieldManager.token, projectDocName);
    await waitFor(() => managerProject.doc.getArray("fieldSettings").length === 1);
    (managerProject.doc.getArray("fieldSettings").get(0) as Y.Map<unknown>).set(
      "label",
      "Manager label",
    );
    await waitFor(() => {
      const row = context.db
        .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
        .get(project.id, field.id) as { label?: string } | undefined;
      return row?.label === "Manager label";
    });

    const editorProject = await connect(context, editor.token, projectDocName);
    await waitFor(() => editorProject.doc.getArray("fieldSettings").length === 1);
    const editorDisconnected = waitForDisconnect(editorProject.provider);
    (editorProject.doc.getArray("fieldSettings").get(0) as Y.Map<unknown>).set(
      "label",
      "Hacked label",
    );
    await editorDisconnected;
    editorProject.provider.destroy();
    editorProject.socket.destroy();
    const editedSettingRow = context.db
      .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
      .get(project.id, field.id) as { label: string };
    expect(editedSettingRow.label).toBe("Manager label");

    const managerBoardClient = await connect(context, fieldManager.token, projectDocName);
    await waitFor(() => managerBoardClient.doc.getArray("columns").length > 0);
    const boardDisconnected = waitForDisconnect(managerBoardClient.provider);
    const evilColumn = new Y.Map<unknown>();
    evilColumn.set("id", "c-evil");
    evilColumn.set("name", "Unauthorized column");
    evilColumn.set("position", 99);
    managerBoardClient.doc.getArray("columns").push([evilColumn]);
    await boardDisconnected;
    managerBoardClient.provider.destroy();
    managerBoardClient.socket.destroy();
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM columns WHERE id = 'c-evil' AND project_id = ?")
        .get(project.id),
    ).toBeUndefined();

    const taskDocName = `task:${task.id}`;
    const ownerTask = await connect(context, owner.token, taskDocName);
    ownerTask.doc.getMap("fieldValues").set(field.id, "low");
    ownerTask.doc.getMap("fieldValues").set("missing-field", "ignored");
    ownerTask.doc.getMap("fieldValues").set("invalid-value", { nested: true });
    await waitFor(() =>
      context.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field.id),
    );
    expect(
      context.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field.id),
    ).toEqual({ value: '"low"' });
    expect(
      context.db
        .prepare("SELECT 1 AS ok FROM task_field_values WHERE field_id = 'missing-field'")
        .get(),
    ).toBeUndefined();

    context.db.prepare("DELETE FROM task_field_values WHERE task_id = ?").run(task.id);
    context.db.prepare("DELETE FROM project_field_settings WHERE project_id = ?").run(project.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(
      context.db
        .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
        .get(project.id, field.id),
    ).toEqual({ label: "Manager label" });
    expect(
      context.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field.id),
    ).toEqual({ value: '"low"' });

    ownerProject.provider.destroy();
    ownerProject.socket.destroy();
    managerProject.provider.destroy();
    managerProject.socket.destroy();
    ownerTask.provider.destroy();
    ownerTask.socket.destroy();
    await waitFor(() => context.registry.count() === 0);
  });

  it("merges REST fieldSettings and fieldValues changes into open WS docs", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Merge fields",
      prefix: "MGF",
    });
    const fieldResponse = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Stage",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
        owner.token,
      ),
    );
    expect(fieldResponse.status).toBe(201);
    const field = ((await fieldResponse.json()) as { field: { id: string } }).field;
    const putProjectRes = await context.app.request(`/api/projects/${project.id}/fields`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ fields: [{ fieldId: field.id, label: "Initial label" }] }),
    });
    expect(putProjectRes.status).toBe(200);
    const task = await createTask(context.app, owner.token, project.id, {
      title: "Initial title",
      assignees: [owner.id],
    });
    const putTaskRes = await context.app.request(`/api/tasks/${task.id}/fields`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ values: { [field.id]: "low" } }),
    });
    expect(putTaskRes.status).toBe(200);

    const projectClient = await connect(context, owner.token, `project:${project.id}`);
    await waitFor(() => projectClient.doc.getArray("fieldSettings").length === 1);
    const taskClient = await connect(context, owner.token, `task:${task.id}`);
    await waitFor(() => taskClient.doc.getMap("fieldValues").get(field.id) === "low");

    const restProjectPatch = await context.app.request(`/api/projects/${project.id}/fields`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ fields: [{ fieldId: field.id, label: "REST merged label" }] }),
    });
    expect(restProjectPatch.status).toBe(200);
    const restTaskPatch = await context.app.request(`/api/tasks/${task.id}/fields`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ [field.id]: "high" }),
    });
    expect(restTaskPatch.status).toBe(200);

    projectClient.doc.getMap("meta").set("name", "WS renamed");
    taskClient.doc.getMap("fields").set("title", "WS retitled");

    await waitFor(() => {
      const proj = context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
        { name?: string } | undefined;
      const tsk = context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as
        { title?: string } | undefined;
      return proj?.name === "WS renamed" && tsk?.title === "WS retitled";
    });
    expect(
      context.db
        .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
        .get(project.id, field.id),
    ).toEqual({ label: "REST merged label" });
    expect(
      context.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field.id),
    ).toEqual({ value: '"high"' });
    await waitFor(() => taskClient.doc.getMap("fieldValues").get(field.id) === "high");
    await waitFor(() => {
      const entry = projectClient.doc.getArray("fieldSettings").get(0) as
        Y.Map<unknown> | undefined;
      return entry?.get("label") === "REST merged label";
    });

    projectClient.provider.destroy();
    projectClient.socket.destroy();
    taskClient.provider.destroy();
    taskClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);
  });

  it("blocks manage_fields-only role from project meta while keeping editor rights", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const fieldManager = await register(context.app, "fields@example.com", "Fields");
    const editor = await register(context.app, "editor@example.com", "Editor");
    const team = await createTeam(context.app, owner.token);
    await addWorkspaceMember(context.app, owner.token, team.id, fieldManager.id);
    await addWorkspaceMember(context.app, owner.token, team.id, editor.id);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Original name",
      prefix: "ORG",
      description: "Original description",
    });
    const managerRole = await createRole(context.app, owner.token, project.id, {
      name: "Fields only",
      flags: { view_project: true, manage_fields: true },
    });
    const editorRole = await createRole(context.app, owner.token, project.id, {
      name: "Task editor",
      flags: { view_project: true, edit_tasks: true },
    });
    await addProjectMember(context.app, owner.token, project.id, fieldManager.id, managerRole.id);
    await addProjectMember(context.app, owner.token, project.id, editor.id, editorRole.id);

    const projectDocName = `project:${project.id}`;
    const ownerProject = await connect(context, owner.token, projectDocName);
    await waitFor(() => ownerProject.doc.getMap("meta").get("name") === "Original name");

    for (const [key, value] of [
      ["name", "Renamed by fields role"],
      ["prefix", "HACK"],
      ["description", "Edited by fields role"],
    ] as const) {
      const client = await connect(context, fieldManager.token, projectDocName);
      await waitFor(() => client.doc.getMap("meta").get("name") === "Original name");
      const disconnected = waitForDisconnect(client.provider);
      client.doc.getMap("meta").set(key, value);
      await disconnected;
      client.provider.destroy();
      client.socket.destroy();
    }

    const extraClient = await connect(context, fieldManager.token, projectDocName);
    await waitFor(() => extraClient.doc.getMap("meta").get("name") === "Original name");
    const extraDisconnected = waitForDisconnect(extraClient.provider);
    extraClient.doc.getMap("extra").set("key", "blocked");
    await extraDisconnected;
    extraClient.provider.destroy();
    extraClient.socket.destroy();

    expect(
      context.db
        .prepare("SELECT name, prefix, description FROM projects WHERE id = ?")
        .get(project.id),
    ).toEqual({
      name: "Original name",
      prefix: "ORG",
      description: "Original description",
    });

    const editorClient = await connect(context, editor.token, projectDocName);
    await waitFor(() => editorClient.doc.getMap("meta").get("name") === "Original name");
    editorClient.doc.getMap("meta").set("name", "Editor renamed");
    await waitFor(() => {
      const row = context.db.prepare("SELECT name FROM projects WHERE id = ?").get(project.id) as
        { name?: string } | undefined;
      return row?.name === "Editor renamed";
    });

    ownerProject.provider.destroy();
    ownerProject.socket.destroy();
    editorClient.provider.destroy();
    editorClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);
  });

  it("merges concurrent REST and WS changes to different fields by fieldId", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Per-field merge",
      prefix: "PFM",
    });

    const field1Res = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Stage",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
        owner.token,
      ),
    );
    expect(field1Res.status).toBe(201);
    const field1 = ((await field1Res.json()) as { field: { id: string } }).field;

    const field2Res = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Group",
          type: "select",
          options: [
            { id: "alpha", label: "Alpha" },
            { id: "beta", label: "Beta" },
          ],
        },
        owner.token,
      ),
    );
    expect(field2Res.status).toBe(201);
    const field2 = ((await field2Res.json()) as { field: { id: string } }).field;

    const putProjectRes = await context.app.request(`/api/projects/${project.id}/fields`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({
        fields: [
          { fieldId: field1.id, label: "Init 1" },
          { fieldId: field2.id, label: "Init 2" },
        ],
      }),
    });
    expect(putProjectRes.status).toBe(200);

    const task = await createTask(context.app, owner.token, project.id, {
      title: "Merge task",
      assignees: [owner.id],
    });
    const putTaskRes = await context.app.request(`/api/tasks/${task.id}/fields`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ values: { [field1.id]: "low", [field2.id]: "alpha" } }),
    });
    expect(putTaskRes.status).toBe(200);

    const projectClient = await connect(context, owner.token, `project:${project.id}`);
    await waitFor(() => projectClient.doc.getArray("fieldSettings").length === 2);
    const taskClient = await connect(context, owner.token, `task:${task.id}`);
    await waitFor(
      () =>
        taskClient.doc.getMap("fieldValues").get(field1.id) === "low" &&
        taskClient.doc.getMap("fieldValues").get(field2.id) === "alpha",
    );

    const restProjectPatch = await context.app.request(`/api/projects/${project.id}/fields`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ fields: [{ fieldId: field1.id, label: "REST 1" }] }),
    });
    expect(restProjectPatch.status).toBe(200);
    const restTaskPatch = await context.app.request(`/api/tasks/${task.id}/fields`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({ [field1.id]: "high" }),
    });
    expect(restTaskPatch.status).toBe(200);

    const wsSettings = projectClient.doc.getArray("fieldSettings");
    const wsField2Entry = wsSettings
      .toArray()
      .find((entry) => entry instanceof Y.Map && entry.get("fieldId") === field2.id) as
      Y.Map<unknown> | undefined;
    expect(wsField2Entry).toBeDefined();
    wsField2Entry?.set("label", "WS 2");
    taskClient.doc.getMap("fieldValues").set(field2.id, "beta");

    await waitFor(() => {
      const f2Setting = context.db
        .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
        .get(project.id, field2.id) as { label?: string } | undefined;
      const f2Value = context.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field2.id) as { value?: string } | undefined;
      return f2Setting?.label === "WS 2" && f2Value?.value === '"beta"';
    });

    expect(
      context.db
        .prepare("SELECT label FROM project_field_settings WHERE project_id = ? AND field_id = ?")
        .get(project.id, field1.id),
    ).toEqual({ label: "REST 1" });
    expect(
      context.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, field1.id),
    ).toEqual({ value: '"high"' });
    await waitFor(() => taskClient.doc.getMap("fieldValues").get(field1.id) === "high");
    await waitFor(() => {
      const f1Entry = projectClient.doc
        .getArray("fieldSettings")
        .toArray()
        .find((entry) => entry instanceof Y.Map && entry.get("fieldId") === field1.id) as
        Y.Map<unknown> | undefined;
      return f1Entry?.get("label") === "REST 1";
    });

    projectClient.provider.destroy();
    projectClient.socket.destroy();
    taskClient.provider.destroy();
    taskClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);
  });

  it("preserves saved task field values when WS sends an invalid value", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const team = await createTeam(context.app, owner.token);
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Keep valid value",
      prefix: "KVV",
    });

    const selectRes = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest(
        {
          name: "Stage",
          type: "select",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
        owner.token,
      ),
    );
    expect(selectRes.status).toBe(201);
    const selectField = ((await selectRes.json()) as { field: { id: string } }).field;

    const personRes = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Reviewer", type: "person" }, owner.token),
    );
    expect(personRes.status).toBe(201);
    const personField = ((await personRes.json()) as { field: { id: string } }).field;

    const emptyNumberRes = await context.app.request(
      `/api/workspaces/${team.id}/fields`,
      jsonRequest({ name: "Estimate", type: "number" }, owner.token),
    );
    expect(emptyNumberRes.status).toBe(201);
    const emptyNumberField = ((await emptyNumberRes.json()) as { field: { id: string } }).field;

    const putProjectRes = await context.app.request(`/api/projects/${project.id}/fields`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({
        fields: [
          { fieldId: selectField.id },
          { fieldId: personField.id },
          { fieldId: emptyNumberField.id },
        ],
      }),
    });
    expect(putProjectRes.status).toBe(200);

    const task = await createTask(context.app, owner.token, project.id, {
      title: "Initial",
      assignees: [owner.id],
    });
    const putTaskRes = await context.app.request(`/api/tasks/${task.id}/fields`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        ...authHeaders(owner.token),
      },
      body: JSON.stringify({
        values: { [selectField.id]: "low", [personField.id]: owner.id },
      }),
    });
    expect(putTaskRes.status).toBe(200);

    const taskClient = await connect(context, owner.token, `task:${task.id}`);
    await waitFor(
      () =>
        taskClient.doc.getMap("fieldValues").get(selectField.id) === "low" &&
        taskClient.doc.getMap("fieldValues").get(personField.id) === owner.id,
    );

    taskClient.doc.getMap("fieldValues").set(selectField.id, "not-an-option");
    taskClient.doc.getMap("fieldValues").set(personField.id, "outsider-id");
    taskClient.doc.getMap("fieldValues").set(emptyNumberField.id, "not-a-number");
    taskClient.doc.getMap("fieldValues").set("unknown-field", "ignored");
    taskClient.doc.getMap("fields").set("title", "Retitled");

    await waitFor(() => {
      const row = context.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as
        { title?: string } | undefined;
      return row?.title === "Retitled";
    });
    await waitFor(
      () =>
        taskClient.doc.getMap("fieldValues").get(selectField.id) === "low" &&
        taskClient.doc.getMap("fieldValues").get(personField.id) === owner.id &&
        !taskClient.doc.getMap("fieldValues").has(emptyNumberField.id) &&
        !taskClient.doc.getMap("fieldValues").has("unknown-field"),
    );

    const readTaskFieldValues = () =>
      context.db
        .prepare(
          "SELECT field_id, value FROM task_field_values WHERE task_id = ? ORDER BY field_id",
        )
        .all(task.id) as { field_id: string; value: string }[];
    const expectedValues = readTaskFieldValues();
    expect(expectedValues).toEqual(
      [
        { field_id: selectField.id, value: '"low"' },
        { field_id: personField.id, value: JSON.stringify(owner.id) },
      ].sort((left, right) => left.field_id.localeCompare(right.field_id)),
    );

    const storedDocRow = context.db
      .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
      .get(`task:${task.id}`) as { state: Uint8Array };
    const storedDoc = new Y.Doc();
    Y.applyUpdate(storedDoc, new Uint8Array(storedDocRow.state));
    expect(storedDoc.getMap("fieldValues").toJSON()).toEqual({
      [selectField.id]: "low",
      [personField.id]: owner.id,
    });
    storedDoc.destroy();

    context.db.prepare("DELETE FROM task_field_values WHERE task_id = ?").run(task.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(readTaskFieldValues()).toEqual(expectedValues);

    taskClient.provider.destroy();
    taskClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);
  });

  it("normalizes invalid project fieldSettings before persisting and rebuilding", async () => {
    const context = await setup({ debounce: 50 });
    const owner = await register(context.app, "owner@example.com", "Owner");
    const outsider = await register(context.app, "outsider@example.com", "Outsider");
    const team = await createTeam(context.app, owner.token);
    const outsiderTeam = await createTeam(context.app, outsider.token, "Outsider team");
    const project = await createProject(context.app, owner.token, team.id, {
      name: "Normalize settings",
      prefix: "NFS",
    });

    const createField = async (
      token: string,
      workspaceId: string,
      body: Record<string, unknown>,
    ): Promise<{ id: string }> => {
      const response = await context.app.request(
        `/api/workspaces/${workspaceId}/fields`,
        jsonRequest(body, token),
      );
      expect(response.status).toBe(201);
      return ((await response.json()) as { field: { id: string } }).field;
    };
    const stageA = await createField(owner.token, team.id, { name: "Stage A", type: "text" });
    const stageB = await createField(owner.token, team.id, { name: "Stage B", type: "text" });
    const archivedField = await createField(owner.token, team.id, {
      name: "Archived",
      type: "text",
    });
    const foreignField = await createField(outsider.token, outsiderTeam.id, {
      name: "Foreign",
      type: "text",
    });
    const archiveRes = await context.app.request(`/api/fields/${archivedField.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({ archived: true }),
    });
    expect(archiveRes.status).toBe(200);

    const putSettingsRes = await context.app.request(`/api/projects/${project.id}/fields`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...authHeaders(owner.token) },
      body: JSON.stringify({
        fields: [
          { fieldId: stageA.id, position: 0, label: "Saved A" },
          { fieldId: stageB.id, position: 1, label: "Saved B" },
        ],
      }),
    });
    expect(putSettingsRes.status).toBe(200);

    const projectDocName = `project:${project.id}`;
    const projectClient = await connect(context, owner.token, projectDocName);
    await waitFor(() => projectClient.doc.getArray("fieldSettings").length === 2);
    const settings = projectClient.doc.getArray("fieldSettings");
    const firstSetting = settings.get(0) as Y.Map<unknown>;
    const unknownSetting = new Y.Map<unknown>();
    unknownSetting.set("fieldId", "missing-field");
    unknownSetting.set("position", 2);
    const foreignSetting = new Y.Map<unknown>();
    foreignSetting.set("fieldId", foreignField.id);
    foreignSetting.set("position", 3);
    const archivedSetting = new Y.Map<unknown>();
    archivedSetting.set("fieldId", archivedField.id);
    archivedSetting.set("position", 4);
    const duplicateSetting = new Y.Map<unknown>();
    duplicateSetting.set("fieldId", stageA.id);
    duplicateSetting.set("label", "Duplicate");
    projectClient.doc.transact(() => {
      firstSetting.set("label", "x".repeat(101));
      settings.push([unknownSetting, foreignSetting, archivedSetting, duplicateSetting]);
    });

    await waitFor(() => {
      const current = settings.toJSON() as Record<string, unknown>[];
      return (
        current.length === 2 &&
        current.some((entry) => entry.fieldId === stageA.id && entry.label === "Saved A") &&
        current.some((entry) => entry.fieldId === stageB.id && entry.label === "Saved B")
      );
    });

    const readSettings = () =>
      context.db
        .prepare(
          "SELECT field_id, position, visible, label, color, icon, required, show_on_card " +
            "FROM project_field_settings WHERE project_id = ? ORDER BY position, field_id",
        )
        .all(project.id) as {
        field_id: string;
        position: number;
        visible: number;
        label: string | null;
        color: string | null;
        icon: string | null;
        required: number;
        show_on_card: number;
      }[];
    const expectedSettings = [
      {
        field_id: stageA.id,
        position: 0,
        visible: 1,
        label: "Saved A",
        color: null,
        icon: null,
        required: 0,
        show_on_card: 1,
      },
      {
        field_id: stageB.id,
        position: 1,
        visible: 1,
        label: "Saved B",
        color: null,
        icon: null,
        required: 0,
        show_on_card: 1,
      },
    ];
    await waitFor(() => {
      const rows = readSettings();
      return (
        rows.length === 2 &&
        rows[0]?.field_id === stageA.id &&
        rows[0]?.label === "Saved A" &&
        rows[1]?.field_id === stageB.id &&
        rows[1]?.label === "Saved B"
      );
    });
    expect(readSettings()).toEqual(expectedSettings);

    const storedDocRow = context.db
      .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
      .get(projectDocName) as { state: Uint8Array };
    const storedDoc = new Y.Doc();
    Y.applyUpdate(storedDoc, new Uint8Array(storedDocRow.state));
    const storedSettings = storedDoc.getArray("fieldSettings").toJSON() as Record<
      string,
      unknown
    >[];
    expect(storedSettings).toHaveLength(2);
    expect(storedSettings.map((entry) => entry.fieldId)).toEqual([stageA.id, stageB.id]);
    storedDoc.destroy();

    context.db.prepare("DELETE FROM project_field_settings WHERE project_id = ?").run(project.id);
    const rebuilt = context.gateway.rebuildAll();
    expect(rebuilt.skipped).toEqual([]);
    expect(readSettings()).toEqual(expectedSettings);

    projectClient.provider.destroy();
    projectClient.socket.destroy();
    await waitFor(() => context.registry.count() === 0);
  });
});
