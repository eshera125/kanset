import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CloudProvisionError,
  provisionSingleTenantInstance,
  validateTenantBundle,
  type ProvisionedTenantBundle,
  type TenantBundleValidation,
} from "./provision";

export interface ProvisionCliArgs {
  readonly command: "provision";
  readonly tenantId: string;
  readonly domain: string;
  readonly outputDir: string;
  readonly port?: number;
  readonly image?: string;
  readonly overwrite: boolean;
  readonly json: boolean;
}

export interface ValidateCliArgs {
  readonly command: "validate";
  readonly dir: string;
  readonly json: boolean;
}

export interface HelpCliArgs {
  readonly command: "help";
  readonly json: boolean;
}

export type CloudCliArgs = ProvisionCliArgs | ValidateCliArgs | HelpCliArgs;

export interface CloudCliError {
  readonly code: string;
  readonly message: string;
}

export type CloudCliRunResult =
  | { readonly ok: true; readonly exitCode: 0; readonly output: string }
  | {
      readonly ok: false;
      readonly exitCode: 1;
      readonly error: CloudCliError;
      readonly output: string;
    };

export const CLOUD_CLI_USAGE = [
  "Usage:",
  "  node dist/cloud/cli.js provision --tenant <id> --domain <host> --out <dir> \\",
  "    [--port N] [--image IMG] [--overwrite] [--json]",
  "  node dist/cloud/cli.js validate <dir> [--json]",
  "",
  "Commands:",
  "  provision   Generate an isolated single-tenant Cloud deployment bundle",
  "  validate    Validate an existing tenant bundle for consistency and isolation",
].join("\n");

const requireFlagValue = (
  argv: readonly string[],
  index: number,
  flag: string,
): { readonly value: string; readonly nextIndex: number } => {
  const value = argv[index + 1];
  if (value === undefined || value.length === 0 || value.startsWith("-")) {
    throw new Error(`Missing value for flag ${flag}`);
  }
  return { value, nextIndex: index + 1 };
};

const parsePortValue = (raw: string): number => {
  if (!/^\d+$/.test(raw)) {
    throw new CloudProvisionError("invalid_port", "Port must be an integer between 1 and 65535");
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new CloudProvisionError("invalid_port", "Port must be an integer between 1 and 65535");
  }
  return port;
};

const parseProvisionArgs = (argv: readonly string[]): ProvisionCliArgs | HelpCliArgs => {
  let tenantId: string | undefined;
  let domain: string | undefined;
  let outputDir: string | undefined;
  let port: number | undefined;
  let image: string | undefined;
  let overwrite = false;
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      return { command: "help", json };
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--overwrite") {
      overwrite = true;
      continue;
    }
    if (arg === "--tenant") {
      const parsed = requireFlagValue(argv, index, "--tenant");
      tenantId = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--tenant=")) {
      const value = arg.slice("--tenant=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --tenant");
      }
      tenantId = value;
      continue;
    }
    if (arg === "--domain") {
      const parsed = requireFlagValue(argv, index, "--domain");
      domain = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--domain=")) {
      const value = arg.slice("--domain=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --domain");
      }
      domain = value;
      continue;
    }
    if (arg === "--out") {
      const parsed = requireFlagValue(argv, index, "--out");
      outputDir = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--out=")) {
      const value = arg.slice("--out=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --out");
      }
      outputDir = value;
      continue;
    }
    if (arg === "--port") {
      const parsed = requireFlagValue(argv, index, "--port");
      port = parsePortValue(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--port=")) {
      const value = arg.slice("--port=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --port");
      }
      port = parsePortValue(value);
      continue;
    }
    if (arg === "--image") {
      const parsed = requireFlagValue(argv, index, "--image");
      image = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--image=")) {
      const value = arg.slice("--image=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --image");
      }
      image = value;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!tenantId) {
    throw new Error("Missing required flag --tenant <id>");
  }
  if (!domain) {
    throw new Error("Missing required flag --domain <host>");
  }
  if (!outputDir) {
    throw new Error("Missing required flag --out <dir>");
  }
  return {
    command: "provision",
    tenantId,
    domain,
    outputDir,
    ...(port === undefined ? {} : { port }),
    ...(image === undefined ? {} : { image }),
    overwrite,
    json,
  };
};

const parseValidateArgs = (argv: readonly string[]): ValidateCliArgs | HelpCliArgs => {
  let json = false;
  let dir: string | undefined;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      return { command: "help", json };
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    if (dir !== undefined) {
      throw new Error("validate accepts exactly one directory argument");
    }
    dir = arg;
  }
  if (!dir) {
    throw new Error("Missing bundle directory for validate");
  }
  return { command: "validate", dir, json };
};

export const parseCloudCliArgs = (argv: readonly string[]): CloudCliArgs => {
  if (argv.length === 0) {
    throw new Error(CLOUD_CLI_USAGE);
  }
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h") {
    return { command: "help", json: rest.includes("--json") };
  }
  if (command === "provision") {
    return parseProvisionArgs(rest);
  }
  if (command === "validate") {
    return parseValidateArgs(rest);
  }
  throw new Error(`Unknown command: ${command ?? ""}`);
};

const formatProvisionOutput = (result: ProvisionedTenantBundle): string =>
  [
    `Provisioned single-tenant Cloud bundle for ${result.tenantId} (${result.domain})`,
    `Output: ${result.outputDir}`,
    `Backup instance: ${result.backupInstanceId}`,
    `Manifest: ${result.files.manifest}`,
    `Env template (0600): ${result.files.envTemplate}`,
    `Compose: ${result.files.compose}`,
    "Next: copy .env.template to .env, fill operator secrets, then run docker compose up -d",
  ].join("\n");

const formatValidationOutput = (validation: TenantBundleValidation): string =>
  [
    `Validated single-tenant Cloud bundle: ${validation.tenantId} (${validation.domain})`,
    `Backup instance: ${validation.backupInstanceId}`,
    `Manifest: ${validation.files.manifest}`,
  ].join("\n");

const sanitizeCliError = (error: unknown): CloudCliError => {
  if (error instanceof CloudProvisionError) {
    return { code: error.code, message: error.message.slice(0, 500) };
  }
  if (error instanceof Error) {
    const message = error.message
      .replace(/(bearer\s+)\S+/gi, "$1[redacted]")
      .replace(/(password|token|secret|pass)(\s*[:=]\s*)\S+/gi, "$1$2[redacted]");
    return { code: "cli_error", message: message.slice(0, 500) };
  }
  return { code: "cli_error", message: "Cloud provisioning command failed" };
};

export const runCloudCli = (
  argv: readonly string[],
  options: { readonly now?: () => Date } = {},
): CloudCliRunResult => {
  let jsonOutput = argv.includes("--json");
  try {
    const args = parseCloudCliArgs(argv);
    jsonOutput = args.json;
    if (args.command === "help") {
      return { ok: true, exitCode: 0, output: CLOUD_CLI_USAGE };
    }
    if (args.command === "provision") {
      const result = provisionSingleTenantInstance({
        tenantId: args.tenantId,
        domain: args.domain,
        outputDir: resolve(args.outputDir),
        ...(args.port === undefined ? {} : { port: args.port }),
        ...(args.image === undefined ? {} : { image: args.image }),
        overwrite: args.overwrite,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const output = args.json
        ? JSON.stringify({ ok: true, ...result }, null, 2)
        : formatProvisionOutput(result);
      return { ok: true, exitCode: 0, output };
    }
    const validation = validateTenantBundle(resolve(args.dir));
    const output = args.json
      ? JSON.stringify(validation, null, 2)
      : formatValidationOutput(validation);
    return { ok: true, exitCode: 0, output };
  } catch (error) {
    const sanitized = sanitizeCliError(error);
    const output = jsonOutput
      ? JSON.stringify({ ok: false, error: sanitized }, null, 2)
      : `Error [${sanitized.code}]: ${sanitized.message}`;
    return { ok: false, exitCode: 1, error: sanitized, output };
  }
};

const isDirectExecution = (): boolean => {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url === pathToFileURL(resolve(entry)).href;
};

if (isDirectExecution()) {
  const result = runCloudCli(process.argv.slice(2));
  if (result.ok) {
    console.log(result.output);
  } else {
    console.error(result.output);
    process.exitCode = result.exitCode;
  }
}
