import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MCP_BATCH_MAX_SIZE,
  MCP_BODY_MAX_BYTES,
  MCP_PROTOCOL_VERSION,
  MCP_TOKEN_PREFIX,
  type ColumnDto,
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
import { openDatabase, runMigrations } from "../db";
import { NotificationService, type Mailer, type NotificationEmailMessage } from "../notifications";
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
      // Personal workspace rejected with workspace_not_team
      const personal = await authedJson<{ error: string }>(
        h.app,
        h.alice.cookie,
        "/api/mcp/tokens",
        { method: "POST", body: { workspaceIds: [h.alice.personalWorkspaceId] } },
      );
      expect(personal.status).toBe(400);
      expect(personal.body.error).toBe("workspace_not_team");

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

      // list_workspaces excludes personal workspace and supports pagination
      const wsPage = await callTool(h.app, token, "list_workspaces", { limit: 1, offset: 0 });
      const wsResult = (
        wsPage.json?.result as { structuredContent: { workspaces: WorkspaceDto[]; total: number } }
      ).structuredContent;
      expect(wsResult.total).toBe(2);
      expect(wsResult.workspaces).toHaveLength(1);
      expect(wsResult.workspaces.every((w) => w.kind === "team")).toBe(true);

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

  it("isolates personal E2EE workspaces completely from owner and team admins and keeps them out of audit", async () => {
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

      // Bob's list_workspaces does NOT contain personal workspace
      const bobWs = await callTool(h.app, bobTok, "list_workspaces");
      expect(
        (
          bobWs.json?.result as { structuredContent: { workspaces: WorkspaceDto[] } }
        ).structuredContent.workspaces.some((w) => w.id === bobPersonalWsId),
      ).toBe(false);

      // Bob cannot read or write his own personal workspace via MCP
      for (const [tool, args] of [
        ["list_projects", { workspaceId: bobPersonalWsId }],
        ["get_project", { projectId: "pers-proj-1" }],
        ["list_tasks", { workspaceId: bobPersonalWsId }],
        ["get_task", { taskId: "pers-task-1" }],
        ["list_notes", { workspaceId: bobPersonalWsId }],
        ["get_note", { noteId: "pers-note-1" }],
        ["create_task", { projectId: "pers-proj-1", title: "Blocked" }],
        ["update_task", { taskId: "pers-task-1", title: "Blocked" }],
        ["add_comment", { taskId: "pers-task-1", body: "Blocked" }],
      ] as const) {
        const res = await callTool(h.app, bobTok, tool, args as Record<string, unknown>);
        const content = res.json?.result as {
          isError: boolean;
          structuredContent: { error: string };
        };
        expect(content.isError).toBe(true);
        expect(content.structuredContent.error).toBe("workspace_not_team");
      }

      // Alice (team workspace owner/admin) cannot bypass E2EE or enumerate Bob's personal workspace
      const adminWs = await callTool(h.app, aliceTok, "list_projects", {
        workspaceId: bobPersonalWsId,
      });
      expect(
        (adminWs.json?.result as { structuredContent: { error: string } }).structuredContent.error,
      ).toBe("workspace_not_found");
      const adminTask = await callTool(h.app, aliceTok, "get_task", { taskId: "pers-task-1" });
      expect(
        (adminTask.json?.result as { structuredContent: { error: string } }).structuredContent
          .error,
      ).toBe("task_not_found");

      // Audit table contains ZERO personal workspace IDs, personal entity IDs, or personal content
      const allAuditRows = h.db.prepare("SELECT * FROM mcp_audit_events").all();
      const serialized = JSON.stringify(allAuditRows);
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

      // 1) MCP create_task with past due date + Bob assigned
      await callTool(h.app, agentTok, "create_task", {
        projectId: h.p1.id,
        title: "MCP created overdue",
        dueDate: "2026-06-05",
        assignees: [h.bob.id],
        responsible: h.bob.id,
      });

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
      await callTool(h.app, agentTok, "update_task", {
        taskId: humanNoDue.id,
        dueDate: "2026-06-05",
      });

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
      await callTool(h.app, agentTok, "update_task", {
        taskId: humanPastDue.id,
        assignees: [h.bob.id],
        responsible: h.bob.id,
      });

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
      await callTool(h.app, agentTok, "uncomplete_task", { taskId: humanCompleted.id });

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
      await callTool(h.app, agentTok, "unarchive_task", { taskId: humanArchived.id });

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
        rateLimitMaxRequests: 2,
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
});
