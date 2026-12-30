import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import {
  MCP_BATCH_MAX_SIZE,
  MCP_BODY_MAX_BYTES,
  MCP_PROTOCOL_VERSION,
  MCP_TOKEN_PREFIX,
  type ActivityEventDto,
  type ColumnDto,
  type CommentDto,
  type CreateMcpTokenResponse,
  type McpAuditListResponse,
  type McpSettingsResponse,
  type McpTokenListResponse,
  type ProjectDto,
  type TaskDto,
  type WorkspaceDto,
} from "@kanset/shared";
import { createApp } from "../app";
import { hashToken } from "../auth/crypto";
import type { McpConfig } from "../config";
import { migrations, openDatabase, runMigrations } from "../db";
import { NotificationService, type Mailer, type NotificationEmailMessage } from "../notifications";
import { ConnectionRegistry, SyncGateway, SyncMaterializer } from "../sync";
import { McpRateLimiter } from "./rate-limit";

const tempDirs: string[] = [];

const createTempDb = (): { db: DatabaseSync; wallpapersDir: string } => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-mcp-test-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "test.db"));
  runMigrations(db);
  return { db, wallpapersDir: join(dir, "wallpapers") };
};

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface TestUser {
  id: string;
  email: string;
  cookie: string;
  personalWorkspaceId: string;
}

const extractSessionCookie = (response: Response): string => {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Expected set-cookie header");
  }
  return setCookie.split(";")[0] ?? "";
};

const registerUser = async (
  app: ReturnType<typeof createApp>,
  email: string,
  displayName: string,
): Promise<TestUser> => {
  const response = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, displayName, password: "Password123!" }),
  });
  expect(response.status).toBe(201);
  const cookie = extractSessionCookie(response);
  const body = (await response.json()) as {
    user: { id: string; email: string };
    personalWorkspace?: { id: string };
  };
  let personalWorkspaceId = body.personalWorkspace?.id;
  if (!personalWorkspaceId) {
    const wsResp = await app.request("/api/workspaces", {
      headers: { cookie },
    });
    const wsBody = (await wsResp.json()) as { workspaces: WorkspaceDto[] };
    personalWorkspaceId = wsBody.workspaces.find((ws) => ws.kind === "personal")?.id ?? "";
  }
  expect(personalWorkspaceId.length).toBeGreaterThan(0);
  return { id: body.user.id, email: body.user.email, cookie, personalWorkspaceId };
};

const authedJson = async <T>(
  app: ReturnType<typeof createApp>,
  cookie: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: T; response: Response }> => {
  const response = await app.request(path, {
    method: init.method ?? "GET",
    headers: {
      cookie,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const body = (await response.json()) as T;
  return { status: response.status, body, response };
};

const mcpRpc = async (
  app: ReturnType<typeof createApp>,
  bearerToken: string | null,
  payload: unknown,
  rawBody?: string,
) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (bearerToken !== null) {
    headers.authorization = `Bearer ${bearerToken}`;
  }
  const response = await app.request("/api/mcp", {
    method: "POST",
    headers,
    body: rawBody ?? JSON.stringify(payload),
  });
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  return { status: response.status, response, json, text };
};

const callTool = async (
  app: ReturnType<typeof createApp>,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  id: number | string = 1,
) =>
  mcpRpc(app, token, {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });

const setupHarness = async (options?: {
  mcpConfig?: Partial<McpConfig>;
  mailer?: Mailer;
  initialTime?: string;
}) => {
  let currentTime = new Date(options?.initialTime ?? "2026-06-01T10:00:00.000Z");
  const now = () => new Date(currentTime.getTime());
  const advanceMs = (ms: number) => {
    currentTime = new Date(currentTime.getTime() + ms);
  };
  const { db, wallpapersDir } = createTempDb();
  const app = createApp({
    db,
    now,
    wallpapersDir,
    mcpConfig: options?.mcpConfig,
    mailer: options?.mailer,
  });

  const alice = await registerUser(app, "alice@example.com", "Alice");
  const bob = await registerUser(app, "bob@example.com", "Bob");

  // Team workspace A (owned by Alice, Bob is member)
  const wsAResp = await authedJson<{ workspace: WorkspaceDto }>(
    app,
    alice.cookie,
    "/api/workspaces",
    { method: "POST", body: { name: "Alpha Team" } },
  );
  const wsA = wsAResp.body.workspace;

  await authedJson(app, alice.cookie, `/api/workspaces/${wsA.id}/members`, {
    method: "POST",
    body: { userId: bob.id, role: "member" },
  });

  // Team workspace B (owned by Alice only)
  const wsBResp = await authedJson<{ workspace: WorkspaceDto }>(
    app,
    alice.cookie,
    "/api/workspaces",
    { method: "POST", body: { name: "Beta Team" } },
  );
  const wsB = wsBResp.body.workspace;

  // Projects in wsA: P1 and P2; project in wsB: P3
  const p1 = (
    await authedJson<{ project: ProjectDto }>(
      app,
      alice.cookie,
      `/api/workspaces/${wsA.id}/projects`,
      {
        method: "POST",
        body: { name: "Core API", prefix: "CORE" },
      },
    )
  ).body.project;
  const p2 = (
    await authedJson<{ project: ProjectDto }>(
      app,
      alice.cookie,
      `/api/workspaces/${wsA.id}/projects`,
      {
        method: "POST",
        body: { name: "Web App", prefix: "WEB" },
      },
    )
  ).body.project;
  const p3 = (
    await authedJson<{ project: ProjectDto }>(
      app,
      alice.cookie,
      `/api/workspaces/${wsB.id}/projects`,
      {
        method: "POST",
        body: { name: "Secret Ops", prefix: "OPS" },
      },
    )
  ).body.project;

  // Tasks in P1 and P2 and P3
  const t1 = (
    await authedJson<{ task: TaskDto }>(app, alice.cookie, `/api/projects/${p1.id}/tasks`, {
      method: "POST",
      body: { title: "Ship MCP endpoint", description: "Phase 3.2 spec", priority: "high" },
    })
  ).body.task;
  const t2 = (
    await authedJson<{ task: TaskDto }>(app, alice.cookie, `/api/projects/${p2.id}/tasks`, {
      method: "POST",
      body: { title: "Polish landing page", priority: "low" },
    })
  ).body.task;
  const t3 = (
    await authedJson<{ task: TaskDto }>(app, alice.cookie, `/api/projects/${p3.id}/tasks`, {
      method: "POST",
      body: { title: "Beta roadmap", priority: "urgent" },
    })
  ).body.task;

  // Notes: standalone in wsA, project note in P1, project note in P2, standalone in wsB
  const noteStandaloneA = (
    await authedJson<{ note: { id: string } }>(
      app,
      alice.cookie,
      `/api/workspaces/${wsA.id}/notes`,
      {
        method: "POST",
        body: { title: "Team Handbook", body: "Standalone workspace note", pinned: true },
      },
    )
  ).body.note;
  const noteP1 = (
    await authedJson<{ note: { id: string } }>(app, alice.cookie, `/api/projects/${p1.id}/notes`, {
      method: "POST",
      body: { title: "API Spec", body: "Endpoints and schemas", pinned: false },
    })
  ).body.note;
  const noteP2 = (
    await authedJson<{ note: { id: string } }>(app, alice.cookie, `/api/projects/${p2.id}/notes`, {
      method: "POST",
      body: { title: "UI Spec", body: "Component notes", pinned: false },
    })
  ).body.note;
  const noteStandaloneB = (
    await authedJson<{ note: { id: string } }>(
      app,
      alice.cookie,
      `/api/workspaces/${wsB.id}/notes`,
      {
        method: "POST",
        body: { title: "Beta Memo", body: "Confidential beta note", pinned: false },
      },
    )
  ).body.note;

  return {
    db,
    app,
    now,
    advanceMs,
    alice,
    bob,
    wsA,
    wsB,
    p1,
    p2,
    p3,
    t1,
    t2,
    t3,
    noteStandaloneA,
    noteP1,
    noteP2,
    noteStandaloneB,
  };
};

describe("McpRateLimiter unit", () => {
  it("enforces per-token request and write windows and resets on clock advance", () => {
    let nowMs = 1_000_000;
    const limiter = new McpRateLimiter({
      windowMs: 10_000,
      maxRequests: 2,
      maxWrites: 1,
      now: () => new Date(nowMs),
    });

    expect(limiter.consumeRequest("tok-a").allowed).toBe(true);
    expect(limiter.consumeRequest("tok-a").allowed).toBe(true);
    const blocked = limiter.consumeRequest("tok-a");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(10);

    // Other token unaffected
    expect(limiter.consumeRequest("tok-b").allowed).toBe(true);

    // Write bucket independent
    expect(limiter.consumeWrite("tok-a").allowed).toBe(true);
    expect(limiter.consumeWrite("tok-a").allowed).toBe(false);

    // Advance past window
    nowMs += 10_001;
    expect(limiter.consumeRequest("tok-a").allowed).toBe(true);
    expect(limiter.consumeWrite("tok-a").allowed).toBe(true);
  });
});

describe("MCP token lifecycle, auth isolation, and REST API", () => {
  it("creates, lists without secrets, tracks lastUsedAt, and revokes tokens", async () => {
    const h = await setupHarness();
    try {
      const settingsRes = await authedJson<McpSettingsResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/settings",
      );
      expect(settingsRes.status).toBe(200);
      expect(settingsRes.body.settings).toEqual({
        instanceWriteEnabled: false,
        userWriteEnabled: false,
        effectiveWriteEnabled: false,
        updatedAt: null,
      });

      const created = await authedJson<CreateMcpTokenResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        {
          method: "POST",
          body: {
            label: "Claude Desktop",
            scope: "read",
            workspaceIds: [h.wsA.id],
            metadata: { client: "desktop", version: 1 },
            expiresInDays: 7,
          },
        },
      );
      expect(created.status).toBe(201);
      expect(created.body.plaintext.startsWith(MCP_TOKEN_PREFIX)).toBe(true);
      expect(created.body.token.label).toBe("Claude Desktop");
      expect(created.body.token.scope).toBe("read");
      expect(created.body.token.workspaceIds).toEqual([h.wsA.id]);
      expect(created.body.token.projectIds).toBeNull();
      expect(created.body.token.lastUsedAt).toBeNull();
      expect(created.body.token.revokedAt).toBeNull();
      expect(created.body.token.expiresAt).toBe("2026-06-08T10:00:00.000Z");

      // DB stores ONLY hash, never plaintext
      const rawRow = h.db
        .prepare("SELECT token_hash FROM mcp_tokens WHERE id = ?")
        .get(created.body.token.id) as { token_hash: string };
      expect(rawRow.token_hash).toBe(hashToken(created.body.plaintext));
      expect(rawRow.token_hash).not.toBe(created.body.plaintext);

      // List returns metadata only (no secret/hash) and isolates users
      const aliceList = await authedJson<McpTokenListResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
      );
      expect(aliceList.body.tokens).toHaveLength(1);
      expect(JSON.stringify(aliceList.body)).not.toContain(created.body.plaintext);
      expect(JSON.stringify(aliceList.body)).not.toContain(rawRow.token_hash);

      const bobList = await authedJson<McpTokenListResponse>(
        h.app,
        h.bob.cookie,
        "/api/mcp/tokens",
      );
      expect(bobList.body.tokens).toHaveLength(0);

      // MCP token cannot access REST APIs
      const restWithMcpToken = await h.app.request("/api/mcp/tokens", {
        headers: { authorization: `Bearer ${created.body.plaintext}` },
      });
      expect(restWithMcpToken.status).toBe(401);
      const workspacesWithMcpToken = await h.app.request("/api/workspaces", {
        headers: { authorization: `Bearer ${created.body.plaintext}` },
      });
      expect(workspacesWithMcpToken.status).toBe(401);

      // Session token cannot access /api/mcp
      const sessionToken = h.alice.cookie.replace(/^kanset_session=/, "");
      const mcpWithSession = await mcpRpc(h.app, sessionToken, {
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
      });
      expect(mcpWithSession.status).toBe(401);

      // Valid MCP request updates last_used_at
      h.advanceMs(5_000);
      const ping = await mcpRpc(h.app, created.body.plaintext, {
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
      });
      expect(ping.status).toBe(200);
      expect(ping.json).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

      const afterUse = await authedJson<McpTokenListResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
      );
      expect(afterUse.body.tokens[0]?.lastUsedAt).toBe("2026-06-01T10:00:05.000Z");

      // Bob cannot revoke Alice's token
      const bobRevoke = await authedJson(
        h.app,
        h.bob.cookie,
        `/api/mcp/tokens/${created.body.token.id}`,
        { method: "DELETE" },
      );
      expect(bobRevoke.status).toBe(404);

      // Alice revokes token -> immediately 401 on /api/mcp
      const revoked = await authedJson<{ token: { revokedAt: string | null } }>(
        h.app,
        h.alice.cookie,
        `/api/mcp/tokens/${created.body.token.id}`,
        { method: "DELETE" },
      );
      expect(revoked.status).toBe(200);
      expect(revoked.body.token.revokedAt).not.toBeNull();

      const afterRevoke = await mcpRpc(h.app, created.body.plaintext, {
        jsonrpc: "2.0",
        id: 2,
        method: "ping",
      });
      expect(afterRevoke.status).toBe(401);
      expect(afterRevoke.response.headers.get("www-authenticate")).toContain("Bearer");
    } finally {
      h.db.close();
    }
  });

  it("rejects expired, unknown, missing, and disabled-user tokens with 401", async () => {
    const h = await setupHarness();
    try {
      const created = await authedJson<CreateMcpTokenResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        {
          method: "POST",
          body: { label: "Short-lived", expiresInDays: 1 },
        },
      );

      // Missing & unknown
      expect((await mcpRpc(h.app, null, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(
        401,
      );
      expect(
        (
          await mcpRpc(h.app, `${MCP_TOKEN_PREFIX}doesnotexist`, {
            jsonrpc: "2.0",
            id: 1,
            method: "ping",
          })
        ).status,
      ).toBe(401);

      // Works before expiry
      expect(
        (await mcpRpc(h.app, created.body.plaintext, { jsonrpc: "2.0", id: 1, method: "ping" }))
          .status,
      ).toBe(200);

      // Advance past expiry -> 401
      h.advanceMs(24 * 60 * 60 * 1000 + 1_000);
      expect(
        (await mcpRpc(h.app, created.body.plaintext, { jsonrpc: "2.0", id: 2, method: "ping" }))
          .status,
      ).toBe(401);

      // Disabled user -> 401
      const bobTok = await authedJson<CreateMcpTokenResponse>(
        h.app,
        h.bob.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { label: "Bob token" } },
      );
      h.db.prepare("UPDATE users SET state = 'disabled' WHERE id = ?").run(h.bob.id);
      expect(
        (await mcpRpc(h.app, bobTok.body.plaintext, { jsonrpc: "2.0", id: 3, method: "ping" }))
          .status,
      ).toBe(401);
    } finally {
      h.db.close();
    }
  });

  it("validates workspace/project scope restrictions on token creation", async () => {
    const h = await setupHarness();
    try {
      // Personal workspace allowed for its owner
      const personal = await authedJson<CreateMcpTokenResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { workspaceIds: [h.alice.personalWorkspaceId] } },
      );
      expect(personal.status).toBe(201);
      expect(personal.body.token.id).toBeTruthy();

      // Foreign personal workspace rejected with workspace_not_found
      const foreignPersonal = await authedJson<{ error: string }>(
        h.app,
        h.bob.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { workspaceIds: [h.alice.personalWorkspaceId] } },
      );
      expect(foreignPersonal.status).toBe(404);
      expect(foreignPersonal.body.error).toBe("workspace_not_found");

      // Foreign workspace rejected with workspace_not_found
      const foreign = await authedJson<{ error: string }>(h.app, h.bob.cookie, "/api/mcp/tokens", {
        method: "POST",
        body: { workspaceIds: [h.wsB.id] },
      });
      expect(foreign.status).toBe(404);
      expect(foreign.body.error).toBe("workspace_not_found");

      // Project outside specified workspaceIds rejected
      const mismatch = await authedJson<{ error: string }>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { workspaceIds: [h.wsA.id], projectIds: [h.p3.id] } },
      );
      expect(mismatch.status).toBe(400);
      expect(mismatch.body.error).toBe("invalid_input");
    } finally {
      h.db.close();
    }
  });
});

describe("MCP read tools, scope enforcement, and ACL/own_only", () => {
  it("lists and reads team workspaces, projects, tasks, and notes with filters and pagination", async () => {
    const h = await setupHarness();
    try {
      const token = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Read all" },
        })
      ).body.plaintext;

      const init = await mcpRpc(h.app, token, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "kanset-test-client", version: "1.0.0" },
        },
      });
      expect(init.status).toBe(200);
      expect((init.json?.result as { protocolVersion: string }).protocolVersion).toBe(
        MCP_PROTOCOL_VERSION,
      );

      // Default tools/list exposes ONLY read tools (no write, no membership/settings/token/e2ee tools)
      const toolsList = await mcpRpc(h.app, token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
      const toolNames = ((toolsList.json?.result as { tools: { name: string }[] }).tools ?? []).map(
        (t) => t.name,
      );
      expect(toolNames).toEqual([
        "list_workspaces",
        "list_projects",
        "get_project",
        "list_tasks",
        "get_task",
        "list_notes",
        "get_note",
      ]);

      // list_workspaces includes personal and team workspaces and supports pagination
      const wsPage = await callTool(h.app, token, "list_workspaces", { limit: 1, offset: 0 });
      const wsResult = (
        wsPage.json?.result as { structuredContent: { workspaces: WorkspaceDto[]; total: number } }
      ).structuredContent;
      expect(wsResult.total).toBe(3);
      expect(wsResult.workspaces).toHaveLength(1);

      // list_projects & get_project
      const projRes = await callTool(h.app, token, "list_projects", { workspaceId: h.wsA.id });
      const projContent = (
        projRes.json?.result as { structuredContent: { projects: ProjectDto[]; total: number } }
      ).structuredContent;
      expect(projContent.total).toBe(2);

      const getProj = await callTool(h.app, token, "get_project", { projectId: h.p1.id });
      const getProjContent = (
        getProj.json?.result as { structuredContent: { project: ProjectDto; columns: unknown[] } }
      ).structuredContent;
      expect(getProjContent.project.id).toBe(h.p1.id);
      expect(getProjContent.columns.length).toBeGreaterThan(0);

      // list_tasks with priority filter
      const tasksRes = await callTool(h.app, token, "list_tasks", {
        workspaceId: h.wsA.id,
        priority: "high",
      });
      const tasksContent = (
        tasksRes.json?.result as { structuredContent: { tasks: TaskDto[]; total: number } }
      ).structuredContent;
      expect(tasksContent.total).toBe(1);
      expect(tasksContent.tasks[0]?.id).toBe(h.t1.id);

      // get_task with comments & activity
      const getTask = await callTool(h.app, token, "get_task", {
        taskId: h.t1.id,
        includeComments: true,
        includeActivity: true,
      });
      const taskContent = (
        getTask.json?.result as {
          structuredContent: { task: TaskDto; comments: unknown[]; activity: unknown[] };
        }
      ).structuredContent;
      expect(taskContent.task.id).toBe(h.t1.id);
      expect(Array.isArray(taskContent.comments)).toBe(true);
      expect(taskContent.activity.length).toBeGreaterThan(0);

      // list_notes with pinned filter & get_note
      const notesRes = await callTool(h.app, token, "list_notes", {
        workspaceId: h.wsA.id,
        pinned: true,
      });
      const notesContent = (
        notesRes.json?.result as { structuredContent: { notes: { id: string }[]; total: number } }
      ).structuredContent;
      expect(notesContent.total).toBe(1);
      expect(notesContent.notes[0]?.id).toBe(h.noteStandaloneA.id);

      const getNote = await callTool(h.app, token, "get_note", { noteId: h.noteP1.id });
      expect(
        (getNote.json?.result as { structuredContent: { note: { id: string } } }).structuredContent
          .note.id,
      ).toBe(h.noteP1.id);
    } finally {
      h.db.close();
    }
  });

  it("strictly enforces workspaceIds and projectIds token scope restrictions", async () => {
    const h = await setupHarness();
    try {
      const scopedToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: {
            label: "P1 only",
            workspaceIds: [h.wsA.id],
            projectIds: [h.p1.id],
          },
        })
      ).body.plaintext;

      // Only wsA listed
      const wsRes = await callTool(h.app, scopedToken, "list_workspaces");
      expect(
        (
          wsRes.json?.result as { structuredContent: { workspaces: WorkspaceDto[] } }
        ).structuredContent.workspaces.map((w) => w.id),
      ).toEqual([h.wsA.id]);

      // Only P1 listed
      const projRes = await callTool(h.app, scopedToken, "list_projects");
      expect(
        (
          projRes.json?.result as { structuredContent: { projects: ProjectDto[] } }
        ).structuredContent.projects.map((p) => p.id),
      ).toEqual([h.p1.id]);

      // P2 and wsB blocked with scope_forbidden
      const p2Res = await callTool(h.app, scopedToken, "get_project", { projectId: h.p2.id });
      expect(
        p2Res.json?.result as { isError: boolean; structuredContent: { error: string } },
      ).toEqual(
        expect.objectContaining({ isError: true, structuredContent: { error: "scope_forbidden" } }),
      );
      const wsBProjects = await callTool(h.app, scopedToken, "list_projects", {
        workspaceId: h.wsB.id,
      });
      expect(
        wsBProjects.json?.result as { isError: boolean; structuredContent: { error: string } },
      ).toEqual(
        expect.objectContaining({ isError: true, structuredContent: { error: "scope_forbidden" } }),
      );

      // Tasks: list_tasks returns only P1 tasks; get_task on P2 task returns scope_forbidden
      const tasksRes = await callTool(h.app, scopedToken, "list_tasks");
      expect(
        (
          tasksRes.json?.result as { structuredContent: { tasks: TaskDto[] } }
        ).structuredContent.tasks.map((t) => t.id),
      ).toEqual([h.t1.id]);
      const t2Res = await callTool(h.app, scopedToken, "get_task", { taskId: h.t2.id });
      expect(
        (t2Res.json?.result as { structuredContent: { error: string } }).structuredContent.error,
      ).toBe("scope_forbidden");

      // Notes: project-scoped token sees ONLY P1 notes, NOT standalone wsA note or P2 note
      const notesRes = await callTool(h.app, scopedToken, "list_notes", { workspaceId: h.wsA.id });
      expect(
        (
          notesRes.json?.result as { structuredContent: { notes: { id: string }[] } }
        ).structuredContent.notes.map((n) => n.id),
      ).toEqual([h.noteP1.id]);
      const standaloneRes = await callTool(h.app, scopedToken, "get_note", {
        noteId: h.noteStandaloneA.id,
      });
      expect(
        (standaloneRes.json?.result as { structuredContent: { error: string } }).structuredContent
          .error,
      ).toBe("scope_forbidden");
    } finally {
      h.db.close();
    }
  });

  it("enforces project ACL, own_only visibility, and dynamic role downgrades", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      // Create an own_only custom role on P1 with view_project + edit_tasks + comment
      const ownRole = (
        await authedJson<{ role: { id: string } }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/roles`,
          {
            method: "POST",
            body: {
              name: "Contractor",
              ownOnly: true,
              flags: { view_project: true, edit_tasks: true, comment: true },
            },
          },
        )
      ).body.role;

      const memberRec = (
        await authedJson<{ member: { id: string } }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/members`,
          {
            method: "POST",
            body: { userId: h.bob.id, roleId: ownRole.id },
          },
        )
      ).body.member;

      // Create a task assigned to Bob in P1
      const bobTask = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Bob assigned task", assignees: [h.bob.id] },
          },
        )
      ).body.task;

      // Enable Bob's user write opt-in and create an agent token
      await authedJson(h.app, h.bob.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const bobToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.bob.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Bob agent", scope: "agent" },
        })
      ).body.plaintext;

      // Bob sees ONLY bobTask (not Alice's unassigned t1)
      const listRes = await callTool(h.app, bobToken, "list_tasks", { projectId: h.p1.id });
      const listedIds = (
        listRes.json?.result as { structuredContent: { tasks: TaskDto[] } }
      ).structuredContent.tasks.map((t) => t.id);
      expect(listedIds).toEqual([bobTask.id]);

      // Bob cannot read or update Alice's unassigned t1 (anti-enumeration: task_not_found)
      const getUnassigned = await callTool(h.app, bobToken, "get_task", { taskId: h.t1.id });
      expect(
        (getUnassigned.json?.result as { structuredContent: { error: string } }).structuredContent
          .error,
      ).toBe("task_not_found");
      const updateUnassigned = await callTool(h.app, bobToken, "update_task", {
        taskId: h.t1.id,
        title: "Hijack",
      });
      expect(
        (updateUnassigned.json?.result as { structuredContent: { error: string } })
          .structuredContent.error,
      ).toBe("task_not_found");

      // Bob CAN update and comment on his assigned task
      const updateOwn = await callTool(h.app, bobToken, "update_task", {
        taskId: bobTask.id,
        priority: "high",
      });
      expect((updateOwn.json?.result as { isError: boolean }).isError).toBe(false);

      // Dynamically downgrade Bob to builtin viewer role -> writes immediately fail with forbidden
      const roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/roles`,
        )
      ).body.roles;
      const viewerRole = roles.find((r) => r.preset === "viewer");
      expect(viewerRole).toBeDefined();
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/members/${memberRec.id}`, {
        method: "PATCH",
        body: { roleId: viewerRole!.id },
      });

      const writeAfterDowngrade = await callTool(h.app, bobToken, "update_task", {
        taskId: bobTask.id,
        priority: "low",
      });
      expect(
        writeAfterDowngrade.json?.result as {
          isError: boolean;
          structuredContent: { error: string };
        },
      ).toEqual(
        expect.objectContaining({ isError: true, structuredContent: { error: "forbidden" } }),
      );
      const commentAfterDowngrade = await callTool(h.app, bobToken, "add_comment", {
        taskId: bobTask.id,
        body: "Should fail",
      });
      expect(
        commentAfterDowngrade.json?.result as {
          isError: boolean;
          structuredContent: { error: string };
        },
      ).toEqual(
        expect.objectContaining({ isError: true, structuredContent: { error: "forbidden" } }),
      );
    } finally {
      h.db.close();
    }
  });
});

describe("MCP write opt-in, attribution, rollback, audit, rate limiting, E2EE isolation, no outbound", () => {
  it("treats workspace guests as read-only for MCP write tools", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      const guest = await registerUser(h.app, "guest@example.com", "Guest");
      await authedJson(h.app, h.alice.cookie, `/api/workspaces/${h.wsA.id}/members`, {
        method: "POST",
        body: { userId: guest.id, role: "guest" },
      });
      const roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/roles`,
        )
      ).body.roles;
      const memberRole = roles.find((role) => role.preset === "member");
      expect(memberRole).toBeDefined();
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/members`, {
        method: "POST",
        body: { userId: guest.id, roleId: memberRole!.id },
      });
      await authedJson(h.app, guest.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const guestToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, guest.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Guest agent", scope: "agent" },
        })
      ).body.plaintext;

      const readResult = await callTool(h.app, guestToken, "list_tasks", { projectId: h.p1.id });
      expect((readResult.json?.result as { isError?: boolean }).isError).not.toBe(true);

      const guestWrites: [string, Record<string, unknown>][] = [
        ["create_task", { projectId: h.p1.id, title: "Guest task" }],
        ["update_task", { taskId: h.t1.id, title: "Guest edit" }],
        ["add_comment", { taskId: h.t1.id, body: "Guest comment" }],
      ];
      for (const [name, args] of guestWrites) {
        const result = await callTool(h.app, guestToken, name, args);
        expect(result.json?.result).toEqual(
          expect.objectContaining({ isError: true, structuredContent: { error: "forbidden" } }),
        );
      }
    } finally {
      h.db.close();
    }
  });

  it("enforces triple opt-in (instance + user + agent token) and supports reversible writes with attribution", async () => {
    // 1. Instance write disabled by default: even user opt-in + agent token cannot write
    const hDisabled = await setupHarness({ mcpConfig: { writeEnabled: false } });
    try {
      await authedJson(hDisabled.app, hDisabled.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agentTok = (
        await authedJson<CreateMcpTokenResponse>(
          hDisabled.app,
          hDisabled.alice.cookie,
          "/api/mcp/tokens",
          { method: "POST", body: { label: "Agent", scope: "agent" } },
        )
      ).body.plaintext;

      const listTools = await mcpRpc(hDisabled.app, agentTok, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      });
      const names = ((listTools.json?.result as { tools: { name: string }[] }).tools ?? []).map(
        (t) => t.name,
      );
      expect(names).not.toContain("create_task");

      const denied = await callTool(hDisabled.app, agentTok, "create_task", {
        projectId: hDisabled.p1.id,
        title: "Blocked",
      });
      expect(denied.json?.error as { code: number; data: { reason: string } }).toEqual(
        expect.objectContaining({
          code: -32003,
          data: { code: "write_disabled", reason: "instance_write_disabled" },
        }),
      );
    } finally {
      hDisabled.db.close();
    }

    // 2. Instance write enabled: requires user opt-in AND agent scope
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      const readTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Reader", scope: "read" },
        })
      ).body.plaintext;
      const agentCreated = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Coding Agent", scope: "agent" },
        })
      ).body;

      // User opt-in still false -> denied
      const deniedUser = await callTool(h.app, agentCreated.plaintext, "create_task", {
        projectId: h.p1.id,
        title: "No user opt-in",
      });
      expect((deniedUser.json?.error as { data: { reason: string } }).data.reason).toBe(
        "user_write_disabled",
      );

      // Enable user opt-in
      const updatedSettings = await authedJson<McpSettingsResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/settings",
        { method: "PATCH", body: { writeEnabled: true } },
      );
      expect(updatedSettings.body.settings.effectiveWriteEnabled).toBe(true);

      // Read-scoped token STILL denied
      const deniedScope = await callTool(h.app, readTok, "create_task", {
        projectId: h.p1.id,
        title: "Read token write",
      });
      expect((deniedScope.json?.error as { data: { reason: string } }).data.reason).toBe(
        "token_scope_read_only",
      );

      // Agent token now sees write tools (and NO delete_task hard delete!)
      const toolsRes = await mcpRpc(h.app, agentCreated.plaintext, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      });
      const toolNames = ((toolsRes.json?.result as { tools: { name: string }[] }).tools ?? []).map(
        (t) => t.name,
      );
      expect(toolNames).toContain("create_task");
      expect(toolNames).toContain("update_task");
      expect(toolNames).toContain("complete_task");
      expect(toolNames).toContain("uncomplete_task");
      expect(toolNames).toContain("archive_task");
      expect(toolNames).toContain("unarchive_task");
      expect(toolNames).toContain("add_comment");
      expect(toolNames).not.toContain("delete_task");

      // Execute write tools and verify attribution + activity history for rollback
      const created = await callTool(h.app, agentCreated.plaintext, "create_task", {
        projectId: h.p1.id,
        title: "Agent created task",
        description: "Sensitive task description body",
        priority: "medium",
      });
      const createdContent = (
        created.json?.result as {
          isError: boolean;
          structuredContent: {
            task: TaskDto;
            attribution: {
              userId: string;
              tokenId: string;
              tokenLabel: string;
              operationId: string;
            };
          };
        }
      ).structuredContent;
      expect(createdContent.task.title).toBe("Agent created task");
      expect(createdContent.attribution).toEqual({
        userId: h.alice.id,
        tokenId: agentCreated.token.id,
        tokenLabel: "Coding Agent",
        operationId: expect.any(String),
      });

      const taskId = createdContent.task.id;

      const updatedRes = await callTool(h.app, agentCreated.plaintext, "update_task", {
        taskId,
        title: "Renamed by agent",
        priority: "urgent",
      });
      expect(updatedRes.status).toBe(200);
      expect((updatedRes.json?.result as { isError: boolean }).isError).toBe(false);

      const completedRes = await callTool(h.app, agentCreated.plaintext, "complete_task", {
        taskId,
      });
      expect(completedRes.status).toBe(200);
      const completedResult = completedRes.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(completedResult.isError).toBe(false);
      expect(completedResult.structuredContent.task.completedAt).not.toBeNull();

      const uncompletedRes = await callTool(h.app, agentCreated.plaintext, "uncomplete_task", {
        taskId,
      });
      expect(uncompletedRes.status).toBe(200);
      const uncompletedResult = uncompletedRes.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(uncompletedResult.isError).toBe(false);
      expect(uncompletedResult.structuredContent.task.completedAt).toBeNull();

      const archivedRes = await callTool(h.app, agentCreated.plaintext, "archive_task", {
        taskId,
      });
      expect(archivedRes.status).toBe(200);
      const archivedResult = archivedRes.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(archivedResult.isError).toBe(false);
      expect(archivedResult.structuredContent.task.archivedAt).not.toBeNull();

      const unarchivedRes = await callTool(h.app, agentCreated.plaintext, "unarchive_task", {
        taskId,
      });
      expect(unarchivedRes.status).toBe(200);
      const unarchivedResult = unarchivedRes.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(unarchivedResult.isError).toBe(false);
      expect(unarchivedResult.structuredContent.task.archivedAt).toBeNull();

      const commentRes = await callTool(h.app, agentCreated.plaintext, "add_comment", {
        taskId,
        body: "Secret comment body text",
      });
      expect(commentRes.status).toBe(200);
      expect((commentRes.json?.result as { isError: boolean }).isError).toBe(false);

      // Verify activity log allows full rollback (captures previous title & priority)
      const inspect = await callTool(h.app, agentCreated.plaintext, "get_task", {
        taskId,
        includeActivity: true,
        includeComments: true,
      });
      const inspectContent = (
        inspect.json?.result as {
          structuredContent: {
            task: TaskDto;
            comments: { body: string }[];
            activity: { type: string; changes: Record<string, { from: unknown; to: unknown }> }[];
          };
        }
      ).structuredContent;
      expect(inspectContent.task.completedAt).toBeNull();
      expect(inspectContent.task.archivedAt).toBeNull();
      expect(inspectContent.comments).toHaveLength(1);
      const updateEvent = inspectContent.activity.find((ev) => ev.type === "task_updated");
      expect(updateEvent?.changes.title).toEqual({
        from: "Agent created task",
        to: "Renamed by agent",
      });

      // Verify audit log has events and contains NO secrets, NO task bodies, NO comment bodies
      const auditRes = await authedJson<McpAuditListResponse>(
        h.app,
        h.alice.cookie,
        `/api/mcp/audit?tokenId=${agentCreated.token.id}`,
      );
      expect(auditRes.status).toBe(200);
      expect(auditRes.body.total).toBeGreaterThanOrEqual(7);
      const serializedAudit = JSON.stringify(auditRes.body);
      expect(serializedAudit).not.toContain(agentCreated.plaintext);
      expect(serializedAudit).not.toContain("Sensitive task description body");
      expect(serializedAudit).not.toContain("Secret comment body text");
      expect(serializedAudit).not.toContain("Renamed by agent");

      // Bob cannot see Alice's audit events
      const bobAudit = await authedJson<McpAuditListResponse>(
        h.app,
        h.bob.cookie,
        "/api/mcp/audit",
      );
      expect(bobAudit.body.total).toBe(0);

      // Toggling user opt-in back off immediately disables writes on the existing agent token
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: false },
      });
      const blockedAgain = await callTool(h.app, agentCreated.plaintext, "complete_task", {
        taskId,
      });
      expect((blockedAgain.json?.error as { code: number }).code).toBe(-32003);
    } finally {
      h.db.close();
    }
  });

  it("enforces request and write rate limits with HTTP 429, Retry-After, and audit events", async () => {
    const h = await setupHarness({
      mcpConfig: {
        writeEnabled: true,
        rateLimitWindowMs: 30_000,
        rateLimitMaxRequests: 5,
        rateLimitMaxWrites: 2,
      },
    });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Rate test", scope: "agent" },
        })
      ).body;

      // 2 writes succeed (uses 2 requests + 2 writes)
      expect(
        (await callTool(h.app, tok.plaintext, "add_comment", { taskId: h.t1.id, body: "one" }))
          .status,
      ).toBe(200);
      expect(
        (await callTool(h.app, tok.plaintext, "add_comment", { taskId: h.t1.id, body: "two" }))
          .status,
      ).toBe(200);

      // 3rd write hits write limit -> 429 + Retry-After + -32029 (uses 3rd request)
      const writeBlocked = await callTool(h.app, tok.plaintext, "add_comment", {
        taskId: h.t1.id,
        body: "three",
      });
      expect(writeBlocked.status).toBe(429);
      expect(Number(writeBlocked.response.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      expect((writeBlocked.json?.error as { code: number }).code).toBe(-32029);

      // Read requests still allowed until request limit (requests 4 and 5 succeed)
      expect(
        (await mcpRpc(h.app, tok.plaintext, { jsonrpc: "2.0", id: 10, method: "ping" })).status,
      ).toBe(200);
      expect(
        (await mcpRpc(h.app, tok.plaintext, { jsonrpc: "2.0", id: 11, method: "ping" })).status,
      ).toBe(200);

      // 6th request hits request rate limit -> 429
      const reqBlocked = await mcpRpc(h.app, tok.plaintext, {
        jsonrpc: "2.0",
        id: 12,
        method: "ping",
      });
      expect(reqBlocked.status).toBe(429);
      expect((reqBlocked.json?.error as { code: number }).code).toBe(-32029);

      // Audit contains rate_limited entries
      const audit = await authedJson<McpAuditListResponse>(
        h.app,
        h.alice.cookie,
        `/api/mcp/audit?tokenId=${tok.token.id}&outcome=rate_limited`,
      );
      expect(audit.body.total).toBe(2);

      // Advance clock past window -> quota resets
      h.advanceMs(31_000);
      expect(
        (await callTool(h.app, tok.plaintext, "add_comment", { taskId: h.t1.id, body: "after" }))
          .status,
      ).toBe(200);
    } finally {
      h.db.close();
    }
  });

  it("allows owner access to personal workspace via MCP while isolating it from team admins and audit leaks", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      // Seed a project inside Bob's personal workspace and an E2EE document row
      const bobPersonalWsId = h.bob.personalWorkspaceId;
      h.db
        .prepare(
          "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('pers-proj-1', ?, 'Diary', 'DRY')",
        )
        .run(bobPersonalWsId);
      h.db
        .prepare(
          "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin, view_project, edit_tasks, comment) " +
            "VALUES ('pers-role-1', ?, 'pers-proj-1', 'manager', 'manager', 1, 1, 1, 1)",
        )
        .run(bobPersonalWsId);
      h.db
        .prepare(
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, role_id) " +
            "VALUES ('pers-mem-1', ?, 'pers-proj-1', ?, 'pers-role-1')",
        )
        .run(bobPersonalWsId, h.bob.id);
      h.db
        .prepare(
          "INSERT INTO project_task_counters (project_id, last_number) VALUES ('pers-proj-1', 1)",
        )
        .run();
      h.db
        .prepare(
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) " +
            "VALUES ('pers-task-1', ?, 'pers-proj-1', 'DRY-1', 'Private encrypted task', ?)",
        )
        .run(bobPersonalWsId, h.bob.id);
      h.db
        .prepare(
          "INSERT INTO notes (id, workspace_id, project_id, title, body, created_by) " +
            "VALUES ('pers-note-1', ?, 'pers-proj-1', 'Private note', 'Top secret diary', ?)",
        )
        .run(bobPersonalWsId, h.bob.id);
      h.db
        .prepare("INSERT INTO e2ee_documents (workspace_id, doc_name) VALUES (?, 'workspace:root')")
        .run(bobPersonalWsId);

      // Enable write opt-in for both Bob (personal owner) and Alice (team owner/admin)
      await authedJson(h.app, h.bob.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const bobTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.bob.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Bob agent", scope: "agent" },
        })
      ).body.plaintext;
      const aliceTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Alice admin agent", scope: "agent" },
        })
      ).body.plaintext;

      // Bob's list_workspaces contains Bob's personal workspace
      const bobWs = await callTool(h.app, bobTok, "list_workspaces");
      const wsBody = bobWs.json?.result as { structuredContent: { workspaces: WorkspaceDto[] } };
      const bobWorkspaces = wsBody.structuredContent.workspaces;
      expect(bobWorkspaces.some((w) => w.id === bobPersonalWsId)).toBe(true);

      // Bob can read and write his own personal workspace via MCP
      for (const [tool, args] of [
        ["list_projects", { workspaceId: bobPersonalWsId }],
        ["get_project", { projectId: "pers-proj-1" }],
        ["list_tasks", { workspaceId: bobPersonalWsId }],
        ["get_task", { taskId: "pers-task-1" }],
        ["list_notes", { workspaceId: bobPersonalWsId }],
        ["get_note", { noteId: "pers-note-1" }],
        ["create_task", { projectId: "pers-proj-1", title: "Owner created" }],
        ["update_task", { taskId: "pers-task-1", title: "Owner updated" }],
        ["add_comment", { taskId: "pers-task-1", body: "Owner comment" }],
      ] as const) {
        const res = await callTool(h.app, bobTok, tool, args as Record<string, unknown>);
        const content = res.json?.result as {
          isError: boolean;
        };
        expect(content.isError).toBe(false);
      }

      // Alice (team workspace owner/admin) cannot enumerate or access Bob's personal workspace
      const adminWs = await callTool(h.app, aliceTok, "list_projects", {
        workspaceId: bobPersonalWsId,
      });
      expect(
        (adminWs.json?.result as { structuredContent: { error: string } }).structuredContent.error,
      ).toBe("workspace_not_found");
      const adminProj = await callTool(h.app, aliceTok, "get_project", {
        projectId: "pers-proj-1",
      });
      expect(
        (adminProj.json?.result as { structuredContent: { error: string } }).structuredContent
          .error,
      ).toBe("project_not_found");
      const adminTask = await callTool(h.app, aliceTok, "get_task", { taskId: "pers-task-1" });
      expect(
        (adminTask.json?.result as { structuredContent: { error: string } }).structuredContent
          .error,
      ).toBe("task_not_found");
      const adminNote = await callTool(h.app, aliceTok, "get_note", { noteId: "pers-note-1" });
      expect(
        (adminNote.json?.result as { structuredContent: { error: string } }).structuredContent
          .error,
      ).toBe("note_not_found");

      // Alice's audit rows contain ZERO personal workspace IDs, personal entity IDs, or personal content
      const aliceAuditRows = h.db
        .prepare("SELECT * FROM mcp_audit_events WHERE user_id = ?")
        .all(h.alice.id);
      const serialized = JSON.stringify(aliceAuditRows);
      expect(serialized).not.toContain(bobPersonalWsId);
      expect(serialized).not.toContain("pers-proj-1");
      expect(serialized).not.toContain("pers-task-1");
      expect(serialized).not.toContain("pers-note-1");
      expect(serialized).not.toContain("Top secret diary");
      expect(serialized).not.toContain("Private encrypted task");
    } finally {
      h.db.close();
    }
  });

  it("triggers zero outbound emails or network fetch calls on MCP writes", async () => {
    const sentEmails: NotificationEmailMessage[] = [];
    const spyMailer: Mailer = {
      enabled: true,
      send: vi.fn(async (msg: NotificationEmailMessage) => {
        sentEmails.push(msg);
      }),
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const h = await setupHarness({
      mcpConfig: { writeEnabled: true },
      mailer: spyMailer,
    });
    try {
      // Enable all email notifications for Bob
      const prefRes = await authedJson(h.app, h.bob.cookie, "/api/me/notifications/preferences", {
        method: "PATCH",
        body: {
          inAppAssignment: true,
          emailAssignment: true,
          inAppMention: true,
          emailMention: true,
          inAppComment: true,
          emailComment: true,
        },
      });
      expect(prefRes.status).toBe(200);
      // Add Bob to P1 as member so notifications would normally fire
      const roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/roles`,
        )
      ).body.roles;
      const memberRole = roles.find((r) => r.preset === "member")!;
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/members`, {
        method: "POST",
        body: { userId: h.bob.id, roleId: memberRole.id },
      });

      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agentTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "No outbound agent", scope: "agent" },
        })
      ).body.plaintext;

      // Create task assigned to Bob and comment mentioning Bob via MCP
      const created = await callTool(h.app, agentTok, "create_task", {
        projectId: h.p1.id,
        title: "Assigned via MCP",
        assignees: [h.bob.id],
        responsible: h.bob.id,
      });
      const newTaskId = (created.json?.result as { structuredContent: { task: TaskDto } })
        .structuredContent.task.id;

      await callTool(h.app, agentTok, "add_comment", {
        taskId: newTaskId,
        body: "Hello @bob",
        mentions: [h.bob.id],
      });

      // Allow any microtasks/timers to settle
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(spyMailer.send).not.toHaveBeenCalled();
      expect(sentEmails).toHaveLength(0);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Verify no pending emails were queued for later sweep
      const pending = h.db
        .prepare("SELECT COUNT(*) AS count FROM notifications WHERE email_status = 'pending'")
        .get() as { count: number };
      expect(Number(pending.count)).toBe(0);
    } finally {
      h.db.close();
    }
  });

  it("handles JSON-RPC 2.0 protocol errors, notifications, non-POST methods, and body limits", async () => {
    const h = await setupHarness();
    try {
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Protocol test" },
        })
      ).body.plaintext;

      // Non-POST -> 405
      const getResp = await h.app.request("/api/mcp", {
        method: "GET",
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(getResp.status).toBe(405);
      expect(getResp.headers.get("allow")).toBe("POST");

      // Malformed JSON -> 400 + -32700
      const parseErr = await mcpRpc(h.app, tok, null, "{broken json");
      expect(parseErr.status).toBe(400);
      expect((parseErr.json?.error as { code: number }).code).toBe(-32700);

      // Valid JSON-RPC 2.0 batch succeeds; empty batch and missing jsonrpc 2.0 -> 400 + -32600
      const validBatch = await mcpRpc(h.app, tok, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
      expect(validBatch.status).toBe(200);
      expect(validBatch.json).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);

      const emptyBatchErr = await mcpRpc(h.app, tok, []);
      expect(emptyBatchErr.status).toBe(400);
      expect((emptyBatchErr.json?.error as { code: number }).code).toBe(-32600);

      const versionErr = await mcpRpc(h.app, tok, { jsonrpc: "1.0", id: 1, method: "ping" });
      expect(versionErr.status).toBe(400);
      expect((versionErr.json?.error as { code: number }).code).toBe(-32600);

      // Unknown method -> -32601
      const methodErr = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        id: 5,
        method: "resources/read",
      });
      expect(methodErr.status).toBe(200);
      expect((methodErr.json?.error as { code: number }).code).toBe(-32601);

      // Unknown tool / invalid params -> -32602
      const unknownTool = await callTool(h.app, tok, "manage_members", {});
      expect((unknownTool.json?.error as { code: number }).code).toBe(-32602);

      const badArgs = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "list_workspaces", arguments: "not-an-object" },
      });
      expect((badArgs.json?.error as { code: number }).code).toBe(-32602);

      // Notification (no id) -> 202
      const notif = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      expect(notif.status).toBe(202);

      // Body over limit -> 413
      const huge = "x".repeat(MCP_BODY_MAX_BYTES + 128);
      const tooLarge = await mcpRpc(h.app, tok, null, huge);
      expect(tooLarge.status).toBe(413);
    } finally {
      h.db.close();
    }
  });
});

describe("MCP Phase 3.2 security hardening regressions (B1-B4, M1-M7)", () => {
  const createColumn = async (
    app: ReturnType<typeof createApp>,
    cookie: string,
    projectId: string,
    name: string,
  ): Promise<ColumnDto> => {
    const res = await authedJson<{ column: ColumnDto }>(
      app,
      cookie,
      `/api/projects/${projectId}/columns`,
      { method: "POST", body: { name } },
    );
    expect(res.status).toBe(201);
    return res.body.column;
  };

  it("B1: blocks out-of-scope automation transfer on update/complete/uncomplete, P1->P2->P1 bounce, and child detach, while auditing final target for in-scope transfers", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const p1Only = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P1 only agent", scope: "agent", projectIds: [h.p1.id] },
        })
      ).body;
      const p1AndP2 = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P1+P2 agent", scope: "agent", projectIds: [h.p1.id, h.p2.id] },
        })
      ).body;

      // Setup columns in P1 and P2
      const p1ColsRes = await authedJson<{ columns: ColumnDto[] }>(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p1.id}/columns`,
      );
      const p1Todo = p1ColsRes.body.columns[0]!;
      const p1Done = p1ColsRes.body.columns[p1ColsRes.body.columns.length - 1]!;
      const p1TriggerCol = await createColumn(h.app, h.alice.cookie, h.p1.id, "Escalate");
      const p2ColsRes = await authedJson<{ columns: ColumnDto[] }>(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p2.id}/columns`,
      );
      const p2Inbox = p2ColsRes.body.columns[0]!;

      // Enable board automation autoMoveOnComplete on P1 (moves to p1Done on complete; uncomplete moves p1Done -> p1Todo)
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/automations/settings`, {
        method: "PATCH",
        body: { autoMoveOnComplete: true },
      });

      // Transfer rule P1 (p1TriggerCol or p1Done) -> P2 (p2Inbox)
      const transferRuleRes = await authedJson<{ rule: { id: string } }>(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p1.id}/automations/transfer-rules`,
        {
          method: "POST",
          body: {
            sourceColumnIds: [p1TriggerCol.id, p1Done.id],
            targetProjectId: h.p2.id,
            targetColumnId: p2Inbox.id,
          },
        },
      );
      expect(transferRuleRes.status).toBe(201);

      // 1) update_task into p1TriggerCol with P1-only token -> DENIED, full rollback, no P2 leak
      const updateBlocked = await callTool(h.app, p1Only.plaintext, "update_task", {
        taskId: h.t1.id,
        statusId: p1TriggerCol.id,
      });
      expect(updateBlocked.status).toBe(200);
      expect(updateBlocked.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "scope_forbidden" },
        }),
      );
      expect(JSON.stringify(updateBlocked.json)).not.toContain(h.p2.id);

      const taskRow1 = h.db
        .prepare("SELECT project_id, column_id FROM tasks WHERE id = ?")
        .get(h.t1.id) as { project_id: string; column_id: string | null };
      expect(taskRow1.project_id).toBe(h.p1.id);
      expect(taskRow1.column_id).not.toBe(p1TriggerCol.id);
      const runsCount1 = (
        h.db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number }
      ).count;
      expect(Number(runsCount1)).toBe(0);
      const p2ActivityCount = (
        h.db
          .prepare(
            "SELECT COUNT(*) AS count FROM activity_events WHERE task_id = ? AND project_id = ?",
          )
          .get(h.t1.id, h.p2.id) as { count: number }
      ).count;
      expect(Number(p2ActivityCount)).toBe(0);

      // 2) complete_task moves to p1Done -> triggers P1->P2 -> DENIED & rolled back
      const completeBlocked = await callTool(h.app, p1Only.plaintext, "complete_task", {
        taskId: h.t1.id,
      });
      expect(completeBlocked.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "scope_forbidden" },
        }),
      );
      const afterComplete = h.db
        .prepare("SELECT project_id, completed_at FROM tasks WHERE id = ?")
        .get(h.t1.id) as { project_id: string; completed_at: string | null };
      expect(afterComplete.project_id).toBe(h.p1.id);
      expect(afterComplete.completed_at).toBeNull();

      // 3) uncomplete_task moves task from p1Done -> p1Todo -> transfer rule on p1Todo triggers P1->P2 -> DENIED
      const completedInP1 = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Already done", status: p1Todo.id },
          },
        )
      ).body.task;
      h.db
        .prepare("UPDATE tasks SET column_id = ?, completed_at = ? WHERE id = ?")
        .run(p1Done.id, "2026-06-01T09:00:00.000Z", completedInP1.id);
      const reopenTransferRule = (
        await authedJson<{ rule: { id: string } }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/automations/transfer-rules`,
          {
            method: "POST",
            body: {
              sourceColumnIds: [p1Todo.id],
              targetProjectId: h.p2.id,
              targetColumnId: p2Inbox.id,
            },
          },
        )
      ).body.rule;
      const uncompleteBlocked = await callTool(h.app, p1Only.plaintext, "uncomplete_task", {
        taskId: completedInP1.id,
      });
      expect(uncompleteBlocked.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "scope_forbidden" },
        }),
      );
      const stillDone = h.db
        .prepare("SELECT project_id, column_id, completed_at FROM tasks WHERE id = ?")
        .get(completedInP1.id) as {
        project_id: string;
        column_id: string | null;
        completed_at: string | null;
      };
      expect(stillDone.project_id).toBe(h.p1.id);
      expect(stillDone.column_id).toBe(p1Done.id);
      expect(stillDone.completed_at).not.toBeNull();

      // Remove reopen transfer rule on p1Todo before testing bounce & normal transfers
      await authedJson(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p1.id}/automations/transfer-rules/${reopenTransferRule.id}`,
        { method: "DELETE" },
      );

      // 4) Intermediate bounce P1 -> P2 -> P1 MUST ALSO BE DENIED for P1-only token
      await authedJson(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p2.id}/automations/transfer-rules`,
        {
          method: "POST",
          body: {
            sourceColumnIds: [p2Inbox.id],
            targetProjectId: h.p1.id,
            targetColumnId: p1Todo.id,
          },
        },
      );
      const bounceBlocked = await callTool(h.app, p1Only.plaintext, "update_task", {
        taskId: h.t1.id,
        statusId: p1TriggerCol.id,
      });
      expect(bounceBlocked.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "scope_forbidden" },
        }),
      );
      expect(
        Number(
          (h.db.prepare("SELECT COUNT(*) AS count FROM automation_runs").get() as { count: number })
            .count,
        ),
      ).toBe(0);

      // Remove bounce rule so P1 -> P2 stops in P2 for remaining checks
      const p2Rules = (
        await authedJson<{ rules: { id: string }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/automations/transfer-rules`,
        )
      ).body.rules;
      for (const r of p2Rules) {
        await authedJson(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/automations/transfer-rules/${r.id}`,
          { method: "DELETE" },
        );
      }

      // 5) Child task detach out of token scope: child sits in P3, parent in P1 transfers to P2
      const p1P2WithChild = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Parent with foreign child", status: p1Todo.id },
          },
        )
      ).body.task;
      const foreignChild = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p3.id}/tasks`,
          {
            method: "POST",
            body: { title: "Child in P3" },
          },
        )
      ).body.task;
      h.db
        .prepare("UPDATE tasks SET parent_id = ? WHERE id = ?")
        .run(p1P2WithChild.id, foreignChild.id);

      const childDetachBlocked = await callTool(h.app, p1AndP2.plaintext, "update_task", {
        taskId: p1P2WithChild.id,
        statusId: p1TriggerCol.id,
      });
      expect(childDetachBlocked.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "scope_forbidden" },
        }),
      );
      const childStillAttached = h.db
        .prepare("SELECT parent_id FROM tasks WHERE id = ?")
        .get(foreignChild.id) as { parent_id: string | null };
      expect(childStillAttached.parent_id).toBe(p1P2WithChild.id);
      const parentStillInP1 = h.db
        .prepare("SELECT project_id FROM tasks WHERE id = ?")
        .get(p1P2WithChild.id) as { project_id: string };
      expect(parentStillInP1.project_id).toBe(h.p1.id);

      // 6) In-scope P1+P2 token transfers t1 from P1 -> P2 and audits ACTUAL final projectId = P2
      const inScopeTransfer = await callTool(h.app, p1AndP2.plaintext, "update_task", {
        taskId: h.t1.id,
        statusId: p1TriggerCol.id,
      });
      expect(inScopeTransfer.status).toBe(200);
      const transferRes = inScopeTransfer.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto; attribution: { operationId: string } };
      };
      expect(transferRes.isError).toBe(false);
      expect(transferRes.structuredContent.task.projectId).toBe(h.p2.id);

      const auditRow = h.db
        .prepare("SELECT project_id, outcome, action FROM mcp_audit_events WHERE operation_id = ?")
        .get(transferRes.structuredContent.attribution.operationId) as {
        project_id: string | null;
        outcome: string;
        action: string;
      };
      expect(auditRow).toEqual({
        project_id: h.p2.id,
        outcome: "allowed",
        action: "tool:update_task",
      });
    } finally {
      h.db.close();
    }
  });

  it("B1-mirror: blocks mirror content sync outside project token scope", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const p1Only = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P1 only mirror agent", scope: "agent", projectIds: [h.p1.id] },
        })
      ).body;
      const mirrorColumn = await createColumn(h.app, h.alice.cookie, h.p2.id, "Mirror");
      const mirrorRes = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${h.t1.id}/mirror`,
        {
          method: "POST",
          body: { projectId: h.p2.id, columnId: mirrorColumn.id },
        },
      );
      expect(mirrorRes.status).toBe(201);
      const mirror = mirrorRes.body.task;
      expect(mirror.mirrorOfTaskId).toBe(h.t1.id);

      const p2Only = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P2 only mirror reader", scope: "agent", projectIds: [h.p2.id] },
        })
      ).body;
      const readMirror = await callTool(h.app, p2Only.plaintext, "get_task", {
        taskId: mirror.id,
        includeActivity: true,
      });
      const mirrorPayload = readMirror.json?.result as {
        structuredContent: { task: TaskDto; activity: ActivityEventDto[] };
      };
      expect(mirrorPayload.structuredContent.task.mirrorOfTaskId).toBeNull();
      const created = mirrorPayload.structuredContent.activity.find(
        (event) => event.changes.mirrorOfTaskId !== undefined,
      );
      expect(created?.changes.mirrorOfTaskId).toEqual({ from: null, to: null });
      const listed = await callTool(h.app, p2Only.plaintext, "list_tasks", {
        projectId: h.p2.id,
      });
      const listedTasks = (listed.json?.result as { structuredContent: { tasks: TaskDto[] } })
        .structuredContent.tasks;
      expect(listedTasks.find((task) => task.id === mirror.id)?.mirrorOfTaskId).toBeNull();

      const both = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Both mirror projects", scope: "agent", projectIds: [h.p1.id, h.p2.id] },
        })
      ).body;
      const updated = await callTool(h.app, both.plaintext, "update_task", {
        taskId: h.t1.id,
        dueDate: "2027-01-01",
        responsible: h.alice.id,
      });
      expect(updated.json?.result).toMatchObject({ isError: false });
      expect(
        h.db
          .prepare(
            "SELECT due_email_origin, due_email_origin_known, responsible_origin, " +
              "responsible_origin_known FROM tasks WHERE id = ?",
          )
          .get(mirror.id),
      ).toEqual({
        due_email_origin: "mcp",
        due_email_origin_known: 1,
        responsible_origin: "mcp",
        responsible_origin_known: 1,
      });

      const blocked = await callTool(h.app, p1Only.plaintext, "update_task", {
        taskId: h.t1.id,
        title: "Out of scope mirror sync",
      });
      expect(blocked.status).toBe(200);
      expect(blocked.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "scope_forbidden" },
        }),
      );
      const originalRow = h.db.prepare("SELECT title FROM tasks WHERE id = ?").get(h.t1.id) as {
        title: string;
      };
      const mirrorRow = h.db.prepare("SELECT title FROM tasks WHERE id = ?").get(mirror.id) as {
        title: string;
      };
      expect(originalRow.title).toBe("Ship MCP endpoint");
      expect(mirrorRow.title).toBe("Ship MCP endpoint");
    } finally {
      h.db.close();
    }
  });

  it("B2: filters and redacts prior-project history and comments after task transfer on token scope and user ACL", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: false } });
    try {
      const p1Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/columns`,
        )
      ).body.columns;
      const p2Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/columns`,
        )
      ).body.columns;
      const p1Gate = await createColumn(h.app, h.alice.cookie, h.p1.id, "MoveToP2");

      // Create task in P1 with sensitive P1 description and a P1 comment
      const secretTask = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: {
              title: "Original P1 Title",
              description: "TOP_SECRET_P1_DESCRIPTION",
              columnId: p1Cols[0]!.id,
            },
          },
        )
      ).body.task;

      await authedJson(h.app, h.alice.cookie, `/api/tasks/${secretTask.id}/comments`, {
        method: "POST",
        body: { body: "TOP_SECRET_P1_COMMENT" },
      });

      // Update description in P1 so P1 history contains description diff
      await authedJson(h.app, h.alice.cookie, `/api/tasks/${secretTask.id}`, {
        method: "PATCH",
        body: { description: "Sanitized description for P2" },
      });

      // Transfer secretTask from P1 -> P2 via REST automation
      await authedJson(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p1.id}/automations/transfer-rules`,
        {
          method: "POST",
          body: {
            sourceColumnIds: [p1Gate.id],
            targetProjectId: h.p2.id,
            targetColumnId: p2Cols[0]!.id,
          },
        },
      );
      const moved = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${secretTask.id}`,
        { method: "PATCH", body: { columnId: p1Gate.id } },
      );
      expect(moved.body.task.projectId).toBe(h.p2.id);

      // Add a P2 comment and P2 edit
      await authedJson(h.app, h.alice.cookie, `/api/tasks/${secretTask.id}/comments`, {
        method: "POST",
        body: { body: "Public P2 comment" },
      });

      // 1) P2-only read token for Alice (even though Alice owns P1) must NOT see P1 history/comments/values
      const p2ReadToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P2 reader", scope: "read", projectIds: [h.p2.id] },
        })
      ).body.plaintext;

      const res = await callTool(h.app, p2ReadToken, "get_task", {
        taskId: secretTask.id,
        includeActivity: true,
        includeComments: true,
      });
      expect(res.status).toBe(200);
      const content = (
        res.json?.result as {
          isError: boolean;
          structuredContent: {
            task: TaskDto;
            comments: { body: string }[];
            activity: {
              projectId: string;
              type: string;
              changes: Record<string, { from: unknown; to: unknown }>;
            }[];
          };
        }
      ).structuredContent;
      const serialized = JSON.stringify(content);
      expect(serialized).not.toContain("TOP_SECRET_P1_DESCRIPTION");
      expect(serialized).not.toContain("TOP_SECRET_P1_COMMENT");
      expect(serialized).not.toContain(h.p1.id);
      expect(serialized).not.toContain(secretTask.humanId);
      expect(content.comments.map((c) => c.body)).toEqual(["Public P2 comment"]);
      expect(content.activity.every((ev) => ev.projectId === h.p2.id)).toBe(true);
      const transferEv = content.activity.find((ev) => ev.changes.projectId);
      expect(transferEv).toBeDefined();
      expect(transferEv?.changes.projectId).toEqual({ from: null, to: h.p2.id });
      if (transferEv?.changes.humanId) {
        expect(transferEv.changes.humanId.from).toBeNull();
      }
      if (transferEv?.changes.status) {
        expect(transferEv.changes.status.from).toBeNull();
      }

      // 2) User ACL check: Bob has viewer access ONLY to P2 (NOT P1), with unscoped token
      const p2Roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/roles`,
        )
      ).body.roles;
      const viewerRole = p2Roles.find((r) => r.preset === "viewer")!;
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p2.id}/members`, {
        method: "POST",
        body: { userId: h.bob.id, roleId: viewerRole.id },
      });
      const bobUnscoped = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.bob.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Bob unscoped reader", scope: "read" },
        })
      ).body.plaintext;

      const bobRes = await callTool(h.app, bobUnscoped, "get_task", {
        taskId: secretTask.id,
        includeActivity: true,
        includeComments: true,
      });
      const bobSerialized = JSON.stringify(bobRes.json);
      expect(bobSerialized).not.toContain("TOP_SECRET_P1_DESCRIPTION");
      expect(bobSerialized).not.toContain("TOP_SECRET_P1_COMMENT");
      expect(bobSerialized).not.toContain(h.p1.id);
    } finally {
      h.db.close();
    }
  });

  it("B3: read tools never mutate DB (no ensureDefaultColumns side effects) when writeEnabled=false", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: false } });
    try {
      // Create a brand new project that has ZERO columns in DB
      const freshProj = (
        await authedJson<{ project: ProjectDto }>(
          h.app,
          h.alice.cookie,
          `/api/workspaces/${h.wsA.id}/projects`,
          { method: "POST", body: { name: "Fresh Empty", prefix: "EMP" } },
        )
      ).body.project;
      const colsBefore = (
        h.db
          .prepare("SELECT COUNT(*) AS count FROM columns WHERE project_id = ?")
          .get(freshProj.id) as { count: number }
      ).count;
      expect(Number(colsBefore)).toBe(0);

      const syncDocsBefore = (
        h.db.prepare("SELECT COUNT(*) AS count FROM yjs_documents").get() as { count: number }
      ).count;

      const readTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Pure reader", scope: "read" },
        })
      ).body.plaintext;

      // Call all 7 read tools including get_project and list_tasks on the empty project
      for (const [tool, args] of [
        ["list_workspaces", {}],
        ["list_projects", { workspaceId: h.wsA.id }],
        ["get_project", { projectId: freshProj.id }],
        ["list_tasks", { projectId: freshProj.id }],
        ["list_tasks", { workspaceId: h.wsA.id }],
        ["get_task", { taskId: h.t1.id }],
        ["list_notes", { workspaceId: h.wsA.id }],
        ["get_note", { noteId: h.noteP1.id }],
      ] as const) {
        const res = await callTool(h.app, readTok, tool, args as Record<string, unknown>);
        expect(res.status).toBe(200);
        expect((res.json?.result as { isError: boolean }).isError).toBe(false);
      }

      const colsAfter = (
        h.db
          .prepare("SELECT COUNT(*) AS count FROM columns WHERE project_id = ?")
          .get(freshProj.id) as { count: number }
      ).count;
      expect(Number(colsAfter)).toBe(0);

      const doneColAfter = h.db
        .prepare("SELECT board_done_column_id FROM projects WHERE id = ?")
        .get(freshProj.id) as { board_done_column_id: string | null };
      expect(doneColAfter.board_done_column_id).toBeNull();

      const syncDocsAfter = (
        h.db.prepare("SELECT COUNT(*) AS count FROM yjs_documents").get() as { count: number }
      ).count;
      expect(Number(syncDocsAfter)).toBe(Number(syncDocsBefore));
    } finally {
      h.db.close();
    }
  });

  it("B4: blocks mid-flight token revocation, expiry, write opt-in disable, and user deactivation during async body read", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });

      const sendPausedStream = async (
        token: string,
        bodyObj: unknown,
        whilePaused: () => Promise<void>,
      ): Promise<Response> => {
        const encoded = new TextEncoder().encode(JSON.stringify(bodyObj));
        const split = Math.floor(encoded.byteLength / 2);
        let releaseSecondChunk!: () => void;
        let firstChunkRead!: () => void;
        const firstReadPromise = new Promise<void>((resolve) => {
          firstChunkRead = resolve;
        });
        const secondChunkGate = new Promise<void>((resolve) => {
          releaseSecondChunk = resolve;
        });
        let step = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (step === 0) {
              step = 1;
              controller.enqueue(encoded.slice(0, split));
              firstChunkRead();
            } else if (step === 1) {
              step = 2;
              await secondChunkGate;
              controller.enqueue(encoded.slice(split));
              controller.close();
            }
          },
        });
        const req = new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: stream,
          duplex: "half",
        } as RequestInit);

        const responsePromise = Promise.resolve(h.app.fetch(req));
        await firstReadPromise;
        await whilePaused();
        releaseSecondChunk();
        return await responsePromise;
      };

      const countTasks = () =>
        Number(
          (h.db.prepare("SELECT COUNT(*) AS count FROM tasks").get() as { count: number }).count,
        );
      const initialTasks = countTasks();

      // 1) Revoke token mid-flight -> 401, task NOT created
      const tokRevoke = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Revoke mid-flight", scope: "agent" },
        })
      ).body;
      const revokeRes = await sendPausedStream(
        tokRevoke.plaintext,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "create_task",
            arguments: { projectId: h.p1.id, title: "Should fail 1" },
          },
        },
        async () => {
          await authedJson(h.app, h.alice.cookie, `/api/mcp/tokens/${tokRevoke.token.id}`, {
            method: "DELETE",
          });
        },
      );
      expect(revokeRes.status).toBe(401);
      expect(countTasks()).toBe(initialTasks);

      // 2) Token expires mid-flight -> 401, task NOT created
      const tokExpire = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Expire mid-flight", scope: "agent", expiresInDays: 1 },
        })
      ).body;
      const expireRes = await sendPausedStream(
        tokExpire.plaintext,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "create_task",
            arguments: { projectId: h.p1.id, title: "Should fail 2" },
          },
        },
        async () => {
          h.advanceMs(24 * 60 * 60 * 1000 + 5_000);
        },
      );
      expect(expireRes.status).toBe(401);
      expect(countTasks()).toBe(initialTasks);

      // 3) User disables write opt-in mid-flight -> -32003 write_disabled, task NOT created
      const tokOptOut = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Opt-out mid-flight", scope: "agent" },
        })
      ).body;
      const optOutRes = await sendPausedStream(
        tokOptOut.plaintext,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "create_task",
            arguments: { projectId: h.p1.id, title: "Should fail 3" },
          },
        },
        async () => {
          await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
            method: "PATCH",
            body: { writeEnabled: false },
          });
        },
      );
      expect(optOutRes.status).toBe(200);
      const optOutBody = (await optOutRes.json()) as {
        error?: { code: number; data?: { code: string } };
      };
      expect(optOutBody.error?.code).toBe(-32003);
      expect(optOutBody.error?.data?.code).toBe("write_disabled");
      expect(countTasks()).toBe(initialTasks);

      // 4) User deactivated mid-flight -> 401, task NOT created
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const deactivateRes = await sendPausedStream(
        tokOptOut.plaintext,
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "create_task",
            arguments: { projectId: h.p1.id, title: "Should fail 4" },
          },
        },
        async () => {
          h.db.prepare("UPDATE users SET state = 'disabled' WHERE id = ?").run(h.alice.id);
        },
      );
      expect(deactivateRes.status).toBe(401);
      expect(countTasks()).toBe(initialTasks);
    } finally {
      h.db.close();
    }
  });

  it("M1: suppresses background scheduled due-reminder emails for MCP-created/updated/reopened/unarchived tasks and MCP-added assignees", async () => {
    const sentEmails: NotificationEmailMessage[] = [];
    const spyMailer: Mailer = {
      enabled: true,
      send: vi.fn(async (msg: NotificationEmailMessage) => {
        sentEmails.push(msg);
      }),
    };
    const h = await setupHarness({
      mcpConfig: { writeEnabled: true },
      mailer: spyMailer,
      initialTime: "2026-06-05T12:00:00.000Z",
    });
    try {
      // Add Bob to P1 and enable due reminder emails for Bob
      const roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/roles`,
        )
      ).body.roles;
      const memberRole = roles.find((r) => r.preset === "member")!;
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/members`, {
        method: "POST",
        body: { userId: h.bob.id, roleId: memberRole.id },
      });
      await authedJson(h.app, h.bob.cookie, "/api/me/notifications/preferences", {
        method: "PATCH",
        body: { inAppDueReminder: true, emailDueReminder: true, emailAssignment: false },
      });

      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agentTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Due agent", scope: "agent" },
        })
      ).body.plaintext;

      const notifSvc = new NotificationService({ db: h.db, now: h.now, mailer: spyMailer });

      const assertMcpWriteOk = (res: Awaited<ReturnType<typeof callTool>>) => {
        expect(res.status).toBe(200);
        expect((res.json?.result as { isError?: boolean } | undefined)?.isError).toBe(false);
      };

      // 1) MCP create_task with past due date + Bob assigned
      assertMcpWriteOk(
        await callTool(h.app, agentTok, "create_task", {
          projectId: h.p1.id,
          title: "MCP created overdue",
          dueDate: "2026-06-05",
          assignees: [h.bob.id],
          responsible: h.bob.id,
        }),
      );

      // 2) Human creates task without dueDate -> MCP update_task sets past dueDate
      const humanNoDue = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Human no due", assignees: [h.bob.id] },
          },
        )
      ).body.task;
      assertMcpWriteOk(
        await callTool(h.app, agentTok, "update_task", {
          taskId: humanNoDue.id,
          dueDate: "2026-06-05",
        }),
      );

      // 3) Human creates task with past dueDate -> MCP adds Bob as assignee & responsible
      const humanPastDue = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Human past due no bob", dueDate: "2026-06-05" },
          },
        )
      ).body.task;
      assertMcpWriteOk(
        await callTool(h.app, agentTok, "update_task", {
          taskId: humanPastDue.id,
          assignees: [h.bob.id],
          responsible: h.bob.id,
        }),
      );

      // 4) Human creates & archives/completes overdue task -> MCP unarchive_task & uncomplete_task
      const humanCompleted = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: {
              title: "Human completed overdue",
              dueDate: "2026-06-05",
              assignees: [h.bob.id],
            },
          },
        )
      ).body.task;
      await authedJson(h.app, h.alice.cookie, `/api/tasks/${humanCompleted.id}/complete`, {
        method: "POST",
      });
      assertMcpWriteOk(
        await callTool(h.app, agentTok, "uncomplete_task", { taskId: humanCompleted.id }),
      );

      const humanArchived = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Human archived overdue", dueDate: "2026-06-05", assignees: [h.bob.id] },
          },
        )
      ).body.task;
      await authedJson(h.app, h.alice.cookie, `/api/tasks/${humanArchived.id}/archive`, {
        method: "POST",
      });
      assertMcpWriteOk(
        await callTool(h.app, agentTok, "unarchive_task", { taskId: humanArchived.id }),
      );

      // Run background due-reminder sweep + email flush -> MUST send 0 emails!
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);
      const pendingBeforeControl = (
        h.db
          .prepare("SELECT COUNT(*) AS count FROM notifications WHERE email_status = 'pending'")
          .get() as { count: number }
      ).count;
      expect(Number(pendingBeforeControl)).toBe(0);

      // Control: Human REST creates overdue task assigned to Bob -> MUST send email(s) to Bob
      await authedJson<{ task: TaskDto }>(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/tasks`, {
        method: "POST",
        body: { title: "Human overdue control", dueDate: "2026-06-05", assignees: [h.bob.id] },
      });
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails.length).toBeGreaterThanOrEqual(1);
      expect(sentEmails.every((m) => m.to === h.bob.email)).toBe(true);
    } finally {
      h.db.close();
    }
  });

  it("M2: rolls back task/comment/activity/Yjs snapshot atomically if audit write fails, and links activity & audit via shared operationId", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agent = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Atomic agent", scope: "agent" },
        })
      ).body;

      // Force failure on allowed audit insert
      h.db.exec(`
        CREATE TRIGGER trg_fail_mcp_audit_test
        BEFORE INSERT ON mcp_audit_events
        WHEN NEW.outcome = 'allowed'
        BEGIN
          SELECT RAISE(ABORT, 'forced_audit_failure');
        END;
      `);

      const tasksBefore = Number(
        (h.db.prepare("SELECT COUNT(*) AS count FROM tasks").get() as { count: number }).count,
      );
      const commentsBefore = Number(
        (h.db.prepare("SELECT COUNT(*) AS count FROM comments").get() as { count: number }).count,
      );
      const activityBefore = Number(
        (h.db.prepare("SELECT COUNT(*) AS count FROM activity_events").get() as { count: number })
          .count,
      );

      // create_task, update_task, add_comment must all fail cleanly (isError: true) & roll back 100%
      const failCreate = await callTool(h.app, agent.plaintext, "create_task", {
        projectId: h.p1.id,
        title: "Must roll back",
      });
      expect(failCreate.status).toBe(200);
      expect(failCreate.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "internal_error" },
        }),
      );

      const failUpdate = await callTool(h.app, agent.plaintext, "update_task", {
        taskId: h.t1.id,
        title: "Must not persist",
      });
      expect(failUpdate.status).toBe(200);
      expect(failUpdate.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "internal_error" },
        }),
      );

      const failComment = await callTool(h.app, agent.plaintext, "add_comment", {
        taskId: h.t1.id,
        body: "Comment must roll back",
      });
      expect(failComment.status).toBe(200);
      expect(failComment.json?.result).toEqual(
        expect.objectContaining({
          isError: true,
          structuredContent: { error: "internal_error" },
        }),
      );

      expect(
        Number(
          (h.db.prepare("SELECT COUNT(*) AS count FROM tasks").get() as { count: number }).count,
        ),
      ).toBe(tasksBefore);
      expect(
        Number(
          (h.db.prepare("SELECT COUNT(*) AS count FROM comments").get() as { count: number }).count,
        ),
      ).toBe(commentsBefore);
      expect(
        Number(
          (h.db.prepare("SELECT COUNT(*) AS count FROM activity_events").get() as { count: number })
            .count,
        ),
      ).toBe(activityBefore);
      const t1Row = h.db.prepare("SELECT title FROM tasks WHERE id = ?").get(h.t1.id) as {
        title: string;
      };
      expect(t1Row.title).toBe("Ship MCP endpoint");

      // Drop trigger and retry -> clean atomic commit with matching operationId, source='mcp', mcp_token_id
      h.db.exec("DROP TRIGGER trg_fail_mcp_audit_test;");

      const okCreate = await callTool(h.app, agent.plaintext, "create_task", {
        projectId: h.p1.id,
        title: "Atomic task",
      });
      expect(okCreate.status).toBe(200);
      const okContent = (
        okCreate.json?.result as {
          structuredContent: { task: TaskDto; attribution: { operationId: string } };
        }
      ).structuredContent;
      const opId = okContent.attribution.operationId;
      expect(opId.length).toBeGreaterThan(0);

      const actRow = h.db
        .prepare(
          "SELECT source, operation_id, mcp_token_id FROM activity_events WHERE task_id = ? AND type = 'task_created'",
        )
        .get(okContent.task.id) as {
        source: string;
        operation_id: string;
        mcp_token_id: string;
      };
      expect(actRow).toEqual({
        source: "mcp",
        operation_id: opId,
        mcp_token_id: agent.token.id,
      });

      const auditRow = h.db
        .prepare(
          "SELECT action, outcome, operation_id, target_id FROM mcp_audit_events WHERE operation_id = ?",
        )
        .get(opId) as {
        action: string;
        outcome: string;
        operation_id: string;
        target_id: string;
      };
      expect(auditRow).toEqual({
        action: "tool:create_task",
        outcome: "allowed",
        operation_id: opId,
        target_id: okContent.task.id,
      });

      // Verify plaintext secret never leaked into activity or audit
      expect(JSON.stringify(actRow)).not.toContain(agent.plaintext);
      expect(JSON.stringify(auditRow)).not.toContain(agent.plaintext);
    } finally {
      h.db.close();
    }
  });

  it("M3: never writes untrusted JSON-RPC method names or personal IDs into mcp_audit_events on 429 or unknown methods", async () => {
    const h = await setupHarness({
      mcpConfig: { rateLimitWindowMs: 60_000, rateLimitMaxRequests: 1 },
    });
    try {
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Audit sanitize", scope: "read" },
        })
      ).body;

      // Consume the single allowed request
      const first = await mcpRpc(h.app, tok.plaintext, { jsonrpc: "2.0", id: 1, method: "ping" });
      expect(first.status).toBe(200);

      // Next requests hit 429 with untrusted method names containing sensitive personal workspace ID
      const r1 = await mcpRpc(h.app, tok.plaintext, {
        jsonrpc: "2.0",
        id: 2,
        method: h.alice.personalWorkspaceId,
      });
      expect(r1.status).toBe(429);

      const r2 = await mcpRpc(h.app, tok.plaintext, {
        jsonrpc: "2.0",
        id: 3,
        method: "evil/custom-secret-method",
      });
      expect(r2.status).toBe(429);

      const allAudit = h.db
        .prepare(
          "SELECT action, outcome, workspace_id, project_id, target_id FROM mcp_audit_events",
        )
        .all() as {
        action: string;
        outcome: string;
        workspace_id: string | null;
        project_id: string | null;
        target_id: string | null;
      }[];
      const serialized = JSON.stringify(allAudit);
      expect(serialized).not.toContain(h.alice.personalWorkspaceId);
      expect(serialized).not.toContain("evil/custom-secret-method");
      const rateLimited = allAudit.filter((row) => row.outcome === "rate_limited");
      expect(rateLimited.length).toBeGreaterThanOrEqual(2);
      expect(rateLimited.every((row) => row.action === "rpc:unknown")).toBe(true);
    } finally {
      h.db.close();
    }
  });

  it("M4: enforces cookie-only auth on all 6 /api/mcp/* management endpoints and sets Cache-Control: no-store", async () => {
    const h = await setupHarness();
    try {
      const aliceSessionToken = h.alice.cookie.replace(/^kanset_session=/, "");
      const bobSessionToken = h.bob.cookie.replace(/^kanset_session=/, "");

      const aliceTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Alice tok" },
        })
      ).body;
      const bobTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.bob.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Bob tok" },
        })
      ).body;

      // Verify Cache-Control: no-store on POST /api/mcp/tokens and GET /api/mcp/settings
      const createResp = await authedJson<CreateMcpTokenResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { label: "NoStore check" } },
      );
      expect(createResp.response.headers.get("cache-control")).toBe("no-store");
      const settingsResp = await authedJson<McpSettingsResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/settings",
      );
      expect(settingsResp.response.headers.get("cache-control")).toBe("no-store");

      const endpoints: { method: string; path: string; body?: unknown }[] = [
        { method: "GET", path: "/api/mcp/settings" },
        { method: "PATCH", path: "/api/mcp/settings", body: { writeEnabled: true } },
        { method: "GET", path: "/api/mcp/tokens" },
        { method: "POST", path: "/api/mcp/tokens", body: { label: "From bearer" } },
        { method: "DELETE", path: `/api/mcp/tokens/${aliceTok.token.id}` },
        { method: "GET", path: "/api/mcp/audit" },
      ];

      for (const ep of endpoints) {
        // 1) Valid session Bearer without cookie -> 401
        const rSessionBearer = await h.app.request(ep.path, {
          method: ep.method,
          headers: {
            authorization: `Bearer ${aliceSessionToken}`,
            ...(ep.body ? { "content-type": "application/json" } : {}),
          },
          ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
        });
        expect(rSessionBearer.status).toBe(401);

        // 2) Valid MCP Bearer without cookie -> 401
        const rMcpBearer = await h.app.request(ep.path, {
          method: ep.method,
          headers: {
            authorization: `Bearer ${aliceTok.plaintext}`,
            ...(ep.body ? { "content-type": "application/json" } : {}),
          },
          ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
        });
        expect(rMcpBearer.status).toBe(401);

        // 3) Invalid cookie + valid session Bearer -> 401 (never falls back to Bearer!)
        const rBadCookie = await h.app.request(ep.path, {
          method: ep.method,
          headers: {
            cookie: "kanset_session=invalid_session_cookie_value",
            authorization: `Bearer ${aliceSessionToken}`,
            ...(ep.body ? { "content-type": "application/json" } : {}),
          },
          ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
        });
        expect(rBadCookie.status).toBe(401);
      }

      // 4) Alice cookie + Bob's session Bearer -> authenticates strictly as Alice, never Bob
      const mixedTokens = await h.app.request("/api/mcp/tokens", {
        method: "GET",
        headers: {
          cookie: h.alice.cookie,
          authorization: `Bearer ${bobSessionToken}`,
        },
      });
      expect(mixedTokens.status).toBe(200);
      const mixedBody = (await mixedTokens.json()) as McpTokenListResponse;
      expect(mixedBody.tokens.some((t) => t.id === bobTok.token.id)).toBe(false);
      expect(mixedBody.tokens.some((t) => t.id === aliceTok.token.id)).toBe(true);
    } finally {
      h.db.close();
    }
  });

  it("M5: rejects unknown keys on token creation/settings and fails closed on corrupted stored scope JSON", async () => {
    const h = await setupHarness();
    try {
      // Unknown keys like singular projectId / workspaceId must be rejected (400)
      const typoProject = await authedJson<{ error: string }>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { label: "Typo", projectId: h.p1.id } },
      );
      expect(typoProject.status).toBe(400);
      expect(typoProject.body.error).toBe("invalid_input");

      const typoWorkspace = await authedJson<{ error: string }>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { workspaceId: h.wsA.id } },
      );
      expect(typoWorkspace.status).toBe(400);
      expect(typoWorkspace.body.error).toBe("invalid_input");

      const typoSettings = await authedJson<{ error: string }>(
        h.app,
        h.alice.cookie,
        "/api/mcp/settings",
        { method: "PATCH", body: { writeEnabled: true, extraFlag: true } },
      );
      expect(typoSettings.status).toBe(400);
      expect(typoSettings.body.error).toBe("invalid_input");

      // Create valid token, then bypass DB triggers to simulate corrupted JSON -> must fail closed (401)
      const valid = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Corruptible", projectIds: [h.p1.id] },
        })
      ).body;

      h.db.exec("DROP TRIGGER trg_mcp_tokens_validate_update;");
      h.db.prepare("UPDATE mcp_tokens SET workspace_ids = '{}' WHERE id = ?").run(valid.token.id);
      const corruptWsRes = await callTool(h.app, valid.plaintext, "list_projects");
      expect(corruptWsRes.status).toBe(401);

      h.db
        .prepare(
          "UPDATE mcp_tokens SET workspace_ids = NULL, project_ids = 'not-json' WHERE id = ?",
        )
        .run(valid.token.id);
      const corruptProjRes = await callTool(h.app, valid.plaintext, "list_projects");
      expect(corruptProjRes.status).toBe(401);
    } finally {
      h.db.close();
    }
  });

  it("M6: enforces streaming body size limit (without Content-Length), body timeout (408), and keeps last_used_at unchanged on rejected requests", async () => {
    const h = await setupHarness({
      mcpConfig: {
        bodyReadTimeoutMs: 80,
        rateLimitWindowMs: 60_000,
        rateLimitMaxRequests: 5,
      },
    });
    try {
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Stream guard" },
        })
      ).body;

      const getLastUsed = () =>
        (
          h.db.prepare("SELECT last_used_at FROM mcp_tokens WHERE id = ?").get(tok.token.id) as {
            last_used_at: string | null;
          }
        ).last_used_at;

      // 1) Chunked stream WITHOUT Content-Length exceeding 1 MiB -> aborts early with 413, last_used_at untouched
      let chunksPulled = 0;
      const oversizedStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksPulled += 1;
          if (chunksPulled <= 100) {
            controller.enqueue(new Uint8Array(64 * 1024).fill(97));
          } else {
            controller.close();
          }
        },
      });
      const oversizeRes = await h.app.fetch(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tok.plaintext}`,
          },
          body: oversizedStream,
          duplex: "half",
        } as RequestInit),
      );
      expect(oversizeRes.status).toBe(413);
      expect(chunksPulled).toBeLessThan(25);
      expect(getLastUsed()).toBeNull();

      // 2) Stalled stream triggers 408 request_timeout, last_used_at still null
      const stalledStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0",'));
          // Never closes -> hits bodyReadTimeoutMs (80ms)
        },
      });
      const timeoutRes = await h.app.fetch(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tok.plaintext}`,
          },
          body: stalledStream,
          duplex: "half",
        } as RequestInit),
      );
      expect(timeoutRes.status).toBe(408);
      expect(getLastUsed()).toBeNull();

      // 3) Rejected Origin -> 403, last_used_at still null
      const badOriginRes = await h.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tok.plaintext}`,
          origin: "https://evil.example",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(badOriginRes.status).toBe(403);
      expect(getLastUsed()).toBeNull();

      // 4) Exact 1 MiB valid JSON payload succeeds (200) & updates last_used_at; 1 MiB + 1 fails (413)
      const baseJson = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
      const exactPad = " ".repeat(MCP_BODY_MAX_BYTES - Buffer.byteLength(baseJson, "utf8"));
      const exactBody = `${baseJson}${exactPad}`;
      expect(Buffer.byteLength(exactBody, "utf8")).toBe(MCP_BODY_MAX_BYTES);

      h.advanceMs(2_000);
      const exactOk = await mcpRpc(h.app, tok.plaintext, null, exactBody);
      expect(exactOk.status).toBe(200);
      const usedAfterOk = getLastUsed();
      expect(usedAfterOk).toBe("2026-06-01T10:00:02.000Z");

      h.advanceMs(2_000);
      const overByOne = await mcpRpc(h.app, tok.plaintext, null, `${exactBody} `);
      expect(overByOne.status).toBe(413);
      expect(getLastUsed()).toBe(usedAfterOk);

      // Consume 2nd allowed request, then 3rd hits 429 -> last_used_at must NOT advance on 429
      h.advanceMs(2_000);
      expect(
        (await mcpRpc(h.app, tok.plaintext, { jsonrpc: "2.0", id: 2, method: "ping" })).status,
      ).toBe(200);
      const usedAfterSecond = getLastUsed();
      h.advanceMs(5_000);
      const rateLimited = await mcpRpc(h.app, tok.plaintext, {
        jsonrpc: "2.0",
        id: 3,
        method: "ping",
      });
      expect(rateLimited.status).toBe(429);
      expect(getLastUsed()).toBe(usedAfterSecond);
    } finally {
      h.db.close();
    }
  });

  it("M7: complies with MCP 2025-03-26 Origin checks, JSON-RPC batching, strict RequestId, initialize params, and notification semantics", async () => {
    const h = await setupHarness({
      mcpConfig: {
        allowedOrigins: ["https://trusted-mcp.example"],
        rateLimitWindowMs: 60_000,
        rateLimitMaxRequests: 25,
      },
    });
    try {
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Protocol 2025-03-26" },
        })
      ).body.plaintext;

      // 1) Origin validation
      const evilOrigin = await h.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tok}`,
          origin: "https://evil.example",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(evilOrigin.status).toBe(403);

      const allowedOrigin = await h.app.request("/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tok}`,
          origin: "https://trusted-mcp.example",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(allowedOrigin.status).toBe(200);

      const sameOrigin = await h.app.request("http://localhost/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tok}`,
          origin: "http://localhost",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(sameOrigin.status).toBe(200);

      // 2) Strict RequestId: reject null and fractional 0.1
      const nullId = await mcpRpc(h.app, tok, { jsonrpc: "2.0", id: null, method: "ping" });
      expect(nullId.status).toBe(400);
      expect((nullId.json?.error as { code: number }).code).toBe(-32600);

      const floatId = await mcpRpc(h.app, tok, { jsonrpc: "2.0", id: 0.1, method: "ping" });
      expect(floatId.status).toBe(400);
      expect((floatId.json?.error as { code: number }).code).toBe(-32600);

      // 3) initialize requires protocolVersion, capabilities, clientInfo.{name,version}
      const initMissingParams = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
      });
      expect(initMissingParams.status).toBe(200);
      expect((initMissingParams.json?.error as { code: number }).code).toBe(-32602);

      const initMissingClient = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        id: 11,
        method: "initialize",
        params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {} },
      });
      expect((initMissingClient.json?.error as { code: number }).code).toBe(-32602);

      // 4) Notification with invalid params still returns 202 with empty body (no JSON-RPC error)
      const badNotif = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
        params: "not-an-object",
      });
      expect(badNotif.status).toBe(202);
      expect(badNotif.text).toBe("");

      // 5) JSON-RPC batch rules
      // Batched initialize -> 400 -32600
      const batchInit = await mcpRpc(h.app, tok, [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "c", version: "1" },
          },
        },
      ]);
      expect(batchInit.status).toBe(400);
      expect((batchInit.json?.error as { code: number }).code).toBe(-32600);

      // Oversized batch (> MCP_BATCH_MAX_SIZE) -> 400 -32600
      const oversizedBatch = Array.from({ length: MCP_BATCH_MAX_SIZE + 1 }, (_, i) => ({
        jsonrpc: "2.0",
        id: i + 1,
        method: "ping",
      }));
      const tooBigBatch = await mcpRpc(h.app, tok, oversizedBatch);
      expect(tooBigBatch.status).toBe(400);
      expect((tooBigBatch.json?.error as { code: number }).code).toBe(-32600);

      // Notification-only batch -> 202 empty body
      const notifBatch = await mcpRpc(h.app, tok, [
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", method: "notifications/cancelled" },
      ]);
      expect(notifBatch.status).toBe(202);
      expect(notifBatch.text).toBe("");

      // Mixed batch (request + notification + request) -> 200 array with 2 responses
      const mixedBatch = await mcpRpc(h.app, tok, [
        { jsonrpc: "2.0", id: "a", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "b", method: "tools/list" },
      ]);
      expect(mixedBatch.status).toBe(200);
      const batchArr = mixedBatch.json as unknown as { id: string; result?: unknown }[];
      expect(Array.isArray(batchArr)).toBe(true);
      expect(batchArr).toHaveLength(2);
      expect(batchArr[0]?.id).toBe("a");
      expect(batchArr[1]?.id).toBe("b");

      // 6) Minimal independent MCP 2025-03-26 client contract handshake flow
      const initOk = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        id: "init-1",
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "minimal-mcp-client", version: "0.1.0" },
        },
      });
      expect(initOk.status).toBe(200);
      expect((initOk.json?.result as { protocolVersion: string }).protocolVersion).toBe(
        MCP_PROTOCOL_VERSION,
      );
      const initializedNotif = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      });
      expect(initializedNotif.status).toBe(202);

      const listed = await mcpRpc(h.app, tok, {
        jsonrpc: "2.0",
        id: "list-1",
        method: "tools/list",
      });
      expect(listed.status).toBe(200);
      expect(
        ((listed.json?.result as { tools: { name: string }[] }).tools ?? []).length,
      ).toBeGreaterThanOrEqual(7);

      const called = await callTool(h.app, tok, "list_workspaces", {}, "call-1");
      expect(called.status).toBe(200);
      expect((called.json?.result as { isError: boolean }).isError).toBe(false);

      // 7) Batch exceeding remaining per-item request quota -> 429 + Retry-After
      const hugeQuotaBatch = Array.from({ length: 18 }, (_, i) => ({
        jsonrpc: "2.0",
        id: i + 100,
        method: "ping",
      }));
      const quotaBlocked = await mcpRpc(h.app, tok, hugeQuotaBatch);
      expect(quotaBlocked.status).toBe(429);
      expect(Number(quotaBlocked.response.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    } finally {
      h.db.close();
    }
  });

  it("B2a: v16->v18->v19 upgrade does not attribute transferred P1 comments to P2 for a P2-only read token (writeEnabled=false)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanset-mcp-b2a-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "b2a.db"));
    try {
      // 1) Start on v16, create user, workspace, P1, P2, task, 2 P1 comments (1 provable + 1 unproven),
      //    transfer task P1 -> P2, and add a P2 comment.
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 16),
      );
      const createdAt = "2026-05-01T10:00:00.000Z";
      db.prepare(
        "INSERT INTO users (id, email, password_hash, display_name, created_at) " +
          "VALUES ('u-alice', 'alice@example.com', 'hash', 'Alice', ?)",
      ).run(createdAt);
      db.prepare(
        "INSERT INTO workspaces (id, name, kind, owner_id, created_at) " +
          "VALUES ('ws-team', 'Team', 'team', 'u-alice', ?)",
      ).run(createdAt);
      db.prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
          "VALUES ('ws-team', 'u-alice', 'owner', ?)",
      ).run(createdAt);
      db.prepare(
        "INSERT INTO projects (id, workspace_id, name, prefix, created_at) " +
          "VALUES ('proj-1', 'ws-team', 'Project One', 'ONE', ?)",
      ).run(createdAt);
      db.prepare(
        "INSERT INTO projects (id, workspace_id, name, prefix, created_at) " +
          "VALUES ('proj-2', 'ws-team', 'Project Two', 'TWO', ?)",
      ).run(createdAt);
      db.prepare(
        "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by, created_at, updated_at) " +
          "VALUES ('task-moved', 'ws-team', 'proj-2', 'TWO-1', 'Transferred task', 'u-alice', ?, ?)",
      ).run(createdAt, createdAt);

      // P1 comment 1 (provable via comment_created)
      db.prepare(
        "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
          "VALUES ('c-p1-a', 'task-moved', 'u-alice', 'TOP-SECRET-P1-ALPHA', '[]', '2026-05-01T10:01:00.000Z', NULL)",
      ).run();
      db.prepare(
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-c-p1-a', 'ws-team', 'proj-1', 'task-moved', 'task-moved', 'u-alice', 'comment_created', ?, '2026-05-01T10:01:00.000Z')",
      ).run(
        JSON.stringify({
          body: { from: null, to: "TOP-SECRET-P1-ALPHA" },
          mentions: { from: [], to: [] },
        }),
      );

      // P1 comment 2 (no comment_created event -> origin cannot be proven -> must become NULL)
      db.prepare(
        "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
          "VALUES ('c-p1-b', 'task-moved', 'u-alice', 'TOP-SECRET-P1-BETA', '[]', '2026-05-01T10:02:00.000Z', NULL)",
      ).run();

      // Transfer event P1 -> P2
      db.prepare(
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-move', 'ws-team', 'proj-2', 'task-moved', 'task-moved', 'u-alice', 'task_updated', ?, '2026-05-01T10:03:00.000Z')",
      ).run(JSON.stringify({ projectId: { from: "proj-1", to: "proj-2" } }));

      // Legacy comment_deleted in P2 on a transferred task (v16 has no source_project_id -> must become NULL & redacted)
      db.prepare(
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-legacy-del', 'ws-team', 'proj-2', 'task-moved', 'task-moved', 'u-alice', 'comment_deleted', ?, '2026-05-01T10:03:30.000Z')",
      ).run(JSON.stringify({ body: { from: "LEGACY-P1-DELETED-SECRET", to: null } }));

      // P2 comment (provable in P2)
      db.prepare(
        "INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) " +
          "VALUES ('c-p2', 'task-moved', 'u-alice', 'PUBLIC-P2-NOTE', '[]', '2026-05-01T10:04:00.000Z', NULL)",
      ).run();
      db.prepare(
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) " +
          "VALUES ('ev-c-p2', 'ws-team', 'proj-2', 'task-moved', 'task-moved', 'u-alice', 'comment_created', ?, '2026-05-01T10:04:00.000Z')",
      ).run(
        JSON.stringify({
          body: { from: null, to: "PUBLIC-P2-NOTE" },
          mentions: { from: [], to: [] },
        }),
      );

      // 2) Upgrade to v18 first (confirming v18 misattributed P1 comments to proj-2), then upgrade to v19.
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 18),
      );
      expect(
        (
          db.prepare("SELECT project_id FROM comments WHERE id = 'c-p1-a'").get() as {
            project_id: string | null;
          }
        ).project_id,
      ).toBe("proj-2");

      runMigrations(db, migrations);

      const app = createApp({
        db,
        wallpapersDir: join(dir, "wallpapers"),
        mcpConfig: { writeEnabled: false },
      });

      // Mint a P2-only read token and a P1+P2 read token directly in mcp_tokens
      const p2Plain = `${MCP_TOKEN_PREFIX}b2a_p2_only_token_0123456789abcdef`;
      const bothPlain = `${MCP_TOKEN_PREFIX}b2a_both_token_0123456789abcdef01`;
      db.prepare(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids, metadata, created_at) " +
          "VALUES ('tok-p2', 'u-alice', 'P2 read', ?, 'read', '[\"proj-2\"]', '{}', ?)",
      ).run(hashToken(p2Plain), createdAt);
      db.prepare(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids, metadata, created_at) " +
          "VALUES ('tok-both', 'u-alice', 'P1+P2 read', ?, 'read', '[\"proj-1\",\"proj-2\"]', '{}', ?)",
      ).run(hashToken(bothPlain), createdAt);

      // P2-only read token gets task + ONLY P2 comment (neither P1 comment nor legacy deleted secret leaks)
      const p2Res = await callTool(app, p2Plain, "get_task", {
        taskId: "task-moved",
        includeComments: true,
        includeActivity: true,
      });
      expect(p2Res.status).toBe(200);
      const p2Result = p2Res.json?.result as {
        isError: boolean;
        structuredContent: {
          task: TaskDto;
          comments: CommentDto[];
          activity: ActivityEventDto[];
        };
      };
      expect(p2Result.isError).toBe(false);
      expect(p2Result.structuredContent.task.id).toBe("task-moved");
      expect(p2Result.structuredContent.task.projectId).toBe("proj-2");
      expect(p2Result.structuredContent.comments.map((c) => c.body)).toEqual(["PUBLIC-P2-NOTE"]);
      const legacyDelEv = p2Result.structuredContent.activity.find(
        (ev) => ev.type === "comment_deleted",
      );
      expect(legacyDelEv?.changes.body).toEqual({ from: null, to: null });
      const p2Serialized = JSON.stringify(p2Result);
      expect(p2Serialized).not.toContain("TOP-SECRET-P1-ALPHA");
      expect(p2Serialized).not.toContain("TOP-SECRET-P1-BETA");
      expect(p2Serialized).not.toContain("LEGACY-P1-DELETED-SECRET");

      // P1+P2 read token sees proven P1 comment + P2 comment, while unproven NULL comment stays excluded
      const bothRes = await callTool(app, bothPlain, "get_task", {
        taskId: "task-moved",
        includeComments: true,
      });
      expect(bothRes.status).toBe(200);
      const bothResult = bothRes.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto; comments: CommentDto[] };
      };
      expect(bothResult.isError).toBe(false);
      expect(bothResult.structuredContent.comments.map((c) => c.body)).toEqual([
        "TOP-SECRET-P1-ALPHA",
        "PUBLIC-P2-NOTE",
      ]);
      expect(JSON.stringify(bothResult)).not.toContain("TOP-SECRET-P1-BETA");
    } finally {
      db.close();
    }
  });

  it("B2b: redacts prior P1 text and mentions on comment_updated and comment_deleted in P2 for P2-only read tokens", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: false } });
    try {
      const task = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Comment leak check" },
          },
        )
      ).body.task;

      // Create two comments in P1
      const c1 = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          {
            method: "POST",
            body: { body: "SECRET-P1-BEFORE-EDIT", mentions: [h.bob.id] },
          },
        )
      ).body.comment;
      const c2 = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          {
            method: "POST",
            body: { body: "SECRET-P1-BEFORE-DELETE", mentions: [h.bob.id] },
          },
        )
      ).body.comment;

      // Transfer task P1 -> P2 via REST transfer rule
      const p1Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/columns`,
        )
      ).body.columns;
      const p2Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/columns`,
        )
      ).body.columns;
      const triggerCol = p1Cols[1]!;
      const targetCol = p2Cols[0]!;
      const ruleRes = await authedJson(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p1.id}/automations/transfer-rules`,
        {
          method: "POST",
          body: {
            sourceColumnIds: [triggerCol.id],
            targetProjectId: h.p2.id,
            targetColumnId: targetCol.id,
          },
        },
      );
      expect(ruleRes.status).toBe(201);
      const movedRes = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: triggerCol.id } },
      );
      expect(movedRes.status).toBe(200);
      expect(movedRes.body.task.projectId).toBe(h.p2.id);

      // In P2: edit c1, delete c2, and add a P2-origin comment c3
      const editRes = await authedJson<{ comment: CommentDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}/comments/${c1.id}`,
        { method: "PATCH", body: { body: "P2-EDITED-BODY", mentions: [] } },
      );
      expect(editRes.status).toBe(200);
      const delRes = await authedJson(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}/comments/${c2.id}`,
        { method: "DELETE" },
      );
      expect(delRes.status).toBe(200);
      const c3Res = await authedJson<{ comment: CommentDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}/comments`,
        { method: "POST", body: { body: "P2-NATIVE-COMMENT" } },
      );
      expect(c3Res.status).toBe(201);

      const p2Token = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P2 read only", scope: "read", projectIds: [h.p2.id] },
        })
      ).body.plaintext;
      const bothToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P1+P2 read", scope: "read", projectIds: [h.p1.id, h.p2.id] },
        })
      ).body.plaintext;

      // P2-only token: gets P2 events & P2-native comment, but ZERO prior P1 text/mentions
      const p2Get = await callTool(h.app, p2Token, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: true,
      });
      expect(p2Get.status).toBe(200);
      const p2Payload = p2Get.json?.result as {
        isError: boolean;
        structuredContent: {
          task: TaskDto;
          comments: CommentDto[];
          activity: ActivityEventDto[];
        };
      };
      expect(p2Payload.isError).toBe(false);
      expect(p2Payload.structuredContent.task.projectId).toBe(h.p2.id);
      expect(p2Payload.structuredContent.comments.map((c) => c.body)).toEqual([
        "P2-NATIVE-COMMENT",
      ]);

      const updatedEvent = p2Payload.structuredContent.activity.find(
        (ev) => ev.type === "comment_updated",
      );
      const deletedEvent = p2Payload.structuredContent.activity.find(
        (ev) => ev.type === "comment_deleted",
      );
      expect(updatedEvent).toBeDefined();
      expect(updatedEvent?.changes.body).toEqual({ from: null, to: "P2-EDITED-BODY" });
      expect(updatedEvent?.changes.mentions).toEqual({ from: [], to: [] });
      expect(deletedEvent).toBeDefined();
      expect(deletedEvent?.changes.body).toEqual({ from: null, to: null });

      const p2Raw = JSON.stringify(p2Payload);
      expect(p2Raw).not.toContain("SECRET-P1-BEFORE-EDIT");
      expect(p2Raw).not.toContain("SECRET-P1-BEFORE-DELETE");
      expect(p2Raw).not.toContain(h.bob.id);

      // P1+P2 token: sees both original P1 history values when authorized for P1
      const bothGet = await callTool(h.app, bothToken, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: true,
      });
      expect(bothGet.status).toBe(200);
      const bothPayload = bothGet.json?.result as {
        isError: boolean;
        structuredContent: {
          comments: CommentDto[];
          activity: ActivityEventDto[];
        };
      };
      expect(bothPayload.isError).toBe(false);
      expect(bothPayload.structuredContent.comments.map((c) => c.body)).toEqual([
        "P2-EDITED-BODY",
        "P2-NATIVE-COMMENT",
      ]);
      const bothUpdated = bothPayload.structuredContent.activity.find(
        (ev) => ev.type === "comment_updated",
      );
      const bothDeleted = bothPayload.structuredContent.activity.find(
        (ev) => ev.type === "comment_deleted",
      );
      expect(bothUpdated?.changes.body).toEqual({
        from: "SECRET-P1-BEFORE-EDIT",
        to: "P2-EDITED-BODY",
      });
      expect(bothDeleted?.changes.body).toEqual({
        from: "SECRET-P1-BEFORE-DELETE",
        to: null,
      });
    } finally {
      h.db.close();
    }
  });

  it("M1: preserves MCP assignee/responsible/due origin across live Yjs sync, rebuildDocument, full wipe rebuildAll, and suppresses emails for unknown legacy origin", async () => {
    const sentEmails: NotificationEmailMessage[] = [];
    const spyMailer: Mailer = {
      enabled: true,
      send: vi.fn(async (msg: NotificationEmailMessage) => {
        sentEmails.push(msg);
      }),
    };
    const h = await setupHarness({
      mcpConfig: { writeEnabled: true },
      mailer: spyMailer,
      initialTime: "2026-06-01T10:00:00.000Z",
    });
    try {
      // Grant Bob membership on P1 and enable Bob's due reminder email preferences
      const roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/roles`,
        )
      ).body.roles;
      const memberRole = roles.find((r) => r.preset === "member")!;
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/members`, {
        method: "POST",
        body: { userId: h.bob.id, roleId: memberRole.id },
      });
      const prefRes = await authedJson(h.app, h.bob.cookie, "/api/me/notifications/preferences", {
        method: "PATCH",
        body: { emailDueReminder: true, inAppDueReminder: true, emailAssignment: false },
      });
      expect(prefRes.status).toBe(200);

      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agentTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "M1 Rebuild Agent", scope: "agent", projectIds: [h.p1.id] },
        })
      ).body.plaintext;

      const notifSvc = new NotificationService({ db: h.db, now: h.now, mailer: spyMailer });

      // Human creates an already-due task without assignees or responsible
      const task = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Overdue Task", dueDate: "2026-06-01", dueTime: "09:00" },
          },
        )
      ).body.task;

      // MCP assigns Bob & sets Bob responsible (explicitly assert success!)
      const assignRes = await callTool(h.app, agentTok, "update_task", {
        taskId: task.id,
        assignees: [h.bob.id],
        responsible: h.bob.id,
      });
      expect(assignRes.status).toBe(200);
      const assignPayload = assignRes.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(assignPayload.isError).toBe(false);
      expect(assignPayload.structuredContent.task.assignees).toEqual([h.bob.id]);
      expect(assignPayload.structuredContent.task.responsible).toBe(h.bob.id);

      // Decode Yjs snapshot directly and inspect contents + serverOrigin metadata
      const yjsRow = h.db
        .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
        .get(`task:${task.id}`) as { state: Uint8Array } | undefined;
      expect(yjsRow).toBeDefined();
      const decodedDoc = new Y.Doc();
      Y.applyUpdate(decodedDoc, yjsRow!.state);
      expect(decodedDoc.getMap("fields").get("title")).toBe("Overdue Task");
      expect(decodedDoc.getArray("assignees").toArray()).toEqual([h.bob.id]);
      const originMap = decodedDoc.getMap("serverOrigin");
      expect(originMap.get("dueEmailOrigin")).toBe("user");
      expect(originMap.get("responsibleOrigin")).toBe("mcp");
      expect(originMap.get("assigneeOrigins")).toEqual({ [h.bob.id]: "mcp" });
      decodedDoc.destroy();

      // Scheduled sweep before rebuild -> 0 emails sent
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);

      // 0) Live Yjs sync (e.g. human edits title over WS) preserves MCP assignee & responsible origin
      const materializer = new SyncMaterializer({
        db: h.db,
        now: () => new Date("2026-06-01T10:05:00.000Z"),
      });
      const liveDoc = new Y.Doc();
      Y.applyUpdate(liveDoc, yjsRow!.state);
      liveDoc.transact(() => {
        liveDoc.getMap("fields").set("title", "Overdue Task Edited Live");
      });
      const liveResult = materializer.materializeDocument(`task:${task.id}`, liveDoc);
      liveDoc.destroy();
      expect(liveResult.applied).toBe(true);
      const assigneeAfterLive = h.db
        .prepare(
          "SELECT origin, origin_known FROM task_assignees WHERE task_id = ? AND user_id = ?",
        )
        .get(task.id, h.bob.id) as { origin: string; origin_known: number };
      expect(assigneeAfterLive).toEqual({ origin: "mcp", origin_known: 1 });
      const titleAfterLive = h.db
        .prepare(
          "SELECT title, responsible_origin, responsible_origin_known FROM tasks WHERE id = ?",
        )
        .get(task.id) as {
        title: string;
        responsible_origin: string;
        responsible_origin_known: number;
      };
      expect(titleAfterLive).toEqual({
        title: "Overdue Task Edited Live",
        responsible_origin: "mcp",
        responsible_origin_known: 1,
      });

      // 1) In-place rebuildDocument preserves MCP origin -> still 0 emails even after clearing dedupe rows
      const rebuilt = materializer.rebuildDocument(`task:${task.id}`);
      expect(rebuilt.applied).toBe(true);
      const assigneeAfterRebuildDoc = h.db
        .prepare(
          "SELECT origin, origin_known FROM task_assignees WHERE task_id = ? AND user_id = ?",
        )
        .get(task.id, h.bob.id) as { origin: string; origin_known: number };
      expect(assigneeAfterRebuildDoc).toEqual({ origin: "mcp", origin_known: 1 });

      h.db.prepare("DELETE FROM notifications WHERE task_id = ?").run(task.id);
      h.advanceMs(5 * 60_000);
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);

      // 2) Full read-model wipe + rebuildAll from Yjs snapshots -> restores MCP origin -> 0 emails!
      h.db.prepare("DELETE FROM task_assignees WHERE task_id = ?").run(task.id);
      h.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
      const rebuildAllResult = materializer.rebuildAll();
      expect(rebuildAllResult.applied).toBeGreaterThanOrEqual(1);

      const assigneeAfterWipe = h.db
        .prepare(
          "SELECT origin, origin_known FROM task_assignees WHERE task_id = ? AND user_id = ?",
        )
        .get(task.id, h.bob.id) as { origin: string; origin_known: number };
      expect(assigneeAfterWipe).toEqual({ origin: "mcp", origin_known: 1 });
      const taskAfterWipe = h.db
        .prepare(
          "SELECT due_email_origin, due_email_origin_known, responsible_origin, responsible_origin_known " +
            "FROM tasks WHERE id = ?",
        )
        .get(task.id) as {
        due_email_origin: string;
        due_email_origin_known: number;
        responsible_origin: string;
        responsible_origin_known: number;
      };
      expect(taskAfterWipe).toEqual({
        due_email_origin: "user",
        due_email_origin_known: 1,
        responsible_origin: "mcp",
        responsible_origin_known: 1,
      });

      h.db.prepare("DELETE FROM notifications WHERE task_id = ?").run(task.id);
      h.advanceMs(5 * 60_000);
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);

      // v19 could persist a correct value with an incorrect user origin in Yjs.
      const oldSnapshot = h.db
        .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
        .get(`task:${task.id}`) as { state: Uint8Array };
      const oldDoc = new Y.Doc();
      Y.applyUpdate(oldDoc, oldSnapshot.state);
      const oldOrigin = oldDoc.getMap("serverOrigin");
      oldOrigin.delete("notificationOriginsVersion");
      oldOrigin.set("dueEmailOrigin", "user");
      oldOrigin.set("responsibleOrigin", "user");
      oldOrigin.set("assigneeOrigins", { [h.bob.id]: "user" });
      const oldState = Y.encodeStateAsUpdate(oldDoc);
      oldDoc.destroy();
      const { syncStateChecksum } = await import("../sync");
      h.db
        .prepare("UPDATE yjs_documents SET state = ?, checksum = ? WHERE document_name = ?")
        .run(oldState, syncStateChecksum(oldState), `task:${task.id}`);
      h.db.prepare("UPDATE tasks SET due_email_origin = 'mcp' WHERE id = ?").run(task.id);
      expect(materializer.rebuildDocument(`task:${task.id}`).applied).toBe(true);
      expect(
        h.db
          .prepare("SELECT due_email_origin, responsible_origin FROM tasks WHERE id = ?")
          .get(task.id),
      ).toEqual({ due_email_origin: "mcp", responsible_origin: "mcp" });
      expect(
        h.db.prepare("SELECT origin FROM task_assignees WHERE task_id = ?").get(task.id),
      ).toEqual({ origin: "mcp" });
      h.db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
      expect(materializer.rebuildDocument(`task:${task.id}`).applied).toBe(true);
      expect(
        h.db
          .prepare(
            "SELECT due_email_origin_known, responsible_origin_known FROM tasks WHERE id = ?",
          )
          .get(task.id),
      ).toEqual({ due_email_origin_known: 0, responsible_origin_known: 0 });
      expect(
        h.db.prepare("SELECT origin_known FROM task_assignees WHERE task_id = ?").get(task.id),
      ).toEqual({ origin_known: 0 });
      h.db.prepare("DELETE FROM notifications WHERE task_id = ?").run(task.id);
      h.advanceMs(5 * 60_000);
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);

      // 3) Legacy Yjs snapshot WITHOUT serverOrigin rebuilt from scratch -> origin_known = 0 -> 0 emails!
      const legacyDoc = new Y.Doc();
      legacyDoc.transact(() => {
        const fields = legacyDoc.getMap("fields");
        fields.set("projectId", h.p1.id);
        fields.set("humanId", "ONE-999");
        fields.set("title", "Legacy Snapshot Task");
        fields.set("createdBy", h.alice.id);
        fields.set("dueDate", "2026-06-01");
        fields.set("dueTime", "09:00");
        fields.set("responsible", h.bob.id);
        legacyDoc.getArray("assignees").push([h.bob.id]);
      });
      const legacyState = Y.encodeStateAsUpdate(legacyDoc);
      legacyDoc.destroy();
      const legacyTaskId = "task-legacy-yjs";
      h.db
        .prepare(
          "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
            "VALUES (?, ?, 1, ?, '2026-06-01T10:00:00.000Z')",
        )
        .run(`task:${legacyTaskId}`, legacyState, syncStateChecksum(legacyState));
      const legacyRebuild = materializer.rebuildDocument(`task:${legacyTaskId}`);
      expect(legacyRebuild.applied).toBe(true);
      const legacyTaskOrigin = h.db
        .prepare("SELECT due_email_origin_known, responsible_origin_known FROM tasks WHERE id = ?")
        .get(legacyTaskId) as { due_email_origin_known: number; responsible_origin_known: number };
      expect(legacyTaskOrigin).toEqual({
        due_email_origin_known: 0,
        responsible_origin_known: 0,
      });
      const legacyAssigneeOrigin = h.db
        .prepare("SELECT origin_known FROM task_assignees WHERE task_id = ? AND user_id = ?")
        .get(legacyTaskId, h.bob.id) as { origin_known: number };
      expect(legacyAssigneeOrigin.origin_known).toBe(0);

      h.advanceMs(5 * 60_000);
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);
    } finally {
      h.db.close();
    }
  });

  it("M2a: rolls back MCP settings, token creation, and token revocation atomically when audit insertion fails", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      const existingToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Pre-existing token" },
        })
      ).body;

      // Force audit insertion failure via SQLite trigger
      h.db.exec(`
        CREATE TRIGGER trg_fail_mcp_audit
        BEFORE INSERT ON mcp_audit_events
        BEGIN
          SELECT RAISE(ABORT, 'forced_audit_failure');
        END;
      `);

      // 1) PATCH /api/mcp/settings fails -> write_enabled must remain false
      const settingsRes = await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      expect(settingsRes.status).toBe(500);
      const settingsCheck = await authedJson<McpSettingsResponse>(
        h.app,
        h.alice.cookie,
        "/api/mcp/settings",
      );
      expect(settingsCheck.body.settings.userWriteEnabled).toBe(false);

      // 2) POST /api/mcp/tokens fails -> no orphan token inserted
      const beforeCount = Number(
        (h.db.prepare("SELECT COUNT(*) AS count FROM mcp_tokens").get() as { count: number }).count,
      );
      const createRes = await authedJson(h.app, h.alice.cookie, "/api/mcp/tokens", {
        method: "POST",
        body: { label: "Should Roll Back" },
      });
      expect(createRes.status).toBe(500);
      const afterCount = Number(
        (h.db.prepare("SELECT COUNT(*) AS count FROM mcp_tokens").get() as { count: number }).count,
      );
      expect(afterCount).toBe(beforeCount);

      // 3) DELETE /api/mcp/tokens/:id fails -> existingToken remains unrevoked and usable
      const revokeRes = await authedJson(
        h.app,
        h.alice.cookie,
        `/api/mcp/tokens/${existingToken.token.id}`,
        { method: "DELETE" },
      );
      expect(revokeRes.status).toBe(500);
      const tokenRow = h.db
        .prepare("SELECT revoked_at FROM mcp_tokens WHERE id = ?")
        .get(existingToken.token.id) as { revoked_at: string | null };
      expect(tokenRow.revoked_at).toBeNull();

      // Drop trigger and confirm existingToken still works cleanly
      h.db.exec("DROP TRIGGER trg_fail_mcp_audit;");
      const pingRes = await mcpRpc(h.app, existingToken.plaintext, {
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
      });
      expect(pingRes.status).toBe(200);
    } finally {
      h.db.close();
    }
  });

  it("M2b: rolls back MCP update_task cleanly when yjs_documents checksum is corrupted", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agentTok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Corrupt Yjs Guard", scope: "agent", projectIds: [h.p1.id] },
        })
      ).body.plaintext;

      const created = await callTool(h.app, agentTok, "create_task", {
        projectId: h.p1.id,
        title: "Original Intact Title",
      });
      expect(created.status).toBe(200);
      const createdPayload = created.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(createdPayload.isError).toBe(false);
      const taskId = createdPayload.structuredContent.task.id;

      // Verify initial Yjs snapshot decodes to the original title
      const beforeSnap = h.db
        .prepare("SELECT state, version FROM yjs_documents WHERE document_name = ?")
        .get(`task:${taskId}`) as { state: Uint8Array; version: number };
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, beforeSnap.state);
      expect(checkDoc.getMap("fields").get("title")).toBe("Original Intact Title");
      checkDoc.destroy();

      // Corrupt the stored checksum on yjs_documents
      h.db
        .prepare("UPDATE yjs_documents SET checksum = 'corrupted-checksum' WHERE document_name = ?")
        .run(`task:${taskId}`);

      const activityCountBefore = Number(
        (
          h.db
            .prepare("SELECT COUNT(*) AS count FROM activity_events WHERE task_ref_id = ?")
            .get(taskId) as { count: number }
        ).count,
      );

      // Attempt update_task -> must abort and roll back completely
      const updateRes = await callTool(h.app, agentTok, "update_task", {
        taskId,
        title: "Should Never Commit",
      });
      expect(updateRes.status).toBe(200);
      expect(
        updateRes.json?.result as { isError: boolean; structuredContent: { error: string } },
      ).toEqual(
        expect.objectContaining({ isError: true, structuredContent: { error: "internal_error" } }),
      );

      const taskRow = h.db.prepare("SELECT title FROM tasks WHERE id = ?").get(taskId) as {
        title: string;
      };
      expect(taskRow.title).toBe("Original Intact Title");

      const activityCountAfter = Number(
        (
          h.db
            .prepare("SELECT COUNT(*) AS count FROM activity_events WHERE task_ref_id = ?")
            .get(taskId) as { count: number }
        ).count,
      );
      expect(activityCountAfter).toBe(activityCountBefore);

      const allowedUpdateAudits = Number(
        (
          h.db
            .prepare(
              "SELECT COUNT(*) AS count FROM mcp_audit_events " +
                "WHERE action = 'tool:update_task' AND outcome = 'allowed'",
            )
            .get() as { count: number }
        ).count,
      );
      expect(allowedUpdateAudits).toBe(0);

      const snapAfter = h.db
        .prepare("SELECT checksum, version FROM yjs_documents WHERE document_name = ?")
        .get(`task:${taskId}`) as { checksum: string; version: number };
      expect(snapAfter.checksum).toBe("corrupted-checksum");
      expect(snapAfter.version).toBe(beforeSnap.version);
    } finally {
      h.db.close();
    }
  });

  it("M2c: records deleted P1-only custom field values in transfer history, allows restoration, and redacts them for P2-only tokens", async () => {
    const h = await setupHarness({ mcpConfig: { writeEnabled: true } });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });

      // Create P1-only text field and P2-only text field
      const fP1 = (
        await authedJson<{ field: { id: string } }>(
          h.app,
          h.alice.cookie,
          `/api/workspaces/${h.wsA.id}/fields`,
          { method: "POST", body: { name: "P1 Secret Field", type: "text" } },
        )
      ).body.field;
      const fP2 = (
        await authedJson<{ field: { id: string } }>(
          h.app,
          h.alice.cookie,
          `/api/workspaces/${h.wsA.id}/fields`,
          { method: "POST", body: { name: "P2 Triage Field", type: "text" } },
        )
      ).body.field;
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p1.id}/fields`, {
        method: "PUT",
        body: { fields: [{ fieldId: fP1.id, visible: true, required: false }] },
      });
      await authedJson(h.app, h.alice.cookie, `/api/projects/${h.p2.id}/fields`, {
        method: "PUT",
        body: { fields: [{ fieldId: fP2.id, visible: true, required: false }] },
      });

      const task = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Custom field transfer", fieldValues: { [fP1.id]: "P1-CRITICAL-VAL" } },
          },
        )
      ).body.task;

      const p1Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/columns`,
        )
      ).body.columns;
      const p2Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/columns`,
        )
      ).body.columns;
      const p1ToP2Rule = await authedJson(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p1.id}/automations/transfer-rules`,
        {
          method: "POST",
          body: {
            sourceColumnIds: [p1Cols[1]!.id],
            targetProjectId: h.p2.id,
            targetColumnId: p2Cols[0]!.id,
            fieldValues: { [fP2.id]: "TRIAGED-P2" },
          },
        },
      );
      expect(p1ToP2Rule.status).toBe(201);

      const bothAgent = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Both agent", scope: "agent", projectIds: [h.p1.id, h.p2.id] },
        })
      ).body.plaintext;
      const p2Read = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "P2 read", scope: "read", projectIds: [h.p2.id] },
        })
      ).body.plaintext;

      // Trigger allowed transfer via MCP
      const moved = await callTool(h.app, bothAgent, "update_task", {
        taskId: task.id,
        statusId: p1Cols[1]!.id,
      });
      expect(moved.status).toBe(200);
      const movedPayload = moved.json?.result as {
        isError: boolean;
        structuredContent: { task: TaskDto };
      };
      expect(movedPayload.isError).toBe(false);
      expect(movedPayload.structuredContent.task.projectId).toBe(h.p2.id);

      // P1-only field row was deleted from task_field_values
      const p1FieldRow = h.db
        .prepare("SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?")
        .get(task.id, fP1.id);
      expect(p1FieldRow).toBeUndefined();

      // P1+P2 token sees prior P1 value in transfer activity history
      const bothHistory = await callTool(h.app, bothAgent, "get_task", {
        taskId: task.id,
        includeActivity: true,
      });
      expect(bothHistory.status).toBe(200);
      const bothEvents = (
        bothHistory.json?.result as {
          isError: boolean;
          structuredContent: { activity: ActivityEventDto[] };
        }
      ).structuredContent.activity;
      const transferEvent = bothEvents.find(
        (ev) => ev.changes.projectId && ev.changes.projectId.to === h.p2.id,
      );
      expect(transferEvent).toBeDefined();
      const recordedFrom = transferEvent?.changes.fieldValues?.from as Record<string, unknown>;
      const recordedTo = transferEvent?.changes.fieldValues?.to as Record<string, unknown>;
      expect(recordedFrom[fP1.id]).toBe("P1-CRITICAL-VAL");
      expect(recordedTo[fP1.id]).toBeNull();
      expect(recordedTo[fP2.id]).toBe("TRIAGED-P2");

      // P2-only token gets redacted fieldValues (neither P1 value nor P1 fieldId tombstone leaks)
      const p2History = await callTool(h.app, p2Read, "get_task", {
        taskId: task.id,
        includeActivity: true,
      });
      expect(p2History.status).toBe(200);
      const p2Events = (
        p2History.json?.result as {
          isError: boolean;
          structuredContent: { activity: ActivityEventDto[] };
        }
      ).structuredContent.activity;
      const p2Transfer = p2Events.find(
        (ev) => ev.changes.projectId && ev.changes.projectId.to === h.p2.id,
      );
      expect(p2Transfer?.changes.fieldValues).toEqual({
        from: {},
        to: { [fP2.id]: "TRIAGED-P2" },
      });
      expect(JSON.stringify(p2History.json)).not.toContain("P1-CRITICAL-VAL");
      expect(JSON.stringify(p2History.json)).not.toContain(fP1.id);

      // Restore the task back to P1 via reverse transfer rule and restore its deleted custom field value directly from history!
      const p2ToP1Rule = await authedJson(
        h.app,
        h.alice.cookie,
        `/api/projects/${h.p2.id}/automations/transfer-rules`,
        {
          method: "POST",
          body: {
            sourceColumnIds: [p2Cols[1]!.id],
            targetProjectId: h.p1.id,
            targetColumnId: p1Cols[0]!.id,
          },
        },
      );
      expect(p2ToP1Rule.status).toBe(201);
      const moveBack = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: p2Cols[1]!.id } },
      );
      expect(moveBack.status).toBe(200);
      expect(moveBack.body.task.projectId).toBe(h.p1.id);
      const restored = await authedJson<{ fieldValues: Record<string, unknown> }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}/fields`,
        { method: "PATCH", body: { [fP1.id]: recordedFrom[fP1.id] } },
      );
      expect(restored.status).toBe(200);
      expect(restored.body.fieldValues[fP1.id]).toBe("P1-CRITICAL-VAL");
    } finally {
      h.db.close();
    }
  });

  it("M6 pre-body quota: oversized 413 consumes 1 request unit immediately and batches consume N without double-charging", async () => {
    // Part 1: rateLimitMaxRequests = 1 -> chunked 413 exhausts quota, immediate ping hits 429
    const h1 = await setupHarness({
      mcpConfig: { rateLimitWindowMs: 60_000, rateLimitMaxRequests: 1 },
    });
    try {
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h1.app, h1.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Quota 1" },
        })
      ).body;

      let sent = 0;
      const bigStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += 1;
          if (sent <= 40) {
            controller.enqueue(new Uint8Array(64 * 1024).fill(120));
          } else {
            controller.close();
          }
        },
      });
      const res413 = await h1.app.fetch(
        new Request("http://localhost/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tok.plaintext}`,
          },
          body: bigStream,
          duplex: "half",
        } as RequestInit),
      );
      expect(res413.status).toBe(413);

      const followUp = await mcpRpc(h1.app, tok.plaintext, {
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
      });
      expect(followUp.status).toBe(429);

      const lastUsed = (
        h1.db.prepare("SELECT last_used_at FROM mcp_tokens WHERE id = ?").get(tok.token.id) as {
          last_used_at: string | null;
        }
      ).last_used_at;
      expect(lastUsed).toBeNull();
    } finally {
      h1.db.close();
    }

    // Part 2: rateLimitMaxRequests = 3 -> batch of 3 succeeds (no double charge), 4th request hits 429
    const h2 = await setupHarness({
      mcpConfig: { rateLimitWindowMs: 60_000, rateLimitMaxRequests: 3 },
    });
    try {
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h2.app, h2.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Batch 3" },
        })
      ).body.plaintext;

      const batchOk = await mcpRpc(h2.app, tok, [
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", id: 3, method: "ping" },
      ]);
      expect(batchOk.status).toBe(200);
      expect(Array.isArray(batchOk.json)).toBe(true);
      expect((batchOk.json as unknown as unknown[]).length).toBe(3);

      const fourth = await mcpRpc(h2.app, tok, { jsonrpc: "2.0", id: 4, method: "ping" });
      expect(fourth.status).toBe(429);
    } finally {
      h2.db.close();
    }
  });

  it("M7 & Minor: rejects unknown/mistyped tool arguments against inputSchema while allowing idempotent updates, and keeps last_used_at unchanged on 429 write rate limit", async () => {
    const h = await setupHarness({
      mcpConfig: {
        writeEnabled: true,
        rateLimitWindowMs: 60_000,
        rateLimitMaxRequests: 20,
        rateLimitMaxWrites: 1,
      },
    });
    try {
      await authedJson(h.app, h.alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const tok = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Schema & LastUsed", scope: "agent", projectIds: [h.p1.id] },
        })
      ).body;

      const task = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          {
            method: "POST",
            body: { title: "Exact Title" },
          },
        )
      ).body.task;

      const getLastUsed = () =>
        (
          h.db.prepare("SELECT last_used_at FROM mcp_tokens WHERE id = ?").get(tok.token.id) as {
            last_used_at: string | null;
          }
        ).last_used_at;

      // 1) Unknown argument (typo 'titel') rejected with -32602 without consuming write quota or mutating task
      const typoRes = await callTool(h.app, tok.plaintext, "update_task", {
        taskId: task.id,
        titel: "Typo Title",
      });
      expect(typoRes.status).toBe(200);
      expect(typoRes.json?.error).toEqual(
        expect.objectContaining({
          code: -32602,
          data: expect.objectContaining({ code: "invalid_arguments", reason: "unknown_argument" }),
        }),
      );
      expect(
        (h.db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as { title: string })
          .title,
      ).toBe("Exact Title");

      // 2) Wrong argument type rejected with -32602
      const badTypeRes = await callTool(h.app, tok.plaintext, "list_tasks", {
        limit: "ten",
      });
      expect(badTypeRes.status).toBe(200);
      expect(badTypeRes.json?.error).toEqual(
        expect.objectContaining({
          code: -32602,
          data: expect.objectContaining({
            code: "invalid_arguments",
            reason: "invalid_argument_type",
          }),
        }),
      );

      // 3) Valid idempotent update (same title) succeeds (proving typo didn't burn write quota!)
      h.advanceMs(2_000);
      const idempotentRes = await callTool(h.app, tok.plaintext, "update_task", {
        taskId: task.id,
        title: "Exact Title",
      });
      expect(idempotentRes.status).toBe(200);
      expect((idempotentRes.json?.result as { isError: boolean }).isError).toBe(false);
      const usedAfterWrite = getLastUsed();
      expect(usedAfterWrite).toBe("2026-06-01T10:00:02.000Z");

      // 4) Second write hits write rate limit (429) -> last_used_at MUST NOT advance!
      h.advanceMs(5_000);
      const writeRateLimited = await callTool(h.app, tok.plaintext, "update_task", {
        taskId: task.id,
        title: "Second Write Blocked",
      });
      expect(writeRateLimited.status).toBe(429);
      expect(Number(writeRateLimited.response.headers.get("retry-after"))).toBeGreaterThanOrEqual(
        1,
      );
      expect(getLastUsed()).toBe(usedAfterWrite);
    } finally {
      h.db.close();
    }
  });

  it("B2a: tracks body and mentions provenance independently on round-trip tasks (both edit orders, clean v20, v16->v19->v20, Yjs partial edits, and P1+P2 control)", async () => {
    // Part 1: Clean v20 — both edit orders (P2 -> P1 -> P2) + Yjs partial edit + P1+P2 control
    const h = await setupHarness({ mcpConfig: { writeEnabled: false } });
    try {
      const p1Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/columns`,
        )
      ).body.columns;
      const p2Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/columns`,
        )
      ).body.columns;

      // Bidirectional transfer rules: P2 col[1] -> P1 col[0], P1 col[1] -> P2 col[0]
      expect(
        (
          await authedJson(
            h.app,
            h.alice.cookie,
            `/api/projects/${h.p2.id}/automations/transfer-rules`,
            {
              method: "POST",
              body: {
                sourceColumnIds: [p2Cols[1]!.id],
                targetProjectId: h.p1.id,
                targetColumnId: p1Cols[0]!.id,
              },
            },
          )
        ).status,
      ).toBe(201);
      expect(
        (
          await authedJson(
            h.app,
            h.alice.cookie,
            `/api/projects/${h.p1.id}/automations/transfer-rules`,
            {
              method: "POST",
              body: {
                sourceColumnIds: [p1Cols[1]!.id],
                targetProjectId: h.p2.id,
                targetColumnId: p2Cols[0]!.id,
              },
            },
          )
        ).status,
      ).toBe(201);

      const task = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/tasks`,
          { method: "POST", body: { title: "Round-trip B2a task" } },
        )
      ).body.task;

      // Create 3 comments in P2: cOrder1 (body edited in P1, mentions edited in P2),
      // cOrder2 (mentions edited in P1, body edited in P2), cYjs (body edited in P1, mentions edited in P2 via Yjs)
      const cOrder1 = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2 initial 1", mentions: [h.bob.id] } },
        )
      ).body.comment;
      const cOrder2 = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2 initial 2", mentions: [] } },
        )
      ).body.comment;
      const cYjs = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2 initial yjs", mentions: [h.bob.id] } },
        )
      ).body.comment;

      // Move P2 -> P1
      const moveToP1 = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: p2Cols[1]!.id } },
      );
      expect(moveToP1.status).toBe(200);
      expect(moveToP1.body.task.projectId).toBe(h.p1.id);

      // In P1:
      // - cOrder1: edit ONLY body (keep mentions=[bob])
      // - cOrder2: edit ONLY mentions (keep body="P2 initial 2")
      // - cYjs: edit ONLY body
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${cOrder1.id}`, {
            method: "PATCH",
            body: { body: "SECRET-P1-INTERMEDIATE-BODY", mentions: [h.bob.id] },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${cOrder2.id}`, {
            method: "PATCH",
            body: { body: "P2 initial 2", mentions: [h.bob.id] },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${cYjs.id}`, {
            method: "PATCH",
            body: { body: "SECRET-P1-YJS-BODY", mentions: [h.bob.id] },
          })
        ).status,
      ).toBe(200);

      // Move back P1 -> P2
      const moveBackP2 = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: p1Cols[1]!.id } },
      );
      expect(moveBackP2.status).toBe(200);
      expect(moveBackP2.body.task.projectId).toBe(h.p2.id);

      // In P2:
      // - cOrder1: remove mention, leaving P1 body unchanged
      // - cOrder2: edit ONLY body, leaving P1 mention unchanged
      // - cYjs: remove mention via Yjs materializer, leaving P1 body unchanged
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${cOrder1.id}`, {
            method: "PATCH",
            body: { body: "SECRET-P1-INTERMEDIATE-BODY", mentions: [] },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${cOrder2.id}`, {
            method: "PATCH",
            body: { body: "P2-EDITED-BODY-ORDER2", mentions: [h.bob.id] },
          })
        ).status,
      ).toBe(200);

      // Apply Yjs partial edit on cYjs (change only mentions from [bob] -> [])
      const materializer = new SyncMaterializer({ db: h.db, now: h.now });
      const yjsRow = h.db
        .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
        .get(`task:${task.id}`) as { state: Uint8Array };
      const yDoc = new Y.Doc();
      Y.applyUpdate(yDoc, yjsRow.state);
      const yComments = yDoc.getArray<Y.Map<unknown>>("comments");
      yDoc.transact(() => {
        for (const entry of yComments.toArray()) {
          if (entry.get("id") === cYjs.id) {
            entry.set("mentions", []);
            entry.set("editedAt", "2026-06-01T10:15:00.000Z");
          }
        }
      });
      materializer.applyDocument(`task:${task.id}`, yDoc, h.now().toISOString());
      yDoc.destroy();

      // Add one clean P2-only native comment as control
      const cNative = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "NATIVE-P2-SAFE" } },
        )
      ).body.comment;

      const p2Token = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "B2a P2 only", scope: "read", projectIds: [h.p2.id] },
        })
      ).body.plaintext;
      const bothToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "B2a P1+P2", scope: "read", projectIds: [h.p1.id, h.p2.id] },
        })
      ).body.plaintext;

      // P2-only read token with includeActivity=false AND includeActivity=true: ZERO P1 text or mention leaks!
      for (const includeActivity of [false, true]) {
        const res = await callTool(h.app, p2Token, "get_task", {
          taskId: task.id,
          includeComments: true,
          includeActivity,
        });
        expect(res.status).toBe(200);
        const payload = res.json?.result as {
          isError: boolean;
          structuredContent: {
            task: TaskDto;
            comments: CommentDto[];
            activity?: ActivityEventDto[];
          };
        };
        expect(payload.isError).toBe(false);
        expect(payload.structuredContent.comments.map((c) => c.id)).toEqual([cNative.id]);
        const serializedComments = JSON.stringify(payload.structuredContent.comments);
        expect(serializedComments).not.toContain("P2-EDITED-BODY-ORDER2");
        expect(serializedComments).not.toContain(h.bob.id);
        const serialized = JSON.stringify(payload);
        expect(serialized).not.toContain("SECRET-P1-INTERMEDIATE-BODY");
        expect(serialized).not.toContain("SECRET-P1-YJS-BODY");
      }

      // Control: P1+P2 authorized token sees ALL 4 comments including P1-edited body/mentions
      const bothRes = await callTool(h.app, bothToken, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: false,
      });
      expect(bothRes.status).toBe(200);
      const bothPayload = bothRes.json?.result as {
        isError: boolean;
        structuredContent: { comments: CommentDto[] };
      };
      expect(bothPayload.isError).toBe(false);
      expect(bothPayload.structuredContent.comments.map((c) => c.id).sort()).toEqual(
        [cOrder1.id, cOrder2.id, cYjs.id, cNative.id].sort(),
      );
    } finally {
      h.db.close();
    }

    // Part 2: Legacy v16 -> v19 -> v20 upgrade repair (both edit orders)
    const dir = mkdtempSync(join(tmpdir(), "kanset-mcp-b2a-v16-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "legacy-b2a.db"));
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 16),
      );
      db.exec(`
        INSERT INTO users (id, email, password_hash, display_name) VALUES
          ('u-alice', 'alice@example.com', 'hash', 'Alice'),
          ('u-bob', 'bob@example.com', 'hash', 'Bob');
        INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('ws-1', 'Team', 'team', 'u-alice');
        INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
          ('ws-1', 'u-alice', 'owner'),
          ('ws-1', 'u-bob', 'member');
        INSERT INTO projects (id, workspace_id, name, prefix) VALUES
          ('p1', 'ws-1', 'Secret P1', 'SEC'),
          ('p2', 'ws-1', 'Public P2', 'PUB');
        INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) VALUES
          ('t-rt', 'ws-1', 'p2', 'PUB-1', 'Legacy RoundTrip', 'u-alice');
        INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) VALUES
          ('c-o1', 't-rt', 'u-alice', 'LEGACY-P1-SECRET-BODY', '[]', '2026-01-01T10:00:00.000Z', '2026-01-01T10:04:00.000Z'),
          ('c-o2', 't-rt', 'u-alice', 'LEGACY-P2-BODY-WITH-P1-MENTION', '["u-bob"]', '2026-01-01T10:00:30.000Z', '2026-01-01T10:05:00.000Z'),
          ('c-ok', 't-rt', 'u-alice', 'LEGACY-P2-SAFE', '[]', '2026-01-01T10:06:00.000Z', NULL);
        INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES
          ('e1', 'ws-1', 'p2', 't-rt', 't-rt', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"init1"},"mentions":{"from":[],"to":["u-bob"]}}', '2026-01-01T10:00:00.000Z'),
          ('e2', 'ws-1', 'p2', 't-rt', 't-rt', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"init2"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:00:30.000Z'),
          ('e3', 'ws-1', 'p1', 't-rt', 't-rt', 'u-alice', 'task_updated', '{"projectId":{"from":"p2","to":"p1"}}', '2026-01-01T10:01:00.000Z'),
          ('e4', 'ws-1', 'p1', 't-rt', 't-rt', 'u-alice', 'comment_updated', '{"body":{"from":"init1","to":"LEGACY-P1-SECRET-BODY"}}', '2026-01-01T10:02:00.000Z'),
          ('e5', 'ws-1', 'p1', 't-rt', 't-rt', 'u-alice', 'comment_updated', '{"mentions":{"from":[],"to":["u-bob"]}}', '2026-01-01T10:02:30.000Z'),
          ('e6', 'ws-1', 'p2', 't-rt', 't-rt', 'u-alice', 'task_updated', '{"projectId":{"from":"p1","to":"p2"}}', '2026-01-01T10:03:00.000Z'),
          ('e7', 'ws-1', 'p2', 't-rt', 't-rt', 'u-alice', 'comment_updated', '{"mentions":{"from":["u-bob"],"to":[]}}', '2026-01-01T10:04:00.000Z'),
          ('e8', 'ws-1', 'p2', 't-rt', 't-rt', 'u-alice', 'comment_updated', '{"body":{"from":"init2","to":"LEGACY-P2-BODY-WITH-P1-MENTION"}}', '2026-01-01T10:05:00.000Z'),
          ('e9', 'ws-1', 'p2', 't-rt', 't-rt', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"LEGACY-P2-SAFE"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:06:00.000Z');
      `);

      // First upgrade to v19 (simulating already-upgraded v19 DB), then to v20
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 19),
      );
      runMigrations(db, migrations);

      const app = createApp({
        db,
        now: () => new Date("2026-06-01T10:00:00.000Z"),
        wallpapersDir: join(dir, "wallpapers"),
        mcpConfig: { writeEnabled: false },
      });

      const p2Plain = `${MCP_TOKEN_PREFIX}b2a_v19_v20_p2`;
      const bothPlain = `${MCP_TOKEN_PREFIX}b2a_v19_v20_both`;
      db.prepare(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids) VALUES (?, ?, ?, ?, 'read', ?)",
      ).run("tok-p2", "u-alice", "P2", hashToken(p2Plain), JSON.stringify(["p2"]));
      db.prepare(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids) VALUES (?, ?, ?, ?, 'read', ?)",
      ).run("tok-both", "u-alice", "Both", hashToken(bothPlain), JSON.stringify(["p1", "p2"]));

      // P2-only token sees ONLY c-ok (never c-o1 or c-o2)
      const p2Res = await callTool(app, p2Plain, "get_task", {
        taskId: "t-rt",
        includeComments: true,
        includeActivity: false,
      });
      expect(p2Res.status).toBe(200);
      const p2Body = p2Res.json?.result as {
        isError: boolean;
        structuredContent: { comments: CommentDto[] };
      };
      expect(p2Body.isError).toBe(false);
      expect(p2Body.structuredContent.comments.map((c) => c.id)).toEqual(["c-ok"]);
      expect(JSON.stringify(p2Body)).not.toContain("LEGACY-P1-SECRET-BODY");
      expect(JSON.stringify(p2Body)).not.toContain("LEGACY-P2-BODY-WITH-P1-MENTION");

      // P1+P2 control token sees all 3 comments
      const bothRes = await callTool(app, bothPlain, "get_task", {
        taskId: "t-rt",
        includeComments: true,
        includeActivity: false,
      });
      expect(bothRes.status).toBe(200);
      const bothBody = bothRes.json?.result as {
        isError: boolean;
        structuredContent: { comments: CommentDto[] };
      };
      expect(bothBody.isError).toBe(false);
      expect(bothBody.structuredContent.comments.map((c) => c.id).sort()).toEqual([
        "c-o1",
        "c-o2",
        "c-ok",
      ]);
    } finally {
      db.close();
    }
  });

  it("B2b: partial edits in P2 on P1-transferred comments never leak prior P1 body on delete or prior P1 mentions on update (clean v20, v16->v19->v20, and P1+P2 control)", async () => {
    // Part 1: Clean v20
    const h = await setupHarness({ mcpConfig: { writeEnabled: false } });
    try {
      const task = (
        await authedJson<{ task: TaskDto }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/tasks`,
          { method: "POST", body: { title: "B2b partial edit leak check" } },
        )
      ).body.task;

      // In P1: create c1 and c2 both with P1 body and P1 mention [bob]
      const c1 = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P1-SECRET-BODY-FOR-DELETE", mentions: [h.bob.id] } },
        )
      ).body.comment;
      const c2 = (
        await authedJson<{ comment: CommentDto }>(
          h.app,
          h.alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P1-SECRET-BODY-FOR-MENTION", mentions: [h.bob.id] } },
        )
      ).body.comment;

      // Transfer task P1 -> P2
      const p1Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p1.id}/columns`,
        )
      ).body.columns;
      const p2Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          h.app,
          h.alice.cookie,
          `/api/projects/${h.p2.id}/columns`,
        )
      ).body.columns;
      expect(
        (
          await authedJson(
            h.app,
            h.alice.cookie,
            `/api/projects/${h.p1.id}/automations/transfer-rules`,
            {
              method: "POST",
              body: {
                sourceColumnIds: [p1Cols[1]!.id],
                targetProjectId: h.p2.id,
                targetColumnId: p2Cols[0]!.id,
              },
            },
          )
        ).status,
      ).toBe(201);
      const moved = await authedJson<{ task: TaskDto }>(
        h.app,
        h.alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: p1Cols[1]!.id } },
      );
      expect(moved.status).toBe(200);
      expect(moved.body.task.projectId).toBe(h.p2.id);

      // In P2:
      // 1) Partial edit c1: change ONLY mentions ([bob] -> []), keeping P1 body unchanged
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${c1.id}`, {
            method: "PATCH",
            body: { body: "P1-SECRET-BODY-FOR-DELETE", mentions: [] },
          })
        ).status,
      ).toBe(200);
      // 2) Partial edit c2: change ONLY body, keeping P1 mention [bob] unchanged
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${c2.id}`, {
            method: "PATCH",
            body: { body: "P2-NEW-BODY-FOR-C2", mentions: [h.bob.id] },
          })
        ).status,
      ).toBe(200);

      // 3) In P2: delete c1 (body still originates from P1!) and clear mentions on c2 (mentions still originate from P1!)
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${c1.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await authedJson(h.app, h.alice.cookie, `/api/tasks/${task.id}/comments/${c2.id}`, {
            method: "PATCH",
            body: { body: "P2-NEW-BODY-FOR-C2", mentions: [] },
          })
        ).status,
      ).toBe(200);

      const p2Token = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "B2b P2 only", scope: "read", projectIds: [h.p2.id] },
        })
      ).body.plaintext;
      const bothToken = (
        await authedJson<CreateMcpTokenResponse>(h.app, h.alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "B2b P1+P2", scope: "read", projectIds: [h.p1.id, h.p2.id] },
        })
      ).body.plaintext;

      // P2-only token: zero leak of prior P1 body on comment_deleted or prior P1 mentions on comment_updated
      const p2Get = await callTool(h.app, p2Token, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: true,
      });
      expect(p2Get.status).toBe(200);
      const p2Payload = p2Get.json?.result as {
        isError: boolean;
        structuredContent: {
          comments: CommentDto[];
          activity: ActivityEventDto[];
        };
      };
      expect(p2Payload.isError).toBe(false);
      // c2 was created in P1 so P2-only token does not see c2 in comments either
      expect(p2Payload.structuredContent.comments).toEqual([]);

      const p2Del = p2Payload.structuredContent.activity.find(
        (ev) => ev.type === "comment_deleted",
      );
      expect(p2Del).toBeDefined();
      expect(p2Del?.changes.body).toEqual({ from: null, to: null });

      const p2MentionUpdates = p2Payload.structuredContent.activity.filter(
        (ev) => ev.type === "comment_updated" && "mentions" in ev.changes,
      );
      expect(p2MentionUpdates.length).toBe(2);
      for (const ev of p2MentionUpdates) {
        expect(ev.changes.mentions).toEqual({ from: [], to: [] });
      }
      const p2Serialized = JSON.stringify(p2Payload);
      expect(p2Serialized).not.toContain("P1-SECRET-BODY-FOR-DELETE");
      expect(p2Serialized).not.toContain("P1-SECRET-BODY-FOR-MENTION");
      expect(p2Serialized).not.toContain(h.bob.id);

      // Control: P1+P2 authorized token sees full unredacted prior P1 body and [bob.id] mentions
      const bothGet = await callTool(h.app, bothToken, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: true,
      });
      expect(bothGet.status).toBe(200);
      const bothPayload = bothGet.json?.result as {
        isError: boolean;
        structuredContent: {
          comments: CommentDto[];
          activity: ActivityEventDto[];
        };
      };
      expect(bothPayload.isError).toBe(false);
      expect(bothPayload.structuredContent.comments.map((c) => c.id)).toEqual([c2.id]);
      const bothDel = bothPayload.structuredContent.activity.find(
        (ev) => ev.type === "comment_deleted",
      );
      expect(bothDel?.changes.body).toEqual({ from: "P1-SECRET-BODY-FOR-DELETE", to: null });
      const bothMentionUpdates = bothPayload.structuredContent.activity.filter(
        (ev) => ev.type === "comment_updated" && "mentions" in ev.changes,
      );
      expect(bothMentionUpdates.length).toBe(2);
      for (const ev of bothMentionUpdates) {
        expect(ev.changes.mentions).toEqual({ from: [h.bob.id], to: [] });
      }
    } finally {
      h.db.close();
    }

    // Part 2: Already-upgraded v19 DB where v19 misattributed source_project_id='p2' -> v20 repairs and redacts
    const dir = mkdtempSync(join(tmpdir(), "kanset-mcp-b2b-v19-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "legacy-b2b.db"));
    try {
      runMigrations(
        db,
        migrations.filter((m) => m.version <= 19),
      );
      db.exec(`
        INSERT INTO users (id, email, password_hash, display_name) VALUES
          ('u-alice', 'alice@example.com', 'hash', 'Alice'),
          ('u-bob', 'bob@example.com', 'hash', 'Bob');
        INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('ws-1', 'Team', 'team', 'u-alice');
        INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
          ('ws-1', 'u-alice', 'owner'),
          ('ws-1', 'u-bob', 'member');
        INSERT INTO projects (id, workspace_id, name, prefix) VALUES
          ('p1', 'ws-1', 'Secret P1', 'SEC'),
          ('p2', 'ws-1', 'Public P2', 'PUB');
        INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) VALUES
          ('t-b2b', 'ws-1', 'p2', 'PUB-9', 'Transferred v19', 'u-alice');
        INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, source_project_id, created_at) VALUES
          ('e-mv', 'ws-1', 'p2', 't-b2b', 't-b2b', 'u-alice', 'task_updated', '{"projectId":{"from":"p1","to":"p2"}}', NULL, '2026-01-01T10:01:00.000Z'),
          ('e-del', 'ws-1', 'p2', 't-b2b', 't-b2b', 'u-alice', 'comment_deleted', '{"body":{"from":"V19-LEAKED-P1-BODY","to":null}}', 'p2', '2026-01-01T10:02:00.000Z'),
          ('e-upd', 'ws-1', 'p2', 't-b2b', 't-b2b', 'u-alice', 'comment_updated', '{"mentions":{"from":["u-bob"],"to":[]}}', 'p2', '2026-01-01T10:03:00.000Z');
      `);

      // Upgrade v19 -> latest
      expect(runMigrations(db, migrations).applied).toEqual([
        20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
      ]);

      const app = createApp({
        db,
        now: () => new Date("2026-06-01T10:00:00.000Z"),
        wallpapersDir: join(dir, "wallpapers"),
        mcpConfig: { writeEnabled: false },
      });
      const p2Plain = `${MCP_TOKEN_PREFIX}b2b_v19_v20_p2`;
      db.prepare(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids) VALUES (?, ?, ?, ?, 'read', ?)",
      ).run("tok-p2", "u-alice", "P2", hashToken(p2Plain), JSON.stringify(["p2"]));

      const res = await callTool(app, p2Plain, "get_task", {
        taskId: "t-b2b",
        includeComments: true,
        includeActivity: true,
      });
      expect(res.status).toBe(200);
      const payload = res.json?.result as {
        isError: boolean;
        structuredContent: { activity: ActivityEventDto[] };
      };
      expect(payload.isError).toBe(false);
      const delEv = payload.structuredContent.activity.find((e) => e.type === "comment_deleted");
      const updEv = payload.structuredContent.activity.find((e) => e.type === "comment_updated");
      expect(delEv?.changes.body).toEqual({ from: null, to: null });
      expect(updEv?.changes.mentions).toEqual({ from: [], to: [] });
      expect(JSON.stringify(payload)).not.toContain("V19-LEAKED-P1-BODY");
      expect(JSON.stringify(payload)).not.toContain("u-bob");
    } finally {
      db.close();
    }
  });

  it("M1: live 2-client Hocuspocus WS edits after MCP writes atomically sync serverOrigin into yjs_documents and live docs so rebuildDocument/rebuildAll never send due emails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanset-mcp-m1-ws-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "sync-m1.db"));
    runMigrations(db);

    let currentTime = new Date("2026-06-01T10:00:00.000Z");
    const now = () => new Date(currentTime.getTime());

    const sentEmails: NotificationEmailMessage[] = [];
    const spyMailer: Mailer = {
      enabled: true,
      send: vi.fn(async (msg: NotificationEmailMessage) => {
        sentEmails.push(msg);
      }),
    };

    const registry = new ConnectionRegistry();
    const materializer = new SyncMaterializer({ db, now });
    const gateway = new SyncGateway({
      db,
      now,
      registry,
      debounce: 25,
      materializer,
    });
    const app = createApp({
      db,
      now,
      wallpapersDir: join(dir, "wallpapers"),
      syncAccessRevoker: registry,
      onTaskPlaceChanged: (documentName) => gateway.refreshTaskPlace(documentName),
      mcpConfig: { writeEnabled: true },
      mailer: spyMailer,
    });

    const server = createServer();
    server.on("upgrade", (request, socket, head) => gateway.handleUpgrade(request, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/sync`;

    const providers: HocuspocusProvider[] = [];
    const sockets: HocuspocusProviderWebsocket[] = [];
    const docs: Y.Doc[] = [];

    const waitFor = async (predicate: () => boolean, timeoutMs = 4000): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) {
          throw new Error("Timed out waiting for condition");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    const connectClient = async (token: string, documentName: string): Promise<Y.Doc> => {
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
      docs.push(doc);
      sockets.push(socket);
      providers.push(provider);
      provider.attach();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS sync timeout")), 5000);
        const finish = (fn: () => void) => {
          clearTimeout(timer);
          fn();
        };
        if ((provider as unknown as { isSynced?: boolean }).isSynced === true) {
          finish(resolve);
          return;
        }
        (provider as unknown as { on(e: string, cb: () => void): void }).on("synced", () =>
          finish(resolve),
        );
        (provider as unknown as { on(e: string, cb: () => void): void }).on(
          "authenticationFailed",
          () => finish(() => reject(new Error("WS auth failed"))),
        );
      });
      return doc;
    };

    try {
      const regWithToken = async (email: string, displayName: string) => {
        const res = await app.request("/api/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, displayName, password: "Password123!" }),
        });
        expect(res.status).toBe(201);
        const cookie = extractSessionCookie(res);
        const body = (await res.json()) as { user: { id: string }; token: string };
        return { id: body.user.id, cookie, token: body.token };
      };

      const alice = await regWithToken("alice-ws@example.com", "Alice");
      const bob = await regWithToken("bob-ws@example.com", "Bob");
      const carol = await regWithToken("carol-ws@example.com", "Carol");

      const ws = (
        await authedJson<{ workspace: WorkspaceDto }>(app, alice.cookie, "/api/workspaces", {
          method: "POST",
          body: { name: "Sync Team" },
        })
      ).body.workspace;

      for (const userId of [bob.id, carol.id]) {
        expect(
          (
            await authedJson(app, alice.cookie, `/api/workspaces/${ws.id}/members`, {
              method: "POST",
              body: { userId, role: "member" },
            })
          ).status,
        ).toBe(201);
      }

      const project = (
        await authedJson<{ project: ProjectDto }>(
          app,
          alice.cookie,
          `/api/workspaces/${ws.id}/projects`,
          { method: "POST", body: { name: "Live Board", prefix: "LIVE" } },
        )
      ).body.project;

      const roles = (
        await authedJson<{ roles: { id: string; preset: string | null }[] }>(
          app,
          alice.cookie,
          `/api/projects/${project.id}/roles`,
        )
      ).body.roles;
      const memberRole = roles.find((r) => r.preset === "member")!;
      for (const userId of [bob.id, carol.id]) {
        expect(
          (
            await authedJson(app, alice.cookie, `/api/projects/${project.id}/members`, {
              method: "POST",
              body: { userId, roleId: memberRole.id },
            })
          ).status,
        ).toBe(201);
      }

      // Enable due-reminder email preferences for Alice, Bob, and Carol
      for (const u of [alice, bob, carol]) {
        expect(
          (
            await authedJson(app, u.cookie, "/api/me/notifications/preferences", {
              method: "PATCH",
              body: { emailDueReminder: true, inAppDueReminder: true, emailAssignment: false },
            })
          ).status,
        ).toBe(200);
      }

      // Human creates a task with a future dueDate and Alice as initial assignee (user origin)
      const task = (
        await authedJson<{ task: TaskDto }>(
          app,
          alice.cookie,
          `/api/projects/${project.id}/tasks`,
          {
            method: "POST",
            body: {
              title: "Initial title",
              description: "Initial desc",
              dueDate: "2026-06-20",
              dueTime: "12:00",
              assignees: [alice.id],
            },
          },
        )
      ).body.task;

      const docName = `task:${task.id}`;

      // Connect BOTH Hocuspocus WS clients BEFORE any MCP writes
      const client1Doc = await connectClient(alice.token, docName);
      const client2Doc = await connectClient(bob.token, docName);
      expect(client1Doc.getMap("fields").get("title")).toBe("Initial title");
      expect(client2Doc.getMap("fields").get("dueDate")).toBe("2026-06-20");

      // Enable MCP write mode for Alice and issue an agent token scoped to project
      await authedJson(app, alice.cookie, "/api/mcp/settings", {
        method: "PATCH",
        body: { writeEnabled: true },
      });
      const agentToken = (
        await authedJson<CreateMcpTokenResponse>(app, alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "M1 Live WS Agent", scope: "agent", projectIds: [project.id] },
        })
      ).body.plaintext;

      // MCP writes while BOTH WS clients already have the document open:
      // 1) Moves dueDate to past/now (would fire due reminder if origin regresses to 'user'),
      //    sets responsible=bob, assignees=[alice, bob, carol]
      const mcpUpdate = await callTool(app, agentToken, "update_task", {
        taskId: task.id,
        dueDate: "2026-06-01",
        dueTime: "09:00",
        responsible: bob.id,
        assignees: [alice.id, bob.id, carol.id],
      });
      expect(mcpUpdate.status).toBe(200);
      expect((mcpUpdate.json?.result as { isError: boolean }).isError).toBe(false);

      // 2) MCP adds a comment
      const mcpComment = await callTool(app, agentToken, "add_comment", {
        taskId: task.id,
        body: "MCP live comment body",
        mentions: [bob.id],
      });
      expect(mcpComment.status).toBe(200);
      const commentPayload = mcpComment.json?.result as {
        isError: boolean;
        structuredContent: { comment: CommentDto };
      };
      expect(commentPayload.isError).toBe(false);
      const mcpCommentId = commentPayload.structuredContent.comment.id;

      // Client 1 edits ONLY title over live WebSocket (triggers SyncGateway.persistDocument)
      client1Doc.transact(() => {
        client1Doc.getMap("fields").set("title", "Client1 live title");
      });

      await waitFor(() => {
        const row = db.prepare("SELECT title FROM tasks WHERE id = ?").get(task.id) as {
          title: string;
        };
        return row.title === "Client1 live title";
      });

      // Verify Client 2's live Yjs doc received BOTH Client 1's title AND MCP's dueDate + serverOrigin!
      await waitFor(
        () =>
          client2Doc.getMap("fields").get("title") === "Client1 live title" &&
          client2Doc.getMap("fields").get("dueDate") === "2026-06-01" &&
          client2Doc.getMap("serverOrigin").get("dueEmailOrigin") === "mcp",
      );

      // Client 2 now edits ONLY description over live WebSocket (proves open doc & acceptedDocumentStates stayed in sync)
      client2Doc.transact(() => {
        client2Doc.getMap("fields").set("description", "Client2 live desc");
      });

      await waitFor(() => {
        const row = db.prepare("SELECT description FROM tasks WHERE id = ?").get(task.id) as {
          description: string;
        };
        return row.description === "Client2 live desc";
      });

      // 1) Inspect SQLite read model
      const taskRow = db
        .prepare(
          "SELECT title, description, due_date, due_email_origin, due_email_origin_known, responsible_user_id, responsible_origin, responsible_origin_known FROM tasks WHERE id = ?",
        )
        .get(task.id) as {
        title: string;
        description: string;
        due_date: string;
        due_email_origin: string;
        due_email_origin_known: number;
        responsible_user_id: string;
        responsible_origin: string;
        responsible_origin_known: number;
      };
      expect(taskRow).toEqual({
        title: "Client1 live title",
        description: "Client2 live desc",
        due_date: "2026-06-01",
        due_email_origin: "mcp",
        due_email_origin_known: 1,
        responsible_user_id: bob.id,
        responsible_origin: "mcp",
        responsible_origin_known: 1,
      });

      const assigneeRows = db
        .prepare(
          "SELECT user_id, origin, origin_known FROM task_assignees WHERE task_id = ? ORDER BY user_id",
        )
        .all(task.id) as { user_id: string; origin: string; origin_known: number }[];
      const assigneeByUser = Object.fromEntries(
        assigneeRows.map((r) => [r.user_id, { origin: r.origin, known: r.origin_known }]),
      );
      expect(assigneeByUser[alice.id]).toEqual({ origin: "user", known: 1 });
      expect(assigneeByUser[bob.id]).toEqual({ origin: "mcp", known: 1 });
      expect(assigneeByUser[carol.id]).toEqual({ origin: "mcp", known: 1 });

      const commentRow = db
        .prepare(
          "SELECT body, project_id, body_project_id, mentions_project_id FROM comments WHERE id = ?",
        )
        .get(mcpCommentId) as {
        body: string;
        project_id: string | null;
        body_project_id: string | null;
        mentions_project_id: string | null;
      };
      expect(commentRow).toEqual({
        body: "MCP live comment body",
        project_id: project.id,
        body_project_id: project.id,
        mentions_project_id: project.id,
      });

      // 2) Inspect decoded persisted Yjs snapshot in yjs_documents
      const persisted = db
        .prepare("SELECT state FROM yjs_documents WHERE document_name = ?")
        .get(docName) as { state: Uint8Array } | undefined;
      expect(persisted).toBeDefined();
      const decoded = new Y.Doc();
      Y.applyUpdate(decoded, persisted!.state);
      expect(decoded.getMap("fields").get("title")).toBe("Client1 live title");
      expect(decoded.getMap("fields").get("description")).toBe("Client2 live desc");
      expect(decoded.getMap("fields").get("dueDate")).toBe("2026-06-01");
      expect(decoded.getMap("fields").get("responsible")).toBe(bob.id);
      expect(decoded.getArray<string>("assignees").toArray().sort()).toEqual(
        [alice.id, bob.id, carol.id].sort(),
      );
      const originMap = decoded.getMap("serverOrigin");
      expect(originMap.get("dueEmailOrigin")).toBe("mcp");
      expect(originMap.get("responsibleOrigin")).toBe("mcp");
      expect(originMap.get("assigneeOrigins")).toEqual({
        [alice.id]: "user",
        [bob.id]: "mcp",
        [carol.id]: "mcp",
      });
      expect(originMap.get("commentOrigins")).toEqual({
        [mcpCommentId]: {
          projectId: project.id,
          bodyProjectId: project.id,
          mentionsProjectId: project.id,
        },
      });
      decoded.destroy();

      // Disconnect live WS clients before running rebuilds
      for (const provider of providers) {
        provider.destroy();
      }
      providers.length = 0;
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.length = 0;

      const notifSvc = new NotificationService({ db, now, mailer: spyMailer });

      // 3) rebuildDocument -> preserves MCP origins and sends 0 due emails
      const rebuiltOne = materializer.rebuildDocument(docName);
      expect(rebuiltOne.applied).toBe(true);
      expect(
        db
          .prepare(
            "SELECT due_email_origin, due_email_origin_known, responsible_origin, responsible_origin_known FROM tasks WHERE id = ?",
          )
          .get(task.id),
      ).toEqual({
        due_email_origin: "mcp",
        due_email_origin_known: 1,
        responsible_origin: "mcp",
        responsible_origin_known: 1,
      });
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);

      // 4) Full SQLite wipe of task rows + rebuildAll -> restores MCP origins & comment provenance and sends 0 due emails
      db.prepare("DELETE FROM comments WHERE task_id = ?").run(task.id);
      db.prepare("DELETE FROM task_assignees WHERE task_id = ?").run(task.id);
      db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);

      const rebuiltAll = materializer.rebuildAll();
      expect(rebuiltAll.applied).toBeGreaterThanOrEqual(1);
      expect(
        db
          .prepare(
            "SELECT title, description, due_date, due_email_origin, due_email_origin_known, responsible_user_id, responsible_origin, responsible_origin_known FROM tasks WHERE id = ?",
          )
          .get(task.id),
      ).toEqual({
        title: "Client1 live title",
        description: "Client2 live desc",
        due_date: "2026-06-01",
        due_email_origin: "mcp",
        due_email_origin_known: 1,
        responsible_user_id: bob.id,
        responsible_origin: "mcp",
        responsible_origin_known: 1,
      });
      const rebuiltComment = db
        .prepare(
          "SELECT project_id, body_project_id, mentions_project_id FROM comments WHERE id = ?",
        )
        .get(mcpCommentId);
      expect(rebuiltComment).toEqual({
        project_id: project.id,
        body_project_id: project.id,
        mentions_project_id: project.id,
      });

      currentTime = new Date("2026-06-01T10:05:00.000Z");
      notifSvc.runScheduledNotifications();
      await notifSvc.flushPendingEmails();
      expect(sentEmails).toHaveLength(0);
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
      for (const doc of docs) {
        doc.destroy();
      }
      await gateway.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      db.close();
    }
  });

  it("B2a/B2b clean v21: live WS partial comment edits (body-only and mentions-only with editedAt=null) never leak P1 data to P2 read token in comments or history", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kanset-mcp-b2-clean-ws-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "clean-ws.db"));
    runMigrations(db);

    const now = () => new Date("2026-06-01T10:00:00.000Z");
    const registry = new ConnectionRegistry();
    const materializer = new SyncMaterializer({ db, now });
    const gateway = new SyncGateway({
      db,
      now,
      registry,
      debounce: 25,
      materializer,
    });
    const app = createApp({
      db,
      now,
      wallpapersDir: join(dir, "wallpapers"),
      syncAccessRevoker: registry,
      mcpConfig: { writeEnabled: false },
    });

    const server = createServer();
    server.on("upgrade", (request, socket, head) => gateway.handleUpgrade(request, socket, head));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/sync`;

    const providers: HocuspocusProvider[] = [];
    const sockets: HocuspocusProviderWebsocket[] = [];
    const docs: Y.Doc[] = [];

    const waitFor = async (predicate: () => boolean, timeoutMs = 4000): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) {
          throw new Error("Timed out waiting for WS persistence");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    const connectClient = async (token: string, documentName: string): Promise<Y.Doc> => {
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
      docs.push(doc);
      sockets.push(socket);
      providers.push(provider);
      provider.attach();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS sync timeout")), 5000);
        const finish = (fn: () => void) => {
          clearTimeout(timer);
          fn();
        };
        if ((provider as unknown as { isSynced?: boolean }).isSynced === true) {
          finish(resolve);
          return;
        }
        (provider as unknown as { on(e: string, cb: () => void): void }).on("synced", () =>
          finish(resolve),
        );
        (provider as unknown as { on(e: string, cb: () => void): void }).on(
          "authenticationFailed",
          () => finish(() => reject(new Error("WS auth failed"))),
        );
      });
      return doc;
    };

    try {
      const regWithToken = async (email: string, displayName: string) => {
        const res = await app.request("/api/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, displayName, password: "Password123!" }),
        });
        expect(res.status).toBe(201);
        const cookie = extractSessionCookie(res);
        const body = (await res.json()) as { user: { id: string }; token: string };
        return { id: body.user.id, cookie, token: body.token };
      };

      const alice = await regWithToken("alice-b2ws@example.com", "Alice");
      const bob = await regWithToken("bob-b2ws@example.com", "Bob");

      const ws = (
        await authedJson<{ workspace: WorkspaceDto }>(app, alice.cookie, "/api/workspaces", {
          method: "POST",
          body: { name: "WS Matrix Team" },
        })
      ).body.workspace;
      expect(
        (
          await authedJson(app, alice.cookie, `/api/workspaces/${ws.id}/members`, {
            method: "POST",
            body: { userId: bob.id, role: "member" },
          })
        ).status,
      ).toBe(201);

      const p1 = (
        await authedJson<{ project: ProjectDto }>(
          app,
          alice.cookie,
          `/api/workspaces/${ws.id}/projects`,
          { method: "POST", body: { name: "Secret P1", prefix: "SEC" } },
        )
      ).body.project;
      const p2 = (
        await authedJson<{ project: ProjectDto }>(
          app,
          alice.cookie,
          `/api/workspaces/${ws.id}/projects`,
          { method: "POST", body: { name: "Public P2", prefix: "PUB" } },
        )
      ).body.project;

      const p1Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          app,
          alice.cookie,
          `/api/projects/${p1.id}/columns`,
        )
      ).body.columns;
      const p2Cols = (
        await authedJson<{ columns: ColumnDto[] }>(
          app,
          alice.cookie,
          `/api/projects/${p2.id}/columns`,
        )
      ).body.columns;

      expect(
        (
          await authedJson(app, alice.cookie, `/api/projects/${p2.id}/automations/transfer-rules`, {
            method: "POST",
            body: {
              sourceColumnIds: [p2Cols[1]!.id],
              targetProjectId: p1.id,
              targetColumnId: p1Cols[0]!.id,
            },
          })
        ).status,
      ).toBe(201);
      expect(
        (
          await authedJson(app, alice.cookie, `/api/projects/${p1.id}/automations/transfer-rules`, {
            method: "POST",
            body: {
              sourceColumnIds: [p1Cols[1]!.id],
              targetProjectId: p2.id,
              targetColumnId: p2Cols[0]!.id,
            },
          })
        ).status,
      ).toBe(201);

      const task = (
        await authedJson<{ task: TaskDto }>(app, alice.cookie, `/api/projects/${p2.id}/tasks`, {
          method: "POST",
          body: { title: "WS partial comment edit task" },
        })
      ).body.task;

      const cBodyWs = (
        await authedJson<{ comment: CommentDto }>(
          app,
          alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2 initial body 1", mentions: [] } },
        )
      ).body.comment;
      const cMentionsWs = (
        await authedJson<{ comment: CommentDto }>(
          app,
          alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2 initial body 2", mentions: [] } },
        )
      ).body.comment;
      const cDelWs = (
        await authedJson<{ comment: CommentDto }>(
          app,
          alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2 initial body 3", mentions: [] } },
        )
      ).body.comment;
      const cP2Control = (
        await authedJson<{ comment: CommentDto }>(
          app,
          alice.cookie,
          `/api/tasks/${task.id}/comments`,
          { method: "POST", body: { body: "P2-CONTROL-VISIBLE", mentions: [] } },
        )
      ).body.comment;

      // Move task P2 -> P1
      const movedToP1 = await authedJson<{ task: TaskDto }>(
        app,
        alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: p2Cols[1]!.id } },
      );
      expect(movedToP1.status).toBe(200);
      expect(movedToP1.body.task.projectId).toBe(p1.id);

      // Connect live WS client while task is in P1 and perform partial edits leaving editedAt=null
      const docName = `task:${task.id}`;
      const wsDoc = await connectClient(alice.token, docName);
      wsDoc.transact(() => {
        const yComments = wsDoc.getArray<Y.Map<unknown>>("comments");
        for (const entry of yComments.toArray()) {
          if (entry.get("id") === cBodyWs.id) {
            entry.set("body", "WS-P1-SECRET-BODY-ONLY");
          } else if (entry.get("id") === cMentionsWs.id) {
            entry.set("mentions", [bob.id]);
          } else if (entry.get("id") === cDelWs.id) {
            entry.set("body", "WS-P1-SECRET-FOR-DELETE");
          }
        }
      });

      await waitFor(() => {
        const bRow = db
          .prepare("SELECT body, edited_at, body_project_id FROM comments WHERE id = ?")
          .get(cBodyWs.id) as
          { body: string; edited_at: string | null; body_project_id: string | null } | undefined;
        const mRow = db
          .prepare("SELECT mentions, edited_at, mentions_project_id FROM comments WHERE id = ?")
          .get(cMentionsWs.id) as
          | { mentions: string; edited_at: string | null; mentions_project_id: string | null }
          | undefined;
        return (
          bRow?.body === "WS-P1-SECRET-BODY-ONLY" &&
          bRow.edited_at === null &&
          bRow.body_project_id === p1.id &&
          mRow?.mentions === JSON.stringify([bob.id]) &&
          mRow.edited_at === null &&
          mRow.mentions_project_id === p1.id
        );
      });

      for (const provider of providers) {
        provider.destroy();
      }
      providers.length = 0;
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.length = 0;

      // Move task back P1 -> P2
      const movedBackP2 = await authedJson<{ task: TaskDto }>(
        app,
        alice.cookie,
        `/api/tasks/${task.id}`,
        { method: "PATCH", body: { columnId: p1Cols[1]!.id } },
      );
      expect(movedBackP2.status).toBe(200);
      expect(movedBackP2.body.task.projectId).toBe(p2.id);

      const p2Token = (
        await authedJson<CreateMcpTokenResponse>(app, alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Clean WS P2 only", scope: "read", projectIds: [p2.id] },
        })
      ).body.plaintext;
      const bothToken = (
        await authedJson<CreateMcpTokenResponse>(app, alice.cookie, "/api/mcp/tokens", {
          method: "POST",
          body: { label: "Clean WS P1+P2", scope: "read", projectIds: [p1.id, p2.id] },
        })
      ).body.plaintext;

      // Check get_task with both includeActivity=false and includeActivity=true before P2 edits
      for (const includeActivity of [false, true]) {
        const res = await callTool(app, p2Token, "get_task", {
          taskId: task.id,
          includeComments: true,
          includeActivity,
        });
        expect(res.status).toBe(200);
        const payload = res.json?.result as {
          isError: boolean;
          structuredContent: { comments: CommentDto[]; activity?: ActivityEventDto[] };
        };
        expect(payload.isError).toBe(false);
        expect(payload.structuredContent.comments.map((c) => c.id)).toEqual([cP2Control.id]);
        const serialized = JSON.stringify(payload);
        expect(serialized).not.toContain("WS-P1-SECRET-BODY-ONLY");
        expect(serialized).not.toContain("WS-P1-SECRET-FOR-DELETE");
        expect(serialized).not.toContain(bob.id);
      }

      // Now edit/delete the WS-modified comments in P2 via REST -> history must redact P1 values
      expect(
        (
          await authedJson(app, alice.cookie, `/api/tasks/${task.id}/comments/${cBodyWs.id}`, {
            method: "PATCH",
            body: { body: "P2-SAFE-NEW-BODY", mentions: [] },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await authedJson(app, alice.cookie, `/api/tasks/${task.id}/comments/${cMentionsWs.id}`, {
            method: "PATCH",
            body: { body: "P2 initial body 2", mentions: [] },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await authedJson(app, alice.cookie, `/api/tasks/${task.id}/comments/${cDelWs.id}`, {
            method: "DELETE",
          })
        ).status,
      ).toBe(200);

      const p2After = await callTool(app, p2Token, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: true,
      });
      expect(p2After.status).toBe(200);
      const p2AfterPayload = p2After.json?.result as {
        isError: boolean;
        structuredContent: { comments: CommentDto[]; activity: ActivityEventDto[] };
      };
      expect(p2AfterPayload.isError).toBe(false);
      expect(p2AfterPayload.structuredContent.comments.map((c) => c.id)).toContain(cP2Control.id);

      const bodyUpdEv = p2AfterPayload.structuredContent.activity.find(
        (ev) => ev.type === "comment_updated" && "body" in ev.changes,
      );
      expect(bodyUpdEv?.changes.body).toEqual({ from: null, to: "P2-SAFE-NEW-BODY" });
      const mentionsUpdEv = p2AfterPayload.structuredContent.activity.find(
        (ev) => ev.type === "comment_updated" && "mentions" in ev.changes,
      );
      expect(mentionsUpdEv?.changes.mentions).toEqual({ from: [], to: [] });
      const delEv = p2AfterPayload.structuredContent.activity.find(
        (ev) => ev.type === "comment_deleted",
      );
      expect(delEv?.changes.body).toEqual({ from: null, to: null });

      const p2AfterSerialized = JSON.stringify(p2AfterPayload);
      expect(p2AfterSerialized).not.toContain("WS-P1-SECRET-BODY-ONLY");
      expect(p2AfterSerialized).not.toContain("WS-P1-SECRET-FOR-DELETE");
      expect(p2AfterSerialized).not.toContain(bob.id);

      // Control: P1+P2 token sees unredacted prior P1 values
      const bothAfter = await callTool(app, bothToken, "get_task", {
        taskId: task.id,
        includeComments: true,
        includeActivity: true,
      });
      expect(bothAfter.status).toBe(200);
      const bothSerialized = JSON.stringify(bothAfter.json?.result);
      expect(bothSerialized).toContain("WS-P1-SECRET-BODY-ONLY");
      expect(bothSerialized).toContain("WS-P1-SECRET-FOR-DELETE");
      expect(bothSerialized).toContain(bob.id);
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
      for (const doc of docs) {
        doc.destroy();
      }
      await gateway.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      db.close();
    }
  });

  it("B2a/B2b/R1 migration matrix: v16->v21, v19->v21 (+ R1 rebuildDocument), and v20->v21 repair block WS edited_at=NULL leaks while keeping P2 positive controls visible", async () => {
    const { syncStateChecksum } = await import("../sync");

    const buildTaskSnapshot = (options: {
      readonly format: "v16" | "v19" | "v20_buggy";
    }): Uint8Array => {
      const doc = new Y.Doc();
      doc.transact(() => {
        const fields = doc.getMap("fields");
        fields.set("projectId", "p2");
        fields.set("humanId", "PUB-1");
        fields.set("title", "Matrix Task");
        fields.set("createdBy", "u-alice");
        const comments = doc.getArray<Y.Map<unknown>>("comments");
        const addComment = (
          id: string,
          body: string,
          mentions: string[],
          createdAt: string,
        ): void => {
          const m = new Y.Map<unknown>();
          m.set("id", id);
          m.set("authorId", "u-alice");
          m.set("body", body);
          m.set("mentions", mentions);
          m.set("createdAt", createdAt);
          m.set("editedAt", null);
          comments.push([m]);
        };
        addComment("c-ws-body", "P1-WS-BODY-SECRET", [], "2026-01-01T10:00:00.000Z");
        addComment("c-ws-mentions", "P2-INIT-BODY-2", ["u-bob"], "2026-01-01T10:00:10.000Z");
        addComment("c-ws-del", "P1-WS-DEL-SECRET", [], "2026-01-01T10:00:20.000Z");
        addComment("c-p2-ctrl", "P2-CONTROL-SAFE", [], "2026-01-01T10:05:00.000Z");

        if (options.format === "v19") {
          const origin = doc.getMap("serverOrigin");
          origin.set("dueEmailOrigin", "user");
          origin.set("responsibleOrigin", "user");
          origin.set("assigneeOrigins", {});
          origin.set("commentOrigins", {
            "c-ws-body": { projectId: "p2", contentProjectId: "p2" },
            "c-ws-mentions": { projectId: "p2", contentProjectId: "p1" },
            "c-ws-del": { projectId: "p2", contentProjectId: "p2" },
            "c-p2-ctrl": { projectId: "p2", contentProjectId: "p2" },
          });
        } else if (options.format === "v20_buggy") {
          const origin = doc.getMap("serverOrigin");
          origin.set("dueEmailOrigin", "user");
          origin.set("responsibleOrigin", "user");
          origin.set("assigneeOrigins", {});
          // Unversioned buggy v20 snapshot carrying polluted bodyProjectId/mentionsProjectId='p2'
          origin.set("commentOrigins", {
            "c-ws-body": { projectId: "p2", bodyProjectId: "p2", mentionsProjectId: "p2" },
            "c-ws-mentions": { projectId: "p2", bodyProjectId: "p2", mentionsProjectId: "p2" },
            "c-ws-del": { projectId: "p2", bodyProjectId: "p2", mentionsProjectId: "p2" },
            "c-p2-ctrl": { projectId: "p2", bodyProjectId: "p2", mentionsProjectId: "p2" },
          });
        }
      });
      const state = Y.encodeStateAsUpdate(doc);
      doc.destroy();
      return state;
    };

    const runScenario = async (scenario: "v16" | "v19" | "v20_buggy") => {
      const dir = mkdtempSync(join(tmpdir(), `kanset-mcp-matrix-${scenario}-`));
      tempDirs.push(dir);
      const db = openDatabase(join(dir, `${scenario}.db`));
      try {
        const startVersion = scenario === "v16" ? 16 : scenario === "v19" ? 19 : 20;
        runMigrations(
          db,
          migrations.filter((m) => m.version <= startVersion),
        );

        db.exec(`
          INSERT INTO users (id, email, password_hash, display_name) VALUES
            ('u-alice', 'alice@example.com', 'hash', 'Alice'),
            ('u-bob', 'bob@example.com', 'hash', 'Bob');
          INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('ws-1', 'Team', 'team', 'u-alice');
          INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
            ('ws-1', 'u-alice', 'owner'),
            ('ws-1', 'u-bob', 'member');
          INSERT INTO projects (id, workspace_id, name, prefix) VALUES
            ('p1', 'ws-1', 'Secret P1', 'SEC'),
            ('p2', 'ws-1', 'Public P2', 'PUB');
          INSERT INTO tasks (id, workspace_id, project_id, human_id, title, created_by) VALUES
            ('t-m', 'ws-1', 'p2', 'PUB-1', 'Matrix Task', 'u-alice');
        `);

        if (scenario === "v16") {
          db.exec(`
            INSERT INTO comments (id, task_id, author_id, body, mentions, created_at, edited_at) VALUES
              ('c-ws-body', 't-m', 'u-alice', 'P1-WS-BODY-SECRET', '[]', '2026-01-01T10:00:00.000Z', NULL),
              ('c-ws-mentions', 't-m', 'u-alice', 'P2-INIT-BODY-2', '["u-bob"]', '2026-01-01T10:00:10.000Z', NULL),
              ('c-ws-del', 't-m', 'u-alice', 'P1-WS-DEL-SECRET', '[]', '2026-01-01T10:00:20.000Z', NULL),
              ('c-p2-ctrl', 't-m', 'u-alice', 'P2-CONTROL-SAFE', '[]', '2026-01-01T10:05:00.000Z', NULL);
          `);
        } else if (scenario === "v19") {
          db.exec(`
            INSERT INTO comments (id, task_id, project_id, content_project_id, author_id, body, mentions, created_at, edited_at) VALUES
              ('c-ws-body', 't-m', 'p2', 'p1', 'u-alice', 'P1-WS-BODY-SECRET', '[]', '2026-01-01T10:00:00.000Z', NULL),
              ('c-ws-mentions', 't-m', 'p2', 'p1', 'u-alice', 'P2-INIT-BODY-2', '["u-bob"]', '2026-01-01T10:00:10.000Z', NULL),
              ('c-ws-del', 't-m', 'p2', 'p1', 'u-alice', 'P1-WS-DEL-SECRET', '[]', '2026-01-01T10:00:20.000Z', NULL),
              ('c-p2-ctrl', 't-m', 'p2', 'p2', 'u-alice', 'P2-CONTROL-SAFE', '[]', '2026-01-01T10:05:00.000Z', NULL);
          `);
        } else {
          // Polluted v20 DB: buggy v20 set body_project_id='p2' and mentions_project_id='p2' on edited_at IS NULL
          db.exec(`
            INSERT INTO comments (id, task_id, project_id, content_project_id, body_project_id, mentions_project_id, author_id, body, mentions, created_at, edited_at) VALUES
              ('c-ws-body', 't-m', 'p2', 'p2', 'p2', 'p2', 'u-alice', 'P1-WS-BODY-SECRET', '[]', '2026-01-01T10:00:00.000Z', NULL),
              ('c-ws-mentions', 't-m', 'p2', 'p2', 'p2', 'p2', 'u-alice', 'P2-INIT-BODY-2', '["u-bob"]', '2026-01-01T10:00:10.000Z', NULL),
              ('c-ws-del', 't-m', 'p2', 'p2', 'p2', 'p2', 'u-alice', 'P1-WS-DEL-SECRET', '[]', '2026-01-01T10:00:20.000Z', NULL),
              ('c-p2-ctrl', 't-m', 'p2', 'p2', 'p2', 'p2', 'u-alice', 'P2-CONTROL-SAFE', '[]', '2026-01-01T10:05:00.000Z', NULL);
          `);
        }

        db.exec(`
          INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES
            ('e-c1', 'ws-1', 'p2', 't-m', 't-m', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"P2-INIT-BODY-1"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:00:00.000Z'),
            ('e-c2', 'ws-1', 'p2', 't-m', 't-m', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"P2-INIT-BODY-2"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:00:10.000Z'),
            ('e-c3', 'ws-1', 'p2', 't-m', 't-m', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"P2-INIT-BODY-3"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:00:20.000Z'),
            ('e-mv1', 'ws-1', 'p1', 't-m', 't-m', 'u-alice', 'task_updated', '{"projectId":{"from":"p2","to":"p1"}}', '2026-01-01T10:01:00.000Z'),
            ('e-mv2', 'ws-1', 'p2', 't-m', 't-m', 'u-alice', 'task_updated', '{"projectId":{"from":"p1","to":"p2"}}', '2026-01-01T10:03:00.000Z'),
            ('e-c4', 'ws-1', 'p2', 't-m', 't-m', 'u-alice', 'comment_created', '{"body":{"from":null,"to":"P2-CONTROL-SAFE"},"mentions":{"from":[],"to":[]}}', '2026-01-01T10:05:00.000Z');
        `);

        if (scenario === "v20_buggy") {
          // Simulate post-v20 TaskService writes that carried erroneous v20 labels into activity_events
          db.exec(`
            INSERT INTO activity_events (id, workspace_id, project_id, source_project_id, body_source_project_id, mentions_source_project_id, task_id, task_ref_id, actor_id, type, changes, created_at) VALUES
              ('e-v20-upd', 'ws-1', 'p2', 'p2', NULL, 'p2', 't-m', 't-m', 'u-alice', 'comment_updated', '{"mentions":{"from":["u-bob"],"to":[]}}', '2026-01-01T10:06:00.000Z'),
              ('e-v20-del', 'ws-1', 'p2', 'p2', 'p2', 'p2', 't-m', 't-m', 'u-alice', 'comment_deleted', '{"body":{"from":"V20-POLLUTED-P1-BODY","to":null}}', '2026-01-01T10:06:10.000Z');
          `);
        }

        const snapshot = buildTaskSnapshot({ format: scenario });
        db.prepare(
          "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) VALUES (?, ?, 1, ?, '2026-01-01T10:05:30.000Z')",
        ).run("task:t-m", snapshot, syncStateChecksum(snapshot));

        // Upgrade to latest
        const applied = runMigrations(db, migrations).applied;
        if (scenario === "v16") {
          expect(applied).toEqual([
            17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
          ]);
        } else if (scenario === "v19") {
          expect(applied).toEqual([
            20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
          ]);
        } else {
          expect(applied).toEqual([
            21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38,
          ]);
        }

        // Minor R1: in-place rebuildDocument (without deleting rows) must preserve c-p2-ctrl
        // AND must not resurrect unproven labels on WS-edited comments
        const materializer = new SyncMaterializer({
          db,
          now: () => new Date("2026-06-01T10:00:00.000Z"),
        });
        expect(materializer.rebuildDocument("task:t-m").applied).toBe(true);

        const app = createApp({
          db,
          now: () => new Date("2026-06-01T10:00:00.000Z"),
          wallpapersDir: join(dir, "wallpapers"),
          mcpConfig: { writeEnabled: false },
        });
        const p2Plain = `${MCP_TOKEN_PREFIX}matrix_${scenario}_p2_only`;
        db.prepare(
          "INSERT INTO mcp_tokens (id, user_id, label, token_hash, scope, project_ids) VALUES (?, ?, ?, ?, 'read', ?)",
        ).run(`tok-${scenario}`, "u-alice", "P2", hashToken(p2Plain), JSON.stringify(["p2"]));

        // 1) Check get_task with BOTH includeActivity=false and includeActivity=true
        for (const includeActivity of [false, true]) {
          const res = await callTool(app, p2Plain, "get_task", {
            taskId: "t-m",
            includeComments: true,
            includeActivity,
          });
          expect(res.status).toBe(200);
          const payload = res.json?.result as {
            isError: boolean;
            structuredContent: { comments: CommentDto[]; activity?: ActivityEventDto[] };
          };
          expect(payload.isError).toBe(false);
          expect(payload.structuredContent.comments.map((c) => c.id)).toEqual(["c-p2-ctrl"]);
          const serialized = JSON.stringify(payload);
          expect(serialized).not.toContain("P1-WS-BODY-SECRET");
          expect(serialized).not.toContain("P1-WS-DEL-SECRET");
          expect(serialized).not.toContain("V20-POLLUTED-P1-BODY");
          expect(serialized).not.toContain("u-bob");
        }

        // 2) Perform subsequent TaskService updates/deletes in P2 -> TaskService must NOT carry
        //    any erroneous P2 provenance into changes.body.from / changes.mentions.from
        const sessionToken = `sess-${scenario}-token`;
        db.prepare(
          "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, 'u-alice', ?, '2099-01-01T00:00:00.000Z')",
        ).run(`s-${scenario}`, hashToken(sessionToken));
        const aliceCookie = `kanset_session=${sessionToken}`;

        expect(
          (
            await authedJson(app, aliceCookie, "/api/tasks/t-m/comments/c-ws-body", {
              method: "PATCH",
              body: { body: "P2-POST-MIGRATION-BODY", mentions: [] },
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await authedJson(app, aliceCookie, "/api/tasks/t-m/comments/c-ws-mentions", {
              method: "PATCH",
              body: { body: "P2-INIT-BODY-2", mentions: [] },
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await authedJson(app, aliceCookie, "/api/tasks/t-m/comments/c-ws-del", {
              method: "DELETE",
            })
          ).status,
        ).toBe(200);

        const afterRes = await callTool(app, p2Plain, "get_task", {
          taskId: "t-m",
          includeComments: true,
          includeActivity: true,
        });
        expect(afterRes.status).toBe(200);
        const afterPayload = afterRes.json?.result as {
          isError: boolean;
          structuredContent: { comments: CommentDto[]; activity: ActivityEventDto[] };
        };
        expect(afterPayload.isError).toBe(false);
        expect(afterPayload.structuredContent.comments.map((c) => c.id)).toContain("c-p2-ctrl");

        const bodyUpd = afterPayload.structuredContent.activity.find(
          (ev) => ev.type === "comment_updated" && "body" in ev.changes,
        );
        expect(bodyUpd?.changes.body).toEqual({ from: null, to: "P2-POST-MIGRATION-BODY" });
        const mentionsUpds = afterPayload.structuredContent.activity.filter(
          (ev) => ev.type === "comment_updated" && "mentions" in ev.changes,
        );
        expect(mentionsUpds.length).toBeGreaterThanOrEqual(1);
        for (const ev of mentionsUpds) {
          expect(ev.changes.mentions).toEqual({ from: [], to: [] });
        }
        const dels = afterPayload.structuredContent.activity.filter(
          (ev) => ev.type === "comment_deleted",
        );
        expect(dels.length).toBeGreaterThanOrEqual(1);
        for (const ev of dels) {
          expect(ev.changes.body).toEqual({ from: null, to: null });
        }

        const afterSerialized = JSON.stringify(afterPayload);
        expect(afterSerialized).not.toContain("P1-WS-BODY-SECRET");
        expect(afterSerialized).not.toContain("P1-WS-DEL-SECRET");
        expect(afterSerialized).not.toContain("V20-POLLUTED-P1-BODY");
        expect(afterSerialized).not.toContain("u-bob");
      } finally {
        db.close();
      }
    };

    await runScenario("v16");
    await runScenario("v19");
    await runScenario("v20_buggy");
  });
});
