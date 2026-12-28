import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCloudCliArgs, runCloudCli } from "./cli";
import {
  CLOUD_ATTACHMENTS_DIR,
  CLOUD_DATA_DIR,
  CLOUD_DATABASE_PATH,
  CLOUD_WALLPAPERS_DIR,
  CLOUD_WEB_DIST_DIR,
  CloudProvisionError,
  DEFAULT_CLOUD_IMAGE,
  TENANT_ENV_TEMPLATE_FILE,
  TENANT_MANIFEST_FILE,
  deriveBackupInstanceId,
  provisionSingleTenantInstance,
  validateTenantBundle,
  type ProvisionSingleTenantOptions,
  type TenantManifest,
} from "./provision";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-cloud-"));
  tempDirs.push(dir);
  return dir;
};

const FIXED_NOW = () => new Date("2026-08-01T10:00:00.000Z");

const baseOptions = (outputDir: string): ProvisionSingleTenantOptions => ({
  tenantId: "acme",
  domain: "app.acme.example",
  outputDir,
  now: FIXED_NOW,
});

const createBundle = (
  overrides: Partial<ProvisionSingleTenantOptions> = {},
): {
  outputDir: string;
  manifest: TenantManifest;
  manifestPath: string;
  envPath: string;
  composePath: string;
} => {
  const outputDir = overrides.outputDir ?? join(makeTempDir(), "bundle");
  const result = provisionSingleTenantInstance({ ...baseOptions(outputDir), ...overrides });
  return {
    outputDir,
    manifest: result.manifest,
    manifestPath: result.files.manifest,
    envPath: result.files.envTemplate,
    composePath: result.files.compose,
  };
};

const expectProvisionError = (
  overrides: Partial<ProvisionSingleTenantOptions>,
  code: string,
): void => {
  const outputDir = join(makeTempDir(), "bundle");
  try {
    provisionSingleTenantInstance({ ...baseOptions(outputDir), ...overrides });
    throw new Error("Expected provisioning to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(CloudProvisionError);
    expect((error as CloudProvisionError).code).toBe(code);
  }
};

const replaceEnvLine = (envPath: string, key: string, value: string): void => {
  const content = readFileSync(envPath, "utf8");
  const pattern = new RegExp(`^${key}=.*$`, "m");
  writeFileSync(envPath, content.replace(pattern, `${key}=${value}`), { mode: 0o600 });
};

const appendEnvLine = (envPath: string, line: string): void => {
  const content = readFileSync(envPath, "utf8");
  writeFileSync(envPath, `${content}${line}\n`, { mode: 0o600 });
};

describe("single-tenant Cloud provisioning", () => {
  it("creates an isolated deterministic bundle with secure env template mode", () => {
    const { outputDir, manifest, manifestPath, envPath, composePath } = createBundle({
      port: 3100,
      image: "ghcr.io/acme/kanset:1.2.3",
      backupIntervalHours: 12,
      backupRetention: 5,
    });

    expect(manifest).toMatchObject({
      schemaVersion: 1,
      edition: "cloud",
      tenantId: "acme",
      domain: "app.acme.example",
      image: "ghcr.io/acme/kanset:1.2.3",
      port: 3100,
      dataDir: CLOUD_DATA_DIR,
      databasePath: CLOUD_DATABASE_PATH,
      attachmentsDir: CLOUD_ATTACHMENTS_DIR,
      wallpapersDir: CLOUD_WALLPAPERS_DIR,
      webDistDir: CLOUD_WEB_DIST_DIR,
      backupIntervalHours: 12,
      backupRetention: 5,
      createdAt: "2026-08-01T10:00:00.000Z",
    });
    expect(manifest.backupInstanceId).toBe(deriveBackupInstanceId("acme", "app.acme.example"));
    expect(manifest.backupInstanceId).toMatch(/^kanset-acme-[a-f0-9]{12}$/);
    expect(manifest.volumes).toEqual({
      data: CLOUD_DATA_DIR,
      database: CLOUD_DATABASE_PATH,
      attachments: CLOUD_ATTACHMENTS_DIR,
      wallpapers: CLOUD_WALLPAPERS_DIR,
    });

    expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toEqual(manifest);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    const env = readFileSync(envPath, "utf8");
    expect(env).toContain("KANSET_EDITION=cloud");
    expect(env).toContain("KANSET_TENANT_ID=acme");
    expect(env).toContain(`KANSET_BACKUP_INSTANCE_ID=${manifest.backupInstanceId}`);
    expect(env).toContain("KANSET_DATABASE_PATH=/var/lib/kanset/kanset.db");
    expect(env).toContain("KANSET_ATTACHMENTS_DIR=/var/lib/kanset/attachments");
    expect(env).toContain("KANSET_WALLPAPERS_DIR=/var/lib/kanset/wallpapers");
    expect(env).toContain("KANSET_WEB_DIST_DIR=/app/apps/web/dist");
    expect(env).toContain("KANSET_PUBLIC_URL=https://app.acme.example");
    expect(env).toContain("SMTP_PASS=\n");
    expect(env).toContain("KANSET_GOOGLE_CLIENT_SECRET=\n");
    expect(env).toContain("KANSET_GOOGLE_REFRESH_TOKEN=\n");
    expect(env).toContain("KANSET_BACKUP_PASSPHRASE_FILE=\n");

    const compose = readFileSync(composePath, "utf8");
    expect(compose).toContain("  kanset-acme:");
    expect(compose).toContain("    container_name: kanset-acme");
    expect(compose).toContain("    image: ghcr.io/acme/kanset:1.2.3");
    expect(compose).toContain("      - .env");
    expect(compose).toContain('      - "3100:3100"');
    expect(compose).toContain("      - kanset-acme-data:/var/lib/kanset");
    expect(compose).toContain("      - no-new-privileges:true");
    expect(compose).toContain('      test: ["CMD", "node", "-e",');
    expect(compose).toContain("http://127.0.0.1:3100/api/health");
    expect(compose).toContain("  kanset-acme-data:");
    expect(readFileSync(join(outputDir, TENANT_MANIFEST_FILE), "utf8")).toContain('"domain"');

    const validation = validateTenantBundle(outputDir);
    expect(validation.ok).toBe(true);
    expect(validation.valid).toBe(true);
    expect(validation.tenantId).toBe("acme");
    expect(validation.domain).toBe("app.acme.example");
    expect(validation.backupInstanceId).toBe(manifest.backupInstanceId);
    expect(validation.manifest).toEqual(manifest);
  });

  it("uses defaults, unique isolated names and deterministic backup ids", () => {
    const firstDir = join(makeTempDir(), "first");
    const secondDir = join(makeTempDir(), "second");
    const first = provisionSingleTenantInstance({
      tenantId: "alpha",
      domain: "app.alpha.example",
      outputDir: firstDir,
      now: FIXED_NOW,
    });
    const repeated = provisionSingleTenantInstance({
      tenantId: "alpha",
      domain: "app.alpha.example",
      outputDir: secondDir,
      now: FIXED_NOW,
    });
    const otherDir = join(makeTempDir(), "other");
    const other = provisionSingleTenantInstance({
      tenantId: "beta",
      domain: "app.beta.example",
      outputDir: otherDir,
      now: FIXED_NOW,
    });

    expect(first.manifest.port).toBe(3000);
    expect(first.manifest.image).toBe(DEFAULT_CLOUD_IMAGE);
    expect(first.manifest.backupIntervalHours).toBe(24);
    expect(first.manifest.backupRetention).toBe(7);
    expect(first.backupInstanceId).toBe(repeated.backupInstanceId);
    expect(first.backupInstanceId).not.toBe(other.backupInstanceId);
    expect(readFileSync(first.files.compose, "utf8")).toContain("  kanset-alpha:");
    expect(readFileSync(first.files.compose, "utf8")).toContain(
      "      - kanset-alpha-data:/var/lib/kanset",
    );
    expect(readFileSync(other.files.compose, "utf8")).toContain("  kanset-beta:");
    expect(readFileSync(other.files.compose, "utf8")).toContain(
      "      - kanset-beta-data:/var/lib/kanset",
    );
    expect(validateTenantBundle(firstDir).backupInstanceId).toBe(first.backupInstanceId);
    expect(validateTenantBundle(otherDir).backupInstanceId).toBe(other.backupInstanceId);
  });

  it("rejects invalid tenant ids, domains, ports, images and backup options", () => {
    for (const tenantId of [
      "ab",
      "Acme",
      "-acme",
      "acme-",
      "acme_team",
      "acme team",
      "a".repeat(65),
    ]) {
      expectProvisionError({ tenantId }, "invalid_tenant_id");
    }
    for (const domain of [
      "https://app.acme.example",
      "APP.acme.example",
      "app acme.example",
      "localhost",
      "app..acme.example",
      "-app.acme.example",
      "app.acme.example.",
      "app.acme.example/path",
      "app.acme.example:443",
      `${"a".repeat(64)}.acme.example`,
    ]) {
      expectProvisionError({ domain }, "invalid_domain");
    }
    for (const port of [0, 65536, 3.5]) {
      expectProvisionError({ port }, "invalid_port");
    }
    for (const image of ["", "bad image", "image\nRUN true", "image$tag"]) {
      expectProvisionError({ image }, "invalid_image");
    }
    expectProvisionError({ backupIntervalHours: 0 }, "invalid_backup_schedule");
    expectProvisionError({ backupIntervalHours: 9000 }, "invalid_backup_schedule");
    expectProvisionError({ backupRetention: 0 }, "invalid_backup_schedule");
    expectProvisionError({ backupRetention: 10001 }, "invalid_backup_schedule");
    expectProvisionError({ outputDir: " " }, "invalid_output_dir");
    expectProvisionError({ outputDir: "." }, "invalid_output_dir");
  });

  it("refuses to overwrite an existing output directory unless overwrite is true", () => {
    const outputDir = join(makeTempDir(), "bundle");
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(join(outputDir, "keep.txt"), "existing work");

    expectProvisionError({ outputDir, overwrite: false }, "output_exists");
    expect(readFileSync(join(outputDir, "keep.txt"), "utf8")).toBe("existing work");

    const result = provisionSingleTenantInstance({
      ...baseOptions(outputDir),
      overwrite: true,
    });
    expect(result.outputDir).toBe(outputDir);
    expect(validateTenantBundle(outputDir).tenantId).toBe("acme");
  });

  it("rejects manifest, env and compose mismatches", () => {
    const tenantBundle = createBundle();
    const manifest = JSON.parse(readFileSync(tenantBundle.manifestPath, "utf8"));
    manifest.tenantId = "other";
    writeFileSync(tenantBundle.manifestPath, JSON.stringify(manifest, null, 2));
    expect(() => validateTenantBundle(tenantBundle.outputDir)).toThrow(
      /does not match|mismatch|tenant/,
    );

    const mismatchedManifestBackupId = createBundle();
    const mismatchedManifest = JSON.parse(
      readFileSync(mismatchedManifestBackupId.manifestPath, "utf8"),
    );
    mismatchedManifest.backupInstanceId = "kanset-acme-deadbeef";
    writeFileSync(
      mismatchedManifestBackupId.manifestPath,
      `${JSON.stringify(mismatchedManifest, null, 2)}\n`,
    );
    expect(() => validateTenantBundle(mismatchedManifestBackupId.outputDir)).toThrow(
      "backupInstanceId",
    );

    const backupBundle = createBundle();
    replaceEnvLine(backupBundle.envPath, "KANSET_TENANT_ID", "other");
    expect(() => validateTenantBundle(backupBundle.outputDir)).toThrow(/does not match/);

    const backupIdBundle = createBundle();
    replaceEnvLine(backupIdBundle.envPath, "KANSET_BACKUP_INSTANCE_ID", "kanset-acme-deadbeef");
    expect(() => validateTenantBundle(backupIdBundle.outputDir)).toThrow(/does not match/);

    const composeBundle = createBundle();
    const compose = readFileSync(composeBundle.composePath, "utf8");
    writeFileSync(
      composeBundle.composePath,
      compose.replace("no-new-privileges:true", "no-new-privileges:false"),
    );
    expect(() => validateTenantBundle(composeBundle.outputDir)).toThrow("Compose");

    const extraServiceBundle = createBundle();
    const extraCompose = readFileSync(extraServiceBundle.composePath, "utf8");
    writeFileSync(
      extraServiceBundle.composePath,
      extraCompose.replace("volumes:\n", "  other:\n    image: evil:latest\n\nvolumes:\n"),
    );
    expect(() => validateTenantBundle(extraServiceBundle.outputDir)).toThrow("Compose");

    const wrongImageBundle = createBundle();
    const wrongImageCompose = readFileSync(wrongImageBundle.composePath, "utf8");
    writeFileSync(
      wrongImageBundle.composePath,
      wrongImageCompose.replace("kanset/server:latest", "evil/image:latest"),
    );
    expect(() => validateTenantBundle(wrongImageBundle.outputDir)).toThrow("Compose");

    const missingFileBundle = createBundle();
    rmSync(missingFileBundle.composePath);
    expect(() => validateTenantBundle(missingFileBundle.outputDir)).toThrow(
      "Missing or unreadable bundle file",
    );
  });

  it("rejects bundles with non-empty secret values without leaking them", () => {
    const cases: Array<[string, string]> = [
      ["SMTP_PASS", "smtp-secret-value"],
      ["SMTP_USER", "smtp-user-value"],
      ["KANSET_GOOGLE_CLIENT_SECRET", "client-secret-value"],
      ["KANSET_GOOGLE_REFRESH_TOKEN", "refresh-token-value"],
      ["KANSET_BACKUP_PASSPHRASE", "passphrase-value"],
    ];
    for (const [key, value] of cases) {
      const bundle = createBundle();
      const env = readFileSync(bundle.envPath, "utf8");
      if (env.includes(`${key}=`)) {
        replaceEnvLine(bundle.envPath, key, value);
      } else {
        appendEnvLine(bundle.envPath, `${key}=${value}`);
      }
      let message = "";
      try {
        validateTenantBundle(bundle.outputDir);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
        expect((error as CloudProvisionError).code).toBe("secret_in_bundle");
      }
      expect(message).toContain("must not contain non-empty secret value");
      expect(message).not.toContain(value);
    }

    const arbitrarySecret = createBundle();
    appendEnvLine(arbitrarySecret.envPath, "CUSTOM_API_KEY=leaked-api-key");
    expect(() => validateTenantBundle(arbitrarySecret.outputDir)).toThrow(
      "must not contain non-empty secret value",
    );

    const nonSecret = createBundle();
    replaceEnvLine(nonSecret.envPath, "SMTP_HOST", "smtp.example.test");
    replaceEnvLine(nonSecret.envPath, "KANSET_GOOGLE_CLIENT_ID", "public-client-id");
    expect(validateTenantBundle(nonSecret.outputDir).ok).toBe(true);
  });
});

describe("Cloud provisioning CLI", () => {
  it("parses provision and validate arguments", () => {
    expect(
      parseCloudCliArgs([
        "provision",
        "--tenant",
        "acme",
        "--domain=app.acme.example",
        "--out",
        "/tmp/bundle",
        "--port",
        "3100",
        "--image",
        "ghcr.io/acme/kanset:1",
        "--overwrite",
        "--json",
      ]),
    ).toEqual({
      command: "provision",
      tenantId: "acme",
      domain: "app.acme.example",
      outputDir: "/tmp/bundle",
      port: 3100,
      image: "ghcr.io/acme/kanset:1",
      overwrite: true,
      json: true,
    });

    expect(
      parseCloudCliArgs([
        "provision",
        "--tenant=acme",
        "--domain",
        "app.acme.example",
        "--out=/tmp/bundle",
      ]),
    ).toEqual({
      command: "provision",
      tenantId: "acme",
      domain: "app.acme.example",
      outputDir: "/tmp/bundle",
      overwrite: false,
      json: false,
    });

    expect(parseCloudCliArgs(["validate", "/tmp/bundle", "--json"])).toEqual({
      command: "validate",
      dir: "/tmp/bundle",
      json: true,
    });
    expect(parseCloudCliArgs(["--help"])).toEqual({ command: "help", json: false });
  });

  it("rejects invalid CLI arguments", () => {
    expect(() => parseCloudCliArgs([])).toThrow();
    expect(() => parseCloudCliArgs(["unknown"])).toThrow("Unknown command");
    expect(() => parseCloudCliArgs(["validate"])).toThrow("Missing bundle directory");
    expect(() => parseCloudCliArgs(["validate", "a", "b"])).toThrow();
    expect(() => parseCloudCliArgs(["validate", "--bad"])).toThrow();
    expect(() => parseCloudCliArgs(["provision", "--tenant", "acme"])).toThrow(
      "Missing required flag --domain",
    );
    expect(() =>
      parseCloudCliArgs([
        "provision",
        "--tenant",
        "acme",
        "--domain",
        "app.acme.example",
        "--out",
        "/tmp/x",
        "--port",
        "not-a-port",
      ]),
    ).toThrow("Port must be an integer");
    expect(() =>
      parseCloudCliArgs([
        "provision",
        "--tenant",
        "acme",
        "--domain",
        "app.acme.example",
        "--out",
        "/tmp/x",
        "--unknown",
      ]),
    ).toThrow("Unknown argument");
  });

  it("provisions and validates bundles through the CLI", () => {
    const outputDir = join(makeTempDir(), "cli-bundle");
    const provisionResult = runCloudCli(
      [
        "provision",
        "--tenant",
        "acme",
        "--domain",
        "app.acme.example",
        "--out",
        outputDir,
        "--port",
        "3200",
        "--json",
      ],
      { now: FIXED_NOW },
    );
    expect(provisionResult.ok).toBe(true);
    if (!provisionResult.ok) {
      throw new Error(provisionResult.output);
    }
    expect(provisionResult.exitCode).toBe(0);
    const provisionJson = JSON.parse(provisionResult.output) as {
      ok: boolean;
      tenantId: string;
      manifest: TenantManifest;
    };
    expect(provisionJson.ok).toBe(true);
    expect(provisionJson.tenantId).toBe("acme");
    expect(provisionJson.manifest.port).toBe(3200);
    expect(statSync(join(outputDir, TENANT_ENV_TEMPLATE_FILE)).mode & 0o777).toBe(0o600);

    const validateResult = runCloudCli(["validate", outputDir, "--json"]);
    expect(validateResult.ok).toBe(true);
    if (!validateResult.ok) {
      throw new Error(validateResult.output);
    }
    const validateJson = JSON.parse(validateResult.output) as {
      ok: boolean;
      valid: boolean;
      tenantId: string;
    };
    expect(validateJson.ok).toBe(true);
    expect(validateJson.valid).toBe(true);
    expect(validateJson.tenantId).toBe("acme");

    const humanValidate = runCloudCli(["validate", outputDir]);
    expect(humanValidate.ok).toBe(true);
    expect(humanValidate.output).toContain("Validated single-tenant Cloud bundle: acme");

    replaceEnvLine(join(outputDir, TENANT_ENV_TEMPLATE_FILE), "SMTP_PASS", "secret");
    const invalidResult = runCloudCli(["validate", outputDir, "--json"]);
    expect(invalidResult.ok).toBe(false);
    expect(invalidResult.exitCode).toBe(1);
    if (invalidResult.ok) {
      throw new Error("Expected validate to fail");
    }
    expect(invalidResult.error.code).toBe("secret_in_bundle");
    expect(JSON.parse(invalidResult.output)).toMatchObject({
      ok: false,
      error: { code: "secret_in_bundle" },
    });

    const humanInvalid = runCloudCli(["validate", outputDir]);
    expect(humanInvalid.ok).toBe(false);
    expect(humanInvalid.output).toContain("Error [secret_in_bundle]");
  });

  it("returns structured failures for overwrite protection and invalid input", () => {
    const outputDir = join(makeTempDir(), "existing");
    mkdirSync(outputDir);
    const blocked = runCloudCli(
      [
        "provision",
        "--tenant",
        "acme",
        "--domain",
        "app.acme.example",
        "--out",
        outputDir,
        "--json",
      ],
      { now: FIXED_NOW },
    );
    expect(blocked.ok).toBe(false);
    if (blocked.ok) {
      throw new Error("Expected overwrite protection to fail");
    }
    expect(blocked.error.code).toBe("output_exists");

    const overwritten = runCloudCli(
      [
        "provision",
        "--tenant",
        "acme",
        "--domain",
        "app.acme.example",
        "--out",
        outputDir,
        "--overwrite",
        "--json",
      ],
      { now: FIXED_NOW },
    );
    expect(overwritten.ok).toBe(true);

    const invalidTenant = runCloudCli(
      [
        "provision",
        "--tenant",
        "Bad",
        "--domain",
        "app.acme.example",
        "--out",
        join(makeTempDir(), "bad"),
        "--json",
      ],
      { now: FIXED_NOW },
    );
    expect(invalidTenant.ok).toBe(false);
    if (invalidTenant.ok) {
      throw new Error("Expected invalid tenant to fail");
    }
    expect(invalidTenant.error.code).toBe("invalid_tenant_id");

    const help = runCloudCli(["--help"]);
    expect(help.ok).toBe(true);
    expect(help.output).toContain("provision --tenant");
  });
});
