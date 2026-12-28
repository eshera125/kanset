import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { loadDatabaseConfig, openDatabase, runMigrations } from "../db";
import {
  importOpenTodoBundle,
  OpenTodoMigrationError,
  type OpenTodoMigrationReport,
} from "./opentodo-importer";
import {
  OPENTODO_MAX_BUNDLE_BYTES,
  parseOpenTodoExportJson,
  type OpenTodoValidationError,
} from "./opentodo-schema";

export interface OpenTodoCliArgs {
  readonly help: boolean;
  readonly inputPath?: string;
  readonly ownerEmail?: string;
  readonly workspaceId?: string;
  readonly createWorkspace: boolean;
  readonly dbPath?: string;
  readonly dryRun: boolean;
  readonly apply: boolean;
  readonly json: boolean;
}

export interface OpenTodoCliError {
  readonly code: string;
  readonly message: string;
  readonly details?: readonly OpenTodoValidationError[];
}

export type OpenTodoCliRunResult =
  | { readonly ok: true; readonly exitCode: 0; readonly output: string }
  | {
      readonly ok: false;
      readonly exitCode: 1;
      readonly error: OpenTodoCliError;
      readonly output: string;
    };

const USAGE_TEXT = [
  "Usage: node dist/migration/opentodo-cli.js \\",
  "  --input <file.json> \\",
  "  --owner-email <email> \\",
  "  (--workspace-id <id> | --create-workspace) \\",
  "  [--db <sqlite-path>] \\",
  "  [--dry-run | --apply] \\",
  "  [--json] \\",
  "  [--help]",
  "",
  "Options:",
  "  --input <file.json>      Path to OpenTodo export JSON bundle (max 50 MiB)",
  "  --owner-email <email>    Active KanSet user email owning the target workspace",
  "  --workspace-id <id>      Import into an existing team workspace owned by owner-email",
  "  --create-workspace       Create a new team workspace owned by owner-email",
  "  --db <sqlite-path>       SQLite database path (defaults to KANSET_DATABASE_PATH or ./data/kanset.db)",
  "  --dry-run                Validate and report changes without mutating the database (default)",
  "  --apply                  Apply changes inside a single BEGIN IMMEDIATE transaction",
  "  --json                   Emit structured JSON output",
  "  --help, -h               Show this help text",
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

export const parseOpenTodoCliArgs = (argv: readonly string[]): OpenTodoCliArgs => {
  let help = false;
  let inputPath: string | undefined;
  let ownerEmail: string | undefined;
  let workspaceId: string | undefined;
  let createWorkspace = false;
  let dbPath: string | undefined;
  let dryRunFlag = false;
  let applyFlag = false;
  let json = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--create-workspace") {
      createWorkspace = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRunFlag = true;
      continue;
    }
    if (arg === "--apply") {
      applyFlag = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--input") {
      const parsed = requireFlagValue(argv, index, "--input");
      inputPath = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--input=")) {
      const value = arg.slice("--input=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --input");
      }
      inputPath = value;
      continue;
    }
    if (arg === "--owner-email") {
      const parsed = requireFlagValue(argv, index, "--owner-email");
      ownerEmail = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--owner-email=")) {
      const value = arg.slice("--owner-email=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --owner-email");
      }
      ownerEmail = value;
      continue;
    }
    if (arg === "--workspace-id") {
      const parsed = requireFlagValue(argv, index, "--workspace-id");
      workspaceId = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--workspace-id=")) {
      const value = arg.slice("--workspace-id=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --workspace-id");
      }
      workspaceId = value;
      continue;
    }
    if (arg === "--db") {
      const parsed = requireFlagValue(argv, index, "--db");
      dbPath = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("--db=")) {
      const value = arg.slice("--db=".length);
      if (value.length === 0) {
        throw new Error("Missing value for flag --db");
      }
      dbPath = value;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (help) {
    return {
      help: true,
      createWorkspace,
      dryRun: true,
      apply: false,
      json,
    };
  }

  if (dryRunFlag && applyFlag) {
    throw new Error("Cannot combine --dry-run and --apply");
  }
  if (!inputPath) {
    throw new Error("Missing required flag --input <file.json>");
  }
  if (!ownerEmail) {
    throw new Error("Missing required flag --owner-email <email>");
  }
  if (workspaceId !== undefined && createWorkspace) {
    throw new Error("Cannot combine --workspace-id and --create-workspace");
  }
  if (workspaceId === undefined && !createWorkspace) {
    throw new Error("Specify either --workspace-id <id> or --create-workspace");
  }

  return {
    help: false,
    inputPath,
    ownerEmail,
    workspaceId,
    createWorkspace,
    dbPath,
    dryRun: !applyFlag,
    apply: applyFlag,
    json,
  };
};

const readBoundedUtf8File = (filePath: string, maxBytes: number): string => {
  const fd = openSync(filePath, "r");
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      throw new Error("Input path must be a regular file");
    }
    if (stats.size > maxBytes) {
      throw new Error(`Input file exceeds maximum size of ${maxBytes} bytes`);
    }
    const chunks: Buffer[] = [];
    const scratch = Buffer.allocUnsafe(64 * 1024);
    let totalBytes = 0;
    for (;;) {
      const bytesRead = readSync(fd, scratch, 0, scratch.length, null);
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new Error(`Input file exceeds maximum size of ${maxBytes} bytes`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, totalBytes).toString("utf8");
  } finally {
    closeSync(fd);
  }
};

const formatHumanReport = (report: OpenTodoMigrationReport): string => {
  const mode = report.dryRun ? "DRY RUN (no changes written)" : "APPLIED";
  const lines = [
    `OpenTodo migration: ${mode}`,
    `Workspace: ${report.workspaceId}${report.workspaceCreated ? " (new)" : " (existing)"}`,
    `Owner: ${report.ownerEmail}`,
    `Members: mapped=${report.mappedMembers}, unmapped=${report.unmappedMembers}, ` +
      `membershipsAdded=${report.membershipsAdded}`,
    `Projects: created=${report.counts.projects.created}, ` +
      `skipped=${report.counts.projects.skipped}`,
    `Columns: created=${report.counts.columns.created}, skipped=${report.counts.columns.skipped}`,
    `Tags: created=${report.counts.tags.created}, skipped=${report.counts.tags.skipped}`,
    `Tasks: created=${report.counts.tasks.created}, skipped=${report.counts.tasks.skipped}`,
    `Checklists: created=${report.counts.checklists.created}, ` +
      `skipped=${report.counts.checklists.skipped}`,
    `Checklist items: created=${report.counts.checklistItems.created}, ` +
      `skipped=${report.counts.checklistItems.skipped}`,
    `Comments: created=${report.counts.comments.created}, ` +
      `skipped=${report.counts.comments.skipped}`,
    `Notes: created=${report.counts.notes.created}, skipped=${report.counts.notes.skipped}`,
    `Warnings: ${report.warnings.length}`,
  ];
  for (const warning of report.warnings.slice(0, 20)) {
    lines.push(`  - [${warning.code}] ${warning.path}: ${warning.message}`);
  }
  if (report.warnings.length > 20) {
    lines.push(`  ... and ${report.warnings.length - 20} more warning(s)`);
  }
  return lines.join("\n");
};

const sanitizeError = (error: unknown): OpenTodoCliError => {
  if (error instanceof OpenTodoMigrationError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  }
  if (error instanceof Error) {
    const safeMessage = error.message
      .replace(/(bearer\s+)\S+/gi, "$1[redacted]")
      .replace(/(password|token|secret)(\s*[:=]\s*)\S+/gi, "$1$2[redacted]");
    return { code: "cli_error", message: safeMessage.slice(0, 500) };
  }
  return { code: "cli_error", message: "Migration command failed" };
};

export const runOpenTodoCli = (
  argv: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly now?: () => Date } = {},
): OpenTodoCliRunResult => {
  let jsonOutput = argv.includes("--json");
  let db: DatabaseSync | null = null;
  try {
    const args = parseOpenTodoCliArgs(argv);
    jsonOutput = args.json;
    if (args.help) {
      return { ok: true, exitCode: 0, output: USAGE_TEXT };
    }

    const inputPath = resolve(args.inputPath as string);
    const raw = readBoundedUtf8File(inputPath, OPENTODO_MAX_BUNDLE_BYTES);
    const parsed = parseOpenTodoExportJson(raw);
    if (!parsed.ok) {
      throw new OpenTodoMigrationError(
        "invalid_bundle",
        "OpenTodo export bundle failed validation",
        parsed.errors,
      );
    }

    const dbPath = resolve(args.dbPath ?? loadDatabaseConfig(options.env ?? process.env).path);
    if (args.dryRun) {
      if (!existsSync(dbPath)) {
        throw new OpenTodoMigrationError("database_error", `Database file not found: ${dbPath}`);
      }
      db = new DatabaseSync(dbPath, { readOnly: true });
    } else {
      db = openDatabase(dbPath);
      runMigrations(db);
    }

    const report = importOpenTodoBundle({
      db,
      bundle: parsed.value,
      ownerEmail: args.ownerEmail as string,
      workspaceId: args.workspaceId,
      createWorkspace: args.createWorkspace,
      dryRun: args.dryRun,
      now: options.now,
    });

    return {
      ok: true,
      exitCode: 0,
      output: args.json ? JSON.stringify(report, null, 2) : formatHumanReport(report),
    };
  } catch (error) {
    const sanitized = sanitizeError(error);
    const output = jsonOutput
      ? JSON.stringify({ ok: false, error: sanitized }, null, 2)
      : `Error [${sanitized.code}]: ${sanitized.message}`;
    return { ok: false, exitCode: 1, error: sanitized, output };
  } finally {
    db?.close();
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
  const result = runOpenTodoCli(process.argv.slice(2));
  if (result.ok) {
    console.log(result.output);
  } else {
    console.error(result.output);
    process.exitCode = result.exitCode;
  }
}
