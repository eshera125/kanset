import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_BOARD_AUTOMATION_SETTINGS,
  validateFieldOptions,
  validateFieldType,
  validateFieldValue,
  validateTaskFieldValuesMap,
  type AutomationRuleKind,
  type AutomationRunDto,
  type AutomationRunStatus,
  type BoardAutomationSettingsValues,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { resolveProjectPermissions } from "../projects/permissions";

export interface AutomationEngineOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly syncMirrors?: AutomationMirrorSync;
}

export interface RemovedAssignee {
  readonly taskId: string;
  readonly userId: string;
}

export interface AutomationExecutionResult {
  readonly runs: AutomationRunDto[];
  readonly changedTaskIds: string[];
  readonly transferredTaskIds: string[];
  readonly detachedChildIds: string[];
  readonly removedAssigneeUserIds: RemovedAssignee[];
  readonly automationsApplied: boolean;
}

export interface OnCreateAutomationResult extends AutomationExecutionResult {
  readonly finalAssigneeIds: string[];
  readonly fieldValues: Record<string, unknown>;
}

export interface AutomationSweepResult {
  readonly archivedTaskIds: string[];
  readonly runs: AutomationRunDto[];
  readonly checked: number;
}

export interface MutationOrigin {
  readonly source: "user" | "mcp";
  readonly operationId?: string;
  readonly mcpTokenId?: string;
}

export interface TargetScopeCheck {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly reason: "task" | "transfer" | "child_detach";
}

export type AssertTargetScope = (target: TargetScopeCheck) => void;

export interface MirrorContentPatch {
  readonly title?: string;
  readonly description?: string;
  readonly priority?: string;
  readonly dueDate?: string | null;
  readonly dueTime?: string | null;
  readonly color?: string | null;
  readonly responsible?: string | null;
  readonly assignees?: readonly string[];
  readonly tagIds?: readonly string[];
  readonly fieldValues?: Readonly<Record<string, unknown>>;
}

export type MutableMirrorContentPatch = {
  -readonly [K in keyof MirrorContentPatch]: MirrorContentPatch[K];
};

export interface AutomationMirrorSyncInput {
  readonly taskId: string;
  readonly actorId: string | null;
  readonly timestamp: string;
  readonly patch: MirrorContentPatch;
  readonly origin?: MutationOrigin;
  readonly assertTargetScope?: AssertTargetScope;
}

export type AutomationMirrorSync = (
  input: AutomationMirrorSyncInput,
) => readonly string[] | "forbidden";

export interface RunOnCreateInput {
  readonly taskId: string;
  readonly actorId: string | null;
  readonly explicitAssigneeIds?: readonly string[];
  readonly preserveAssigneeIds?: readonly string[];
  readonly fieldValues?: Record<string, unknown>;
  readonly recordActivity?: boolean;
  readonly transitionId?: string;
  readonly origin?: MutationOrigin;
  readonly assertTargetScope?: AssertTargetScope;
}

export interface RunCompletionInput {
  readonly taskId: string;
  readonly actorId: string | null;
  readonly transitionId?: string;
  readonly completedInCaller?: boolean;
  readonly origin?: MutationOrigin;
  readonly assertTargetScope?: AssertTargetScope;
}

export interface RunTransitionInput {
  readonly taskId: string;
  readonly actorId: string | null;
  readonly fromColumnId: string | null;
  readonly toColumnId: string | null;
  readonly trigger: "move" | "complete" | "uncomplete";
  readonly transitionId: string;
  readonly origin?: MutationOrigin;
  readonly assertTargetScope?: AssertTargetScope;
}

interface ProjectRow {
  id: string;
  workspace_id: string;
  workspace_kind: string;
  prefix: string;
  board_done_column_id: string | null;
}

interface TaskRow {
  id: string;
  workspace_id: string;
  project_id: string;
  human_id: string;
  title: string;
  description: string;
  column_id: string | null;
  priority: string;
  due_date: string | null;
  due_time: string | null;
  completed_at: string | null;
  archived_at: string | null;
  created_by: string;
  responsible_user_id: string | null;
  parent_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

interface ColumnRow {
  id: string;
  workspace_id: string;
  project_id: string;
  is_done_column: number;
  position: number;
  created_at: string;
}

interface SettingsRow {
  workspace_id: string;
  project_id: string;
  auto_move_on_complete: number;
  auto_complete_on_drop_to_done: number;
  auto_archive_completed: number;
  auto_archive_delay_days: number;
  on_create_assignee_mode: string;
  on_create_assignee_user_id: string | null;
}

interface FieldRow {
  id: string;
  workspace_id: string;
  type: string;
  options: string;
  archived_at: string | null;
}

interface OnDropRuleRow {
  id: string;
  workspace_id: string;
  project_id: string;
  column_id: string;
  set_column_id: string | null;
  due_date: string | null;
  due_time: string | null;
  assignee_user_id: string | null;
}

interface TransferRuleRow {
  id: string;
  workspace_id: string;
  project_id: string;
  target_project_id: string;
  target_column_id: string;
}

interface Accumulator {
  runs: AutomationRunDto[];
  changedTaskIds: Set<string>;
  transferredTaskIds: Set<string>;
  detachedChildIds: Set<string>;
  removedAssigneeUserIds: RemovedAssignee[];
  automationsApplied: boolean;
}

const MAX_CHAIN_DEPTH = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

const createAccumulator = (): Accumulator => ({
  runs: [],
  changedTaskIds: new Set(),
  transferredTaskIds: new Set(),
  detachedChildIds: new Set(),
  removedAssigneeUserIds: [],
  automationsApplied: false,
});

const snapshotResult = (acc: Accumulator): AutomationExecutionResult => ({
  runs: [...acc.runs],
  changedTaskIds: [...acc.changedTaskIds],
  transferredTaskIds: [...acc.transferredTaskIds],
  detachedChildIds: [...acc.detachedChildIds],
  removedAssigneeUserIds: [...acc.removedAssigneeUserIds],
  automationsApplied: acc.automationsApplied,
});

const mergeResult = (target: Accumulator, result: AutomationExecutionResult): void => {
  target.runs.push(...result.runs);
  for (const taskId of result.changedTaskIds) {
    target.changedTaskIds.add(taskId);
  }
  for (const taskId of result.transferredTaskIds) {
    target.transferredTaskIds.add(taskId);
  }
  for (const taskId of result.detachedChildIds) {
    target.detachedChildIds.add(taskId);
  }
  target.removedAssigneeUserIds.push(...result.removedAssigneeUserIds);
  if (result.automationsApplied) {
    target.automationsApplied = true;
  }
};

const parseJson = (raw: string, fallback: unknown): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
};

const uniqueIds = (ids: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
};

const invalidInput: () => never = () => {
  throw new HttpError("invalid_input", 400);
};

const PROJECT_SELECT =
  "SELECT p.id, p.workspace_id, w.kind AS workspace_kind, p.prefix, p.board_done_column_id " +
  "FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?";

const TASK_SELECT =
  "SELECT t.id, t.workspace_id, t.project_id, t.human_id, t.title, t.description, t.column_id, " +
  "t.priority, t.due_date, t.due_time, t.completed_at, t.archived_at, t.created_by, " +
  "t.responsible_user_id, t.parent_id, t.position, t.created_at, t.updated_at " +
  "FROM tasks t WHERE t.id = ?";

const COLUMN_SELECT =
  "SELECT id, workspace_id, project_id, is_done_column, position, created_at FROM columns ";

export class AutomationEngine {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly syncMirrors?: AutomationMirrorSync;

  constructor({ db, now, syncMirrors }: AutomationEngineOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.syncMirrors = syncMirrors;
  }

  private syncMirrorPeers(input: AutomationMirrorSyncInput): string[] {
    if (!this.syncMirrors) {
      return [];
    }
    const result = this.syncMirrors(input);
    if (result === "forbidden") {
      throw new HttpError("forbidden", 403);
    }
    return [...result];
  }

  private nowIso(at?: Date): string {
    return (at ?? this.now()).toISOString();
  }

  getSettings(projectId: string): BoardAutomationSettingsValues {
    const row = this.db
      .prepare(
        "SELECT workspace_id, project_id, auto_move_on_complete, " +
          "auto_complete_on_drop_to_done, auto_archive_completed, auto_archive_delay_days, " +
          "on_create_assignee_mode, on_create_assignee_user_id " +
          "FROM board_automation_settings WHERE project_id = ?",
      )
      .get(projectId) as unknown as SettingsRow | undefined;
    if (!row) {
      return {
        ...DEFAULT_BOARD_AUTOMATION_SETTINGS,
        onCreateDefaultFieldIds: [],
        onCreateRequiredFieldIds: [],
      };
    }
    const listIds = (table: string): string[] =>
      (
        this.db
          .prepare(
            `SELECT field_id FROM ${table} WHERE project_id = ? ` +
              "ORDER BY position ASC, field_id ASC",
          )
          .all(projectId) as unknown as { field_id: string }[]
      ).map((entry) => entry.field_id);
    return {
      autoMoveOnComplete: Number(row.auto_move_on_complete) === 1,
      autoCompleteOnDropToDone: Number(row.auto_complete_on_drop_to_done) === 1,
      autoArchiveCompleted: Number(row.auto_archive_completed) === 1,
      autoArchiveDelayDays: Number(row.auto_archive_delay_days),
      onCreateDefaultFieldIds: listIds("board_automation_default_fields"),
      onCreateRequiredFieldIds: listIds("board_automation_required_fields"),
      onCreateAssigneeMode:
        row.on_create_assignee_mode as BoardAutomationSettingsValues["onCreateAssigneeMode"],
      onCreateAssigneeUserId: row.on_create_assignee_user_id,
    };
  }

  private getProject(projectId: string): ProjectRow | undefined {
    return this.db.prepare(PROJECT_SELECT).get(projectId) as unknown as ProjectRow | undefined;
  }

  private getTask(taskId: string): TaskRow | undefined {
    return this.db.prepare(TASK_SELECT).get(taskId) as unknown as TaskRow | undefined;
  }

  private getColumn(projectId: string, columnId: string): ColumnRow | undefined {
    return this.db
      .prepare(`${COLUMN_SELECT}WHERE project_id = ? AND id = ?`)
      .get(projectId, columnId) as unknown as ColumnRow | undefined;
  }

  private resolveDoneColumn(project: ProjectRow): ColumnRow | undefined {
    if (project.board_done_column_id) {
      const configured = this.getColumn(project.id, project.board_done_column_id);
      if (configured) {
        return configured;
      }
    }
    return this.db
      .prepare(
        `${COLUMN_SELECT}WHERE project_id = ? AND is_done_column = 1 ` +
          "ORDER BY position ASC, created_at ASC, id ASC LIMIT 1",
      )
      .get(project.id) as unknown as ColumnRow | undefined;
  }

  private isWorkspaceMember(workspaceId: string, userId: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, userId),
    );
  }

  private loadAssignees(taskId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT user_id FROM task_assignees WHERE task_id = ? " +
            "ORDER BY created_at ASC, user_id ASC",
        )
        .all(taskId) as unknown as { user_id: string }[]
    ).map((row) => row.user_id);
  }

  private syncAssignees(
    taskId: string,
    userIds: readonly string[],
    now: string,
    originSource: "user" | "mcp" = "user",
  ): void {
    const existingRows = this.db
      .prepare("SELECT user_id, origin, origin_known FROM task_assignees WHERE task_id = ?")
      .all(taskId) as unknown as { user_id: string; origin: string; origin_known: number }[];
    const existingOrigin = new Map<string, { origin: "user" | "mcp"; known: number }>(
      existingRows.map((row) => [
        row.user_id,
        {
          origin: row.origin === "mcp" ? "mcp" : "user",
          known: Number(row.origin_known) === 1 ? 1 : 0,
        },
      ]),
    );
    this.db.prepare("DELETE FROM task_assignees WHERE task_id = ?").run(taskId);
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO task_assignees (task_id, user_id, origin, origin_known, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    );
    for (const userId of userIds) {
      const existing = existingOrigin.get(userId);
      const origin = existing ? existing.origin : originSource;
      const originKnown = existing ? existing.known : 1;
      insert.run(taskId, userId, origin === "mcp" ? "mcp" : "user", originKnown, now);
    }
  }

  private loadFieldValues(taskId: string): Record<string, unknown> {
    const rows = this.db
      .prepare(
        "SELECT field_id, value FROM task_field_values WHERE task_id = ? ORDER BY field_id ASC",
      )
      .all(taskId) as unknown as { field_id: string; value: string }[];
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      const value = parseJson(row.value, null);
      if (value !== null && value !== undefined) {
        result[row.field_id] = value;
      }
    }
    return result;
  }

  private getEnabledField(project: ProjectRow, fieldId: string): FieldRow | undefined {
    return this.db
      .prepare(
        "SELECT f.id, f.workspace_id, f.type, f.options, f.archived_at " +
          "FROM sticker_definitions f JOIN project_field_settings s " +
          "ON s.field_id = f.id AND s.workspace_id = f.workspace_id " +
          "WHERE s.project_id = ? AND f.id = ? AND f.workspace_id = ? AND f.archived_at IS NULL",
      )
      .get(project.id, fieldId, project.workspace_id) as unknown as FieldRow | undefined;
  }

  private validateStoredValue(
    project: ProjectRow,
    field: FieldRow,
    value: unknown,
  ): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
    const typeResult = validateFieldType(field.type);
    if (!typeResult.ok) {
      return { ok: false };
    }
    const optionsResult = validateFieldOptions(parseJson(field.options, []), typeResult.value);
    const options = optionsResult.ok ? optionsResult.value : [];
    const validated = validateFieldValue({ type: typeResult.value, options, value });
    if (!validated.ok) {
      return { ok: false };
    }
    if (
      typeResult.value === "person" &&
      validated.value !== null &&
      validated.value !== undefined
    ) {
      if (
        typeof validated.value !== "string" ||
        !this.isWorkspaceMember(project.workspace_id, validated.value)
      ) {
        return { ok: false };
      }
    }
    return { ok: true, value: validated.value ?? null };
  }

  normalizeFieldValuesForProject(projectId: string, input: unknown): Record<string, unknown> {
    const project = this.getProject(projectId);
    if (!project) {
      return invalidInput();
    }
    const parsed = validateTaskFieldValuesMap(input);
    if (!parsed.ok) {
      return invalidInput();
    }
    const normalized: Record<string, unknown> = {};
    for (const [fieldId, rawValue] of Object.entries(parsed.value)) {
      const field = this.getEnabledField(project, fieldId);
      if (!field) {
        return invalidInput();
      }
      const validated = this.validateStoredValue(project, field, rawValue);
      if (!validated.ok) {
        return invalidInput();
      }
      normalized[fieldId] = validated.value;
    }
    return normalized;
  }

  private writeFieldValues(
    task: TaskRow,
    values: Record<string, unknown>,
    timestamp: string,
  ): void {
    const upsert = this.db.prepare(
      "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(task_id, field_id) DO UPDATE SET " +
        "value = excluded.value, updated_at = excluded.updated_at",
    );
    const remove = this.db.prepare(
      "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
    );
    for (const [fieldId, value] of Object.entries(values)) {
      if (value === null || value === undefined) {
        remove.run(task.id, fieldId);
      } else {
        upsert.run(task.workspace_id, task.id, fieldId, JSON.stringify(value), timestamp);
      }
    }
  }

  private defaultFieldValue(
    project: ProjectRow,
    fieldId: string,
  ): { readonly value: unknown } | null {
    const field = this.getEnabledField(project, fieldId);
    if (!field) {
      return null;
    }
    const typeResult = validateFieldType(field.type);
    if (!typeResult.ok) {
      return null;
    }
    switch (typeResult.value) {
      case "checkbox":
        return { value: false };
      case "number":
        return { value: 0 };
      case "multi_select":
        return { value: [] };
      case "select": {
        const optionsResult = validateFieldOptions(parseJson(field.options, []), "select");
        if (!optionsResult.ok || optionsResult.value.length === 0) {
          return null;
        }
        return { value: optionsResult.value[0]?.id ?? null };
      }
      default:
        return null;
    }
  }

  private insertRun(input: {
    workspaceId: string;
    projectId: string;
    key: string;
    ruleKind: AutomationRuleKind;
    ruleId: string | null;
    taskId: string | null;
    actorId: string | null;
    status: AutomationRunStatus;
    result: Record<string, unknown>;
    acc?: Accumulator;
  }): AutomationRunDto | null {
    const existing = this.db
      .prepare("SELECT id FROM automation_runs WHERE idempotency_key = ?")
      .get(input.key);
    if (existing) {
      return null;
    }
    const id = randomUUID();
    const createdAt = this.nowIso();
    this.db
      .prepare(
        "INSERT INTO automation_runs (id, workspace_id, project_id, idempotency_key, " +
          "rule_kind, rule_id, task_id, task_ref_id, actor_id, status, result, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.workspaceId,
        input.projectId,
        input.key,
        input.ruleKind,
        input.ruleId,
        input.taskId,
        input.taskId,
        input.actorId,
        input.status,
        JSON.stringify(input.result),
        createdAt,
      );
    const dto: AutomationRunDto = {
      id,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      idempotencyKey: input.key,
      ruleKind: input.ruleKind,
      ruleId: input.ruleId,
      taskId: input.taskId,
      actorId: input.actorId,
      status: input.status,
      result: input.result,
      createdAt,
    };
    input.acc?.runs.push(dto);
    return dto;
  }

  private runExists(key: string): boolean {
    return (
      this.db.prepare("SELECT 1 AS ok FROM automation_runs WHERE idempotency_key = ?").get(key) !==
      undefined
    );
  }

  private recordActivity(input: {
    workspaceId: string;
    projectId: string;
    taskId: string;
    actorId: string | null;
    type: string;
    changes: Record<string, unknown>;
    origin?: MutationOrigin;
  }): string {
    const id = randomUUID();
    const source = input.origin?.source === "mcp" ? "mcp" : "user";
    const operationId = input.origin?.operationId ?? null;
    const mcpTokenId = input.origin?.mcpTokenId ?? null;
    this.db
      .prepare(
        "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, " +
          "actor_id, type, changes, source, operation_id, mcp_token_id, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.workspaceId,
        input.projectId,
        input.taskId,
        input.taskId,
        input.actorId,
        input.type,
        JSON.stringify(input.changes),
        source,
        operationId,
        mcpTokenId,
        this.nowIso(),
      );
    return id;
  }

  hasRunForTransition(taskId: string, transitionId: string): boolean {
    if (!transitionId) {
      return false;
    }
    const needle = `:${transitionId}:`;
    return (
      this.db
        .prepare(
          "SELECT 1 AS ok FROM automation_runs " +
            "WHERE task_ref_id = ? AND instr(idempotency_key, ?) > 0 LIMIT 1",
        )
        .get(taskId, needle) !== undefined
    );
  }

  private nextHumanId(project: ProjectRow): string {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO project_task_counters (project_id, last_number) VALUES (?, 0)",
      )
      .run(project.id);
    this.db
      .prepare(
        "UPDATE project_task_counters SET last_number = last_number + 1 WHERE project_id = ?",
      )
      .run(project.id);
    const row = this.db
      .prepare("SELECT last_number FROM project_task_counters WHERE project_id = ?")
      .get(project.id) as { last_number: number } | undefined;
    return `${project.prefix}-${Number(row?.last_number ?? 0)}`;
  }

  private assertRequiredValuesCovered(projectId: string, taskId: string): void {
    const settings = this.getSettings(projectId);
    if (settings.onCreateRequiredFieldIds.length === 0) {
      return;
    }
    const values = this.loadFieldValues(taskId);
    for (const fieldId of settings.onCreateRequiredFieldIds) {
      if (values[fieldId] === undefined || values[fieldId] === null) {
        invalidInput();
      }
    }
  }

  assertRequiredFieldsNotCleared(
    taskId: string,
    entries: readonly { readonly fieldId: string; readonly value: unknown }[],
    replace: boolean,
  ): void {
    const task = this.getTask(taskId);
    if (!task) {
      return;
    }
    const settings = this.getSettings(task.project_id);
    const required = new Set(settings.onCreateRequiredFieldIds);
    if (required.size === 0) {
      return;
    }
    const existing = this.loadFieldValues(taskId);
    const next: Record<string, unknown> = replace ? {} : { ...existing };
    for (const entry of entries) {
      if (required.has(entry.fieldId) && (entry.value === null || entry.value === undefined)) {
        invalidInput();
      }
      if (entry.value === null || entry.value === undefined) {
        delete next[entry.fieldId];
      } else {
        next[entry.fieldId] = entry.value;
      }
    }
    for (const fieldId of required) {
      if (existing[fieldId] !== undefined && next[fieldId] === undefined) {
        invalidInput();
      }
    }
  }

  runOnCreate(input: RunOnCreateInput): OnCreateAutomationResult {
    const task = this.getTask(input.taskId);
    if (!task) {
      return {
        ...snapshotResult(createAccumulator()),
        finalAssigneeIds: [],
        fieldValues: {},
      };
    }
    const project = this.getProject(task.project_id);
    if (!project) {
      return {
        ...snapshotResult(createAccumulator()),
        finalAssigneeIds: this.loadAssignees(task.id),
        fieldValues: this.loadFieldValues(task.id),
      };
    }
    const acc = createAccumulator();
    const now = this.nowIso();
    const settings = this.getSettings(project.id);
    const mirrorPatch: MutableMirrorContentPatch = {};

    if (input.fieldValues && Object.keys(input.fieldValues).length > 0) {
      const normalized = this.normalizeFieldValuesForProject(project.id, input.fieldValues);
      this.writeFieldValues(task, normalized, now);
    }

    const beforeDefaults = this.loadFieldValues(task.id);
    const appliedDefaults: Record<string, unknown> = {};
    for (const fieldId of settings.onCreateDefaultFieldIds) {
      if (beforeDefaults[fieldId] !== undefined) {
        continue;
      }
      const fallback = this.defaultFieldValue(project, fieldId);
      if (!fallback || fallback.value === null || fallback.value === undefined) {
        continue;
      }
      appliedDefaults[fieldId] = fallback.value;
    }
    if (Object.keys(appliedDefaults).length > 0) {
      this.writeFieldValues(task, appliedDefaults, now);
      mirrorPatch.fieldValues = appliedDefaults;
      acc.changedTaskIds.add(task.id);
      acc.automationsApplied = true;
      if (input.recordActivity !== false) {
        this.recordActivity({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          taskId: task.id,
          actorId: input.actorId,
          type: "task_updated",
          changes: {
            fieldValues: {
              from: beforeDefaults,
              to: { ...beforeDefaults, ...appliedDefaults },
            },
            automation: {
              from: null,
              to: { ruleKind: "board_settings", ruleId: "on_create_defaults" },
            },
          },
          origin: input.origin,
        });
      }
    }
    const createKeySuffix = input.transitionId ? `create:${input.transitionId}:` : "create";
    const createContext = input.transitionId
      ? {
          transitionId: input.transitionId,
          columnId: task.column_id,
          createdAt: task.created_at,
          createdBy: task.created_by,
        }
      : undefined;
    if (settings.onCreateDefaultFieldIds.length > 0) {
      const key = `board_settings|on_create_defaults|${task.id}|${createKeySuffix}`;
      if (!this.runExists(key)) {
        this.insertRun({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          key,
          ruleKind: "board_settings",
          ruleId: "on_create_defaults",
          taskId: task.id,
          actorId: input.actorId,
          status: Object.keys(appliedDefaults).length > 0 ? "applied" : "skipped",
          result:
            Object.keys(appliedDefaults).length > 0
              ? {
                  fieldValues: appliedDefaults,
                  fieldIds: settings.onCreateDefaultFieldIds,
                  ...createContext,
                }
              : {
                  reason: "no_default_values",
                  fieldIds: settings.onCreateDefaultFieldIds,
                  ...createContext,
                },
          acc,
        });
      }
    }

    const currentAssignees = this.loadAssignees(task.id);
    let nextAssignees = currentAssignees;
    const mode = settings.onCreateAssigneeMode;
    if (mode === "author") {
      const author = task.created_by;
      if (!currentAssignees.includes(author)) {
        nextAssignees = [author, ...currentAssignees];
      }
    } else if (mode === "specific" && settings.onCreateAssigneeUserId !== null) {
      const specific = settings.onCreateAssigneeUserId;
      if (this.isWorkspaceMember(task.workspace_id, specific)) {
        const preserve = (input.preserveAssigneeIds ?? []).filter((id) =>
          this.isWorkspaceMember(task.workspace_id, id),
        );
        const base =
          input.explicitAssigneeIds === undefined
            ? preserve
            : uniqueIds([...input.explicitAssigneeIds, ...preserve]);
        nextAssignees = base.includes(specific) ? base : [specific, ...base];
      }
    }
    nextAssignees = uniqueIds(
      nextAssignees.filter((id) => this.isWorkspaceMember(task.workspace_id, id)),
    );
    const assigneesChanged =
      nextAssignees.length !== currentAssignees.length ||
      nextAssignees.some((id, index) => id !== currentAssignees[index]);
    if (assigneesChanged) {
      this.syncAssignees(task.id, nextAssignees, now, input.origin?.source ?? "user");
      this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, task.id);
      mirrorPatch.assignees = nextAssignees;
      acc.changedTaskIds.add(task.id);
      acc.automationsApplied = true;
      if (input.recordActivity !== false) {
        this.recordActivity({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          taskId: task.id,
          actorId: input.actorId,
          type: "task_updated",
          changes: {
            assignees: { from: currentAssignees, to: nextAssignees },
            automation: {
              from: null,
              to: { ruleKind: "board_settings", ruleId: "on_create_assignee" },
            },
          },
          origin: input.origin,
        });
      }
    }
    if (mode !== "none") {
      const key = `board_settings|on_create_assignee|${task.id}|${createKeySuffix}`;
      if (!this.runExists(key)) {
        const configuredUserId =
          mode === "specific" ? settings.onCreateAssigneeUserId : task.created_by;
        this.insertRun({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          key,
          ruleKind: "board_settings",
          ruleId: "on_create_assignee",
          taskId: task.id,
          actorId: input.actorId,
          status: assigneesChanged ? "applied" : "skipped",
          result: assigneesChanged
            ? {
                mode,
                assigneeUserId: configuredUserId,
                assignees: nextAssignees,
                ...createContext,
              }
            : {
                reason: "already_assigned",
                mode,
                assigneeUserId: configuredUserId,
                assignees: nextAssignees,
                ...createContext,
              },
          acc,
        });
      }
    }

    this.assertRequiredValuesCovered(project.id, task.id);
    if (Object.keys(mirrorPatch).length > 0) {
      const mirrorPeerIds = this.syncMirrorPeers({
        taskId: task.id,
        actorId: input.actorId,
        timestamp: now,
        patch: mirrorPatch,
        ...(input.origin !== undefined ? { origin: input.origin } : {}),
        ...(input.assertTargetScope !== undefined
          ? { assertTargetScope: input.assertTargetScope }
          : {}),
      });
      for (const peerTaskId of mirrorPeerIds) {
        acc.changedTaskIds.add(peerTaskId);
      }
    }
    const finalFieldValues = this.loadFieldValues(task.id);
    return {
      ...snapshotResult(acc),
      finalAssigneeIds: nextAssignees,
      fieldValues: finalFieldValues,
    };
  }

  runTaskCompleted(input: RunCompletionInput): AutomationExecutionResult {
    const acc = createAccumulator();
    const task = this.getTask(input.taskId);
    if (!task) {
      return snapshotResult(acc);
    }
    const project = this.getProject(task.project_id);
    if (!project) {
      return snapshotResult(acc);
    }
    const settings = this.getSettings(project.id);
    const now = this.nowIso();
    const done = this.resolveDoneColumn(project);
    if (task.completed_at !== null && !input.completedInCaller) {
      return snapshotResult(acc);
    }
    const nextCompletedAt = task.completed_at ?? now;
    const nextColumnId =
      settings.autoMoveOnComplete && done !== undefined ? done.id : task.column_id;
    if (nextCompletedAt === task.completed_at && nextColumnId === task.column_id) {
      return snapshotResult(acc);
    }
    const changes: Record<string, unknown> = {};
    if (nextCompletedAt !== task.completed_at) {
      changes.completedAt = { from: task.completed_at, to: nextCompletedAt };
    }
    if (nextColumnId !== task.column_id) {
      changes.status = { from: task.column_id, to: nextColumnId };
      changes.automation = {
        from: null,
        to: { ruleKind: "board_settings", ruleId: "auto_move_on_complete" },
      };
    }
    this.db
      .prepare("UPDATE tasks SET completed_at = ?, column_id = ?, updated_at = ? WHERE id = ?")
      .run(nextCompletedAt, nextColumnId, now, task.id);
    const activityId = this.recordActivity({
      workspaceId: task.workspace_id,
      projectId: task.project_id,
      taskId: task.id,
      actorId: input.actorId,
      type: "task_completed",
      changes,
      origin: input.origin,
    });
    acc.changedTaskIds.add(task.id);
    const transitionId = input.transitionId ?? activityId;
    if (nextColumnId !== task.column_id && settings.autoMoveOnComplete && done) {
      const key =
        `board_settings|auto_move_on_complete|${task.id}|` +
        `complete:${transitionId}:${task.column_id ?? "none"}->${nextColumnId}`;
      if (!this.runExists(key)) {
        this.insertRun({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          key,
          ruleKind: "board_settings",
          ruleId: "auto_move_on_complete",
          taskId: task.id,
          actorId: input.actorId,
          status: "applied",
          result: {
            fromColumnId: task.column_id,
            toColumnId: nextColumnId,
            columnId: nextColumnId,
          },
          acc,
        });
        acc.automationsApplied = true;
      }
    }
    if (task.column_id !== nextColumnId) {
      mergeResult(
        acc,
        this.runTransitionInternal({
          taskId: task.id,
          actorId: input.actorId,
          fromColumnId: task.column_id,
          toColumnId: nextColumnId,
          trigger: "complete",
          transitionId,
          skipAutoMove: true,
          origin: input.origin,
          assertTargetScope: input.assertTargetScope,
        }),
      );
    }
    return snapshotResult(acc);
  }

  runTaskUncompleted(input: RunCompletionInput): AutomationExecutionResult {
    const acc = createAccumulator();
    const task = this.getTask(input.taskId);
    if (!task) {
      return snapshotResult(acc);
    }
    const project = this.getProject(task.project_id);
    if (!project) {
      return snapshotResult(acc);
    }
    const now = this.nowIso();
    const done = this.resolveDoneColumn(project);
    let nextColumnId = task.column_id;
    if (done && task.column_id === done.id) {
      const fallback = this.db
        .prepare(
          `${COLUMN_SELECT}WHERE project_id = ? AND id != ? ` +
            "ORDER BY is_done_column ASC, position ASC, created_at ASC, id ASC LIMIT 1",
        )
        .get(project.id, done.id) as unknown as ColumnRow | undefined;
      if (fallback) {
        nextColumnId = fallback.id;
      }
    }
    if (task.completed_at === null && nextColumnId === task.column_id) {
      return snapshotResult(acc);
    }
    const changes: Record<string, unknown> = {};
    if (task.completed_at !== null) {
      changes.completedAt = { from: task.completed_at, to: null };
    }
    if (nextColumnId !== task.column_id) {
      changes.status = { from: task.column_id, to: nextColumnId };
    }
    const originSource = input.origin?.source === "mcp" ? "mcp" : "user";
    if (task.completed_at !== null) {
      this.db
        .prepare(
          "UPDATE tasks SET completed_at = NULL, column_id = ?, due_email_origin = ?, " +
            "due_email_origin_known = 1, updated_at = ? WHERE id = ?",
        )
        .run(nextColumnId, originSource, now, task.id);
    } else {
      this.db
        .prepare("UPDATE tasks SET completed_at = NULL, column_id = ?, updated_at = ? WHERE id = ?")
        .run(nextColumnId, now, task.id);
    }
    const activityId = this.recordActivity({
      workspaceId: task.workspace_id,
      projectId: task.project_id,
      taskId: task.id,
      actorId: input.actorId,
      type: "task_uncompleted",
      changes,
      origin: input.origin,
    });
    acc.changedTaskIds.add(task.id);
    if (nextColumnId !== task.column_id) {
      const transitionId = input.transitionId ?? activityId;
      acc.automationsApplied = true;
      mergeResult(
        acc,
        this.runTransitionInternal({
          taskId: task.id,
          actorId: input.actorId,
          fromColumnId: task.column_id,
          toColumnId: nextColumnId,
          trigger: "uncomplete",
          transitionId,
          skipAutoMove: true,
          origin: input.origin,
          assertTargetScope: input.assertTargetScope,
        }),
      );
    }
    return snapshotResult(acc);
  }

  runTransition(input: RunTransitionInput): AutomationExecutionResult {
    return this.runTransitionInternal({ ...input, skipAutoMove: false });
  }

  private runTransitionInternal(
    input: RunTransitionInput & { readonly skipAutoMove: boolean },
  ): AutomationExecutionResult {
    const acc = createAccumulator();
    const initialTask = this.getTask(input.taskId);
    if (!initialTask || input.toColumnId === null || input.toColumnId === input.fromColumnId) {
      return snapshotResult(acc);
    }
    const transitionId = input.transitionId;
    if (
      !input.skipAutoMove &&
      input.trigger === "complete" &&
      input.fromColumnId !== null &&
      input.toColumnId !== null
    ) {
      const initialProject = this.getProject(initialTask.project_id);
      if (initialProject) {
        const settings = this.getSettings(initialProject.id);
        const done = this.resolveDoneColumn(initialProject);
        if (settings.autoMoveOnComplete && done && input.toColumnId === done.id) {
          const key =
            `board_settings|auto_move_on_complete|${initialTask.id}|` +
            `complete:${transitionId}:` +
            `${input.fromColumnId ?? "none"}->${input.toColumnId ?? "none"}`;
          if (!this.runExists(key)) {
            this.insertRun({
              workspaceId: initialTask.workspace_id,
              projectId: initialTask.project_id,
              key,
              ruleKind: "board_settings",
              ruleId: "auto_move_on_complete",
              taskId: initialTask.id,
              actorId: input.actorId,
              status: "applied",
              result: {
                fromColumnId: input.fromColumnId,
                toColumnId: input.toColumnId,
                columnId: input.toColumnId,
              },
              acc,
            });
            acc.automationsApplied = true;
            acc.changedTaskIds.add(initialTask.id);
          }
        }
      }
    }

    const pending: { fromColumnId: string | null; toColumnId: string }[] = [
      { fromColumnId: input.fromColumnId, toColumnId: input.toColumnId },
    ];
    const visitedRules = new Set<string>();
    let depth = 0;
    let loopGuardRecorded = false;

    while (pending.length > 0) {
      if (depth >= MAX_CHAIN_DEPTH) {
        const current = this.getTask(input.taskId);
        if (current && !loopGuardRecorded) {
          const project = this.getProject(current.project_id);
          if (project) {
            const next = pending[0];
            const key =
              `board_settings|loop_guard|${current.id}|` +
              `max-depth:${transitionId}:${depth}:${next?.toColumnId ?? "none"}`;
            if (!this.runExists(key)) {
              this.insertRun({
                workspaceId: current.workspace_id,
                projectId: current.project_id,
                key,
                ruleKind: "board_settings",
                ruleId: "loop_guard",
                taskId: current.id,
                actorId: input.actorId,
                status: "skipped",
                result: { reason: "max_chain_depth", depth },
                acc,
              });
              loopGuardRecorded = true;
            }
          }
        }
        break;
      }
      const step = pending.shift();
      if (!step) {
        break;
      }
      depth += 1;
      let task = this.getTask(input.taskId);
      if (!task) {
        break;
      }
      const project = this.getProject(task.project_id);
      if (!project) {
        continue;
      }
      if (task.column_id !== step.toColumnId) {
        continue;
      }
      const now = this.nowIso();
      const settings = this.getSettings(project.id);

      if (settings.autoCompleteOnDropToDone && task.completed_at === null) {
        const done = this.resolveDoneColumn(project);
        if (done && task.column_id === done.id) {
          const key =
            `board_settings|auto_complete_on_drop|${task.id}|` +
            `move:${transitionId}:${step.fromColumnId ?? "none"}->${step.toColumnId}`;
          if (!this.runExists(key)) {
            this.db
              .prepare("UPDATE tasks SET completed_at = ?, updated_at = ? WHERE id = ?")
              .run(now, now, task.id);
            acc.changedTaskIds.add(task.id);
            acc.automationsApplied = true;
            this.recordActivity({
              workspaceId: task.workspace_id,
              projectId: task.project_id,
              taskId: task.id,
              actorId: input.actorId,
              type: "task_completed",
              changes: {
                completedAt: { from: null, to: now },
                automation: {
                  from: null,
                  to: { ruleKind: "board_settings", ruleId: "auto_complete_on_drop" },
                },
              },
              origin: input.origin,
            });
            this.insertRun({
              workspaceId: task.workspace_id,
              projectId: task.project_id,
              key,
              ruleKind: "board_settings",
              ruleId: "auto_complete_on_drop",
              taskId: task.id,
              actorId: input.actorId,
              status: "applied",
              result: { columnId: task.column_id, completedAt: now },
              acc,
            });
          }
        }
      }
      task = this.getTask(input.taskId);
      if (!task) {
        break;
      }

      const onDropRule = this.db
        .prepare(
          "SELECT id, workspace_id, project_id, column_id, set_column_id, due_date, due_time, " +
            "assignee_user_id FROM on_drop_rules WHERE project_id = ? AND column_id = ?",
        )
        .get(task.project_id, task.column_id) as unknown as OnDropRuleRow | undefined;
      if (onDropRule) {
        const seenKey = `on_drop_rule:${onDropRule.id}`;
        const key =
          `on_drop_rule|${onDropRule.id}|${task.id}|` +
          `move:${transitionId}:${step.fromColumnId ?? "none"}->${step.toColumnId}`;
        if (visitedRules.has(seenKey)) {
          const loopKey =
            `board_settings|loop_guard|${task.id}|` + `repeat:${transitionId}:${seenKey}:${depth}`;
          if (!this.runExists(loopKey)) {
            this.insertRun({
              workspaceId: task.workspace_id,
              projectId: task.project_id,
              key: loopKey,
              ruleKind: "board_settings",
              ruleId: "loop_guard",
              taskId: task.id,
              actorId: input.actorId,
              status: "skipped",
              result: { reason: "loop_detected", ruleKind: "on_drop_rule", ruleId: onDropRule.id },
              acc,
            });
            loopGuardRecorded = true;
          }
          continue;
        }
        visitedRules.add(seenKey);
        if (this.runExists(key)) {
          continue;
        }
        const applied = this.applyOnDropRule({
          task,
          project,
          rule: onDropRule,
          key,
          actorId: input.actorId,
          acc,
          origin: input.origin,
          assertTargetScope: input.assertTargetScope,
        });
        if (applied.newColumnId !== null && applied.newColumnId !== task.column_id) {
          pending.push({ fromColumnId: task.column_id, toColumnId: applied.newColumnId });
        }
      }
      task = this.getTask(input.taskId);
      if (!task || !project) {
        continue;
      }
      if (task.column_id !== step.toColumnId) {
        continue;
      }
      const currentProject = this.getProject(task.project_id);
      if (!currentProject) {
        continue;
      }
      const transferRule = this.db
        .prepare(
          "SELECT r.id, r.workspace_id, r.project_id, r.target_project_id, r.target_column_id " +
            "FROM transfer_rules r JOIN transfer_rule_source_columns s " +
            "ON s.rule_id = r.id AND s.workspace_id = r.workspace_id " +
            "AND s.project_id = r.project_id " +
            "WHERE r.project_id = ? AND s.column_id = ? " +
            "ORDER BY r.created_at ASC, r.id ASC LIMIT 1",
        )
        .get(currentProject.id, task.column_id) as unknown as TransferRuleRow | undefined;
      if (transferRule) {
        const seenKey = `transfer_rule:${transferRule.id}`;
        const key =
          `transfer_rule|${transferRule.id}|${task.id}|` +
          `move:${transitionId}:${step.fromColumnId ?? "none"}->${step.toColumnId}`;
        if (visitedRules.has(seenKey)) {
          const loopKey =
            `board_settings|loop_guard|${task.id}|` + `repeat:${transitionId}:${seenKey}:${depth}`;
          if (!this.runExists(loopKey)) {
            this.insertRun({
              workspaceId: task.workspace_id,
              projectId: task.project_id,
              key: loopKey,
              ruleKind: "board_settings",
              ruleId: "loop_guard",
              taskId: task.id,
              actorId: input.actorId,
              status: "skipped",
              result: {
                reason: "loop_detected",
                ruleKind: "transfer_rule",
                ruleId: transferRule.id,
              },
              acc,
            });
            loopGuardRecorded = true;
          }
          continue;
        }
        visitedRules.add(seenKey);
        if (this.runExists(key)) {
          continue;
        }
        const transferred = this.applyTransferRule({
          task,
          project: currentProject,
          rule: transferRule,
          fromColumnId: step.toColumnId,
          key,
          actorId: input.actorId,
          acc,
          origin: input.origin,
          assertTargetScope: input.assertTargetScope,
        });
        if (transferred && transferRule.target_column_id !== task.column_id) {
          pending.push({
            fromColumnId: task.column_id,
            toColumnId: transferRule.target_column_id,
          });
        }
      }
    }
    return snapshotResult(acc);
  }

  private applyOnDropRule(input: {
    task: TaskRow;
    project: ProjectRow;
    rule: OnDropRuleRow;
    key: string;
    actorId: string | null;
    acc: Accumulator;
    origin?: MutationOrigin;
    assertTargetScope?: AssertTargetScope;
  }): { readonly newColumnId: string | null } {
    const { task, project, rule, actorId, acc, origin } = input;
    const now = this.nowIso();
    let nextColumnId = task.column_id;
    if (rule.set_column_id !== null) {
      const targetColumn = this.getColumn(project.id, rule.set_column_id);
      if (targetColumn) {
        nextColumnId = targetColumn.id;
      }
    }
    const dueExists = rule.due_date !== null;
    const nextDueDate = dueExists ? rule.due_date : task.due_date;
    const nextDueTime = dueExists ? rule.due_time : task.due_time;

    const currentAssignees = this.loadAssignees(task.id);
    let nextAssignees = currentAssignees;
    if (
      rule.assignee_user_id !== null &&
      this.isWorkspaceMember(task.workspace_id, rule.assignee_user_id) &&
      !currentAssignees.includes(rule.assignee_user_id)
    ) {
      nextAssignees = [...currentAssignees, rule.assignee_user_id];
    }

    const fieldRows = this.db
      .prepare(
        "SELECT field_id, value FROM on_drop_rule_field_values WHERE rule_id = ? " +
          "ORDER BY field_id ASC",
      )
      .all(rule.id) as unknown as { field_id: string; value: string }[];
    const requiredFieldIds = new Set(this.getSettings(project.id).onCreateRequiredFieldIds);
    const existingFieldValues = this.loadFieldValues(task.id);
    const fieldUpdates: Record<string, unknown> = {};
    for (const row of fieldRows) {
      const field = this.getEnabledField(project, row.field_id);
      if (!field) {
        continue;
      }
      const parsedValue = parseJson(row.value, null);
      const validated = this.validateStoredValue(project, field, parsedValue);
      if (!validated.ok) {
        continue;
      }
      if (validated.value === null && requiredFieldIds.has(row.field_id)) {
        continue;
      }
      fieldUpdates[row.field_id] = validated.value;
    }
    const changedFieldIds = Object.entries(fieldUpdates)
      .filter(([fieldId, value]) => {
        const previous = existingFieldValues[fieldId] ?? null;
        if (value === null) {
          return previous !== null;
        }
        return JSON.stringify(previous) !== JSON.stringify(value);
      })
      .map(([fieldId]) => fieldId);

    const columnChanged = nextColumnId !== task.column_id;
    const dueChanged = nextDueDate !== task.due_date || nextDueTime !== task.due_time;
    const assigneesChanged =
      nextAssignees.length !== currentAssignees.length ||
      nextAssignees.some((id, index) => id !== currentAssignees[index]);
    const fieldsChanged = changedFieldIds.length > 0;

    if (!columnChanged && !dueChanged && !assigneesChanged && !fieldsChanged) {
      this.insertRun({
        workspaceId: task.workspace_id,
        projectId: task.project_id,
        key: input.key,
        ruleKind: "on_drop_rule",
        ruleId: rule.id,
        taskId: task.id,
        actorId,
        status: "skipped",
        result: { reason: "no_changes", ruleId: rule.id },
        acc,
      });
      return { newColumnId: null };
    }

    const sets: string[] = [];
    const params: (string | null)[] = [];
    if (columnChanged) {
      sets.push("column_id = ?");
      params.push(nextColumnId);
    }
    if (dueChanged) {
      sets.push("due_date = ?");
      params.push(nextDueDate);
      sets.push("due_time = ?");
      params.push(nextDueTime);
      sets.push("due_email_origin = ?", "due_email_origin_known = 1");
      params.push(origin?.source === "mcp" ? "mcp" : "user");
    }
    sets.push("updated_at = ?");
    params.push(now);
    this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...params, task.id);
    if (assigneesChanged) {
      this.syncAssignees(task.id, nextAssignees, now, origin?.source ?? "user");
    }
    if (fieldsChanged) {
      const values: Record<string, unknown> = {};
      for (const fieldId of changedFieldIds) {
        values[fieldId] = fieldUpdates[fieldId] ?? null;
      }
      this.writeFieldValues(task, values, now);
    }

    const changes: Record<string, unknown> = {
      automation: {
        from: null,
        to: { ruleKind: "on_drop_rule", ruleId: rule.id },
      },
    };
    if (columnChanged) {
      changes.status = { from: task.column_id, to: nextColumnId };
    }
    if (dueChanged) {
      changes.dueDate = { from: task.due_date, to: nextDueDate };
      changes.dueTime = { from: task.due_time, to: nextDueTime };
    }
    if (assigneesChanged) {
      changes.assignees = { from: currentAssignees, to: nextAssignees };
    }
    if (fieldsChanged) {
      const fromValues: Record<string, unknown> = {};
      const toValues: Record<string, unknown> = {};
      for (const fieldId of changedFieldIds) {
        fromValues[fieldId] = existingFieldValues[fieldId] ?? null;
        toValues[fieldId] = fieldUpdates[fieldId] ?? null;
      }
      changes.fieldValues = { from: fromValues, to: toValues };
    }
    this.recordActivity({
      workspaceId: task.workspace_id,
      projectId: task.project_id,
      taskId: task.id,
      actorId,
      type: "task_updated",
      changes,
      origin,
    });
    const mirrorPatch: MutableMirrorContentPatch = {};
    if (dueChanged) {
      mirrorPatch.dueDate = nextDueDate;
      mirrorPatch.dueTime = nextDueTime;
    }
    if (assigneesChanged) {
      mirrorPatch.assignees = nextAssignees;
    }
    if (fieldsChanged) {
      const values: Record<string, unknown> = {};
      for (const fieldId of changedFieldIds) {
        values[fieldId] = fieldUpdates[fieldId] ?? null;
      }
      mirrorPatch.fieldValues = values;
    }
    if (Object.keys(mirrorPatch).length > 0) {
      const mirrorPeerIds = this.syncMirrorPeers({
        taskId: task.id,
        actorId,
        timestamp: now,
        patch: mirrorPatch,
        ...(origin !== undefined ? { origin } : {}),
        ...(input.assertTargetScope !== undefined
          ? { assertTargetScope: input.assertTargetScope }
          : {}),
      });
      for (const peerTaskId of mirrorPeerIds) {
        acc.changedTaskIds.add(peerTaskId);
      }
    }
    const result: Record<string, unknown> = {
      ruleId: rule.id,
      changedFields: changedFieldIds,
    };
    if (columnChanged) {
      result.columnId = nextColumnId;
    }
    if (dueChanged) {
      result.dueDate = nextDueDate;
      result.dueTime = nextDueTime;
    }
    if (assigneesChanged) {
      result.assignees = nextAssignees;
    }
    this.insertRun({
      workspaceId: task.workspace_id,
      projectId: task.project_id,
      key: input.key,
      ruleKind: "on_drop_rule",
      ruleId: rule.id,
      taskId: task.id,
      actorId,
      status: "applied",
      result,
      acc,
    });
    acc.changedTaskIds.add(task.id);
    acc.automationsApplied = true;
    return { newColumnId: columnChanged ? nextColumnId : null };
  }

  private applyTransferRule(input: {
    task: TaskRow;
    project: ProjectRow;
    rule: TransferRuleRow;
    fromColumnId: string;
    key: string;
    actorId: string | null;
    acc: Accumulator;
    origin?: MutationOrigin;
    assertTargetScope?: AssertTargetScope;
  }): boolean {
    const { task, project, rule, actorId, acc, origin, assertTargetScope } = input;
    const targetProject = this.getProject(rule.target_project_id);
    if (!targetProject || targetProject.workspace_id !== project.workspace_id) {
      this.insertRun({
        workspaceId: task.workspace_id,
        projectId: task.project_id,
        key: input.key,
        ruleKind: "transfer_rule",
        ruleId: rule.id,
        taskId: task.id,
        actorId,
        status: "failed",
        result: { reason: "target_project_unavailable", targetProjectId: rule.target_project_id },
        acc,
      });
      return false;
    }
    const targetColumn = this.getColumn(targetProject.id, rule.target_column_id);
    if (!targetColumn) {
      this.insertRun({
        workspaceId: task.workspace_id,
        projectId: task.project_id,
        key: input.key,
        ruleKind: "transfer_rule",
        ruleId: rule.id,
        taskId: task.id,
        actorId,
        status: "failed",
        result: { reason: "target_column_unavailable", targetColumnId: rule.target_column_id },
        acc,
      });
      return false;
    }
    const addRows = (
      this.db
        .prepare(
          "SELECT user_id FROM transfer_rule_add_assignees WHERE rule_id = ? ORDER BY user_id ASC",
        )
        .all(rule.id) as unknown as { user_id: string }[]
    ).map((row) => row.user_id);
    const removeRows = (
      this.db
        .prepare(
          "SELECT user_id FROM transfer_rule_remove_assignees WHERE rule_id = ? " +
            "ORDER BY user_id ASC",
        )
        .all(rule.id) as unknown as { user_id: string }[]
    ).map((row) => row.user_id);
    const removeSet = new Set(removeRows);
    const previousAssignees = this.loadAssignees(task.id);
    let nextAssignees = previousAssignees.filter((userId) => !removeSet.has(userId));
    for (const userId of addRows) {
      if (this.isWorkspaceMember(task.workspace_id, userId) && !nextAssignees.includes(userId)) {
        nextAssignees.push(userId);
      }
    }
    nextAssignees = uniqueIds(nextAssignees);
    if (actorId !== null) {
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: targetProject.id,
        userId: actorId,
      });
      const assignedAfter = task.responsible_user_id === actorId || nextAssignees.includes(actorId);
      if (assertTargetScope !== undefined) {
        // In MCP mode, fail closed and roll back the entire mutation if target project is
        // inaccessible, not editable by the user, or outside the token scope.
        if (
          !permissions ||
          !permissions.can("view_project", assignedAfter) ||
          !permissions.can("edit_tasks", assignedAfter)
        ) {
          throw new HttpError("forbidden", 403);
        }
        assertTargetScope({
          workspaceId: targetProject.workspace_id,
          projectId: targetProject.id,
          reason: "transfer",
        });
      } else if (!permissions || !permissions.can("view_project", assignedAfter)) {
        this.insertRun({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          key: input.key,
          ruleKind: "transfer_rule",
          ruleId: rule.id,
          taskId: task.id,
          actorId,
          status: "skipped",
          result: { reason: "target_project_inaccessible" },
          acc,
        });
        return false;
      }
    } else if (assertTargetScope !== undefined) {
      assertTargetScope({
        workspaceId: targetProject.workspace_id,
        projectId: targetProject.id,
        reason: "transfer",
      });
    }
    const removedAssignees = previousAssignees.filter((userId) => !nextAssignees.includes(userId));
    const addedAssignees = nextAssignees.filter((userId) => !previousAssignees.includes(userId));

    const fieldRows = this.db
      .prepare(
        "SELECT field_id, value FROM transfer_rule_field_values WHERE rule_id = ? " +
          "ORDER BY field_id ASC",
      )
      .all(rule.id) as unknown as { field_id: string; value: string }[];
    const targetFieldValues: Record<string, unknown> = {};
    for (const row of fieldRows) {
      const field = this.getEnabledField(targetProject, row.field_id);
      if (!field) {
        continue;
      }
      const validated = this.validateStoredValue(targetProject, field, parseJson(row.value, null));
      if (!validated.ok) {
        continue;
      }
      targetFieldValues[row.field_id] = validated.value;
    }

    const now = this.nowIso();
    const humanId = this.nextHumanId(targetProject);
    const positionRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS max_position FROM tasks " +
          "WHERE project_id = ? AND column_id = ? AND id != ?",
      )
      .get(targetProject.id, targetColumn.id, task.id) as { max_position: number } | undefined;
    const position = Number(positionRow?.max_position ?? -1) + 1;
    const childRows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, responsible_user_id FROM tasks " +
          "WHERE parent_id = ? ORDER BY id ASC",
      )
      .all(task.id) as unknown as {
      id: string;
      workspace_id: string;
      project_id: string;
      responsible_user_id: string | null;
    }[];

    if (assertTargetScope !== undefined) {
      for (const child of childRows) {
        if (actorId !== null) {
          const childPerms = resolveProjectPermissions({
            db: this.db,
            projectId: child.project_id,
            userId: actorId,
          });
          const childAssignees = this.loadAssignees(child.id);
          const childAssigned =
            child.responsible_user_id === actorId || childAssignees.includes(actorId);
          if (!childPerms || !childPerms.can("edit_tasks", childAssigned)) {
            throw new HttpError("forbidden", 403);
          }
        }
        assertTargetScope({
          workspaceId: child.workspace_id,
          projectId: child.project_id,
          reason: "child_detach",
        });
      }
    }

    const result: Record<string, unknown> = {
      ruleId: rule.id,
      fromProjectId: task.project_id,
      toProjectId: targetProject.id,
      fromColumnId: task.column_id,
      toColumnId: targetColumn.id,
      fromHumanId: task.human_id,
      humanId,
      addedAssigneeIds: addedAssignees,
      removedAssigneeIds: removedAssignees,
      fieldValues: targetFieldValues,
    };
    this.insertRun({
      workspaceId: task.workspace_id,
      projectId: task.project_id,
      key: input.key,
      ruleKind: "transfer_rule",
      ruleId: rule.id,
      taskId: task.id,
      actorId,
      status: "applied",
      result,
      acc,
    });
    for (const child of childRows) {
      this.db
        .prepare("UPDATE tasks SET parent_id = NULL, updated_at = ? WHERE id = ?")
        .run(now, child.id);
      this.recordActivity({
        workspaceId: child.workspace_id,
        projectId: child.project_id,
        taskId: child.id,
        actorId,
        type: "task_updated",
        changes: {
          parentId: { from: task.id, to: null },
          automation: {
            from: null,
            to: { ruleKind: "transfer_rule", ruleId: rule.id },
          },
        },
        origin,
      });
      acc.detachedChildIds.add(child.id);
    }
    this.db
      .prepare(
        "UPDATE tasks SET project_id = ?, column_id = ?, human_id = ?, parent_id = NULL, " +
          "position = ?, updated_at = ? WHERE id = ?",
      )
      .run(targetProject.id, targetColumn.id, humanId, position, now, task.id);
    if (
      nextAssignees.length !== previousAssignees.length ||
      nextAssignees.some((id, index) => id !== previousAssignees[index])
    ) {
      this.syncAssignees(task.id, nextAssignees, now, origin?.source ?? "user");
    }
    const previousFieldValues = this.loadFieldValues(task.id);
    this.db
      .prepare(
        "DELETE FROM task_field_values WHERE task_id = ? AND field_id NOT IN (" +
          "SELECT field_id FROM project_field_settings WHERE project_id = ?)",
      )
      .run(task.id, targetProject.id);
    if (Object.keys(targetFieldValues).length > 0) {
      const targetTask: TaskRow = {
        ...task,
        project_id: targetProject.id,
        column_id: targetColumn.id,
        human_id: humanId,
      };
      this.writeFieldValues(targetTask, targetFieldValues, now);
    }
    const nextFieldValues = this.loadFieldValues(task.id);
    const fromFieldValues: Record<string, unknown> = {};
    const toFieldValues: Record<string, unknown> = {};
    const mirrorFieldValues: Record<string, unknown> = {};
    const fieldIds = new Set<string>([
      ...Object.keys(previousFieldValues),
      ...Object.keys(nextFieldValues),
      ...Object.keys(targetFieldValues),
    ]);
    for (const fieldId of fieldIds) {
      const prevValue = previousFieldValues[fieldId] ?? null;
      const nextValue = nextFieldValues[fieldId] ?? null;
      if (JSON.stringify(prevValue) !== JSON.stringify(nextValue)) {
        fromFieldValues[fieldId] = prevValue;
        toFieldValues[fieldId] = nextValue;
        mirrorFieldValues[fieldId] = nextValue;
      }
    }
    for (const removedUserId of removedAssignees) {
      acc.removedAssigneeUserIds.push({ taskId: task.id, userId: removedUserId });
    }
    this.recordActivity({
      workspaceId: task.workspace_id,
      projectId: targetProject.id,
      taskId: task.id,
      actorId,
      type: "task_updated",
      changes: {
        projectId: { from: task.project_id, to: targetProject.id },
        humanId: { from: task.human_id, to: humanId },
        status: { from: task.column_id, to: targetColumn.id },
        parentId: { from: task.parent_id, to: null },
        assignees: { from: previousAssignees, to: nextAssignees },
        fieldValues: { from: fromFieldValues, to: toFieldValues },
        automation: {
          from: null,
          to: { ruleKind: "transfer_rule", ruleId: rule.id },
        },
      },
      origin,
    });
    const assigneesChanged =
      nextAssignees.length !== previousAssignees.length ||
      nextAssignees.some((id, index) => id !== previousAssignees[index]);
    const mirrorPatch: MutableMirrorContentPatch = {};
    if (assigneesChanged) {
      mirrorPatch.assignees = nextAssignees;
    }
    if (Object.keys(mirrorFieldValues).length > 0) {
      mirrorPatch.fieldValues = mirrorFieldValues;
    }
    if (Object.keys(mirrorPatch).length > 0) {
      const mirrorPeerIds = this.syncMirrorPeers({
        taskId: task.id,
        actorId,
        timestamp: now,
        patch: mirrorPatch,
        ...(origin !== undefined ? { origin } : {}),
        ...(assertTargetScope !== undefined ? { assertTargetScope } : {}),
      });
      for (const peerTaskId of mirrorPeerIds) {
        acc.changedTaskIds.add(peerTaskId);
      }
    }
    acc.changedTaskIds.add(task.id);
    acc.transferredTaskIds.add(task.id);
    acc.automationsApplied = true;
    return true;
  }

  sweepAutoArchive(
    now?: Date,
    options?: { readonly useExistingTransaction?: boolean },
  ): AutomationSweepResult {
    const at = now ?? this.now();
    const atIso = this.nowIso(at);
    const rows = this.db
      .prepare(
        "SELECT t.id, t.workspace_id, t.project_id, t.completed_at, " +
          "s.auto_archive_delay_days FROM tasks t " +
          "JOIN board_automation_settings s ON s.project_id = t.project_id " +
          "JOIN projects p ON p.id = t.project_id " +
          "JOIN workspaces w ON w.id = p.workspace_id " +
          "WHERE s.auto_archive_completed = 1 AND t.completed_at IS NOT NULL " +
          "AND t.archived_at IS NULL " +
          "ORDER BY t.completed_at ASC, t.id ASC",
      )
      .all() as unknown as {
      id: string;
      workspace_id: string;
      project_id: string;
      completed_at: string;
      auto_archive_delay_days: number;
    }[];
    const archivedTaskIds: string[] = [];
    const runs: AutomationRunDto[] = [];
    const manageTransaction = !options?.useExistingTransaction;
    if (manageTransaction) {
      this.db.exec("BEGIN IMMEDIATE");
    }
    try {
      for (const row of rows) {
        const completedAtMs = Date.parse(row.completed_at);
        if (!Number.isFinite(completedAtMs)) {
          continue;
        }
        const deadline = completedAtMs + Number(row.auto_archive_delay_days) * DAY_MS;
        if (deadline > at.getTime()) {
          continue;
        }
        const key = `board_settings|auto_archive_completed|${row.id}|archive:${row.completed_at}`;
        if (this.runExists(key)) {
          continue;
        }
        this.db
          .prepare("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?")
          .run(atIso, atIso, row.id);
        this.recordActivity({
          workspaceId: row.workspace_id,
          projectId: row.project_id,
          taskId: row.id,
          actorId: null,
          type: "task_archived",
          changes: {
            archivedAt: { from: null, to: atIso },
            automation: {
              from: null,
              to: { ruleKind: "board_settings", ruleId: "auto_archive_completed" },
            },
          },
        });
        const acc = createAccumulator();
        this.insertRun({
          workspaceId: row.workspace_id,
          projectId: row.project_id,
          key,
          ruleKind: "board_settings",
          ruleId: "auto_archive_completed",
          taskId: row.id,
          actorId: null,
          status: "applied",
          result: {
            completedAt: row.completed_at,
            delayDays: Number(row.auto_archive_delay_days),
            archivedAt: atIso,
          },
          acc,
        });
        runs.push(...acc.runs);
        archivedTaskIds.push(row.id);
      }
      if (manageTransaction) {
        this.db.exec("COMMIT");
      }
    } catch (error) {
      if (manageTransaction) {
        this.db.exec("ROLLBACK");
      }
      throw error;
    }
    return { archivedTaskIds, runs, checked: rows.length };
  }

  runScheduledAutomations(
    now?: Date,
    options?: { readonly useExistingTransaction?: boolean },
  ): AutomationSweepResult {
    return this.sweepAutoArchive(now, options);
  }
}
