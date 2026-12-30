import type { ValidationResult } from "./auth";
import { validateFieldId, type ProjectFieldSettingDto } from "./fields";
import type { TaskPriority } from "./index";
import type { ProjectPermissionsDto } from "./projects";
import {
  validateDueDate,
  validateTaskPriority,
  type TagDto,
  type TaskDto,
  type TaskListResponse,
} from "./tasks";

export const SAVED_VIEW_NAME_MAX_LENGTH = 100;
export const VIEW_SEARCH_MAX_LENGTH = 200;
export const VIEW_ID_MAX_LENGTH = 100;
export const VIEW_COLUMN_MAX_LENGTH = 100;
export const VIEW_FILTER_MAX_IDS = 200;
export const VIEW_SORT_MAX_ENTRIES = 5;
export const VIEW_COLUMN_LIST_MAX_ENTRIES = 200;
export const VIEW_SCOPE_MAX_PROJECTS = 200;

export const VIEW_SCOPE_KINDS = ["project", "selected_projects", "workspace"] as const;
export type ViewScopeKind = (typeof VIEW_SCOPE_KINDS)[number];

export const VIEW_KINDS = ["board", "table", "calendar"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];

export const BOARD_GROUP_FIELDS = ["status", "priority", "assignee", "tag", "responsible"] as const;
export type BoardGroupField = (typeof BOARD_GROUP_FIELDS)[number];
export type CustomFieldGroupField = `field:${string}`;
export type BoardGroupingField = BoardGroupField | CustomFieldGroupField;
export const CUSTOM_FIELD_GROUP_PREFIX = "field:";

export const TASK_SORT_FIELDS = [
  "position",
  "createdAt",
  "updatedAt",
  "dueDate",
  "priority",
  "title",
  "archivedAt",
] as const;
export type TaskSortField = (typeof TASK_SORT_FIELDS)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export const ARCHIVED_FILTERS = ["active", "archived", "all"] as const;
export type ArchivedFilter = (typeof ARCHIVED_FILTERS)[number];

export interface ViewSortDto {
  field: TaskSortField;
  direction: SortDirection;
}

export interface ViewFiltersDto {
  statusIds?: string[];
  priorities?: TaskPriority[];
  assigneeIds?: string[];
  responsibleIds?: string[];
  tagIds?: string[];
  parentId?: string;
  placeId?: string;
  rootOnly?: boolean;
  archived?: ArchivedFilter;
  dueFrom?: string;
  dueTo?: string;
  search?: string;
  projectIds?: string[];
  fieldFilters?: Record<string, string[]>;
}

export interface SavedViewDto {
  id: string;
  workspaceId: string;
  scopeKind: ViewScopeKind;
  scopeProjectIds: string[];
  kind: ViewKind;
  name: string;
  groupingField: BoardGroupingField | null;
  filters: ViewFiltersDto;
  sort: ViewSortDto[];
  hiddenColumns: string[];
  columnOrder: string[];
  pinned: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSavedViewRequest {
  name: string;
  kind: ViewKind;
  scopeKind?: ViewScopeKind;
  scopeProjectIds?: string[];
  groupingField?: BoardGroupingField | null;
  filters?: ViewFiltersDto | null;
  sort?: ViewSortDto[] | ViewSortDto | null;
  hiddenColumns?: string[] | null;
  columnOrder?: string[] | null;
  pinned?: boolean;
}

export interface UpdateSavedViewRequest {
  name?: string;
  kind?: ViewKind;
  scopeKind?: ViewScopeKind;
  scopeProjectIds?: string[];
  groupingField?: BoardGroupingField | null;
  filters?: ViewFiltersDto | null;
  sort?: ViewSortDto[] | ViewSortDto | null;
  hiddenColumns?: string[] | null;
  columnOrder?: string[] | null;
  pinned?: boolean;
}

export interface SavedViewResponse {
  view: SavedViewDto;
}

export interface SavedViewListResponse {
  views: SavedViewDto[];
}

export interface SavedViewTasksResponse extends TaskListResponse {
  view: SavedViewDto;
}

export interface BoardGroupDto {
  id: string;
  key: string;
  kind: "column" | "value";
  title: string;
  color: string | null;
  position: number;
  isDone: boolean;
  hidden: boolean;
  tasks: TaskDto[];
}

export interface BoardDto {
  projectId: string;
  groupBy: BoardGroupingField;
  boardSettings: {
    defaultGroupField: string;
    doneColumnId: string | null;
  };
  columns: BoardGroupDto[];
}

export interface BoardResponse {
  board: BoardDto;
}

/**
 * Summary board model: project columns are merged by normalized (trim + lowercase) name.
 * A merged column uses the first display name, minimum position, first non-null color,
 * isDone if any source column is done, and is hidden only when all source columns are hidden.
 * Done columns are placed after regular columns; tasks without a known column go to "none".
 */
export const SUMMARY_COLUMN_KEY_PREFIX = "name:";
export const SUMMARY_COLUMN_NONE_KEY = "none";
export const SUMMARY_COLUMN_NONE_TITLE = "Без статуса";

export interface SummaryBoardColumnSourceDto {
  projectId: string;
  columnId: string;
}

export interface SummaryBoardColumnDto {
  id: string;
  key: string;
  title: string;
  color: string | null;
  position: number;
  isDone: boolean;
  hidden: boolean;
  sourceProjectIds: string[];
  sourceColumns?: SummaryBoardColumnSourceDto[];
  tasks: TaskDto[];
}

export interface SummaryBoardProjectColumnDto {
  id: string;
  name: string;
  color: string | null;
  position: number;
  isDoneColumn: boolean;
  hidden: boolean;
}

export interface SummaryBoardProjectDto {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  prefix: string;
  archivedAt: string | null;
  columns: SummaryBoardProjectColumnDto[];
  permissions: ProjectPermissionsDto;
}

export interface WorkspaceSummaryBoardDto {
  workspaceId: string;
  columns: SummaryBoardColumnDto[];
  projects: SummaryBoardProjectDto[];
  tags: TagDto[];
  fieldSettingsByProject: Record<string, ProjectFieldSettingDto[]>;
  fieldValuesByTask: Record<string, Record<string, unknown>>;
}

export interface WorkspaceSummaryBoardResponse {
  board: WorkspaceSummaryBoardDto;
}

export const normalizeSummaryColumnName = (name: string): string => name.trim().toLowerCase();

export const summaryColumnKeyForName = (name: string): string =>
  `${SUMMARY_COLUMN_KEY_PREFIX}${normalizeSummaryColumnName(name)}`;

const compareSummaryText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const sortSummaryProjectColumns = (
  columns: readonly SummaryBoardProjectColumnDto[],
): SummaryBoardProjectColumnDto[] =>
  [...columns].sort(
    (left, right) => left.position - right.position || compareSummaryText(left.id, right.id),
  );

export const resolveSummaryProjectColumn = (
  columns: readonly SummaryBoardProjectColumnDto[],
  targetColumnKey: string,
): SummaryBoardProjectColumnDto | null => {
  if (targetColumnKey === SUMMARY_COLUMN_NONE_KEY) {
    return null;
  }
  return (
    sortSummaryProjectColumns(columns).find(
      (column) => summaryColumnKeyForName(column.name) === targetColumnKey,
    ) ?? null
  );
};

export const resolveSummaryCreateColumnId = (
  columns: readonly SummaryBoardProjectColumnDto[],
  targetColumnKey: string,
): string | null => {
  const matched = resolveSummaryProjectColumn(columns, targetColumnKey);
  if (matched) {
    return matched.id;
  }
  return sortSummaryProjectColumns(columns)[0]?.id ?? null;
};

export const resolveSummaryMoveColumnId = (
  columns: readonly SummaryBoardProjectColumnDto[],
  targetColumnKey: string,
): string | null => resolveSummaryProjectColumn(columns, targetColumnKey)?.id ?? null;

export interface BuildSummaryBoardColumnsInput {
  readonly projects: readonly SummaryBoardProjectDto[];
  readonly tasks: readonly TaskDto[];
}

interface SummaryColumnAccumulator {
  key: string;
  title: string;
  color: string | null;
  position: number;
  isDone: boolean;
  hidden: boolean;
  sourceProjectIds: string[];
  sourceColumns: SummaryBoardColumnSourceDto[];
  tasks: TaskDto[];
}

export const buildSummaryBoardColumns = (
  input: BuildSummaryBoardColumnsInput,
): SummaryBoardColumnDto[] => {
  const { projects, tasks } = input;
  const columnsByKey = new Map<string, SummaryColumnAccumulator>();
  const projectColumnKeys = new Map<string, Map<string, string>>();

  for (const project of projects) {
    const columnKeys = new Map<string, string>();
    for (const column of project.columns) {
      const key = summaryColumnKeyForName(column.name);
      columnKeys.set(column.id, key);
      const existing = columnsByKey.get(key);
      if (existing) {
        if (!existing.sourceProjectIds.includes(project.id)) {
          existing.sourceProjectIds.push(project.id);
        }
        if (
          !existing.sourceColumns.some(
            (source) => source.projectId === project.id && source.columnId === column.id,
          )
        ) {
          existing.sourceColumns.push({ projectId: project.id, columnId: column.id });
        }
        existing.color = existing.color ?? column.color;
        existing.position = Math.min(existing.position, column.position);
        existing.isDone = existing.isDone || column.isDoneColumn;
        existing.hidden = existing.hidden && column.hidden;
      } else {
        columnsByKey.set(key, {
          key,
          title: column.name.trim(),
          color: column.color,
          position: column.position,
          isDone: column.isDoneColumn,
          hidden: column.hidden,
          sourceProjectIds: [project.id],
          sourceColumns: [{ projectId: project.id, columnId: column.id }],
          tasks: [],
        });
      }
    }
    projectColumnKeys.set(project.id, columnKeys);
  }

  const noneBucket: SummaryColumnAccumulator = {
    key: SUMMARY_COLUMN_NONE_KEY,
    title: SUMMARY_COLUMN_NONE_TITLE,
    color: null,
    position: Number.MAX_SAFE_INTEGER,
    isDone: false,
    hidden: false,
    sourceProjectIds: [],
    sourceColumns: [],
    tasks: [],
  };

  for (const task of tasks) {
    const columnKeys = projectColumnKeys.get(task.projectId);
    const key = task.columnId ? columnKeys?.get(task.columnId) : undefined;
    const target = key ? columnsByKey.get(key) : undefined;
    if (target) {
      target.tasks.push(task);
    } else {
      noneBucket.tasks.push(task);
    }
  }

  const ordered = [...columnsByKey.values()].sort((left, right) => {
    if (left.isDone !== right.isDone) {
      return left.isDone ? 1 : -1;
    }
    return (
      left.position - right.position ||
      compareSummaryText(left.title.toLowerCase(), right.title.toLowerCase()) ||
      compareSummaryText(left.key, right.key)
    );
  });

  if (noneBucket.tasks.length > 0) {
    ordered.push(noneBucket);
  }

  return ordered.map((column) => ({
    id: column.key,
    key: column.key,
    title: column.title,
    color: column.color,
    position: column.position,
    isDone: column.isDone,
    hidden: column.hidden,
    sourceProjectIds: column.sourceProjectIds,
    sourceColumns: column.sourceColumns,
    tasks: [...column.tasks].sort((left, right) =>
      left.pinned === right.pinned ? 0 : left.pinned ? -1 : 1,
    ),
  }));
};

export interface BoardMoveRequest {
  taskId: string;
  groupBy?: BoardGroupField | string;
  columnId?: string;
  status?: string;
  priority?: TaskPriority;
  assigneeId?: string | null;
  assigneeIds?: string[];
  assignees?: string[];
  tagId?: string | null;
  tagIds?: string[];
  tags?: string[];
  responsible?: string | null;
  responsibleUserId?: string | null;
  from?: string | null;
  to?: string | null;
  position?: number;
  mode?: "replace" | "swap";
}

export interface BoardMoveResponse {
  task: TaskDto;
}

const ok = <T>(value: T): ValidationResult<T> => ({ ok: true, value });
const fail = (error: string): ValidationResult<never> => ({ ok: false, error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasOwn = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const INVALID_STRING = Symbol("invalid");

const parseTrimmedString = (
  value: unknown,
  maxLength: number,
): string | null | typeof INVALID_STRING => {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return INVALID_STRING;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > maxLength) {
    return INVALID_STRING;
  }
  return trimmed;
};

const splitListValue = (value: unknown): unknown[] | null => {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    return value.split(",");
  }
  return null;
};

export function validateSavedViewName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return fail("view_name_required");
  }
  const value = name.trim();
  if (value.length === 0) {
    return fail("view_name_required");
  }
  if (value.length > SAVED_VIEW_NAME_MAX_LENGTH) {
    return fail("view_name_too_long");
  }
  return ok(value);
}

export function validateViewScopeKind(value: unknown): ValidationResult<ViewScopeKind> {
  if (typeof value !== "string" || !VIEW_SCOPE_KINDS.includes(value as ViewScopeKind)) {
    return fail("view_scope_invalid");
  }
  return ok(value as ViewScopeKind);
}

export function validateViewKind(value: unknown): ValidationResult<ViewKind> {
  if (typeof value !== "string" || !VIEW_KINDS.includes(value as ViewKind)) {
    return fail("view_kind_invalid");
  }
  return ok(value as ViewKind);
}

export function isCustomFieldGroupField(value: string): value is CustomFieldGroupField {
  return value.startsWith(CUSTOM_FIELD_GROUP_PREFIX);
}

export function customFieldIdFromGroupField(value: string): string | null {
  if (!isCustomFieldGroupField(value)) {
    return null;
  }
  const id = value.slice(CUSTOM_FIELD_GROUP_PREFIX.length).trim();
  return id.length > 0 ? id : null;
}

export function validateBoardGroupField(value: unknown): ValidationResult<BoardGroupingField> {
  if (typeof value !== "string") {
    return fail("view_grouping_field_invalid");
  }
  const raw = value.trim();
  if (isCustomFieldGroupField(raw)) {
    const fieldId = customFieldIdFromGroupField(raw);
    if (!fieldId || fieldId.length > VIEW_COLUMN_MAX_LENGTH) {
      return fail("view_grouping_field_invalid");
    }
    return ok(`${CUSTOM_FIELD_GROUP_PREFIX}${fieldId}` as CustomFieldGroupField);
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[-_\s]/g, "");
  const mapping: Record<string, BoardGroupField> = {
    status: "status",
    statusid: "status",
    column: "status",
    columns: "status",
    columnid: "status",
    priority: "priority",
    priorities: "priority",
    assignee: "assignee",
    assignees: "assignee",
    assigneeid: "assignee",
    assigneeids: "assignee",
    tag: "tag",
    tags: "tag",
    tagid: "tag",
    tagids: "tag",
    responsible: "responsible",
    responsibleuser: "responsible",
    responsibleuserid: "responsible",
    responsibleuserids: "responsible",
  };
  const field = hasOwn(mapping, normalized) ? mapping[normalized] : undefined;
  return field ? ok(field) : fail("view_grouping_field_invalid");
}

export function validateTaskSortField(value: unknown): ValidationResult<TaskSortField> {
  if (typeof value !== "string") {
    return fail("view_sort_invalid");
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[-_\s]/g, "");
  const mapping: Record<string, TaskSortField> = {
    position: "position",
    createdat: "createdAt",
    updatedat: "updatedAt",
    duedate: "dueDate",
    priority: "priority",
    title: "title",
    archivedat: "archivedAt",
  };
  const field = hasOwn(mapping, normalized) ? mapping[normalized] : undefined;
  return field ? ok(field) : fail("view_sort_invalid");
}

export function validateSortDirection(value: unknown): ValidationResult<SortDirection> {
  if (typeof value !== "string") {
    return fail("view_sort_invalid");
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "asc" || normalized === "ascending") {
    return ok("asc");
  }
  if (normalized === "desc" || normalized === "descending") {
    return ok("desc");
  }
  return fail("view_sort_invalid");
}

const parseSortEntry = (entry: unknown): ValidationResult<ViewSortDto> => {
  if (typeof entry === "string") {
    const text = entry.trim();
    if (text.length === 0) {
      return fail("view_sort_invalid");
    }
    let direction: SortDirection = "asc";
    let fieldText = text;
    if (text.startsWith("-")) {
      direction = "desc";
      fieldText = text.slice(1).trim();
    } else if (text.includes(":")) {
      const parts = text.split(":");
      if (parts.length !== 2) {
        return fail("view_sort_invalid");
      }
      const [fieldPart = "", directionPart = ""] = parts;
      fieldText = fieldPart.trim();
      const dirResult = validateSortDirection(directionPart);
      if (!dirResult.ok) {
        return dirResult;
      }
      direction = dirResult.value;
    } else {
      const parts = text.split(/\s+/);
      if (parts.length === 2) {
        fieldText = parts[0] ?? "";
        const dirResult = validateSortDirection(parts[1]);
        if (!dirResult.ok) {
          return dirResult;
        }
        direction = dirResult.value;
      } else if (parts.length > 2) {
        return fail("view_sort_invalid");
      }
    }
    const fieldResult = validateTaskSortField(fieldText);
    if (!fieldResult.ok) {
      return fieldResult;
    }
    return ok({ field: fieldResult.value, direction });
  }
  if (isRecord(entry)) {
    let fieldValue: unknown;
    let directionValue: unknown;
    for (const key of Object.keys(entry)) {
      if (key === "field" || key === "sortField" || key === "by" || key === "sortBy") {
        if (fieldValue !== undefined) {
          return fail("view_sort_invalid");
        }
        fieldValue = entry[key];
      } else if (key === "direction" || key === "dir" || key === "order" || key === "sortDir") {
        if (directionValue !== undefined) {
          return fail("view_sort_invalid");
        }
        directionValue = entry[key];
      } else {
        return fail("view_sort_invalid");
      }
    }
    const fieldResult = validateTaskSortField(fieldValue);
    if (!fieldResult.ok) {
      return fieldResult;
    }
    let direction: SortDirection = "asc";
    if (directionValue !== undefined && directionValue !== null) {
      const dirResult = validateSortDirection(directionValue);
      if (!dirResult.ok) {
        return dirResult;
      }
      direction = dirResult.value;
    }
    return ok({ field: fieldResult.value, direction });
  }
  return fail("view_sort_invalid");
};

export function validateViewSort(input: unknown): ValidationResult<ViewSortDto[]> {
  if (input === undefined || input === null) {
    return ok([]);
  }
  if (typeof input === "string") {
    const parts = input
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) {
      return ok([]);
    }
    if (parts.length > VIEW_SORT_MAX_ENTRIES) {
      return fail("view_sort_invalid");
    }
    const result: ViewSortDto[] = [];
    for (const part of parts) {
      const parsed = parseSortEntry(part);
      if (!parsed.ok) {
        return parsed;
      }
      result.push(parsed.value);
    }
    return ok(result);
  }
  const entries = Array.isArray(input) ? input : [input];
  if (entries.length > VIEW_SORT_MAX_ENTRIES) {
    return fail("view_sort_invalid");
  }
  const result: ViewSortDto[] = [];
  for (const entry of entries) {
    const parsed = parseSortEntry(entry);
    if (!parsed.ok) {
      return parsed;
    }
    result.push(parsed.value);
  }
  return ok(result);
}

export function validateViewStringList(
  input: unknown,
  field: "hiddenColumns" | "columnOrder" | "scopeProjectIds",
): ValidationResult<string[]> {
  if (input === undefined || input === null) {
    return ok([]);
  }
  if (!Array.isArray(input)) {
    return fail(`${field}_invalid`);
  }
  const maxEntries =
    field === "scopeProjectIds" ? VIEW_SCOPE_MAX_PROJECTS : VIEW_COLUMN_LIST_MAX_ENTRIES;
  if (input.length > maxEntries) {
    return fail(`${field}_invalid`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") {
      return fail(`${field}_invalid`);
    }
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed.length > VIEW_COLUMN_MAX_LENGTH) {
      return fail(`${field}_invalid`);
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return ok(result);
}

export function validateHiddenColumns(input: unknown): ValidationResult<string[]> {
  return validateViewStringList(input, "hiddenColumns");
}

export function validateColumnOrder(input: unknown): ValidationResult<string[]> {
  return validateViewStringList(input, "columnOrder");
}

export function validateScopeProjectIds(input: unknown): ValidationResult<string[]> {
  return validateViewStringList(input, "scopeProjectIds");
}

export function validateDateOnly(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return fail("view_due_date_invalid");
  }
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return fail("view_due_date_invalid");
  }
  const result = validateDueDate(trimmed);
  if (!result.ok || result.value === null) {
    return fail("view_due_date_invalid");
  }
  return ok(trimmed);
}

const ROOT_PARENT_TOKENS = new Set(["null", "none", "root"]);
const NONE_VALUE_TOKENS = new Set(["", "none", "null"]);

const parseIdFilterList = (
  value: unknown,
  maxEntries: number,
): ValidationResult<string[] | undefined> => {
  if (value === undefined) {
    return ok(undefined);
  }
  const items = splitListValue(value);
  if (items === null) {
    return fail("filters_invalid");
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== "string") {
      return fail("filters_invalid");
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.length > VIEW_ID_MAX_LENGTH) {
      return fail("filters_invalid");
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
    if (result.length > maxEntries) {
      return fail("filters_invalid");
    }
  }
  if (result.length === 0) {
    return ok(undefined);
  }
  return ok(result);
};

const normalizeResponsibleFilter = (value: unknown): ValidationResult<string[] | undefined> => {
  if (value === undefined) {
    return ok(undefined);
  }
  if (value === null) {
    return ok(["none"]);
  }
  const items = splitListValue(value);
  if (items === null) {
    return fail("filters_invalid");
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item === null) {
      if (!seen.has("none")) {
        seen.add("none");
        result.push("none");
      }
      continue;
    }
    if (typeof item !== "string") {
      return fail("filters_invalid");
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const normalized = NONE_VALUE_TOKENS.has(trimmed.toLowerCase()) ? "none" : trimmed;
    if (normalized.length > VIEW_ID_MAX_LENGTH) {
      return fail("filters_invalid");
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
    if (result.length > VIEW_FILTER_MAX_IDS) {
      return fail("filters_invalid");
    }
  }
  if (result.length === 0) {
    return ok(undefined);
  }
  return ok(result);
};

export function parseArchivedFilterValues(
  archived: unknown,
  includeArchived: unknown,
): ValidationResult<ArchivedFilter | undefined> {
  const parseInclude = (): ValidationResult<boolean | undefined> => {
    if (includeArchived === undefined || includeArchived === null || includeArchived === "") {
      return ok(undefined);
    }
    if (typeof includeArchived === "boolean") {
      return ok(includeArchived);
    }
    if (typeof includeArchived === "string") {
      const normalized = includeArchived.trim().toLowerCase();
      if (normalized === "true" || normalized === "1" || normalized === "yes") {
        return ok(true);
      }
      if (
        normalized === "false" ||
        normalized === "0" ||
        normalized === "no" ||
        normalized === ""
      ) {
        return ok(false);
      }
    }
    return fail("filters_invalid");
  };
  const include = parseInclude();
  if (!include.ok) {
    return include;
  }
  if (include.value === true) {
    return ok("all");
  }
  if (archived === undefined || archived === null || archived === "") {
    return include.value === false ? ok("active") : ok(undefined);
  }
  if (typeof archived === "boolean") {
    return ok(archived ? "archived" : "active");
  }
  if (typeof archived === "string") {
    const normalized = archived.trim().toLowerCase();
    if (
      normalized === "true" ||
      normalized === "1" ||
      normalized === "only" ||
      normalized === "archived"
    ) {
      return ok("archived");
    }
    if (normalized === "all" || normalized === "any") {
      return ok("all");
    }
    if (normalized === "false" || normalized === "0" || normalized === "active") {
      return ok("active");
    }
  }
  return fail("filters_invalid");
}

const vectorKey = (value: unknown): string => JSON.stringify(value);

export function validateViewFilters(input: unknown): ValidationResult<ViewFiltersDto> {
  if (input === undefined || input === null) {
    return ok({});
  }
  if (!isRecord(input)) {
    return fail("filters_invalid");
  }

  const result: ViewFiltersDto = {};
  const setField = <K extends keyof ViewFiltersDto>(
    field: K,
    value: ViewFiltersDto[K] | undefined,
  ): ValidationResult<true> => {
    if (value === undefined) {
      return ok(true);
    }
    if (result[field] !== undefined && vectorKey(result[field]) !== vectorKey(value)) {
      return fail("filters_invalid");
    }
    result[field] = value as ViewFiltersDto[K];
    return ok(true);
  };

  const allowedKeys = new Set([
    "status",
    "statusId",
    "statusIds",
    "columnId",
    "columnIds",
    "priority",
    "priorities",
    "assignee",
    "assigneeId",
    "assigneeIds",
    "assignees",
    "responsible",
    "responsibleId",
    "responsibleIds",
    "tag",
    "tagId",
    "tagIds",
    "tags",
    "parent",
    "parentId",
    "place",
    "placeId",
    "rootOnly",
    "archived",
    "includeArchived",
    "dueFrom",
    "dueTo",
    "dueDateFrom",
    "dueDateTo",
    "dueFromDate",
    "dueToDate",
    "dueAfter",
    "dueBefore",
    "search",
    "q",
    "projectId",
    "projectIds",
    "projects",
    "fieldFilters",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      return fail("filters_invalid");
    }
  }

  for (const key of ["status", "statusId", "statusIds", "columnId", "columnIds"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = parseIdFilterList(input[key], VIEW_FILTER_MAX_IDS);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("statusIds", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["priority", "priorities"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const rawItems = splitListValue(input[key]);
      if (rawItems === null) {
        return fail("filters_invalid");
      }
      const priorities: TaskPriority[] = [];
      const seen = new Set<string>();
      for (const item of rawItems) {
        if (typeof item !== "string") {
          return fail("filters_invalid");
        }
        const trimmed = item.trim();
        if (trimmed.length === 0) {
          continue;
        }
        const validated = validateTaskPriority(trimmed);
        if (!validated.ok) {
          return fail("filters_invalid");
        }
        if (!seen.has(validated.value)) {
          seen.add(validated.value);
          priorities.push(validated.value);
        }
        if (priorities.length > VIEW_FILTER_MAX_IDS) {
          return fail("filters_invalid");
        }
      }
      const set = setField("priorities", priorities.length > 0 ? priorities : undefined);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["assignee", "assigneeId", "assigneeIds", "assignees"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = parseIdFilterList(input[key], VIEW_FILTER_MAX_IDS);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("assigneeIds", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["responsible", "responsibleId", "responsibleIds"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = normalizeResponsibleFilter(input[key]);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("responsibleIds", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["tag", "tagId", "tagIds", "tags"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = parseIdFilterList(input[key], VIEW_FILTER_MAX_IDS);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("tagIds", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["parent", "parentId"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const value = input[key];
      if (value === null) {
        const set = setField("rootOnly", true);
        if (!set.ok) {
          return set;
        }
        continue;
      }
      if (typeof value !== "string") {
        return fail("filters_invalid");
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        continue;
      }
      if (ROOT_PARENT_TOKENS.has(trimmed.toLowerCase())) {
        const set = setField("rootOnly", true);
        if (!set.ok) {
          return set;
        }
        continue;
      }
      if (trimmed.length > VIEW_ID_MAX_LENGTH) {
        return fail("filters_invalid");
      }
      const set = setField("parentId", trimmed);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["place", "placeId"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = parseTrimmedString(input[key], VIEW_ID_MAX_LENGTH);
      if (parsed === INVALID_STRING) {
        return fail("filters_invalid");
      }
      const set = setField("placeId", parsed === null ? undefined : parsed);
      if (!set.ok) {
        return set;
      }
    }
  }

  if (hasOwn(input, "rootOnly") && input.rootOnly !== undefined) {
    if (typeof input.rootOnly !== "boolean") {
      return fail("filters_invalid");
    }
    const set = setField("rootOnly", input.rootOnly ? true : undefined);
    if (!set.ok) {
      return set;
    }
  }

  if (hasOwn(input, "archived") || hasOwn(input, "includeArchived")) {
    const parsed = parseArchivedFilterValues(input.archived, input.includeArchived);
    if (!parsed.ok) {
      return parsed;
    }
    const set = setField("archived", parsed.value);
    if (!set.ok) {
      return set;
    }
  }

  for (const key of ["dueFrom", "dueDateFrom", "dueFromDate", "dueAfter"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = validateDateOnly(input[key]);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("dueFrom", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }
  for (const key of ["dueTo", "dueDateTo", "dueToDate", "dueBefore"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = validateDateOnly(input[key]);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("dueTo", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["search", "q"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = parseTrimmedString(input[key], VIEW_SEARCH_MAX_LENGTH);
      if (parsed === INVALID_STRING) {
        return fail("filters_invalid");
      }
      const set = setField("search", parsed === null ? undefined : parsed);
      if (!set.ok) {
        return set;
      }
    }
  }

  for (const key of ["projectId", "projectIds", "projects"]) {
    if (hasOwn(input, key) && input[key] !== undefined) {
      const parsed = parseIdFilterList(input[key], VIEW_FILTER_MAX_IDS);
      if (!parsed.ok) {
        return parsed;
      }
      const set = setField("projectIds", parsed.value);
      if (!set.ok) {
        return set;
      }
    }
  }

  if (hasOwn(input, "fieldFilters") && input.fieldFilters !== undefined) {
    if (!isRecord(input.fieldFilters)) {
      return fail("filters_invalid");
    }
    const fieldFilters: Record<string, string[]> = {};
    for (const [rawFieldId, rawValues] of Object.entries(input.fieldFilters)) {
      const fieldIdResult = validateFieldId(rawFieldId);
      if (!fieldIdResult.ok) {
        return fail("filters_invalid");
      }
      const rawItems = splitListValue(rawValues);
      if (rawItems === null) {
        return fail("filters_invalid");
      }
      const values: string[] = [];
      const seen = new Set<string>();
      for (const item of rawItems) {
        if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
          return fail("filters_invalid");
        }
        const trimmed = String(item).trim();
        if (trimmed.length === 0) {
          continue;
        }
        if (trimmed.length > VIEW_ID_MAX_LENGTH) {
          return fail("filters_invalid");
        }
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          values.push(trimmed);
        }
        if (values.length > VIEW_FILTER_MAX_IDS) {
          return fail("filters_invalid");
        }
      }
      if (values.length > 0) {
        fieldFilters[fieldIdResult.value] = values;
      }
      if (Object.keys(fieldFilters).length > VIEW_FILTER_MAX_IDS) {
        return fail("filters_invalid");
      }
    }
    const set = setField(
      "fieldFilters",
      Object.keys(fieldFilters).length > 0 ? fieldFilters : undefined,
    );
    if (!set.ok) {
      return set;
    }
  }

  if (result.dueFrom !== undefined && result.dueTo !== undefined && result.dueFrom > result.dueTo) {
    return fail("filters_invalid");
  }

  if (result.rootOnly === true && result.parentId !== undefined) {
    return fail("filters_invalid");
  }

  return ok(result);
}

export function validatePinned(value: unknown): ValidationResult<boolean> {
  if (typeof value !== "boolean") {
    return fail("view_pinned_invalid");
  }
  return ok(value);
}

export function isBoardNoneKey(value: string | null | undefined): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  return NONE_VALUE_TOKENS.has(value.trim().toLowerCase());
}
