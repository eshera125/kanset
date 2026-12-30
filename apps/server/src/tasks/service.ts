import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  collectTaskSubtreeIds,
  isTaskCoverMime,
  TASK_COVER_MAX_SIZE_BYTES,
  TASK_TITLE_MAX_LENGTH,
  taskCoverUrl,
  validateBoolean,
  validateChecklistTitle,
  validateColumnColor,
  validateColumnName,
  validateCommentBody,
  validateDueDate,
  validateDueTime,
  validateIdList,
  validateMentions,
  validateMirrorOf,
  validateParent,
  validatePosition,
  validateTagColor,
  validateTagName,
  validateTaskAddress,
  validateTaskColor,
  validateTaskCoordinates,
  validateTaskDescription,
  validateTaskPinned,
  validateTaskPlaceId,
  validateTaskPriority,
  validateTaskTitle,
  validateViewFilters,
  matchesFieldFilterValue,
  validateViewSort,
  type ActivityChanges,
  type ActivityEventDto,
  type ArchiveBatchFailure,
  type ArchiveDoneColumnResult,
  type ArchiveDoneColumnSource,
  type ChecklistDto,
  type ChecklistItem,
  type ColumnDto,
  type CommentDto,
  type TagDto,
  type TaskCoverDto,
  type TaskCoverMimeType,
  type TaskCoverResponse,
  type TaskDto,
  type TaskListResponse,
  type TaskPriority,
  type ValidationResult,
  type ViewFiltersDto,
  type ViewSortDto,
} from "@kanset/shared";
import { loadWallpapersDir } from "../config";
import type { EntitlementsService } from "../entitlements/service";
import { HttpError } from "../errors";
import {
  AutomationEngine,
  type AssertTargetScope,
  type AutomationExecutionResult,
  type MirrorContentPatch,
  type MutableMirrorContentPatch,
  type MutationOrigin,
} from "../automations/engine";
import { NotificationService } from "../notifications/service";
import { resolveProjectPermissions, type ProjectPermissions } from "../projects/permissions";
import {
  detectProjectWallpaperMime,
  projectWallpaperChecksum,
  ProjectWallpaperStore,
  sanitizeProjectWallpaperFilename,
} from "../projects/wallpaper-store";
import { SyncMaterializer, type SyncDocumentFromReadModelOptions } from "../sync/materializer";
import { applyMirrorContentPatch, isMirrorFieldAvailable } from "./mirror";
import type { SyncAccessRevoker } from "../sync/registry";

export type TaskErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "project_not_found"
  | "task_not_found"
  | "place_not_found"
  | "column_not_found"
  | "column_in_use"
  | "checklist_not_found"
  | "checklist_item_not_found"
  | "comment_not_found"
  | "tag_not_found"
  | "tag_name_taken"
  | "user_not_found"
  | "forbidden"
  | "self_parent"
  | "parent_cycle"
  | "self_mirror"
  | "mirror_cycle"
  | "mirror_not_root"
  | "mirror_cross_workspace"
  | "cover_type_invalid"
  | "cover_too_large"
  | "cover_not_found"
  | "service_unavailable";

export class TaskError extends HttpError {
  readonly code: TaskErrorCode;

  constructor(code: TaskErrorCode, status: number) {
    super(code, status);
    this.name = "TaskError";
    this.code = code;
  }
}

export interface TaskServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
  readonly notifications?: NotificationService;
  readonly wallpapersDir?: string;
  readonly entitlements?: EntitlementsService;
}

export interface UploadTaskCoverInput {
  readonly contentType?: string | null;
  readonly bytes?: Uint8Array;
  readonly filename?: string | null;
}

export interface TaskCoverFile {
  readonly bytes: Buffer;
  readonly mime: TaskCoverMimeType;
  readonly checksum: string;
  readonly updatedAt: string;
  readonly size: number;
}

export interface CreateColumnInput {
  readonly name?: unknown;
  readonly color?: unknown;
  readonly position?: unknown;
  readonly isDoneColumn?: unknown;
  readonly hidden?: unknown;
}

export interface UpdateColumnInput {
  readonly name?: unknown;
  readonly color?: unknown;
  readonly position?: unknown;
  readonly isDoneColumn?: unknown;
  readonly hidden?: unknown;
}

export interface ReorderColumnsInput {
  readonly columnIds?: unknown;
}

export interface DeleteColumnInput {
  readonly moveTo?: unknown;
  readonly moveToColumnId?: unknown;
}

export interface CreateTagInput {
  readonly name?: unknown;
  readonly color?: unknown;
}

export interface UpdateTagInput {
  readonly name?: unknown;
  readonly color?: unknown;
}

export interface TaskListFilterInput {
  readonly status?: unknown;
  readonly statusId?: unknown;
  readonly statusIds?: unknown;
  readonly columnId?: unknown;
  readonly columnIds?: unknown;
  readonly priority?: unknown;
  readonly priorities?: unknown;
  readonly assignee?: unknown;
  readonly assigneeId?: unknown;
  readonly assigneeIds?: unknown;
  readonly assignees?: unknown;
  readonly responsible?: unknown;
  readonly responsibleId?: unknown;
  readonly responsibleIds?: unknown;
  readonly tag?: unknown;
  readonly tagId?: unknown;
  readonly tagIds?: unknown;
  readonly tags?: unknown;
  readonly parent?: unknown;
  readonly parentId?: unknown;
  readonly place?: unknown;
  readonly placeId?: unknown;
  readonly archived?: unknown;
  readonly includeArchived?: unknown;
  readonly dueFrom?: unknown;
  readonly dueTo?: unknown;
  readonly dueDateFrom?: unknown;
  readonly dueDateTo?: unknown;
  readonly dueFromDate?: unknown;
  readonly dueToDate?: unknown;
  readonly dueAfter?: unknown;
  readonly dueBefore?: unknown;
  readonly search?: unknown;
  readonly q?: unknown;
  readonly projectId?: unknown;
  readonly projectIds?: unknown;
  readonly projects?: unknown;
  readonly fieldFilters?: unknown;
  readonly limit?: unknown;
  readonly offset?: unknown;
  readonly sort?: unknown;
  readonly sortBy?: unknown;
  readonly sortField?: unknown;
  readonly sortDir?: unknown;
  readonly order?: unknown;
  readonly dir?: unknown;
  readonly direction?: unknown;
}

export interface CreateTaskInput {
  readonly title?: unknown;
  readonly description?: unknown;
  readonly status?: unknown;
  readonly columnId?: unknown;
  readonly priority?: unknown;
  readonly color?: unknown;
  readonly pinned?: unknown;
  readonly dueDate?: unknown;
  readonly dueTime?: unknown;
  readonly assignees?: unknown;
  readonly assigneeIds?: unknown;
  readonly responsible?: unknown;
  readonly responsibleUserId?: unknown;
  readonly parentId?: unknown;
  readonly placeId?: unknown;
  readonly address?: unknown;
  readonly latitude?: unknown;
  readonly longitude?: unknown;
  readonly tags?: unknown;
  readonly tagIds?: unknown;
  readonly position?: unknown;
  readonly fieldValues?: unknown;
}

export interface CreateTaskMirrorInput {
  readonly projectId?: unknown;
  readonly columnId?: unknown;
}

export interface UpdateTaskInput {
  readonly title?: unknown;
  readonly description?: unknown;
  readonly status?: unknown;
  readonly columnId?: unknown;
  readonly priority?: unknown;
  readonly color?: unknown;
  readonly pinned?: unknown;
  readonly dueDate?: unknown;
  readonly dueTime?: unknown;
  readonly assignees?: unknown;
  readonly assigneeIds?: unknown;
  readonly responsible?: unknown;
  readonly responsibleUserId?: unknown;
  readonly parentId?: unknown;
  readonly placeId?: unknown;
  readonly address?: unknown;
  readonly latitude?: unknown;
  readonly longitude?: unknown;
  readonly tags?: unknown;
  readonly tagIds?: unknown;
  readonly position?: unknown;
  readonly archived?: unknown;
}

export interface CreateChecklistInput {
  readonly title?: unknown;
  readonly position?: unknown;
}

export interface UpdateChecklistInput {
  readonly title?: unknown;
  readonly position?: unknown;
}

export interface CreateChecklistItemInput {
  readonly title?: unknown;
  readonly done?: unknown;
  readonly position?: unknown;
}

export interface UpdateChecklistItemInput {
  readonly title?: unknown;
  readonly done?: unknown;
  readonly position?: unknown;
}

export interface CreateCommentInput {
  readonly body?: unknown;
  readonly mentions?: unknown;
}

export interface UpdateCommentInput {
  readonly body?: unknown;
  readonly mentions?: unknown;
}

export interface DeleteTaskOptions {
  readonly hard?: unknown;
}

export interface TaskMutationCommitContext {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetId: string;
  readonly humanId?: string;
}

export interface TaskMutationOptions {
  readonly idempotencyKey?: unknown;
  readonly origin?: MutationOrigin;
  readonly assertBeforeMutation?: () => void;
  readonly assertTargetScope?: AssertTargetScope;
  readonly beforeCommit?: (ctx: TaskMutationCommitContext) => void;
}

export interface CommentWithOriginDto extends CommentDto {
  readonly projectId: string | null;
  readonly bodyProjectId: string | null;
  readonly mentionsProjectId: string | null;
}

export interface ActivityEventWithOriginDto extends ActivityEventDto {
  readonly sourceProjectId: string | null;
  readonly bodySourceProjectId: string | null;
  readonly mentionsSourceProjectId: string | null;
}

type TaskIdempotencyAction = "update" | "complete" | "uncomplete";

interface ProjectRow {
  id: string;
  workspace_id: string;
  workspace_kind: string;
  prefix: string;
  board_done_column_id: string | null;
}

interface ColumnRow {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  color: string | null;
  position: number;
  is_done_column: number;
  hidden: number;
  created_at: string;
  updated_at: string;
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
  color: string | null;
  pinned: number;
  due_date: string | null;
  due_time: string | null;
  completed_at: string | null;
  archived_at: string | null;
  created_by: string;
  responsible_user_id: string | null;
  parent_id: string | null;
  mirror_of_task_id: string | null;
  place_id: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  position: number;
  cover_version: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskCoverRow {
  task_id: string;
  storage_key: string;
  filename: string;
  mime: TaskCoverMimeType;
  size_bytes: number;
  checksum: string;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

interface TagRow {
  id: string;
  workspace_id: string;
  name: string;
  color: string | null;
  created_at: string;
  updated_at: string;
}

interface ChecklistRow {
  id: string;
  task_id: string;
  title: string;
  position: number;
  created_at: string;
  updated_at: string;
}

interface ChecklistItemRow {
  id: string;
  checklist_id: string;
  task_id: string;
  title: string;
  done: number;
  position: number;
  created_at: string;
  updated_at: string;
}

interface CommentRow {
  id: string;
  task_id: string;
  project_id: string | null;
  content_project_id: string | null;
  body_project_id: string | null;
  mentions_project_id: string | null;
  author_id: string;
  body: string;
  mentions: string;
  created_at: string;
  edited_at: string | null;
}

interface ActivityRow {
  id: string;
  workspace_id: string;
  project_id: string;
  source_project_id: string | null;
  body_source_project_id: string | null;
  mentions_source_project_id: string | null;
  task_id: string | null;
  task_ref_id: string | null;
  actor_id: string | null;
  type: string;
  changes: string;
  source: string;
  operation_id: string | null;
  mcp_token_id: string | null;
  created_at: string;
}

interface ParsedTaskQuery {
  filters: ViewFiltersDto;
  sort: ViewSortDto[];
  limit: number;
  offset: number;
}

interface CollectedTaskRows {
  rows: TaskRow[];
  assignees: Map<string, string[]>;
  tags: Map<string, string[]>;
}

const PROJECT_SELECT =
  "SELECT p.id, p.workspace_id, w.kind AS workspace_kind, p.prefix, p.board_done_column_id " +
  "FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?";

const COLUMN_SELECT =
  "SELECT id, workspace_id, project_id, name, color, position, is_done_column, hidden, " +
  "created_at, updated_at FROM columns ";

const TASK_SELECT =
  "SELECT t.id, t.workspace_id, t.project_id, t.human_id, t.title, t.description, t.column_id, " +
  "t.priority, t.color, t.pinned, t.due_date, t.due_time, t.completed_at, t.archived_at, t.created_by, " +
  "t.responsible_user_id, t.parent_id, t.mirror_of_task_id, t.place_id, t.address, t.latitude, " +
  "t.longitude, t.position, tc.checksum AS cover_version, t.created_at, t.updated_at " +
  "FROM tasks t LEFT JOIN task_cover_assets tc ON tc.task_id = t.id ";

const TAG_SELECT = "SELECT id, workspace_id, name, color, created_at, updated_at FROM tags ";

const CHECKLIST_SELECT =
  "SELECT id, task_id, title, position, created_at, updated_at FROM checklists ";

const CHECKLIST_ITEM_SELECT =
  "SELECT id, checklist_id, task_id, title, done, position, created_at, updated_at " +
  "FROM checklist_items ";

const invalidInput: () => never = () => {
  throw new TaskError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const aliasValue = (primary: unknown, secondary: unknown): unknown => {
  if (primary !== undefined && secondary !== undefined && primary !== secondary) {
    return invalidInput();
  }
  return primary !== undefined ? primary : secondary;
};

const parseNullableId = (value: unknown): string | null => {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return invalidInput();
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
};

const parseRequiredId = (value: unknown): string => {
  if (typeof value !== "string") {
    return invalidInput();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return invalidInput();
  }
  return trimmed;
};

const parseBooleanOption = (value: unknown): boolean | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "yes") {
      return true;
    }
    if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "") {
      return false;
    }
  }
  return invalidInput();
};

const parseLimit = (value: unknown, fallback: number, max: number): number => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return invalidInput();
  }
  return Math.min(parsed, max);
};

const parseOffset = (value: unknown): number => {
  if (value === undefined || value === null || value === "") {
    return 0;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return invalidInput();
  }
  return parsed;
};

const parseIdempotencyKey = (value: unknown): string | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    return invalidInput();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (trimmed.length > 255) {
    return invalidInput();
  }
  return trimmed;
};

const restTransitionId = (idempotencyKey: string): string =>
  `rest:${createHash("sha256").update(idempotencyKey).digest("hex")}`;

const sameStringArray = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const toColumnDto = (row: ColumnRow, doneColumnId?: string | null): ColumnDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  projectId: row.project_id,
  name: row.name,
  color: row.color,
  position: Number(row.position),
  isDoneColumn:
    doneColumnId === undefined ? Number(row.is_done_column) === 1 : row.id === doneColumnId,
  hidden: Number(row.hidden) === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toTagDto = (row: TagRow): TagDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  color: row.color,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toChecklistItemDto = (row: ChecklistItemRow): ChecklistItem => ({
  id: row.id,
  checklistId: row.checklist_id,
  taskId: row.task_id,
  title: row.title,
  done: Number(row.done) === 1,
  position: Number(row.position),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class TaskService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly syncMaterializer: SyncMaterializer;
  private readonly automations: AutomationEngine;
  private readonly notifications: NotificationService;
  private readonly coverStore: ProjectWallpaperStore;
  private readonly entitlements?: EntitlementsService;
  private transactionDepth = 0;

  constructor({
    db,
    now,
    revoker,
    notifications,
    wallpapersDir,
    entitlements,
  }: TaskServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.entitlements = entitlements;
    this.coverStore = new ProjectWallpaperStore(
      join(wallpapersDir ?? loadWallpapersDir(), "task-covers"),
    );
    this.notifications = notifications ?? new NotificationService({ db, now: this.now });
    this.syncMaterializer = new SyncMaterializer({
      db,
      now: this.now,
      notifications: this.notifications,
    });
    this.automations = new AutomationEngine({
      db,
      now: this.now,
      syncMirrors: (input) => {
        if (input.actorId === null) {
          return [];
        }
        const source = this.getTaskRow(input.taskId);
        if (!source) {
          return [];
        }
        return this.syncMirrorContent(input.actorId, source, input.patch, {
          ...(input.origin !== undefined ? { origin: input.origin } : {}),
          ...(input.assertTargetScope !== undefined
            ? { assertTargetScope: input.assertTargetScope }
            : {}),
        });
      },
    });
  }

  private syncSnapshot(documentName: string, options?: SyncDocumentFromReadModelOptions): void {
    if (this.transactionDepth === 0) {
      this.syncMaterializer.syncDocumentFromReadModel(documentName, options);
    }
  }

  private syncSnapshotNow(documentName: string, options?: SyncDocumentFromReadModelOptions): void {
    this.syncMaterializer.syncDocumentFromReadModel(documentName, {
      ...options,
      throwOnError: true,
    });
  }

  private syncAutomationSnapshots(result: AutomationExecutionResult | undefined): void {
    if (!result) {
      return;
    }
    for (const taskId of result.changedTaskIds) {
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
    }
    for (const childId of result.detachedChildIds) {
      this.syncSnapshotNow(`task:${childId}`, { createIfMissing: true });
    }
  }

  private revokeAutomationAccess(result: AutomationExecutionResult | undefined): void {
    if (!result) {
      return;
    }
    for (const taskId of result.transferredTaskIds) {
      this.revoker?.revokeTask(taskId);
    }
    for (const removed of result.removedAssigneeUserIds) {
      this.revoker?.revokeUserOnTask(removed.taskId, removed.userId);
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private savepointSeq = 0;

  private transaction<T>(action: () => T): T {
    if (this.transactionDepth > 0 || this.db.isTransaction) {
      const savepoint = `sp_task_${(this.savepointSeq += 1)}`;
      this.db.exec(`SAVEPOINT ${savepoint}`);
      this.transactionDepth += 1;
      try {
        const result = action();
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        throw error;
      } finally {
        this.transactionDepth -= 1;
      }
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

  private getProjectRow(projectId: string): ProjectRow | undefined {
    return this.db.prepare(PROJECT_SELECT).get(projectId) as unknown as ProjectRow | undefined;
  }

  private requireProjectAccess(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const project = this.getProjectRow(projectId);
    if (!project) {
      throw new TaskError("project_not_found", 404);
    }
    const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
    if (!permissions || !permissions.canView()) {
      throw new TaskError("project_not_found", 404);
    }
    return { project, permissions };
  }

  private requireBoardManager(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const access = this.requireProjectAccess(userId, projectId);
    if (!access.permissions.canProject("manage_board")) {
      throw new TaskError("forbidden", 403);
    }
    return access;
  }

  private taskIsAssigned(row: TaskRow, userId: string): boolean {
    if (row.responsible_user_id === userId) {
      return true;
    }
    const assignment = this.db
      .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
      .get(row.id, userId);
    return Boolean(assignment);
  }

  private taskVisibleToUser(userId: string, row: TaskRow): boolean {
    const project = this.getProjectRow(row.project_id);
    if (!project) {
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
    return permissions.can("view_project", this.taskIsAssigned(row, userId));
  }

  private visibleParentId(userId: string, parentId: string | null): string | null {
    if (parentId === null) {
      return null;
    }
    const parent = this.getTaskRow(parentId);
    if (!parent) {
      return null;
    }
    return this.taskVisibleToUser(userId, parent) ? parentId : null;
  }

  private visibleMirrorOfTaskId(userId: string, mirrorOfTaskId: string | null): string | null {
    if (mirrorOfTaskId === null) {
      return null;
    }
    const root = this.getTaskRow(mirrorOfTaskId);
    if (!root) {
      return null;
    }
    return this.taskVisibleToUser(userId, root) ? mirrorOfTaskId : null;
  }

  private parentFilterIsVisible(userId: string, filters: ViewFiltersDto): boolean {
    if (filters.parentId === undefined) {
      return true;
    }
    return this.visibleParentId(userId, filters.parentId) !== null;
  }

  private getCoverRow(taskId: string): TaskCoverRow | undefined {
    return this.db
      .prepare(
        "SELECT task_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by, " +
          "created_at, updated_at FROM task_cover_assets WHERE task_id = ?",
      )
      .get(taskId) as unknown as TaskCoverRow | undefined;
  }

  private coverKeyHasReferences(storageKey: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 AS ok FROM task_cover_refs WHERE storage_key = ?")
        .get(storageKey) !== undefined
    );
  }

  private removeCoverIfUnreferenced(storageKey: string | null): void {
    if (storageKey !== null && !this.coverKeyHasReferences(storageKey)) {
      this.coverStore.remove(storageKey);
    }
  }

  private getTaskRow(taskId: string): TaskRow | undefined {
    return this.db.prepare(`${TASK_SELECT}WHERE t.id = ?`).get(taskId) as unknown as
      TaskRow | undefined;
  }

  private getColumnRow(projectId: string, columnId: string): ColumnRow | undefined {
    return this.db
      .prepare(`${COLUMN_SELECT}WHERE project_id = ? AND id = ?`)
      .get(projectId, columnId) as unknown as ColumnRow | undefined;
  }

  private getTagRow(workspaceId: string, tagId: string): TagRow | undefined {
    return this.db
      .prepare(`${TAG_SELECT}WHERE workspace_id = ? AND id = ?`)
      .get(workspaceId, tagId) as unknown as TagRow | undefined;
  }

  private getChecklistRow(taskId: string, checklistId: string): ChecklistRow | undefined {
    return this.db
      .prepare(`${CHECKLIST_SELECT}WHERE task_id = ? AND id = ?`)
      .get(taskId, checklistId) as unknown as ChecklistRow | undefined;
  }

  private getChecklistItemRow(
    taskId: string,
    checklistId: string,
    itemId: string,
  ): ChecklistItemRow | undefined {
    return this.db
      .prepare(`${CHECKLIST_ITEM_SELECT}WHERE task_id = ? AND checklist_id = ? AND id = ?`)
      .get(taskId, checklistId, itemId) as unknown as ChecklistItemRow | undefined;
  }

  private getCommentRow(taskId: string, commentId: string): CommentRow | undefined {
    return this.db
      .prepare(
        "SELECT id, task_id, project_id, content_project_id, body_project_id, mentions_project_id, " +
          "author_id, body, mentions, created_at, edited_at FROM comments WHERE task_id = ? AND id = ?",
      )
      .get(taskId, commentId) as unknown as CommentRow | undefined;
  }

  private requireTaskContext(
    userId: string,
    taskId: string,
  ): {
    task: TaskRow;
    project: ProjectRow;
    permissions: ProjectPermissions;
    isAssigned: boolean;
  } {
    const task = this.getTaskRow(taskId);
    if (!task) {
      throw new TaskError("task_not_found", 404);
    }
    const project = this.getProjectRow(task.project_id);
    if (!project) {
      throw new TaskError("task_not_found", 404);
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId: task.project_id,
      userId,
    });
    const isAssigned = this.taskIsAssigned(task, userId);
    if (!permissions || !permissions.can("view_project", isAssigned)) {
      throw new TaskError("task_not_found", 404);
    }
    return { task, project, permissions, isAssigned };
  }

  private requireTaskEdit(
    userId: string,
    taskId: string,
  ): {
    task: TaskRow;
    project: ProjectRow;
    permissions: ProjectPermissions;
    isAssigned: boolean;
  } {
    const context = this.requireTaskContext(userId, taskId);
    if (!context.permissions.can("edit_tasks", context.isAssigned)) {
      throw new TaskError("forbidden", 403);
    }
    return context;
  }

  private requireWorkspaceMember(
    userId: string,
    workspaceId: string,
  ): { workspaceId: string; role: string } {
    const row = this.db
      .prepare(
        "SELECT w.id AS workspace_id, w.kind AS workspace_kind, wm.role FROM workspaces w " +
          "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "WHERE w.id = ?",
      )
      .get(userId, workspaceId) as
      { workspace_id: string; workspace_kind: string; role: string } | undefined;
    if (row) {
      return { workspaceId: row.workspace_id, role: row.role };
    }
    const exists = this.db
      .prepare("SELECT id, kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { id: string; kind: string } | undefined;
    if (!exists || exists.kind !== "team") {
      throw new TaskError("workspace_not_found", 404);
    }
    throw new TaskError("forbidden", 403);
  }

  private assertWorkspaceUsers(workspaceId: string, userIds: readonly string[]): void {
    const statement = this.db.prepare(
      "SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
    );
    for (const userId of userIds) {
      if (!statement.get(workspaceId, userId)) {
        throw new TaskError("user_not_found", 404);
      }
    }
  }

  private assertWorkspaceTags(workspaceId: string, tagIds: readonly string[]): void {
    for (const tagId of tagIds) {
      if (!this.getTagRow(workspaceId, tagId)) {
        throw new TaskError("tag_not_found", 404);
      }
    }
  }

  private assertWorkspacePlace(workspaceId: string, placeId: string): void {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM places WHERE id = ? AND workspace_id = ?")
      .get(placeId, workspaceId);
    if (!row) {
      throw new TaskError("place_not_found", 404);
    }
  }

  private assertColumn(projectId: string, columnId: string): ColumnRow {
    const column = this.getColumnRow(projectId, columnId);
    if (!column) {
      throw new TaskError("column_not_found", 404);
    }
    return column;
  }

  private loadColumnRows(projectId: string): ColumnRow[] {
    return this.db
      .prepare(`${COLUMN_SELECT}WHERE project_id = ? ORDER BY position ASC, created_at ASC, id ASC`)
      .all(projectId) as unknown as ColumnRow[];
  }

  private ensureDefaultColumns(projectId: string): ColumnRow[] {
    const existing = this.loadColumnRows(projectId);
    if (existing.length > 0) {
      return existing;
    }
    return this.transaction(() => {
      const again = this.loadColumnRows(projectId);
      if (again.length > 0) {
        return again;
      }
      const project = this.getProjectRow(projectId);
      if (!project) {
        throw new TaskError("project_not_found", 404);
      }
      const createdAt = this.nowIso();
      const definitions = [
        { name: "К выполнению", isDoneColumn: false },
        { name: "В работе", isDoneColumn: false },
        { name: "Готово", isDoneColumn: true },
      ];
      let doneColumnId: string | null = null;
      for (const [index, definition] of definitions.entries()) {
        const columnId = randomUUID();
        if (definition.isDoneColumn) {
          doneColumnId = columnId;
        }
        this.db
          .prepare(
            "INSERT INTO columns (id, workspace_id, project_id, name, color, position, " +
              "is_done_column, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)",
          )
          .run(
            columnId,
            project.workspace_id,
            projectId,
            definition.name,
            index,
            definition.isDoneColumn ? 1 : 0,
            createdAt,
            createdAt,
          );
      }
      if (project.board_done_column_id === null && doneColumnId !== null) {
        this.db
          .prepare(
            "UPDATE projects SET board_done_column_id = ?, updated_at = ? " +
              "WHERE id = ? AND board_done_column_id IS NULL",
          )
          .run(doneColumnId, createdAt, projectId);
      }
      return this.loadColumnRows(projectId);
    });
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
    const number = Number(row?.last_number ?? 0);
    return `${project.prefix}-${number}`;
  }

  private nextColumnPosition(projectId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS max_position FROM columns WHERE project_id = ?",
      )
      .get(projectId);
    return Number(row?.max_position ?? -1) + 1;
  }

  private nextTaskPosition(projectId: string, columnId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS max_position " +
          "FROM tasks WHERE project_id = ? AND column_id = ?",
      )
      .get(projectId, columnId);
    return Number(row?.max_position ?? -1) + 1;
  }

  private nextChecklistPosition(taskId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS max_position " + "FROM checklists WHERE task_id = ?",
      )
      .get(taskId);
    return Number(row?.max_position ?? -1) + 1;
  }

  private nextChecklistItemPosition(checklistId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(MAX(position), -1) AS max_position " +
          "FROM checklist_items WHERE checklist_id = ?",
      )
      .get(checklistId);
    return Number(row?.max_position ?? -1) + 1;
  }

  private loadTaskAssignees(taskId: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY created_at ASC, user_id ASC",
      )
      .all(taskId) as unknown as { user_id: string }[];
    return rows.map((row) => row.user_id);
  }

  private syncTaskAssignees(
    taskId: string,
    userIds: readonly string[],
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
      "INSERT INTO task_assignees (task_id, user_id, origin, origin_known, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    );
    const createdAt = this.nowIso();
    for (const userId of userIds) {
      const existing = existingOrigin.get(userId);
      const origin = existing ? existing.origin : originSource;
      const originKnown = existing ? existing.known : 1;
      insert.run(taskId, userId, origin === "mcp" ? "mcp" : "user", originKnown, createdAt);
    }
  }

  private loadChecklistItems(checklistId: string): ChecklistItem[] {
    const rows = this.db
      .prepare(
        `${CHECKLIST_ITEM_SELECT}WHERE checklist_id = ? ` +
          "ORDER BY position ASC, created_at ASC, id ASC",
      )
      .all(checklistId) as unknown as ChecklistItemRow[];
    return rows.map(toChecklistItemDto);
  }

  private toChecklistDto(row: ChecklistRow): ChecklistDto {
    const items = this.loadChecklistItems(row.id);
    return {
      id: row.id,
      taskId: row.task_id,
      title: row.title,
      position: Number(row.position),
      items,
      progress: {
        completed: items.filter((item) => item.done).length,
        total: items.length,
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private loadChecklists(taskId: string): ChecklistDto[] {
    const rows = this.db
      .prepare(`${CHECKLIST_SELECT}WHERE task_id = ? ORDER BY position ASC, created_at ASC, id ASC`)
      .all(taskId) as unknown as ChecklistRow[];
    return rows.map((row) => this.toChecklistDto(row));
  }

  private loadTaskTags(taskId: string): TagDto[] {
    const rows = this.db
      .prepare(
        "SELECT t.id, t.workspace_id, t.name, t.color, t.created_at, t.updated_at " +
          "FROM task_tags tt JOIN tags t ON t.id = tt.tag_id " +
          "WHERE tt.task_id = ? ORDER BY t.name COLLATE NOCASE ASC, t.id ASC",
      )
      .all(taskId) as unknown as TagRow[];
    return rows.map(toTagDto);
  }

  private syncTaskTags(taskId: string, tagIds: readonly string[]): void {
    this.db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(taskId);
    const insert = this.db.prepare(
      "INSERT INTO task_tags (task_id, tag_id, created_at) VALUES (?, ?, ?)",
    );
    const createdAt = this.nowIso();
    for (const tagId of tagIds) {
      insert.run(taskId, tagId, createdAt);
    }
  }

  private toTaskDto(userId: string, row: TaskRow): TaskDto {
    const tags = this.loadTaskTags(row.id);
    const checklists = this.loadChecklists(row.id);
    const status = row.column_id ?? "";
    const coverVersion = row.cover_version ?? null;
    return {
      id: row.id,
      projectId: row.project_id,
      humanId: row.human_id,
      title: row.title,
      description: row.description,
      status,
      columnId: status,
      priority: row.priority as TaskPriority,
      color: row.color,
      pinned: Number(row.pinned) === 1,
      coverVersion,
      coverUrl: coverVersion ? taskCoverUrl(row.id, coverVersion) : null,
      dueDate: row.due_date,
      dueTime: row.due_time,
      completedAt: row.completed_at,
      archivedAt: row.archived_at,
      createdBy: row.created_by,
      assignees: this.loadTaskAssignees(row.id),
      responsible: row.responsible_user_id,
      parentId: this.visibleParentId(userId, row.parent_id),
      mirrorOfTaskId: this.visibleMirrorOfTaskId(userId, row.mirror_of_task_id),
      placeId: row.place_id,
      address: row.address,
      latitude: row.latitude === null ? null : Number(row.latitude),
      longitude: row.longitude === null ? null : Number(row.longitude),
      position: Number(row.position),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      tags,
      tagIds: tags.map((tag) => tag.id),
      checklists,
    };
  }

  private getTaskDtoOrThrow(userId: string, taskId: string): TaskDto {
    const row = this.getTaskRow(taskId);
    if (!row) {
      throw new TaskError("task_not_found", 404);
    }
    return this.toTaskDto(userId, row);
  }

  private parseMentions(raw: string): string[] {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      return [];
    }
    return [];
  }

  private toCommentDto(row: CommentRow): CommentDto {
    return {
      id: row.id,
      taskId: row.task_id,
      authorId: row.author_id,
      body: row.body,
      mentions: this.parseMentions(row.mentions),
      createdAt: row.created_at,
      editedAt: row.edited_at,
    };
  }

  private hasTaskIdempotencyKey(
    workspaceId: string,
    taskId: string,
    action: TaskIdempotencyAction,
    idempotencyKey: string,
  ): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 AS ok FROM task_idempotency_keys " +
            "WHERE workspace_id = ? AND task_id = ? AND action = ? AND idempotency_key = ?",
        )
        .get(workspaceId, taskId, action, idempotencyKey) !== undefined
    );
  }

  private recordTaskIdempotencyKey(
    workspaceId: string,
    taskId: string,
    action: TaskIdempotencyAction,
    idempotencyKey: string,
    actorId: string,
  ): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO task_idempotency_keys " +
          "(workspace_id, task_id, action, idempotency_key, actor_id, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(workspaceId, taskId, action, idempotencyKey, actorId, this.nowIso());
  }

  private recordActivity(input: {
    workspaceId: string;
    projectId: string;
    sourceProjectId?: string | null;
    bodySourceProjectId?: string | null;
    mentionsSourceProjectId?: string | null;
    taskId: string;
    actorId: string;
    type: string;
    changes?: ActivityChanges;
    origin?: MutationOrigin;
  }): string {
    const id = randomUUID();
    const source = input.origin?.source === "mcp" ? "mcp" : "user";
    const operationId = input.origin?.operationId ?? null;
    const mcpTokenId = input.origin?.mcpTokenId ?? null;
    const sourceProjectId = input.sourceProjectId ?? null;
    const bodySourceProjectId = input.bodySourceProjectId ?? null;
    const mentionsSourceProjectId = input.mentionsSourceProjectId ?? null;
    this.db
      .prepare(
        "INSERT INTO activity_events (id, workspace_id, project_id, source_project_id, " +
          "body_source_project_id, mentions_source_project_id, task_id, task_ref_id, actor_id, " +
          "type, changes, source, operation_id, mcp_token_id, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.workspaceId,
        input.projectId,
        sourceProjectId,
        bodySourceProjectId,
        mentionsSourceProjectId,
        input.taskId,
        input.taskId,
        input.actorId,
        input.type,
        JSON.stringify(input.changes ?? {}),
        source,
        operationId,
        mcpTokenId,
        this.nowIso(),
      );
    return id;
  }

  private parseActivityChanges(raw: string): ActivityChanges {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as ActivityChanges;
      }
    } catch {
      return {};
    }
    return {};
  }

  private assertParentAccess(
    parentId: string,
    projectId: string,
    permissions: ProjectPermissions,
    userId: string,
  ): TaskRow {
    const parent = this.getTaskRow(parentId);
    if (!parent || parent.project_id !== projectId) {
      throw new TaskError("task_not_found", 404);
    }
    if (!permissions.can("view_project", this.taskIsAssigned(parent, userId))) {
      throw new TaskError("task_not_found", 404);
    }
    return parent;
  }

  private assertParentChain(taskId: string, parentId: string | null, projectId: string): void {
    const result = validateParent({
      taskId,
      parentId,
      getParentId: (id) => {
        const row = this.db
          .prepare("SELECT parent_id FROM tasks WHERE project_id = ? AND id = ?")
          .get(projectId, id) as { parent_id: string | null } | undefined;
        return row?.parent_id;
      },
    });
    if (!result.ok) {
      throw new TaskError(result.error, 400);
    }
  }

  private resolveDoneColumn(project: ProjectRow): ColumnRow | undefined {
    if (project.board_done_column_id) {
      const configured = this.getColumnRow(project.id, project.board_done_column_id);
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

  private findDoneColumn(projectId: string): ColumnRow | undefined {
    const project = this.getProjectRow(projectId);
    if (!project) {
      return undefined;
    }
    return this.resolveDoneColumn(project);
  }

  private parseTaskQuery(input: TaskListFilterInput): ParsedTaskQuery {
    const {
      limit: rawLimit,
      offset: rawOffset,
      sort,
      sortBy,
      sortField,
      sortDir,
      order,
      dir,
      direction,
      ...filterInput
    } = input;
    const filterResult = validateViewFilters(filterInput);
    if (!filterResult.ok) {
      invalidInput();
    }
    const dirValue = sortDir ?? order ?? dir ?? direction;
    let sortInput: unknown = sort;
    if (sortInput === undefined && (sortBy !== undefined || sortField !== undefined)) {
      const field = sortBy !== undefined ? sortBy : sortField;
      sortInput = dirValue === undefined ? [{ field }] : [{ field, direction: dirValue }];
    }
    if (
      typeof sortInput === "string" &&
      dirValue !== undefined &&
      !sortInput.includes(":") &&
      !/\s/.test(sortInput) &&
      !sortInput.startsWith("-")
    ) {
      sortInput = `${sortInput}:${String(dirValue)}`;
    }
    const sortResult = validateViewSort(sortInput);
    if (!sortResult.ok) {
      invalidInput();
    }
    const parsedSort: ViewSortDto[] =
      sortResult.value.length > 0 ? sortResult.value : [{ field: "position", direction: "asc" }];
    return {
      filters: filterResult.value,
      sort: parsedSort,
      limit: parseLimit(rawLimit, 100, 500),
      offset: parseOffset(rawOffset),
    };
  }

  private loadAssigneesMap(projectId: string): Map<string, string[]> {
    const rows = this.db
      .prepare(
        "SELECT ta.task_id, ta.user_id FROM task_assignees ta " +
          "JOIN tasks t ON t.id = ta.task_id WHERE t.project_id = ? " +
          "ORDER BY ta.created_at ASC, ta.user_id ASC",
      )
      .all(projectId) as unknown as { task_id: string; user_id: string }[];
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const existing = map.get(row.task_id);
      if (existing) {
        if (!existing.includes(row.user_id)) {
          existing.push(row.user_id);
        }
      } else {
        map.set(row.task_id, [row.user_id]);
      }
    }
    return map;
  }

  private loadTagsMap(projectId: string): Map<string, string[]> {
    const rows = this.db
      .prepare(
        "SELECT tt.task_id, tt.tag_id FROM task_tags tt " +
          "JOIN tasks t ON t.id = tt.task_id WHERE t.project_id = ? " +
          "ORDER BY tt.created_at ASC, tt.tag_id ASC",
      )
      .all(projectId) as unknown as { task_id: string; tag_id: string }[];
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const existing = map.get(row.task_id);
      if (existing) {
        if (!existing.includes(row.tag_id)) {
          existing.push(row.tag_id);
        }
      } else {
        map.set(row.task_id, [row.tag_id]);
      }
    }
    return map;
  }

  private collectVisibleRows(userId: string, projectIds: readonly string[]): CollectedTaskRows {
    const rows: TaskRow[] = [];
    const assignees = new Map<string, string[]>();
    const tags = new Map<string, string[]>();
    const seenProjects = new Set<string>();
    for (const projectId of projectIds) {
      if (seenProjects.has(projectId)) {
        continue;
      }
      seenProjects.add(projectId);
      const project = this.getProjectRow(projectId);
      if (!project) {
        continue;
      }
      const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
      if (!permissions || !permissions.canView()) {
        continue;
      }
      const projectRows = this.db
        .prepare(
          `${TASK_SELECT}WHERE t.project_id = ? ORDER BY t.position ASC, t.created_at ASC, t.id ASC`,
        )
        .all(projectId) as unknown as TaskRow[];
      const projectAssignees = this.loadAssigneesMap(projectId);
      const projectTags = this.loadTagsMap(projectId);
      for (const row of projectRows) {
        const assigned =
          row.responsible_user_id === userId ||
          (projectAssignees.get(row.id)?.includes(userId) ?? false);
        if (!permissions.can("view_project", assigned)) {
          continue;
        }
        rows.push(row);
        assignees.set(row.id, projectAssignees.get(row.id) ?? []);
        tags.set(row.id, projectTags.get(row.id) ?? []);
      }
    }
    return { rows, assignees, tags };
  }

  private matchesTaskFilters(
    row: TaskRow,
    filters: ViewFiltersDto,
    assignees: Map<string, string[]>,
    tags: Map<string, string[]>,
  ): boolean {
    if (
      filters.projectIds !== undefined &&
      filters.projectIds.length > 0 &&
      !filters.projectIds.includes(row.project_id)
    ) {
      return false;
    }
    if (
      filters.statusIds !== undefined &&
      (row.column_id === null || !filters.statusIds.includes(row.column_id))
    ) {
      return false;
    }
    if (
      filters.priorities !== undefined &&
      !filters.priorities.includes(row.priority as TaskPriority)
    ) {
      return false;
    }
    const taskAssignees = assignees.get(row.id) ?? [];
    if (
      filters.assigneeIds !== undefined &&
      !filters.assigneeIds.some(
        (assigneeId) =>
          row.responsible_user_id === assigneeId || taskAssignees.includes(assigneeId),
      )
    ) {
      return false;
    }
    if (filters.responsibleIds !== undefined) {
      const matchesResponsible = filters.responsibleIds.some((responsibleId) =>
        responsibleId === "none"
          ? row.responsible_user_id === null
          : row.responsible_user_id === responsibleId,
      );
      if (!matchesResponsible) {
        return false;
      }
    }
    if (filters.tagIds !== undefined) {
      const taskTags = tags.get(row.id) ?? [];
      if (!filters.tagIds.some((tagId) => taskTags.includes(tagId))) {
        return false;
      }
    }
    if (filters.fieldFilters !== undefined) {
      for (const [fieldId, tokens] of Object.entries(filters.fieldFilters)) {
        const valueRow = this.db
          .prepare(
            "SELECT v.value FROM task_field_values v " +
              "JOIN sticker_definitions f ON f.id = v.field_id AND f.workspace_id = v.workspace_id " +
              "WHERE v.task_id = ? AND v.field_id = ? AND f.archived_at IS NULL",
          )
          .get(row.id, fieldId) as { value: string } | undefined;
        let fieldValue: unknown = null;
        if (valueRow) {
          try {
            fieldValue = JSON.parse(valueRow.value) as unknown;
          } catch {
            fieldValue = null;
          }
        }
        if (!matchesFieldFilterValue(fieldValue, tokens)) {
          return false;
        }
      }
    }
    if (filters.rootOnly === true && row.parent_id !== null) {
      return false;
    }
    if (filters.parentId !== undefined && row.parent_id !== filters.parentId) {
      return false;
    }
    if (filters.placeId !== undefined && row.place_id !== filters.placeId) {
      return false;
    }
    const archived = filters.archived ?? "active";
    if (archived === "active" && row.archived_at !== null) {
      return false;
    }
    if (archived === "archived" && row.archived_at === null) {
      return false;
    }
    if (filters.dueFrom !== undefined) {
      if (row.due_date === null || row.due_date.slice(0, 10) < filters.dueFrom) {
        return false;
      }
    }
    if (filters.dueTo !== undefined) {
      if (row.due_date === null || row.due_date.slice(0, 10) > filters.dueTo) {
        return false;
      }
    }
    if (filters.search !== undefined) {
      const needle = filters.search.toLowerCase();
      if (
        !row.title.toLowerCase().includes(needle) &&
        !row.description.toLowerCase().includes(needle)
      ) {
        return false;
      }
    }
    return true;
  }

  private sortTaskRows(rows: readonly TaskRow[], sort: readonly ViewSortDto[]): TaskRow[] {
    const priorityRank = (priority: string): number => {
      switch (priority) {
        case "urgent":
          return 4;
        case "high":
          return 3;
        case "medium":
          return 2;
        case "low":
          return 1;
        default:
          return 0;
      }
    };
    const compareText = (left: string, right: string): number =>
      left < right ? -1 : left > right ? 1 : 0;
    const compareRows = (left: TaskRow, right: TaskRow): number => {
      for (const spec of sort) {
        let comparison = 0;
        switch (spec.field) {
          case "position": {
            comparison = Number(left.position) - Number(right.position);
            break;
          }
          case "createdAt": {
            comparison = compareText(left.created_at, right.created_at);
            break;
          }
          case "updatedAt": {
            comparison = compareText(left.updated_at, right.updated_at);
            break;
          }
          case "dueDate": {
            if (left.due_date === null && right.due_date === null) {
              comparison = 0;
            } else if (left.due_date === null) {
              comparison = 1;
            } else if (right.due_date === null) {
              comparison = -1;
            } else {
              comparison = compareText(left.due_date, right.due_date);
              if (spec.direction === "desc") {
                comparison = -comparison;
              }
            }
            if (comparison !== 0) {
              return comparison;
            }
            continue;
          }
          case "priority": {
            comparison = priorityRank(left.priority) - priorityRank(right.priority);
            break;
          }
          case "archivedAt": {
            if (left.archived_at === null && right.archived_at === null) {
              comparison = 0;
            } else if (left.archived_at === null) {
              comparison = 1;
            } else if (right.archived_at === null) {
              comparison = -1;
            } else {
              comparison = compareText(left.archived_at, right.archived_at);
              if (spec.direction === "desc") {
                comparison = -comparison;
              }
            }
            if (comparison !== 0) {
              return comparison;
            }
            continue;
          }
          case "title": {
            comparison = compareText(left.title.toLowerCase(), right.title.toLowerCase());
            break;
          }
        }
        if (comparison !== 0) {
          return spec.direction === "desc" ? -comparison : comparison;
        }
      }
      const positionComparison = Number(left.position) - Number(right.position);
      if (positionComparison !== 0) {
        return positionComparison;
      }
      const createdComparison = compareText(left.created_at, right.created_at);
      if (createdComparison !== 0) {
        return createdComparison;
      }
      const projectComparison = compareText(left.project_id, right.project_id);
      if (projectComparison !== 0) {
        return projectComparison;
      }
      return compareText(left.id, right.id);
    };
    return [...rows].sort(compareRows);
  }

  listColumns(userId: string, projectId: string): ColumnDto[] {
    this.requireProjectAccess(userId, projectId);
    const columns = this.ensureDefaultColumns(projectId);
    const doneColumnId = this.findDoneColumn(projectId)?.id ?? null;
    return columns.map((column) => toColumnDto(column, doneColumnId));
  }

  listColumnsReadOnly(userId: string, projectId: string): ColumnDto[] {
    this.requireProjectAccess(userId, projectId);
    const columns = this.loadColumnRows(projectId);
    const doneColumnId = this.findDoneColumn(projectId)?.id ?? null;
    return columns.map((column) => toColumnDto(column, doneColumnId));
  }

  createColumn(userId: string, projectId: string, input: CreateColumnInput): ColumnDto {
    const { project } = this.requireBoardManager(userId, projectId);
    const name = unwrap(validateColumnName(input.name));
    const color = unwrap(validateColumnColor(input.color));
    const position =
      input.position === undefined ? undefined : unwrap(validatePosition(input.position));
    const isDoneColumn =
      input.isDoneColumn === undefined ? false : unwrap(validateBoolean(input.isDoneColumn));
    const hidden = input.hidden === undefined ? false : unwrap(validateBoolean(input.hidden));
    this.ensureDefaultColumns(projectId);

    const result = this.transaction(() => {
      const columnId = randomUUID();
      const createdAt = this.nowIso();
      const resolvedPosition = position ?? this.nextColumnPosition(projectId);
      if (isDoneColumn) {
        this.db
          .prepare(
            "UPDATE columns SET is_done_column = 0, updated_at = ? " +
              "WHERE project_id = ? AND is_done_column = 1",
          )
          .run(createdAt, projectId);
        this.db
          .prepare("UPDATE projects SET board_done_column_id = ?, updated_at = ? WHERE id = ?")
          .run(columnId, createdAt, projectId);
      }
      this.db
        .prepare(
          "INSERT INTO columns (id, workspace_id, project_id, name, color, position, " +
            "is_done_column, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          columnId,
          project.workspace_id,
          projectId,
          name,
          color,
          resolvedPosition,
          isDoneColumn ? 1 : 0,
          hidden ? 1 : 0,
          createdAt,
          createdAt,
        );
      const row = this.getColumnRow(projectId, columnId);
      if (!row) {
        throw new TaskError("column_not_found", 404);
      }
      const doneColumnId = this.findDoneColumn(projectId)?.id ?? null;
      return toColumnDto(row, doneColumnId);
    });
    this.syncSnapshot(`project:${projectId}`);
    return result;
  }

  updateColumn(
    userId: string,
    projectId: string,
    columnId: string,
    input: UpdateColumnInput,
  ): ColumnDto {
    this.requireBoardManager(userId, projectId);
    let nextName: string | undefined;
    let nextColor: string | null | undefined;
    let nextPosition: number | undefined;
    let nextIsDone: boolean | undefined;
    let nextHidden: boolean | undefined;
    if (input.name !== undefined) {
      nextName = unwrap(validateColumnName(input.name));
    }
    if (input.color !== undefined) {
      nextColor = unwrap(validateColumnColor(input.color));
    }
    if (input.position !== undefined) {
      nextPosition = unwrap(validatePosition(input.position));
    }
    if (input.isDoneColumn !== undefined) {
      nextIsDone = unwrap(validateBoolean(input.isDoneColumn));
    }
    if (input.hidden !== undefined) {
      nextHidden = unwrap(validateBoolean(input.hidden));
    }
    this.ensureDefaultColumns(projectId);

    const result = this.transaction(() => {
      const currentProject = this.getProjectRow(projectId);
      if (!currentProject) {
        throw new TaskError("project_not_found", 404);
      }
      const current = this.getColumnRow(projectId, columnId);
      if (!current) {
        throw new TaskError("column_not_found", 404);
      }
      const activeDoneColumnId = this.resolveDoneColumn(currentProject)?.id ?? null;
      const currentIsDone = activeDoneColumnId === columnId;
      const currentDbIsDone = Number(current.is_done_column) === 1;
      const currentHidden = Number(current.hidden) === 1;
      const name = nextName ?? current.name;
      const color = nextColor === undefined ? current.color : nextColor;
      const position = nextPosition ?? Number(current.position);
      const isDoneColumn = nextIsDone ?? currentIsDone;
      const hidden = nextHidden ?? currentHidden;
      const now = this.nowIso();
      if (
        name === current.name &&
        color === current.color &&
        position === Number(current.position) &&
        hidden === currentHidden &&
        (nextIsDone === undefined ||
          (isDoneColumn === currentIsDone && isDoneColumn === currentDbIsDone))
      ) {
        return toColumnDto(current, activeDoneColumnId);
      }
      let nextDbIsDone = currentDbIsDone;
      if (nextIsDone !== undefined) {
        nextDbIsDone = isDoneColumn;
        if (isDoneColumn) {
          this.db
            .prepare(
              "UPDATE columns SET is_done_column = 0, updated_at = ? " +
                "WHERE project_id = ? AND id != ? AND is_done_column = 1",
            )
            .run(now, projectId, columnId);
          if (currentProject.board_done_column_id !== columnId) {
            this.db
              .prepare("UPDATE projects SET board_done_column_id = ?, updated_at = ? WHERE id = ?")
              .run(columnId, now, projectId);
          }
        } else {
          if (currentIsDone) {
            this.db
              .prepare(
                "UPDATE columns SET is_done_column = 0, updated_at = ? " +
                  "WHERE project_id = ? AND id != ? AND is_done_column = 1",
              )
              .run(now, projectId, columnId);
          }
          if (currentProject.board_done_column_id === columnId) {
            this.db
              .prepare(
                "UPDATE projects SET board_done_column_id = NULL, updated_at = ? WHERE id = ?",
              )
              .run(now, projectId);
          }
        }
      }
      this.db
        .prepare(
          "UPDATE columns SET name = ?, color = ?, position = ?, is_done_column = ?, " +
            "hidden = ?, updated_at = ? WHERE project_id = ? AND id = ?",
        )
        .run(name, color, position, nextDbIsDone ? 1 : 0, hidden ? 1 : 0, now, projectId, columnId);
      const nextDoneColumnId = this.findDoneColumn(projectId)?.id ?? null;
      return toColumnDto(this.assertColumn(projectId, columnId), nextDoneColumnId);
    });
    this.syncSnapshot(`project:${projectId}`);
    return result;
  }

  reorderColumns(userId: string, projectId: string, input: ReorderColumnsInput): ColumnDto[] {
    this.requireBoardManager(userId, projectId);
    const columnIds = unwrap(validateIdList(input.columnIds));
    this.ensureDefaultColumns(projectId);

    const result = this.transaction(() => {
      const existing = this.loadColumnRows(projectId);
      const byId = new Map(existing.map((column) => [column.id, column]));
      const ordered: string[] = [];
      for (const columnId of columnIds) {
        if (!byId.has(columnId)) {
          throw new TaskError("column_not_found", 404);
        }
        ordered.push(columnId);
      }
      for (const column of existing) {
        if (!ordered.includes(column.id)) {
          ordered.push(column.id);
        }
      }
      const now = this.nowIso();
      ordered.forEach((columnId, index) => {
        this.db
          .prepare(
            "UPDATE columns SET position = ?, updated_at = ? WHERE project_id = ? AND id = ?",
          )
          .run(index, now, projectId, columnId);
      });
      const doneColumnId = this.findDoneColumn(projectId)?.id ?? null;
      return this.loadColumnRows(projectId).map((column) => toColumnDto(column, doneColumnId));
    });
    this.syncSnapshot(`project:${projectId}`);
    return result;
  }

  deleteColumn(
    userId: string,
    projectId: string,
    columnId: string,
    input: DeleteColumnInput = {},
  ): void {
    this.requireBoardManager(userId, projectId);
    const moveToRaw = aliasValue(input.moveTo, input.moveToColumnId);
    const moveTo =
      moveToRaw === undefined || moveToRaw === null ? null : parseRequiredId(moveToRaw);
    this.ensureDefaultColumns(projectId);

    const movedTaskIds = this.transaction(() => {
      const { project, permissions } = this.requireBoardManager(userId, projectId);
      const column = this.getColumnRow(projectId, columnId);
      if (!column) {
        throw new TaskError("column_not_found", 404);
      }
      const others = this.loadColumnRows(projectId).filter((item) => item.id !== columnId);
      let destination: ColumnRow | undefined;
      if (moveTo !== null) {
        if (moveTo === columnId) {
          invalidInput();
        }
        destination = others.find((item) => item.id === moveTo);
        if (!destination) {
          throw new TaskError("column_not_found", 404);
        }
      } else {
        destination = others[0];
      }
      const movedTasks = this.db
        .prepare(`${TASK_SELECT}WHERE t.project_id = ? AND t.column_id = ? ORDER BY t.id ASC`)
        .all(projectId, columnId) as unknown as TaskRow[];
      for (const task of movedTasks) {
        if (!permissions.can("edit_tasks", this.taskIsAssigned(task, userId))) {
          throw new TaskError("forbidden", 403);
        }
      }
      if (!destination && movedTasks.length > 0) {
        throw new TaskError("column_in_use", 409);
      }
      const now = this.nowIso();
      if (destination) {
        this.db
          .prepare(
            "UPDATE tasks SET column_id = ?, updated_at = ? " +
              "WHERE project_id = ? AND column_id = ?",
          )
          .run(destination.id, now, projectId, columnId);
        for (const task of movedTasks) {
          this.recordActivity({
            workspaceId: project.workspace_id,
            projectId,
            taskId: task.id,
            actorId: userId,
            type: "task_updated",
            changes: { status: { from: columnId, to: destination.id } },
          });
        }
      }
      this.db
        .prepare("DELETE FROM columns WHERE project_id = ? AND id = ?")
        .run(projectId, columnId);
      if (project.board_done_column_id === columnId) {
        this.db
          .prepare("UPDATE projects SET board_done_column_id = NULL, updated_at = ? WHERE id = ?")
          .run(now, projectId);
      }
      return movedTasks.map((task) => task.id);
    });
    this.syncSnapshot(`project:${projectId}`);
    for (const taskId of movedTaskIds) {
      this.syncSnapshot(`task:${taskId}`);
    }
  }

  listTags(userId: string, workspaceId: string): TagDto[] {
    this.requireWorkspaceMember(userId, workspaceId);
    const rows = this.db
      .prepare(`${TAG_SELECT}WHERE workspace_id = ? ORDER BY name COLLATE NOCASE ASC, id ASC`)
      .all(workspaceId) as unknown as TagRow[];
    return rows.map(toTagDto);
  }

  createTag(userId: string, workspaceId: string, input: CreateTagInput): TagDto {
    const member = this.requireWorkspaceMember(userId, workspaceId);
    if (member.role === "guest") {
      throw new TaskError("forbidden", 403);
    }
    const name = unwrap(validateTagName(input.name));
    const color = unwrap(validateTagColor(input.color));
    return this.transaction(() => {
      const conflict = this.db
        .prepare("SELECT id FROM tags WHERE workspace_id = ? AND name = ?")
        .get(workspaceId, name);
      if (conflict) {
        throw new TaskError("tag_name_taken", 409);
      }
      const tagId = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO tags (id, workspace_id, name, color, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(tagId, workspaceId, name, color, now, now);
      const row = this.getTagRow(workspaceId, tagId);
      if (!row) {
        throw new TaskError("tag_not_found", 404);
      }
      return toTagDto(row);
    });
  }

  updateTag(userId: string, workspaceId: string, tagId: string, input: UpdateTagInput): TagDto {
    const member = this.requireWorkspaceMember(userId, workspaceId);
    if (member.role === "guest") {
      throw new TaskError("forbidden", 403);
    }
    const nextName = input.name === undefined ? undefined : unwrap(validateTagName(input.name));
    const nextColor = input.color === undefined ? undefined : unwrap(validateTagColor(input.color));
    return this.transaction(() => {
      const current = this.getTagRow(workspaceId, tagId);
      if (!current) {
        throw new TaskError("tag_not_found", 404);
      }
      const name = nextName ?? current.name;
      const color = nextColor === undefined ? current.color : nextColor;
      if (name === current.name && color === current.color) {
        return toTagDto(current);
      }
      if (name !== current.name) {
        const conflict = this.db
          .prepare("SELECT id FROM tags WHERE workspace_id = ? AND name = ? AND id != ?")
          .get(workspaceId, name, tagId);
        if (conflict) {
          throw new TaskError("tag_name_taken", 409);
        }
      }
      this.db
        .prepare(
          "UPDATE tags SET name = ?, color = ?, updated_at = ? WHERE workspace_id = ? AND id = ?",
        )
        .run(name, color, this.nowIso(), workspaceId, tagId);
      return toTagDto(this.getTagRow(workspaceId, tagId) ?? current);
    });
  }

  deleteTag(userId: string, workspaceId: string, tagId: string): void {
    const member = this.requireWorkspaceMember(userId, workspaceId);
    if (member.role !== "owner" && member.role !== "admin") {
      throw new TaskError("forbidden", 403);
    }
    const affectedTaskIds = this.transaction(() => {
      const current = this.getTagRow(workspaceId, tagId);
      if (!current) {
        throw new TaskError("tag_not_found", 404);
      }
      const linkedRows = this.db
        .prepare("SELECT task_id FROM task_tags WHERE tag_id = ? ORDER BY task_id ASC")
        .all(tagId) as unknown as { task_id: string }[];
      const updates: {
        taskId: string;
        workspaceId: string;
        projectId: string;
        from: string[];
        to: string[];
      }[] = [];
      for (const row of linkedRows) {
        const { project } = this.requireTaskEdit(userId, row.task_id);
        const currentTags = this.loadTaskTags(row.task_id).map((tag) => tag.id);
        const nextTags = currentTags.filter((id) => id !== tagId);
        updates.push({
          taskId: row.task_id,
          workspaceId: project.workspace_id,
          projectId: project.id,
          from: currentTags,
          to: nextTags,
        });
      }
      this.db.prepare("DELETE FROM tags WHERE workspace_id = ? AND id = ?").run(workspaceId, tagId);
      if (updates.length > 0) {
        const now = this.nowIso();
        const updateTaskStmt = this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?");
        for (const update of updates) {
          updateTaskStmt.run(now, update.taskId);
          this.recordActivity({
            workspaceId: update.workspaceId,
            projectId: update.projectId,
            taskId: update.taskId,
            actorId: userId,
            type: "task_updated",
            changes: { tags: { from: update.from, to: update.to } },
          });
        }
      }
      return updates.map((update) => update.taskId);
    });
    for (const taskId of affectedTaskIds) {
      this.syncSnapshot(`task:${taskId}`);
    }
  }

  listTasks(
    userId: string,
    projectId: string,
    filters: TaskListFilterInput = {},
  ): TaskListResponse {
    this.requireProjectAccess(userId, projectId);
    this.ensureDefaultColumns(projectId);
    return this.listTasksInternal(userId, projectId, filters);
  }

  listTasksReadOnly(
    userId: string,
    projectId: string,
    filters: TaskListFilterInput = {},
  ): TaskListResponse {
    this.requireProjectAccess(userId, projectId);
    return this.listTasksInternal(userId, projectId, filters);
  }

  private listTasksInternal(
    userId: string,
    projectId: string,
    filters: TaskListFilterInput = {},
  ): TaskListResponse {
    const query = this.parseTaskQuery(filters);
    if (!this.parentFilterIsVisible(userId, query.filters)) {
      return { tasks: [], total: 0, limit: query.limit, offset: query.offset };
    }
    const collected = this.collectVisibleRows(userId, [projectId]);
    const filtered = collected.rows.filter((row) =>
      this.matchesTaskFilters(row, query.filters, collected.assignees, collected.tags),
    );
    const sorted = this.sortTaskRows(filtered, query.sort);
    const total = sorted.length;
    const page = sorted.slice(query.offset, query.offset + query.limit);
    return {
      tasks: page.map((row) => this.toTaskDto(userId, row)),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  listAllTasks(userId: string, projectId: string, filters: TaskListFilterInput = {}): TaskDto[] {
    this.requireProjectAccess(userId, projectId);
    this.ensureDefaultColumns(projectId);
    const query = this.parseTaskQuery(filters);
    if (!this.parentFilterIsVisible(userId, query.filters)) {
      return [];
    }
    const collected = this.collectVisibleRows(userId, [projectId]);
    const filtered = collected.rows.filter((row) =>
      this.matchesTaskFilters(row, query.filters, collected.assignees, collected.tags),
    );
    return this.sortTaskRows(filtered, query.sort).map((row) => this.toTaskDto(userId, row));
  }

  listTasksInProjects(
    userId: string,
    projectIds: readonly string[],
    filters: TaskListFilterInput = {},
    options: { readonly assignedToUserId?: string } = {},
  ): TaskListResponse {
    const query = this.parseTaskQuery(filters);
    if (!this.parentFilterIsVisible(userId, query.filters)) {
      return { tasks: [], total: 0, limit: query.limit, offset: query.offset };
    }
    const collected = this.collectVisibleRows(userId, projectIds);
    const assignedToUserId = options.assignedToUserId;
    const baseRows =
      assignedToUserId === undefined
        ? collected.rows
        : collected.rows.filter((row) => {
            if (row.responsible_user_id === assignedToUserId) {
              return true;
            }
            return collected.assignees.get(row.id)?.includes(assignedToUserId) ?? false;
          });
    const filtered = baseRows.filter((row) =>
      this.matchesTaskFilters(row, query.filters, collected.assignees, collected.tags),
    );
    const sorted = this.sortTaskRows(filtered, query.sort);
    const total = sorted.length;
    const page = sorted.slice(query.offset, query.offset + query.limit);
    return {
      tasks: page.map((row) => this.toTaskDto(userId, row)),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  listTasksByPlace(
    userId: string,
    placeId: string,
    options: { readonly limit: number; readonly offset: number },
  ): TaskListResponse {
    const rows = this.db
      .prepare(
        `${TASK_SELECT}JOIN projects p ON p.id = t.project_id ` +
          "WHERE t.place_id = ? AND t.archived_at IS NULL AND p.archived_at IS NULL " +
          "ORDER BY t.created_at ASC, t.id ASC",
      )
      .all(placeId) as unknown as TaskRow[];
    const visible = rows.filter((row) => this.taskVisibleToUser(userId, row));
    const total = visible.length;
    const page = visible.slice(options.offset, options.offset + options.limit);
    return {
      tasks: page.map((row) => this.toTaskDto(userId, row)),
      total,
      limit: options.limit,
      offset: options.offset,
    };
  }

  private getMirrorGroupRows(taskRow: TaskRow): TaskRow[] {
    let root = taskRow;
    if (taskRow.mirror_of_task_id !== null) {
      root = this.getTaskRow(taskRow.mirror_of_task_id) ?? taskRow;
    }
    if (root.mirror_of_task_id !== null) {
      const nextRoot = this.getTaskRow(root.mirror_of_task_id);
      if (nextRoot) {
        root = nextRoot;
      }
    }
    const mirrors = this.db
      .prepare(`${TASK_SELECT}WHERE t.mirror_of_task_id = ? ORDER BY t.created_at ASC, t.id ASC`)
      .all(root.id) as unknown as TaskRow[];
    const seen = new Set<string>();
    const group: TaskRow[] = [];
    for (const row of [root, ...mirrors]) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        group.push(row);
      }
    }
    if (!seen.has(taskRow.id)) {
      group.push(taskRow);
    }
    return group;
  }

  private assertMirrorGroupEditable(userId: string, rows: readonly TaskRow[]): void {
    if (rows.length === 0) {
      return;
    }
    this.assertMirrorPeersEditable(userId, rows[0]!.workspace_id, rows);
  }

  private assertMirrorPeersEditable(
    userId: string,
    workspaceId: string,
    rows: readonly TaskRow[],
  ): void {
    for (const row of rows) {
      if (row.workspace_id !== workspaceId) {
        throw new TaskError("mirror_cross_workspace", 400);
      }
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: row.project_id,
        userId,
      });
      const isAssigned = this.taskIsAssigned(row, userId);
      if (
        !permissions ||
        !permissions.can("view_project", isAssigned) ||
        !permissions.can("edit_tasks", isAssigned)
      ) {
        throw new TaskError("forbidden", 403);
      }
    }
  }

  private syncMirrorContent(
    userId: string,
    sourceRow: TaskRow,
    patch: MirrorContentPatch,
    options?: {
      readonly origin?: MutationOrigin;
      readonly assertTargetScope?: AssertTargetScope;
      readonly removedAssignedUsers?: { taskId: string; userId: string }[];
    },
  ): string[] {
    const group = this.getMirrorGroupRows(sourceRow);
    if (group.length <= 1) {
      return [];
    }
    this.assertMirrorGroupEditable(userId, group);
    for (const row of group) {
      options?.assertTargetScope?.({
        workspaceId: row.workspace_id,
        projectId: row.project_id,
        reason: "task",
      });
    }
    const origin = options?.origin;
    const peers = group.filter((row) => row.id !== sourceRow.id);
    return applyMirrorContentPatch({
      db: this.db,
      peers,
      source: sourceRow,
      patch,
      validateFieldValues: (taskId, entries) =>
        this.automations.assertRequiredFieldsNotCleared(taskId, entries, false),
      timestamp: this.nowIso(),
      assigneeOrigin: origin?.source === "mcp" ? "mcp" : "user",
      filterAssigneesByWorkspace: false,
      filterTagsByWorkspace: false,
      removedAssignedUsers: options?.removedAssignedUsers,
      recordActivity: (peer, changes) => {
        this.recordActivity({
          workspaceId: peer.workspace_id,
          projectId: peer.project_id,
          taskId: peer.id,
          actorId: userId,
          type: "task_updated",
          changes,
          origin,
        });
      },
    });
  }

  createTask(
    userId: string,
    projectId: string,
    input: CreateTaskInput,
    options?: TaskMutationOptions,
  ): TaskDto {
    const title = unwrap(validateTaskTitle(input.title));
    const description = unwrap(validateTaskDescription(input.description));
    const statusInput = aliasValue(input.status, input.columnId);
    const statusId = statusInput === undefined ? null : parseRequiredId(statusInput);
    const priority =
      input.priority === undefined ? "none" : unwrap(validateTaskPriority(input.priority));
    const color = input.color === undefined ? null : unwrap(validateTaskColor(input.color));
    const pinned = input.pinned === undefined ? false : unwrap(validateTaskPinned(input.pinned));
    const dueDate = unwrap(validateDueDate(input.dueDate));
    const dueTime = unwrap(validateDueTime(input.dueTime));
    if (dueTime !== null && dueDate === null) {
      invalidInput();
    }
    const positionInput =
      input.position === undefined ? undefined : unwrap(validatePosition(input.position));
    const rawAssignees = aliasValue(input.assignees, input.assigneeIds);
    const explicitAssignees =
      rawAssignees === undefined ? undefined : unwrap(validateIdList(rawAssignees));
    const rawResponsible = aliasValue(input.responsible, input.responsibleUserId);
    const responsible = rawResponsible === undefined ? null : parseNullableId(rawResponsible);
    const rawParent = input.parentId;
    const parentId = rawParent === undefined ? null : parseNullableId(rawParent);
    const placeId = input.placeId === undefined ? null : unwrap(validateTaskPlaceId(input.placeId));
    const address = input.address === undefined ? null : unwrap(validateTaskAddress(input.address));
    const coordinates = unwrap(validateTaskCoordinates(input.latitude, input.longitude));
    const latitude = coordinates.latitude;
    const longitude = coordinates.longitude;
    const rawTags = aliasValue(input.tags, input.tagIds);
    const tagIds = rawTags === undefined ? [] : unwrap(validateIdList(rawTags));
    const originSource: "user" | "mcp" = options?.origin?.source === "mcp" ? "mcp" : "user";

    let automationResult: AutomationExecutionResult | undefined;
    const result = this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { project: reloadedProject, permissions } = this.requireProjectAccess(
        userId,
        projectId,
      );
      options?.assertTargetScope?.({
        workspaceId: reloadedProject.workspace_id,
        projectId: reloadedProject.id,
        reason: "task",
      });
      const fieldValueInput =
        input.fieldValues === undefined
          ? {}
          : this.automations.normalizeFieldValuesForProject(projectId, input.fieldValues);
      const assignees = explicitAssignees === undefined ? [userId] : [...explicitAssignees];
      const isOwnOnlyCreator =
        permissions.can("edit_tasks", true) && !permissions.can("view_project", false);
      const ownOnlySelfAdded =
        isOwnOnlyCreator && responsible !== userId && !assignees.includes(userId);
      if (ownOnlySelfAdded) {
        assignees.unshift(userId);
      }
      const isAssigned = responsible === userId || assignees.includes(userId);
      if (!permissions.can("edit_tasks", isAssigned)) {
        throw new TaskError("forbidden", 403);
      }
      const columns = this.ensureDefaultColumns(projectId);
      const column = statusId ? this.assertColumn(projectId, statusId) : columns[0];
      if (!column) {
        throw new TaskError("column_not_found", 404);
      }
      if (parentId !== null) {
        this.assertParentAccess(parentId, projectId, permissions, userId);
        this.assertParentChain(randomUUID(), parentId, projectId);
      }
      this.assertWorkspaceUsers(reloadedProject.workspace_id, assignees);
      if (responsible !== null) {
        this.assertWorkspaceUsers(reloadedProject.workspace_id, [responsible]);
      }
      this.assertWorkspaceTags(reloadedProject.workspace_id, tagIds);
      if (placeId !== null) {
        this.assertWorkspacePlace(reloadedProject.workspace_id, placeId);
      }
      const taskId = randomUUID();
      const humanId = this.nextHumanId(reloadedProject);
      const position = positionInput ?? this.nextTaskPosition(projectId, column.id);
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
            "column_id, priority, color, pinned, due_date, due_time, completed_at, archived_at, " +
            "created_by, responsible_user_id, parent_id, mirror_of_task_id, place_id, address, " +
            "latitude, longitude, position, due_email_origin, responsible_origin, created_at, " +
            "updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, " +
            "?, ?, ?)",
        )
        .run(
          taskId,
          reloadedProject.workspace_id,
          projectId,
          humanId,
          title,
          description,
          column.id,
          priority,
          color,
          pinned ? 1 : 0,
          dueDate,
          dueTime,
          userId,
          responsible,
          parentId,
          placeId,
          address,
          latitude,
          longitude,
          position,
          originSource,
          originSource,
          now,
          now,
        );
      this.syncTaskAssignees(taskId, assignees, originSource);
      this.syncTaskTags(taskId, tagIds);
      const onCreate = this.automations.runOnCreate({
        taskId,
        actorId: userId,
        explicitAssigneeIds: explicitAssignees,
        preserveAssigneeIds: isOwnOnlyCreator ? [userId] : [],
        fieldValues: fieldValueInput,
        recordActivity: false,
        origin: options?.origin,
        assertTargetScope: options?.assertTargetScope,
      });
      automationResult = onCreate;
      this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, taskId);
      const createdChanges: ActivityChanges = {
        humanId: { from: null, to: humanId },
        title: { from: null, to: title },
        description: { from: null, to: description },
        status: { from: null, to: column.id },
        priority: { from: null, to: priority },
        color: { from: null, to: color },
        pinned: { from: false, to: pinned },
        dueDate: { from: null, to: dueDate },
        dueTime: { from: null, to: dueTime },
        assignees: { from: [], to: onCreate.finalAssigneeIds },
        responsible: { from: null, to: responsible },
        parentId: { from: null, to: parentId },
        placeId: { from: null, to: placeId },
        address: { from: null, to: address },
        latitude: { from: null, to: latitude },
        longitude: { from: null, to: longitude },
        tags: { from: [], to: tagIds },
      };
      if (Object.keys(onCreate.fieldValues).length > 0) {
        createdChanges.fieldValues = { from: {}, to: onCreate.fieldValues };
      }
      this.recordActivity({
        workspaceId: reloadedProject.workspace_id,
        projectId,
        taskId,
        actorId: userId,
        type: "task_created",
        changes: createdChanges,
        origin: options?.origin,
      });
      const assignedUserIds = new Set<string>(onCreate.finalAssigneeIds);
      if (responsible !== null) {
        assignedUserIds.add(responsible);
      }
      this.notifications.notifyTaskAssignment({
        taskId,
        actorId: userId,
        recipientUserIds: [...assignedUserIds],
        occurrence: "create",
      });
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      this.syncAutomationSnapshots(onCreate);
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
    this.revokeAutomationAccess(automationResult);
    return result;
  }

  getTask(userId: string, taskId: string): TaskDto {
    return this.toTaskDto(userId, this.requireTaskContext(userId, taskId).task);
  }

  updateTask(
    userId: string,
    taskId: string,
    input: UpdateTaskInput,
    options?: TaskMutationOptions,
  ): TaskDto {
    const idempotencyKey = parseIdempotencyKey(options?.idempotencyKey);
    const originSource: "user" | "mcp" = options?.origin?.source === "mcp" ? "mcp" : "user";
    const removedAssignedUserIds: string[] = [];
    const removedMirrorUsers: { taskId: string; userId: string }[] = [];
    let mirrorPeerIds: string[] = [];
    let automationResult: AutomationExecutionResult | undefined;
    const result = this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { task, project, permissions } = this.requireTaskEdit(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      if (
        idempotencyKey !== undefined &&
        this.hasTaskIdempotencyKey(project.workspace_id, taskId, "update", idempotencyKey)
      ) {
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      const previousAssignedUsers = this.collectAssignedUsers(taskId, task.responsible_user_id);
      const changes: ActivityChanges = {};
      let nextTitle = task.title;
      let nextDescription = task.description;
      let nextColumnId = task.column_id;
      let nextPriority = task.priority;
      let nextColor = task.color;
      let nextPinned = Number(task.pinned) === 1;
      let nextDueDate = task.due_date;
      let nextDueTime = task.due_time;
      let nextResponsible = task.responsible_user_id;
      let nextParentId = task.parent_id;
      let nextPlaceId = task.place_id;
      let nextAddress = task.address;
      let nextLatitude = task.latitude === null ? null : Number(task.latitude);
      let nextLongitude = task.longitude === null ? null : Number(task.longitude);
      let nextPosition = Number(task.position);
      let nextArchivedAt = task.archived_at;
      let nextAssignees: string[] | undefined;
      let previousAssignees: string[] | undefined;
      let nextTags: string[] | undefined;
      let hasChanges = false;

      if (input.title !== undefined) {
        nextTitle = unwrap(validateTaskTitle(input.title));
        if (nextTitle !== task.title) {
          changes.title = { from: task.title, to: nextTitle };
          hasChanges = true;
        }
      }
      if (input.description !== undefined) {
        nextDescription = unwrap(validateTaskDescription(input.description));
        if (nextDescription !== task.description) {
          changes.description = { from: task.description, to: nextDescription };
          hasChanges = true;
        }
      }
      const statusInput = aliasValue(input.status, input.columnId);
      if (statusInput !== undefined) {
        const columnId = parseRequiredId(statusInput);
        const column = this.assertColumn(project.id, columnId);
        nextColumnId = column.id;
        if (nextColumnId !== task.column_id) {
          changes.status = { from: task.column_id, to: nextColumnId };
          hasChanges = true;
        }
      }
      if (input.priority !== undefined) {
        nextPriority = unwrap(validateTaskPriority(input.priority));
        if (nextPriority !== task.priority) {
          changes.priority = { from: task.priority, to: nextPriority };
          hasChanges = true;
        }
      }
      if (input.color !== undefined) {
        nextColor = unwrap(validateTaskColor(input.color));
        if (nextColor !== task.color) {
          changes.color = { from: task.color, to: nextColor };
          hasChanges = true;
        }
      }
      if (input.pinned !== undefined) {
        const pinned = unwrap(validateTaskPinned(input.pinned));
        if (pinned !== nextPinned) {
          changes.pinned = { from: nextPinned, to: pinned };
          nextPinned = pinned;
          hasChanges = true;
        }
      }
      if (input.dueDate !== undefined) {
        nextDueDate = unwrap(validateDueDate(input.dueDate));
        if (nextDueDate !== task.due_date) {
          changes.dueDate = { from: task.due_date, to: nextDueDate };
          hasChanges = true;
        }
      }
      if (input.dueTime !== undefined) {
        nextDueTime = unwrap(validateDueTime(input.dueTime));
        if (nextDueTime !== task.due_time) {
          changes.dueTime = { from: task.due_time, to: nextDueTime };
          hasChanges = true;
        }
      }
      if (
        input.dueDate !== undefined &&
        nextDueDate === null &&
        input.dueTime === undefined &&
        nextDueTime !== null
      ) {
        nextDueTime = null;
        if (nextDueTime !== task.due_time) {
          changes.dueTime = { from: task.due_time, to: null };
          hasChanges = true;
        }
      }
      if (nextDueTime !== null && nextDueDate === null) {
        invalidInput();
      }
      if (input.responsible !== undefined || input.responsibleUserId !== undefined) {
        const raw = aliasValue(input.responsible, input.responsibleUserId);
        const responsible = parseNullableId(raw);
        if (responsible !== null) {
          this.assertWorkspaceUsers(project.workspace_id, [responsible]);
        }
        nextResponsible = responsible;
        if (nextResponsible !== task.responsible_user_id) {
          changes.responsible = { from: task.responsible_user_id, to: nextResponsible };
          hasChanges = true;
        }
      }
      if (input.parentId !== undefined) {
        const parentId = parseNullableId(input.parentId);
        if (parentId !== null) {
          this.assertParentAccess(parentId, project.id, permissions, userId);
          this.assertParentChain(taskId, parentId, project.id);
        }
        nextParentId = parentId;
        if (nextParentId !== task.parent_id) {
          changes.parentId = { from: task.parent_id, to: nextParentId };
          hasChanges = true;
        }
      }
      if (input.placeId !== undefined) {
        const placeId = unwrap(validateTaskPlaceId(input.placeId));
        if (placeId !== null) {
          this.assertWorkspacePlace(project.workspace_id, placeId);
        }
        nextPlaceId = placeId;
        if (nextPlaceId !== task.place_id) {
          changes.placeId = { from: task.place_id, to: nextPlaceId };
          hasChanges = true;
        }
      }
      if (input.address !== undefined) {
        const address = unwrap(validateTaskAddress(input.address));
        if (address !== task.address) {
          changes.address = { from: task.address, to: address };
          nextAddress = address;
          hasChanges = true;
        }
      }
      if (input.latitude !== undefined || input.longitude !== undefined) {
        const rawLatitude = input.latitude === undefined ? nextLatitude : input.latitude;
        const rawLongitude = input.longitude === undefined ? nextLongitude : input.longitude;
        const coordinates = unwrap(validateTaskCoordinates(rawLatitude, rawLongitude));
        if (coordinates.latitude !== nextLatitude || coordinates.longitude !== nextLongitude) {
          if (coordinates.latitude !== nextLatitude) {
            changes.latitude = { from: nextLatitude, to: coordinates.latitude };
          }
          if (coordinates.longitude !== nextLongitude) {
            changes.longitude = { from: nextLongitude, to: coordinates.longitude };
          }
          nextLatitude = coordinates.latitude;
          nextLongitude = coordinates.longitude;
          hasChanges = true;
        }
      }
      if (input.position !== undefined) {
        nextPosition = unwrap(validatePosition(input.position));
        if (nextPosition !== Number(task.position)) {
          changes.position = { from: Number(task.position), to: nextPosition };
          hasChanges = true;
        }
      }
      if (input.archived !== undefined) {
        const archived = unwrap(validateBoolean(input.archived));
        nextArchivedAt = archived ? (task.archived_at ?? this.nowIso()) : null;
        if (nextArchivedAt !== task.archived_at) {
          changes.archivedAt = { from: task.archived_at, to: nextArchivedAt };
          hasChanges = true;
        }
      }
      const rawAssignees = aliasValue(input.assignees, input.assigneeIds);
      if (rawAssignees !== undefined) {
        nextAssignees = unwrap(validateIdList(rawAssignees));
        this.assertWorkspaceUsers(project.workspace_id, nextAssignees);
        const currentAssignees = this.loadTaskAssignees(taskId);
        previousAssignees = currentAssignees;
        if (!sameStringArray(currentAssignees, nextAssignees)) {
          changes.assignees = { from: currentAssignees, to: nextAssignees };
          hasChanges = true;
        }
      }
      const rawTags = aliasValue(input.tags, input.tagIds);
      if (rawTags !== undefined) {
        nextTags = unwrap(validateIdList(rawTags));
        this.assertWorkspaceTags(project.workspace_id, nextTags);
        const currentTags = this.loadTaskTags(taskId).map((tag) => tag.id);
        if (!sameStringArray(currentTags, nextTags)) {
          changes.tags = { from: currentTags, to: nextTags };
          hasChanges = true;
        }
      }
      const finalAssignees = nextAssignees ?? this.loadTaskAssignees(taskId);
      const finalIsAssigned = nextResponsible === userId || finalAssignees.includes(userId);
      if (!permissions.can("edit_tasks", finalIsAssigned)) {
        throw new TaskError("forbidden", 403);
      }
      if (!hasChanges) {
        if (idempotencyKey !== undefined) {
          this.recordTaskIdempotencyKey(
            project.workspace_id,
            taskId,
            "update",
            idempotencyKey,
            userId,
          );
        }
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      const now = this.nowIso();
      const updateDueOrigin =
        changes.dueDate !== undefined ||
        changes.dueTime !== undefined ||
        (changes.archivedAt !== undefined && nextArchivedAt === null);
      const updateResponsibleOrigin = changes.responsible !== undefined;
      const updateCols = [
        "title = ?",
        "description = ?",
        "column_id = ?",
        "priority = ?",
        "color = ?",
        "pinned = ?",
        "due_date = ?",
        "due_time = ?",
        "responsible_user_id = ?",
        "parent_id = ?",
        "place_id = ?",
        "address = ?",
        "latitude = ?",
        "longitude = ?",
        "position = ?",
        "archived_at = ?",
      ];
      const updateParams: (string | number | null)[] = [
        nextTitle,
        nextDescription,
        nextColumnId,
        nextPriority,
        nextColor,
        nextPinned ? 1 : 0,
        nextDueDate,
        nextDueTime,
        nextResponsible,
        nextParentId,
        nextPlaceId,
        nextAddress,
        nextLatitude,
        nextLongitude,
        nextPosition,
        nextArchivedAt,
      ];
      if (updateDueOrigin) {
        updateCols.push("due_email_origin = ?", "due_email_origin_known = 1");
        updateParams.push(originSource);
      }
      if (updateResponsibleOrigin) {
        updateCols.push("responsible_origin = ?", "responsible_origin_known = 1");
        updateParams.push(originSource);
      }
      updateCols.push("updated_at = ?");
      updateParams.push(now, taskId);
      this.db
        .prepare(`UPDATE tasks SET ${updateCols.join(", ")} WHERE id = ?`)
        .run(...updateParams);
      if (nextAssignees !== undefined) {
        this.syncTaskAssignees(taskId, nextAssignees, originSource);
      }
      if (nextTags !== undefined) {
        this.syncTaskTags(taskId, nextTags);
      }
      if (nextResponsible !== task.responsible_user_id || changes.assignees !== undefined) {
        const previousUsers = new Set(previousAssignees ?? finalAssignees);
        if (task.responsible_user_id !== null) {
          previousUsers.add(task.responsible_user_id);
        }
        const nextUsers = new Set(finalAssignees);
        if (nextResponsible !== null) {
          nextUsers.add(nextResponsible);
        }
        for (const previousUserId of previousUsers) {
          if (!nextUsers.has(previousUserId)) {
            removedAssignedUserIds.push(previousUserId);
          }
        }
      }
      const activityId = this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "task_updated",
        changes,
        origin: options?.origin,
      });
      const mirrorPatch: MutableMirrorContentPatch = {};
      if (changes.title !== undefined) mirrorPatch.title = nextTitle;
      if (changes.description !== undefined) mirrorPatch.description = nextDescription;
      if (changes.priority !== undefined) mirrorPatch.priority = nextPriority;
      if (changes.dueDate !== undefined) mirrorPatch.dueDate = nextDueDate;
      if (changes.dueTime !== undefined) mirrorPatch.dueTime = nextDueTime;
      if (changes.color !== undefined) mirrorPatch.color = nextColor;
      if (changes.responsible !== undefined) mirrorPatch.responsible = nextResponsible;
      if (changes.assignees !== undefined) mirrorPatch.assignees = finalAssignees;
      if (changes.tags !== undefined) mirrorPatch.tagIds = nextTags ?? [];
      if (Object.keys(mirrorPatch).length > 0) {
        mirrorPeerIds = this.syncMirrorContent(userId, task, mirrorPatch, {
          ...options,
          removedAssignedUsers: removedMirrorUsers,
        });
      }
      if (nextColumnId !== task.column_id) {
        const transitionId =
          idempotencyKey !== undefined ? restTransitionId(idempotencyKey) : activityId;
        automationResult = this.automations.runTransition({
          taskId,
          actorId: userId,
          fromColumnId: task.column_id,
          toColumnId: nextColumnId,
          trigger: "move",
          transitionId,
          origin: options?.origin,
          assertTargetScope: options?.assertTargetScope,
        });
      }
      if (idempotencyKey !== undefined) {
        this.recordTaskIdempotencyKey(
          project.workspace_id,
          taskId,
          "update",
          idempotencyKey,
          userId,
        );
      }
      this.notifyAddedAssignments(taskId, userId, previousAssignedUsers, activityId);
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      this.syncAutomationSnapshots(automationResult);
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
    for (const removedUserId of removedAssignedUserIds) {
      this.revoker?.revokeUserOnTask(taskId, removedUserId);
    }
    for (const removed of removedMirrorUsers) {
      this.revoker?.revokeUserOnTask(removed.taskId, removed.userId);
    }
    for (const peerTaskId of mirrorPeerIds) {
      this.syncSnapshotNow(`task:${peerTaskId}`, { createIfMissing: true });
    }
    this.revokeAutomationAccess(automationResult);
    return result;
  }

  completeTask(userId: string, taskId: string, options?: TaskMutationOptions): TaskDto {
    const idempotencyKey = parseIdempotencyKey(options?.idempotencyKey);
    let automationResult: AutomationExecutionResult | undefined;
    const result = this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { task, project } = this.requireTaskEdit(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      this.ensureDefaultColumns(project.id);
      if (
        idempotencyKey !== undefined &&
        this.hasTaskIdempotencyKey(project.workspace_id, taskId, "complete", idempotencyKey)
      ) {
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      if (task.completed_at !== null) {
        if (idempotencyKey !== undefined) {
          this.recordTaskIdempotencyKey(
            project.workspace_id,
            taskId,
            "complete",
            idempotencyKey,
            userId,
          );
        }
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      const previousAssignedUsers = this.collectAssignedUsers(taskId, task.responsible_user_id);
      const transitionId =
        idempotencyKey !== undefined ? restTransitionId(idempotencyKey) : undefined;
      automationResult = this.automations.runTaskCompleted({
        taskId,
        actorId: userId,
        transitionId,
        origin: options?.origin,
        assertTargetScope: options?.assertTargetScope,
      });
      this.notifyAddedAssignments(
        taskId,
        userId,
        previousAssignedUsers,
        transitionId ?? automationResult.runs[0]?.id ?? "complete",
      );
      if (idempotencyKey !== undefined) {
        this.recordTaskIdempotencyKey(
          project.workspace_id,
          taskId,
          "complete",
          idempotencyKey,
          userId,
        );
      }
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      this.syncAutomationSnapshots(automationResult);
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
    this.revokeAutomationAccess(automationResult);
    return result;
  }

  uncompleteTask(userId: string, taskId: string, options?: TaskMutationOptions): TaskDto {
    const idempotencyKey = parseIdempotencyKey(options?.idempotencyKey);
    let automationResult: AutomationExecutionResult | undefined;
    const result = this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { task, project } = this.requireTaskEdit(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      this.ensureDefaultColumns(project.id);
      if (
        idempotencyKey !== undefined &&
        this.hasTaskIdempotencyKey(project.workspace_id, taskId, "uncomplete", idempotencyKey)
      ) {
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      const previousAssignedUsers = this.collectAssignedUsers(taskId, task.responsible_user_id);
      const transitionId =
        idempotencyKey !== undefined ? restTransitionId(idempotencyKey) : undefined;
      automationResult = this.automations.runTaskUncompleted({
        taskId,
        actorId: userId,
        transitionId,
        origin: options?.origin,
        assertTargetScope: options?.assertTargetScope,
      });
      this.notifyAddedAssignments(
        taskId,
        userId,
        previousAssignedUsers,
        transitionId ?? automationResult.runs[0]?.id ?? "uncomplete",
      );
      if (idempotencyKey !== undefined) {
        this.recordTaskIdempotencyKey(
          project.workspace_id,
          taskId,
          "uncomplete",
          idempotencyKey,
          userId,
        );
      }
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      this.syncAutomationSnapshots(automationResult);
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
    this.revokeAutomationAccess(automationResult);
    return result;
  }

  private collectAssignedUsers(taskId: string, responsibleUserId: string | null): Set<string> {
    const users = new Set<string>();
    if (responsibleUserId !== null) {
      users.add(responsibleUserId);
    }
    for (const assignedUserId of this.loadTaskAssignees(taskId)) {
      users.add(assignedUserId);
    }
    return users;
  }

  private notifyAddedAssignments(
    taskId: string,
    actorId: string,
    previousAssignedUsers: ReadonlySet<string>,
    occurrence: string,
  ): void {
    const updatedTask = this.getTaskRow(taskId);
    const finalAssignedUsers = this.collectAssignedUsers(
      taskId,
      updatedTask?.responsible_user_id ?? null,
    );
    const addedUserIds = [...finalAssignedUsers].filter(
      (assignedUserId) => !previousAssignedUsers.has(assignedUserId) && assignedUserId !== actorId,
    );
    if (addedUserIds.length > 0) {
      this.notifications.notifyTaskAssignment({
        taskId,
        actorId,
        recipientUserIds: addedUserIds,
        occurrence,
      });
    }
  }

  archiveTask(userId: string, taskId: string, options?: TaskMutationOptions): TaskDto {
    return this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { task, project } = this.requireTaskEdit(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      if (task.archived_at !== null) {
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      const now = this.nowIso();
      this.db
        .prepare("UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, taskId);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "task_archived",
        changes: { archivedAt: { from: null, to: now } },
        origin: options?.origin,
      });
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
  }

  unarchiveTask(userId: string, taskId: string, options?: TaskMutationOptions): TaskDto {
    const originSource: "user" | "mcp" = options?.origin?.source === "mcp" ? "mcp" : "user";
    return this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { task, project } = this.requireTaskEdit(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      if (task.archived_at === null) {
        options?.beforeCommit?.({
          workspaceId: task.workspace_id,
          projectId: task.project_id,
          targetId: task.id,
          humanId: task.human_id,
        });
        return this.toTaskDto(userId, task);
      }
      const now = this.nowIso();
      this.db
        .prepare(
          "UPDATE tasks SET archived_at = NULL, due_email_origin = ?, " +
            "due_email_origin_known = 1, updated_at = ? WHERE id = ?",
        )
        .run(originSource, now, taskId);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "task_unarchived",
        changes: { archivedAt: { from: task.archived_at, to: null } },
        origin: options?.origin,
      });
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
  }

  archiveDoneColumn(userId: string, projectId: string, columnId: string): ArchiveDoneColumnResult {
    return this.transaction(() => {
      const now = this.nowIso();
      return this.archiveDoneColumnSource(userId, projectId, columnId, now);
    });
  }

  archiveDoneColumns(
    userId: string,
    sources: readonly ArchiveDoneColumnSource[],
  ): ArchiveDoneColumnResult {
    const uniqueSources: ArchiveDoneColumnSource[] = [];
    const seenSources = new Set<string>();
    for (const source of sources) {
      const key = `${source.projectId}\u0000${source.columnId}`;
      if (seenSources.has(key)) {
        continue;
      }
      seenSources.add(key);
      uniqueSources.push(source);
    }
    if (uniqueSources.length === 0) {
      return { archivedIds: [], archivedCount: 0, archivedAt: null, failures: [] };
    }
    const now = this.nowIso();
    const archivedIds: string[] = [];
    const archivedIdSet = new Set<string>();
    const failures: ArchiveBatchFailure[] = [];
    this.transaction(() => {
      for (const source of uniqueSources) {
        try {
          const result = this.archiveDoneColumnSource(
            userId,
            source.projectId,
            source.columnId,
            now,
          );
          for (const id of result.archivedIds) {
            if (!archivedIdSet.has(id)) {
              archivedIdSet.add(id);
              archivedIds.push(id);
            }
          }
          failures.push(...result.failures);
        } catch (error) {
          if (!(error instanceof TaskError)) {
            throw error;
          }
          failures.push(...this.archiveDoneColumnFailures(userId, source, error.code));
        }
      }
    });
    return {
      archivedIds,
      archivedCount: archivedIds.length,
      archivedAt: archivedIds.length > 0 ? now : null,
      failures,
    };
  }

  private archiveDoneColumnFailures(
    userId: string,
    source: ArchiveDoneColumnSource,
    code: string,
  ): ArchiveBatchFailure[] {
    try {
      const access = this.requireProjectAccess(userId, source.projectId);
      if (!access.permissions.projectFlags.edit_tasks) {
        const rows = this.db
          .prepare(
            `${TASK_SELECT}WHERE t.project_id = ? AND t.column_id = ? ` +
              "AND t.archived_at IS NULL AND t.parent_id IS NULL " +
              "ORDER BY t.position ASC, t.created_at ASC, t.id ASC",
          )
          .all(source.projectId, source.columnId) as unknown as TaskRow[];
        const failures = rows
          .filter((row) => this.taskVisibleToUser(userId, row))
          .map((row) => ({ taskId: row.id, code }));
        if (failures.length > 0) {
          return failures;
        }
      }
    } catch {
      // Fall back to a source-level failure when the project or column is inaccessible.
    }
    return [{ taskId: source.columnId, code }];
  }

  private archiveDoneColumnSource(
    userId: string,
    projectId: string,
    columnId: string,
    now: string,
  ): ArchiveDoneColumnResult {
    const access = this.requireProjectAccess(userId, projectId);
    if (!access.permissions.projectFlags.edit_tasks) {
      throw new TaskError("forbidden", 403);
    }
    const column = this.assertColumn(projectId, columnId);
    if (Number(column.is_done_column) !== 1) {
      throw new TaskError("invalid_input", 400);
    }
    const rows = this.db
      .prepare(
        `${TASK_SELECT}WHERE t.project_id = ? ORDER BY t.position ASC, t.created_at ASC, t.id ASC`,
      )
      .all(projectId) as unknown as TaskRow[];
    const parentLinks = rows.map((row) => ({ id: row.id, parentId: row.parent_id }));
    const activeRows = rows.filter((row) => row.archived_at === null);
    const activeById = new Map(activeRows.map((row) => [row.id, row]));
    const roots = activeRows.filter((row) => row.column_id === columnId && row.parent_id === null);
    const canEditRow = (row: TaskRow): boolean => {
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: row.project_id,
        userId,
      });
      return permissions?.can("edit_tasks", this.taskIsAssigned(row, userId)) ?? false;
    };
    const failures: ArchiveBatchFailure[] = [];
    const eligibleRows: TaskRow[] = [];
    for (const root of roots) {
      if (!this.taskVisibleToUser(userId, root)) {
        continue;
      }
      const subtreeIds = collectTaskSubtreeIds(parentLinks, [root.id]);
      const subtree: TaskRow[] = [];
      let allowed = true;
      for (const id of subtreeIds) {
        const row = activeById.get(id);
        if (!row) {
          continue;
        }
        if (!this.taskVisibleToUser(userId, row) || !canEditRow(row)) {
          allowed = false;
          break;
        }
        subtree.push(row);
      }
      if (!allowed) {
        failures.push({ taskId: root.id, code: "forbidden" });
        continue;
      }
      eligibleRows.push(...subtree);
    }
    if (eligibleRows.length === 0) {
      return { archivedIds: [], archivedCount: 0, archivedAt: null, failures };
    }
    const archivedIds: string[] = [];
    for (const row of eligibleRows) {
      const result = this.db
        .prepare(
          "UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL",
        )
        .run(now, now, row.id);
      if (Number(result.changes) === 0) {
        continue;
      }
      archivedIds.push(row.id);
      this.recordActivity({
        workspaceId: row.workspace_id,
        projectId: row.project_id,
        taskId: row.id,
        actorId: userId,
        type: "task_archived",
        changes: { archivedAt: { from: null, to: now } },
      });
      this.syncSnapshotNow(`task:${row.id}`, { createIfMissing: true });
    }
    return {
      archivedIds,
      archivedCount: archivedIds.length,
      archivedAt: archivedIds.length > 0 ? now : null,
      failures,
    };
  }

  unarchiveTaskTree(userId: string, taskId: string): TaskDto {
    return this.transaction(() => {
      const root = this.requireTaskEdit(userId, taskId);
      const rows = this.db
        .prepare(
          `${TASK_SELECT}WHERE t.project_id = ? ORDER BY t.position ASC, t.created_at ASC, t.id ASC`,
        )
        .all(root.project.id) as unknown as TaskRow[];
      const rowById = new Map(rows.map((row) => [row.id, row]));
      const subtreeIds = collectTaskSubtreeIds(
        rows.map((row) => ({ id: row.id, parentId: row.parent_id })),
        [taskId],
      );
      const archivedRows: TaskRow[] = [];
      for (const id of subtreeIds) {
        const row = rowById.get(id);
        if (!row || row.archived_at === null) {
          continue;
        }
        if (id !== taskId) {
          if (!this.taskVisibleToUser(userId, row)) {
            throw new TaskError("forbidden", 403);
          }
          const permissions = resolveProjectPermissions({
            db: this.db,
            projectId: row.project_id,
            userId,
          });
          if (!permissions?.can("edit_tasks", this.taskIsAssigned(row, userId))) {
            throw new TaskError("forbidden", 403);
          }
        }
        archivedRows.push(row);
      }
      const now = this.nowIso();
      for (const row of archivedRows) {
        this.db
          .prepare(
            "UPDATE tasks SET archived_at = NULL, due_email_origin = ?, " +
              "due_email_origin_known = 1, updated_at = ? WHERE id = ?",
          )
          .run("user", now, row.id);
        this.recordActivity({
          workspaceId: row.workspace_id,
          projectId: row.project_id,
          taskId: row.id,
          actorId: userId,
          type: "task_unarchived",
          changes: { archivedAt: { from: row.archived_at, to: null } },
        });
        this.syncSnapshotNow(`task:${row.id}`, { createIfMissing: true });
      }
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      return this.toTaskDto(userId, finalRow);
    });
  }

  assertCanEditTask(userId: string, taskId: string): void {
    this.requireTaskEdit(userId, taskId);
  }

  uploadCover(userId: string, taskId: string, input: UploadTaskCoverInput): TaskCoverResponse {
    this.requireTaskEdit(userId, taskId);
    const rawContentType = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!isTaskCoverMime(rawContentType)) {
      throw new TaskError("cover_type_invalid", 400);
    }
    const mime = rawContentType;
    const bytes = input.bytes ?? new Uint8Array();
    if (bytes.length === 0 || bytes.length > TASK_COVER_MAX_SIZE_BYTES) {
      throw new TaskError(
        bytes.length > TASK_COVER_MAX_SIZE_BYTES ? "cover_too_large" : "cover_type_invalid",
        bytes.length > TASK_COVER_MAX_SIZE_BYTES ? 413 : 400,
      );
    }
    if (detectProjectWallpaperMime(bytes) !== mime) {
      throw new TaskError("cover_type_invalid", 400);
    }
    const checksum = projectWallpaperChecksum(bytes);
    const filename = sanitizeProjectWallpaperFilename(input.filename, mime);
    let storageKey: string | null = null;
    let committed: {
      result: TaskCoverResponse;
      previousStorageKey: string | null;
      peerRemovedKeys: string[];
      peerTaskIds: string[];
    };
    try {
      committed = this.transaction(() => {
        const { project } = this.requireTaskEdit(userId, taskId);
        const existing = this.getCoverRow(taskId);
        const sourceRow = this.getTaskRow(taskId);
        const group = sourceRow ? this.getMirrorGroupRows(sourceRow) : [];
        if (group.length > 1) {
          this.assertMirrorGroupEditable(userId, group);
        }
        const replacedTaskIds = new Set<string>([taskId]);
        for (const member of group) {
          replacedTaskIds.add(member.id);
        }
        const releasedKeys = new Set<string>();
        let releasedBytes = 0;
        for (const replacedTaskId of replacedTaskIds) {
          const replacedCover = this.getCoverRow(replacedTaskId);
          if (!replacedCover || releasedKeys.has(replacedCover.storage_key)) {
            continue;
          }
          const coverRefs = this.db
            .prepare("SELECT task_id FROM task_cover_assets WHERE storage_key = ?")
            .all(replacedCover.storage_key) as unknown as { task_id: string }[];
          if (coverRefs.every((ref) => replacedTaskIds.has(ref.task_id))) {
            releasedKeys.add(replacedCover.storage_key);
            releasedBytes += Number(replacedCover.size_bytes);
          }
        }
        this.entitlements?.assertCanUseStorage(bytes.length - releasedBytes);
        storageKey = this.coverStore.write(bytes, mime);
        const now = this.nowIso();
        const upsertCover = this.db.prepare(
          "INSERT INTO task_cover_assets (task_id, storage_key, filename, mime, size_bytes, " +
            "checksum, uploaded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(task_id) DO UPDATE SET storage_key = excluded.storage_key, " +
            "filename = excluded.filename, mime = excluded.mime, size_bytes = excluded.size_bytes, " +
            "checksum = excluded.checksum, uploaded_by = excluded.uploaded_by, " +
            "updated_at = excluded.updated_at",
        );
        upsertCover.run(
          taskId,
          storageKey,
          filename,
          mime,
          bytes.length,
          checksum,
          userId,
          now,
          now,
        );
        this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, taskId);
        this.recordActivity({
          workspaceId: project.workspace_id,
          projectId: project.id,
          taskId,
          actorId: userId,
          type: "task_updated",
          changes: { cover: { from: existing?.checksum ?? null, to: checksum } },
        });
        const peerRemovedKeys: string[] = [];
        const peerTaskIds: string[] = [];
        if (group.length > 1) {
          for (const peer of group) {
            if (peer.id === taskId) continue;
            const peerExisting = this.getCoverRow(peer.id);
            if (peerExisting) {
              peerRemovedKeys.push(peerExisting.storage_key);
            }
            upsertCover.run(
              peer.id,
              storageKey,
              filename,
              mime,
              bytes.length,
              checksum,
              userId,
              now,
              now,
            );
            this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, peer.id);
            this.recordActivity({
              workspaceId: peer.workspace_id,
              projectId: peer.project_id,
              taskId: peer.id,
              actorId: userId,
              type: "task_updated",
              changes: { cover: { from: peerExisting?.checksum ?? null, to: checksum } },
            });
            peerTaskIds.push(peer.id);
          }
        }
        const task = this.getTaskDtoOrThrow(userId, taskId);
        const cover: TaskCoverDto = {
          url: taskCoverUrl(taskId, checksum),
          mime,
          size: bytes.length,
          checksum,
          updatedAt: now,
        };
        return {
          result: { task, cover },
          previousStorageKey: existing?.storage_key ?? null,
          peerRemovedKeys,
          peerTaskIds,
        };
      });
    } catch (error) {
      if (storageKey !== null) {
        this.coverStore.remove(storageKey);
      }
      throw error;
    }
    if (committed.previousStorageKey && committed.previousStorageKey !== storageKey) {
      this.removeCoverIfUnreferenced(committed.previousStorageKey);
    }
    for (const key of new Set(committed.peerRemovedKeys)) {
      if (key !== storageKey) {
        this.removeCoverIfUnreferenced(key);
      }
    }
    this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
    for (const peerTaskId of committed.peerTaskIds) {
      this.syncSnapshotNow(`task:${peerTaskId}`, { createIfMissing: true });
    }
    return committed.result;
  }

  getCover(userId: string, taskId: string): TaskCoverFile {
    this.requireTaskContext(userId, taskId);
    const row = this.getCoverRow(taskId);
    if (!row) {
      throw new TaskError("cover_not_found", 404);
    }
    const bytes = this.coverStore.read(row.storage_key);
    if (!bytes) {
      throw new TaskError("cover_not_found", 404);
    }
    return {
      bytes,
      mime: row.mime,
      checksum: row.checksum,
      updatedAt: row.updated_at,
      size: Number(row.size_bytes),
    };
  }

  deleteCover(userId: string, taskId: string): TaskDto {
    const committed = this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      const row = this.getCoverRow(taskId);
      if (!row) {
        throw new TaskError("cover_not_found", 404);
      }
      const removedKeys = [row.storage_key];
      const peerTaskIds: string[] = [];
      const sourceRow = this.getTaskRow(taskId);
      if (sourceRow) {
        const group = this.getMirrorGroupRows(sourceRow);
        if (group.length > 1) {
          this.assertMirrorGroupEditable(userId, group);
          for (const peer of group) {
            if (peer.id === taskId) continue;
            const peerRow = this.getCoverRow(peer.id);
            if (!peerRow) continue;
            removedKeys.push(peerRow.storage_key);
            const now = this.nowIso();
            this.db.prepare("DELETE FROM task_cover_assets WHERE task_id = ?").run(peer.id);
            this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, peer.id);
            this.recordActivity({
              workspaceId: peer.workspace_id,
              projectId: peer.project_id,
              taskId: peer.id,
              actorId: userId,
              type: "task_updated",
              changes: { cover: { from: peerRow.checksum, to: null } },
            });
            peerTaskIds.push(peer.id);
          }
        }
      }
      this.db.prepare("DELETE FROM task_cover_assets WHERE task_id = ?").run(taskId);
      const now = this.nowIso();
      this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, taskId);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "task_updated",
        changes: { cover: { from: row.checksum, to: null } },
      });
      return {
        task: this.getTaskDtoOrThrow(userId, taskId),
        previousStorageKey: row.storage_key,
        removedKeys,
        peerTaskIds,
      };
    });
    for (const key of new Set(committed.removedKeys)) {
      this.removeCoverIfUnreferenced(key);
    }
    this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
    for (const peerTaskId of committed.peerTaskIds) {
      this.syncSnapshotNow(`task:${peerTaskId}`, { createIfMissing: true });
    }
    return committed.task;
  }

  duplicateTask(userId: string, taskId: string, options?: TaskMutationOptions): TaskDto {
    const originSource: "user" | "mcp" = options?.origin?.source === "mcp" ? "mcp" : "user";
    return this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { task, project, permissions } = this.requireTaskEdit(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      const columns = this.ensureDefaultColumns(project.id);
      const targetColumn =
        (task.column_id ? this.getColumnRow(project.id, task.column_id) : undefined) ?? columns[0];
      if (!targetColumn) {
        throw new TaskError("column_not_found", 404);
      }
      const suffix = " (копия)";
      const maxBaseLength = TASK_TITLE_MAX_LENGTH - suffix.length;
      const baseTitle =
        task.title.length > maxBaseLength
          ? task.title.slice(0, maxBaseLength).trimEnd()
          : task.title;
      const duplicateTitle = `${baseTitle}${suffix}`;
      const isOwnOnlyCreator =
        permissions.can("edit_tasks", true) && !permissions.can("view_project", false);
      const assignees = [...this.loadTaskAssignees(taskId)];
      if (isOwnOnlyCreator && task.responsible_user_id !== userId && !assignees.includes(userId)) {
        assignees.unshift(userId);
      }
      const tagIds = this.loadTaskTags(taskId).map((tag) => tag.id);
      const parentRow = task.parent_id !== null ? this.getTaskRow(task.parent_id) : undefined;
      const parentId =
        parentRow &&
        parentRow.project_id === project.id &&
        this.taskVisibleToUser(userId, parentRow)
          ? parentRow.id
          : null;
      const newTaskId = randomUUID();
      const humanId = this.nextHumanId(project);
      const position = this.nextTaskPosition(project.id, targetColumn.id);
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
            "column_id, priority, color, pinned, due_date, due_time, completed_at, archived_at, " +
            "created_by, responsible_user_id, parent_id, mirror_of_task_id, place_id, address, " +
            "latitude, longitude, position, due_email_origin, responsible_origin, created_at, " +
            "updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, " +
            "?, ?, ?)",
        )
        .run(
          newTaskId,
          project.workspace_id,
          project.id,
          humanId,
          duplicateTitle,
          task.description,
          targetColumn.id,
          task.priority,
          task.color,
          task.due_date,
          task.due_time,
          userId,
          task.responsible_user_id,
          parentId,
          task.place_id,
          task.address,
          task.latitude === null ? null : Number(task.latitude),
          task.longitude === null ? null : Number(task.longitude),
          position,
          originSource,
          originSource,
          now,
          now,
        );
      this.syncTaskAssignees(newTaskId, assignees, originSource);
      this.syncTaskTags(newTaskId, tagIds);
      const sourceCover = this.getCoverRow(taskId);
      if (sourceCover) {
        this.db
          .prepare(
            "INSERT INTO task_cover_assets (task_id, storage_key, filename, mime, size_bytes, " +
              "checksum, uploaded_by, created_at, updated_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            newTaskId,
            sourceCover.storage_key,
            sourceCover.filename,
            sourceCover.mime,
            sourceCover.size_bytes,
            sourceCover.checksum,
            userId,
            now,
            now,
          );
      }
      const fieldRows = this.db
        .prepare(
          "SELECT field_id, value FROM task_field_values " +
            "WHERE workspace_id = ? AND task_id = ? ORDER BY field_id ASC",
        )
        .all(project.workspace_id, taskId) as unknown as { field_id: string; value: string }[];
      const copiedFieldValues: Record<string, unknown> = {};
      if (fieldRows.length > 0) {
        const insertFieldValue = this.db.prepare(
          "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
            "VALUES (?, ?, ?, ?, ?)",
        );
        for (const fieldRow of fieldRows) {
          insertFieldValue.run(
            project.workspace_id,
            newTaskId,
            fieldRow.field_id,
            fieldRow.value,
            now,
          );
          try {
            copiedFieldValues[fieldRow.field_id] = JSON.parse(fieldRow.value) as unknown;
          } catch {
            // ignore non-JSON fallback
          }
        }
      }
      const sourceChecklists = this.loadChecklists(taskId);
      if (sourceChecklists.length > 0) {
        const insertChecklist = this.db.prepare(
          "INSERT INTO checklists (id, task_id, title, position, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
        );
        const insertChecklistItem = this.db.prepare(
          "INSERT INTO checklist_items (id, checklist_id, task_id, title, done, position, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const checklist of sourceChecklists) {
          const newChecklistId = randomUUID();
          insertChecklist.run(
            newChecklistId,
            newTaskId,
            checklist.title,
            checklist.position,
            now,
            now,
          );
          for (const item of checklist.items) {
            insertChecklistItem.run(
              randomUUID(),
              newChecklistId,
              newTaskId,
              item.title,
              item.done ? 1 : 0,
              item.position,
              now,
              now,
            );
          }
        }
      }
      const createdChanges: ActivityChanges = {
        humanId: { from: null, to: humanId },
        title: { from: null, to: duplicateTitle },
        description: { from: null, to: task.description },
        status: { from: null, to: targetColumn.id },
        priority: { from: null, to: task.priority },
        color: { from: null, to: task.color },
        pinned: { from: false, to: false },
        dueDate: { from: null, to: task.due_date },
        dueTime: { from: null, to: task.due_time },
        assignees: { from: [], to: assignees },
        responsible: { from: null, to: task.responsible_user_id },
        parentId: { from: null, to: parentId },
        placeId: { from: null, to: task.place_id },
        address: { from: null, to: task.address },
        latitude: { from: null, to: task.latitude === null ? null : Number(task.latitude) },
        longitude: { from: null, to: task.longitude === null ? null : Number(task.longitude) },
        tags: { from: [], to: tagIds },
      };
      if (Object.keys(copiedFieldValues).length > 0) {
        createdChanges.fieldValues = { from: {}, to: copiedFieldValues };
      }
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId: newTaskId,
        actorId: userId,
        type: "task_created",
        changes: createdChanges,
        origin: options?.origin,
      });
      const assignedUserIds = new Set<string>(assignees);
      if (task.responsible_user_id !== null) {
        assignedUserIds.add(task.responsible_user_id);
      }
      this.notifications.notifyTaskAssignment({
        taskId: newTaskId,
        actorId: userId,
        recipientUserIds: [...assignedUserIds],
        occurrence: "create",
      });
      this.syncSnapshotNow(`task:${newTaskId}`, { createIfMissing: true });
      const finalRow = this.getTaskRow(newTaskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
  }

  createMirror(
    userId: string,
    sourceTaskId: string,
    input: CreateTaskMirrorInput,
    options?: TaskMutationOptions,
  ): TaskDto {
    const projectIdInput =
      input.projectId === undefined ||
      input.projectId === null ||
      (typeof input.projectId === "string" && input.projectId.trim().length === 0)
        ? null
        : parseRequiredId(input.projectId);
    const columnIdInput =
      input.columnId === undefined || input.columnId === null
        ? null
        : parseRequiredId(input.columnId);
    if (projectIdInput === null && columnIdInput === null) {
      invalidInput();
    }
    const originSource: "user" | "mcp" = options?.origin?.source === "mcp" ? "mcp" : "user";
    const task = this.transaction(() => {
      options?.assertBeforeMutation?.();
      const source = this.requireTaskEdit(userId, sourceTaskId);
      if (source.task.mirror_of_task_id !== null) {
        throw new TaskError("mirror_not_root", 400);
      }
      const root = source.task;
      let targetProjectId = projectIdInput;
      if (targetProjectId === null && columnIdInput !== null) {
        const columnRow = this.db
          .prepare("SELECT project_id FROM columns WHERE id = ?")
          .get(columnIdInput) as { project_id: string } | undefined;
        if (!columnRow) {
          throw new TaskError("column_not_found", 404);
        }
        targetProjectId = columnRow.project_id;
      }
      if (targetProjectId === null) {
        invalidInput();
      }
      const targetAccess = this.requireProjectAccess(userId, targetProjectId);
      const targetProject = targetAccess.project;
      if (targetProject.workspace_id !== root.workspace_id) {
        throw new TaskError("mirror_cross_workspace", 400);
      }
      options?.assertTargetScope?.({
        workspaceId: targetProject.workspace_id,
        projectId: targetProject.id,
        reason: "task",
      });
      const rootAssignees = this.loadTaskAssignees(root.id);
      const rootTagIds = this.loadTaskTags(root.id).map((tag) => tag.id);
      const targetAssigned = root.responsible_user_id === userId || rootAssignees.includes(userId);
      if (!targetAccess.permissions.can("edit_tasks", targetAssigned)) {
        throw new TaskError("forbidden", 403);
      }
      const columns = this.ensureDefaultColumns(targetProject.id);
      const targetColumn = columnIdInput
        ? this.assertColumn(targetProject.id, columnIdInput)
        : columns[0];
      if (!targetColumn) {
        throw new TaskError("column_not_found", 404);
      }
      const existingMirror = this.db
        .prepare(
          `${TASK_SELECT}WHERE t.mirror_of_task_id = ? AND t.project_id = ? ` +
            "AND t.column_id = ? ORDER BY t.created_at ASC, t.id ASC LIMIT 1",
        )
        .get(root.id, targetProject.id, targetColumn.id) as unknown as TaskRow | undefined;
      if (existingMirror) {
        options?.beforeCommit?.({
          workspaceId: existingMirror.workspace_id,
          projectId: existingMirror.project_id,
          targetId: existingMirror.id,
          humanId: existingMirror.human_id,
        });
        return this.toTaskDto(userId, existingMirror);
      }
      const mirrorCheck = validateMirrorOf({
        taskId: randomUUID(),
        mirrorOfTaskId: root.id,
        getMirrorOfTaskId: (id) => this.getTaskRow(id)?.mirror_of_task_id ?? null,
      });
      if (!mirrorCheck.ok) {
        throw new TaskError(mirrorCheck.error, 400);
      }
      this.assertWorkspaceUsers(targetProject.workspace_id, rootAssignees);
      if (root.responsible_user_id !== null) {
        this.assertWorkspaceUsers(targetProject.workspace_id, [root.responsible_user_id]);
      }
      this.assertWorkspaceTags(targetProject.workspace_id, rootTagIds);
      const taskId = randomUUID();
      const humanId = this.nextHumanId(targetProject);
      const position = this.nextTaskPosition(targetProject.id, targetColumn.id);
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
            "column_id, priority, color, pinned, due_date, due_time, completed_at, archived_at, " +
            "created_by, responsible_user_id, parent_id, mirror_of_task_id, place_id, address, " +
            "latitude, longitude, position, due_email_origin, responsible_origin, created_at, " +
            "updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?, ?, NULL, ?, NULL, NULL, " +
            "NULL, NULL, ?, ?, ?, ?, ?)",
        )
        .run(
          taskId,
          targetProject.workspace_id,
          targetProject.id,
          humanId,
          root.title,
          root.description,
          targetColumn.id,
          root.priority,
          root.color,
          root.due_date,
          root.due_time,
          userId,
          root.responsible_user_id,
          root.id,
          position,
          originSource,
          originSource,
          now,
          now,
        );
      this.syncTaskAssignees(taskId, rootAssignees, originSource);
      this.syncTaskTags(taskId, rootTagIds);
      const fieldRows = this.db
        .prepare(
          "SELECT v.field_id, v.value FROM task_field_values v " +
            "JOIN project_field_settings s ON s.project_id = ? AND s.field_id = v.field_id " +
            "JOIN sticker_definitions f ON f.id = v.field_id AND f.workspace_id = v.workspace_id " +
            "AND f.archived_at IS NULL WHERE v.task_id = ? ORDER BY v.field_id ASC",
        )
        .all(targetProject.id, root.id) as unknown as { field_id: string; value: string }[];
      const copiedFieldValues: Record<string, unknown> = {};
      const insertFieldValue = this.db.prepare(
        "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
          "VALUES (?, ?, ?, ?, ?)",
      );
      for (const fieldRow of fieldRows) {
        if (
          !isMirrorFieldAvailable(
            this.db,
            root,
            { project_id: targetProject.id, workspace_id: targetProject.workspace_id },
            fieldRow.field_id,
          )
        ) {
          continue;
        }
        insertFieldValue.run(root.workspace_id, taskId, fieldRow.field_id, fieldRow.value, now);
        try {
          copiedFieldValues[fieldRow.field_id] = JSON.parse(fieldRow.value) as unknown;
        } catch {
          // ignore malformed stored value
        }
      }
      const sourceCover = this.getCoverRow(root.id);
      if (sourceCover) {
        this.db
          .prepare(
            "INSERT INTO task_cover_assets (task_id, storage_key, filename, mime, size_bytes, " +
              "checksum, uploaded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            taskId,
            sourceCover.storage_key,
            sourceCover.filename,
            sourceCover.mime,
            sourceCover.size_bytes,
            sourceCover.checksum,
            userId,
            now,
            now,
          );
      }
      const createdChanges: ActivityChanges = {
        humanId: { from: null, to: humanId },
        title: { from: null, to: root.title },
        description: { from: null, to: root.description },
        status: { from: null, to: targetColumn.id },
        priority: { from: null, to: root.priority },
        color: { from: null, to: root.color },
        dueDate: { from: null, to: root.due_date },
        dueTime: { from: null, to: root.due_time },
        assignees: { from: [], to: rootAssignees },
        responsible: { from: null, to: root.responsible_user_id },
        mirrorOfTaskId: { from: null, to: root.id },
        tags: { from: [], to: rootTagIds },
      };
      if (Object.keys(copiedFieldValues).length > 0) {
        createdChanges.fieldValues = { from: {}, to: copiedFieldValues };
      }
      this.recordActivity({
        workspaceId: targetProject.workspace_id,
        projectId: targetProject.id,
        taskId,
        actorId: userId,
        type: "task_created",
        changes: createdChanges,
        origin: options?.origin,
      });
      const finalRow = this.getTaskRow(taskId);
      if (!finalRow) {
        throw new TaskError("task_not_found", 404);
      }
      options?.beforeCommit?.({
        workspaceId: finalRow.workspace_id,
        projectId: finalRow.project_id,
        targetId: finalRow.id,
        humanId: finalRow.human_id,
      });
      return this.toTaskDto(userId, finalRow);
    });
    this.syncSnapshotNow(`task:${task.id}`, { createIfMissing: true });
    return task;
  }

  deleteTask(userId: string, taskId: string, options: DeleteTaskOptions = {}): void {
    const hard = parseBooleanOption(options.hard) ?? false;
    let hardDeleted = false;
    let deletedCoverKey: string | null = null;
    let detachedChildIds: string[] = [];
    let detachedMirrorIds: string[] = [];
    this.transaction(() => {
      const { task, project, permissions, isAssigned } = this.requireTaskContext(userId, taskId);
      const mirrorGroupPeers = this.getMirrorGroupRows(task).filter((row) => row.id !== taskId);
      if (hard) {
        if (!permissions.can("manage_board", isAssigned)) {
          throw new TaskError("forbidden", 403);
        }
        this.assertMirrorPeersEditable(userId, task.workspace_id, mirrorGroupPeers);
        const childRows = this.db
          .prepare(`${TASK_SELECT}WHERE t.parent_id = ? ORDER BY t.id ASC`)
          .all(taskId) as unknown as TaskRow[];
        for (const child of childRows) {
          const childPermissions =
            child.project_id === project.id
              ? permissions
              : resolveProjectPermissions({ db: this.db, projectId: child.project_id, userId });
          const childIsAssigned = this.taskIsAssigned(child, userId);
          if (!childPermissions || !childPermissions.can("edit_tasks", childIsAssigned)) {
            throw new TaskError("forbidden", 403);
          }
        }
        if (childRows.length > 0) {
          const now = this.nowIso();
          const detachChild = this.db.prepare(
            "UPDATE tasks SET parent_id = NULL, updated_at = ? WHERE id = ?",
          );
          for (const child of childRows) {
            detachChild.run(now, child.id);
            this.recordActivity({
              workspaceId: child.workspace_id,
              projectId: child.project_id,
              taskId: child.id,
              actorId: userId,
              type: "task_updated",
              changes: { parentId: { from: taskId, to: null } },
            });
          }
          detachedChildIds = childRows.map((child) => child.id);
        }
        const referencingMirrors = this.db
          .prepare(
            `${TASK_SELECT}WHERE t.mirror_of_task_id = ? AND t.id <> ? ORDER BY t.created_at ASC, t.id ASC`,
          )
          .all(taskId, taskId) as unknown as TaskRow[];
        if (referencingMirrors.length > 0) {
          const now = this.nowIso();
          const detachMirror = this.db.prepare(
            "UPDATE tasks SET mirror_of_task_id = NULL, updated_at = ? WHERE id = ?",
          );
          for (const mirrorRow of referencingMirrors) {
            detachMirror.run(now, mirrorRow.id);
            this.recordActivity({
              workspaceId: mirrorRow.workspace_id,
              projectId: mirrorRow.project_id,
              taskId: mirrorRow.id,
              actorId: userId,
              type: "task_updated",
              changes: { mirrorOfTaskId: { from: taskId, to: null } },
            });
            detachedMirrorIds.push(mirrorRow.id);
          }
        }
        const deletedCover = this.getCoverRow(taskId);
        if (deletedCover) {
          this.db.prepare("DELETE FROM task_cover_assets WHERE task_id = ?").run(taskId);
        }
        deletedCoverKey = deletedCover?.storage_key ?? null;
        this.recordActivity({
          workspaceId: project.workspace_id,
          projectId: project.id,
          taskId,
          actorId: userId,
          type: "task_deleted",
          changes: {
            humanId: { from: task.human_id, to: null },
            title: { from: task.title, to: null },
            hard: { from: false, to: true },
            ...(task.mirror_of_task_id !== null
              ? { mirrorOfTaskId: { from: task.mirror_of_task_id, to: null } }
              : {}),
          },
        });
        this.db.prepare("DELETE FROM tasks WHERE id = ?").run(taskId);
        hardDeleted = true;
        return;
      }
      if (!permissions.can("edit_tasks", isAssigned)) {
        throw new TaskError("forbidden", 403);
      }
      if (task.archived_at !== null) {
        return;
      }
      this.assertMirrorPeersEditable(userId, task.workspace_id, mirrorGroupPeers);
      const now = this.nowIso();
      const referencingMirrors = this.db
        .prepare(
          "SELECT id, workspace_id, project_id FROM tasks WHERE mirror_of_task_id = ? AND id <> ?",
        )
        .all(taskId, taskId) as unknown as {
        id: string;
        workspace_id: string;
        project_id: string;
      }[];
      for (const mirrorRow of referencingMirrors) {
        this.db
          .prepare("UPDATE tasks SET mirror_of_task_id = NULL, updated_at = ? WHERE id = ?")
          .run(now, mirrorRow.id);
        this.recordActivity({
          workspaceId: mirrorRow.workspace_id,
          projectId: mirrorRow.project_id,
          taskId: mirrorRow.id,
          actorId: userId,
          type: "task_updated",
          changes: { mirrorOfTaskId: { from: taskId, to: null } },
        });
        detachedMirrorIds.push(mirrorRow.id);
      }
      this.db
        .prepare(
          "UPDATE tasks SET archived_at = ?, mirror_of_task_id = NULL, updated_at = ? WHERE id = ?",
        )
        .run(now, now, taskId);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "task_deleted",
        changes: {
          archivedAt: { from: null, to: now },
          hard: { from: false, to: false },
          ...(task.mirror_of_task_id !== null
            ? { mirrorOfTaskId: { from: task.mirror_of_task_id, to: null } }
            : {}),
        },
      });
    });
    if (deletedCoverKey) {
      this.removeCoverIfUnreferenced(deletedCoverKey);
    }
    this.syncSnapshot(`task:${taskId}`);
    for (const childId of detachedChildIds) {
      this.syncSnapshot(`task:${childId}`);
    }
    for (const mirrorId of detachedMirrorIds) {
      this.syncSnapshot(`task:${mirrorId}`);
    }
    if (hardDeleted) {
      this.revoker?.revokeTask(taskId);
    }
  }

  listChecklists(userId: string, taskId: string): ChecklistDto[] {
    this.requireTaskContext(userId, taskId);
    return this.loadChecklists(taskId);
  }

  getChecklist(userId: string, taskId: string, checklistId: string): ChecklistDto {
    this.requireTaskContext(userId, taskId);
    const row = this.getChecklistRow(taskId, checklistId);
    if (!row) {
      throw new TaskError("checklist_not_found", 404);
    }
    return this.toChecklistDto(row);
  }

  createChecklist(userId: string, taskId: string, input: CreateChecklistInput): ChecklistDto {
    const result = this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      const title = unwrap(validateChecklistTitle(input.title));
      const position =
        input.position === undefined
          ? this.nextChecklistPosition(taskId)
          : unwrap(validatePosition(input.position));
      const checklistId = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO checklists (id, task_id, title, position, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(checklistId, taskId, title, position, now, now);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "checklist_created",
        changes: { title: { from: null, to: title }, position: { from: null, to: position } },
      });
      return this.toChecklistDto(this.getChecklistRow(taskId, checklistId) as ChecklistRow);
    });
    this.syncSnapshot(`task:${taskId}`);
    return result;
  }

  updateChecklist(
    userId: string,
    taskId: string,
    checklistId: string,
    input: UpdateChecklistInput,
  ): ChecklistDto {
    const result = this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      const current = this.getChecklistRow(taskId, checklistId);
      if (!current) {
        throw new TaskError("checklist_not_found", 404);
      }
      const nextTitle =
        input.title === undefined ? current.title : unwrap(validateChecklistTitle(input.title));
      const nextPosition =
        input.position === undefined
          ? Number(current.position)
          : unwrap(validatePosition(input.position));
      const changes: ActivityChanges = {};
      if (nextTitle !== current.title) {
        changes.title = { from: current.title, to: nextTitle };
      }
      if (nextPosition !== Number(current.position)) {
        changes.position = { from: Number(current.position), to: nextPosition };
      }
      if (Object.keys(changes).length === 0) {
        return this.toChecklistDto(current);
      }
      this.db
        .prepare(
          "UPDATE checklists SET title = ?, position = ?, updated_at = ? " +
            "WHERE task_id = ? AND id = ?",
        )
        .run(nextTitle, nextPosition, this.nowIso(), taskId, checklistId);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "checklist_updated",
        changes,
      });
      return this.toChecklistDto(this.getChecklistRow(taskId, checklistId) as ChecklistRow);
    });
    this.syncSnapshot(`task:${taskId}`);
    return result;
  }

  deleteChecklist(userId: string, taskId: string, checklistId: string): void {
    this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      const current = this.getChecklistRow(taskId, checklistId);
      if (!current) {
        throw new TaskError("checklist_not_found", 404);
      }
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "checklist_deleted",
        changes: { title: { from: current.title, to: null } },
      });
      this.db
        .prepare("DELETE FROM checklists WHERE task_id = ? AND id = ?")
        .run(taskId, checklistId);
    });
    this.syncSnapshot(`task:${taskId}`);
  }

  listChecklistItems(userId: string, taskId: string, checklistId: string): ChecklistItem[] {
    this.requireTaskContext(userId, taskId);
    if (!this.getChecklistRow(taskId, checklistId)) {
      throw new TaskError("checklist_not_found", 404);
    }
    return this.loadChecklistItems(checklistId);
  }

  createChecklistItem(
    userId: string,
    taskId: string,
    checklistId: string,
    input: CreateChecklistItemInput,
  ): ChecklistItem {
    const result = this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      if (!this.getChecklistRow(taskId, checklistId)) {
        throw new TaskError("checklist_not_found", 404);
      }
      const title = unwrap(validateChecklistTitle(input.title));
      const done = input.done === undefined ? false : unwrap(validateBoolean(input.done));
      const position =
        input.position === undefined
          ? this.nextChecklistItemPosition(checklistId)
          : unwrap(validatePosition(input.position));
      const itemId = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO checklist_items (id, checklist_id, task_id, title, done, position, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(itemId, checklistId, taskId, title, done ? 1 : 0, position, now, now);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "checklist_item_created",
        changes: {
          title: { from: null, to: title },
          done: { from: null, to: done },
          position: { from: null, to: position },
        },
      });
      return toChecklistItemDto(
        this.getChecklistItemRow(taskId, checklistId, itemId) as ChecklistItemRow,
      );
    });
    this.syncSnapshot(`task:${taskId}`);
    return result;
  }

  updateChecklistItem(
    userId: string,
    taskId: string,
    checklistId: string,
    itemId: string,
    input: UpdateChecklistItemInput,
  ): ChecklistItem {
    const result = this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      if (!this.getChecklistRow(taskId, checklistId)) {
        throw new TaskError("checklist_not_found", 404);
      }
      const current = this.getChecklistItemRow(taskId, checklistId, itemId);
      if (!current) {
        throw new TaskError("checklist_item_not_found", 404);
      }
      const nextTitle =
        input.title === undefined ? current.title : unwrap(validateChecklistTitle(input.title));
      const currentDone = Number(current.done) === 1;
      const nextDone = input.done === undefined ? currentDone : unwrap(validateBoolean(input.done));
      const nextPosition =
        input.position === undefined
          ? Number(current.position)
          : unwrap(validatePosition(input.position));
      const changes: ActivityChanges = {};
      if (nextTitle !== current.title) {
        changes.title = { from: current.title, to: nextTitle };
      }
      if (nextDone !== currentDone) {
        changes.done = { from: currentDone, to: nextDone };
      }
      if (nextPosition !== Number(current.position)) {
        changes.position = { from: Number(current.position), to: nextPosition };
      }
      if (Object.keys(changes).length === 0) {
        return toChecklistItemDto(current);
      }
      this.db
        .prepare(
          "UPDATE checklist_items SET title = ?, done = ?, position = ?, updated_at = ? " +
            "WHERE task_id = ? AND checklist_id = ? AND id = ?",
        )
        .run(nextTitle, nextDone ? 1 : 0, nextPosition, this.nowIso(), taskId, checklistId, itemId);
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "checklist_item_updated",
        changes,
      });
      return toChecklistItemDto(
        this.getChecklistItemRow(taskId, checklistId, itemId) as ChecklistItemRow,
      );
    });
    this.syncSnapshot(`task:${taskId}`);
    return result;
  }

  deleteChecklistItem(userId: string, taskId: string, checklistId: string, itemId: string): void {
    this.transaction(() => {
      const { project } = this.requireTaskEdit(userId, taskId);
      if (!this.getChecklistRow(taskId, checklistId)) {
        throw new TaskError("checklist_not_found", 404);
      }
      const current = this.getChecklistItemRow(taskId, checklistId, itemId);
      if (!current) {
        throw new TaskError("checklist_item_not_found", 404);
      }
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        taskId,
        actorId: userId,
        type: "checklist_item_deleted",
        changes: { title: { from: current.title, to: null } },
      });
      this.db
        .prepare("DELETE FROM checklist_items WHERE task_id = ? AND checklist_id = ? AND id = ?")
        .run(taskId, checklistId, itemId);
    });
    this.syncSnapshot(`task:${taskId}`);
  }

  listComments(userId: string, taskId: string): CommentDto[] {
    this.requireTaskContext(userId, taskId);
    const rows = this.db
      .prepare(
        "SELECT id, task_id, project_id, author_id, body, mentions, created_at, edited_at " +
          "FROM comments WHERE task_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(taskId) as unknown as CommentRow[];
    return rows.map((row) => this.toCommentDto(row));
  }

  listCommentsWithOrigin(userId: string, taskId: string): CommentWithOriginDto[] {
    this.requireTaskContext(userId, taskId);
    const rows = this.db
      .prepare(
        "SELECT id, task_id, project_id, content_project_id, body_project_id, mentions_project_id, " +
          "author_id, body, mentions, created_at, edited_at FROM comments WHERE task_id = ? " +
          "ORDER BY created_at ASC, rowid ASC",
      )
      .all(taskId) as unknown as CommentRow[];
    return rows.map((row) => ({
      ...this.toCommentDto(row),
      projectId: row.project_id,
      bodyProjectId: row.body_project_id,
      mentionsProjectId: row.mentions_project_id,
    }));
  }

  createComment(
    userId: string,
    taskId: string,
    input: CreateCommentInput,
    options?: TaskMutationOptions,
  ): CommentDto {
    return this.transaction(() => {
      options?.assertBeforeMutation?.();
      const { project, permissions, isAssigned } = this.requireTaskContext(userId, taskId);
      options?.assertTargetScope?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        reason: "task",
      });
      if (!permissions.can("comment", isAssigned)) {
        throw new TaskError("forbidden", 403);
      }
      const body = unwrap(validateCommentBody(input.body));
      const mentions = input.mentions === undefined ? [] : unwrap(validateMentions(input.mentions));
      const commentId = randomUUID();
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO comments (id, task_id, project_id, content_project_id, body_project_id, " +
            "mentions_project_id, author_id, body, mentions, created_at, edited_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        )
        .run(
          commentId,
          taskId,
          project.id,
          project.id,
          project.id,
          project.id,
          userId,
          body,
          JSON.stringify(mentions),
          now,
        );
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        sourceProjectId: project.id,
        bodySourceProjectId: project.id,
        mentionsSourceProjectId: project.id,
        taskId,
        actorId: userId,
        type: "comment_created",
        changes: {
          body: { from: null, to: body },
          mentions: { from: [], to: mentions },
        },
        origin: options?.origin,
      });
      this.notifications.notifyCommentCreated({
        taskId,
        commentId,
        authorId: userId,
        mentions,
        body,
      });
      this.syncSnapshotNow(`task:${taskId}`, { createIfMissing: true });
      const comment = this.toCommentDto(this.getCommentRow(taskId, commentId) as CommentRow);
      options?.beforeCommit?.({
        workspaceId: project.workspace_id,
        projectId: project.id,
        targetId: commentId,
      });
      return comment;
    });
  }

  updateComment(
    userId: string,
    taskId: string,
    commentId: string,
    input: UpdateCommentInput,
  ): CommentDto {
    const result = this.transaction(() => {
      const { project, permissions, isAssigned } = this.requireTaskContext(userId, taskId);
      const current = this.getCommentRow(taskId, commentId);
      if (!current) {
        throw new TaskError("comment_not_found", 404);
      }
      if (!permissions.can("comment", isAssigned) || current.author_id !== userId) {
        throw new TaskError("forbidden", 403);
      }
      const nextBody =
        input.body === undefined ? current.body : unwrap(validateCommentBody(input.body));
      const currentMentions = this.parseMentions(current.mentions);
      const nextMentions =
        input.mentions === undefined ? currentMentions : unwrap(validateMentions(input.mentions));
      const bodyChanged = nextBody !== current.body;
      const mentionsChanged = !sameStringArray(currentMentions, nextMentions);
      const changes: ActivityChanges = {};
      if (bodyChanged) {
        changes.body = { from: current.body, to: nextBody };
      }
      if (mentionsChanged) {
        changes.mentions = { from: currentMentions, to: nextMentions };
      }
      if (Object.keys(changes).length === 0) {
        return this.toCommentDto(current);
      }
      const previousBodySourceProjectId = current.body_project_id ?? null;
      const previousMentionsSourceProjectId = current.mentions_project_id ?? null;
      const nextBodyProjectId = bodyChanged ? project.id : previousBodySourceProjectId;
      const nextMentionsProjectId = mentionsChanged ? project.id : previousMentionsSourceProjectId;
      const nextContentProjectId =
        nextBodyProjectId !== null && nextBodyProjectId === nextMentionsProjectId
          ? nextBodyProjectId
          : null;
      const eventSourceProjectId =
        bodyChanged && mentionsChanged
          ? previousBodySourceProjectId === previousMentionsSourceProjectId
            ? previousBodySourceProjectId
            : null
          : bodyChanged
            ? previousBodySourceProjectId
            : previousMentionsSourceProjectId;
      const now = this.nowIso();
      this.db
        .prepare(
          "UPDATE comments SET body = ?, mentions = ?, content_project_id = ?, " +
            "body_project_id = ?, mentions_project_id = ?, edited_at = ? " +
            "WHERE task_id = ? AND id = ?",
        )
        .run(
          nextBody,
          JSON.stringify(nextMentions),
          nextContentProjectId,
          nextBodyProjectId,
          nextMentionsProjectId,
          now,
          taskId,
          commentId,
        );
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        sourceProjectId: eventSourceProjectId,
        bodySourceProjectId: bodyChanged ? previousBodySourceProjectId : null,
        mentionsSourceProjectId: mentionsChanged ? previousMentionsSourceProjectId : null,
        taskId,
        actorId: userId,
        type: "comment_updated",
        changes,
      });
      return this.toCommentDto(this.getCommentRow(taskId, commentId) as CommentRow);
    });
    this.syncSnapshot(`task:${taskId}`);
    return result;
  }

  deleteComment(userId: string, taskId: string, commentId: string): void {
    this.transaction(() => {
      const { project, permissions, isAssigned } = this.requireTaskContext(userId, taskId);
      const current = this.getCommentRow(taskId, commentId);
      if (!current) {
        throw new TaskError("comment_not_found", 404);
      }
      if (!permissions.can("comment", isAssigned)) {
        throw new TaskError("forbidden", 403);
      }
      const canModerate = permissions.can("manage_board", isAssigned);
      if (current.author_id !== userId && !canModerate) {
        throw new TaskError("forbidden", 403);
      }
      const previousBodySourceProjectId = current.body_project_id ?? null;
      const previousMentionsSourceProjectId = current.mentions_project_id ?? null;
      this.recordActivity({
        workspaceId: project.workspace_id,
        projectId: project.id,
        sourceProjectId: previousBodySourceProjectId,
        bodySourceProjectId: previousBodySourceProjectId,
        mentionsSourceProjectId: previousMentionsSourceProjectId,
        taskId,
        actorId: userId,
        type: "comment_deleted",
        changes: { body: { from: current.body, to: null } },
      });
      this.db.prepare("DELETE FROM comments WHERE task_id = ? AND id = ?").run(taskId, commentId);
    });
    this.syncSnapshot(`task:${taskId}`);
  }

  listTaskActivity(userId: string, taskId: string): ActivityEventDto[] {
    return this.listTaskActivityWithOrigin(userId, taskId).map(
      ({
        sourceProjectId: _sourceProjectId,
        bodySourceProjectId: _bodySourceProjectId,
        mentionsSourceProjectId: _mentionsSourceProjectId,
        ...event
      }) => event,
    );
  }

  listTaskActivityWithOrigin(userId: string, taskId: string): ActivityEventWithOriginDto[] {
    this.requireTaskContext(userId, taskId);
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, project_id, source_project_id, body_source_project_id, " +
          "mentions_source_project_id, task_id, task_ref_id, actor_id, type, changes, source, " +
          "operation_id, mcp_token_id, created_at " +
          "FROM activity_events WHERE task_ref_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(taskId) as unknown as ActivityRow[];
    const maskParent = (value: unknown, actorId: string | null): string | null => {
      if (typeof value !== "string" || value.length === 0) {
        return null;
      }
      const parent = this.getTaskRow(value);
      if (!parent) {
        return actorId === userId ? value : null;
      }
      return this.taskVisibleToUser(userId, parent) ? value : null;
    };
    const maskMirrorOfTaskId = (value: unknown): string | null => {
      if (typeof value !== "string" || value.length === 0) {
        return null;
      }
      return this.visibleMirrorOfTaskId(userId, value);
    };
    return rows.map((row) => {
      const changes = this.parseActivityChanges(row.changes);
      const parentChange = changes.parentId;
      if (parentChange !== undefined && parentChange !== null && typeof parentChange === "object") {
        changes.parentId = {
          from: maskParent(parentChange.from, row.actor_id),
          to: maskParent(parentChange.to, row.actor_id),
        };
      }
      const mirrorChange = changes.mirrorOfTaskId;
      if (mirrorChange !== undefined && mirrorChange !== null && typeof mirrorChange === "object") {
        changes.mirrorOfTaskId = {
          from: maskMirrorOfTaskId(mirrorChange.from),
          to: maskMirrorOfTaskId(mirrorChange.to),
        };
      }
      return {
        id: row.id,
        workspaceId: row.workspace_id,
        projectId: row.project_id,
        sourceProjectId: row.source_project_id,
        bodySourceProjectId: row.body_source_project_id,
        mentionsSourceProjectId: row.mentions_source_project_id,
        taskId: row.task_id ?? row.task_ref_id,
        actorId: row.actor_id,
        type: row.type,
        changes,
        source: row.source === "mcp" ? "mcp" : "user",
        operationId: row.operation_id,
        mcpTokenId: row.mcp_token_id,
        createdAt: row.created_at,
      };
    });
  }
}
