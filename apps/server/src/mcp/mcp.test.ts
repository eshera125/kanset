import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MCP_BODY_MAX_BYTES,
  MCP_PROTOCOL_VERSION,
  MCP_TOKEN_PREFIX,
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
import type { Mailer, NotificationEmailMessage } from "../notifications";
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

      const init = await mcpRpc(h.app, token, { jsonrpc: "2.0", id: 1, method: "initialize" });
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
            attribution: { userId: string; tokenId: string; tokenLabel: string };
          };
        }
      ).structuredContent;
      expect(createdContent.task.title).toBe("Agent created task");
      expect(createdContent.attribution).toEqual({
        userId: h.alice.id,
        tokenId: agentCreated.token.id,
        tokenLabel: "Coding Agent",
      });

      const taskId = createdContent.task.id;

      await callTool(h.app, agentCreated.plaintext, "update_task", {
        taskId,
        title: "Renamed by agent",
        priority: "urgent",
      });
      await callTool(h.app, agentCreated.plaintext, "complete_task", { taskId });
      await callTool(h.app, agentCreated.plaintext, "uncomplete_task", { taskId });
      await callTool(h.app, agentCreated.plaintext, "archive_task", { taskId });
      await callTool(h.app, agentCreated.plaintext, "unarchive_task", { taskId });
      const commentRes = await callTool(h.app, agentCreated.plaintext, "add_comment", {
        taskId,
        body: "Secret comment body text",
      });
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

      // Invalid request (array batch / missing jsonrpc 2.0) -> 400 + -32600
      const batchErr = await mcpRpc(h.app, tok, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
      expect(batchErr.status).toBe(400);
      expect((batchErr.json?.error as { code: number }).code).toBe(-32600);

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
