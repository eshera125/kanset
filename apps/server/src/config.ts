import { dirname, join, resolve } from "node:path";
import {
  validateEntitlementsUpdate,
  type EntitlementsUpdate,
  type SubscriptionStatus,
} from "@kanset/shared";
import { loadDatabaseConfig } from "./db/config";

export type GeocoderProvider = "photon" | "nominatim";
export type ServerEdition = "self_hosted" | "cloud";

export const DEFAULT_SERVER_EDITION: ServerEdition = "self_hosted";
export const TENANT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

export interface EditionConfig {
  readonly edition: ServerEdition;
  readonly tenantId: string | null;
}

export interface MapsConfig {
  readonly enabled: boolean;
  readonly geocoderEnabled: boolean;
  readonly geocoderUrl: string | null;
  readonly geocoderProvider: GeocoderProvider;
  readonly tilesUrl: string | null;
  readonly geocoderTimeoutMs: number;
  readonly geocoderCacheTtlMs: number;
  readonly geocoderCacheMaxEntries: number;
}

export interface McpConfig {
  readonly writeEnabled: boolean;
  readonly rateLimitWindowMs: number;
  readonly rateLimitMaxRequests: number;
  readonly rateLimitMaxWrites: number;
  readonly bodyReadTimeoutMs: number;
  readonly allowedOrigins: readonly string[];
}

export interface ServerConfig {
  readonly port: number;
  readonly databasePath: string;
  readonly wallpapersDir: string;
  readonly webDistDir: string | null;
  readonly edition: ServerEdition;
  readonly tenantId: string | null;
  readonly maps: MapsConfig;
  readonly mcp: McpConfig;
}

export const DEFAULT_GEOCODER_TIMEOUT_MS = 4000;
export const DEFAULT_GEOCODER_CACHE_TTL_MS = 300_000;
export const DEFAULT_GEOCODER_CACHE_MAX_ENTRIES = 200;

export const DEFAULT_MCP_WRITE_ENABLED = false;
export const DEFAULT_MCP_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_MCP_RATE_LIMIT_MAX_REQUESTS = 120;
export const DEFAULT_MCP_RATE_LIMIT_MAX_WRITES = 30;
export const DEFAULT_MCP_BODY_READ_TIMEOUT_MS = 10_000;

const parseBooleanEnv = (raw: string | undefined, name: string): boolean | undefined => {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  throw new Error(`Invalid ${name}: ${raw}`);
};

const parseOptionalUrl = (raw: string | undefined, name: string): string | null => {
  if (raw === undefined || raw.trim().length === 0) {
    return null;
  }
  const value = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid ${name}: invalid URL`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname.length === 0
  ) {
    throw new Error(`Invalid ${name}: expected http or https URL`);
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error(`Invalid ${name}: URL must not include credentials`);
  }
  if (
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    value.includes("?") ||
    value.includes("#")
  ) {
    throw new Error(`Invalid ${name}: URL must not include query or fragment`);
  }
  return value.replace(/\/+$/, "");
};

const parseIntegerEnv = (
  raw: string | undefined,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return value;
};

const parseGeocoderProvider = (raw: string | undefined): GeocoderProvider => {
  if (raw === undefined || raw.trim().length === 0) {
    return "photon";
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "photon" || normalized === "nominatim") {
    return normalized;
  }
  throw new Error(`Invalid KANSET_GEOCODER_PROVIDER: ${raw}`);
};

export const loadMapsConfig = (env: NodeJS.ProcessEnv = process.env): MapsConfig => {
  const geocoderUrl = parseOptionalUrl(env.KANSET_GEOCODER_URL, "KANSET_GEOCODER_URL");
  const tilesUrl = parseOptionalUrl(env.KANSET_MAP_TILES_URL, "KANSET_MAP_TILES_URL");
  const explicitEnabled = parseBooleanEnv(env.KANSET_MAPS_ENABLED, "KANSET_MAPS_ENABLED");
  const enabled = explicitEnabled ?? (geocoderUrl !== null || tilesUrl !== null);
  return {
    enabled,
    geocoderEnabled: enabled && geocoderUrl !== null,
    geocoderUrl,
    geocoderProvider: parseGeocoderProvider(env.KANSET_GEOCODER_PROVIDER),
    tilesUrl,
    geocoderTimeoutMs: parseIntegerEnv(
      env.KANSET_GEOCODER_TIMEOUT_MS,
      "KANSET_GEOCODER_TIMEOUT_MS",
      DEFAULT_GEOCODER_TIMEOUT_MS,
      100,
      30_000,
    ),
    geocoderCacheTtlMs: parseIntegerEnv(
      env.KANSET_GEOCODER_CACHE_TTL_MS,
      "KANSET_GEOCODER_CACHE_TTL_MS",
      DEFAULT_GEOCODER_CACHE_TTL_MS,
      0,
      86_400_000,
    ),
    geocoderCacheMaxEntries: parseIntegerEnv(
      env.KANSET_GEOCODER_CACHE_MAX_ENTRIES,
      "KANSET_GEOCODER_CACHE_MAX_ENTRIES",
      DEFAULT_GEOCODER_CACHE_MAX_ENTRIES,
      1,
      10_000,
    ),
  };
};

const parseAllowedOriginsEnv = (raw: string | undefined, name: string): readonly string[] => {
  if (raw === undefined || raw.trim().length === 0) {
    return [];
  }
  const origins: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid ${name}: invalid origin`);
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.hostname.length === 0 ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.pathname !== "/" ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      throw new Error(`Invalid ${name}: expected bare http or https origin`);
    }
    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin);
      origins.push(parsed.origin);
    }
  }
  return origins;
};

export const loadMcpConfig = (env: NodeJS.ProcessEnv = process.env): McpConfig => {
  const writeEnabled =
    parseBooleanEnv(env.KANSET_MCP_WRITE_ENABLED, "KANSET_MCP_WRITE_ENABLED") ??
    DEFAULT_MCP_WRITE_ENABLED;
  return {
    writeEnabled,
    rateLimitWindowMs: parseIntegerEnv(
      env.KANSET_MCP_RATE_LIMIT_WINDOW_MS,
      "KANSET_MCP_RATE_LIMIT_WINDOW_MS",
      DEFAULT_MCP_RATE_LIMIT_WINDOW_MS,
      1_000,
      3_600_000,
    ),
    rateLimitMaxRequests: parseIntegerEnv(
      env.KANSET_MCP_RATE_LIMIT_MAX_REQUESTS,
      "KANSET_MCP_RATE_LIMIT_MAX_REQUESTS",
      DEFAULT_MCP_RATE_LIMIT_MAX_REQUESTS,
      1,
      10_000,
    ),
    rateLimitMaxWrites: parseIntegerEnv(
      env.KANSET_MCP_RATE_LIMIT_MAX_WRITES,
      "KANSET_MCP_RATE_LIMIT_MAX_WRITES",
      DEFAULT_MCP_RATE_LIMIT_MAX_WRITES,
      1,
      10_000,
    ),
    bodyReadTimeoutMs: parseIntegerEnv(
      env.KANSET_MCP_BODY_TIMEOUT_MS,
      "KANSET_MCP_BODY_TIMEOUT_MS",
      DEFAULT_MCP_BODY_READ_TIMEOUT_MS,
      50,
      120_000,
    ),
    allowedOrigins: parseAllowedOriginsEnv(
      env.KANSET_MCP_ALLOWED_ORIGINS,
      "KANSET_MCP_ALLOWED_ORIGINS",
    ),
  };
};

export const loadWebDistDir = (env: NodeJS.ProcessEnv = process.env): string | null => {
  const configured = env.KANSET_WEB_DIST_DIR?.trim();
  if (!configured) {
    return null;
  }
  return resolve(configured);
};

const parseEditionEnv = (raw: string | undefined): ServerEdition => {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_SERVER_EDITION;
  }
  const normalized = raw.trim();
  if (normalized === "self_hosted" || normalized === "cloud") {
    return normalized;
  }
  throw new Error(`Invalid KANSET_EDITION: ${raw}`);
};

const parseTenantIdEnv = (raw: string | undefined): string | null => {
  if (raw === undefined || raw.trim().length === 0) {
    return null;
  }
  const value = raw.trim();
  if (!TENANT_ID_PATTERN.test(value)) {
    throw new Error(`Invalid KANSET_TENANT_ID: ${raw}`);
  }
  return value;
};

export const loadEditionConfig = (env: NodeJS.ProcessEnv = process.env): EditionConfig => {
  const edition = parseEditionEnv(env.KANSET_EDITION);
  const tenantId = parseTenantIdEnv(env.KANSET_TENANT_ID);
  if (edition === "cloud" && tenantId === null) {
    throw new Error("Invalid KANSET_TENANT_ID: required when KANSET_EDITION=cloud");
  }
  return { edition, tenantId };
};

export const loadCloudEntitlements = (env: NodeJS.ProcessEnv = process.env): EntitlementsUpdate => {
  const optionalLimit = (raw: string | undefined, name: string, min: number): number | null => {
    if (raw === undefined || raw.trim() === "") return null;
    return parseIntegerEnv(raw, name, 0, min, Number.MAX_SAFE_INTEGER);
  };
  const snapshot: EntitlementsUpdate = {
    planId: env.KANSET_CLOUD_PLAN_ID?.trim() || "cloud",
    billingCycle: "monthly",
    status: (env.KANSET_CLOUD_SUBSCRIPTION_STATUS?.trim() || "active") as SubscriptionStatus,
    seatLimit: optionalLimit(env.KANSET_CLOUD_SEAT_LIMIT, "KANSET_CLOUD_SEAT_LIMIT", 1),
    storageLimitBytes: optionalLimit(
      env.KANSET_CLOUD_STORAGE_LIMIT_BYTES,
      "KANSET_CLOUD_STORAGE_LIMIT_BYTES",
      0,
    ),
    currentPeriodEnd: env.KANSET_CLOUD_PERIOD_END?.trim() || null,
  };
  if (!validateEntitlementsUpdate(snapshot).ok) {
    throw new Error("Invalid cloud entitlement configuration");
  }
  return snapshot;
};

export const loadWallpapersDir = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env.KANSET_WALLPAPERS_DIR?.trim();
  if (configured) {
    return resolve(configured);
  }
  return join(dirname(loadDatabaseConfig(env).path), "wallpapers");
};

export const loadServerConfig = (env: NodeJS.ProcessEnv = process.env): ServerConfig => {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }
  const databasePath = loadDatabaseConfig(env).path;
  const editionConfig = loadEditionConfig(env);
  return {
    port,
    databasePath,
    wallpapersDir: loadWallpapersDir(env),
    webDistDir: loadWebDistDir(env),
    edition: editionConfig.edition,
    tenantId: editionConfig.tenantId,
    maps: loadMapsConfig(env),
    mcp: loadMcpConfig(env),
  };
};
