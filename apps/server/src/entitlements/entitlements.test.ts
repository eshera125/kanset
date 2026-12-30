import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { loadServerConfig } from "../config";
import { openDatabase, runMigrations } from "../db";
import { EntitlementsService, StaticCloudBillingProvider } from "./index";

const databases: DatabaseSync[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const e2eeIv = Buffer.alloc(12, 0x21).toString("base64");
const e2eeKey = {
  keyVersion: 1,
  wrappedAccountKey: Buffer.alloc(48, 0x31).toString("base64"),
  passphraseSalt: Buffer.alloc(16, 0x41).toString("base64"),
  passphraseParams: { algorithm: "PBKDF2-SHA256", iterations: 210_000 },
  passphraseIv: e2eeIv,
  wrappedRecoveryKey: Buffer.alloc(48, 0x31).toString("base64"),
  recoverySalt: Buffer.alloc(16, 0x41).toString("base64"),
  recoveryParams: { algorithm: "Argon2id", memoryKiB: 65_536, iterations: 3, parallelism: 1 },
  recoveryIv: e2eeIv,
};
const ciphertext = Buffer.from("encrypted-update-1").toString("base64");
const e2eeUpdate = { deviceId: "device-1", keyVersion: 1, ciphertext, iv: e2eeIv };

describe("entitlements", () => {
  it("rejects an injected service with a different edition, tenant, or database", () => {
    const db = openDatabase(":memory:");
    const otherDb = openDatabase(":memory:");
    databases.push(db, otherDb);
    runMigrations(db);
    const options = { db, edition: "cloud" as const, tenantId: "team-one" };
    for (const entitlements of [
      new EntitlementsService(db, "self_hosted", "team-one"),
      new EntitlementsService(db, "cloud", "team-two"),
      new EntitlementsService(otherDb, "cloud", "team-one"),
    ]) {
      expect(() => createApp({ ...options, entitlements })).toThrow(
        "Entitlements service does not match app context",
      );
    }
    const matching = new EntitlementsService(db, "cloud", "team-one");
    expect(() =>
      createApp({ edition: "cloud", tenantId: "team-one", entitlements: matching }),
    ).toThrow("Entitlements service does not match app context");
    expect(() => createApp({ ...options, entitlements: matching })).not.toThrow();
  });

  it.each([
    null,
    "",
    "BAD tenant",
    "ab",
    "-invalid",
    123 as unknown as string,
    true as unknown as string,
  ])("rejects invalid cloud tenant ID %s even with an injected service", (tenantId) => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const entitlements = new EntitlementsService(db, "cloud", "team-one");
    expect(() => createApp({ db, edition: "cloud", tenantId })).toThrow("Invalid KANSET_TENANT_ID");
    expect(() => createApp({ db, edition: "cloud", tenantId, entitlements })).toThrow(
      "Invalid KANSET_TENANT_ID",
    );
  });

  it("rejects an invalid self-hosted tenant ID", () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const entitlements = new EntitlementsService(db, "self_hosted", null);
    for (const tenantId of ["BAD tenant", 123 as unknown as string, true as unknown as string]) {
      expect(() => createApp({ edition: "self_hosted", tenantId })).toThrow(
        "Invalid KANSET_TENANT_ID",
      );
      expect(() => createApp({ db, edition: "self_hosted", tenantId, entitlements })).toThrow(
        "Invalid KANSET_TENANT_ID",
      );
    }
    expect(() => createApp({ edition: "self_hosted", tenantId: null })).not.toThrow();
    expect(() => createApp({ edition: "self_hosted", tenantId: "team-one" })).not.toThrow();
  });

  it("keeps independent routes available after initialization fails and retries", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const seedApp = createApp({ db, edition: "self_hosted" });
    const registered = await seedApp.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "owner@example.com",
        password: "password123",
        displayName: "Owner",
      }),
    });
    expect(registered.status).toBe(201);
    const { token, user } = (await registered.json()) as { token: string; user: { id: string } };
    const personal = db
      .prepare("SELECT id FROM workspaces WHERE owner_id = ? AND kind = 'personal'")
      .get(user.id) as { id: string };
    const headers = { authorization: `Bearer ${token}` };
    db.exec("ALTER TABLE instance_entitlements RENAME TO unavailable_entitlements");
    const app = createApp({ db, edition: "cloud", tenantId: "team-one" });
    expect((await app.request("/api/entitlements", { headers })).status).toBe(500);
    expect((await app.request("/api/health")).status).toBe(200);
    expect((await app.request("/api/ready")).status).toBe(200);
    expect((await app.request("/api/workspaces", { headers })).status).toBe(200);
    expect(
      (
        await app.request("/api/me/e2ee/key", {
          method: "PUT",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(e2eeKey),
        })
      ).status,
    ).toBe(201);
    const path = `/api/workspaces/${personal.id}/e2ee/documents/task:one`;
    expect(
      (
        await app.request(`${path}/updates`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify(e2eeUpdate),
        })
      ).status,
    ).toBe(201);
    const read = await app.request(path, { headers });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ updates: [{ ciphertext }] });
    db.exec("ALTER TABLE unavailable_entitlements RENAME TO instance_entitlements");
    expect((await app.request("/api/entitlements", { headers })).status).toBe(200);
  });

  it("starts cloud with invalid subscription status and retries after fix", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const seedApp = createApp({ db, edition: "self_hosted" });
    const registered = await seedApp.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "owner@example.com",
        password: "password123",
        displayName: "Owner",
      }),
    });
    expect(registered.status).toBe(201);
    const { token, user } = (await registered.json()) as { token: string; user: { id: string } };
    const personal = db
      .prepare("SELECT id FROM workspaces WHERE owner_id = ? AND kind = 'personal'")
      .get(user.id) as { id: string };
    const headers = { authorization: `Bearer ${token}` };
    const previousStatus = process.env.KANSET_CLOUD_SUBSCRIPTION_STATUS;
    process.env.KANSET_CLOUD_SUBSCRIPTION_STATUS = "expired";
    try {
      const config = loadServerConfig({
        KANSET_EDITION: "cloud",
        KANSET_TENANT_ID: "team-one",
        KANSET_CLOUD_SUBSCRIPTION_STATUS: process.env.KANSET_CLOUD_SUBSCRIPTION_STATUS,
      });
      expect(config.edition).toBe("cloud");
      expect(config.tenantId).toBe("team-one");
      const app = createApp({ db, edition: config.edition, tenantId: config.tenantId });
      expect((await app.request("/api/entitlements", { headers })).status).toBe(500);
      expect((await app.request("/api/health")).status).toBe(200);
      expect((await app.request("/api/ready")).status).toBe(200);
      expect((await app.request("/api/workspaces", { headers })).status).toBe(200);
      expect(
        (
          await app.request("/api/me/e2ee/key", {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify(e2eeKey),
          })
        ).status,
      ).toBe(201);
      const path = `/api/workspaces/${personal.id}/e2ee/documents/task:one`;
      expect(
        (
          await app.request(`${path}/updates`, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify(e2eeUpdate),
          })
        ).status,
      ).toBe(201);
      const read = await app.request(path, { headers });
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ updates: [{ ciphertext }] });
      process.env.KANSET_CLOUD_SUBSCRIPTION_STATUS = "active";
      const retried = await app.request("/api/entitlements", { headers });
      expect(retried.status).toBe(200);
      expect(retried.headers.get("cache-control")).toBe("no-store");
      expect(await retried.json()).toMatchObject({
        entitlements: { edition: "cloud", tenantId: "team-one", status: "active" },
      });
    } finally {
      if (previousStatus === undefined) delete process.env.KANSET_CLOUD_SUBSCRIPTION_STATUS;
      else process.env.KANSET_CLOUD_SUBSCRIPTION_STATUS = previousStatus;
    }
  });

  it("initializes cloud entitlements when createApp constructs the service", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const app = createApp({ db, edition: "cloud", tenantId: "team-one" });
    const registered = await app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "owner@example.com",
        password: "password123",
        displayName: "Owner",
      }),
    });
    expect(registered.status).toBe(201);
    const { token } = (await registered.json()) as { token: string };
    const response = await app.request("/api/entitlements", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      entitlements: { edition: "cloud", tenantId: "team-one" },
    });
  });

  it("reports the self-hosted snapshot update time instead of the read time", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    let time = "2026-01-01T00:00:00.000Z";
    const service = new EntitlementsService(db, "self_hosted", null, () => new Date(time));
    expect(service.getEntitlements().updatedAt).toBe(time);
    time = "2026-02-01T00:00:00.000Z";
    await service.syncFromProvider(
      new StaticCloudBillingProvider({
        planId: "team",
        billingCycle: "monthly",
        status: "active",
        seatLimit: 1,
        storageLimitBytes: 0,
        currentPeriodEnd: null,
      }),
    );
    time = "2026-03-01T00:00:00.000Z";
    expect(service.getEntitlements()).toMatchObject({
      planId: "self_hosted_free",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
  });

  it("enforces synced cloud seats and keeps authenticated access after cancellation", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const service = new EntitlementsService(db, "cloud", "team-one");
    const snapshot = {
      planId: "team",
      billingCycle: "monthly" as const,
      status: "active" as const,
      seatLimit: 1,
      storageLimitBytes: 10,
      currentPeriodEnd: null,
    };
    await service.syncFromProvider(new StaticCloudBillingProvider(snapshot));
    const app = createApp({ db, edition: "cloud", tenantId: "team-one", entitlements: service });
    const register = (email: string) =>
      app.request("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "password123", displayName: "User" }),
      });
    const first = await register("first@example.com");
    expect(first.status).toBe(201);
    const { token } = (await first.json()) as { token: string };
    const attempts = await Promise.all([
      register("second@example.com"),
      register("third@example.com"),
    ]);
    for (const attempt of attempts) {
      expect(attempt.status).toBe(403);
      expect(await attempt.json()).toEqual({ error: "seat_limit_reached" });
    }
    expect((await app.request("/api/entitlements")).status).toBe(401);
    expect(
      (await app.request("/api/entitlements", { headers: { authorization: "Bearer kmcp_fake" } }))
        .status,
    ).toBe(401);
    await service.syncFromProvider(
      new StaticCloudBillingProvider({ ...snapshot, status: "canceled" }),
    );
    const blocked = await register("third@example.com");
    expect(blocked.status).toBe(402);
    const read = await app.request("/api/entitlements", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(await read.json()).toMatchObject({ entitlements: { status: "canceled" } });
  });

  it("serializes concurrent registrations against the last cloud seat", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const service = new EntitlementsService(db, "cloud", "team-one");
    await service.syncFromProvider({
      name: "mock",
      fetchEntitlements: () => ({
        planId: "team",
        billingCycle: "monthly",
        status: "active",
        seatLimit: 1,
        storageLimitBytes: null,
        currentPeriodEnd: null,
      }),
    });
    const app = createApp({ db, edition: "cloud", tenantId: "team-one", entitlements: service });
    const register = (email: string) =>
      app.request("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: "password123", displayName: "User" }),
      });
    const responses = await Promise.all([register("a@example.com"), register("b@example.com")]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 403]);
    expect(service.getSummary().usage.activeSeats).toBe(1);
    const rejected = responses.find((response) => response.status === 403);
    expect(await rejected?.json()).toEqual({ error: "seat_limit_reached" });
    await service.syncFromProvider({
      name: "mock",
      fetchEntitlements: async () => ({
        planId: "larger-team",
        billingCycle: "monthly",
        status: "trialing",
        seatLimit: 2,
        storageLimitBytes: 100,
        currentPeriodEnd: null,
        externalSubscriptionId: "subscription-1",
      }),
    });
    expect(db.prepare("SELECT * FROM instance_entitlements WHERE id = 1").get()).toMatchObject({
      plan_id: "larger-team",
      status: "trialing",
      seat_limit: 2,
      storage_limit_bytes: 100,
      provider: "mock",
      external_subscription_id: "subscription-1",
    });
    expect((await register("c@example.com")).status).toBe(201);
  });

  it("keeps self-hosted HTTP registration and uploads unlimited despite a restrictive snapshot", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const dir = mkdtempSync(join(tmpdir(), "kanset-entitlements-"));
    directories.push(dir);
    const service = new EntitlementsService(db, "self_hosted", null);
    await service.syncFromProvider(
      new StaticCloudBillingProvider({
        planId: "restricted",
        billingCycle: "monthly",
        status: "suspended",
        seatLimit: 1,
        storageLimitBytes: 0,
        currentPeriodEnd: null,
      }),
    );
    const app = createApp({
      db,
      edition: "self_hosted",
      entitlements: service,
      wallpapersDir: dir,
    });
    const json = (body: unknown, token?: string): RequestInit => ({
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const register = (email: string) =>
      app.request(
        "/api/auth/register",
        json({ email, password: "password123", displayName: "User" }),
      );
    const first = await register("first@example.com");
    expect(first.status).toBe(201);
    const { token } = (await first.json()) as { token: string };
    expect((await register("second@example.com")).status).toBe(201);
    const wsResponse = await app.request("/api/workspaces", json({ name: "Team" }, token));
    expect(wsResponse.status).toBe(201);
    const { workspace } = (await wsResponse.json()) as { workspace: { id: string } };
    const projectResponse = await app.request(
      `/api/workspaces/${workspace.id}/projects`,
      json({ name: "Project", prefix: "PRJ" }, token),
    );
    expect(projectResponse.status).toBe(201);
    const { project } = (await projectResponse.json()) as { project: { id: string } };
    const upload = await app.request(`/api/projects/${project.id}/wallpaper`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "image/png" },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    });
    expect(upload.status).toBe(200);
    const response = await app.request("/api/entitlements", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      entitlements: { edition: "self_hosted", seatLimit: null, storageLimitBytes: null },
      usage: { activeSeats: 2, storageBytes: 8 },
    });
  });

  it("keeps self-hosted unlimited and applies storage net deltas in cloud", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const selfHosted = new EntitlementsService(db, "self_hosted", null);
    expect(() => selfHosted.assertCanAddSeat(100000)).not.toThrow();
    expect(() => selfHosted.assertCanUseStorage(Number.MAX_SAFE_INTEGER)).not.toThrow();
    expect(selfHosted.getSummary().entitlements).toMatchObject({
      edition: "self_hosted",
      seatLimit: null,
      storageLimitBytes: null,
    });
    const cloud = new EntitlementsService(db, "cloud", "team-one");
    await cloud.syncFromProvider(
      new StaticCloudBillingProvider({
        planId: "team",
        billingCycle: "monthly",
        status: "active",
        seatLimit: null,
        storageLimitBytes: 10,
        currentPeriodEnd: null,
      }),
    );
    expect(() => cloud.assertCanUseStorage(11)).toThrow("storage_limit_reached");
    expect(() => cloud.assertCanUseStorage(-1)).not.toThrow();
    await cloud.syncFromProvider(
      new StaticCloudBillingProvider({
        planId: "team",
        billingCycle: "monthly",
        status: "suspended",
        seatLimit: null,
        storageLimitBytes: null,
        currentPeriodEnd: null,
      }),
    );
    expect(() => cloud.assertCanAddSeat()).toThrow("subscription_inactive");
    expect(() => cloud.assertCanUseStorage(-1)).toThrow("subscription_inactive");
  });

  it.each(["canceled", "suspended"] as const)(
    "enforces cloud uploads and preserves reads when %s",
    async (status) => {
      const db = openDatabase(":memory:");
      databases.push(db);
      runMigrations(db);
      const dir = mkdtempSync(join(tmpdir(), "kanset-entitlements-"));
      directories.push(dir);
      const service = new EntitlementsService(db, "cloud", "team-one");
      const snapshot = {
        planId: "team",
        billingCycle: "monthly" as const,
        status: "active" as const,
        seatLimit: 2,
        storageLimitBytes: 12,
        currentPeriodEnd: null,
      };
      await service.syncFromProvider(new StaticCloudBillingProvider(snapshot));
      const app = createApp({
        db,
        edition: "cloud",
        tenantId: "team-one",
        entitlements: service,
        wallpapersDir: dir,
      });
      const json = (body: unknown, token?: string): RequestInit => ({
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const credentials = { email: "owner@example.com", password: "password123" };
      const registered = await app.request(
        "/api/auth/register",
        json({ ...credentials, displayName: "Owner" }),
      );
      expect(registered.status).toBe(201);
      const { token, user } = (await registered.json()) as { token: string; user: { id: string } };
      const headers = { authorization: `Bearer ${token}` };
      const personal = db
        .prepare("SELECT id FROM workspaces WHERE owner_id = ? AND kind = 'personal'")
        .get(user.id) as { id: string };
      const workspaceResponse = await app.request("/api/workspaces", json({ name: "Team" }, token));
      expect(workspaceResponse.status).toBe(201);
      const { workspace } = (await workspaceResponse.json()) as { workspace: { id: string } };
      const mcpTokenResponse = await app.request("/api/mcp/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `kanset_session=${token}` },
        body: JSON.stringify({ label: "Test", scope: "read", workspaceIds: [workspace.id] }),
      });
      expect(mcpTokenResponse.status).toBe(201);
      const mcpToken = (await mcpTokenResponse.json()) as { plaintext: string };
      expect(
        (
          await app.request("/api/entitlements", {
            headers: { authorization: `Bearer ${mcpToken.plaintext}` },
          })
        ).status,
      ).toBe(401);
      const projectResponse = await app.request(
        `/api/workspaces/${workspace.id}/projects`,
        json({ name: "Project", prefix: "PRJ" }, token),
      );
      expect(projectResponse.status).toBe(201);
      const { project } = (await projectResponse.json()) as { project: { id: string } };
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const upload = (bytes: Uint8Array) =>
        app.request(`/api/projects/${project.id}/wallpaper`, {
          method: "POST",
          headers: { ...headers, "content-type": "image/png" },
          body: bytes,
        });
      expect((await upload(new Uint8Array([...png, 1, 2, 3, 4]))).status).toBe(200);
      const exceeded = await upload(new Uint8Array([...png, 1, 2, 3, 4, 5]));
      expect(exceeded.status).toBe(413);
      expect(await exceeded.json()).toEqual({ error: "storage_limit_reached" });
      expect((await upload(png)).status).toBe(200);
      expect((await upload(new Uint8Array([...png, 1, 2, 3, 4]))).status).toBe(200);
      const exceededUserWallpaper = await app.request("/api/auth/wallpaper", {
        method: "PUT",
        headers: { ...headers, "content-type": "image/png" },
        body: png,
      });
      expect(exceededUserWallpaper.status).toBe(413);
      expect(await exceededUserWallpaper.json()).toEqual({ error: "storage_limit_reached" });
      expect(
        (
          await app.request("/api/me/e2ee/key", {
            method: "PUT",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify(e2eeKey),
          })
        ).status,
      ).toBe(201);
      await service.syncFromProvider(new StaticCloudBillingProvider({ ...snapshot, status }));
      const documentPath = `/api/workspaces/${personal.id}/e2ee/documents/task:one`;
      expect((await app.request(`${documentPath}/updates`, json(e2eeUpdate, token))).status).toBe(
        201,
      );
      const document = await app.request(documentPath, { headers });
      expect(document.status).toBe(200);
      expect(await document.json()).toMatchObject({ updates: [{ ciphertext }] });
      const blockedUpload = await upload(png);
      expect(blockedUpload.status).toBe(402);
      expect(await blockedUpload.json()).toEqual({ error: "subscription_inactive" });
      const blockedRegister = await app.request(
        "/api/auth/register",
        json({ ...credentials, email: "other@example.com", displayName: "Other" }),
      );
      expect(blockedRegister.status).toBe(402);
      expect(await blockedRegister.json()).toEqual({ error: "subscription_inactive" });
      expect((await app.request("/api/auth/login", json(credentials))).status).toBe(200);
      for (const path of [
        `/api/projects/${project.id}`,
        `/api/projects/${project.id}/tasks`,
        `/api/projects/${project.id}/notes`,
        `/api/workspaces/${personal.id}/e2ee/documents`,
        "/api/me/e2ee/key",
        "/api/entitlements",
      ]) {
        expect((await app.request(path, { headers })).status).toBe(200);
      }
      expect(service.getSummary()).toMatchObject({
        entitlements: { status },
        usage: { activeSeats: 1, storageBytes: 12 },
      });
      expect(
        db.prepare("SELECT status, provider FROM instance_entitlements WHERE id = 1").get(),
      ).toMatchObject({ status, provider: "static_cloud" });
    },
  );

  it("initializes cloud entitlements on POST /api/tasks/:id/duplicate", async () => {
    const db = openDatabase(":memory:");
    databases.push(db);
    runMigrations(db);
    const dir = mkdtempSync(join(tmpdir(), "kanset-entitlements-"));
    directories.push(dir);
    const seedApp = createApp({ db, edition: "self_hosted", wallpapersDir: dir });
    const json = (body: unknown, token?: string): RequestInit => ({
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const regRes = await seedApp.request(
      "/api/auth/register",
      json({ email: "dup@example.com", password: "password123", displayName: "Dup" }),
    );
    expect(regRes.status).toBe(201);
    const { token } = (await regRes.json()) as { token: string };
    const wsRes = await seedApp.request("/api/workspaces", json({ name: "Team" }, token));
    expect(wsRes.status).toBe(201);
    const { workspace } = (await wsRes.json()) as { workspace: { id: string } };
    const projRes = await seedApp.request(
      `/api/workspaces/${workspace.id}/projects`,
      json({ name: "Project", prefix: "DUP" }, token),
    );
    expect(projRes.status).toBe(201);
    const { project } = (await projRes.json()) as { project: { id: string } };
    const taskRes = await seedApp.request(
      `/api/projects/${project.id}/tasks`,
      json({ title: "Covered" }, token),
    );
    expect(taskRes.status).toBe(201);
    const { task } = (await taskRes.json()) as { task: { id: string } };
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const coverRes = await seedApp.request(`/api/tasks/${task.id}/cover`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "image/png" },
      body: png,
    });
    expect(coverRes.status).toBe(200);
    const { task: coveredTask } = (await coverRes.json()) as {
      task: { coverVersion: string | null };
    };

    const cloudApp = createApp({
      db,
      edition: "cloud",
      tenantId: "team-one",
      wallpapersDir: dir,
    });
    const dupRes = await cloudApp.request(`/api/tasks/${task.id}/duplicate`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(dupRes.status).toBe(201);
    const { task: duplicated } = (await dupRes.json()) as {
      task: { coverVersion: string | null };
    };
    expect(duplicated.coverVersion).toBe(coveredTask.coverVersion);
    expect(
      db.prepare("SELECT provider FROM instance_entitlements WHERE id = 1").get(),
    ).toMatchObject({ provider: "static_cloud" });
  });
});
