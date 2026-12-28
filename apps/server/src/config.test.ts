import { describe, expect, it } from "vitest";
import { createApp } from "./app";
import {
  loadCloudEntitlements,
  loadEditionConfig,
  loadMapsConfig,
  loadMcpConfig,
  loadServerConfig,
} from "./config";
import { openDatabase, runMigrations } from "./db";

const defaultMaps = {
  enabled: false,
  geocoderEnabled: false,
  geocoderUrl: null,
  geocoderProvider: "photon",
  tilesUrl: null,
  geocoderTimeoutMs: 4000,
  geocoderCacheTtlMs: 300000,
  geocoderCacheMaxEntries: 200,
};

const defaultMcp = {
  writeEnabled: false,
  rateLimitWindowMs: 60000,
  rateLimitMaxRequests: 120,
  rateLimitMaxWrites: 30,
  bodyReadTimeoutMs: 10000,
  allowedOrigins: [],
};

describe("server config", () => {
  it("validates cloud entitlements and ignores them for self-hosted instances", () => {
    expect(
      loadCloudEntitlements({
        KANSET_CLOUD_PLAN_ID: "team",
        KANSET_CLOUD_SEAT_LIMIT: "5",
        KANSET_CLOUD_STORAGE_LIMIT_BYTES: "0",
        KANSET_CLOUD_SUBSCRIPTION_STATUS: "trialing",
        KANSET_CLOUD_PERIOD_END: "2027-01-01T00:00:00Z",
      }),
    ).toEqual({
      planId: "team",
      billingCycle: "monthly",
      status: "trialing",
      seatLimit: 5,
      storageLimitBytes: 0,
      currentPeriodEnd: "2027-01-01T00:00:00Z",
    });
    for (const env of [
      { KANSET_CLOUD_SEAT_LIMIT: "0" },
      { KANSET_CLOUD_STORAGE_LIMIT_BYTES: "1.5" },
      { KANSET_CLOUD_SUBSCRIPTION_STATUS: "expired" },
      { KANSET_CLOUD_PERIOD_END: "2026-02-30T00:00:00Z" },
    ]) {
      expect(() => loadCloudEntitlements(env)).toThrow();
      expect(() => loadServerConfig(env)).not.toThrow();
      expect(() =>
        loadServerConfig({ ...env, KANSET_EDITION: "cloud", KANSET_TENANT_ID: "acme" }),
      ).not.toThrow();
    }
  });
  it("uses defaults when env is empty", () => {
    const config = loadServerConfig({});
    expect(config.port).toBe(3000);
    expect(config.databasePath.endsWith("/data/kanset.db")).toBe(true);
    expect(config.wallpapersDir.endsWith("/data/wallpapers")).toBe(true);
    expect(config.webDistDir).toBeNull();
    expect(config.edition).toBe("self_hosted");
    expect(config.tenantId).toBeNull();
    expect(config.maps).toEqual(defaultMaps);
    expect(config.mcp).toEqual(defaultMcp);
  });

  it("reads PORT and KANSET_DATABASE_PATH", () => {
    const config = loadServerConfig({ PORT: "4000", KANSET_DATABASE_PATH: "/tmp/x.db" });
    expect(config).toEqual({
      port: 4000,
      databasePath: "/tmp/x.db",
      wallpapersDir: "/tmp/wallpapers",
      webDistDir: null,
      edition: "self_hosted",
      tenantId: null,
      maps: defaultMaps,
      mcp: defaultMcp,
    });
  });

  it("reads KANSET_WEB_DIST_DIR and resolves it when present", () => {
    const relative = loadServerConfig({ KANSET_WEB_DIST_DIR: "apps/web/dist" });
    expect(relative.webDistDir).toBe(`${process.cwd()}/apps/web/dist`);
    const explicit = loadServerConfig({ KANSET_WEB_DIST_DIR: "/srv/kanset/web" });
    expect(explicit.webDistDir).toBe("/srv/kanset/web");
    expect(loadServerConfig({ KANSET_WEB_DIST_DIR: "   " }).webDistDir).toBeNull();
  });

  it("loads edition and tenant configuration with strict validation", () => {
    expect(loadEditionConfig({})).toEqual({ edition: "self_hosted", tenantId: null });
    expect(loadEditionConfig({ KANSET_EDITION: "self_hosted" })).toEqual({
      edition: "self_hosted",
      tenantId: null,
    });
    expect(
      loadEditionConfig({ KANSET_EDITION: "self_hosted", KANSET_TENANT_ID: "acme-team-1" }),
    ).toEqual({
      edition: "self_hosted",
      tenantId: "acme-team-1",
    });
    expect(loadEditionConfig({ KANSET_EDITION: "cloud", KANSET_TENANT_ID: "acme" })).toEqual({
      edition: "cloud",
      tenantId: "acme",
    });

    const cloudConfig = loadServerConfig({
      KANSET_EDITION: "cloud",
      KANSET_TENANT_ID: "acme",
      KANSET_WEB_DIST_DIR: "/srv/web",
    });
    expect(cloudConfig.edition).toBe("cloud");
    expect(cloudConfig.tenantId).toBe("acme");
    expect(cloudConfig.webDistDir).toBe("/srv/web");

    expect(() => loadEditionConfig({ KANSET_EDITION: "cloud" })).toThrow("KANSET_TENANT_ID");
    expect(() => loadEditionConfig({ KANSET_EDITION: "multi_tenant" })).toThrow("KANSET_EDITION");
    for (const invalidTenantId of [
      "ab",
      "Upper",
      "-acme",
      "acme-",
      "acme_team",
      "acme team",
      `a${"b".repeat(64)}`,
    ]) {
      expect(() =>
        loadEditionConfig({ KANSET_EDITION: "cloud", KANSET_TENANT_ID: invalidTenantId }),
      ).toThrow("KANSET_TENANT_ID");
      expect(() =>
        loadEditionConfig({
          KANSET_EDITION: "self_hosted",
          KANSET_TENANT_ID: invalidTenantId,
        }),
      ).toThrow("KANSET_TENANT_ID");
    }
  });

  it("reports readiness from SQLite state", async () => {
    const healthyDb = openDatabase(":memory:");
    runMigrations(healthyDb);
    try {
      const healthy = createApp({
        db: healthyDb,
        edition: "cloud",
        tenantId: "acme",
      });
      const ready = await healthy.request("/api/ready");
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({
        status: "ready",
        edition: "cloud",
        tenantId: "acme",
      });
      const health = await healthy.request("/api/health");
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({
        name: "KanSet",
        version: "0.0.0",
        status: "ok",
      });
      const selfHosted = createApp({
        db: healthyDb,
        edition: "self_hosted",
        tenantId: null,
      });
      const selfHostedReady = await selfHosted.request("/api/ready");
      expect(selfHostedReady.status).toBe(200);
      expect(await selfHostedReady.json()).toEqual({
        status: "ready",
        edition: "self_hosted",
        tenantId: null,
      });
    } finally {
      healthyDb.close();
    }

    const missingDb = createApp();
    const missing = await missingDb.request("/api/ready");
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ status: "unavailable" });

    const closedDb = openDatabase(":memory:");
    runMigrations(closedDb);
    const failing = createApp({ db: closedDb });
    closedDb.close();
    const unavailable = await failing.request("/api/ready");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ status: "unavailable" });
  });

  it("reads KANSET_WALLPAPERS_DIR and resolves it", () => {
    const config = loadServerConfig({ KANSET_WALLPAPERS_DIR: "custom/wallpapers" });
    expect(config.wallpapersDir).toBe(`${process.cwd()}/custom/wallpapers`);
    const explicit = loadServerConfig({ KANSET_WALLPAPERS_DIR: "/var/data/walls" });
    expect(explicit.wallpapersDir).toBe("/var/data/walls");
  });

  it("enables maps and the geocoder only when configured", () => {
    const config = loadServerConfig({
      KANSET_GEOCODER_URL: "https://geo.example.test/",
      KANSET_MAP_TILES_URL: "https://tiles.example.test/{z}/{x}/{y}.png",
      KANSET_GEOCODER_PROVIDER: "nominatim",
      KANSET_GEOCODER_TIMEOUT_MS: "2500",
      KANSET_GEOCODER_CACHE_TTL_MS: "0",
      KANSET_GEOCODER_CACHE_MAX_ENTRIES: "50",
    });
    expect(config.maps).toEqual({
      enabled: true,
      geocoderEnabled: true,
      geocoderUrl: "https://geo.example.test",
      geocoderProvider: "nominatim",
      tilesUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      geocoderTimeoutMs: 2500,
      geocoderCacheTtlMs: 0,
      geocoderCacheMaxEntries: 50,
    });
  });

  it("can disable maps explicitly and keeps the geocoder off without a URL", () => {
    const disabled = loadMapsConfig({
      KANSET_MAPS_ENABLED: "false",
      KANSET_GEOCODER_URL: "https://geo.test",
    });
    expect(disabled.enabled).toBe(false);
    expect(disabled.geocoderEnabled).toBe(false);
    const tilesOnly = loadMapsConfig({ KANSET_MAP_TILES_URL: "https://tiles.test" });
    expect(tilesOnly.enabled).toBe(true);
    expect(tilesOnly.geocoderEnabled).toBe(false);
    expect(tilesOnly.tilesUrl).toBe("https://tiles.test");
  });

  it("rejects invalid map, geocoder and PORT values without leaking URLs", () => {
    expect(() => loadServerConfig({ PORT: "not-a-port" })).toThrow();
    expect(() => loadMapsConfig({ KANSET_GEOCODER_URL: "ftp://geo.test" })).toThrow(
      "Invalid KANSET_GEOCODER_URL: expected http or https URL",
    );
    expect(() => loadMapsConfig({ KANSET_MAP_TILES_URL: "not a url" })).toThrow(
      "Invalid KANSET_MAP_TILES_URL: invalid URL",
    );
    expect(() => loadMapsConfig({ KANSET_MAPS_ENABLED: "maybe" })).toThrow();
    expect(() => loadMapsConfig({ KANSET_GEOCODER_PROVIDER: "google" })).toThrow();
    expect(() => loadMapsConfig({ KANSET_GEOCODER_TIMEOUT_MS: "10" })).toThrow();
  });

  it("rejects URLs with embedded credentials and omits raw URLs from errors", () => {
    const cases: NodeJS.ProcessEnv[] = [
      { KANSET_GEOCODER_URL: "https://user:s3cr3t@geo.internal" },
      { KANSET_MAP_TILES_URL: "https://user:s3cr3t@tiles.internal/{z}/{x}/{y}.png" },
      { KANSET_MAP_TILES_URL: "https://t0k3n@tiles.internal/{z}/{x}/{y}.png" },
      { KANSET_MAP_TILES_URL: "https://:s3cr3t@tiles.internal/{z}/{x}/{y}.png" },
    ];
    for (const env of cases) {
      let message = "";
      try {
        loadMapsConfig(env);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("must not include credentials");
      expect(message).not.toContain("s3cr3t");
      expect(message).not.toContain("t0k3n");
      expect(message).not.toContain("internal");
    }

    let invalidUrlMessage = "";
    try {
      loadMapsConfig({ KANSET_GEOCODER_URL: "https://s3cr3t-host:badport" });
    } catch (error) {
      invalidUrlMessage = error instanceof Error ? error.message : String(error);
    }
    expect(invalidUrlMessage).toBe("Invalid KANSET_GEOCODER_URL: invalid URL");
    expect(invalidUrlMessage).not.toContain("s3cr3t");
  });

  it("rejects URLs with query or fragment and omits raw URLs from errors", () => {
    const cases: NodeJS.ProcessEnv[] = [
      { KANSET_GEOCODER_URL: "https://geo.internal/api?key=s3cr3t" },
      { KANSET_GEOCODER_URL: "https://geo.internal/api?" },
      { KANSET_GEOCODER_URL: "https://geo.internal/api#s3cr3t" },
      { KANSET_GEOCODER_URL: "https://geo.internal/api#" },
      { KANSET_MAP_TILES_URL: "https://tiles.internal/{z}/{x}/{y}.png?apiKey=s3cr3t" },
      { KANSET_MAP_TILES_URL: "https://tiles.internal/{z}/{x}/{y}.png?" },
      { KANSET_MAP_TILES_URL: "https://tiles.internal/{z}/{x}/{y}.png#s3cr3t" },
      { KANSET_MAP_TILES_URL: "https://tiles.internal/{z}/{x}/{y}.png#" },
    ];
    for (const env of cases) {
      let message = "";
      try {
        loadMapsConfig(env);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("must not include query or fragment");
      expect(message).not.toContain("s3cr3t");
      expect(message).not.toContain("internal");
    }
  });

  it("loads MCP config defaults, overrides, and rejects invalid values", () => {
    expect(loadMcpConfig({})).toEqual(defaultMcp);
    expect(
      loadMcpConfig({
        KANSET_MCP_WRITE_ENABLED: "true",
        KANSET_MCP_RATE_LIMIT_WINDOW_MS: "15000",
        KANSET_MCP_RATE_LIMIT_MAX_REQUESTS: "60",
        KANSET_MCP_RATE_LIMIT_MAX_WRITES: "10",
        KANSET_MCP_BODY_TIMEOUT_MS: "2500",
        KANSET_MCP_ALLOWED_ORIGINS: "https://app.example.test, http://localhost:5173",
      }),
    ).toEqual({
      writeEnabled: true,
      rateLimitWindowMs: 15000,
      rateLimitMaxRequests: 60,
      rateLimitMaxWrites: 10,
      bodyReadTimeoutMs: 2500,
      allowedOrigins: ["https://app.example.test", "http://localhost:5173"],
    });
    expect(() => loadMcpConfig({ KANSET_MCP_WRITE_ENABLED: "maybe" })).toThrow();
    expect(() => loadMcpConfig({ KANSET_MCP_RATE_LIMIT_WINDOW_MS: "500" })).toThrow();
    expect(() => loadMcpConfig({ KANSET_MCP_RATE_LIMIT_MAX_REQUESTS: "0" })).toThrow();
    expect(() => loadMcpConfig({ KANSET_MCP_RATE_LIMIT_MAX_WRITES: "-5" })).toThrow();
    expect(() => loadMcpConfig({ KANSET_MCP_BODY_TIMEOUT_MS: "10" })).toThrow();
    expect(() =>
      loadMcpConfig({ KANSET_MCP_ALLOWED_ORIGINS: "https://app.example.test/path" }),
    ).toThrow();
    expect(() => loadMcpConfig({ KANSET_MCP_ALLOWED_ORIGINS: "ftp://example.test" })).toThrow();
  });
});
