import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  normalizeEmail,
  PROJECT_PREFIX_MAX_LENGTH,
  PROJECT_PRESET_FLAGS,
  PROJECT_ROLE_PRESETS,
  type ProjectPermissionFlags,
} from "@kanset/shared";
import { recalculateWorkspaceNoteLinks } from "../notes/links";
import { SyncMaterializer } from "../sync/materializer";
import {
  validateOpenTodoExport,
  type OpenTodoExportBundle,
  type OpenTodoExportColumn,
  type OpenTodoExportTask,
  type OpenTodoValidationError,
} from "./opentodo-schema";

export type OpenTodoMigrationErrorCode =
  | "invalid_bundle"
  | "owner_not_found"
  | "workspace_not_found"
  | "workspace_not_team"
  | "workspace_owner_mismatch"
  | "workspace_target_conflict"
  | "prefix_taken"
  | "parent_cycle"
  | "database_error";

export class OpenTodoMigrationError extends Error {
  readonly code: OpenTodoMigrationErrorCode;
  readonly details?: readonly OpenTodoValidationError[];

  constructor(
    code: OpenTodoMigrationErrorCode,
    message: string,
    details?: readonly OpenTodoValidationError[],
  ) {
    super(message);
    this.name = "OpenTodoMigrationError";
    this.code = code;
    this.details = details;
  }
}

export type OpenTodoEntityKind =
  | "project"
  | "role"
  | "column"
  | "tag"
  | "task"
  | "checklist"
  | "checklist_item"
  | "comment"
  | "note"
  | "project_member";

export interface OpenTodoCountSummary {
  created: number;
  skipped: number;
}

export interface OpenTodoMigrationCounts {
  readonly workspace: OpenTodoCountSummary;
  readonly projects: OpenTodoCountSummary;
  readonly columns: OpenTodoCountSummary;
  readonly tags: OpenTodoCountSummary;
  readonly tasks: OpenTodoCountSummary;
  readonly checklists: OpenTodoCountSummary;
  readonly checklistItems: OpenTodoCountSummary;
  readonly comments: OpenTodoCountSummary;
  readonly notes: OpenTodoCountSummary;
}

export interface OpenTodoMigrationWarning {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface OpenTodoMigrationReport {
  readonly dryRun: boolean;
  readonly workspaceId: string;
  readonly workspaceCreated: boolean;
  readonly ownerUserId: string;
  readonly ownerEmail: string;
  readonly mappedMembers: number;
  readonly unmappedMembers: number;
  readonly membershipsAdded: number;
  readonly counts: OpenTodoMigrationCounts;
  readonly warnings: readonly OpenTodoMigrationWarning[];
}

export interface ImportOpenTodoOptions {
  readonly db: DatabaseSync;
  readonly bundle: OpenTodoExportBundle;
  readonly ownerEmail: string;
  readonly workspaceId?: string;
  readonly createWorkspace?: boolean;
  readonly dryRun?: boolean;
  readonly now?: () => Date;
  readonly onBeforeCommit?: () => void;
}

interface UserRow {
  id: string;
  email: string;
  state: string;
}

interface WorkspaceRow {
  id: string;
  kind: string;
  owner_id: string;
}

interface WorkspaceMemberRow {
  role: string;
}

interface ExistingProjectRow {
  id: string;
  prefix: string;
  board_done_column_id: string | null;
}

interface ExistingTagRow {
  id: string;
  name: string;
}

interface ExistingColumnRow {
  id: string;
  project_id: string;
  is_done_column: number;
  position: number;
}

const OPENTODO_ID_NAMESPACE = "kanset:opentodo-migration:v1";

export const deriveMigrationId = (
  workspaceId: string,
  kind: OpenTodoEntityKind,
  externalId: string,
): string => {
  const hash = createHash("sha256")
    .update(`${OPENTODO_ID_NAMESPACE}\0${workspaceId}\0${kind}\0${externalId}`, "utf8")
    .digest();
  const bytes = Uint8Array.from(hash.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Buffer.from(bytes).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
};

const flagColumns = (flags: ProjectPermissionFlags): number[] => [
  flags.view_project ? 1 : 0,
  flags.edit_tasks ? 1 : 0,
  flags.manage_board ? 1 : 0,
  flags.manage_fields ? 1 : 0,
  flags.manage_automations ? 1 : 0,
  flags.manage_members ? 1 : 0,
  flags.comment ? 1 : 0,
];

const deriveProjectPrefix = (name: string, usedPrefixes: Set<string>): string => {
  const normalized = name.toUpperCase().replace(/[^A-Z0-9]/g, "");
  let base = normalized.slice(0, 5);
  if (base.length === 0) {
    base = "PRJ";
  }
  if (!/^[A-Z]/.test(base)) {
    base = `P${base}`.slice(0, 5);
  }
  let candidate = base;
  let suffix = 2;
  while (usedPrefixes.has(candidate)) {
    const suffixText = String(suffix);
    candidate = `${base.slice(0, PROJECT_PREFIX_MAX_LENGTH - suffixText.length)}${suffixText}`;
    suffix += 1;
  }
  return candidate;
};

const parseHumanIdNumber = (prefix: string, humanId: string): number | null => {
  const expectedPrefix = `${prefix}-`;
  if (!humanId.startsWith(expectedPrefix)) {
    return null;
  }
  const suffix = humanId.slice(expectedPrefix.length);
  if (!/^\d+$/.test(suffix)) {
    return null;
  }
  const parsed = Number(suffix);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const DEFAULT_COLUMNS: readonly OpenTodoExportColumn[] = [
  { externalId: "__default__:0", name: "To do", color: null, position: 0, isDone: false },
  { externalId: "__default__:1", name: "In progress", color: null, position: 1, isDone: false },
  { externalId: "__default__:2", name: "Done", color: null, position: 2, isDone: true },
];

const topologicalSortTasks = (tasks: readonly OpenTodoExportTask[]): OpenTodoExportTask[] => {
  const byId = new Map<string, OpenTodoExportTask>();
  for (const task of tasks) {
    byId.set(task.externalId, task);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const sorted: OpenTodoExportTask[] = [];

  const visit = (task: OpenTodoExportTask): void => {
    if (visited.has(task.externalId)) {
      return;
    }
    if (visiting.has(task.externalId)) {
      throw new OpenTodoMigrationError(
        "parent_cycle",
        `Cyclic parentExternalId detected at task "${task.externalId}"`,
      );
    }
    visiting.add(task.externalId);
    if (task.parentExternalId !== null) {
      const parent = byId.get(task.parentExternalId);
      if (parent) {
        visit(parent);
      }
    }
    visiting.delete(task.externalId);
    visited.add(task.externalId);
    sorted.push(task);
  };

  for (const task of tasks) {
    visit(task);
  }
  return sorted;
};

const emptyCounts = (): OpenTodoMigrationCounts => ({
  workspace: { created: 0, skipped: 0 },
  projects: { created: 0, skipped: 0 },
  columns: { created: 0, skipped: 0 },
  tags: { created: 0, skipped: 0 },
  tasks: { created: 0, skipped: 0 },
  checklists: { created: 0, skipped: 0 },
  checklistItems: { created: 0, skipped: 0 },
  comments: { created: 0, skipped: 0 },
  notes: { created: 0, skipped: 0 },
});

const getExistingIdSet = (db: DatabaseSync, sql: string, workspaceId: string): Set<string> => {
  const rows = db.prepare(sql).all(workspaceId) as unknown as { id: string }[];
  return new Set(rows.map((row) => row.id));
};

export const importOpenTodoBundle = (options: ImportOpenTodoOptions): OpenTodoMigrationReport => {
  const dryRun = options.dryRun !== false;
  const now = options.now ?? (() => new Date());
  const nowIso = now().toISOString();

  const validation = validateOpenTodoExport(options.bundle);
  if (!validation.ok) {
    throw new OpenTodoMigrationError(
      "invalid_bundle",
      "OpenTodo export bundle failed validation",
      validation.errors,
    );
  }
  const bundle = validation.value;

  const hasWorkspaceId =
    typeof options.workspaceId === "string" && options.workspaceId.trim().length > 0;
  const createWorkspace = options.createWorkspace === true;
  if (hasWorkspaceId === createWorkspace) {
    throw new OpenTodoMigrationError(
      "workspace_target_conflict",
      "Specify exactly one of workspaceId or createWorkspace",
    );
  }

  const normalizedOwnerEmail = normalizeEmail(options.ownerEmail);
  const ownerRow = options.db
    .prepare("SELECT id, email, state FROM users WHERE email = ? COLLATE NOCASE")
    .get(normalizedOwnerEmail) as unknown as UserRow | undefined;
  if (!ownerRow || ownerRow.state !== "active") {
    throw new OpenTodoMigrationError(
      "owner_not_found",
      `Active KanSet user not found for owner email "${normalizedOwnerEmail}"`,
    );
  }

  const warnings: OpenTodoMigrationWarning[] = [];
  const counts = emptyCounts();

  const runCore = (): OpenTodoMigrationReport => {
    const db = options.db;
    let workspaceId: string;
    let workspaceCreated = false;

    if (createWorkspace) {
      workspaceId = randomUUID();
      workspaceCreated = true;
      counts.workspace.created += 1;
      if (!dryRun) {
        db.prepare(
          "INSERT INTO workspaces (id, name, color, icon, kind, owner_id, created_at) " +
            "VALUES (?, ?, ?, ?, 'team', ?, ?)",
        ).run(
          workspaceId,
          bundle.workspace.name,
          bundle.workspace.color,
          bundle.workspace.icon,
          ownerRow.id,
          nowIso,
        );
        db.prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, 'owner', ?)",
        ).run(workspaceId, ownerRow.id, nowIso);
      }
    } else {
      workspaceId = (options.workspaceId as string).trim();
      const workspaceRow = db
        .prepare("SELECT id, kind, owner_id FROM workspaces WHERE id = ?")
        .get(workspaceId) as unknown as WorkspaceRow | undefined;
      if (!workspaceRow) {
        throw new OpenTodoMigrationError(
          "workspace_not_found",
          `Target workspace "${workspaceId}" was not found`,
        );
      }
      if (workspaceRow.kind !== "team") {
        throw new OpenTodoMigrationError(
          "workspace_not_team",
          `Target workspace "${workspaceId}" is not a team workspace`,
        );
      }
      const ownerMembership = db
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, ownerRow.id) as unknown as WorkspaceMemberRow | undefined;
      if (!ownerMembership || ownerMembership.role !== "owner") {
        throw new OpenTodoMigrationError(
          "workspace_owner_mismatch",
          `User "${normalizedOwnerEmail}" is not an owner of workspace "${workspaceId}"`,
        );
      }
      counts.workspace.skipped += 1;
    }

    const existingWorkspaceMemberIds = workspaceCreated
      ? new Set<string>([ownerRow.id])
      : new Set<string>(
          (
            db
              .prepare("SELECT user_id FROM workspace_members WHERE workspace_id = ?")
              .all(workspaceId) as unknown as { user_id: string }[]
          ).map((row) => row.user_id),
        );

    const memberMap = new Map<string, string>();
    let mappedMembers = 0;
    let unmappedMembers = 0;
    let membershipsAdded = 0;
    const findUserByEmail = db.prepare(
      "SELECT id, email, state FROM users WHERE email = ? COLLATE NOCASE",
    );
    const insertWorkspaceMember = dryRun
      ? null
      : db.prepare(
          "INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, 'member', ?)",
        );

    for (let index = 0; index < bundle.members.length; index += 1) {
      const member = bundle.members[index];
      if (!member) {
        continue;
      }
      const email = normalizeEmail(member.email);
      const user = findUserByEmail.get(email) as unknown as UserRow | undefined;
      if (!user || user.state !== "active") {
        unmappedMembers += 1;
        warnings.push({
          code: "member_unmapped",
          path: `members[${index}]`,
          message: `No active KanSet user matches "${email}" (externalId "${member.externalId}")`,
        });
        continue;
      }
      mappedMembers += 1;
      memberMap.set(member.externalId, user.id);
      if (!existingWorkspaceMemberIds.has(user.id)) {
        existingWorkspaceMemberIds.add(user.id);
        membershipsAdded += 1;
        if (!dryRun) {
          insertWorkspaceMember?.run(workspaceId, user.id, nowIso);
        }
      }
    }

    const resolveAssignee = (externalId: string, path: string): string | null => {
      const mapped = memberMap.get(externalId);
      if (mapped !== undefined) {
        return mapped;
      }
      warnings.push({
        code: "assignee_unmapped",
        path,
        message: `Unmapped member externalId "${externalId}" omitted`,
      });
      return null;
    };

    const resolveAuthor = (externalId: string | null, path: string): string => {
      if (externalId === null) {
        return ownerRow.id;
      }
      const mapped = memberMap.get(externalId);
      if (mapped !== undefined) {
        return mapped;
      }
      warnings.push({
        code: "author_unmapped",
        path,
        message: `Unmapped author externalId "${externalId}" attributed to workspace owner`,
      });
      return ownerRow.id;
    };

    const existingProjectsById = new Map<string, ExistingProjectRow>();
    const usedPrefixes = new Set<string>();
    if (!workspaceCreated) {
      const rows = db
        .prepare("SELECT id, prefix, board_done_column_id FROM projects WHERE workspace_id = ?")
        .all(workspaceId) as unknown as ExistingProjectRow[];
      for (const row of rows) {
        existingProjectsById.set(row.id, row);
        usedPrefixes.add(row.prefix.toUpperCase());
      }
    }

    const existingTagsById = new Map<string, ExistingTagRow>();
    const existingTagsByName = new Map<string, ExistingTagRow>();
    if (!workspaceCreated) {
      const rows = db
        .prepare("SELECT id, name FROM tags WHERE workspace_id = ?")
        .all(workspaceId) as unknown as ExistingTagRow[];
      for (const row of rows) {
        existingTagsById.set(row.id, row);
        existingTagsByName.set(row.name.toLowerCase(), row);
      }
    }

    const existingColumnIds = workspaceCreated
      ? new Set<string>()
      : getExistingIdSet(db, "SELECT id FROM columns WHERE workspace_id = ?", workspaceId);
    const existingTaskProjectIds = new Map<string, string>();
    if (!workspaceCreated) {
      const rows = db
        .prepare("SELECT id, project_id FROM tasks WHERE workspace_id = ?")
        .all(workspaceId) as unknown as { id: string; project_id: string }[];
      for (const row of rows) {
        existingTaskProjectIds.set(row.id, row.project_id);
      }
    }
    const existingTaskIds = new Set<string>(existingTaskProjectIds.keys());
    const existingChecklistIds = workspaceCreated
      ? new Set<string>()
      : getExistingIdSet(
          db,
          "SELECT c.id FROM checklists c JOIN tasks t ON t.id = c.task_id WHERE t.workspace_id = ?",
          workspaceId,
        );
    const existingChecklistItemIds = workspaceCreated
      ? new Set<string>()
      : getExistingIdSet(
          db,
          "SELECT ci.id FROM checklist_items ci " +
            "JOIN tasks t ON t.id = ci.task_id WHERE t.workspace_id = ?",
          workspaceId,
        );
    const existingCommentIds = workspaceCreated
      ? new Set<string>()
      : getExistingIdSet(
          db,
          "SELECT c.id FROM comments c JOIN tasks t ON t.id = c.task_id WHERE t.workspace_id = ?",
          workspaceId,
        );
    const existingNoteIds = workspaceCreated
      ? new Set<string>()
      : getExistingIdSet(db, "SELECT id FROM notes WHERE workspace_id = ?", workspaceId);

    const tagIdMap = new Map<string, string>();
    const insertTag = dryRun
      ? null
      : db.prepare(
          "INSERT INTO tags (id, workspace_id, name, color, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
        );
    for (const tag of bundle.tags) {
      const deterministicId = deriveMigrationId(workspaceId, "tag", tag.externalId);
      const existingById = existingTagsById.get(deterministicId);
      if (existingById) {
        tagIdMap.set(tag.externalId, existingById.id);
        counts.tags.skipped += 1;
        continue;
      }
      const existingByName = existingTagsByName.get(tag.name.toLowerCase());
      if (existingByName) {
        tagIdMap.set(tag.externalId, existingByName.id);
        counts.tags.skipped += 1;
        warnings.push({
          code: "tag_reused_by_name",
          path: `tags.${tag.externalId}`,
          message: `Existing tag "${existingByName.name}" reused for externalId "${tag.externalId}"`,
        });
        continue;
      }
      tagIdMap.set(tag.externalId, deterministicId);
      existingTagsById.set(deterministicId, { id: deterministicId, name: tag.name });
      existingTagsByName.set(tag.name.toLowerCase(), { id: deterministicId, name: tag.name });
      counts.tags.created += 1;
      if (!dryRun) {
        insertTag?.run(deterministicId, workspaceId, tag.name, tag.color, nowIso, nowIso);
      }
    }

    const projectIdMap = new Map<string, string>();
    const projectPrefixMap = new Map<string, string>();
    const projectColumnMap = new Map<string, Map<string, string>>();
    const projectDefaultColumnMap = new Map<string, string | null>();
    const projectDoneColumnMap = new Map<string, string | null>();
    const touchedProjectIds = new Set<string>();

    const insertProject = dryRun
      ? null
      : db.prepare(
          "INSERT INTO projects (id, workspace_id, name, color, icon, prefix, description, " +
            "background, archived_at, board_default_group_field, board_done_column_id, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'status', ?, ?, ?)",
        );
    const insertRole = dryRun
      ? null
      : db.prepare(
          "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin, " +
            "view_project, edit_tasks, manage_board, manage_fields, manage_automations, " +
            "manage_members, comment, own_only, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
        );
    const insertProjectMember = dryRun
      ? null
      : db.prepare(
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, group_id, role_id, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
        );
    const insertColumn = dryRun
      ? null
      : db.prepare(
          "INSERT INTO columns (id, workspace_id, project_id, name, color, position, " +
            "is_done_column, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
        );

    const reservedPrefixes = new Set<string>(usedPrefixes);
    for (const project of bundle.projects) {
      const projectId = deriveMigrationId(workspaceId, "project", project.externalId);
      if (!existingProjectsById.has(projectId) && project.prefix !== null) {
        reservedPrefixes.add(project.prefix.toUpperCase());
      }
    }

    for (let index = 0; index < bundle.projects.length; index += 1) {
      const project = bundle.projects[index];
      if (!project) {
        continue;
      }
      const projectId = deriveMigrationId(workspaceId, "project", project.externalId);
      projectIdMap.set(project.externalId, projectId);
      const existing = existingProjectsById.get(projectId);
      const columnDefs = project.columns.length > 0 ? project.columns : DEFAULT_COLUMNS;
      const sortedColumns = [...columnDefs].sort((a, b) => a.position - b.position);

      let prefix: string;
      let boardDoneColumnId: string | null = null;
      if (existing) {
        prefix = existing.prefix.toUpperCase();
        boardDoneColumnId = existing.board_done_column_id;
        counts.projects.skipped += 1;
      } else {
        if (project.prefix !== null) {
          if (usedPrefixes.has(project.prefix.toUpperCase())) {
            throw new OpenTodoMigrationError(
              "prefix_taken",
              `Project prefix "${project.prefix}" is already in use in workspace "${workspaceId}"`,
            );
          }
          prefix = project.prefix.toUpperCase();
        } else {
          prefix = deriveProjectPrefix(project.name, reservedPrefixes);
        }
        usedPrefixes.add(prefix);
        reservedPrefixes.add(prefix);

        const firstDone = sortedColumns.find((col) => col.isDone);
        boardDoneColumnId = firstDone
          ? deriveMigrationId(
              workspaceId,
              "column",
              `${project.externalId}\0${firstDone.externalId}`,
            )
          : null;

        counts.projects.created += 1;
        touchedProjectIds.add(projectId);
        if (!dryRun) {
          insertProject?.run(
            projectId,
            workspaceId,
            project.name,
            project.color,
            project.icon,
            prefix,
            project.description,
            project.archivedAt,
            boardDoneColumnId,
            nowIso,
            nowIso,
          );
          let managerRoleId: string | null = null;
          for (const preset of PROJECT_ROLE_PRESETS) {
            const roleId = deriveMigrationId(
              workspaceId,
              "role",
              `${project.externalId}\0${preset}`,
            );
            const flags = PROJECT_PRESET_FLAGS[preset];
            insertRole?.run(
              roleId,
              workspaceId,
              projectId,
              preset,
              preset,
              ...flagColumns(flags),
              nowIso,
              nowIso,
            );
            if (preset === "manager") {
              managerRoleId = roleId;
            }
          }
          if (managerRoleId !== null) {
            insertProjectMember?.run(
              deriveMigrationId(
                workspaceId,
                "project_member",
                `${project.externalId}\0${ownerRow.id}`,
              ),
              workspaceId,
              projectId,
              ownerRow.id,
              managerRoleId,
              nowIso,
              nowIso,
            );
          }
        }
      }

      projectPrefixMap.set(project.externalId, prefix);
      const colMap = new Map<string, string>();
      projectColumnMap.set(project.externalId, colMap);

      let firstNonDoneId: string | null = null;
      let firstColumnId: string | null = null;
      let doneColumnId: string | null = boardDoneColumnId;

      for (const col of sortedColumns) {
        const colId = deriveMigrationId(
          workspaceId,
          "column",
          `${project.externalId}\0${col.externalId}`,
        );
        colMap.set(col.externalId, colId);
        if (firstColumnId === null) {
          firstColumnId = colId;
        }
        if (!col.isDone && firstNonDoneId === null) {
          firstNonDoneId = colId;
        }
        if (col.isDone && doneColumnId === null) {
          doneColumnId = colId;
        }

        if (existingColumnIds.has(colId)) {
          counts.columns.skipped += 1;
        } else {
          existingColumnIds.add(colId);
          counts.columns.created += 1;
          touchedProjectIds.add(projectId);
          if (!dryRun) {
            insertColumn?.run(
              colId,
              workspaceId,
              projectId,
              col.name,
              col.color,
              col.position,
              col.isDone ? 1 : 0,
              nowIso,
              nowIso,
            );
          }
        }
      }

      if (existing && !dryRun && existing.board_done_column_id === null && doneColumnId !== null) {
        db.prepare(
          "UPDATE projects SET board_done_column_id = ?, updated_at = ? " +
            "WHERE id = ? AND board_done_column_id IS NULL",
        ).run(doneColumnId, nowIso, projectId);
        touchedProjectIds.add(projectId);
      }

      if (existing) {
        const existingCols = db
          .prepare(
            "SELECT id, project_id, is_done_column, position FROM columns " +
              "WHERE project_id = ? ORDER BY position ASC, id ASC",
          )
          .all(projectId) as unknown as ExistingColumnRow[];
        if (firstColumnId === null && existingCols[0]) {
          firstColumnId = existingCols[0].id;
        }
        if (firstNonDoneId === null) {
          const nonDone = existingCols.find((col) => Number(col.is_done_column) === 0);
          firstNonDoneId = nonDone?.id ?? null;
        }
        if (doneColumnId === null) {
          const done = existingCols.find((col) => Number(col.is_done_column) === 1);
          doneColumnId = done?.id ?? null;
        }
      }

      projectDefaultColumnMap.set(project.externalId, firstNonDoneId ?? firstColumnId);
      projectDoneColumnMap.set(project.externalId, doneColumnId);
    }

    const projectNextNumber = new Map<string, number>();
    const projectMaxImportedNumber = new Map<string, number>();
    for (const project of bundle.projects) {
      const projectId = projectIdMap.get(project.externalId);
      const prefix = projectPrefixMap.get(project.externalId);
      if (!projectId || !prefix) {
        continue;
      }
      let maxNumber = 0;
      if (!workspaceCreated && existingProjectsById.has(projectId)) {
        const counterRow = db
          .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
          .get(projectId) as unknown as { last_number: number } | undefined;
        if (counterRow && Number.isInteger(counterRow.last_number)) {
          maxNumber = Math.max(maxNumber, Number(counterRow.last_number));
        }
        const humanIdRows = db
          .prepare("SELECT human_id FROM tasks WHERE project_id = ?")
          .all(projectId) as unknown as { human_id: string }[];
        for (const row of humanIdRows) {
          const num = parseHumanIdNumber(prefix, row.human_id);
          if (num !== null && num > maxNumber) {
            maxNumber = num;
          }
        }
      }
      projectNextNumber.set(projectId, maxNumber);
    }

    const sortedTasks = topologicalSortTasks(bundle.tasks);
    const touchedTaskIds = new Set<string>();
    const taskIdMap = new Map<string, string>();
    for (const task of sortedTasks) {
      taskIdMap.set(task.externalId, deriveMigrationId(workspaceId, "task", task.externalId));
    }

    const insertTask = dryRun
      ? null
      : db.prepare(
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
            "column_id, priority, due_date, due_time, completed_at, archived_at, created_by, " +
            "responsible_user_id, due_email_origin, due_email_origin_known, responsible_origin, " +
            "responsible_origin_known, parent_id, position, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', 0, 'user', 0, ?, ?, ?, ?)",
        );
    const insertTaskAssignee = dryRun
      ? null
      : db.prepare(
          "INSERT OR IGNORE INTO task_assignees (task_id, user_id, origin, origin_known, created_at) " +
            "VALUES (?, ?, 'user', 0, ?)",
        );
    const insertTaskTag = dryRun
      ? null
      : db.prepare(
          "INSERT OR IGNORE INTO task_tags (task_id, tag_id, created_at) VALUES (?, ?, ?)",
        );
    const insertChecklist = dryRun
      ? null
      : db.prepare(
          "INSERT INTO checklists (id, task_id, title, position, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
        );
    const insertChecklistItem = dryRun
      ? null
      : db.prepare(
          "INSERT INTO checklist_items (id, checklist_id, task_id, title, done, position, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        );
    const insertComment = dryRun
      ? null
      : db.prepare(
          "INSERT INTO comments (id, task_id, project_id, content_project_id, body_project_id, " +
            "mentions_project_id, author_id, body, mentions, created_at, edited_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)",
        );
    const upsertTaskCounter = dryRun
      ? null
      : db.prepare(
          "INSERT INTO project_task_counters (project_id, last_number) VALUES (?, ?) " +
            "ON CONFLICT(project_id) DO UPDATE SET " +
            "last_number = MAX(project_task_counters.last_number, excluded.last_number)",
        );

    for (let taskIdx = 0; taskIdx < sortedTasks.length; taskIdx += 1) {
      const task = sortedTasks[taskIdx];
      if (!task) {
        continue;
      }
      const taskId = taskIdMap.get(task.externalId) as string;
      const projectId = projectIdMap.get(task.projectExternalId) as string;
      const prefix = projectPrefixMap.get(task.projectExternalId) as string;
      const taskPath = `tasks.${task.externalId}`;

      if (existingTaskIds.has(taskId)) {
        counts.tasks.skipped += 1;
      } else {
        existingTaskIds.add(taskId);
        existingTaskProjectIds.set(taskId, projectId);
        const nextNum = (projectNextNumber.get(projectId) ?? 0) + 1;
        projectNextNumber.set(projectId, nextNum);
        projectMaxImportedNumber.set(
          projectId,
          Math.max(projectMaxImportedNumber.get(projectId) ?? 0, nextNum),
        );
        const humanId = `${prefix}-${nextNum}`;

        const colMap = projectColumnMap.get(task.projectExternalId);
        const columnId =
          task.columnExternalId !== null
            ? (colMap?.get(task.columnExternalId) ?? null)
            : task.completedAt !== null
              ? (projectDoneColumnMap.get(task.projectExternalId) ??
                projectDefaultColumnMap.get(task.projectExternalId) ??
                null)
              : (projectDefaultColumnMap.get(task.projectExternalId) ?? null);

        const parentId =
          task.parentExternalId !== null ? (taskIdMap.get(task.parentExternalId) ?? null) : null;
        const createdBy = resolveAuthor(
          task.createdByExternalId,
          `${taskPath}.createdByExternalId`,
        );
        const responsibleUserId =
          task.responsibleExternalId !== null
            ? resolveAssignee(task.responsibleExternalId, `${taskPath}.responsibleExternalId`)
            : null;
        const createdAt = task.createdAt ?? nowIso;
        const updatedAt = task.updatedAt ?? createdAt;

        const assigneeUserIds = new Set<string>();
        for (let aIdx = 0; aIdx < task.assigneeExternalIds.length; aIdx += 1) {
          const extId = task.assigneeExternalIds[aIdx];
          if (!extId) {
            continue;
          }
          const resolved = resolveAssignee(extId, `${taskPath}.assigneeExternalIds[${aIdx}]`);
          if (resolved !== null) {
            assigneeUserIds.add(resolved);
          }
        }

        counts.tasks.created += 1;
        touchedTaskIds.add(taskId);
        if (!dryRun) {
          insertTask?.run(
            taskId,
            workspaceId,
            projectId,
            humanId,
            task.title,
            task.description,
            columnId,
            task.priority,
            task.dueDate,
            task.dueTime,
            task.completedAt,
            task.archivedAt,
            createdBy,
            responsibleUserId,
            parentId,
            task.position,
            createdAt,
            updatedAt,
          );
          for (const assigneeId of assigneeUserIds) {
            insertTaskAssignee?.run(taskId, assigneeId, createdAt);
          }
          for (const tagExtId of task.tagExternalIds) {
            const tagId = tagIdMap.get(tagExtId);
            if (tagId) {
              insertTaskTag?.run(taskId, tagId, createdAt);
            }
          }
        }
      }

      for (const checklist of task.checklists) {
        const checklistId = deriveMigrationId(
          workspaceId,
          "checklist",
          `${task.externalId}\0${checklist.externalId}`,
        );
        if (existingChecklistIds.has(checklistId)) {
          counts.checklists.skipped += 1;
        } else {
          existingChecklistIds.add(checklistId);
          counts.checklists.created += 1;
          touchedTaskIds.add(taskId);
          if (!dryRun) {
            insertChecklist?.run(
              checklistId,
              taskId,
              checklist.title,
              checklist.position,
              nowIso,
              nowIso,
            );
          }
        }
        for (const item of checklist.items) {
          const itemId = deriveMigrationId(
            workspaceId,
            "checklist_item",
            `${task.externalId}\0${checklist.externalId}\0${item.externalId}`,
          );
          if (existingChecklistItemIds.has(itemId)) {
            counts.checklistItems.skipped += 1;
          } else {
            existingChecklistItemIds.add(itemId);
            counts.checklistItems.created += 1;
            touchedTaskIds.add(taskId);
            if (!dryRun) {
              insertChecklistItem?.run(
                itemId,
                checklistId,
                taskId,
                item.title,
                item.done ? 1 : 0,
                item.position,
                nowIso,
                nowIso,
              );
            }
          }
        }
      }

      for (let cmIdx = 0; cmIdx < task.comments.length; cmIdx += 1) {
        const comment = task.comments[cmIdx];
        if (!comment) {
          continue;
        }
        const commentId = deriveMigrationId(
          workspaceId,
          "comment",
          `${task.externalId}\0${comment.externalId}`,
        );
        if (existingCommentIds.has(commentId)) {
          counts.comments.skipped += 1;
          continue;
        }
        existingCommentIds.add(commentId);
        const authorId = resolveAuthor(
          comment.authorExternalId,
          `${taskPath}.comments[${cmIdx}].authorExternalId`,
        );
        const createdAt = comment.createdAt ?? nowIso;
        counts.comments.created += 1;
        touchedTaskIds.add(taskId);
        const commentProjectId = existingTaskProjectIds.get(taskId) ?? projectId;
        if (!dryRun) {
          insertComment?.run(
            commentId,
            taskId,
            commentProjectId,
            commentProjectId,
            commentProjectId,
            commentProjectId,
            authorId,
            comment.body,
            createdAt,
            comment.editedAt,
          );
        }
      }
    }

    if (!dryRun) {
      for (const [projectId, maxNumber] of projectMaxImportedNumber.entries()) {
        upsertTaskCounter?.run(projectId, maxNumber);
      }
    }

    const touchedNoteIds = new Set<string>();
    const insertNote = dryRun
      ? null
      : db.prepare(
          "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by, " +
            "created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );

    for (let index = 0; index < bundle.notes.length; index += 1) {
      const note = bundle.notes[index];
      if (!note) {
        continue;
      }
      const noteId = deriveMigrationId(workspaceId, "note", note.externalId);
      if (existingNoteIds.has(noteId)) {
        counts.notes.skipped += 1;
        continue;
      }
      existingNoteIds.add(noteId);
      const projectId =
        note.projectExternalId !== null ? (projectIdMap.get(note.projectExternalId) ?? null) : null;
      const createdBy = resolveAuthor(
        note.createdByExternalId,
        `notes[${index}].createdByExternalId`,
      );
      const createdAt = note.createdAt ?? nowIso;
      const updatedAt = note.updatedAt ?? createdAt;
      counts.notes.created += 1;
      touchedNoteIds.add(noteId);
      if (!dryRun) {
        insertNote?.run(
          noteId,
          workspaceId,
          projectId,
          note.title,
          note.body,
          note.pinned ? 1 : 0,
          createdBy,
          createdAt,
          updatedAt,
          note.archivedAt,
        );
      }
    }

    if (!dryRun) {
      if (touchedNoteIds.size > 0 || touchedTaskIds.size > 0 || touchedProjectIds.size > 0) {
        recalculateWorkspaceNoteLinks(db, workspaceId, nowIso);
      }

      const materializer = new SyncMaterializer({ db, now });
      const existingYjsDocs = new Set<string>(
        (
          db.prepare("SELECT document_name FROM yjs_documents").all() as unknown as {
            document_name: string;
          }[]
        ).map((row) => row.document_name),
      );

      const wsDocName = `workspace:${workspaceId}`;
      if (workspaceCreated || !existingYjsDocs.has(wsDocName)) {
        materializer.syncDocumentFromReadModel(wsDocName, {
          createIfMissing: true,
          throwOnError: true,
        });
      }

      for (const projectId of projectIdMap.values()) {
        const docName = `project:${projectId}`;
        if (touchedProjectIds.has(projectId) || !existingYjsDocs.has(docName)) {
          materializer.syncDocumentFromReadModel(docName, {
            createIfMissing: true,
            throwOnError: true,
          });
        }
      }

      for (const taskId of taskIdMap.values()) {
        const docName = `task:${taskId}`;
        if (touchedTaskIds.has(taskId) || !existingYjsDocs.has(docName)) {
          materializer.syncDocumentFromReadModel(docName, {
            createIfMissing: true,
            throwOnError: true,
          });
        }
      }

      for (const note of bundle.notes) {
        const noteId = deriveMigrationId(workspaceId, "note", note.externalId);
        const docName = `note:${noteId}`;
        if (touchedNoteIds.has(noteId) || !existingYjsDocs.has(docName)) {
          materializer.syncDocumentFromReadModel(docName, {
            createIfMissing: true,
            throwOnError: true,
          });
        }
      }

      options.onBeforeCommit?.();
    }

    return {
      dryRun,
      workspaceId,
      workspaceCreated,
      ownerUserId: ownerRow.id,
      ownerEmail: ownerRow.email,
      mappedMembers,
      unmappedMembers,
      membershipsAdded,
      counts,
      warnings,
    };
  };

  if (dryRun) {
    return runCore();
  }

  options.db.exec("BEGIN IMMEDIATE");
  try {
    const report = runCore();
    options.db.exec("COMMIT");
    return report;
  } catch (error) {
    try {
      options.db.exec("ROLLBACK");
    } catch {
      // rollback is best-effort when the transaction cannot be recovered
    }
    throw error;
  }
};
