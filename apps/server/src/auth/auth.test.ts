import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  PASSWORD_MAX_LENGTH,
  USER_WALLPAPER_MAX_SIZE_BYTES,
  type UserDto,
  type UserWallpaperResponse,
} from "@kanset/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import { hashToken } from "./crypto";

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (
  now?: () => Date,
): {
  app: ReturnType<typeof createApp>;
  db: DatabaseSync;
  clock: { current: Date };
  wallpapersDir: string;
} => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-auth-"));
  const db = openDatabase(join(dir, "kanset.db"));
  const wallpapersDir = join(dir, "wallpapers");
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-01-01T00:00:00.000Z") };
  const app = createApp({ db, now: now ?? (() => clock.current), wallpapersDir });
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

const jsonRequest = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const authRequest = (method: string, body: unknown, token: string): RequestInit => ({
  method,
  headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
});

const register = async (
  app: ReturnType<typeof createApp>,
  email = "owner@example.com",
  password = "correct-horse-battery",
  displayName = "Owner",
) => {
  const response = await app.request(
    "/api/auth/register",
    jsonRequest({ email, password, displayName }),
  );
  const body = (await response.json()) as {
    user: { id: string; email: string; displayName: string };
    token: string;
  };
  return { response, body };
};

const createTeamWorkspace = (
  db: DatabaseSync,
  ownerId: string,
  workspaceId = "ws-team-1",
  kind = "team",
): void => {
  db.prepare("INSERT INTO workspaces (id, name, kind, owner_id) VALUES (?, ?, ?, ?)").run(
    workspaceId,
    "Team",
    kind,
    ownerId,
  );
  db.prepare(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')",
  ).run(workspaceId, ownerId);
};

describe("auth endpoints", () => {
  it("does not revoke a session on a cross-origin logout", async () => {
    const { app } = setup();
    const { response, body } = await register(app);
    expect(response.status).toBe(201);
    const cookie = `kanset_session=${body.token}`;
    const rejected = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { cookie, origin: "https://evil.example" },
    });
    expect(rejected.status).toBe(403);
    expect((await app.request("/api/auth/me", { headers: { cookie } })).status).toBe(200);
    const logout = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { cookie, origin: "http://localhost" },
    });
    expect(logout.status).toBe(200);
    expect((await app.request("/api/auth/me", { headers: { cookie } })).status).toBe(401);
  });

  it("registers a user with normalized email and sets a secure session cookie", async () => {
    const { app } = setup();
    const { response, body } = await register(
      app,
      "  Owner@Example.COM ",
      "correct-horse-battery",
      "Owner",
    );

    expect(response.status).toBe(201);
    expect(body.user.email).toBe("owner@example.com");
    expect(body.user.displayName).toBe("Owner");
    expect(typeof body.token).toBe("string");

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("kanset_session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain(`kanset_session=${body.token}`);
  });

  it("rejects duplicate emails case-insensitively and invalid payloads", async () => {
    const { app } = setup();
    await register(app, "user@example.com");

    const duplicate = await register(app, "USER@example.com");
    expect(duplicate.response.status).toBe(409);
    expect(duplicate.body).toMatchObject({ error: "email_taken" });

    const invalidEmail = await app.request(
      "/api/auth/register",
      jsonRequest({ email: "not-an-email", password: "password123", displayName: "A" }),
    );
    expect(invalidEmail.status).toBe(400);

    const shortPassword = await app.request(
      "/api/auth/register",
      jsonRequest({ email: "b@example.com", password: "short", displayName: "A" }),
    );
    expect(shortPassword.status).toBe(400);
  });

  it("logs in, serves me via cookie and bearer, and logs out", async () => {
    const { app } = setup();
    const { body: registered } = await register(app, "user@example.com", "my-password-123");

    const wrong = await app.request(
      "/api/auth/login",
      jsonRequest({ email: "user@example.com", password: "wrong-password-123" }),
    );
    expect(wrong.status).toBe(401);

    const tooLongPassword = "a".repeat(PASSWORD_MAX_LENGTH + 1);
    const tooLong = await app.request(
      "/api/auth/login",
      jsonRequest({ email: "user@example.com", password: tooLongPassword }),
    );
    expect(tooLong.status).toBe(401);

    const login = await app.request(
      "/api/auth/login",
      jsonRequest({ email: " USER@example.com ", password: "my-password-123" }),
    );
    expect(login.status).toBe(200);
    const loginBody = (await login.json()) as { user: { id: string }; token: string };
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const meByCookie = await app.request("/api/auth/me", { headers: { cookie } });
    expect(meByCookie.status).toBe(200);
    expect(await meByCookie.json()).toMatchObject({
      user: { id: registered.user.id, email: "user@example.com" },
    });

    const meByBearer = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${loginBody.token}` },
    });
    expect(meByBearer.status).toBe(200);

    const unauthenticated = await app.request("/api/auth/me");
    expect(unauthenticated.status).toBe(401);

    const logout = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${loginBody.token}` },
    });
    expect(logout.status).toBe(200);

    const afterLogout = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${loginBody.token}` },
    });
    expect(afterLogout.status).toBe(401);
  });

  it("updates display name and email while preserving the current session", async () => {
    const { app } = setup();
    const { body } = await register(app, "owner@example.com", "correct-horse-battery", "Owner");
    const cookie = `kanset_session=${body.token}`;

    const renamed = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { displayName: "  Новое Имя  " }, body.token),
    );
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      user: { id: body.user.id, displayName: "Новое Имя", email: "owner@example.com" },
    });

    const emailChanged = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { email: "  New@Example.COM " }, body.token),
    );
    expect(emailChanged.status).toBe(200);
    expect(await emailChanged.json()).toMatchObject({
      user: { id: body.user.id, displayName: "Новое Имя", email: "new@example.com" },
    });

    const combined = await app.request(
      "/api/auth/profile",
      authRequest(
        "PATCH",
        { displayName: "  Имя Фамилия  ", email: " Combined@Example.COM " },
        body.token,
      ),
    );
    expect(combined.status).toBe(200);
    expect(await combined.json()).toMatchObject({
      user: { id: body.user.id, displayName: "Имя Фамилия", email: "combined@example.com" },
    });

    const tooLongName = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { displayName: "a".repeat(101) }, body.token),
    );
    expect(tooLongName.status).toBe(400);

    const me = await app.request("/api/auth/me", { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { id: body.user.id, displayName: "Имя Фамилия", email: "combined@example.com" },
    });

    await register(app, "taken@example.com");
    const duplicate = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { email: "TAKEN@example.com" }, body.token),
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "email_taken" });

    const invalidEmail = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { email: "not-an-email" }, body.token),
    );
    expect(invalidEmail.status).toBe(400);

    const emptyUpdate = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", {}, body.token),
    );
    expect(emptyUpdate.status).toBe(400);

    const unauthenticated = await app.request("/api/auth/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "No Auth" }),
    });
    expect(unauthenticated.status).toBe(401);
  });

  it("changes password and keeps only the current session", async () => {
    const { app, db } = setup();
    const oldPassword = "correct-horse-battery";
    const newPassword = "brand-new-password-77";
    const { body } = await register(app, "owner@example.com", oldPassword, "Owner");

    const secondLogin = await app.request(
      "/api/auth/login",
      jsonRequest({ email: "owner@example.com", password: oldPassword }),
    );
    expect(secondLogin.status).toBe(200);
    const secondToken = ((await secondLogin.json()) as { token: string }).token;

    const wrongCurrent = await app.request(
      "/api/auth/password",
      authRequest("PATCH", { currentPassword: "wrong-password-1", newPassword }, body.token),
    );
    expect(wrongCurrent.status).toBe(400);
    expect(await wrongCurrent.json()).toEqual({ error: "invalid_current_password" });
    const afterFailedChange = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${secondToken}` },
    });
    expect(afterFailedChange.status).toBe(200);

    const shortNew = await app.request(
      "/api/auth/password",
      authRequest("PATCH", { currentPassword: oldPassword, newPassword: "short" }, body.token),
    );
    expect(shortNew.status).toBe(400);

    const noAuth = await app.request("/api/auth/password", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: oldPassword, newPassword }),
    });
    expect(noAuth.status).toBe(401);

    const changed = await app.request(
      "/api/auth/password",
      authRequest("PATCH", { currentPassword: oldPassword, newPassword }, body.token),
    );
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ ok: true });

    const currentSession = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(currentSession.status).toBe(200);
    const otherSession = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${secondToken}` },
    });
    expect(otherSession.status).toBe(401);

    const oldLogin = await app.request(
      "/api/auth/login",
      jsonRequest({ email: "owner@example.com", password: oldPassword }),
    );
    expect(oldLogin.status).toBe(401);
    const newLogin = await app.request(
      "/api/auth/login",
      jsonRequest({ email: "owner@example.com", password: newPassword }),
    );
    expect(newLogin.status).toBe(200);

    const dump = JSON.stringify(db.prepare("SELECT * FROM users").all());
    expect(dump).not.toContain(newPassword);
    expect(dump).not.toContain(oldPassword);
  });

  it("never stores plaintext passwords or tokens in the database", async () => {
    const { app, db } = setup();
    const password = "super-secret-password-99";
    const { body } = await register(app, "secret@example.com", password);
    const ownerId = body.user.id;
    createTeamWorkspace(db, ownerId);

    const inviteResponse = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: "ws-team-1" }, { authorization: `Bearer ${body.token}` }),
    );
    expect(inviteResponse.status).toBe(201);
    const invite = (await inviteResponse.json()) as { token: string };

    const users = db.prepare("SELECT * FROM users").all();
    const sessions = db.prepare("SELECT * FROM sessions").all();
    const invites = db.prepare("SELECT * FROM invites").all();
    const dump = JSON.stringify({ users, sessions, invites });

    expect(dump).not.toContain(password);
    expect(dump).not.toContain(body.token);
    expect(dump).not.toContain(invite.token);
  });
});

describe("invite endpoints", () => {
  it("creates an invite only for workspace owners/admins on team workspaces", async () => {
    const { app, db } = setup();
    const { body: owner } = await register(app, "owner@example.com");
    createTeamWorkspace(db, owner.user.id);
    db.prepare(
      "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('ws-personal', 'P', 'personal', ?)",
    ).run(owner.user.id);
    db.prepare(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('ws-personal', ?, 'owner')",
    ).run(owner.user.id);
    const { body: member } = await register(app, "member@example.com");
    db.prepare(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('ws-team-1', ?, 'member')",
    ).run(member.user.id);

    const created = await app.request(
      "/api/invites",
      jsonRequest(
        { workspaceId: "ws-team-1", role: "admin", expiresInHours: 24 },
        { authorization: `Bearer ${owner.token}` },
      ),
    );
    expect(created.status).toBe(201);
    const invite = (await created.json()) as {
      token: string;
      role: string;
      workspaceId: string;
      expiresAt: string;
    };
    expect(invite.role).toBe("admin");
    expect(invite.workspaceId).toBe("ws-team-1");
    expect(invite.expiresAt).toBe("2026-01-02T00:00:00.000Z");

    const byMember = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: "ws-team-1" }, { authorization: `Bearer ${member.token}` }),
    );
    expect(byMember.status).toBe(403);

    const personal = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: "ws-personal" }, { authorization: `Bearer ${owner.token}` }),
    );
    expect(personal.status).toBe(400);

    const byNonMember = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: "ws-personal" }, { authorization: `Bearer ${member.token}` }),
    );
    expect(byNonMember.status).toBe(404);

    const unauthenticated = await app.request(
      "/api/invites",
      jsonRequest({ workspaceId: "ws-team-1" }),
    );
    expect(unauthenticated.status).toBe(401);
  });

  it("accepts an invite once and rejects invalid, used and expired tokens", async () => {
    const { app, db, clock } = setup();
    const { body: owner } = await register(app, "owner@example.com");
    createTeamWorkspace(db, owner.user.id);
    const { body: invitee } = await register(app, "invitee@example.com");
    const { body: other } = await register(app, "other@example.com");

    const created = await app.request(
      "/api/invites",
      jsonRequest(
        { workspaceId: "ws-team-1", role: "member", expiresInHours: 1 },
        { authorization: `Bearer ${owner.token}` },
      ),
    );
    const invite = (await created.json()) as { token: string };

    const invalid = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: "not-a-real-token" }, { authorization: `Bearer ${other.token}` }),
    );
    expect(invalid.status).toBe(404);

    const accepted = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: invite.token }, { authorization: `Bearer ${invitee.token}` }),
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ workspaceId: "ws-team-1", role: "member" });

    const membership = db
      .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .get("ws-team-1", invitee.user.id) as { role: string } | undefined;
    expect(membership?.role).toBe("member");

    const reused = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: invite.token }, { authorization: `Bearer ${other.token}` }),
    );
    expect(reused.status).toBe(410);
    expect(await reused.json()).toEqual({ error: "invite_used" });

    const second = await app.request(
      "/api/invites",
      jsonRequest(
        { workspaceId: "ws-team-1", expiresInHours: 1 },
        { authorization: `Bearer ${owner.token}` },
      ),
    );
    const secondInvite = (await second.json()) as { token: string };

    clock.current = new Date("2026-01-01T02:00:00.000Z");
    const expired = await app.request(
      "/api/invites/accept",
      jsonRequest({ token: secondInvite.token }, { authorization: `Bearer ${other.token}` }),
    );
    expect(expired.status).toBe(410);
    expect(await expired.json()).toEqual({ error: "invite_expired" });

    const used = db
      .prepare("SELECT used_at, used_by FROM invites WHERE used_by = ?")
      .get(invitee.user.id) as { used_at: string | null; used_by: string } | undefined;
    expect(used?.used_at).toBe("2026-01-01T00:00:00.000Z");
    expect(used?.used_by).toBe(invitee.user.id);
  });

  it("rejects invites bound to non-team workspaces", async () => {
    const { app, db } = setup();
    const { body: owner } = await register(app, "owner@example.com");
    db.prepare(
      "INSERT INTO workspaces (id, name, kind, owner_id) VALUES ('ws-personal', 'P', 'personal', ?)",
    ).run(owner.user.id);
    const token = "personal-invite-token";
    db.prepare(
      "INSERT INTO invites (id, workspace_id, token_hash, role, expires_at, created_by) " +
        "VALUES ('inv-personal', 'ws-personal', ?, 'member', '2026-01-02T00:00:00.000Z', ?)",
    ).run(hashToken(token), owner.user.id);
    const { body: invitee } = await register(app, "invitee@example.com");

    const response = await app.request(
      "/api/invites/accept",
      jsonRequest({ token }, { authorization: `Bearer ${invitee.token}` }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "workspace_not_team" });
  });

  it("requires authentication to accept invites", async () => {
    const { app } = setup();
    const response = await app.request("/api/invites/accept", jsonRequest({ token: "anything" }));
    expect(response.status).toBe(401);
  });
});

const PNG_FIXTURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_FIXTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP_FIXTURE = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

const userWallpaperKey = (db: DatabaseSync, userId: string): string | null => {
  const row = db
    .prepare("SELECT storage_key FROM user_wallpapers WHERE user_id = ?")
    .get(userId) as { storage_key: string } | undefined;
  return row?.storage_key ?? null;
};

describe("global user wallpapers", () => {
  it("persists preset and none backgrounds on profile and rejects invalid values", async () => {
    const { app } = setup();
    const { body } = await register(app, "owner@example.com");
    expect((body.user as UserDto).background).toBeNull();

    const preset = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { background: " aurora " }, body.token),
    );
    expect(preset.status).toBe(200);
    expect(await preset.json()).toMatchObject({
      user: { id: body.user.id, background: "aurora" },
    });

    const me = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${body.token}` },
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { id: body.user.id, background: "aurora" },
    });

    const noneRes = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { background: "none" }, body.token),
    );
    expect(noneRes.status).toBe(200);
    expect(await noneRes.json()).toMatchObject({
      user: { id: body.user.id, background: "none" },
    });

    const forged = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { background: `upload:user:${body.user.id}` }, body.token),
    );
    expect(forged.status).toBe(400);
    expect(await forged.json()).toEqual({ error: "invalid_input" });

    const invalid = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { background: "unknown" }, body.token),
    );
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_input" });
  });

  it("uploads PNG/JPEG/WebP, serves with ETag/304, switches to preset, and deletes", async () => {
    const { app, db, wallpapersDir } = setup();
    const { body: first } = await register(app, "first@example.com");
    const { body: second } = await register(app, "second@example.com");

    expect((await app.request("/api/auth/wallpaper")).status).toBe(401);
    expect(
      (
        await app.request("/api/auth/wallpaper", {
          method: "PUT",
          headers: { "content-type": "image/png" },
          body: PNG_FIXTURE,
        })
      ).status,
    ).toBe(401);

    const pngResponse = await app.request("/api/auth/wallpaper", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${first.token}`,
        "content-type": "image/png",
      },
      body: PNG_FIXTURE,
    });
    expect(pngResponse.status).toBe(200);
    const pngBody = (await pngResponse.json()) as UserWallpaperResponse;
    expect(pngBody.user.background).toBe(`upload:user:${first.user.id}`);
    expect(pngBody.wallpaper).toMatchObject({
      mime: "image/png",
      size: PNG_FIXTURE.length,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(pngBody.wallpaper.url).toBe(`/api/auth/wallpaper?v=${pngBody.wallpaper.checksum}`);
    const pngKey = userWallpaperKey(db, first.user.id);
    expect(pngKey).toBeTruthy();
    expect(existsSync(join(wallpapersDir, pngKey!))).toBe(true);
    expect(readdirSync(wallpapersDir)).toHaveLength(1);

    // Other user does not get first user's wallpaper
    const otherGet = await app.request("/api/auth/wallpaper", {
      headers: { authorization: `Bearer ${second.token}` },
    });
    expect(otherGet.status).toBe(404);

    const getResponse = await app.request("/api/auth/wallpaper", {
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(getResponse.status).toBe(200);
    expect(getResponse.headers.get("content-type")).toBe("image/png");
    expect(getResponse.headers.get("etag")).toBe(`"${pngBody.wallpaper.checksum}"`);
    expect(getResponse.headers.get("cache-control")).toContain("private");
    expect(getResponse.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await getResponse.arrayBuffer())).toEqual(PNG_FIXTURE);

    const cached = await app.request("/api/auth/wallpaper", {
      headers: {
        authorization: `Bearer ${first.token}`,
        "if-none-match": `"${pngBody.wallpaper.checksum}"`,
      },
    });
    expect(cached.status).toBe(304);

    // Replace with JPEG and WebP
    const jpegResponse = await app.request("/api/auth/wallpaper", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${first.token}`,
        "content-type": "image/jpeg",
      },
      body: JPEG_FIXTURE,
    });
    expect(jpegResponse.status).toBe(200);
    const jpegKey = userWallpaperKey(db, first.user.id);
    expect(jpegKey).not.toBe(pngKey);
    expect(existsSync(join(wallpapersDir, pngKey!))).toBe(false);
    expect(existsSync(join(wallpapersDir, jpegKey!))).toBe(true);

    const webpResponse = await app.request("/api/auth/wallpaper", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${first.token}`,
        "content-type": "image/webp",
      },
      body: WEBP_FIXTURE,
    });
    expect(webpResponse.status).toBe(200);
    expect(existsSync(join(wallpapersDir, jpegKey!))).toBe(false);
    expect(readdirSync(wallpapersDir)).toHaveLength(1);

    // Delete endpoint removes the file and keeps an explicit no-wallpaper choice.
    const deleted = await app.request("/api/auth/wallpaper", {
      method: "DELETE",
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      user: { id: first.user.id, background: "none" },
    });
    const afterDelete = await app.request("/api/auth/me", {
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(await afterDelete.json()).toMatchObject({ user: { background: "none" } });
    expect(userWallpaperKey(db, first.user.id)).toBeNull();
    expect(readdirSync(wallpapersDir)).toHaveLength(0);

    const repeatDelete = await app.request("/api/auth/wallpaper", {
      method: "DELETE",
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(repeatDelete.status).toBe(404);
    expect(await repeatDelete.json()).toEqual({ error: "wallpaper_not_found" });

    // Switching from upload to preset via profile cleans up the upload file
    const reupload = await app.request("/api/auth/wallpaper", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${first.token}`,
        "content-type": "image/png",
      },
      body: PNG_FIXTURE,
    });
    expect(reupload.status).toBe(200);
    expect(readdirSync(wallpapersDir)).toHaveLength(1);

    const switched = await app.request(
      "/api/auth/profile",
      authRequest("PATCH", { background: "ocean" }, first.token),
    );
    expect(switched.status).toBe(200);
    expect(await switched.json()).toMatchObject({
      user: { id: first.user.id, background: "ocean" },
    });
    expect(userWallpaperKey(db, first.user.id)).toBeNull();
    expect(readdirSync(wallpapersDir)).toHaveLength(0);
  });

  it("rejects invalid wallpaper types and oversized payloads", async () => {
    const { app, db, wallpapersDir } = setup();
    const { body } = await register(app, "bad@example.com");

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    for (const [bytes, contentType] of [
      [svg, "image/svg+xml"],
      [svg, "image/png"],
      [PNG_FIXTURE, "image/jpeg"],
      [new Uint8Array(), "image/png"],
    ] as const) {
      const response = await app.request("/api/auth/wallpaper", {
        method: "PUT",
        headers: { authorization: `Bearer ${body.token}`, "content-type": contentType },
        body: bytes,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "wallpaper_type_invalid" });
    }

    const oversized = new Uint8Array(USER_WALLPAPER_MAX_SIZE_BYTES + 1);
    oversized.set(PNG_FIXTURE);
    const tooLarge = await app.request("/api/auth/wallpaper", {
      method: "PUT",
      headers: { authorization: `Bearer ${body.token}`, "content-type": "image/png" },
      body: oversized,
    });
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({ error: "wallpaper_too_large" });
    expect(userWallpaperKey(db, body.user.id)).toBeNull();
    expect(existsSync(wallpapersDir) ? readdirSync(wallpapersDir) : []).toHaveLength(0);
  });
});
