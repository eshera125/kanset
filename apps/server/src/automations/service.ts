import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AUTOMATION_RULES_MAX_PER_PROJECT,
  AUTOMATION_RUNS_DEFAULT_LIMIT,
  AUTOMATION_RUNS_MAX_LIMIT,
  AUTOMATION_RULE_KINDS,
  AUTOMATION_RUN_STATUSES,
  DEFAULT_BOARD_AUTOMATION_SETTINGS,
  validateAutomationId,
  validateBoardAutomationSettingsInput,
  validateFieldOptions,
  validateFieldType,
  validateFieldValue,
  validateOnDropRuleInput,
  validateOnDropRulePatch,
  validateTransferRuleInput,
  validateTransferRulePatch,
  type AutomationRuleKind,
  type AutomationRunDto,
  type AutomationRunListResponse,
  type AutomationRunStatus,
  type BoardAutomationSettingsDto,
  type BoardAutomationSettingsInput,
  type BoardAutomationSettingsValues,
  type OnCreateAssigneeMode,
  type OnDropRuleDto,
  type OnDropRuleInput,
  type OnDropRulePatch,
  type TransferRuleDto,
  type TransferRuleInput,
  type TransferRulePatch,
  type ValidationResult,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { resolveProjectPermissions, type ProjectPermissions } from "../projects/permissions";
import { SyncMaterializer } from "../sync/materializer";
import { AutomationEngine, type AutomationSweepResult } from "./engine";

export type AutomationErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "project_not_found"
  | "rule_not_found"
  | "rule_conflict"
  | "service_unavailable";

export class AutomationError extends HttpError {
  readonly code: AutomationErrorCode;

  constructor(code: AutomationErrorCode, status: number) {
    super(code, status);
    this.name = "AutomationError";
    this.code = code;
  }
}

export interface AutomationsServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
}

interface ProjectRow {
  id: string;
  workspace_id: string;
  workspace_kind: string;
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
  created_at: string;
  updated_at: string;
}

interface FieldRow {
  id: string;
  workspace_id: string;
  type: string;
  options: string;
  archived_at: string | null;
}

interface ColumnRow {
  id: string;
  workspace_id: string;
  project_id: string;
}

interface TransferRuleRow {
  id: string;
  workspace_id: string;
  project_id: string;
  target_project_id: string;
  target_column_id: string;
  created_at: string;
  updated_at: string;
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
  created_at: string;
  updated_at: string;
}

interface NormalizedFieldValue {
  fieldId: string;
  value: unknown;
}

const invalidInput: () => never = () => {
  throw new AutomationError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const parseJson = (raw: string, fallback: unknown): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
};

export class AutomationsService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly engine: AutomationEngine;
  private readonly syncMaterializer: SyncMaterializer;

  constructor({ db, now }: AutomationsServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.engine = new AutomationEngine({ db, now: this.now });
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private transaction<T>(action: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private getProjectRow(projectId: string): ProjectRow | undefined {
    return this.db
      .prepare(
        "SELECT p.id, p.workspace_id, w.kind AS workspace_kind FROM projects p " +
          "JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?",
      )
      .get(projectId) as unknown as ProjectRow | undefined;
  }

  private requireProjectAccess(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const project = this.getProjectRow(projectId);
    if (!project) {
      throw new AutomationError("project_not_found", 404);
    }
    const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
    if (!permissions || !permissions.canView()) {
      throw new AutomationError("project_not_found", 404);
    }
    if (project.workspace_kind !== "team") {
      throw new AutomationError("workspace_not_team", 400);
    }
    return { project, permissions };
  }

  private requireProjectManager(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const access = this.requireProjectAccess(userId, projectId);
    if (!access.permissions.canProject("manage_automations")) {
      throw new AutomationError("forbidden", 403);
    }
    return access;
  }

  private isWorkspaceMember(workspaceId: string, userId: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, userId),
    );
  }

  private requireWorkspaceMemberUser(project: ProjectRow, userId: string): void {
    if (!this.isWorkspaceMember(project.workspace_id, userId)) {
      invalidInput();
    }
  }

  private getColumnRow(
    workspaceId: string,
    projectId: string,
    columnId: string,
  ): ColumnRow | undefined {
    return this.db
      .prepare(
        "SELECT id, workspace_id, project_id FROM columns " +
          "WHERE workspace_id = ? AND project_id = ? AND id = ?",
      )
      .get(workspaceId, projectId, columnId) as unknown as ColumnRow | undefined;
  }

  private getEnabledFieldRow(project: ProjectRow, fieldId: string): FieldRow | undefined {
    return this.db
      .prepare(
        "SELECT f.id, f.workspace_id, f.type, f.options, f.archived_at " +
          "FROM sticker_definitions f JOIN project_field_settings s " +
          "ON s.field_id = f.id AND s.workspace_id = f.workspace_id " +
          "WHERE s.project_id = ? AND f.id = ? AND f.workspace_id = ? AND f.archived_at IS NULL",
      )
      .get(project.id, fieldId, project.workspace_id) as unknown as FieldRow | undefined;
  }

  private validateFieldValueForWorkspace(
    field: FieldRow,
    value: unknown,
    workspaceId: string,
  ): unknown {
    const type = unwrap(validateFieldType(field.type));
    const options = unwrap(validateFieldOptions(parseJson(field.options, []), type));
    const validated = unwrap(validateFieldValue({ type, options, value }));
    if (type === "person" && validated !== null) {
      if (typeof validated !== "string" || !this.isWorkspaceMember(workspaceId, validated)) {
        return invalidInput();
      }
    }
    return validated;
  }

  private normalizeFieldValues(
    project: ProjectRow,
    fieldValues: Record<string, unknown>,
  ): NormalizedFieldValue[] {
    return Object.entries(fieldValues).map(([fieldId, value]) => {
      const field = this.getEnabledFieldRow(project, fieldId);
      if (!field) {
        return invalidInput();
      }
      return {
        fieldId,
        value: this.validateFieldValueForWorkspace(field, value, project.workspace_id),
      };
    });
  }

  private validateFieldIds(project: ProjectRow, fieldIds: readonly string[]): void {
    for (const fieldId of fieldIds) {
      if (!this.getEnabledFieldRow(project, fieldId)) {
        invalidInput();
      }
    }
  }

  private settingsRow(projectId: string): SettingsRow | undefined {
    return this.db
      .prepare(
        "SELECT workspace_id, project_id, auto_move_on_complete, " +
          "auto_complete_on_drop_to_done, auto_archive_completed, auto_archive_delay_days, " +
          "on_create_assignee_mode, on_create_assignee_user_id, created_at, updated_at " +
          "FROM board_automation_settings WHERE project_id = ?",
      )
      .get(projectId) as unknown as SettingsRow | undefined;
  }

  private ensureSettingsRow(project: ProjectRow): SettingsRow {
    const now = this.nowIso();
    this.db
      .prepare(
        "INSERT OR IGNORE INTO board_automation_settings " +
          "(workspace_id, project_id, created_at, updated_at) VALUES (?, ?, ?, ?)",
      )
      .run(project.workspace_id, project.id, now, now);
    const row = this.settingsRow(project.id);
    if (!row) {
      throw new AutomationError("invalid_input", 400);
    }
    return row;
  }

  private settingsFieldIds(table: string, projectId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT field_id FROM ${table} WHERE project_id = ? ORDER BY position ASC, field_id ASC`,
        )
        .all(projectId) as unknown as { field_id: string }[]
    ).map((row) => row.field_id);
  }

  private settingsValuesFromRow(
    project: ProjectRow,
    row: SettingsRow,
  ): BoardAutomationSettingsValues {
    return {
      autoMoveOnComplete: Number(row.auto_move_on_complete) === 1,
      autoCompleteOnDropToDone: Number(row.auto_complete_on_drop_to_done) === 1,
      autoArchiveCompleted: Number(row.auto_archive_completed) === 1,
      autoArchiveDelayDays: Number(row.auto_archive_delay_days),
      onCreateDefaultFieldIds: this.settingsFieldIds("board_automation_default_fields", project.id),
      onCreateRequiredFieldIds: this.settingsFieldIds(
        "board_automation_required_fields",
        project.id,
      ),
      onCreateAssigneeMode: row.on_create_assignee_mode as OnCreateAssigneeMode,
      onCreateAssigneeUserId: row.on_create_assignee_user_id,
    };
  }

  private toSettingsDto(project: ProjectRow, row: SettingsRow): BoardAutomationSettingsDto {
    return {
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      ...this.settingsValuesFromRow(project, row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private readSettings(project: ProjectRow): BoardAutomationSettingsDto {
    const row = this.ensureSettingsRow(project);
    return this.toSettingsDto(project, row);
  }

  private validateSettingsValues(project: ProjectRow, values: BoardAutomationSettingsValues): void {
    if (values.onCreateAssigneeMode === "specific") {
      if (values.onCreateAssigneeUserId === null) {
        return invalidInput();
      }
      this.requireWorkspaceMemberUser(project, values.onCreateAssigneeUserId);
    } else if (values.onCreateAssigneeUserId !== null) {
      invalidInput();
    }
    this.validateFieldIds(project, values.onCreateDefaultFieldIds);
    this.validateFieldIds(project, values.onCreateRequiredFieldIds);
  }

  private persistSettings(
    project: ProjectRow,
    values: BoardAutomationSettingsValues,
  ): BoardAutomationSettingsDto {
    return this.transaction(() => {
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO board_automation_settings (workspace_id, project_id, " +
            "auto_move_on_complete, auto_complete_on_drop_to_done, auto_archive_completed, " +
            "auto_archive_delay_days, on_create_assignee_mode, on_create_assignee_user_id, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(project_id) DO UPDATE SET " +
            "auto_move_on_complete = excluded.auto_move_on_complete, " +
            "auto_complete_on_drop_to_done = excluded.auto_complete_on_drop_to_done, " +
            "auto_archive_completed = excluded.auto_archive_completed, " +
            "auto_archive_delay_days = excluded.auto_archive_delay_days, " +
            "on_create_assignee_mode = excluded.on_create_assignee_mode, " +
            "on_create_assignee_user_id = excluded.on_create_assignee_user_id, " +
            "updated_at = excluded.updated_at",
        )
        .run(
          project.workspace_id,
          project.id,
          values.autoMoveOnComplete ? 1 : 0,
          values.autoCompleteOnDropToDone ? 1 : 0,
          values.autoArchiveCompleted ? 1 : 0,
          values.autoArchiveDelayDays,
          values.onCreateAssigneeMode,
          values.onCreateAssigneeUserId,
          now,
          now,
        );
      const insertField = this.db.prepare(
        "INSERT INTO board_automation_default_fields " +
          "(workspace_id, project_id, field_id, position) VALUES (?, ?, ?, ?)",
      );
      const insertRequired = this.db.prepare(
        "INSERT INTO board_automation_required_fields " +
          "(workspace_id, project_id, field_id, position) VALUES (?, ?, ?, ?)",
      );
      this.db
        .prepare("DELETE FROM board_automation_default_fields WHERE project_id = ?")
        .run(project.id);
      this.db
        .prepare("DELETE FROM board_automation_required_fields WHERE project_id = ?")
        .run(project.id);
      values.onCreateDefaultFieldIds.forEach((fieldId, index) => {
        insertField.run(project.workspace_id, project.id, fieldId, index);
      });
      values.onCreateRequiredFieldIds.forEach((fieldId, index) => {
        insertRequired.run(project.workspace_id, project.id, fieldId, index);
      });
      return this.readSettings(project);
    });
  }

  getSettings(userId: string, projectId: string): BoardAutomationSettingsDto {
    const { project } = this.requireProjectAccess(userId, projectId);
    return this.readSettings(project);
  }

  putSettings(userId: string, projectId: string, input: unknown): BoardAutomationSettingsDto {
    const { project } = this.requireProjectManager(userId, projectId);
    const patch: BoardAutomationSettingsInput = unwrap(validateBoardAutomationSettingsInput(input));
    const values: BoardAutomationSettingsValues = {
      ...DEFAULT_BOARD_AUTOMATION_SETTINGS,
      ...patch,
    };
    this.validateSettingsValues(project, values);
    return this.persistSettings(project, values);
  }

  patchSettings(userId: string, projectId: string, input: unknown): BoardAutomationSettingsDto {
    const { project } = this.requireProjectManager(userId, projectId);
    const patch = unwrap(validateBoardAutomationSettingsInput(input));
    const currentRow = this.settingsRow(project.id);
    const base: BoardAutomationSettingsValues = currentRow
      ? this.settingsValuesFromRow(project, currentRow)
      : {
          ...DEFAULT_BOARD_AUTOMATION_SETTINGS,
          onCreateDefaultFieldIds: [],
          onCreateRequiredFieldIds: [],
        };
    const values: BoardAutomationSettingsValues = { ...base, ...patch };
    if (
      patch.onCreateAssigneeMode !== undefined &&
      patch.onCreateAssigneeMode !== "specific" &&
      patch.onCreateAssigneeUserId === undefined
    ) {
      values.onCreateAssigneeUserId = null;
    }
    this.validateSettingsValues(project, values);
    return this.persistSettings(project, values);
  }

  private transferRuleRow(projectId: string, ruleId: string): TransferRuleRow | undefined {
    return this.db
      .prepare(
        "SELECT id, workspace_id, project_id, target_project_id, target_column_id, " +
          "created_at, updated_at FROM transfer_rules WHERE id = ? AND project_id = ?",
      )
      .get(ruleId, projectId) as unknown as TransferRuleRow | undefined;
  }

  private requireTransferRule(project: ProjectRow, ruleId: string): TransferRuleRow {
    const row = this.transferRuleRow(project.id, ruleId);
    if (!row || row.workspace_id !== project.workspace_id) {
      throw new AutomationError("rule_not_found", 404);
    }
    return row;
  }

  private stringColumn(sql: string, ruleId: string): string[] {
    return (this.db.prepare(sql).all(ruleId) as unknown as { value: string }[]).map(
      (row) => row.value,
    );
  }

  private fieldValuesMap(ruleId: string, table: string): Record<string, unknown> {
    const rows = this.db
      .prepare(`SELECT field_id, value FROM ${table} WHERE rule_id = ? ORDER BY field_id ASC`)
      .all(ruleId) as unknown as { field_id: string; value: string }[];
    const values: Record<string, unknown> = {};
    for (const row of rows) {
      values[row.field_id] = parseJson(row.value, null);
    }
    return values;
  }

  private toTransferRuleDto(row: TransferRuleRow): TransferRuleDto {
    const sourceColumnIds = this.stringColumn(
      "SELECT column_id AS value FROM transfer_rule_source_columns " +
        "WHERE rule_id = ? ORDER BY position ASC, column_id ASC",
      row.id,
    );
    const addAssigneeIds = this.stringColumn(
      "SELECT user_id AS value FROM transfer_rule_add_assignees " +
        "WHERE rule_id = ? ORDER BY user_id ASC",
      row.id,
    );
    const removeAssigneeIds = this.stringColumn(
      "SELECT user_id AS value FROM transfer_rule_remove_assignees " +
        "WHERE rule_id = ? ORDER BY user_id ASC",
      row.id,
    );
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      sourceColumnIds,
      targetProjectId: row.target_project_id,
      targetColumnId: row.target_column_id,
      addAssigneeIds,
      removeAssigneeIds,
      fieldValues: this.fieldValuesMap(row.id, "transfer_rule_field_values"),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private requireTargetProject(
    userId: string,
    project: ProjectRow,
    targetProjectId: string,
  ): ProjectRow {
    const target = this.getProjectRow(targetProjectId);
    if (!target || target.workspace_id !== project.workspace_id) {
      return invalidInput();
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId: target.id,
      userId,
    });
    if (!permissions || !permissions.canView()) {
      return invalidInput();
    }
    return target;
  }

  private validateTransferRuleReferences(
    userId: string,
    project: ProjectRow,
    input: TransferRuleInput,
  ): { targetProject: ProjectRow; fieldValues: NormalizedFieldValue[] } {
    for (const columnId of input.sourceColumnIds) {
      if (!this.getColumnRow(project.workspace_id, project.id, columnId)) {
        invalidInput();
      }
    }
    const targetProject = this.requireTargetProject(userId, project, input.targetProjectId);
    if (!this.getColumnRow(targetProject.workspace_id, targetProject.id, input.targetColumnId)) {
      invalidInput();
    }
    for (const userIdValue of [...input.addAssigneeIds, ...input.removeAssigneeIds]) {
      this.requireWorkspaceMemberUser(project, userIdValue);
    }
    return {
      targetProject,
      fieldValues: this.normalizeFieldValues(targetProject, input.fieldValues),
    };
  }

  private assertRuleLimit(projectId: string): void {
    const row = this.db
      .prepare(
        "SELECT " +
          "(SELECT COUNT(*) FROM transfer_rules WHERE project_id = ?) + " +
          "(SELECT COUNT(*) FROM on_drop_rules WHERE project_id = ?) AS count",
      )
      .get(projectId, projectId) as { count: number } | undefined;
    if (Number(row?.count ?? 0) >= AUTOMATION_RULES_MAX_PER_PROJECT) {
      invalidInput();
    }
  }

  private writeTransferRuleChildren(
    ruleId: string,
    project: ProjectRow,
    input: TransferRuleInput,
    fieldValues: readonly NormalizedFieldValue[],
  ): void {
    this.db.prepare("DELETE FROM transfer_rule_source_columns WHERE rule_id = ?").run(ruleId);
    this.db.prepare("DELETE FROM transfer_rule_add_assignees WHERE rule_id = ?").run(ruleId);
    this.db.prepare("DELETE FROM transfer_rule_remove_assignees WHERE rule_id = ?").run(ruleId);
    this.db.prepare("DELETE FROM transfer_rule_field_values WHERE rule_id = ?").run(ruleId);
    const insertSource = this.db.prepare(
      "INSERT INTO transfer_rule_source_columns " +
        "(rule_id, workspace_id, project_id, column_id, position) VALUES (?, ?, ?, ?, ?)",
    );
    input.sourceColumnIds.forEach((columnId, index) => {
      insertSource.run(ruleId, project.workspace_id, project.id, columnId, index);
    });
    const insertAdd = this.db.prepare(
      "INSERT INTO transfer_rule_add_assignees (rule_id, workspace_id, project_id, user_id) " +
        "VALUES (?, ?, ?, ?)",
    );
    for (const assigneeId of input.addAssigneeIds) {
      insertAdd.run(ruleId, project.workspace_id, project.id, assigneeId);
    }
    const insertRemove = this.db.prepare(
      "INSERT INTO transfer_rule_remove_assignees (rule_id, workspace_id, project_id, user_id) " +
        "VALUES (?, ?, ?, ?)",
    );
    for (const assigneeId of input.removeAssigneeIds) {
      insertRemove.run(ruleId, project.workspace_id, project.id, assigneeId);
    }
    const insertValue = this.db.prepare(
      "INSERT INTO transfer_rule_field_values " +
        "(rule_id, workspace_id, project_id, field_id, value) VALUES (?, ?, ?, ?, ?)",
    );
    for (const entry of fieldValues) {
      insertValue.run(
        ruleId,
        project.workspace_id,
        project.id,
        entry.fieldId,
        JSON.stringify(entry.value),
      );
    }
  }

  listTransferRules(userId: string, projectId: string): TransferRuleDto[] {
    const { project } = this.requireProjectAccess(userId, projectId);
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, target_project_id, target_column_id, " +
          "created_at, updated_at FROM transfer_rules WHERE project_id = ? AND workspace_id = ? " +
          "ORDER BY created_at ASC, id ASC",
      )
      .all(project.id, project.workspace_id) as unknown as TransferRuleRow[];
    return rows.map((row) => this.toTransferRuleDto(row));
  }

  createTransferRule(userId: string, projectId: string, input: unknown): TransferRuleDto {
    const { project } = this.requireProjectManager(userId, projectId);
    const validated = unwrap(validateTransferRuleInput(input));
    const { targetProject, fieldValues } = this.validateTransferRuleReferences(
      userId,
      project,
      validated,
    );
    this.assertRuleLimit(project.id);
    return this.transaction(() => {
      const id = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO transfer_rules (id, workspace_id, project_id, target_project_id, " +
            "target_column_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          project.workspace_id,
          project.id,
          targetProject.id,
          validated.targetColumnId,
          now,
          now,
        );
      this.writeTransferRuleChildren(id, project, validated, fieldValues);
      return this.toTransferRuleDto(this.requireTransferRule(project, id));
    });
  }

  updateTransferRule(
    userId: string,
    projectId: string,
    ruleId: string,
    input: unknown,
  ): TransferRuleDto {
    const { project } = this.requireProjectManager(userId, projectId);
    const existing = this.requireTransferRule(project, ruleId);
    const patch: TransferRulePatch = unwrap(validateTransferRulePatch(input));
    const current = this.toTransferRuleDto(existing);
    const merged: TransferRuleInput = {
      sourceColumnIds: patch.sourceColumnIds ?? current.sourceColumnIds,
      targetProjectId: patch.targetProjectId ?? current.targetProjectId,
      targetColumnId: patch.targetColumnId ?? current.targetColumnId,
      addAssigneeIds: patch.addAssigneeIds ?? current.addAssigneeIds,
      removeAssigneeIds: patch.removeAssigneeIds ?? current.removeAssigneeIds,
      fieldValues: patch.fieldValues ?? current.fieldValues,
    };
    const validated = unwrap(validateTransferRuleInput(merged));
    const { targetProject, fieldValues } = this.validateTransferRuleReferences(
      userId,
      project,
      validated,
    );
    return this.transaction(() => {
      const now = this.nowIso();
      this.db
        .prepare(
          "UPDATE transfer_rules SET target_project_id = ?, target_column_id = ?, updated_at = ? " +
            "WHERE id = ? AND project_id = ? AND workspace_id = ?",
        )
        .run(
          targetProject.id,
          validated.targetColumnId,
          now,
          ruleId,
          project.id,
          project.workspace_id,
        );
      this.writeTransferRuleChildren(ruleId, project, validated, fieldValues);
      return this.toTransferRuleDto(this.requireTransferRule(project, ruleId));
    });
  }

  deleteTransferRule(userId: string, projectId: string, ruleId: string): void {
    const { project } = this.requireProjectManager(userId, projectId);
    this.requireTransferRule(project, ruleId);
    this.db
      .prepare("DELETE FROM transfer_rules WHERE id = ? AND project_id = ? AND workspace_id = ?")
      .run(ruleId, project.id, project.workspace_id);
  }

  private onDropRuleRow(projectId: string, ruleId: string): OnDropRuleRow | undefined {
    return this.db
      .prepare(
        "SELECT id, workspace_id, project_id, column_id, set_column_id, due_date, due_time, " +
          "assignee_user_id, created_at, updated_at FROM on_drop_rules " +
          "WHERE id = ? AND project_id = ?",
      )
      .get(ruleId, projectId) as unknown as OnDropRuleRow | undefined;
  }

  private requireOnDropRule(project: ProjectRow, ruleId: string): OnDropRuleRow {
    const row = this.onDropRuleRow(project.id, ruleId);
    if (!row || row.workspace_id !== project.workspace_id) {
      throw new AutomationError("rule_not_found", 404);
    }
    return row;
  }

  private toOnDropRuleDto(row: OnDropRuleRow): OnDropRuleDto {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      columnId: row.column_id,
      setColumnId: row.set_column_id,
      dueDate: row.due_date,
      dueTime: row.due_time,
      assigneeUserId: row.assignee_user_id,
      fieldValues: this.fieldValuesMap(row.id, "on_drop_rule_field_values"),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private validateOnDropRuleReferences(
    project: ProjectRow,
    input: OnDropRuleInput,
  ): NormalizedFieldValue[] {
    if (!this.getColumnRow(project.workspace_id, project.id, input.columnId)) {
      invalidInput();
    }
    if (
      input.setColumnId !== null &&
      !this.getColumnRow(project.workspace_id, project.id, input.setColumnId)
    ) {
      invalidInput();
    }
    if (input.assigneeUserId !== null) {
      this.requireWorkspaceMemberUser(project, input.assigneeUserId);
    }
    return this.normalizeFieldValues(project, input.fieldValues);
  }

  private onDropRuleInput(row: OnDropRuleRow): OnDropRuleInput {
    return {
      columnId: row.column_id,
      setColumnId: row.set_column_id,
      dueDate: row.due_date,
      dueTime: row.due_time,
      assigneeUserId: row.assignee_user_id,
      fieldValues: this.fieldValuesMap(row.id, "on_drop_rule_field_values"),
    };
  }

  private writeOnDropFieldValues(
    ruleId: string,
    project: ProjectRow,
    fieldValues: readonly NormalizedFieldValue[],
  ): void {
    this.db.prepare("DELETE FROM on_drop_rule_field_values WHERE rule_id = ?").run(ruleId);
    const insert = this.db.prepare(
      "INSERT INTO on_drop_rule_field_values " +
        "(rule_id, workspace_id, project_id, field_id, value) VALUES (?, ?, ?, ?, ?)",
    );
    for (const entry of fieldValues) {
      insert.run(
        ruleId,
        project.workspace_id,
        project.id,
        entry.fieldId,
        JSON.stringify(entry.value),
      );
    }
  }

  listOnDropRules(userId: string, projectId: string): OnDropRuleDto[] {
    const { project } = this.requireProjectAccess(userId, projectId);
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, column_id, set_column_id, due_date, due_time, " +
          "assignee_user_id, created_at, updated_at FROM on_drop_rules " +
          "WHERE project_id = ? AND workspace_id = ? ORDER BY created_at ASC, id ASC",
      )
      .all(project.id, project.workspace_id) as unknown as OnDropRuleRow[];
    return rows.map((row) => this.toOnDropRuleDto(row));
  }

  private assertNoDuplicateOnDropColumn(
    projectId: string,
    columnId: string,
    excludeRuleId?: string,
  ): void {
    const row =
      excludeRuleId === undefined
        ? this.db
            .prepare("SELECT id FROM on_drop_rules WHERE project_id = ? AND column_id = ?")
            .get(projectId, columnId)
        : this.db
            .prepare(
              "SELECT id FROM on_drop_rules WHERE project_id = ? AND column_id = ? AND id != ?",
            )
            .get(projectId, columnId, excludeRuleId);
    if (row) {
      throw new AutomationError("rule_conflict", 409);
    }
  }

  createOnDropRule(userId: string, projectId: string, input: unknown): OnDropRuleDto {
    const { project } = this.requireProjectManager(userId, projectId);
    const validated = unwrap(validateOnDropRuleInput(input));
    const fieldValues = this.validateOnDropRuleReferences(project, validated);
    this.assertRuleLimit(project.id);
    this.assertNoDuplicateOnDropColumn(project.id, validated.columnId);
    return this.transaction(() => {
      const id = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO on_drop_rules (id, workspace_id, project_id, column_id, set_column_id, " +
            "due_date, due_time, assignee_user_id, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          project.workspace_id,
          project.id,
          validated.columnId,
          validated.setColumnId,
          validated.dueDate,
          validated.dueTime,
          validated.assigneeUserId,
          now,
          now,
        );
      this.writeOnDropFieldValues(id, project, fieldValues);
      return this.toOnDropRuleDto(this.requireOnDropRule(project, id));
    });
  }

  updateOnDropRule(
    userId: string,
    projectId: string,
    ruleId: string,
    input: unknown,
  ): OnDropRuleDto {
    const { project } = this.requireProjectManager(userId, projectId);
    const existing = this.requireOnDropRule(project, ruleId);
    const patch: OnDropRulePatch = unwrap(validateOnDropRulePatch(input));
    const merged: OnDropRuleInput = { ...this.onDropRuleInput(existing), ...patch };
    const validated = unwrap(validateOnDropRuleInput(merged));
    const fieldValues = this.validateOnDropRuleReferences(project, validated);
    if (validated.columnId !== existing.column_id) {
      this.assertNoDuplicateOnDropColumn(project.id, validated.columnId, ruleId);
    }
    return this.transaction(() => {
      const now = this.nowIso();
      this.db
        .prepare(
          "UPDATE on_drop_rules SET column_id = ?, set_column_id = ?, due_date = ?, " +
            "due_time = ?, assignee_user_id = ?, updated_at = ? " +
            "WHERE id = ? AND project_id = ? AND workspace_id = ?",
        )
        .run(
          validated.columnId,
          validated.setColumnId,
          validated.dueDate,
          validated.dueTime,
          validated.assigneeUserId,
          now,
          ruleId,
          project.id,
          project.workspace_id,
        );
      this.writeOnDropFieldValues(ruleId, project, fieldValues);
      return this.toOnDropRuleDto(this.requireOnDropRule(project, ruleId));
    });
  }

  deleteOnDropRule(userId: string, projectId: string, ruleId: string): void {
    const { project } = this.requireProjectManager(userId, projectId);
    this.requireOnDropRule(project, ruleId);
    this.db
      .prepare("DELETE FROM on_drop_rules WHERE id = ? AND project_id = ? AND workspace_id = ?")
      .run(ruleId, project.id, project.workspace_id);
  }

  listRuns(
    userId: string,
    projectId: string,
    input: {
      readonly taskId?: string;
      readonly ruleKind?: string;
      readonly status?: string;
      readonly limit?: string;
      readonly offset?: string;
    } = {},
  ): AutomationRunListResponse {
    const { project, permissions } = this.requireProjectAccess(userId, projectId);
    const conditions = ["workspace_id = ?", "project_id = ?"];
    const params: (string | number)[] = [project.workspace_id, project.id];
    if (permissions.ownOnly) {
      conditions.push(
        "COALESCE(task_id, task_ref_id) IS NOT NULL AND EXISTS (" +
          "SELECT 1 FROM tasks t " +
          "WHERE t.id = COALESCE(automation_runs.task_id, automation_runs.task_ref_id) AND (" +
          "t.responsible_user_id = ? OR EXISTS (" +
          "SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id AND ta.user_id = ?" +
          ")))",
      );
      params.push(userId, userId);
    }
    if (input.taskId !== undefined && input.taskId.length > 0) {
      const parsed = validateAutomationId(input.taskId);
      if (!parsed.ok) {
        return invalidInput();
      }
      conditions.push("task_ref_id = ?");
      params.push(parsed.value);
    }
    if (input.ruleKind !== undefined && input.ruleKind.length > 0) {
      if (!AUTOMATION_RULE_KINDS.includes(input.ruleKind as AutomationRuleKind)) {
        return invalidInput();
      }
      conditions.push("rule_kind = ?");
      params.push(input.ruleKind);
    }
    if (input.status !== undefined && input.status.length > 0) {
      if (!AUTOMATION_RUN_STATUSES.includes(input.status as AutomationRunStatus)) {
        return invalidInput();
      }
      conditions.push("status = ?");
      params.push(input.status);
    }
    const parseInteger = (raw: string | undefined, fallback: number, min: number): number => {
      if (raw === undefined || raw === "") {
        return fallback;
      }
      if (!/^\d+$/.test(raw)) {
        return invalidInput();
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < min) {
        return invalidInput();
      }
      return parsed;
    };
    const limitRaw = parseInteger(input.limit, AUTOMATION_RUNS_DEFAULT_LIMIT, 1);
    if (limitRaw > AUTOMATION_RUNS_MAX_LIMIT) {
      return invalidInput();
    }
    const limit = limitRaw;
    const offset = parseInteger(input.offset, 0, 0);
    const where = conditions.join(" AND ");
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM automation_runs WHERE ${where}`)
      .get(...params) as { count: number } | undefined;
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, idempotency_key, rule_kind, rule_id, task_id, " +
          "task_ref_id, actor_id, status, result, created_at FROM automation_runs " +
          `WHERE ${where} ORDER BY created_at ASC, rowid ASC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as {
      id: string;
      workspace_id: string;
      project_id: string;
      idempotency_key: string;
      rule_kind: string;
      rule_id: string | null;
      task_id: string | null;
      task_ref_id: string | null;
      actor_id: string | null;
      status: string;
      result: string;
      created_at: string;
    }[];
    const runs: AutomationRunDto[] = rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      idempotencyKey: row.idempotency_key,
      ruleKind: row.rule_kind as AutomationRuleKind,
      ruleId: row.rule_id,
      taskId: row.task_id ?? row.task_ref_id,
      actorId: row.actor_id,
      status: row.status as AutomationRunStatus,
      result: parseJson(row.result, {}) as Record<string, unknown>,
      createdAt: row.created_at,
    }));
    return {
      runs,
      total: Number(totalRow?.count ?? 0),
      limit,
      offset,
    };
  }

  runScheduledAutomations(now?: Date): AutomationSweepResult {
    return this.transaction(() => {
      const result = this.engine.runScheduledAutomations(now, { useExistingTransaction: true });
      for (const taskId of result.archivedTaskIds) {
        this.syncMaterializer.syncDocumentFromReadModel(`task:${taskId}`, {
          createIfMissing: true,
        });
      }
      return result;
    });
  }

  sweepAutoArchive(now?: Date): AutomationSweepResult {
    return this.runScheduledAutomations(now);
  }
}
