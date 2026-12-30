import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  FIELD_NAME_MAX_LENGTH,
  parseArchivedFilterValues,
  TASK_FIELDS_BATCH_MAX_IDS,
  validateFieldColor,
  validateFieldIcon,
  validateFieldId,
  validateFieldName,
  validateFieldOptions,
  validateFieldType,
  validateFieldValue,
  validateProjectFieldSettingsInput,
  validateTaskFieldValuesMap,
  type FieldDefinitionDto,
  type FieldOptionDto,
  type ProjectFieldSettingDto,
  type ValidationResult,
  type WorkspaceRole,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { AutomationEngine } from "../automations/engine";
import { resolveProjectPermissions, type ProjectPermissions } from "../projects/permissions";
import { SyncMaterializer } from "../sync/materializer";
import { isMirrorFieldAvailable } from "../tasks/mirror";
import type { SyncAccessRevoker } from "../sync/registry";

export type FieldErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "field_not_found"
  | "field_name_taken"
  | "project_not_found"
  | "task_not_found"
  | "service_unavailable";

export class FieldError extends HttpError {
  readonly code: FieldErrorCode;

  constructor(code: FieldErrorCode, status: number) {
    super(code, status);
    this.name = "FieldError";
    this.code = code;
  }
}

export interface FieldsServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
}

export interface ListFieldsInput {
  readonly archived?: unknown;
  readonly includeArchived?: unknown;
}

export interface CreateFieldInput {
  readonly name?: unknown;
  readonly type?: unknown;
  readonly options?: unknown;
  readonly color?: unknown;
  readonly icon?: unknown;
  readonly projectId?: unknown;
}

export interface UpdateFieldInput {
  readonly name?: unknown;
  readonly options?: unknown;
  readonly color?: unknown;
  readonly icon?: unknown;
  readonly archived?: unknown;
}

export interface DuplicateFieldInput {
  readonly projectId?: unknown;
}

export interface UpdateProjectFieldsInput {
  readonly fields?: unknown;
}

interface FieldRow {
  id: string;
  workspace_id: string;
  name: string;
  type: string;
  options: string;
  color: string | null;
  icon: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

interface ProjectFieldSettingRow {
  workspace_id: string;
  project_id: string;
  field_id: string;
  position: number;
  visible: number;
  label: string | null;
  color: string | null;
  icon: string | null;
  required: number;
  show_on_card: number;
  created_at: string;
  updated_at: string;
}

interface ProjectRow {
  id: string;
  workspace_id: string;
  workspace_kind: string;
}

interface TaskContextRow {
  id: string;
  workspace_id: string;
  project_id: string;
  responsible_user_id: string | null;
  mirror_of_task_id: string | null;
  workspace_kind: string;
}

const FIELD_SELECT =
  "SELECT f.id, f.workspace_id, f.name, f.type, f.options, f.color, f.icon, f.created_by, " +
  "f.created_at, f.updated_at, f.archived_at FROM sticker_definitions f ";

const PROJECT_FIELD_SETTING_SELECT =
  "SELECT s.workspace_id, s.project_id, s.field_id, s.position, s.visible, s.label, s.color, " +
  "s.icon, s.required, s.show_on_card, s.created_at, s.updated_at " +
  "FROM project_field_settings s ";

const invalidInput = (): never => {
  throw new FieldError("invalid_input", 400);
};

const parseOptionalProjectId = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    return invalidInput();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return invalidInput();
  }
  return trimmed;
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const parseJson = (raw: string, fallback: unknown): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
};

export class FieldsService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly syncMaterializer: SyncMaterializer;
  private readonly automations: AutomationEngine;
  private transactionDepth = 0;

  constructor({ db, now, revoker }: FieldsServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
    this.automations = new AutomationEngine({ db, now: this.now });
  }

  private syncSnapshot(documentName: string): void {
    if (this.transactionDepth === 0) {
      this.syncMaterializer.syncDocumentFromReadModel(documentName);
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private transaction<T>(action: () => T): T {
    if (this.transactionDepth > 0) {
      return action();
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.transactionDepth += 1;
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.transactionDepth -= 1;
    }
  }

  private findWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): { kind: string; role: WorkspaceRole } | undefined {
    return this.db
      .prepare(
        "SELECT w.kind AS kind, wm.role AS role FROM workspaces w " +
          "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "WHERE w.id = ?",
      )
      .get(userId, workspaceId) as { kind: string; role: WorkspaceRole } | undefined;
  }

  private requireWorkspaceMember(
    userId: string,
    workspaceId: string,
  ): { workspaceId: string; role: WorkspaceRole } {
    const membership = this.findWorkspaceMembership(userId, workspaceId);
    if (membership) {
      return { workspaceId, role: membership.role };
    }
    const workspace = this.db
      .prepare("SELECT kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { kind: string } | undefined;
    if (!workspace || workspace.kind !== "team") {
      throw new FieldError("workspace_not_found", 404);
    }
    throw new FieldError("forbidden", 403);
  }

  private requireWorkspaceAdmin(
    userId: string,
    workspaceId: string,
  ): { workspaceId: string; role: WorkspaceRole } {
    const member = this.requireWorkspaceMember(userId, workspaceId);
    if (member.role !== "owner" && member.role !== "admin") {
      throw new FieldError("forbidden", 403);
    }
    return member;
  }

  private getFieldRow(fieldId: string): FieldRow | undefined {
    return this.db.prepare(`${FIELD_SELECT}WHERE f.id = ?`).get(fieldId) as unknown as
      FieldRow | undefined;
  }

  private requireFieldForAdmin(
    userId: string,
    fieldId: string,
  ): { row: FieldRow; workspaceId: string } {
    const row = this.getFieldRow(fieldId);
    if (!row) {
      throw new FieldError("field_not_found", 404);
    }
    const membership = this.findWorkspaceMembership(userId, row.workspace_id);
    if (!membership) {
      throw new FieldError("field_not_found", 404);
    }
    if (membership.role !== "owner" && membership.role !== "admin") {
      throw new FieldError("forbidden", 403);
    }
    return { row, workspaceId: row.workspace_id };
  }

  private parseOptionsRow(row: FieldRow): FieldOptionDto[] {
    const typeResult = validateFieldType(row.type);
    if (!typeResult.ok) {
      return [];
    }
    const parsed = validateFieldOptions(parseJson(row.options, []), typeResult.value);
    return parsed.ok ? parsed.value : [];
  }

  private countFieldUsage(fieldId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM task_field_values " +
          "WHERE field_id = ? AND value NOT IN ('null', 'false', '[]', '\"\"')",
      )
      .get(fieldId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  private toFieldDto(row: FieldRow): FieldDefinitionDto {
    const type = validateFieldType(row.type);
    if (!type.ok) {
      throw new FieldError("invalid_input", 400);
    }
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      type: type.value,
      options: this.parseOptionsRow(row),
      color: row.color ?? null,
      icon: row.icon ?? null,
      usageCount: this.countFieldUsage(row.id),
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
    };
  }

  private fieldNameConflict(workspaceId: string, name: string, excludeId?: string): boolean {
    const row =
      excludeId === undefined
        ? this.db
            .prepare(
              "SELECT id FROM sticker_definitions WHERE workspace_id = ? AND name = ? COLLATE NOCASE",
            )
            .get(workspaceId, name)
        : this.db
            .prepare(
              "SELECT id FROM sticker_definitions " +
                "WHERE workspace_id = ? AND name = ? COLLATE NOCASE AND id != ?",
            )
            .get(workspaceId, name, excludeId);
    return Boolean(row);
  }

  listFields(
    userId: string,
    workspaceId: string,
    input: ListFieldsInput = {},
  ): FieldDefinitionDto[] {
    this.requireWorkspaceMember(userId, workspaceId);
    const archived = unwrap(parseArchivedFilterValues(input.archived, input.includeArchived));
    const filter = archived ?? "active";
    const rows = this.db
      .prepare(
        `${FIELD_SELECT}WHERE f.workspace_id = ? ORDER BY f.name COLLATE NOCASE ASC, f.id ASC`,
      )
      .all(workspaceId) as unknown as FieldRow[];
    return rows
      .filter((row) => {
        if (filter === "active") {
          return row.archived_at === null;
        }
        if (filter === "archived") {
          return row.archived_at !== null;
        }
        return true;
      })
      .map((row) => this.toFieldDto(row));
  }

  private uniqueCopyName(workspaceId: string, sourceName: string): string {
    const makeCandidate = (suffix: string): string => {
      const maxBase = Math.max(1, FIELD_NAME_MAX_LENGTH - suffix.length);
      const base =
        sourceName.length > maxBase ? sourceName.slice(0, maxBase).trimEnd() : sourceName;
      return `${base}${suffix}`;
    };
    let candidate = makeCandidate(" (копия)");
    let index = 2;
    while (this.fieldNameConflict(workspaceId, candidate)) {
      candidate = makeCandidate(` (копия ${index})`);
      index += 1;
    }
    return candidate;
  }

  private requireProjectForFieldAttach(
    userId: string,
    workspaceId: string,
    projectId: string,
  ): ProjectRow {
    const access = this.requireProjectAccess(userId, projectId);
    if (access.project.workspace_id !== workspaceId) {
      throw new FieldError("project_not_found", 404);
    }
    if (!access.permissions.canProject("manage_fields")) {
      throw new FieldError("forbidden", 403);
    }
    return access.project;
  }

  private attachFieldToProject(
    workspaceId: string,
    projectId: string,
    fieldId: string,
    timestamp: string,
  ): void {
    this.db
      .prepare(
        "INSERT INTO project_field_settings (workspace_id, project_id, field_id, position, " +
          "visible, label, color, icon, required, show_on_card, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, 1, NULL, NULL, NULL, 0, 1, ?, ?) " +
          "ON CONFLICT(project_id, field_id) DO NOTHING",
      )
      .run(
        workspaceId,
        projectId,
        fieldId,
        this.nextProjectFieldPosition(projectId),
        timestamp,
        timestamp,
      );
  }

  createField(userId: string, workspaceId: string, input: CreateFieldInput): FieldDefinitionDto {
    this.requireWorkspaceAdmin(userId, workspaceId);
    const name = unwrap(validateFieldName(input.name));
    const type = unwrap(validateFieldType(input.type));
    const options = unwrap(validateFieldOptions(input.options, type));
    const color = input.color === undefined ? null : unwrap(validateFieldColor(input.color));
    const icon = input.icon === undefined ? null : unwrap(validateFieldIcon(input.icon));
    const targetProjectId = parseOptionalProjectId(input.projectId);
    if (targetProjectId !== undefined) {
      this.requireProjectForFieldAttach(userId, workspaceId, targetProjectId);
    }
    const dto = this.transaction(() => {
      if (this.fieldNameConflict(workspaceId, name)) {
        throw new FieldError("field_name_taken", 409);
      }
      const id = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO sticker_definitions (id, workspace_id, name, type, options, color, icon, " +
            "created_by, created_at, updated_at, archived_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        )
        .run(id, workspaceId, name, type, JSON.stringify(options), color, icon, userId, now, now);
      if (targetProjectId) {
        this.attachFieldToProject(workspaceId, targetProjectId, id, now);
      }
      const row = this.getFieldRow(id);
      if (!row) {
        throw new FieldError("field_not_found", 404);
      }
      return this.toFieldDto(row);
    });
    if (targetProjectId) {
      this.syncSnapshot(`project:${targetProjectId}`);
    }
    return dto;
  }

  duplicateField(
    userId: string,
    fieldId: string,
    input: DuplicateFieldInput = {},
  ): FieldDefinitionDto {
    const { row: current, workspaceId } = this.requireFieldForAdmin(userId, fieldId);
    const targetProjectId = parseOptionalProjectId(input.projectId);
    if (targetProjectId !== undefined) {
      this.requireProjectForFieldAttach(userId, workspaceId, targetProjectId);
    }
    const type = unwrap(validateFieldType(current.type));
    const options = this.parseOptionsRow(current);
    const dto = this.transaction(() => {
      const name = this.uniqueCopyName(workspaceId, current.name);
      const id = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO sticker_definitions (id, workspace_id, name, type, options, color, icon, " +
            "created_by, created_at, updated_at, archived_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        )
        .run(
          id,
          workspaceId,
          name,
          type,
          JSON.stringify(options),
          current.color,
          current.icon,
          userId,
          now,
          now,
        );
      if (targetProjectId) {
        this.attachFieldToProject(workspaceId, targetProjectId, id, now);
      }
      const row = this.getFieldRow(id);
      if (!row) {
        throw new FieldError("field_not_found", 404);
      }
      return this.toFieldDto(row);
    });
    if (targetProjectId) {
      this.syncSnapshot(`project:${targetProjectId}`);
    }
    return dto;
  }

  updateField(userId: string, fieldId: string, input: UpdateFieldInput): FieldDefinitionDto {
    const { row: current, workspaceId } = this.requireFieldForAdmin(userId, fieldId);
    const currentType = unwrap(validateFieldType(current.type));
    let nextName = current.name;
    let nextOptions = this.parseOptionsRow(current);
    let nextColor = current.color ?? null;
    let nextIcon = current.icon ?? null;
    let nextArchivedAt = current.archived_at;
    if (input.name !== undefined) {
      nextName = unwrap(validateFieldName(input.name));
    }
    if (input.options !== undefined) {
      nextOptions = unwrap(validateFieldOptions(input.options, currentType));
    }
    if (input.color !== undefined) {
      nextColor = unwrap(validateFieldColor(input.color));
    }
    if (input.icon !== undefined) {
      nextIcon = unwrap(validateFieldIcon(input.icon));
    }
    if (input.archived !== undefined) {
      if (typeof input.archived !== "boolean") {
        invalidInput();
      }
      nextArchivedAt = input.archived ? (current.archived_at ?? this.nowIso()) : null;
    }
    const { dto, affectedTaskIds } = this.transaction(() => {
      if (nextName !== current.name && this.fieldNameConflict(workspaceId, nextName, fieldId)) {
        throw new FieldError("field_name_taken", 409);
      }
      const now = this.nowIso();
      this.db
        .prepare(
          "UPDATE sticker_definitions SET name = ?, options = ?, color = ?, icon = ?, " +
            "archived_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ?",
        )
        .run(
          nextName,
          JSON.stringify(nextOptions),
          nextColor,
          nextIcon,
          nextArchivedAt,
          now,
          fieldId,
          workspaceId,
        );
      const affectedTaskIds: string[] = [];
      if (
        input.options !== undefined &&
        (currentType === "select" || currentType === "multi_select")
      ) {
        const allowed = new Set(nextOptions.map((option) => option.id));
        const valueRows = this.db
          .prepare(
            "SELECT task_id, value FROM task_field_values WHERE field_id = ? AND workspace_id = ?",
          )
          .all(fieldId, workspaceId) as unknown as { task_id: string; value: string }[];
        const deleteValue = this.db.prepare(
          "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
        );
        const updateValue = this.db.prepare(
          "UPDATE task_field_values SET value = ?, updated_at = ? " +
            "WHERE task_id = ? AND field_id = ?",
        );
        for (const valueRow of valueRows) {
          const parsed = parseJson(valueRow.value, undefined);
          if (currentType === "select") {
            if (typeof parsed !== "string" || !allowed.has(parsed)) {
              deleteValue.run(valueRow.task_id, fieldId);
              affectedTaskIds.push(valueRow.task_id);
            }
          } else {
            if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
              deleteValue.run(valueRow.task_id, fieldId);
              affectedTaskIds.push(valueRow.task_id);
              continue;
            }
            const seen = new Set<string>();
            const kept: string[] = [];
            for (const item of parsed) {
              if (allowed.has(item) && !seen.has(item)) {
                seen.add(item);
                kept.push(item);
              }
            }
            if (
              kept.length !== parsed.length ||
              kept.some((item, index) => item !== parsed[index])
            ) {
              if (kept.length === 0) {
                deleteValue.run(valueRow.task_id, fieldId);
              } else {
                updateValue.run(JSON.stringify(kept), now, valueRow.task_id, fieldId);
              }
              affectedTaskIds.push(valueRow.task_id);
            }
          }
        }
        this.cleanupAutomationFieldValues(fieldId, workspaceId, currentType, allowed);
      }
      const updated = this.getFieldRow(fieldId);
      if (!updated) {
        throw new FieldError("field_not_found", 404);
      }
      return { dto: this.toFieldDto(updated), affectedTaskIds };
    });
    for (const taskId of affectedTaskIds) {
      this.syncSnapshot(`task:${taskId}`);
    }
    return dto;
  }

  private cleanupAutomationFieldValues(
    fieldId: string,
    workspaceId: string,
    fieldType: "select" | "multi_select",
    allowed: Set<string>,
  ): void {
    const affectedOnDropRuleIds: string[] = [];
    for (const table of ["transfer_rule_field_values", "on_drop_rule_field_values"]) {
      const rows = this.db
        .prepare(`SELECT rule_id, value FROM ${table} WHERE field_id = ? AND workspace_id = ?`)
        .all(fieldId, workspaceId) as unknown as { rule_id: string; value: string }[];
      const deleteValue = this.db.prepare(
        `DELETE FROM ${table} WHERE rule_id = ? AND field_id = ?`,
      );
      const updateValue = this.db.prepare(
        `UPDATE ${table} SET value = ? WHERE rule_id = ? AND field_id = ?`,
      );
      for (const row of rows) {
        const parsed = parseJson(row.value, undefined);
        if (fieldType === "select") {
          if (typeof parsed !== "string" || !allowed.has(parsed)) {
            deleteValue.run(row.rule_id, fieldId);
            if (table === "on_drop_rule_field_values") {
              affectedOnDropRuleIds.push(row.rule_id);
            }
          }
          continue;
        }
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
          deleteValue.run(row.rule_id, fieldId);
          if (table === "on_drop_rule_field_values") {
            affectedOnDropRuleIds.push(row.rule_id);
          }
          continue;
        }
        const seen = new Set<string>();
        const kept: string[] = [];
        for (const item of parsed) {
          if (allowed.has(item) && !seen.has(item)) {
            seen.add(item);
            kept.push(item);
          }
        }
        if (kept.length !== parsed.length || kept.some((item, index) => item !== parsed[index])) {
          if (kept.length === 0) {
            deleteValue.run(row.rule_id, fieldId);
            if (table === "on_drop_rule_field_values") {
              affectedOnDropRuleIds.push(row.rule_id);
            }
          } else {
            updateValue.run(JSON.stringify(kept), row.rule_id, fieldId);
          }
        }
      }
    }
    const deleteEmptyRule = this.db.prepare(
      "DELETE FROM on_drop_rules WHERE workspace_id = ? AND id = ? " +
        "AND set_column_id IS NULL AND due_date IS NULL AND due_time IS NULL " +
        "AND assignee_user_id IS NULL AND NOT EXISTS (" +
        "SELECT 1 FROM on_drop_rule_field_values fv WHERE fv.rule_id = on_drop_rules.id)",
    );
    for (const ruleId of new Set(affectedOnDropRuleIds)) {
      deleteEmptyRule.run(workspaceId, ruleId);
    }
  }

  deleteField(userId: string, fieldId: string): void {
    const { row } = this.requireFieldForAdmin(userId, fieldId);
    const affectedProjectIds = (
      this.db
        .prepare("SELECT project_id FROM project_field_settings WHERE field_id = ?")
        .all(fieldId) as unknown as { project_id: string }[]
    ).map((item) => item.project_id);
    const affectedTaskIds = (
      this.db
        .prepare("SELECT task_id FROM task_field_values WHERE field_id = ?")
        .all(fieldId) as unknown as { task_id: string }[]
    ).map((item) => item.task_id);
    this.db
      .prepare("DELETE FROM sticker_definitions WHERE id = ? AND workspace_id = ?")
      .run(fieldId, row.workspace_id);
    for (const projectId of affectedProjectIds) {
      this.syncSnapshot(`project:${projectId}`);
    }
    for (const taskId of affectedTaskIds) {
      this.syncSnapshot(`task:${taskId}`);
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
      throw new FieldError("project_not_found", 404);
    }
    const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
    if (!permissions || !permissions.canView()) {
      throw new FieldError("project_not_found", 404);
    }
    return { project, permissions };
  }

  private requireProjectFieldsManager(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const access = this.requireProjectAccess(userId, projectId);
    if (!access.permissions.canProject("manage_fields")) {
      throw new FieldError("forbidden", 403);
    }
    return access;
  }

  private listProjectSettingRows(projectId: string): ProjectFieldSettingRow[] {
    return this.db
      .prepare(
        `${PROJECT_FIELD_SETTING_SELECT}JOIN sticker_definitions f ` +
          "ON f.id = s.field_id AND f.workspace_id = s.workspace_id " +
          "WHERE s.project_id = ? AND f.archived_at IS NULL " +
          "ORDER BY s.position ASC, s.created_at ASC, s.field_id ASC",
      )
      .all(projectId) as unknown as ProjectFieldSettingRow[];
  }

  private toProjectFieldSettingDto(row: ProjectFieldSettingRow): ProjectFieldSettingDto | null {
    const field = this.getFieldRow(row.field_id);
    if (!field || field.workspace_id !== row.workspace_id || field.archived_at !== null) {
      return null;
    }
    return {
      projectId: row.project_id,
      workspaceId: row.workspace_id,
      fieldId: row.field_id,
      field: this.toFieldDto(field),
      position: Number(row.position),
      visible: Number(row.visible) === 1,
      label: row.label,
      color: row.color,
      icon: row.icon,
      required: Number(row.required) === 1,
      showOnCard: Number(row.show_on_card) === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listProjectFields(userId: string, projectId: string): ProjectFieldSettingDto[] {
    this.requireProjectAccess(userId, projectId);
    return this.listProjectSettingRows(projectId)
      .map((row) => this.toProjectFieldSettingDto(row))
      .filter((row): row is ProjectFieldSettingDto => row !== null);
  }

  private assertProjectFieldAvailable(project: ProjectRow, fieldId: string): FieldRow {
    const field = this.getFieldRow(fieldId);
    if (!field || field.workspace_id !== project.workspace_id || field.archived_at !== null) {
      return invalidInput();
    }
    return field;
  }

  private getProjectSettingRow(
    projectId: string,
    fieldId: string,
  ): ProjectFieldSettingRow | undefined {
    return this.db
      .prepare(`${PROJECT_FIELD_SETTING_SELECT}WHERE s.project_id = ? AND s.field_id = ?`)
      .get(projectId, fieldId) as unknown as ProjectFieldSettingRow | undefined;
  }

  private nextProjectFieldPosition(projectId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS max_position " +
          "FROM project_field_settings WHERE project_id = ?",
      )
      .get(projectId) as { max_position: number } | undefined;
    return Number(row?.max_position ?? -1) + 1;
  }

  replaceProjectFields(
    userId: string,
    projectId: string,
    input: UpdateProjectFieldsInput,
  ): ProjectFieldSettingDto[] {
    const { project } = this.requireProjectFieldsManager(userId, projectId);
    const settings = unwrap(validateProjectFieldSettingsInput(input));
    for (const setting of settings) {
      this.assertProjectFieldAvailable(project, setting.fieldId);
    }
    this.transaction(() => {
      const now = this.nowIso();
      const nextFieldIds = new Set(settings.map((setting) => setting.fieldId));
      const existingRows = this.db
        .prepare("SELECT field_id FROM project_field_settings WHERE project_id = ?")
        .all(projectId) as unknown as { field_id: string }[];
      const deleteSetting = this.db.prepare(
        "DELETE FROM project_field_settings WHERE project_id = ? AND field_id = ?",
      );
      for (const existing of existingRows) {
        if (!nextFieldIds.has(existing.field_id)) {
          deleteSetting.run(projectId, existing.field_id);
        }
      }
      const upsert = this.db.prepare(
        "INSERT INTO project_field_settings (workspace_id, project_id, field_id, position, " +
          "visible, label, color, icon, required, show_on_card, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(project_id, field_id) DO UPDATE SET " +
          "position = excluded.position, visible = excluded.visible, label = excluded.label, " +
          "color = excluded.color, icon = excluded.icon, required = excluded.required, " +
          "show_on_card = excluded.show_on_card, updated_at = excluded.updated_at",
      );
      settings.forEach((setting, index) => {
        upsert.run(
          project.workspace_id,
          projectId,
          setting.fieldId,
          setting.position ?? index,
          (setting.visible ?? true) ? 1 : 0,
          setting.label ?? null,
          setting.color ?? null,
          setting.icon ?? null,
          (setting.required ?? false) ? 1 : 0,
          (setting.showOnCard ?? true) ? 1 : 0,
          now,
          now,
        );
      });
    });
    this.syncSnapshot(`project:${projectId}`);
    return this.listProjectFields(userId, projectId);
  }

  patchProjectFields(
    userId: string,
    projectId: string,
    input: UpdateProjectFieldsInput,
  ): ProjectFieldSettingDto[] {
    const { project } = this.requireProjectFieldsManager(userId, projectId);
    const settings = unwrap(validateProjectFieldSettingsInput(input));
    for (const setting of settings) {
      this.assertProjectFieldAvailable(project, setting.fieldId);
    }
    this.transaction(() => {
      const now = this.nowIso();
      for (const setting of settings) {
        const existing = this.getProjectSettingRow(projectId, setting.fieldId);
        if (existing) {
          this.db
            .prepare(
              "UPDATE project_field_settings SET position = ?, visible = ?, label = ?, color = ?, " +
                "icon = ?, required = ?, show_on_card = ?, updated_at = ? " +
                "WHERE project_id = ? AND field_id = ?",
            )
            .run(
              setting.position ?? Number(existing.position),
              (setting.visible ?? Number(existing.visible) === 1) ? 1 : 0,
              setting.label === undefined ? existing.label : setting.label,
              setting.color === undefined ? existing.color : setting.color,
              setting.icon === undefined ? existing.icon : setting.icon,
              (setting.required ?? Number(existing.required) === 1) ? 1 : 0,
              (setting.showOnCard ?? Number(existing.show_on_card) === 1) ? 1 : 0,
              now,
              projectId,
              setting.fieldId,
            );
        } else {
          this.db
            .prepare(
              "INSERT INTO project_field_settings (workspace_id, project_id, field_id, position, " +
                "visible, label, color, icon, required, show_on_card, created_at, updated_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
              project.workspace_id,
              projectId,
              setting.fieldId,
              setting.position ?? this.nextProjectFieldPosition(projectId),
              (setting.visible ?? true) ? 1 : 0,
              setting.label ?? null,
              setting.color ?? null,
              setting.icon ?? null,
              (setting.required ?? false) ? 1 : 0,
              (setting.showOnCard ?? true) ? 1 : 0,
              now,
              now,
            );
        }
      }
    });
    this.syncSnapshot(`project:${projectId}`);
    return this.listProjectFields(userId, projectId);
  }

  private requireTaskContext(
    userId: string,
    taskId: string,
  ): { task: TaskContextRow; permissions: ProjectPermissions; isAssigned: boolean } {
    const task = this.db
      .prepare(
        "SELECT t.id, t.workspace_id, t.project_id, t.responsible_user_id, t.mirror_of_task_id, " +
          "w.kind AS workspace_kind " +
          "FROM tasks t JOIN projects p ON p.id = t.project_id " +
          "JOIN workspaces w ON w.id = t.workspace_id WHERE t.id = ?",
      )
      .get(taskId) as unknown as TaskContextRow | undefined;
    if (!task) {
      throw new FieldError("task_not_found", 404);
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId: task.project_id,
      userId,
    });
    const assigned =
      task.responsible_user_id === userId ||
      Boolean(
        this.db
          .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
          .get(task.id, userId),
      );
    if (!permissions || !permissions.can("view_project", assigned)) {
      throw new FieldError("task_not_found", 404);
    }
    return { task, permissions, isAssigned: assigned };
  }

  private requireTaskEdit(
    userId: string,
    taskId: string,
  ): { task: TaskContextRow; permissions: ProjectPermissions; isAssigned: boolean } {
    const context = this.requireTaskContext(userId, taskId);
    if (!context.permissions.can("edit_tasks", context.isAssigned)) {
      throw new FieldError("forbidden", 403);
    }
    return context;
  }

  private loadProjectEnabledFields(projectId: string): Map<string, FieldRow> {
    const rows = this.db
      .prepare(
        `${FIELD_SELECT}JOIN project_field_settings s ` +
          "ON s.field_id = f.id AND s.workspace_id = f.workspace_id " +
          "WHERE s.project_id = ? AND f.archived_at IS NULL",
      )
      .all(projectId) as unknown as FieldRow[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  private parseStoredValue(raw: string): unknown {
    return parseJson(raw, null);
  }

  getTaskFieldValues(userId: string, taskId: string): Record<string, unknown> {
    const { task } = this.requireTaskContext(userId, taskId);
    const rows = this.db
      .prepare(
        "SELECT v.field_id, v.value, f.type, f.options FROM task_field_values v " +
          "JOIN sticker_definitions f ON f.id = v.field_id AND f.workspace_id = v.workspace_id " +
          "JOIN project_field_settings s ON s.project_id = ? AND s.field_id = v.field_id " +
          "WHERE v.task_id = ? AND v.workspace_id = ? AND f.archived_at IS NULL " +
          "ORDER BY s.position ASC, v.field_id ASC",
      )
      .all(task.project_id, task.id, task.workspace_id) as unknown as {
      field_id: string;
      value: string;
      type: string;
      options: string;
    }[];
    const values: Record<string, unknown> = {};
    for (const row of rows) {
      const typeResult = validateFieldType(row.type);
      if (!typeResult.ok) {
        continue;
      }
      const parsedOptions = validateFieldOptions(parseJson(row.options, []), typeResult.value);
      const options = parsedOptions.ok ? parsedOptions.value : [];
      const validated = validateFieldValue({
        type: typeResult.value,
        options,
        value: this.parseStoredValue(row.value),
      });
      if (!validated.ok || validated.value === null || validated.value === undefined) {
        continue;
      }
      if (typeResult.value === "person") {
        if (typeof validated.value !== "string") {
          continue;
        }
        const member = this.db
          .prepare(
            "SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
          )
          .get(task.workspace_id, validated.value);
        if (!member) {
          continue;
        }
      }
      values[row.field_id] = validated.value;
    }
    return values;
  }

  getTaskFieldValuesBatch(
    userId: string,
    taskIds: unknown,
  ): Record<string, Record<string, unknown>> {
    if (
      !Array.isArray(taskIds) ||
      taskIds.length > TASK_FIELDS_BATCH_MAX_IDS ||
      taskIds.some((id: unknown) => typeof id !== "string" || id.trim().length === 0)
    ) {
      return invalidInput();
    }
    const values: Record<string, Record<string, unknown>> = {};
    for (const id of new Set(taskIds as string[])) {
      try {
        values[id] = this.getTaskFieldValues(userId, id);
      } catch (error) {
        if (!(error instanceof FieldError) || error.code !== "task_not_found") {
          throw error;
        }
      }
    }
    return values;
  }

  private validateValueForField(field: FieldRow, value: unknown, workspaceId: string): unknown {
    const typeResult = validateFieldType(field.type);
    if (!typeResult.ok) {
      return invalidInput();
    }
    const options = this.parseOptionsRow(field);
    const validated = validateFieldValue({
      type: typeResult.value,
      options,
      value,
    });
    if (!validated.ok) {
      return invalidInput();
    }
    if (typeResult.value === "person" && validated.value !== null) {
      if (typeof validated.value !== "string") {
        return invalidInput();
      }
      const member = this.db
        .prepare("SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, validated.value);
      if (!member) {
        return invalidInput();
      }
    }
    return validated.value;
  }

  private normalizeTaskFieldValuesInput(input: unknown): Record<string, unknown> {
    if (isRecord(input)) {
      const hasValues = input.values !== undefined;
      const hasFieldValues = input.fieldValues !== undefined;
      const keys = Object.keys(input);
      if (hasValues || hasFieldValues) {
        const wrapperKeys = keys.every((key) => key === "values" || key === "fieldValues");
        if (wrapperKeys) {
          const raw = hasValues ? input.values : input.fieldValues;
          return unwrap(validateTaskFieldValuesMap(raw));
        }
      }
    }
    return unwrap(validateTaskFieldValuesMap(input));
  }

  private syncMirrorFieldValues(
    userId: string,
    task: TaskContextRow,
    normalized: readonly { fieldId: string; value: unknown }[],
    replace: boolean,
    now: string,
  ): string[] {
    const rootId = task.mirror_of_task_id ?? task.id;
    const groupRows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, responsible_user_id, mirror_of_task_id " +
          "FROM tasks WHERE id = ? OR mirror_of_task_id = ? ORDER BY id ASC",
      )
      .all(rootId, rootId) as unknown as {
      id: string;
      workspace_id: string;
      project_id: string;
      responsible_user_id: string | null;
      mirror_of_task_id: string | null;
    }[];
    if (!groupRows.some((row) => row.id === task.id)) {
      groupRows.push({
        id: task.id,
        workspace_id: task.workspace_id,
        project_id: task.project_id,
        responsible_user_id: task.responsible_user_id,
        mirror_of_task_id: task.mirror_of_task_id,
      });
    }
    if (groupRows.length <= 1) {
      return [];
    }
    for (const row of groupRows) {
      if (row.workspace_id !== task.workspace_id) {
        throw new FieldError("forbidden", 403);
      }
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: row.project_id,
        userId,
      });
      const assigned =
        row.responsible_user_id === userId ||
        Boolean(
          this.db
            .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
            .get(row.id, userId),
        );
      if (
        !permissions ||
        !permissions.can("view_project", assigned) ||
        !permissions.can("edit_tasks", assigned)
      ) {
        throw new FieldError("forbidden", 403);
      }
    }
    const updatedIds: string[] = [];
    const upsert = this.db.prepare(
      "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(task_id, field_id) DO UPDATE SET " +
        "value = excluded.value, updated_at = excluded.updated_at",
    );
    const remove = this.db.prepare(
      "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
    );
    const touch = this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?");
    const readValue = this.db.prepare(
      "SELECT value FROM task_field_values WHERE task_id = ? AND field_id = ?",
    );
    const insertActivity = this.db.prepare(
      "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, " +
        "type, changes, source, operation_id, mcp_token_id, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, 'task_updated', ?, 'user', NULL, NULL, ?)",
    );
    const sourceEnabled = new Set(this.loadProjectEnabledFields(task.project_id).keys());
    const parseStoredValue = (raw: unknown): unknown => {
      if (typeof raw !== "string") {
        return null;
      }
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return raw;
      }
    };
    for (const row of groupRows) {
      if (row.id === task.id) {
        continue;
      }
      const enabled = this.loadProjectEnabledFields(row.project_id);
      const available = (fieldId: string): boolean =>
        isMirrorFieldAvailable(this.db, task, row, fieldId);
      const trackedFieldIds = new Set<string>();
      if (replace) {
        for (const fieldId of enabled.keys()) {
          if (sourceEnabled.has(fieldId) && available(fieldId)) {
            trackedFieldIds.add(fieldId);
          }
        }
      }
      for (const entry of normalized) {
        const field = enabled.get(entry.fieldId);
        if (field && available(entry.fieldId)) {
          trackedFieldIds.add(entry.fieldId);
        }
      }
      const before = new Map<string, unknown>();
      for (const fieldId of trackedFieldIds) {
        const existing = readValue.get(row.id, fieldId) as { value: string } | undefined;
        before.set(fieldId, existing ? parseStoredValue(existing.value) : null);
      }
      const peerEntries = [...trackedFieldIds].map((fieldId) => ({
        fieldId,
        value: normalized.find((entry) => entry.fieldId === fieldId)?.value ?? null,
      }));
      this.automations.assertRequiredFieldsNotCleared(row.id, peerEntries, false);
      if (replace) {
        for (const fieldId of enabled.keys()) {
          if (sourceEnabled.has(fieldId) && available(fieldId)) {
            remove.run(row.id, fieldId);
          }
        }
      }
      for (const entry of normalized) {
        const field = enabled.get(entry.fieldId);
        if (!field || !available(entry.fieldId)) {
          continue;
        }
        if (entry.value === null || entry.value === undefined) {
          remove.run(row.id, entry.fieldId);
        } else {
          upsert.run(row.workspace_id, row.id, entry.fieldId, JSON.stringify(entry.value), now);
        }
      }
      const changedFrom: Record<string, unknown> = {};
      const changedTo: Record<string, unknown> = {};
      for (const fieldId of trackedFieldIds) {
        const existing = readValue.get(row.id, fieldId) as { value: string } | undefined;
        const afterValue = existing ? parseStoredValue(existing.value) : null;
        const beforeValue = before.get(fieldId) ?? null;
        if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
          changedFrom[fieldId] = beforeValue;
          changedTo[fieldId] = afterValue;
        }
      }
      if (Object.keys(changedTo).length > 0) {
        touch.run(now, row.id);
        insertActivity.run(
          randomUUID(),
          row.workspace_id,
          row.project_id,
          row.id,
          row.id,
          userId,
          JSON.stringify({ fieldValues: { from: changedFrom, to: changedTo } }),
          now,
        );
        updatedIds.push(row.id);
      }
    }
    return updatedIds;
  }

  private applyTaskFieldValues(
    userId: string,
    taskId: string,
    input: unknown,
    replace: boolean,
  ): Record<string, unknown> {
    const { task } = this.requireTaskEdit(userId, taskId);
    const values = this.normalizeTaskFieldValuesInput(input);
    const enabledFields = this.loadProjectEnabledFields(task.project_id);
    const normalized: { fieldId: string; value: unknown }[] = [];
    for (const [fieldId, raw] of Object.entries(values)) {
      const idResult = validateFieldId(fieldId);
      if (!idResult.ok) {
        throw new FieldError("invalid_input", 400);
      }
      const field = enabledFields.get(idResult.value);
      if (!field || field.workspace_id !== task.workspace_id) {
        throw new FieldError("invalid_input", 400);
      }
      normalized.push({
        fieldId: idResult.value,
        value: this.validateValueForField(field, raw, task.workspace_id),
      });
    }
    this.automations.assertRequiredFieldsNotCleared(task.id, normalized, replace);
    let mirrorPeerIds: string[] = [];
    this.transaction(() => {
      const now = this.nowIso();
      if (replace) {
        const removeEnabled = this.db.prepare(
          "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
        );
        for (const fieldId of enabledFields.keys()) {
          removeEnabled.run(task.id, fieldId);
        }
      }
      const upsert = this.db.prepare(
        "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
          "VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(task_id, field_id) DO UPDATE SET " +
          "value = excluded.value, updated_at = excluded.updated_at",
      );
      const remove = this.db.prepare(
        "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
      );
      for (const entry of normalized) {
        if (entry.value === null || entry.value === undefined) {
          remove.run(task.id, entry.fieldId);
        } else {
          upsert.run(task.workspace_id, task.id, entry.fieldId, JSON.stringify(entry.value), now);
        }
      }
      mirrorPeerIds = this.syncMirrorFieldValues(userId, task, normalized, replace, now);
    });
    this.syncSnapshot(`task:${taskId}`);
    for (const peerTaskId of mirrorPeerIds) {
      this.syncSnapshot(`task:${peerTaskId}`);
    }
    return this.getTaskFieldValues(userId, taskId);
  }

  setTaskFieldValues(userId: string, taskId: string, input: unknown): Record<string, unknown> {
    return this.applyTaskFieldValues(userId, taskId, input, true);
  }

  patchTaskFieldValues(userId: string, taskId: string, input: unknown): Record<string, unknown> {
    return this.applyTaskFieldValues(userId, taskId, input, false);
  }
}
