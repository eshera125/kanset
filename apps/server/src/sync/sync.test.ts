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

const setup = async (): Promise<TestContext> => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-sync-"));
  const db = openDatabase(join(dir, "kanset.db"));
  runMigrations(db);
  const clock = { current: new Date("2026-03-01T00:00:00.000Z") };
  const now = () => clock.current;
  const registry = new ConnectionRegistry();
  const app = createApp({ db, now, syncAccessRevoker: registry });
  const gateway = new SyncGateway({ db, now, registry });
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
