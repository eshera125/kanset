import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { TENANT_ID_PATTERN } from "../config";

export const CLOUD_DATA_DIR = "/var/lib/kanset";
export const CLOUD_DATABASE_PATH = `${CLOUD_DATA_DIR}/kanset.db`;
export const CLOUD_ATTACHMENTS_DIR = `${CLOUD_DATA_DIR}/attachments`;
export const CLOUD_WALLPAPERS_DIR = `${CLOUD_DATA_DIR}/wallpapers`;
export const CLOUD_WEB_DIST_DIR = "/app/apps/web/dist";
export const DEFAULT_CLOUD_IMAGE = "kanset/server:latest";
export const DEFAULT_CLOUD_PORT = 3000;
export const DEFAULT_CLOUD_BACKUP_INTERVAL_HOURS = 24;
export const DEFAULT_CLOUD_BACKUP_RETENTION = 7;

export const TENANT_MANIFEST_FILE = "tenant-manifest.json";
export const TENANT_ENV_TEMPLATE_FILE = ".env.template";
export const TENANT_COMPOSE_FILE = "docker-compose.yml";

const BACKUP_INSTANCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const IMAGE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;
const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const SECRET_KEY_PATTERN = /(?:SECRET|TOKEN|PASSWORD|PASSPHRASE|API_KEY|PRIVATE_KEY|CREDENTIAL)/i;

export type CloudProvisionErrorCode =
  | "invalid_tenant_id"
  | "invalid_domain"
  | "invalid_port"
  | "invalid_image"
  | "invalid_backup_schedule"
  | "invalid_output_dir"
  | "output_exists"
  | "invalid_bundle"
  | "invalid_manifest"
  | "invalid_env_template"
  | "invalid_compose"
  | "bundle_mismatch"
  | "secret_in_bundle";

export class CloudProvisionError extends Error {
  readonly code: CloudProvisionErrorCode;

  constructor(code: CloudProvisionErrorCode, message: string) {
    super(message);
    this.name = "CloudProvisionError";
    this.code = code;
  }
}

export interface TenantManifest {
  readonly schemaVersion: 1;
  readonly backupInstanceId: string;
  readonly edition: "cloud";
  readonly tenantId: string;
  readonly domain: string;
  readonly image: string;
  readonly port: number;
  readonly dataDir: string;
  readonly databasePath: string;
  readonly attachmentsDir: string;
  readonly wallpapersDir: string;
  readonly webDistDir: string;
  readonly backupIntervalHours: number;
  readonly backupRetention: number;
  readonly createdAt: string;
  readonly volumes: {
    readonly data: string;
    readonly database: string;
    readonly attachments: string;
    readonly wallpapers: string;
  };
}

export interface ProvisionSingleTenantOptions {
  readonly tenantId: string;
  readonly domain: string;
  readonly outputDir: string;
  readonly port?: number;
  readonly image?: string;
  readonly backupIntervalHours?: number;
  readonly backupRetention?: number;
  readonly overwrite?: boolean;
  readonly now?: () => Date;
}

export interface TenantBundleFiles {
  readonly manifest: string;
  readonly envTemplate: string;
  readonly compose: string;
}

export interface ProvisionedTenantBundle {
  readonly outputDir: string;
  readonly tenantId: string;
  readonly domain: string;
  readonly backupInstanceId: string;
  readonly manifest: TenantManifest;
  readonly files: TenantBundleFiles;
}

export interface TenantBundleValidation extends TenantManifest {
  readonly ok: true;
  readonly valid: true;
  readonly manifest: TenantManifest;
  readonly files: TenantBundleFiles;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isValidTenantId = (value: string): boolean =>
  typeof value === "string" && TENANT_ID_PATTERN.test(value);

export const isValidTenantDomain = (value: string): boolean => {
  if (typeof value !== "string" || value.length < 3 || value.length > 253) {
    return false;
  }
  if (!/^[a-z0-9.-]+$/.test(value)) {
    return false;
  }
  const labels = value.split(".");
  if (labels.length < 2) {
    return false;
  }
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) {
      return false;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) {
      return false;
    }
  }
  const tld = labels[labels.length - 1] ?? "";
  return /^[a-z]{2,63}$/.test(tld);
};

const assertTenantId = (tenantId: string): void => {
  if (!isValidTenantId(tenantId)) {
    throw new CloudProvisionError(
      "invalid_tenant_id",
      "Tenant id must match ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$",
    );
  }
};

const assertDomain = (domain: string): void => {
  if (!isValidTenantDomain(domain)) {
    throw new CloudProvisionError("invalid_domain", "Domain must be a strict lowercase hostname");
  }
};

const assertPort = (port: number): number => {
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new CloudProvisionError("invalid_port", "Port must be an integer between 1 and 65535");
  }
  return port;
};

const assertImage = (image: string): string => {
  if (typeof image !== "string" || !IMAGE_PATTERN.test(image)) {
    throw new CloudProvisionError("invalid_image", "Image reference contains invalid characters");
  }
  return image;
};

const assertBackupSchedule = (intervalHours: number, retention: number): void => {
  if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 8760) {
    throw new CloudProvisionError(
      "invalid_backup_schedule",
      "Backup interval hours must be an integer between 1 and 8760",
    );
  }
  if (!Number.isInteger(retention) || retention < 1 || retention > 10000) {
    throw new CloudProvisionError(
      "invalid_backup_schedule",
      "Backup retention must be an integer between 1 and 10000",
    );
  }
};

export const deriveBackupInstanceId = (tenantId: string, domain: string): string => {
  const digest = createHash("sha256").update(`${tenantId}\n${domain}`).digest("hex").slice(0, 12);
  return `kanset-${tenantId}-${digest}`;
};

const buildManifest = (
  tenantId: string,
  domain: string,
  port: number,
  image: string,
  backupIntervalHours: number,
  backupRetention: number,
  createdAt: string,
): TenantManifest => ({
  schemaVersion: 1,
  backupInstanceId: deriveBackupInstanceId(tenantId, domain),
  edition: "cloud",
  tenantId,
  domain,
  image,
  port,
  dataDir: CLOUD_DATA_DIR,
  databasePath: CLOUD_DATABASE_PATH,
  attachmentsDir: CLOUD_ATTACHMENTS_DIR,
  wallpapersDir: CLOUD_WALLPAPERS_DIR,
  webDistDir: CLOUD_WEB_DIST_DIR,
  backupIntervalHours,
  backupRetention,
  createdAt,
  volumes: {
    data: CLOUD_DATA_DIR,
    database: CLOUD_DATABASE_PATH,
    attachments: CLOUD_ATTACHMENTS_DIR,
    wallpapers: CLOUD_WALLPAPERS_DIR,
  },
});

const buildEnvTemplate = (manifest: TenantManifest): string =>
  [
    "# KanSet single-tenant Cloud environment template.",
    "# Copy to .env, fill operator secrets, and chmod 600 .env before deployment.",
    `KANSET_EDITION=${manifest.edition}`,
    `KANSET_TENANT_ID=${manifest.tenantId}`,
    `KANSET_BACKUP_INSTANCE_ID=${manifest.backupInstanceId}`,
    `PORT=${manifest.port}`,
    `KANSET_PUBLIC_URL=https://${manifest.domain}`,
    `KANSET_DATABASE_PATH=${manifest.databasePath}`,
    `KANSET_ATTACHMENTS_DIR=${manifest.attachmentsDir}`,
    `KANSET_WALLPAPERS_DIR=${manifest.wallpapersDir}`,
    `KANSET_WEB_DIST_DIR=${manifest.webDistDir}`,
    `KANSET_BACKUP_INTERVAL_HOURS=${manifest.backupIntervalHours}`,
    `KANSET_BACKUP_RETENTION=${manifest.backupRetention}`,
    "",
    "# Operator-managed secrets: leave empty in bundles; fill only in protected deployment env.",
    "SMTP_HOST=",
    "SMTP_PORT=",
    "SMTP_SECURE=",
    "SMTP_USER=",
    "SMTP_PASS=",
    "SMTP_FROM=",
    "KANSET_GOOGLE_CLIENT_ID=",
    "KANSET_GOOGLE_CLIENT_SECRET=",
    "KANSET_GOOGLE_REFRESH_TOKEN=",
    "KANSET_BACKUP_PASSPHRASE_FILE=",
    "",
  ].join("\n");

const buildCompose = (manifest: TenantManifest): string => {
  const serviceName = `kanset-${manifest.tenantId}`;
  const volumeName = `${serviceName}-data`;
  const healthUrl = `http://127.0.0.1:${manifest.port}/api/health`;
  const healthCommand =
    `fetch('${healthUrl}').then((r) => process.exit(r.ok ? 0 : 1))` +
    ".catch(() => process.exit(1))";
  return [
    "# Single-process deployment: one KanSet server per SQLite database and volume (D46).",
    "services:",
    `  ${serviceName}:`,
    `    image: ${manifest.image}`,
    `    container_name: ${serviceName}`,
    "    restart: unless-stopped",
    "    env_file:",
    "      - .env",
    "    ports:",
    `      - "${manifest.port}:${manifest.port}"`,
    "    volumes:",
    `      - ${volumeName}:${CLOUD_DATA_DIR}`,
    "    security_opt:",
    "      - no-new-privileges:true",
    "    healthcheck:",
    `      test: ["CMD", "node", "-e", "${healthCommand}"]`,
    "      interval: 30s",
    "      timeout: 5s",
    "      retries: 3",
    "      start_period: 15s",
    "    stop_grace_period: 30s",
    "",
    "volumes:",
    `  ${volumeName}:`,
    `    name: ${volumeName}`,
    "",
  ].join("\n");
};

const parseManifestFile = (content: string): TenantManifest => {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new CloudProvisionError("invalid_manifest", "tenant-manifest.json is not valid JSON");
  }
  if (!isRecord(raw)) {
    throw new CloudProvisionError(
      "invalid_manifest",
      "tenant-manifest.json must contain an object",
    );
  }
  const {
    schemaVersion,
    backupInstanceId,
    edition,
    tenantId,
    domain,
    image,
    port,
    dataDir,
    databasePath,
    attachmentsDir,
    wallpapersDir,
    webDistDir,
    backupIntervalHours,
    backupRetention,
    createdAt,
    volumes,
  } = raw;
  if (schemaVersion !== 1) {
    throw new CloudProvisionError("invalid_manifest", "Unsupported manifest schemaVersion");
  }
  if (edition !== "cloud") {
    throw new CloudProvisionError("invalid_manifest", "Manifest edition must be cloud");
  }
  if (typeof backupInstanceId !== "string" || !BACKUP_INSTANCE_ID_PATTERN.test(backupInstanceId)) {
    throw new CloudProvisionError("invalid_manifest", "Invalid manifest backupInstanceId");
  }
  if (typeof tenantId !== "string") {
    throw new CloudProvisionError("invalid_tenant_id", "Invalid manifest tenantId");
  }
  assertTenantId(tenantId);
  if (typeof domain !== "string") {
    throw new CloudProvisionError("invalid_domain", "Invalid manifest domain");
  }
  assertDomain(domain);
  if (backupInstanceId !== deriveBackupInstanceId(tenantId, domain)) {
    throw new CloudProvisionError(
      "invalid_manifest",
      "Manifest backupInstanceId does not match tenant and domain",
    );
  }
  if (typeof image !== "string") {
    throw new CloudProvisionError("invalid_image", "Invalid manifest image");
  }
  assertImage(image);
  if (typeof port !== "number") {
    throw new CloudProvisionError("invalid_port", "Invalid manifest port");
  }
  assertPort(port);
  if (typeof backupIntervalHours !== "number" || typeof backupRetention !== "number") {
    throw new CloudProvisionError("invalid_backup_schedule", "Invalid manifest backup schedule");
  }
  assertBackupSchedule(backupIntervalHours, backupRetention);
  if (
    dataDir !== CLOUD_DATA_DIR ||
    databasePath !== CLOUD_DATABASE_PATH ||
    attachmentsDir !== CLOUD_ATTACHMENTS_DIR ||
    wallpapersDir !== CLOUD_WALLPAPERS_DIR ||
    webDistDir !== CLOUD_WEB_DIST_DIR
  ) {
    throw new CloudProvisionError("invalid_manifest", "Manifest volume paths are unexpected");
  }
  if (
    !isRecord(volumes) ||
    volumes.data !== CLOUD_DATA_DIR ||
    volumes.database !== CLOUD_DATABASE_PATH ||
    volumes.attachments !== CLOUD_ATTACHMENTS_DIR ||
    volumes.wallpapers !== CLOUD_WALLPAPERS_DIR
  ) {
    throw new CloudProvisionError("invalid_manifest", "Manifest volumes are inconsistent");
  }
  if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) {
    throw new CloudProvisionError("invalid_manifest", "Manifest createdAt is invalid");
  }
  return {
    schemaVersion,
    backupInstanceId,
    edition,
    tenantId,
    domain,
    image,
    port,
    dataDir,
    databasePath,
    attachmentsDir,
    wallpapersDir,
    webDistDir,
    backupIntervalHours,
    backupRetention,
    createdAt,
    volumes: {
      data: volumes.data as string,
      database: volumes.database as string,
      attachments: volumes.attachments as string,
      wallpapers: volumes.wallpapers as string,
    },
  };
};

const parseEnvTemplateFile = (content: string): Map<string, string> => {
  const entries = new Map<string, string>();
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      throw new CloudProvisionError("invalid_env_template", "Invalid line in .env.template");
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      throw new CloudProvisionError("invalid_env_template", "Invalid key in .env.template");
    }
    if (entries.has(key)) {
      throw new CloudProvisionError(
        "invalid_env_template",
        `Duplicate key in .env.template: ${key}`,
      );
    }
    entries.set(key, value);
  }
  return entries;
};

const isSecretEnvKey = (key: string): boolean => {
  if (key.endsWith("_FILE")) {
    return false;
  }
  if (key === "SMTP_USER" || key === "SMTP_PASS") {
    return true;
  }
  return SECRET_KEY_PATTERN.test(key);
};

const expectEnvValue = (entries: Map<string, string>, key: string, expected: string): void => {
  const actual = entries.get(key);
  if (actual === undefined) {
    throw new CloudProvisionError("bundle_mismatch", `.env.template is missing ${key}`);
  }
  if (actual !== expected) {
    throw new CloudProvisionError(
      "bundle_mismatch",
      `.env.template ${key} does not match tenant-manifest.json`,
    );
  }
};

const parseComposeSectionKeys = (content: string, section: string): string[] => {
  const keys: string[] = [];
  let inSection = false;
  for (const line of content.split(/\r?\n/)) {
    if (!inSection) {
      if (line === `${section}:`) {
        inSection = true;
      }
      continue;
    }
    if (line.trim().length === 0 || line.trim().startsWith("#")) {
      continue;
    }
    if (!line.startsWith(" ")) {
      break;
    }
    const match = /^ {2}([A-Za-z0-9._-]+):\s*$/.exec(line);
    if (match?.[1]) {
      keys.push(match[1]);
    }
  }
  return keys;
};

const validateComposeFile = (content: string, manifest: TenantManifest): void => {
  const serviceName = `kanset-${manifest.tenantId}`;
  const volumeName = `${serviceName}-data`;
  const serviceKeys = parseComposeSectionKeys(content, "services");
  if (serviceKeys.length !== 1 || serviceKeys[0] !== serviceName) {
    throw new CloudProvisionError(
      "invalid_compose",
      "Compose must define exactly one isolated single-tenant service",
    );
  }
  const volumeKeys = parseComposeSectionKeys(content, "volumes");
  if (volumeKeys.length !== 1 || volumeKeys[0] !== volumeName) {
    throw new CloudProvisionError(
      "invalid_compose",
      "Compose must define exactly one isolated tenant volume",
    );
  }
  const requiredFragments = [
    `image: ${manifest.image}`,
    `container_name: ${serviceName}`,
    "env_file:",
    "- .env",
    `${manifest.port}:${manifest.port}`,
    `${volumeName}:${CLOUD_DATA_DIR}`,
    "security_opt:",
    "no-new-privileges:true",
    "healthcheck:",
    `http://127.0.0.1:${manifest.port}/api/health`,
  ];
  for (const fragment of requiredFragments) {
    if (!content.includes(fragment)) {
      throw new CloudProvisionError(
        "invalid_compose",
        `Compose is missing required configuration: ${fragment}`,
      );
    }
  }
  if (content.includes("no-new-privileges:false") || /privileged:\s*true/.test(content)) {
    throw new CloudProvisionError("invalid_compose", "Compose must not weaken container isolation");
  }
};

const readBundleFile = (dir: string, fileName: string): string => {
  try {
    return readFileSync(join(dir, fileName), "utf8");
  } catch {
    throw new CloudProvisionError(
      "invalid_bundle",
      `Missing or unreadable bundle file: ${fileName}`,
    );
  }
};

export const provisionSingleTenantInstance = (
  options: ProvisionSingleTenantOptions,
): ProvisionedTenantBundle => {
  assertTenantId(options.tenantId);
  assertDomain(options.domain);
  const port = assertPort(options.port ?? DEFAULT_CLOUD_PORT);
  const image = assertImage(options.image ?? DEFAULT_CLOUD_IMAGE);
  const backupIntervalHours = options.backupIntervalHours ?? DEFAULT_CLOUD_BACKUP_INTERVAL_HOURS;
  const backupRetention = options.backupRetention ?? DEFAULT_CLOUD_BACKUP_RETENTION;
  assertBackupSchedule(backupIntervalHours, backupRetention);
  if (typeof options.outputDir !== "string" || options.outputDir.trim().length === 0) {
    throw new CloudProvisionError("invalid_output_dir", "Output directory is required");
  }
  const outputDir = resolve(options.outputDir);
  if (outputDir === resolve(sep) || outputDir === resolve(".")) {
    throw new CloudProvisionError("invalid_output_dir", "Refusing unsafe output directory");
  }
  if (existsSync(outputDir) && options.overwrite !== true) {
    throw new CloudProvisionError(
      "output_exists",
      "Output directory already exists; pass overwrite: true to replace it",
    );
  }
  const now = options.now ?? (() => new Date());
  const createdAt = now().toISOString();
  const manifest = buildManifest(
    options.tenantId,
    options.domain,
    port,
    image,
    backupIntervalHours,
    backupRetention,
    createdAt,
  );
  const envTemplate = buildEnvTemplate(manifest);
  const compose = buildCompose(manifest);

  if (existsSync(outputDir)) {
    rmSync(outputDir, { recursive: true, force: true });
  }
  mkdirSync(outputDir, { recursive: true });
  const files: TenantBundleFiles = {
    manifest: join(outputDir, TENANT_MANIFEST_FILE),
    envTemplate: join(outputDir, TENANT_ENV_TEMPLATE_FILE),
    compose: join(outputDir, TENANT_COMPOSE_FILE),
  };
  writeFileSync(files.manifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(files.compose, compose, "utf8");
  writeFileSync(files.envTemplate, envTemplate, { encoding: "utf8", mode: 0o600 });
  chmodSync(files.envTemplate, 0o600);

  return {
    outputDir,
    tenantId: manifest.tenantId,
    domain: manifest.domain,
    backupInstanceId: manifest.backupInstanceId,
    manifest,
    files,
  };
};

export const validateTenantBundle = (dir: string): TenantBundleValidation => {
  const rootDir = resolve(dir);
  const manifestContent = readBundleFile(rootDir, TENANT_MANIFEST_FILE);
  const envContent = readBundleFile(rootDir, TENANT_ENV_TEMPLATE_FILE);
  const composeContent = readBundleFile(rootDir, TENANT_COMPOSE_FILE);
  const manifest = parseManifestFile(manifestContent);
  const env = parseEnvTemplateFile(envContent);
  for (const [key, value] of env) {
    if (isSecretEnvKey(key) && value.length > 0) {
      throw new CloudProvisionError(
        "secret_in_bundle",
        `Bundle must not contain non-empty secret value for ${key}`,
      );
    }
  }
  expectEnvValue(env, "KANSET_EDITION", manifest.edition);
  expectEnvValue(env, "KANSET_TENANT_ID", manifest.tenantId);
  expectEnvValue(env, "KANSET_BACKUP_INSTANCE_ID", manifest.backupInstanceId);
  expectEnvValue(env, "PORT", String(manifest.port));
  expectEnvValue(env, "KANSET_PUBLIC_URL", `https://${manifest.domain}`);
  expectEnvValue(env, "KANSET_DATABASE_PATH", manifest.databasePath);
  expectEnvValue(env, "KANSET_ATTACHMENTS_DIR", manifest.attachmentsDir);
  expectEnvValue(env, "KANSET_WALLPAPERS_DIR", manifest.wallpapersDir);
  expectEnvValue(env, "KANSET_WEB_DIST_DIR", manifest.webDistDir);
  expectEnvValue(env, "KANSET_BACKUP_INTERVAL_HOURS", String(manifest.backupIntervalHours));
  expectEnvValue(env, "KANSET_BACKUP_RETENTION", String(manifest.backupRetention));
  validateComposeFile(composeContent, manifest);
  return {
    ...manifest,
    ok: true,
    valid: true,
    manifest,
    files: {
      manifest: join(rootDir, TENANT_MANIFEST_FILE),
      envTemplate: join(rootDir, TENANT_ENV_TEMPLATE_FILE),
      compose: join(rootDir, TENANT_COMPOSE_FILE),
    },
  };
};
