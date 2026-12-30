import type { ValidationResult } from "./auth";
import type { TaskPriority } from "./index";
import { validatePlaceAddress, validatePlaceCoordinates, validatePlaceId } from "./places";

export interface Task {
  id: string;
  projectId: string;
  humanId: string;
  title: string;
  description: string;
  status: string;
  priority: TaskPriority;
  color: string | null;
  pinned: boolean;
  coverVersion: string | null;
  coverUrl: string | null;
  dueDate: string | null;
  dueTime: string | null;
  completedAt: string | null;
  archivedAt: string | null;
  createdBy: string;
  assignees: string[];
  responsible: string | null;
  parentId: string | null;
  mirrorOfTaskId: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  placeId?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tags?: TagDto[];
  tagIds?: string[];
  checklists?: ChecklistDto[];
}

export interface TaskDto extends Task {
  columnId: string;
  tags: TagDto[];
  tagIds: string[];
  checklists: ChecklistDto[];
}

export interface ColumnDto {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  color: string | null;
  position: number;
  isDoneColumn: boolean;
  hidden: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BoardColumnDto = ColumnDto;

export interface TagDto {
  id: string;
  workspaceId: string;
  name: string;
  color: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Checklist {
  id: string;
  taskId: string;
  title: string;
  position: number;
  items?: ChecklistItem[];
  progress?: ChecklistProgress;
  createdAt?: string;
  updatedAt?: string;
}

export interface ChecklistProgress {
  completed: number;
  total: number;
}

export interface ChecklistDto extends Checklist {
  items: ChecklistItem[];
  progress: ChecklistProgress;
  createdAt: string;
  updatedAt: string;
}

export interface ChecklistItem {
  id: string;
  checklistId: string;
  taskId: string;
  title: string;
  done: boolean;
  position: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface CommentDto {
  id: string;
  taskId: string;
  authorId: string;
  body: string;
  mentions: string[];
  createdAt: string;
  editedAt: string | null;
}

export interface ActivityFieldChange {
  from: unknown;
  to: unknown;
}

export type ActivityChanges = Record<string, ActivityFieldChange>;

export type ActivitySource = "user" | "mcp";

export interface ActivityEventDto {
  id: string;
  workspaceId: string;
  projectId: string;
  taskId: string | null;
  actorId: string | null;
  type: string;
  changes: ActivityChanges;
  source?: ActivitySource;
  operationId?: string | null;
  mcpTokenId?: string | null;
  createdAt: string;
}

export interface CreateTaskMirrorRequest {
  projectId?: string;
  columnId?: string;
}

export interface CreateTaskRequest {
  title: string;
  description?: string | null;
  status?: string;
  columnId?: string;
  priority?: TaskPriority;
  color?: string | null;
  pinned?: boolean;
  dueDate?: string | null;
  dueTime?: string | null;
  assignees?: string[];
  assigneeIds?: string[];
  responsible?: string | null;
  responsibleUserId?: string | null;
  parentId?: string | null;
  placeId?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tags?: string[];
  tagIds?: string[];
  position?: number;
  fieldValues?: Record<string, unknown>;
}

export type CreateTaskInput = CreateTaskRequest;

export interface UpdateTaskRequest {
  title?: string;
  description?: string | null;
  status?: string;
  columnId?: string;
  priority?: TaskPriority;
  color?: string | null;
  pinned?: boolean;
  dueDate?: string | null;
  dueTime?: string | null;
  assignees?: string[];
  assigneeIds?: string[];
  responsible?: string | null;
  responsibleUserId?: string | null;
  parentId?: string | null;
  placeId?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tags?: string[];
  tagIds?: string[];
  position?: number;
  archived?: boolean;
}

export type UpdateTaskInput = UpdateTaskRequest;

export const TASK_COVER_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type TaskCoverMimeType = (typeof TASK_COVER_MIME_TYPES)[number];
export const TASK_COVER_MAX_SIZE_BYTES = 5 * 1024 * 1024;

export interface TaskCoverDto {
  url: string;
  mime: TaskCoverMimeType;
  size: number;
  checksum: string;
  updatedAt: string;
}

export interface TaskCoverResponse {
  task: TaskDto;
  cover: TaskCoverDto;
}

export const isTaskCoverMime = (value: unknown): value is TaskCoverMimeType =>
  typeof value === "string" &&
  (TASK_COVER_MIME_TYPES as readonly string[]).includes(value.toLowerCase());

export const taskCoverUrl = (taskId: string, version?: string | null): string => {
  const base = `/api/tasks/${encodeURIComponent(taskId)}/cover`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
};

export interface TaskListResponse {
  tasks: TaskDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface TaskResponse {
  task: TaskDto;
}

export interface CreateColumnRequest {
  name: string;
  color?: string | null;
  position?: number;
  isDoneColumn?: boolean;
  hidden?: boolean;
}

export interface UpdateColumnRequest {
  name?: string;
  color?: string | null;
  position?: number;
  isDoneColumn?: boolean;
  hidden?: boolean;
}

export interface ColumnListResponse {
  columns: ColumnDto[];
}

export interface ColumnResponse {
  column: ColumnDto;
}

export interface ReorderColumnsRequest {
  columnIds: string[];
}

export interface CreateTagRequest {
  name: string;
  color?: string | null;
}

export interface UpdateTagRequest {
  name?: string;
  color?: string | null;
}

export interface TagListResponse {
  tags: TagDto[];
}

export interface TagResponse {
  tag: TagDto;
}

export interface ChecklistListResponse {
  checklists: ChecklistDto[];
}

export interface ChecklistResponse {
  checklist: ChecklistDto;
}

export interface ChecklistItemListResponse {
  items: ChecklistItem[];
}

export interface ChecklistItemResponse {
  item: ChecklistItem;
}

export interface CreateChecklistRequest {
  title: string;
  position?: number;
}

export interface UpdateChecklistRequest {
  title?: string;
  position?: number;
}

export interface CreateChecklistItemRequest {
  title: string;
  done?: boolean;
  position?: number;
}

export interface UpdateChecklistItemRequest {
  title?: string;
  done?: boolean;
  position?: number;
}

export interface CommentListResponse {
  comments: CommentDto[];
}

export interface CommentResponse {
  comment: CommentDto;
}

export interface CreateCommentRequest {
  body: string;
  mentions?: string[];
}

export interface UpdateCommentRequest {
  body?: string;
  mentions?: string[];
}

export interface TaskActivityResponse {
  activity: ActivityEventDto[];
  events: ActivityEventDto[];
}

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_LENGTH = 20000;
export const CHECKLIST_TITLE_MAX_LENGTH = 200;
export const COMMENT_BODY_MAX_LENGTH = 10000;
export const COLUMN_NAME_MAX_LENGTH = 100;
export const TAG_NAME_MAX_LENGTH = 100;
export const TASK_LABEL_COLOR_MAX_LENGTH = 32;

export const TASK_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;

export const PRIORITY_LABELS: Record<TaskPriority, string> = {
  none: "Без приоритета",
  low: "Низкий",
  medium: "Средний",
  high: "Высокий",
  urgent: "Срочный",
};

export type TaskTitleError = "title_required" | "title_too_long";

export type TaskTitleValidationResult =
  { ok: true; value: string } | { ok: false; error: TaskTitleError };

export function validateTaskTitle(title: unknown): TaskTitleValidationResult {
  if (typeof title !== "string") {
    return { ok: false, error: "title_required" };
  }
  const value = title.trim();
  if (value.length === 0) {
    return { ok: false, error: "title_required" };
  }
  if (value.length > TASK_TITLE_MAX_LENGTH) {
    return { ok: false, error: "title_too_long" };
  }
  return { ok: true, value };
}

export function validateTaskDescription(description: unknown): ValidationResult<string> {
  if (description === undefined || description === null) {
    return { ok: true, value: "" };
  }
  if (typeof description !== "string") {
    return { ok: false, error: "description_invalid" };
  }
  const value = description.trim();
  if (value.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return { ok: false, error: "description_too_long" };
  }
  return { ok: true, value };
}

export function validateTaskPriority(priority: unknown): ValidationResult<TaskPriority> {
  if (
    typeof priority !== "string" ||
    !TASK_PRIORITIES.includes(priority as (typeof TASK_PRIORITIES)[number])
  ) {
    return { ok: false, error: "priority_invalid" };
  }
  return { ok: true, value: priority as TaskPriority };
}

const ISO_DUE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DUE_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

export function validateDueDate(value: unknown): ValidationResult<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "due_date_invalid" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  const dateMatch = ISO_DUE_DATE_PATTERN.exec(trimmed);
  if (dateMatch) {
    return isValidCalendarDate(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]))
      ? { ok: true, value: trimmed }
      : { ok: false, error: "due_date_invalid" };
  }
  const dateTimeMatch = ISO_DUE_DATE_TIME_PATTERN.exec(trimmed);
  if (!dateTimeMatch) {
    return { ok: false, error: "due_date_invalid" };
  }
  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = dateTimeMatch[6] === undefined ? 0 : Number(dateTimeMatch[6]);
  if (!isValidCalendarDate(year, month, day)) {
    return { ok: false, error: "due_date_invalid" };
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return { ok: false, error: "due_date_invalid" };
  }
  if (dateTimeMatch[7] !== "Z") {
    const offsetHour = Number(dateTimeMatch[9]);
    const offsetMinute = Number(dateTimeMatch[10]);
    if (offsetHour > 23 || offsetMinute > 59) {
      return { ok: false, error: "due_date_invalid" };
    }
  }
  return Number.isNaN(Date.parse(trimmed))
    ? { ok: false, error: "due_date_invalid" }
    : { ok: true, value: trimmed };
}

export function validateDueTime(value: unknown): ValidationResult<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "due_time_invalid" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (!/^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(trimmed)) {
    return { ok: false, error: "due_time_invalid" };
  }
  return { ok: true, value: trimmed };
}

export function validatePosition(position: unknown): ValidationResult<number> {
  if (typeof position !== "number" || !Number.isInteger(position) || position < 0) {
    return { ok: false, error: "position_invalid" };
  }
  return { ok: true, value: position };
}

export function validateBoolean(value: unknown): ValidationResult<boolean> {
  if (typeof value !== "boolean") {
    return { ok: false, error: "boolean_invalid" };
  }
  return { ok: true, value };
}

export function validateIdList(value: unknown): ValidationResult<string[]> {
  if (value === null) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: "ids_invalid" };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, error: "ids_invalid" };
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      return { ok: false, error: "ids_invalid" };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      ids.push(trimmed);
    }
  }
  return { ok: true, value: ids };
}

export function validateMentions(value: unknown): ValidationResult<string[]> {
  if (value === null || value === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: "mentions_invalid" };
  }
  const mentions: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, error: "mentions_invalid" };
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      return { ok: false, error: "mentions_invalid" };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      mentions.push(trimmed);
    }
  }
  return { ok: true, value: mentions };
}

export function validateColumnName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "column_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "column_name_required" };
  }
  if (value.length > COLUMN_NAME_MAX_LENGTH) {
    return { ok: false, error: "column_name_too_long" };
  }
  return { ok: true, value };
}

export function validateTagName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "tag_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "tag_name_required" };
  }
  if (value.length > TAG_NAME_MAX_LENGTH) {
    return { ok: false, error: "tag_name_too_long" };
  }
  return { ok: true, value };
}

const validateLabelColor = (color: unknown): ValidationResult<string | null> => {
  if (color === undefined || color === null) {
    return { ok: true, value: null };
  }
  if (typeof color !== "string") {
    return { ok: false, error: "color_invalid" };
  }
  const value = color.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > TASK_LABEL_COLOR_MAX_LENGTH) {
    return { ok: false, error: "color_too_long" };
  }
  return { ok: true, value };
};

export function validateColumnColor(color: unknown): ValidationResult<string | null> {
  return validateLabelColor(color);
}

export function validateTagColor(color: unknown): ValidationResult<string | null> {
  return validateLabelColor(color);
}

export function validateTaskColor(color: unknown): ValidationResult<string | null> {
  return validateLabelColor(color);
}

export function validateTaskPinned(pinned: unknown): ValidationResult<boolean> {
  if (typeof pinned !== "boolean") {
    return { ok: false, error: "pinned_invalid" };
  }
  return { ok: true, value: pinned };
}

export function validateChecklistTitle(title: unknown): TaskTitleValidationResult {
  return validateTaskTitle(title);
}

export function validateCommentBody(body: unknown): ValidationResult<string> {
  if (typeof body !== "string") {
    return { ok: false, error: "comment_body_required" };
  }
  const value = body.trim();
  if (value.length === 0) {
    return { ok: false, error: "comment_body_required" };
  }
  if (value.length > COMMENT_BODY_MAX_LENGTH) {
    return { ok: false, error: "comment_body_too_long" };
  }
  return { ok: true, value };
}

export function validateTaskPlaceId(value: unknown): ValidationResult<string | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value === "string" && value.trim().length === 0) {
    return { ok: true, value: null };
  }
  return validatePlaceId(value);
}

export function validateTaskAddress(value: unknown): ValidationResult<string | null> {
  return validatePlaceAddress(value);
}

export function validateTaskCoordinates(
  latitude: unknown,
  longitude: unknown,
): ValidationResult<{ latitude: number | null; longitude: number | null }> {
  const result = validatePlaceCoordinates(latitude, longitude);
  if (!result.ok) {
    return result;
  }
  return { ok: true, value: { latitude: result.value.lat, longitude: result.value.lon } };
}

export type MirrorValidationError = "self_mirror" | "mirror_cycle" | "mirror_not_root";

export interface MirrorValidationInput {
  taskId: string;
  mirrorOfTaskId: string | null;
  getMirrorOfTaskId: (taskId: string) => string | null | undefined;
  hasMirrors?: (taskId: string) => boolean;
}

export function validateMirrorOf({
  taskId,
  mirrorOfTaskId,
  getMirrorOfTaskId,
  hasMirrors,
}: MirrorValidationInput): { ok: true } | { ok: false; error: MirrorValidationError } {
  if (mirrorOfTaskId === null) {
    return { ok: true };
  }
  if (mirrorOfTaskId === taskId) {
    return { ok: false, error: "self_mirror" };
  }
  if (hasMirrors?.(taskId)) {
    return { ok: false, error: "mirror_not_root" };
  }
  const visited = new Set<string>();
  let current: string | null | undefined = mirrorOfTaskId;
  while (current !== null && current !== undefined) {
    if (current === taskId) {
      return { ok: false, error: "mirror_cycle" };
    }
    if (visited.has(current)) {
      return { ok: false, error: "mirror_cycle" };
    }
    visited.add(current);
    const next = getMirrorOfTaskId(current);
    if (next !== null && next !== undefined) {
      if (next === taskId || visited.has(next)) {
        return { ok: false, error: "mirror_cycle" };
      }
      return { ok: false, error: "mirror_not_root" };
    }
    return { ok: true };
  }
  return { ok: true };
}

export interface ParentValidationInput {
  taskId: string;
  parentId: string | null;
  getParentId: (taskId: string) => string | null | undefined;
}

export type ParentValidationError = "self_parent" | "parent_cycle";

export type ParentValidationResult = { ok: true } | { ok: false; error: ParentValidationError };

export function validateParent({
  taskId,
  parentId,
  getParentId,
}: ParentValidationInput): ParentValidationResult {
  if (parentId === null) {
    return { ok: true };
  }
  if (parentId === taskId) {
    return { ok: false, error: "self_parent" };
  }

  const visited = new Set<string>();
  let current: string | null | undefined = parentId;
  while (current !== null && current !== undefined) {
    if (current === taskId) {
      return { ok: false, error: "parent_cycle" };
    }
    if (visited.has(current)) {
      return { ok: false, error: "parent_cycle" };
    }
    visited.add(current);
    current = getParentId(current);
  }

  return { ok: true };
}
