import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  PRIORITY_LABELS,
  customFieldIdFromGroupField,
  isBoardNoneKey,
  isCustomFieldGroupField,
  validateBoardGroupField,
  validateColumnOrder,
  validateFieldOptions,
  validateFieldType,
  validateFieldValue,
  validateHiddenColumns,
  validateIdList,
  validatePinned,
  validatePosition,
  validateSavedViewName,
  validateScopeProjectIds,
  validateTaskPriority,
  validateViewFilters,
  validateViewKind,
  validateViewScopeKind,
  validateViewSort,
  buildSummaryBoardColumns,
  type BoardDto,
  type BoardGroupDto,
  type BoardGroupField,
  type BoardGroupingField,
  type FieldDefinitionDto,
  type FieldOptionDto,
  type FieldType,
  type ProjectFieldSettingDto,
  type SavedViewDto,
  type SavedViewTasksResponse,
  type SummaryBoardProjectDto,
  type TaskDto,
  type TaskListResponse,
  type TaskPriority,
  type ValidationResult,
  type ViewFiltersDto,
  type ViewKind,
  type ViewScopeKind,
  type ViewSortDto,
  type WorkspaceRole,
  type WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { resolveProjectPermissions, type ProjectPermissions } from "../projects/permissions";
import { SyncMaterializer } from "../sync/materializer";
import type { SyncAccessRevoker } from "../sync/registry";
import { TaskService, type TaskListFilterInput, type UpdateTaskInput } from "../tasks";

export type ViewErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "project_not_found"
  | "view_not_found"
  | "task_not_found"
  | "column_not_found"
  | "service_unavailable";

export class ViewError extends HttpError {
  readonly code: ViewErrorCode;

  constructor(code: ViewErrorCode, status: number) {
    super(code, status);
    this.name = "ViewError";
    this.code = code;
  }
}

export interface ViewsServiceOptions {
  readonly db: DatabaseSync;
  readonly taskService: TaskService;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
}

export interface BoardQueryInput {
  readonly groupBy?: unknown;
  readonly archived?: unknown;
  readonly includeArchived?: unknown;
}

export interface BoardMoveInput {
  readonly taskId?: unknown;
  readonly groupBy?: unknown;
  readonly columnId?: unknown;
  readonly status?: unknown;
  readonly priority?: unknown;
  readonly assigneeId?: unknown;
  readonly assigneeIds?: unknown;
  readonly assignees?: unknown;
  readonly tagId?: unknown;
  readonly tagIds?: unknown;
  readonly tags?: unknown;
  readonly responsible?: unknown;
  readonly responsibleUserId?: unknown;
  readonly from?: unknown;
  readonly to?: unknown;
  readonly position?: unknown;
  readonly mode?: unknown;
  readonly idempotencyKey?: unknown;
}

export interface CreateSavedViewInput {
  readonly name?: unknown;
  readonly kind?: unknown;
  readonly scopeKind?: unknown;
  readonly scopeProjectIds?: unknown;
  readonly groupingField?: unknown;
  readonly filters?: unknown;
  readonly sort?: unknown;
  readonly hiddenColumns?: unknown;
  readonly columnOrder?: unknown;
  readonly pinned?: unknown;
}

export type UpdateSavedViewInput = CreateSavedViewInput;

export interface SavedViewTasksInput {
  readonly limit?: unknown;
  readonly offset?: unknown;
}

export interface MyTasksInput extends TaskListFilterInput {
  readonly workspaceId?: unknown;
}

export interface SummaryBoardInput {
  readonly archived?: unknown;
  readonly includeArchived?: unknown;
}

interface ViewProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  prefix: string;
  board_default_group_field: string;
  board_done_column_id: string | null;
  workspace_kind: string;
}

interface SavedViewRow {
  id: string;
  workspace_id: string;
  scope_kind: string;
  scope_project_ids: string;
  kind: string;
  name: string;
  grouping_field: string | null;
  filters: string;
  sort: string;
  hidden_columns: string;
  column_order: string;
  pinned: number;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface CustomFieldRow {
  id: string;
  workspace_id: string;
  name: string;
  type: string;
  options: string;
}

interface WorkspaceCaller {
  workspaceId: string;
  role: WorkspaceRole;
  admin: boolean;
}

interface SummaryProjectRow {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  prefix: string;
  archived_at: string | null;
}

interface SummaryFieldSettingRow {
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
  field_name: string;
  field_type: string;
  field_options: string;
  field_color: string | null;
  field_icon: string | null;
  field_created_by: string;
  field_created_at: string;
  field_updated_at: string;
  field_archived_at: string | null;
}

interface SummaryFieldValueRow {
  task_id: string;
  field_id: string;
  value: string;
}

interface ParsedSummaryField {
  readonly definition: FieldDefinitionDto;
  readonly type: FieldType;
  readonly options: FieldOptionDto[];
}

interface ViewAccess {
  row: SavedViewRow;
  role: WorkspaceRole;
  accessibleProjectIds: Set<string>;
}

const invalidInput: () => never = () => {
  throw new ViewError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const VIEW_PROJECT_SELECT =
  "SELECT p.id, p.workspace_id, p.name, p.prefix, p.board_default_group_field, " +
  "p.board_done_column_id, w.kind AS workspace_kind " +
  "FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?";

const SAVED_VIEW_SELECT =
  "SELECT id, workspace_id, scope_kind, scope_project_ids, kind, name, grouping_field, " +
  "filters, sort, hidden_columns, column_order, pinned, created_by, created_at, updated_at " +
  "FROM saved_views ";

const PRIORITY_GROUPS: readonly {
  key: TaskPriority;
  title: string;
  color: string | null;
}[] = [
  { key: "urgent", title: PRIORITY_LABELS.urgent, color: "#e5484d" },
  { key: "high", title: PRIORITY_LABELS.high, color: "#f76b15" },
  { key: "medium", title: PRIORITY_LABELS.medium, color: "#ffb224" },
  { key: "low", title: PRIORITY_LABELS.low, color: "#30a46c" },
  { key: "none", title: PRIORITY_LABELS.none, color: null },
];

const CUSTOM_FIELD_NONE_GROUP_KEY = "none";
const CUSTOM_FIELD_VALUE_KEY_PREFIX = "value:";

const toCustomFieldValueGroupKey = (rawKey: string): string =>
  rawKey === CUSTOM_FIELD_NONE_GROUP_KEY || rawKey.startsWith(CUSTOM_FIELD_VALUE_KEY_PREFIX)
    ? `${CUSTOM_FIELD_VALUE_KEY_PREFIX}${rawKey}`
    : rawKey;

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const sameStringArray = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const parseTargetId = (value: unknown): string | null | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return invalidInput();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || isBoardNoneKey(trimmed)) {
    return null;
  }
  return trimmed;
};

const pickDefined = (...values: unknown[]): unknown => {
  for (const value of values) {
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
};

export class ViewsService {
  private readonly db: DatabaseSync;
  private readonly taskService: TaskService;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly syncMaterializer: SyncMaterializer;

  constructor({ db, taskService, now, revoker }: ViewsServiceOptions) {
    this.db = db;
    this.taskService = taskService;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
  }

  private syncSnapshot(documentName: string): void {
    this.syncMaterializer.syncDocumentFromReadModel(documentName);
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private getProjectRow(projectId: string): ViewProjectRow | undefined {
    return this.db.prepare(VIEW_PROJECT_SELECT).get(projectId) as unknown as
      ViewProjectRow | undefined;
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

  private requireWorkspaceMembership(userId: string, workspaceId: string): WorkspaceCaller {
    const membership = this.findWorkspaceMembership(userId, workspaceId);
    if (membership) {
      return {
        workspaceId,
        role: membership.role,
        admin: membership.role === "owner" || membership.role === "admin",
      };
    }
    const workspace = this.db
      .prepare("SELECT kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { kind: string } | undefined;
    if (!workspace || workspace.kind !== "team") {
      throw new ViewError("workspace_not_found", 404);
    }
    throw new ViewError("forbidden", 403);
  }

  private requireProjectAccess(
    userId: string,
    projectId: string,
  ): { project: ViewProjectRow; permissions: ProjectPermissions } {
    const project = this.getProjectRow(projectId);
    if (!project) {
      throw new ViewError("project_not_found", 404);
    }
    const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
    if (!permissions || !permissions.canView()) {
      throw new ViewError("project_not_found", 404);
    }
    return { project, permissions };
  }

  private accessibleProjectSet(userId: string, workspaceId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT id FROM projects WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as { id: string }[];
    const accessible = new Set<string>();
    for (const row of rows) {
      const permissions = resolveProjectPermissions({ db: this.db, projectId: row.id, userId });
      if (permissions && permissions.canView()) {
        accessible.add(row.id);
      }
    }
    return accessible;
  }

  private accessibleProjectIdsForUser(userId: string, workspaceId?: string): string[] {
    const rows = workspaceId
      ? (this.db
          .prepare(
            "SELECT p.id FROM projects p " +
              "JOIN workspaces w ON w.id = p.workspace_id " +
              "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
              "WHERE p.workspace_id = ? " +
              "ORDER BY p.created_at ASC, p.id ASC",
          )
          .all(userId, workspaceId) as unknown as { id: string }[])
      : (this.db
          .prepare(
            "SELECT p.id FROM projects p " +
              "JOIN workspaces w ON w.id = p.workspace_id " +
              "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
              "ORDER BY p.created_at ASC, p.id ASC",
          )
          .all(userId) as unknown as { id: string }[]);
    const accessible: string[] = [];
    for (const row of rows) {
      const permissions = resolveProjectPermissions({ db: this.db, projectId: row.id, userId });
      if (permissions && permissions.canView()) {
        accessible.push(row.id);
      }
    }
    return accessible;
  }

  private assertProjectsAccessible(
    userId: string,
    workspaceId: string,
    projectIds: readonly string[],
  ): void {
    for (const projectId of projectIds) {
      const project = this.db
        .prepare("SELECT id FROM projects WHERE id = ? AND workspace_id = ?")
        .get(projectId, workspaceId);
      if (!project) {
        throw new ViewError("project_not_found", 404);
      }
      const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
      if (!permissions || !permissions.canView()) {
        throw new ViewError("project_not_found", 404);
      }
    }
  }

  private validateWriteScope(
    userId: string,
    workspaceId: string,
    scopeKindRaw: unknown,
    scopeProjectIdsRaw: unknown,
  ): { scopeKind: ViewScopeKind; scopeProjectIds: string[] } {
    const scopeKind = unwrap(validateViewScopeKind(scopeKindRaw));
    const parsedIds = unwrap(validateScopeProjectIds(scopeProjectIdsRaw ?? []));
    let scopeProjectIds = parsedIds;
    if (scopeKind === "workspace") {
      if (scopeProjectIds.length > 0) {
        invalidInput();
      }
      scopeProjectIds = [];
    } else if (scopeKind === "project") {
      if (scopeProjectIds.length !== 1) {
        invalidInput();
      }
      this.assertProjectsAccessible(userId, workspaceId, scopeProjectIds);
    } else {
      if (scopeProjectIds.length === 0) {
        invalidInput();
      }
      this.assertProjectsAccessible(userId, workspaceId, scopeProjectIds);
    }
    return { scopeKind, scopeProjectIds };
  }

  private validateFilterProjectIds(
    userId: string,
    workspaceId: string,
    filters: ViewFiltersDto,
  ): ViewFiltersDto {
    if (filters.projectIds !== undefined) {
      this.assertProjectsAccessible(userId, workspaceId, filters.projectIds);
    }
    return filters;
  }

  private parseJsonValue(raw: string): unknown {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }

  private parseRowFilters(raw: string): ViewFiltersDto {
    const parsed = validateViewFilters(this.parseJsonValue(raw));
    return parsed.ok ? parsed.value : {};
  }

  private parseRowSort(raw: string): ViewSortDto[] {
    const parsed = validateViewSort(this.parseJsonValue(raw));
    return parsed.ok ? parsed.value : [];
  }

  private parseRowStringList(raw: string, kind: "hiddenColumns" | "columnOrder"): string[] {
    const validator = kind === "hiddenColumns" ? validateHiddenColumns : validateColumnOrder;
    const parsed = validator(this.parseJsonValue(raw));
    return parsed.ok ? parsed.value : [];
  }

  private parseRowScopeProjectIds(raw: string): string[] {
    const parsed = validateScopeProjectIds(this.parseJsonValue(raw));
    return parsed.ok ? parsed.value : [];
  }

  private parseRowGroupingField(raw: string | null): BoardGroupingField | null {
    if (raw === null) {
      return null;
    }
    const parsed = validateBoardGroupField(raw);
    return parsed.ok ? parsed.value : null;
  }

  private canViewTask(
    userId: string,
    workspaceId: string,
    taskId: string,
    accessible: Set<string>,
  ): boolean {
    const row = this.db
      .prepare(
        "SELECT id, project_id, responsible_user_id FROM tasks WHERE id = ? AND workspace_id = ?",
      )
      .get(taskId, workspaceId) as
      { id: string; project_id: string; responsible_user_id: string | null } | undefined;
    if (!row || !accessible.has(row.project_id)) {
      return false;
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId: row.project_id,
      userId,
    });
    if (!permissions) {
      return false;
    }
    const assigned =
      row.responsible_user_id === userId ||
      Boolean(
        this.db
          .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
          .get(row.id, userId),
      );
    return permissions.can("view_project", assigned);
  }

  private sanitizeFilters(
    userId: string,
    workspaceId: string,
    filters: ViewFiltersDto,
    accessible: Set<string>,
  ): ViewFiltersDto {
    const next: ViewFiltersDto = { ...filters };
    if (filters.projectIds !== undefined) {
      const projectIds = filters.projectIds.filter((projectId) => accessible.has(projectId));
      if (projectIds.length === 0) {
        delete next.projectIds;
      } else {
        next.projectIds = projectIds;
      }
    }
    if (filters.statusIds !== undefined) {
      const columnStmt = this.db.prepare(
        "SELECT project_id FROM columns WHERE workspace_id = ? AND id = ?",
      );
      const statusIds = filters.statusIds.filter((statusId) => {
        const column = columnStmt.get(workspaceId, statusId) as { project_id: string } | undefined;
        return column !== undefined && accessible.has(column.project_id);
      });
      if (statusIds.length === 0) {
        delete next.statusIds;
      } else {
        next.statusIds = statusIds;
      }
    }
    if (filters.parentId !== undefined) {
      if (!this.canViewTask(userId, workspaceId, filters.parentId, accessible)) {
        delete next.parentId;
      }
    }
    if (filters.fieldFilters !== undefined) {
      const fieldRows = this.db
        .prepare(
          "SELECT id FROM sticker_definitions WHERE workspace_id = ? AND archived_at IS NULL",
        )
        .all(workspaceId) as unknown as { id: string }[];
      const allowedFieldIds = new Set(fieldRows.map((row) => row.id));
      const fieldFilters: Record<string, string[]> = {};
      for (const [fieldId, tokens] of Object.entries(filters.fieldFilters)) {
        if (allowedFieldIds.has(fieldId) && tokens.length > 0) {
          fieldFilters[fieldId] = [...tokens];
        }
      }
      if (Object.keys(fieldFilters).length === 0) {
        delete next.fieldFilters;
      } else {
        next.fieldFilters = fieldFilters;
      }
    }
    return next;
  }

  private toSavedViewDto(userId: string, row: SavedViewRow, accessible: Set<string>): SavedViewDto {
    const scopeKind = row.scope_kind as ViewScopeKind;
    const scopeProjectIds =
      scopeKind === "workspace"
        ? []
        : this.parseRowScopeProjectIds(row.scope_project_ids).filter((projectId) =>
            accessible.has(projectId),
          );
    const filters = this.sanitizeFilters(
      userId,
      row.workspace_id,
      this.parseRowFilters(row.filters),
      accessible,
    );
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      scopeKind,
      scopeProjectIds,
      kind: row.kind as ViewKind,
      name: row.name,
      groupingField: this.parseRowGroupingField(row.grouping_field) as BoardGroupField | null,
      filters,
      sort: this.parseRowSort(row.sort),
      hiddenColumns: this.parseRowStringList(row.hidden_columns, "hiddenColumns"),
      columnOrder: this.parseRowStringList(row.column_order, "columnOrder"),
      pinned: Number(row.pinned) === 1,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getSavedViewRow(viewId: string): SavedViewRow | undefined {
    return this.db.prepare(`${SAVED_VIEW_SELECT}WHERE id = ?`).get(viewId) as unknown as
      SavedViewRow | undefined;
  }

  private viewIsVisible(row: SavedViewRow, accessible: Set<string>): boolean {
    if (row.scope_kind === "workspace") {
      return true;
    }
    const scopeProjectIds = this.parseRowScopeProjectIds(row.scope_project_ids);
    return scopeProjectIds.some((projectId) => accessible.has(projectId));
  }

  private requireViewForRead(userId: string, viewId: string): ViewAccess {
    const row = this.getSavedViewRow(viewId);
    if (!row) {
      throw new ViewError("view_not_found", 404);
    }
    const membership = this.findWorkspaceMembership(userId, row.workspace_id);
    if (!membership) {
      throw new ViewError("view_not_found", 404);
    }
    const accessibleProjectIds = this.accessibleProjectSet(userId, row.workspace_id);
    if (!this.viewIsVisible(row, accessibleProjectIds)) {
      throw new ViewError("view_not_found", 404);
    }
    return { row, role: membership.role, accessibleProjectIds };
  }

  private canManageView(
    userId: string,
    row: SavedViewRow,
    role: WorkspaceRole,
    accessible: Set<string>,
  ): boolean {
    if (role === "guest") {
      return false;
    }
    if (role === "owner" || role === "admin") {
      return true;
    }
    const scopeKind = row.scope_kind as ViewScopeKind;
    if (scopeKind === "workspace") {
      return row.created_by === userId;
    }
    const projectIds = this.parseRowScopeProjectIds(row.scope_project_ids);
    if (projectIds.length === 0) {
      return false;
    }
    if (row.created_by === userId && projectIds.every((id) => accessible.has(id))) {
      return true;
    }
    return projectIds.every((projectId) => {
      const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
      return (
        permissions !== null &&
        permissions.workspaceId === row.workspace_id &&
        permissions.canView() &&
        permissions.canProject("manage_board")
      );
    });
  }

  private requireViewForManage(userId: string, viewId: string): ViewAccess {
    const access = this.requireViewForRead(userId, viewId);
    if (!this.canManageView(userId, access.row, access.role, access.accessibleProjectIds)) {
      throw new ViewError("forbidden", 403);
    }
    return access;
  }

  private validateGroupingField(
    kind: ViewKind,
    raw: unknown,
    fallback: BoardGroupingField | null,
  ): BoardGroupingField | null {
    if (raw === undefined) {
      return kind === "board" ? fallback : null;
    }
    if (raw === null) {
      return null;
    }
    const parsed = unwrap(validateBoardGroupField(raw));
    if (kind !== "board") {
      invalidInput();
    }
    return parsed;
  }

  private createViewInWorkspace(
    userId: string,
    workspaceId: string,
    input: CreateSavedViewInput,
    anchorProjectId?: string,
  ): SavedViewDto {
    const name = unwrap(validateSavedViewName(input.name));
    const kind = unwrap(validateViewKind(input.kind));
    const scopeKindRaw = input.scopeKind ?? (anchorProjectId ? "project" : "workspace");
    let scopeProjectIdsRaw = input.scopeProjectIds;
    if (
      scopeProjectIdsRaw === undefined &&
      anchorProjectId !== undefined &&
      scopeKindRaw === "project"
    ) {
      scopeProjectIdsRaw = [anchorProjectId];
    }
    const scope = this.validateWriteScope(userId, workspaceId, scopeKindRaw, scopeProjectIdsRaw);
    if (
      anchorProjectId !== undefined &&
      ((scope.scopeKind === "project" && scope.scopeProjectIds[0] !== anchorProjectId) ||
        (scope.scopeKind === "selected_projects" &&
          !scope.scopeProjectIds.includes(anchorProjectId)))
    ) {
      invalidInput();
    }
    const groupingField = this.validateGroupingField(kind, input.groupingField, null);
    const filters = this.validateFilterProjectIds(
      userId,
      workspaceId,
      unwrap(validateViewFilters(input.filters ?? {})),
    );
    const sort = unwrap(validateViewSort(input.sort ?? []));
    const hiddenColumns = unwrap(validateHiddenColumns(input.hiddenColumns));
    const columnOrder = unwrap(validateColumnOrder(input.columnOrder));
    const pinned = input.pinned === undefined ? false : unwrap(validatePinned(input.pinned));
    const id = randomUUID();
    const now = this.nowIso();
    this.db
      .prepare(
        "INSERT INTO saved_views (id, workspace_id, scope_kind, scope_project_ids, kind, " +
          "name, grouping_field, filters, sort, hidden_columns, column_order, pinned, " +
          "created_by, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        workspaceId,
        scope.scopeKind,
        JSON.stringify(scope.scopeProjectIds),
        kind,
        name,
        groupingField,
        JSON.stringify(filters),
        JSON.stringify(sort),
        JSON.stringify(hiddenColumns),
        JSON.stringify(columnOrder),
        pinned ? 1 : 0,
        userId,
        now,
        now,
      );
    const row = this.getSavedViewRow(id);
    if (!row) {
      throw new Error("saved view was not created");
    }
    return this.toSavedViewDto(userId, row, this.accessibleProjectSet(userId, workspaceId));
  }

  createProjectView(userId: string, projectId: string, input: CreateSavedViewInput): SavedViewDto {
    const { project, permissions } = this.requireProjectAccess(userId, projectId);
    if (permissions.workspaceRole === "guest") {
      throw new ViewError("forbidden", 403);
    }
    return this.createViewInWorkspace(userId, project.workspace_id, input, projectId);
  }

  createWorkspaceView(
    userId: string,
    workspaceId: string,
    input: CreateSavedViewInput,
  ): SavedViewDto {
    const membership = this.requireWorkspaceMembership(userId, workspaceId);
    if (membership.role === "guest") {
      throw new ViewError("forbidden", 403);
    }
    return this.createViewInWorkspace(userId, workspaceId, input);
  }

  getView(userId: string, viewId: string): SavedViewDto {
    const access = this.requireViewForRead(userId, viewId);
    return this.toSavedViewDto(userId, access.row, access.accessibleProjectIds);
  }

  updateView(userId: string, viewId: string, input: UpdateSavedViewInput): SavedViewDto {
    const access = this.requireViewForManage(userId, viewId);
    const { row, accessibleProjectIds } = access;
    const currentKind = row.kind as ViewKind;
    const nextKind = input.kind === undefined ? currentKind : unwrap(validateViewKind(input.kind));
    const nextName =
      input.name === undefined ? row.name : unwrap(validateSavedViewName(input.name));
    const currentScopeKind = row.scope_kind as ViewScopeKind;
    const currentScopeProjectIds = this.parseRowScopeProjectIds(row.scope_project_ids);
    let nextScope = {
      scopeKind: currentScopeKind,
      scopeProjectIds: currentScopeKind === "workspace" ? [] : currentScopeProjectIds,
    };
    if (input.scopeKind !== undefined || input.scopeProjectIds !== undefined) {
      const candidateKind = input.scopeKind ?? currentScopeKind;
      const candidateIds =
        input.scopeProjectIds !== undefined
          ? input.scopeProjectIds
          : candidateKind === "workspace"
            ? []
            : currentScopeProjectIds;
      nextScope = this.validateWriteScope(userId, row.workspace_id, candidateKind, candidateIds);
      const nextRow: SavedViewRow = {
        ...row,
        scope_kind: nextScope.scopeKind,
        scope_project_ids: JSON.stringify(nextScope.scopeProjectIds),
      };
      if (!this.canManageView(userId, nextRow, access.role, accessibleProjectIds)) {
        throw new ViewError("forbidden", 403);
      }
    }
    const currentGrouping = this.parseRowGroupingField(row.grouping_field);
    const fallbackGrouping = nextKind === "board" ? currentGrouping : null;
    const nextGrouping = this.validateGroupingField(
      nextKind,
      input.groupingField,
      fallbackGrouping,
    );
    const currentFilters = this.parseRowFilters(row.filters);
    const nextFilters =
      input.filters === undefined
        ? currentFilters
        : this.validateFilterProjectIds(
            userId,
            row.workspace_id,
            unwrap(validateViewFilters(input.filters)),
          );
    const nextSort =
      input.sort === undefined ? this.parseRowSort(row.sort) : unwrap(validateViewSort(input.sort));
    const nextHidden =
      input.hiddenColumns === undefined
        ? this.parseRowStringList(row.hidden_columns, "hiddenColumns")
        : unwrap(validateHiddenColumns(input.hiddenColumns));
    const nextColumnOrder =
      input.columnOrder === undefined
        ? this.parseRowStringList(row.column_order, "columnOrder")
        : unwrap(validateColumnOrder(input.columnOrder));
    const nextPinned =
      input.pinned === undefined ? Number(row.pinned) === 1 : unwrap(validatePinned(input.pinned));
    this.db
      .prepare(
        "UPDATE saved_views SET scope_kind = ?, scope_project_ids = ?, kind = ?, name = ?, " +
          "grouping_field = ?, filters = ?, sort = ?, hidden_columns = ?, column_order = ?, " +
          "pinned = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        nextScope.scopeKind,
        JSON.stringify(nextScope.scopeProjectIds),
        nextKind,
        nextName,
        nextGrouping,
        JSON.stringify(nextFilters),
        JSON.stringify(nextSort),
        JSON.stringify(nextHidden),
        JSON.stringify(nextColumnOrder),
        nextPinned ? 1 : 0,
        this.nowIso(),
        viewId,
      );
    const updated = this.getSavedViewRow(viewId);
    if (!updated) {
      throw new ViewError("view_not_found", 404);
    }
    this.syncSnapshot(`view:${viewId}`);
    const previousScopeProjectIds = currentScopeKind === "workspace" ? [] : currentScopeProjectIds;
    const scopeChanged =
      nextScope.scopeKind !== currentScopeKind ||
      !sameStringArray(previousScopeProjectIds, nextScope.scopeProjectIds);
    if (scopeChanged) {
      this.revoker?.revokeView(viewId);
    }
    return this.toSavedViewDto(
      userId,
      updated,
      this.accessibleProjectSet(userId, row.workspace_id),
    );
  }

  deleteView(userId: string, viewId: string): void {
    const access = this.requireViewForManage(userId, viewId);
    this.db.prepare("DELETE FROM saved_views WHERE id = ?").run(access.row.id);
    this.syncSnapshot(`view:${access.row.id}`);
    this.revoker?.revokeView(access.row.id);
  }

  listWorkspaceViews(userId: string, workspaceId: string): SavedViewDto[] {
    this.requireWorkspaceMembership(userId, workspaceId);
    const accessible = this.accessibleProjectSet(userId, workspaceId);
    const rows = this.db
      .prepare(
        `${SAVED_VIEW_SELECT}WHERE workspace_id = ? ` +
          "ORDER BY pinned DESC, created_at ASC, id ASC",
      )
      .all(workspaceId) as unknown as SavedViewRow[];
    return rows
      .filter((row) => this.viewIsVisible(row, accessible))
      .map((row) => this.toSavedViewDto(userId, row, accessible));
  }

  listProjectViews(userId: string, projectId: string): SavedViewDto[] {
    const { project } = this.requireProjectAccess(userId, projectId);
    const accessible = this.accessibleProjectSet(userId, project.workspace_id);
    const rows = this.db
      .prepare(
        `${SAVED_VIEW_SELECT}WHERE workspace_id = ? ` +
          "ORDER BY pinned DESC, created_at ASC, id ASC",
      )
      .all(project.workspace_id) as unknown as SavedViewRow[];
    return rows
      .filter((row) => {
        if (!this.viewIsVisible(row, accessible)) {
          return false;
        }
        if (row.scope_kind === "workspace") {
          return true;
        }
        return this.parseRowScopeProjectIds(row.scope_project_ids).includes(projectId);
      })
      .map((row) => this.toSavedViewDto(userId, row, accessible));
  }

  getViewTasks(
    userId: string,
    viewId: string,
    input: SavedViewTasksInput = {},
  ): SavedViewTasksResponse {
    const access = this.requireViewForRead(userId, viewId);
    const view = this.toSavedViewDto(userId, access.row, access.accessibleProjectIds);
    const scopeKind = access.row.scope_kind as ViewScopeKind;
    const rawFilters = this.parseRowFilters(access.row.filters);
    const scopeProjectIds =
      scopeKind === "workspace" ? [...access.accessibleProjectIds] : view.scopeProjectIds;
    const projectIds =
      rawFilters.projectIds !== undefined && rawFilters.projectIds.length > 0
        ? scopeProjectIds.filter((projectId) => rawFilters.projectIds?.includes(projectId))
        : scopeProjectIds;
    const filtersInput: TaskListFilterInput = {
      ...rawFilters,
      projectIds: undefined,
      sort: view.sort,
      limit: input.limit,
      offset: input.offset,
    };
    const result = this.taskService.listTasksInProjects(userId, projectIds, filtersInput);
    return { view, ...result };
  }

  listWorkspaceTasks(
    userId: string,
    workspaceId: string,
    filters: TaskListFilterInput = {},
  ): TaskListResponse {
    this.requireWorkspaceMembership(userId, workspaceId);
    const projectIds = [...this.accessibleProjectSet(userId, workspaceId)];
    return this.taskService.listTasksInProjects(userId, projectIds, filters);
  }

  myTasks(userId: string, input: MyTasksInput = {}): TaskListResponse {
    const { workspaceId: workspaceIdRaw, ...rest } = input;
    let workspaceId: string | undefined;
    if (workspaceIdRaw !== undefined && workspaceIdRaw !== null && workspaceIdRaw !== "") {
      if (typeof workspaceIdRaw !== "string") {
        invalidInput();
      }
      const trimmed = workspaceIdRaw.trim();
      if (trimmed.length === 0) {
        invalidInput();
      }
      this.requireWorkspaceMembership(userId, trimmed);
      workspaceId = trimmed;
    }
    const projectIds = this.accessibleProjectIdsForUser(userId, workspaceId);
    return this.taskService.listTasksInProjects(userId, projectIds, rest, {
      assignedToUserId: userId,
    });
  }

  private loadUserDisplayNames(userIds: readonly string[]): Map<string, string> {
    const names = new Map<string, string>();
    const statement = this.db.prepare("SELECT display_name FROM users WHERE id = ?");
    for (const userId of userIds) {
      const row = statement.get(userId) as { display_name: string } | undefined;
      if (row) {
        names.set(userId, row.display_name);
      }
    }
    return names;
  }

  private loadWorkspaceMemberIds(workspaceId: string, userIds: readonly string[]): Set<string> {
    const members = new Set<string>();
    const statement = this.db.prepare(
      "SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
    );
    for (const userId of userIds) {
      if (statement.get(workspaceId, userId) !== undefined) {
        members.add(userId);
      }
    }
    return members;
  }

  private loadWorkspaceTags(
    workspaceId: string,
    tagIds: readonly string[],
  ): Map<string, { name: string; color: string | null }> {
    const tags = new Map<string, { name: string; color: string | null }>();
    const statement = this.db.prepare(
      "SELECT name, color FROM tags WHERE workspace_id = ? AND id = ?",
    );
    for (const tagId of tagIds) {
      const row = statement.get(workspaceId, tagId) as
        { name: string; color: string | null } | undefined;
      if (row) {
        tags.set(tagId, { name: row.name, color: row.color });
      }
    }
    return tags;
  }

  private valueGroup(input: {
    key: string;
    title: string;
    color: string | null;
    position: number;
    tasks: TaskDto[];
  }): BoardGroupDto {
    return {
      id: input.key,
      key: input.key,
      kind: "value",
      title: input.title,
      color: input.color,
      position: input.position,
      isDone: false,
      hidden: false,
      tasks: input.tasks,
    };
  }

  private resolveCustomFieldForGrouping(
    projectId: string,
    workspaceId: string,
    groupBy: BoardGroupingField,
  ): CustomFieldRow | undefined {
    const fieldId = customFieldIdFromGroupField(groupBy);
    if (!fieldId) {
      return undefined;
    }
    return this.db
      .prepare(
        "SELECT f.id, f.workspace_id, f.name, f.type, f.options FROM sticker_definitions f " +
          "JOIN project_field_settings s ON s.field_id = f.id AND s.workspace_id = f.workspace_id " +
          "WHERE f.id = ? AND f.workspace_id = ? AND s.project_id = ? AND f.archived_at IS NULL",
      )
      .get(fieldId, workspaceId, projectId) as unknown as CustomFieldRow | undefined;
  }

  private loadCustomFieldValues(projectId: string, fieldId: string): Map<string, unknown> {
    const rows = this.db
      .prepare(
        "SELECT v.task_id, v.value FROM task_field_values v " +
          "JOIN tasks t ON t.id = v.task_id WHERE t.project_id = ? AND v.field_id = ?",
      )
      .all(projectId, fieldId) as unknown as { task_id: string; value: string }[];
    const values = new Map<string, unknown>();
    for (const row of rows) {
      const parsed = this.parseJsonValue(row.value);
      if (parsed !== null && parsed !== undefined) {
        values.set(row.task_id, parsed);
      }
    }
    return values;
  }

  private groupBoardTasksByCustomField(input: {
    workspaceId: string;
    field: CustomFieldRow;
    tasks: readonly TaskDto[];
    values: Map<string, unknown>;
  }): BoardGroupDto[] {
    const { workspaceId, field, tasks, values } = input;
    const typeResult = validateFieldOptions(
      this.parseJsonValue(field.options),
      field.type as FieldType,
    );
    const options = typeResult.ok ? typeResult.value : [];
    const groups: BoardGroupDto[] = [];
    const noneTasks: TaskDto[] = [];
    const valueOf = (task: TaskDto): unknown => values.get(task.id);
    if (field.type === "select" || field.type === "multi_select") {
      const byOption = new Map<string, TaskDto[]>();
      for (const option of options) {
        byOption.set(option.id, []);
      }
      for (const task of tasks) {
        const value = valueOf(task);
        if (field.type === "select") {
          if (typeof value === "string" && byOption.has(value)) {
            byOption.get(value)?.push(task);
          } else {
            noneTasks.push(task);
          }
          continue;
        }
        const selected = Array.isArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : [];
        if (selected.length === 0) {
          noneTasks.push(task);
          continue;
        }
        let matched = false;
        for (const optionId of selected) {
          const bucket = byOption.get(optionId);
          if (bucket) {
            bucket.push(task);
            matched = true;
          }
        }
        if (!matched) {
          noneTasks.push(task);
        }
      }
      options.forEach((option, index) => {
        groups.push(
          this.valueGroup({
            key: toCustomFieldValueGroupKey(option.id),
            title: option.label,
            color: option.color,
            position: index,
            tasks: byOption.get(option.id) ?? [],
          }),
        );
      });
      groups.push(
        this.valueGroup({
          key: CUSTOM_FIELD_NONE_GROUP_KEY,
          title: "No value",
          color: null,
          position: groups.length,
          tasks: noneTasks,
        }),
      );
      return groups;
    }
    const distinct = new Map<string, TaskDto[]>();
    for (const task of tasks) {
      const value = valueOf(task);
      if (value === null || value === undefined) {
        noneTasks.push(task);
        continue;
      }
      const key = String(value);
      if (key.length === 0) {
        noneTasks.push(task);
        continue;
      }
      const bucket = distinct.get(key);
      if (bucket) {
        bucket.push(task);
      } else {
        distinct.set(key, [task]);
      }
    }
    if (field.type === "person") {
      const members = this.loadWorkspaceMemberIds(workspaceId, [...distinct.keys()]);
      for (const [key, bucket] of distinct) {
        if (!members.has(key)) {
          noneTasks.push(...bucket);
          distinct.delete(key);
        }
      }
    }
    const keys = [...distinct.keys()].sort(compareText);
    const personNames =
      field.type === "person" ? this.loadUserDisplayNames(keys) : new Map<string, string>();
    keys.forEach((key, index) => {
      groups.push(
        this.valueGroup({
          key: toCustomFieldValueGroupKey(key),
          title: personNames.get(key) ?? key,
          color: null,
          position: index,
          tasks: distinct.get(key) ?? [],
        }),
      );
    });
    groups.push(
      this.valueGroup({
        key: CUSTOM_FIELD_NONE_GROUP_KEY,
        title: "No value",
        color: null,
        position: groups.length,
        tasks: noneTasks,
      }),
    );
    return groups;
  }

  private groupBoardTasks(input: {
    projectId: string;
    workspaceId: string;
    groupBy: BoardGroupingField;
    customField?: CustomFieldRow;
    columns: readonly {
      id: string;
      name: string;
      color: string | null;
      position: number;
      isDoneColumn: boolean;
      hidden: boolean;
    }[];
    tasks: readonly TaskDto[];
  }): BoardGroupDto[] {
    const { projectId, workspaceId, groupBy, customField, columns, tasks } = input;
    if (customField) {
      return this.groupBoardTasksByCustomField({
        workspaceId,
        field: customField,
        tasks,
        values: this.loadCustomFieldValues(projectId, customField.id),
      });
    }
    if (groupBy === "status") {
      const groups: BoardGroupDto[] = columns.map((column) => ({
        id: column.id,
        key: column.id,
        kind: "column",
        title: column.name,
        color: column.color,
        position: column.position,
        isDone: column.isDoneColumn,
        hidden: column.hidden,
        tasks: [],
      }));
      const byId = new Map(groups.map((group) => [group.id, group]));
      const leftover: TaskDto[] = [];
      for (const task of tasks) {
        const group = task.columnId ? byId.get(task.columnId) : undefined;
        if (group) {
          group.tasks.push(task);
        } else {
          leftover.push(task);
        }
      }
      if (leftover.length > 0) {
        groups.push(
          this.valueGroup({
            key: "none",
            title: "No status",
            color: null,
            position: groups.length,
            tasks: leftover,
          }),
        );
      }
      return groups;
    }
    if (groupBy === "priority") {
      const byKey = new Map<string, TaskDto[]>();
      for (const group of PRIORITY_GROUPS) {
        byKey.set(group.key, []);
      }
      for (const task of tasks) {
        const list = byKey.get(task.priority) ?? [];
        list.push(task);
        byKey.set(task.priority, list);
      }
      return PRIORITY_GROUPS.map((group, index) =>
        this.valueGroup({
          key: group.key,
          title: group.title,
          color: group.color,
          position: index,
          tasks: byKey.get(group.key) ?? [],
        }),
      );
    }
    if (groupBy === "assignee") {
      const byUser = new Map<string, TaskDto[]>();
      const unassigned: TaskDto[] = [];
      for (const task of tasks) {
        if (task.assignees.length === 0) {
          unassigned.push(task);
          continue;
        }
        for (const assigneeId of task.assignees) {
          const list = byUser.get(assigneeId);
          if (list) {
            list.push(task);
          } else {
            byUser.set(assigneeId, [task]);
          }
        }
      }
      const names = this.loadUserDisplayNames([...byUser.keys()]);
      const orderedIds = [...byUser.keys()].sort((left, right) => {
        const leftTitle = names.get(left) ?? left;
        const rightTitle = names.get(right) ?? right;
        return compareText(leftTitle, rightTitle) || compareText(left, right);
      });
      const groups = orderedIds.map((assigneeId, index) =>
        this.valueGroup({
          key: assigneeId,
          title: names.get(assigneeId) ?? assigneeId,
          color: null,
          position: index,
          tasks: byUser.get(assigneeId) ?? [],
        }),
      );
      groups.push(
        this.valueGroup({
          key: "none",
          title: "Unassigned",
          color: null,
          position: groups.length,
          tasks: unassigned,
        }),
      );
      return groups;
    }
    if (groupBy === "responsible") {
      const byUser = new Map<string, TaskDto[]>();
      const unassigned: TaskDto[] = [];
      for (const task of tasks) {
        if (task.responsible === null) {
          unassigned.push(task);
          continue;
        }
        const list = byUser.get(task.responsible);
        if (list) {
          list.push(task);
        } else {
          byUser.set(task.responsible, [task]);
        }
      }
      const names = this.loadUserDisplayNames([...byUser.keys()]);
      const orderedIds = [...byUser.keys()].sort((left, right) => {
        const leftTitle = names.get(left) ?? left;
        const rightTitle = names.get(right) ?? right;
        return compareText(leftTitle, rightTitle) || compareText(left, right);
      });
      const groups = orderedIds.map((userId, index) =>
        this.valueGroup({
          key: userId,
          title: names.get(userId) ?? userId,
          color: null,
          position: index,
          tasks: byUser.get(userId) ?? [],
        }),
      );
      groups.push(
        this.valueGroup({
          key: "none",
          title: "Unassigned",
          color: null,
          position: groups.length,
          tasks: unassigned,
        }),
      );
      return groups;
    }
    const byTag = new Map<string, TaskDto[]>();
    const untagged: TaskDto[] = [];
    for (const task of tasks) {
      if (task.tagIds.length === 0) {
        untagged.push(task);
        continue;
      }
      for (const tagId of task.tagIds) {
        const list = byTag.get(tagId);
        if (list) {
          list.push(task);
        } else {
          byTag.set(tagId, [task]);
        }
      }
    }
    const tagDetails = this.loadWorkspaceTags(workspaceId, [...byTag.keys()]);
    const orderedTagIds = [...byTag.keys()].sort((left, right) => {
      const leftTag = tagDetails.get(left);
      const rightTag = tagDetails.get(right);
      return (
        compareText(leftTag?.name ?? left, rightTag?.name ?? right) || compareText(left, right)
      );
    });
    const groups = orderedTagIds.map((tagId, index) =>
      this.valueGroup({
        key: tagId,
        title: tagDetails.get(tagId)?.name ?? tagId,
        color: tagDetails.get(tagId)?.color ?? null,
        position: index,
        tasks: byTag.get(tagId) ?? [],
      }),
    );
    groups.push(
      this.valueGroup({
        key: "none",
        title: "No tag",
        color: null,
        position: groups.length,
        tasks: untagged,
      }),
    );
    return groups;
  }

  private loadSummaryFieldSettings(
    workspaceId: string,
    accessibleProjectIds: ReadonlySet<string>,
  ): {
    settingsByProject: Record<string, ProjectFieldSettingDto[]>;
    fieldsById: Map<string, ParsedSummaryField>;
    enabledFieldsByProject: Map<string, Set<string>>;
  } {
    const rows = this.db
      .prepare(
        "SELECT s.workspace_id, s.project_id, s.field_id, s.position, s.visible, s.label, " +
          "s.color, s.icon, s.required, s.show_on_card, s.created_at, s.updated_at, " +
          "f.name AS field_name, f.type AS field_type, f.options AS field_options, " +
          "f.color AS field_color, f.icon AS field_icon, f.created_by AS field_created_by, " +
          "f.created_at AS field_created_at, f.updated_at AS field_updated_at, " +
          "f.archived_at AS field_archived_at " +
          "FROM project_field_settings s " +
          "JOIN sticker_definitions f ON f.id = s.field_id AND f.workspace_id = s.workspace_id " +
          "WHERE s.workspace_id = ? AND f.archived_at IS NULL " +
          "ORDER BY s.project_id ASC, s.position ASC, s.created_at ASC, s.field_id ASC",
      )
      .all(workspaceId) as unknown as SummaryFieldSettingRow[];
    const settingsByProject: Record<string, ProjectFieldSettingDto[]> = {};
    const enabledFieldsByProject = new Map<string, Set<string>>();
    for (const projectId of accessibleProjectIds) {
      settingsByProject[projectId] = [];
      enabledFieldsByProject.set(projectId, new Set());
    }
    const fieldsById = new Map<string, ParsedSummaryField>();
    for (const row of rows) {
      if (!accessibleProjectIds.has(row.project_id)) {
        continue;
      }
      const typeResult = validateFieldType(row.field_type);
      if (!typeResult.ok) {
        continue;
      }
      const optionsResult = validateFieldOptions(
        this.parseJsonValue(row.field_options),
        typeResult.value,
      );
      const options = optionsResult.ok ? optionsResult.value : [];
      const definition: FieldDefinitionDto = {
        id: row.field_id,
        workspaceId: row.workspace_id,
        name: row.field_name,
        type: typeResult.value,
        options,
        color: row.field_color ?? null,
        icon: row.field_icon ?? null,
        createdBy: row.field_created_by,
        createdAt: row.field_created_at,
        updatedAt: row.field_updated_at,
        archivedAt: row.field_archived_at,
      };
      fieldsById.set(row.field_id, { definition, type: typeResult.value, options });
      enabledFieldsByProject.get(row.project_id)?.add(row.field_id);
      const settings = settingsByProject[row.project_id];
      if (!settings) {
        continue;
      }
      settings.push({
        projectId: row.project_id,
        workspaceId: row.workspace_id,
        fieldId: row.field_id,
        field: definition,
        position: Number(row.position),
        visible: Number(row.visible) === 1,
        label: row.label,
        color: row.color,
        icon: row.icon,
        required: Number(row.required) === 1,
        showOnCard: Number(row.show_on_card) === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      });
    }
    return { settingsByProject, fieldsById, enabledFieldsByProject };
  }

  private loadSummaryFieldValues(
    workspaceId: string,
    taskProjects: ReadonlyMap<string, string>,
    fieldsById: ReadonlyMap<string, ParsedSummaryField>,
    enabledFieldsByProject: ReadonlyMap<string, Set<string>>,
  ): Record<string, Record<string, unknown>> {
    if (taskProjects.size === 0) {
      return {};
    }
    const rows = this.db
      .prepare(
        "SELECT task_id, field_id, value FROM task_field_values " +
          "WHERE workspace_id = ? ORDER BY task_id ASC, field_id ASC",
      )
      .all(workspaceId) as unknown as SummaryFieldValueRow[];
    const memberRows = this.db
      .prepare("SELECT user_id FROM workspace_members WHERE workspace_id = ?")
      .all(workspaceId) as unknown as { user_id: string }[];
    const members = new Set(memberRows.map((row) => row.user_id));
    const valuesByTask: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      const projectId = taskProjects.get(row.task_id);
      if (!projectId || !enabledFieldsByProject.get(projectId)?.has(row.field_id)) {
        continue;
      }
      const field = fieldsById.get(row.field_id);
      if (!field) {
        continue;
      }
      const validated = validateFieldValue({
        type: field.type,
        options: field.options,
        value: this.parseJsonValue(row.value),
      });
      if (!validated.ok || validated.value === null || validated.value === undefined) {
        continue;
      }
      if (field.type === "person") {
        if (typeof validated.value !== "string" || !members.has(validated.value)) {
          continue;
        }
      }
      const taskValues = valuesByTask[row.task_id] ?? {};
      taskValues[row.field_id] = validated.value;
      valuesByTask[row.task_id] = taskValues;
    }
    return valuesByTask;
  }

  getSummaryBoard(
    userId: string,
    workspaceId: string,
    input: SummaryBoardInput = {},
  ): WorkspaceSummaryBoardDto {
    this.requireWorkspaceMembership(userId, workspaceId);
    const projectRows = this.db
      .prepare(
        "SELECT id, name, color, icon, prefix, archived_at FROM projects " +
          "WHERE workspace_id = ? AND archived_at IS NULL ORDER BY created_at ASC, rowid ASC",
      )
      .all(workspaceId) as unknown as SummaryProjectRow[];
    const projects: SummaryBoardProjectDto[] = [];
    const tasks: TaskDto[] = [];
    for (const row of projectRows) {
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: row.id,
        userId,
      });
      if (!permissions || !permissions.canView()) {
        continue;
      }
      const columns = this.taskService.listColumns(userId, row.id).map((column) => ({
        id: column.id,
        name: column.name,
        color: column.color,
        position: column.position,
        isDoneColumn: column.isDoneColumn,
        hidden: column.hidden,
      }));
      projects.push({
        id: row.id,
        name: row.name,
        color: row.color,
        icon: row.icon,
        prefix: row.prefix,
        archivedAt: row.archived_at,
        columns,
        permissions: permissions.toDto(),
      });
      tasks.push(
        ...this.taskService.listAllTasks(userId, row.id, {
          archived: input.archived,
          includeArchived: input.includeArchived,
        }),
      );
    }
    const accessibleProjectIds = new Set(projects.map((project) => project.id));
    const { settingsByProject, fieldsById, enabledFieldsByProject } = this.loadSummaryFieldSettings(
      workspaceId,
      accessibleProjectIds,
    );
    const taskProjects = new Map(tasks.map((task) => [task.id, task.projectId]));
    return {
      workspaceId,
      columns: buildSummaryBoardColumns({ projects, tasks }),
      projects,
      tags: this.taskService.listTags(userId, workspaceId),
      fieldSettingsByProject: settingsByProject,
      fieldValuesByTask: this.loadSummaryFieldValues(
        workspaceId,
        taskProjects,
        fieldsById,
        enabledFieldsByProject,
      ),
    };
  }

  getBoard(userId: string, projectId: string, input: BoardQueryInput = {}): BoardDto {
    this.requireProjectAccess(userId, projectId);
    const columns = this.taskService.listColumns(userId, projectId);
    const project = this.getProjectRow(projectId);
    if (!project) {
      throw new ViewError("project_not_found", 404);
    }
    const explicitGroup =
      input.groupBy !== undefined && input.groupBy !== null && input.groupBy !== "";
    let groupBy: BoardGroupingField;
    if (!explicitGroup) {
      const savedGroupField = validateBoardGroupField(project.board_default_group_field);
      groupBy = savedGroupField.ok ? savedGroupField.value : "status";
    } else {
      groupBy = unwrap(validateBoardGroupField(input.groupBy));
    }
    let customField: CustomFieldRow | undefined;
    if (isCustomFieldGroupField(groupBy)) {
      customField = this.resolveCustomFieldForGrouping(projectId, project.workspace_id, groupBy);
      if (!customField) {
        if (explicitGroup) {
          invalidInput();
        }
        groupBy = "status";
      }
    }
    const tasks = [
      ...this.taskService.listAllTasks(userId, projectId, {
        archived: input.archived,
        includeArchived: input.includeArchived,
      }),
    ].sort((left, right) => (left.pinned === right.pinned ? 0 : left.pinned ? -1 : 1));
    return {
      projectId,
      groupBy,
      boardSettings: {
        defaultGroupField: project.board_default_group_field,
        doneColumnId: project.board_done_column_id,
      },
      columns: this.groupBoardTasks({
        projectId,
        workspaceId: project.workspace_id,
        groupBy,
        customField,
        columns,
        tasks,
      }),
    };
  }

  moveTask(userId: string, projectId: string, input: BoardMoveInput): TaskDto {
    if (typeof input.taskId !== "string" || input.taskId.trim().length === 0) {
      invalidInput();
    }
    const taskId = input.taskId.trim();
    const presentFields = new Set<BoardGroupField>();
    if (input.columnId !== undefined || input.status !== undefined) {
      presentFields.add("status");
    }
    if (input.priority !== undefined) {
      presentFields.add("priority");
    }
    if (
      input.assigneeId !== undefined ||
      input.assigneeIds !== undefined ||
      input.assignees !== undefined
    ) {
      presentFields.add("assignee");
    }
    if (input.tagId !== undefined || input.tagIds !== undefined || input.tags !== undefined) {
      presentFields.add("tag");
    }
    if (input.responsible !== undefined || input.responsibleUserId !== undefined) {
      presentFields.add("responsible");
    }
    let groupBy: BoardGroupingField;
    if (input.groupBy !== undefined) {
      groupBy = unwrap(validateBoardGroupField(input.groupBy));
    } else if (presentFields.size === 1) {
      const [onlyField] = presentFields;
      if (!onlyField) {
        invalidInput();
      }
      groupBy = onlyField;
    } else {
      invalidInput();
    }
    if (isCustomFieldGroupField(groupBy)) {
      invalidInput();
    }
    if (input.mode !== undefined && input.mode !== "replace" && input.mode !== "swap") {
      invalidInput();
    }
    const task = this.taskService.getTask(userId, taskId);
    if (task.projectId !== projectId) {
      throw new ViewError("task_not_found", 404);
    }
    const patch: { -readonly [K in keyof UpdateTaskInput]: UpdateTaskInput[K] } = {};
    if (input.position !== undefined) {
      patch.position = unwrap(validatePosition(input.position));
    }
    if (groupBy === "status") {
      const raw = pickDefined(input.columnId, input.status, input.to);
      if (typeof raw !== "string" || raw.trim().length === 0) {
        invalidInput();
      }
      patch.columnId = raw.trim();
    } else if (groupBy === "priority") {
      const raw = pickDefined(input.priority, input.to);
      if (raw === undefined) {
        invalidInput();
      }
      patch.priority = unwrap(validateTaskPriority(raw));
    } else if (groupBy === "assignee") {
      const explicit = pickDefined(input.assigneeIds, input.assignees);
      if (explicit !== undefined) {
        patch.assignees = unwrap(validateIdList(explicit));
      } else {
        const hasTarget = input.assigneeId !== undefined || input.to !== undefined;
        const target = parseTargetId(pickDefined(input.assigneeId, input.to));
        const from = parseTargetId(input.from);
        if (!hasTarget && from === undefined) {
          invalidInput();
        }
        if (input.mode === "swap" || (input.mode === undefined && from !== undefined)) {
          const next = (task.assignees ?? []).filter((id) => id !== from);
          if (target !== undefined && target !== null && !next.includes(target)) {
            next.push(target);
          }
          patch.assignees = next;
        } else {
          if (target === undefined) {
            invalidInput();
          }
          patch.assignees = target === null ? [] : [target];
        }
      }
    } else if (groupBy === "tag") {
      const explicit = pickDefined(input.tagIds, input.tags);
      if (explicit !== undefined) {
        patch.tagIds = unwrap(validateIdList(explicit));
      } else {
        const hasTarget = input.tagId !== undefined || input.to !== undefined;
        const target = parseTargetId(pickDefined(input.tagId, input.to));
        const from = parseTargetId(input.from);
        if (!hasTarget && from === undefined) {
          invalidInput();
        }
        if (input.mode === "swap" || (input.mode === undefined && from !== undefined)) {
          const next = (task.tagIds ?? []).filter((id) => id !== from);
          if (target !== undefined && target !== null && !next.includes(target)) {
            next.push(target);
          }
          patch.tagIds = next;
        } else {
          if (target === undefined) {
            invalidInput();
          }
          patch.tagIds = target === null ? [] : [target];
        }
      }
    } else {
      const raw = pickDefined(input.responsibleUserId, input.responsible, input.to);
      if (raw === undefined) {
        invalidInput();
      }
      const next = parseTargetId(raw);
      patch.responsibleUserId = next === undefined ? null : next;
    }
    if (
      patch.columnId === undefined &&
      patch.priority === undefined &&
      patch.assignees === undefined &&
      patch.tagIds === undefined &&
      patch.responsibleUserId === undefined
    ) {
      invalidInput();
    }
    return this.taskService.updateTask(userId, taskId, patch, {
      idempotencyKey: input.idempotencyKey,
    });
  }
}
