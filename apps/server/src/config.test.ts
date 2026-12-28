import { describe, expect, it } from "vitest";
import { loadMapsConfig, loadMcpConfig, loadServerConfig } from "./config";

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
  it("uses defaults when env is empty", () => {
    const config = loadServerConfig({});
    expect(config.port).toBe(3000);
    expect(config.databasePath.endsWith("/data/kanset.db")).toBe(true);
    expect(config.wallpapersDir.endsWith("/data/wallpapers")).toBe(true);
    expect(config.maps).toEqual(defaultMaps);
    expect(config.mcp).toEqual(defaultMcp);
  });

  it("reads PORT and KANSET_DATABASE_PATH", () => {
    const config = loadServerConfig({ PORT: "4000", KANSET_DATABASE_PATH: "/tmp/x.db" });
    expect(config).toEqual({
      port: 4000,
      databasePath: "/tmp/x.db",
      wallpapersDir: "/tmp/wallpapers",
      maps: defaultMaps,
      mcp: defaultMcp,
    });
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
