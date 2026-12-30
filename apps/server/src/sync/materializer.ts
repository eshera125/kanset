import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  validateDueDate,
  validateFieldId,
  validateFieldOptions,
  validateFieldType,
  validateFieldValue,
  validateNoteBody,
  validateNotePinned,
  validateNoteTitle,
  validateMirrorOf,
  validateParent,
  validateProjectFieldSettingInput,
  validateTaskAddress,
  validateTaskColor,
  validateTaskCoordinates,
  validateTaskPinned,
} from "@kanset/shared";
import * as Y from "yjs";
import {
  AutomationEngine,
  type AutomationExecutionResult,
  type MirrorContentPatch,
} from "../automations/engine";
import { HttpError } from "../errors";
import { NotificationService, type NotifyCommentCreatedInput } from "../notifications/service";
import { resolveProjectPermissions } from "../projects/permissions";
import {
  recalculateAllNoteLinks,
  recalculateNoteLinks,
  recalculateWorkspaceNoteLinks,
  type NoteRow,
} from "../notes/links";
import { canWriteNoteProject, parseDocumentName } from "./acl";
import {
  applyMirrorContentPatch,
  buildMirrorContentPatch,
  canActorsEditMirrorGroups,
  getMirrorGroupTaskRows,
  isMirrorFieldAvailable,
  type MirrorTaskSnapshot,
} from "../tasks/mirror";
import { syncStateChecksum } from "./persistence";
import type { SyncDocumentKind } from "./registry";

export interface SyncMaterializerOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly notifications?: NotificationService;
}

export interface MaterializeRevocations {
  readonly projectArchived?: string;
  readonly projectRoleUsers?: readonly { readonly projectId: string; readonly userId: string }[];
  readonly taskUnassignedUsers?: readonly { readonly taskId: string; readonly userId: string }[];
  readonly taskTransferred?: readonly string[];
  readonly noteProjectChanged?: string;
  readonly noteArchived?: string;
}

export interface NoteImmutableFields {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface TaskCommentActor {
  readonly userId: string;
  readonly canComment: boolean;
  readonly canModerateComments: boolean;
}

export interface TaskImmutableFields {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly humanId: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface HydrateDocumentOptions {
  readonly syncFromReadModel?: boolean;
  readonly viewerUserId?: string;
}

export interface SyncDocumentFromReadModelOptions {
  readonly createIfMissing?: boolean;
  readonly throwOnError?: boolean;
}

export class SyncSnapshotError extends Error {
  readonly documentName: string;
  readonly reason: string;

  constructor(documentName: string, reason: string) {
    super(`sync_snapshot_error:${reason}`);
    this.name = "SyncSnapshotError";
    this.documentName = documentName;
    this.reason = reason;
  }
}

export interface MergeRestChangesResult {
  readonly restApplied: boolean;
  readonly skipProjectColumns?: boolean;
  readonly skipProjectRoles?: boolean;
  readonly skipProjectFieldSettings?: boolean;
}

export interface ApplyDocumentOptions {
  readonly allowMetaChanges?: boolean;
  readonly allowRoleChanges?: boolean;
  readonly allowBoardChanges?: boolean;
  readonly allowFieldChanges?: boolean;
  readonly syncProjectColumns?: boolean;
  readonly syncProjectRoles?: boolean;
  readonly syncProjectFieldSettings?: boolean;
  readonly commentActor?: TaskCommentActor;
  readonly commentWriters?: ReadonlyMap<string, TaskCommentActor>;
  readonly assignmentWriters?: ReadonlyMap<string, string | null>;
  readonly deletableCommentIds?: ReadonlySet<string>;
  readonly automationActorId?: string | null;
  readonly automationTransitionId?: string;
  readonly skipAutomations?: boolean;
  readonly skipNotifications?: boolean;
  readonly skipNoteLinks?: boolean;
  readonly noteActorId?: string;
  readonly untrustedReseed?: boolean;
  readonly expectedWorkspaceId?: string;
  readonly mirrorActorUserId?: string;
  readonly mirrorActorUserIds?: readonly string[];
  readonly skipMirrorSync?: boolean;
}

export interface MaterializeDocumentResult {
  readonly documentName: string;
  readonly kind: SyncDocumentKind | null;
  readonly applied: boolean;
  readonly reason?: string;
  readonly revocations?: MaterializeRevocations;
  readonly automationsApplied?: boolean;
  readonly syncedMirrorTaskIds?: readonly string[];
}

export interface RebuildSkip {
  readonly documentName: string;
  readonly reason: string;
}

export interface RebuildResult {
  readonly documents: number;
  readonly applied: number;
  readonly skipped: readonly RebuildSkip[];
}

type SqlValue = string | number | null;

const PROJECT_PERMISSION_COLUMNS = [
  "view_project",
  "edit_tasks",
  "manage_board",
  "manage_fields",
  "manage_automations",
  "manage_members",
  "comment",
] as const;

const TASK_PRIORITIES = new Set(["none", "low", "medium", "high", "urgent"]);
const ROLE_PRESETS = new Set(["manager", "member", "viewer"]);
const VIEW_SCOPE_KINDS = new Set(["project", "selected_projects", "workspace"]);
const VIEW_KINDS = new Set(["board", "table", "calendar"]);
const DOCUMENT_ORDER: Record<string, number> = {
  workspace: 0,
  project: 1,
  task: 2,
  view: 3,
  note: 4,
};

const parseJsonValue = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toPlain = (value: unknown): unknown => {
  if (value instanceof Y.Map) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of value.entries()) {
      result[key] = toPlain(item);
    }
    return result;
  }
  if (value instanceof Y.Array) {
    return value.toArray().map(toPlain);
  }
  return value;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  const plain = toPlain(value);
  return isRecord(plain) ? plain : null;
};

const has = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const pick = (record: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (has(record, key) && record[key] !== undefined) {
      return record[key];
    }
  }
  return undefined;
};

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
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
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
};

const nullableString = (value: unknown): string | null | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const nullableId = (value: unknown): string | null | undefined => {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readStrictNoteProjectId = (
  meta: Record<string, unknown>,
): {
  readonly present: boolean;
  readonly valid: boolean;
  readonly value: string | null | undefined;
} => {
  const hasCamel = has(meta, "projectId");
  const hasSnake = has(meta, "project_id");
  if (!hasCamel && !hasSnake) {
    return { present: false, valid: false, value: undefined };
  }
  const camelVal = hasCamel ? nullableId(meta.projectId) : undefined;
  const snakeVal = hasSnake ? nullableId(meta.project_id) : undefined;
  if (hasCamel && camelVal === undefined) {
    return { present: true, valid: false, value: undefined };
  }
  if (hasSnake && snakeVal === undefined) {
    return { present: true, valid: false, value: undefined };
  }
  if (hasCamel && hasSnake && camelVal !== snakeVal) {
    return { present: true, valid: false, value: undefined };
  }
  return {
    present: true,
    valid: true,
    value: (hasCamel ? camelVal : snakeVal) as string | null,
  };
};

const plainString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  return value;
};

const boolValue = (value: unknown): boolean | undefined => {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === 0 || value === 1) {
    return value === 1;
  }
  return undefined;
};

const intValue = (value: unknown): number | undefined => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    return undefined;
  }
  return value;
};

const timestampValue = (value: unknown): string | undefined => {
  if (typeof value !== "string" || value.trim().length === 0) {
    return undefined;
  }
  return value;
};

const jsonListText = (value: unknown, fallback: string): string => {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return fallback;
};

const jsonObjectText = (value: unknown, fallback: string): string => {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "string") {
    return value;
  }
  if (isRecord(value) || Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return fallback;
};

const parseStringList = (value: unknown): string[] => {
  const plain = toPlain(value);
  let items: unknown[] = [];
  if (Array.isArray(plain)) {
    items = plain;
  } else if (typeof plain === "string") {
    try {
      const parsed: unknown = JSON.parse(plain);
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch {
      items = [];
    }
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const candidate = isRecord(item) ? pick(item, "id", "userId", "tagId") : item;
    const id = nonEmptyString(candidate);
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
};

interface WorkspaceRow {
  id: string;
  kind: string;
}

interface ProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  color: string | null;
  icon: string | null;
  prefix: string;
  description: string | null;
  background: string | null;
  archived_at: string | null;
  board_default_group_field: string;
  board_done_column_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ColumnRow {
  id: string;
  project_id: string;
  workspace_id: string;
  name: string;
  color: string | null;
  position: number;
  is_done_column: number;
  hidden: number;
  created_at: string;
}

interface RoleRow {
  id: string;
  project_id: string;
  name: string;
  preset: string | null;
  builtin: number;
  view_project: number;
  edit_tasks: number;
  manage_board: number;
  manage_fields: number;
  manage_automations: number;
  manage_members: number;
  comment: number;
  own_only: number;
}

interface FieldRow {
  id: string;
  workspace_id: string;
  type: string;
  options: string;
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
}

interface TaskRow {
  id: string;
  project_id: string;
  workspace_id: string;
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
  due_email_origin: string;
  due_email_origin_known: number;
  responsible_origin: string;
  responsible_origin_known: number;
  parent_id: string | null;
  mirror_of_task_id: string | null;
  place_id: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  position: number;
  created_at: string;
  updated_at: string;
}

interface ChecklistRow {
  id: string;
  task_id: string;
  title: string;
  position: number;
  created_at: string;
}

interface ChecklistItemRow {
  id: string;
  checklist_id: string;
  task_id: string;
  title: string;
  done: number;
  position: number;
  created_at: string;
}

interface CommentRow {
  id: string;
  task_id: string;
  project_id?: string | null;
  content_project_id?: string | null;
  body_project_id?: string | null;
  mentions_project_id?: string | null;
  author_id: string;
  body: string;
  mentions: string;
  created_at: string;
  edited_at: string | null;
}

type ServerOriginTag = "user" | "mcp" | "unknown";

interface CommentOriginRecord {
  readonly projectId: string | null;
  readonly bodyProjectId: string | null;
  readonly mentionsProjectId: string | null;
}

interface ParsedCommentOriginRecord extends CommentOriginRecord {
  readonly hasProjectId: boolean;
  readonly hasBodyProjectId: boolean;
  readonly hasMentionsProjectId: boolean;
}

const COMMENT_ORIGINS_SNAPSHOT_VERSION = 2;
const NOTIFICATION_ORIGINS_SNAPSHOT_VERSION = 1;

interface TaskServerOriginSnapshot {
  readonly present: boolean;
  readonly notificationOriginsVersion: number | null;
  readonly dueEmailOrigin: ServerOriginTag | null;
  readonly responsibleOrigin: ServerOriginTag | null;
  readonly assigneeOrigins: Record<string, ServerOriginTag>;
  readonly commentOrigins: Record<string, ParsedCommentOriginRecord>;
  readonly commentOriginsVersion: number | null;
}

const toOriginTag = (origin: string, known: number): ServerOriginTag => {
  if (Number(known) !== 1) {
    return "unknown";
  }
  return origin === "mcp" ? "mcp" : "user";
};

const parseOriginTag = (value: unknown): ServerOriginTag | null => {
  if (value === "user" || value === "mcp" || value === "unknown") {
    return value;
  }
  return null;
};

const toDbOrigin = (
  tag: ServerOriginTag | null | undefined,
): { readonly origin: "user" | "mcp"; readonly known: number } => {
  if (tag === "mcp") {
    return { origin: "mcp", known: 1 };
  }
  if (tag === "user") {
    return { origin: "user", known: 1 };
  }
  return { origin: "user", known: 0 };
};

const readTaskServerOrigin = (doc: Y.Doc): TaskServerOriginSnapshot => {
  const originMap = sharedMap(doc, "serverOrigin");
  if (!originMap) {
    return {
      present: false,
      notificationOriginsVersion: null,
      dueEmailOrigin: null,
      responsibleOrigin: null,
      assigneeOrigins: {},
      commentOrigins: {},
      commentOriginsVersion: null,
    };
  }
  const raw = asRecord(originMap) ?? {};
  const dueEmailOrigin = parseOriginTag(raw.dueEmailOrigin);
  const responsibleOrigin = parseOriginTag(raw.responsibleOrigin);
  const assigneeOrigins: Record<string, ServerOriginTag> = {};
  const rawAssignees = asRecord(raw.assigneeOrigins);
  if (rawAssignees) {
    for (const [userId, value] of Object.entries(rawAssignees)) {
      const parsed = parseOriginTag(value);
      if (parsed !== null) {
        assigneeOrigins[userId] = parsed;
      }
    }
  }
  const commentOriginsVersion =
    typeof raw.commentOriginsVersion === "number" && Number.isInteger(raw.commentOriginsVersion)
      ? raw.commentOriginsVersion
      : null;
  const commentOrigins: Record<string, ParsedCommentOriginRecord> = {};
  const rawComments = asRecord(raw.commentOrigins);
  if (rawComments) {
    for (const [commentId, value] of Object.entries(rawComments)) {
      const rec = asRecord(value);
      if (rec) {
        const hasProjectId = has(rec, "projectId") && rec.projectId !== undefined;
        const projectId =
          typeof rec.projectId === "string" && rec.projectId.length > 0 ? rec.projectId : null;
        const hasBodyProjectId = has(rec, "bodyProjectId") && rec.bodyProjectId !== undefined;
        const bodyProjectId =
          typeof rec.bodyProjectId === "string" && rec.bodyProjectId.length > 0
            ? rec.bodyProjectId
            : null;
        const hasMentionsProjectId =
          has(rec, "mentionsProjectId") && rec.mentionsProjectId !== undefined;
        const mentionsProjectId =
          typeof rec.mentionsProjectId === "string" && rec.mentionsProjectId.length > 0
            ? rec.mentionsProjectId
            : null;
        commentOrigins[commentId] = {
          projectId,
          bodyProjectId,
          mentionsProjectId,
          hasProjectId,
          hasBodyProjectId,
          hasMentionsProjectId,
        };
      }
    }
  }
  return {
    present: true,
    notificationOriginsVersion:
      typeof raw.notificationOriginsVersion === "number" &&
      Number.isInteger(raw.notificationOriginsVersion)
        ? raw.notificationOriginsVersion
        : null,
    dueEmailOrigin,
    responsibleOrigin,
    assigneeOrigins,
    commentOrigins,
    commentOriginsVersion,
  };
};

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

interface YjsDocumentStateRow {
  document_name: string;
  state: unknown;
  checksum: string;
  updated_at: string;
}

type DecodedDocumentState =
  { readonly ok: true; readonly document: Y.Doc } | { readonly ok: false; readonly reason: string };

const sharedMap = (doc: Y.Doc, name: string): Y.Map<unknown> | null => {
  if (!doc.share.has(name)) {
    return null;
  }
  const type = doc.share.get(name);
  if (type instanceof Y.Map) {
    return type;
  }
  const raw = type as unknown as { ctor: unknown; _start?: unknown };
  raw.ctor = (type as unknown as { constructor: unknown }).constructor;
  if (raw.ctor === Y.AbstractType && raw._start === null) {
    return doc.getMap(name);
  }
  return null;
};

const sharedArray = (doc: Y.Doc, name: string): Y.Array<unknown> | null => {
  if (!doc.share.has(name)) {
    return null;
  }
  const type = doc.share.get(name);
  if (type instanceof Y.Array) {
    return type;
  }
  const raw = type as unknown as {
    ctor: unknown;
    _map?: { size: number };
  };
  raw.ctor = (type as unknown as { constructor: unknown }).constructor;
  if (raw.ctor === Y.AbstractType && raw._map?.size === 0) {
    return doc.getArray(name);
  }
  return null;
};

const sharedText = (doc: Y.Doc, name: string): Y.Text | null => {
  if (!doc.share.has(name)) {
    return null;
  }
  const type = doc.share.get(name);
  if (type instanceof Y.Text) {
    return type;
  }
  const raw = type as unknown as Record<string, unknown>;
  const abstractType = (Y as unknown as { AbstractType?: unknown }).AbstractType;
  const internalMap = raw["_map"] as { size?: number } | undefined;
  if (raw["constructor"] === abstractType && internalMap?.size === 0) {
    return doc.getText(name);
  }
  return null;
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalizeValue(value[key]);
      }
    }
    return sorted;
  }
  return value;
};

const valuesEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalizeValue(left)) === JSON.stringify(canonicalizeValue(right));

const hasRevocations = (revocations: MaterializeRevocations): boolean =>
  revocations.projectArchived !== undefined ||
  (revocations.projectRoleUsers?.length ?? 0) > 0 ||
  (revocations.taskUnassignedUsers?.length ?? 0) > 0 ||
  (revocations.taskTransferred?.length ?? 0) > 0 ||
  revocations.noteProjectChanged !== undefined ||
  revocations.noteArchived !== undefined;

interface WorkspaceMetaRow {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  kind: string;
}

const PROJECT_BOARD_META_KEYS = [
  "archivedAt",
  "archived_at",
  "archived",
  "boardDefaultGroupField",
  "boardDoneColumnId",
  "boardSettings",
] as const;

export const readProjectRolesSnapshot = (doc: Y.Doc): string | null => {
  if (!doc.share.has("roles")) {
    return null;
  }
  const array = sharedArray(doc, "roles");
  if (!array) {
    return JSON.stringify({ invalid: true });
  }
  return JSON.stringify(canonicalizeValue(toPlain(array)));
};

export const readProjectBoardSnapshot = (doc: Y.Doc): string => {
  let columns: unknown = null;
  if (doc.share.has("columns")) {
    const array = sharedArray(doc, "columns");
    columns = array ? canonicalizeValue(toPlain(array)) : { invalid: true };
  }
  let board: unknown = null;
  if (doc.share.has("board")) {
    const map = sharedMap(doc, "board");
    board = map ? canonicalizeValue(toPlain(map)) : { invalid: true };
  }
  const metaRecord = doc.share.has("meta")
    ? (() => {
        const meta = sharedMap(doc, "meta");
        return meta ? (asRecord(meta) ?? {}) : null;
      })()
    : {};
  const boardMeta: Record<string, unknown> = {};
  if (metaRecord === null) {
    boardMeta.invalid = true;
  } else {
    for (const key of PROJECT_BOARD_META_KEYS) {
      if (has(metaRecord, key)) {
        boardMeta[key] = canonicalizeValue(metaRecord[key]);
      }
    }
  }
  return JSON.stringify({ columns, board, meta: boardMeta });
};

const PROJECT_KNOWN_SHARED_KEYS = new Set(["meta", "board", "columns", "roles", "fieldSettings"]);

export const readProjectMetaSnapshot = (doc: Y.Doc): string => {
  let meta: unknown = null;
  if (doc.share.has("meta")) {
    const map = sharedMap(doc, "meta");
    meta = map ? canonicalizeValue(toPlain(map)) : { invalid: true };
  }
  const extras: Record<string, unknown> = {};
  for (const key of [...doc.share.keys()].sort()) {
    if (PROJECT_KNOWN_SHARED_KEYS.has(key)) {
      continue;
    }
    const value = doc.share.get(key);
    if (value instanceof Y.Map || value instanceof Y.Array) {
      extras[key] = canonicalizeValue(toPlain(value));
    } else if (value instanceof Y.Text) {
      extras[key] = value.toString();
    } else {
      extras[key] = { present: true };
    }
  }
  return JSON.stringify({ meta, extras });
};

export const readProjectFieldsSnapshot = (doc: Y.Doc): string | null => {
  if (!doc.share.has("fieldSettings")) {
    return null;
  }
  const array = sharedArray(doc, "fieldSettings");
  if (!array) {
    return JSON.stringify({ invalid: true });
  }
  return JSON.stringify(canonicalizeValue(toPlain(array)));
};

const parseMentionsArray = (raw: string): unknown[] => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const normalizeMentionsText = (value: unknown): string => {
  const plain = toPlain(value);
  if (typeof plain === "string") {
    return JSON.stringify(canonicalizeValue(parseMentionsArray(plain)));
  }
  if (Array.isArray(plain)) {
    return JSON.stringify(canonicalizeValue(plain));
  }
  return "[]";
};

export interface TaskCommentSnapshot {
  readonly id: string;
  readonly authorId: string | null;
  readonly body: string | null;
  readonly mentions: string;
  readonly createdAt: string | null;
  readonly editedAt: string | null;
}

export interface TaskCommentCollectionSnapshot {
  readonly valid: boolean;
  readonly byId: ReadonlyMap<string, TaskCommentSnapshot>;
  readonly invalidCount: number;
  readonly serialized: string;
}

export type TaskCommentTransition =
  | { readonly kind: "insert"; readonly id: string; readonly after: TaskCommentSnapshot }
  | {
      readonly kind: "update";
      readonly id: string;
      readonly before: TaskCommentSnapshot;
      readonly after: TaskCommentSnapshot;
    }
  | { readonly kind: "delete"; readonly id: string; readonly before: TaskCommentSnapshot };

export interface TaskCommentDiffResult {
  readonly ok: boolean;
  readonly transitions: readonly TaskCommentTransition[];
}

export const readTaskCommentsSnapshot = (doc: Y.Doc): TaskCommentCollectionSnapshot => {
  if (!doc.share.has("comments")) {
    return { valid: true, byId: new Map(), invalidCount: 0, serialized: "[]" };
  }
  const array = sharedArray(doc, "comments");
  if (!array) {
    return { valid: false, byId: new Map(), invalidCount: 1, serialized: '{"invalid":true}' };
  }
  const rawEntries = array.toArray().map(toPlain);
  const byId = new Map<string, TaskCommentSnapshot>();
  let invalidCount = 0;
  let duplicate = false;
  for (const entry of rawEntries) {
    if (!isRecord(entry)) {
      invalidCount += 1;
      continue;
    }
    const id = nonEmptyString(entry.id);
    if (!id) {
      invalidCount += 1;
      continue;
    }
    if (byId.has(id)) {
      duplicate = true;
      continue;
    }
    const authorIdRaw = pick(entry, "authorId", "author_id");
    const authorId = nonEmptyString(authorIdRaw) ?? null;
    const body = plainString(entry.body) ?? null;
    const mentions = normalizeMentionsText(entry.mentions);
    const createdAt = timestampValue(pick(entry, "createdAt", "created_at")) ?? null;
    const editedAt = nullableString(pick(entry, "editedAt", "edited_at")) ?? null;
    byId.set(id, { id, authorId, body, mentions, createdAt, editedAt });
  }
  return {
    valid: !duplicate && invalidCount === 0,
    byId,
    invalidCount,
    serialized: JSON.stringify(canonicalizeValue(rawEntries)),
  };
};

const commentSnapshotFromPlain = (entry: Record<string, unknown>): TaskCommentSnapshot => ({
  id: nonEmptyString(entry.id) ?? "",
  authorId: nonEmptyString(pick(entry, "authorId", "author_id")) ?? null,
  body: plainString(entry.body) ?? null,
  mentions: normalizeMentionsText(entry.mentions),
  createdAt: timestampValue(pick(entry, "createdAt", "created_at")) ?? null,
  editedAt: nullableString(pick(entry, "editedAt", "edited_at")) ?? null,
});

const commentSnapshotsEqual = (left: TaskCommentSnapshot, right: TaskCommentSnapshot): boolean =>
  left.authorId === right.authorId &&
  left.body === right.body &&
  left.mentions === right.mentions &&
  left.createdAt === right.createdAt &&
  left.editedAt === right.editedAt;

export const diffTaskComments = (beforeDoc: Y.Doc, afterDoc: Y.Doc): TaskCommentDiffResult => {
  const before = readTaskCommentsSnapshot(beforeDoc);
  const after = readTaskCommentsSnapshot(afterDoc);
  if (before.serialized === after.serialized) {
    return { ok: true, transitions: [] };
  }
  if (!after.valid) {
    return { ok: false, transitions: [] };
  }
  const transitions: TaskCommentTransition[] = [];
  for (const [id, next] of after.byId) {
    const prev = before.byId.get(id);
    if (!prev) {
      transitions.push({ kind: "insert", id, after: next });
    } else if (!commentSnapshotsEqual(prev, next)) {
      transitions.push({ kind: "update", id, before: prev, after: next });
    }
  }
  for (const [id, prev] of before.byId) {
    if (!after.byId.has(id)) {
      transitions.push({ kind: "delete", id, before: prev });
    }
  }
  return { ok: true, transitions };
};

export const isTaskCommentTransitionAllowed = (
  beforeDoc: Y.Doc,
  afterDoc: Y.Doc,
  actor: TaskCommentActor,
): boolean => {
  const diff = diffTaskComments(beforeDoc, afterDoc);
  if (!diff.ok) {
    return false;
  }
  for (const transition of diff.transitions) {
    if (transition.kind === "insert") {
      if (!actor.canComment || transition.after.authorId !== actor.userId) {
        return false;
      }
      continue;
    }
    if (transition.kind === "update") {
      if (
        transition.after.authorId !== transition.before.authorId ||
        !actor.canComment ||
        transition.before.authorId !== actor.userId
      ) {
        return false;
      }
      continue;
    }
    if (
      !actor.canComment ||
      (transition.before.authorId !== actor.userId && !actor.canModerateComments)
    ) {
      return false;
    }
  }
  return true;
};

const NOTE_IMMUTABLE_FIELD_SPECS: readonly (readonly [
  keyof NoteImmutableFields,
  readonly string[],
])[] = [
  ["id", ["id"]],
  ["workspaceId", ["workspaceId", "workspace_id"]],
  ["createdBy", ["createdBy", "created_by"]],
  ["createdAt", ["createdAt", "created_at"]],
];

export const isNoteImmutableFieldsTransitionAllowed = (
  beforeDoc: Y.Doc,
  afterDoc: Y.Doc,
  expected: NoteImmutableFields,
): boolean => {
  if (afterDoc.share.has("meta") && !sharedMap(afterDoc, "meta")) {
    return false;
  }
  const beforeMap = sharedMap(beforeDoc, "meta");
  const afterMap = sharedMap(afterDoc, "meta");
  const beforeRec = beforeMap ? (asRecord(beforeMap) ?? {}) : {};
  const afterRec = afterMap ? (asRecord(afterMap) ?? {}) : {};
  for (const [fieldKey, keys] of NOTE_IMMUTABLE_FIELD_SPECS) {
    for (const key of keys) {
      const hadKey = has(beforeRec, key);
      const hasKey = has(afterRec, key);
      if (!hadKey && !hasKey) {
        continue;
      }
      if (hadKey && hasKey && valuesEqual(beforeRec[key], afterRec[key])) {
        continue;
      }
      if (!hasKey || afterRec[key] !== expected[fieldKey]) {
        return false;
      }
    }
  }
  return true;
};

const readNoteBodyValue = (doc: Y.Doc): string => sharedText(doc, "body")?.toString() ?? "";

const normalizeNoteArchivedAt = (
  value: unknown,
  existingArchivedAt: string | null,
  timestamp: string,
): string | null | undefined => {
  if (typeof value === "boolean") {
    return value ? (existingArchivedAt ?? timestamp) : null;
  }
  return nullableString(value);
};

const normalizeNotePinned = (value: unknown, fallback: boolean): boolean => {
  const result = validateNotePinned(value);
  return result.ok ? result.value : fallback;
};

const canonicalizeNoteUpdatedAt = (
  doc: Y.Doc,
  metaType: Y.Map<unknown> | null,
  updatedAt: string,
): void => {
  if (!metaType) {
    return;
  }
  if (metaType.get("updatedAt") === updatedAt && !metaType.has("updated_at")) {
    return;
  }
  doc.transact(() => {
    if (metaType.has("updated_at")) {
      metaType.delete("updated_at");
    }
    if (metaType.get("updatedAt") !== updatedAt) {
      metaType.set("updatedAt", updatedAt);
    }
  }, "hydrate");
};

export const isNoteContentValid = (doc: Y.Doc): boolean => {
  const meta = sharedMap(doc, "meta");
  if (!meta) {
    return false;
  }
  const metaRec = asRecord(meta) ?? {};
  if (!has(metaRec, "title") || !validateNoteTitle(metaRec.title).ok) {
    return false;
  }
  if (!readStrictNoteProjectId(metaRec).valid) {
    return false;
  }
  if (!has(metaRec, "pinned") || !validateNotePinned(metaRec.pinned).ok) {
    return false;
  }
  const bodyValue = readNoteBodyValue(doc);
  if (!validateNoteBody(bodyValue).ok) {
    return false;
  }
  return true;
};

export const isNoteContentTransitionAllowed = (beforeDoc: Y.Doc, afterDoc: Y.Doc): boolean => {
  const beforeMap = sharedMap(beforeDoc, "meta");
  const afterMap = sharedMap(afterDoc, "meta");
  const beforeRec = beforeMap ? (asRecord(beforeMap) ?? {}) : {};
  const afterRec = afterMap ? (asRecord(afterMap) ?? {}) : {};
  if (has(beforeRec, "title") && !has(afterRec, "title")) {
    return false;
  }
  if (
    has(afterRec, "title") &&
    !(has(beforeRec, "title") && valuesEqual(beforeRec.title, afterRec.title)) &&
    !validateNoteTitle(afterRec.title).ok
  ) {
    return false;
  }
  if (has(beforeRec, "pinned") && !has(afterRec, "pinned")) {
    return false;
  }
  if (
    has(afterRec, "pinned") &&
    !(has(beforeRec, "pinned") && valuesEqual(beforeRec.pinned, afterRec.pinned)) &&
    !validateNotePinned(afterRec.pinned).ok
  ) {
    return false;
  }
  const beforeHasProjectId = has(beforeRec, "projectId") || has(beforeRec, "project_id");
  const afterHasProjectId = has(afterRec, "projectId") || has(afterRec, "project_id");
  if (beforeHasProjectId && !afterHasProjectId) {
    return false;
  }
  for (const key of ["projectId", "project_id"] as const) {
    const hadKey = has(beforeRec, key);
    const hasKey = has(afterRec, key);
    if (hadKey && !hasKey) {
      return false;
    }
    if (
      hasKey &&
      !(hadKey && valuesEqual(beforeRec[key], afterRec[key])) &&
      nullableId(afterRec[key]) === undefined
    ) {
      return false;
    }
  }
  if (
    has(afterRec, "projectId") &&
    has(afterRec, "project_id") &&
    !(
      has(beforeRec, "projectId") &&
      has(beforeRec, "project_id") &&
      valuesEqual(beforeRec.projectId, afterRec.projectId) &&
      valuesEqual(beforeRec.project_id, afterRec.project_id)
    ) &&
    nullableId(afterRec.projectId) !== nullableId(afterRec.project_id)
  ) {
    return false;
  }
  const beforeBody = readNoteBodyValue(beforeDoc);
  const afterBody = readNoteBodyValue(afterDoc);
  if (afterBody !== beforeBody && !validateNoteBody(afterBody).ok) {
    return false;
  }
  return true;
};

export const readNoteProjectId = (doc: Y.Doc): string | null | undefined => {
  const meta = sharedMap(doc, "meta");
  if (!meta) {
    return undefined;
  }
  const rec = asRecord(meta) ?? {};
  return readStrictNoteProjectId(rec).value;
};

export const getChangedNoteProjectTargets = (beforeDoc: Y.Doc, afterDoc: Y.Doc): string[] => {
  const beforeMap = sharedMap(beforeDoc, "meta");
  const afterMap = sharedMap(afterDoc, "meta");
  const beforeRec = beforeMap ? (asRecord(beforeMap) ?? {}) : {};
  const afterRec = afterMap ? (asRecord(afterMap) ?? {}) : {};
  const targets: string[] = [];
  for (const key of ["projectId", "project_id"] as const) {
    if (!has(afterRec, key)) {
      continue;
    }
    if (has(beforeRec, key) && valuesEqual(beforeRec[key], afterRec[key])) {
      continue;
    }
    const candidate = nullableId(afterRec[key]);
    if (candidate !== undefined && candidate !== null && !targets.includes(candidate)) {
      targets.push(candidate);
    }
  }
  return targets;
};

const TASK_IMMUTABLE_FIELD_SPECS: readonly (readonly [
  keyof TaskImmutableFields,
  readonly string[],
])[] = [
  ["id", ["id"]],
  ["workspaceId", ["workspaceId", "workspace_id"]],
  ["projectId", ["projectId", "project_id"]],
  ["humanId", ["humanId", "human_id"]],
  ["createdBy", ["createdBy", "created_by"]],
  ["createdAt", ["createdAt", "created_at"]],
];

const readTaskResponsibleUserId = (doc: Y.Doc): string | null => {
  const fields = sharedMap(doc, "fields");
  const record = fields ? (asRecord(fields) ?? {}) : {};
  const raw = pick(record, "responsible", "responsibleUserId", "responsible_user_id");
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
};

const getTaskAssignedUserSet = (doc: Y.Doc): Set<string> => {
  const assigned = new Set<string>(parseStringList(sharedArray(doc, "assignees")));
  const responsible = readTaskResponsibleUserId(doc);
  if (responsible !== null) {
    assigned.add(responsible);
  }
  return assigned;
};

export interface TaskAssignmentTransition {
  readonly added: string[];
  readonly removed: string[];
}

export const diffTaskAssignedUsers = (
  beforeDoc: Y.Doc,
  afterDoc: Y.Doc,
): TaskAssignmentTransition => {
  const beforeAssigned = getTaskAssignedUserSet(beforeDoc);
  const afterAssigned = getTaskAssignedUserSet(afterDoc);
  const added: string[] = [];
  for (const userId of afterAssigned) {
    if (!beforeAssigned.has(userId)) {
      added.push(userId);
    }
  }
  const removed: string[] = [];
  for (const userId of beforeAssigned) {
    if (!afterAssigned.has(userId)) {
      removed.push(userId);
    }
  }
  return { added, removed };
};

export const getAddedTaskAssignedUserIds = (beforeDoc: Y.Doc, afterDoc: Y.Doc): string[] =>
  diffTaskAssignedUsers(beforeDoc, afterDoc).added;

export interface TaskAutomationTriggerFields {
  readonly columnId: string | null;
  readonly completedAt: string | null;
}

export const readTaskAutomationTriggerFields = (doc: Y.Doc): TaskAutomationTriggerFields => {
  const fields = sharedMap(doc, "fields");
  const record = fields ? (asRecord(fields) ?? {}) : {};
  const rawColumn = pick(record, "columnId", "status", "column_id");
  const columnId =
    typeof rawColumn === "string" && rawColumn.trim().length > 0 ? rawColumn.trim() : null;
  const completedAt = nullableString(pick(record, "completedAt", "completed_at")) ?? null;
  return { columnId, completedAt };
};

export const isTaskImmutableFieldsTransitionAllowed = (
  beforeDoc: Y.Doc,
  afterDoc: Y.Doc,
  expected: TaskImmutableFields,
): boolean => {
  if (afterDoc.share.has("fields") && !sharedMap(afterDoc, "fields")) {
    return false;
  }
  const beforeMap = sharedMap(beforeDoc, "fields");
  const afterMap = sharedMap(afterDoc, "fields");
  const beforeRec = beforeMap ? (asRecord(beforeMap) ?? {}) : {};
  const afterRec = afterMap ? (asRecord(afterMap) ?? {}) : {};
  for (const [fieldKey, keys] of TASK_IMMUTABLE_FIELD_SPECS) {
    for (const key of keys) {
      const hadKey = has(beforeRec, key);
      const hasKey = has(afterRec, key);
      if (!hadKey && !hasKey) {
        continue;
      }
      if (hadKey && hasKey && valuesEqual(beforeRec[key], afterRec[key])) {
        continue;
      }
      if (!hasKey || afterRec[key] !== expected[fieldKey]) {
        return false;
      }
    }
  }
  if (afterDoc.share.has("serverOrigin") && !sharedMap(afterDoc, "serverOrigin")) {
    return false;
  }
  const beforeOrigin = sharedMap(beforeDoc, "serverOrigin");
  const afterOrigin = sharedMap(afterDoc, "serverOrigin");
  if (beforeOrigin === null && afterOrigin !== null) {
    return false;
  }
  if (
    beforeOrigin !== null &&
    (afterOrigin === null || !valuesEqual(toPlain(beforeOrigin), toPlain(afterOrigin)))
  ) {
    return false;
  }
  return true;
};

const TASK_MAP_KEYS = new Set(["fields", "fieldValues"]);
const TASK_ARRAY_KEYS = new Set(["assignees", "tagIds", "tags", "checklists", "comments"]);

const clonePlainValue = (value: unknown): unknown => {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (Array.isArray(value)) {
    return value.map(clonePlainValue);
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = clonePlainValue(v);
    }
    return result;
  }
  return value;
};

const cloneYValue = (value: unknown): unknown => {
  if (value instanceof Y.Map) {
    const copy = new Y.Map<unknown>();
    for (const [k, v] of value.entries()) {
      copy.set(k, cloneYValue(v));
    }
    return copy;
  }
  if (value instanceof Y.Array) {
    const copy = new Y.Array<unknown>();
    copy.push(value.toArray().map(cloneYValue));
    return copy;
  }
  if (value instanceof Y.Text) {
    const copy = new Y.Text();
    copy.applyDelta(value.toDelta());
    return copy;
  }
  return clonePlainValue(value);
};

export interface StripServerOriginResult {
  readonly doc: Y.Doc;
  readonly stripped: boolean;
  readonly ownsDoc: boolean;
}

/**
 * Clones a task Y.Doc without its top-level `serverOrigin` map so untrusted
 * snapshots cannot smuggle forged provenance.
 */
export const stripTaskServerOrigin = (source: Y.Doc): StripServerOriginResult => {
  if (!source.share.has("serverOrigin")) {
    return { doc: source, stripped: false, ownsDoc: false };
  }
  const clean = new Y.Doc();
  clean.transact(() => {
    for (const key of source.share.keys()) {
      if (key === "serverOrigin") {
        continue;
      }
      if (TASK_MAP_KEYS.has(key)) {
        const srcMap = sharedMap(source, key);
        if (srcMap) {
          const destMap = clean.getMap(key);
          for (const [k, v] of srcMap.entries()) {
            destMap.set(k, cloneYValue(v));
          }
        }
        continue;
      }
      if (TASK_ARRAY_KEYS.has(key)) {
        const srcArray = sharedArray(source, key);
        if (srcArray) {
          clean.getArray(key).push(srcArray.toArray().map(cloneYValue));
        }
        continue;
      }
      const rawType = source.share.get(key);
      if (rawType instanceof Y.Map) {
        const destMap = clean.getMap(key);
        for (const [k, v] of rawType.entries()) {
          destMap.set(k, cloneYValue(v));
        }
      } else if (rawType instanceof Y.Array) {
        clean.getArray(key).push(rawType.toArray().map(cloneYValue));
      } else if (rawType instanceof Y.Text) {
        clean.getText(key).applyDelta(rawType.toDelta());
      }
    }
  }, "reseed_strip_origin");
  return { doc: clean, stripped: true, ownsDoc: true };
};

const readConsistentImmutableString = (
  fields: Record<string, unknown>,
  camelKey: string,
  snakeKey: string,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } => {
  const hasCamel = has(fields, camelKey) && fields[camelKey] !== undefined;
  const hasSnake = has(fields, snakeKey) && fields[snakeKey] !== undefined;
  if (!hasCamel && !hasSnake) {
    return { ok: true, value: undefined };
  }
  const camelVal = hasCamel ? nonEmptyString(fields[camelKey]) : undefined;
  const snakeVal = hasSnake ? nonEmptyString(fields[snakeKey]) : undefined;
  if (hasCamel && camelVal === undefined) {
    return { ok: false };
  }
  if (hasSnake && snakeVal === undefined) {
    return { ok: false };
  }
  if (hasCamel && hasSnake && camelVal !== snakeVal) {
    return { ok: false };
  }
  return { ok: true, value: camelVal ?? snakeVal };
};

const extractPendingTaskParent = (taskId: string, doc: Y.Doc): string | null => {
  const fieldsType = sharedMap(doc, "fields");
  const fields = fieldsType ? asRecord(fieldsType) : null;
  if (!fields || (!has(fields, "parentId") && !has(fields, "parent_id"))) {
    return null;
  }
  const raw = pick(fields, "parentId", "parent_id");
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed !== taskId ? trimmed : null;
};

const extractPendingTaskMirror = (taskId: string, doc: Y.Doc): string | null => {
  const fieldsType = sharedMap(doc, "fields");
  const fields = fieldsType ? asRecord(fieldsType) : null;
  if (!fields || (!has(fields, "mirrorOfTaskId") && !has(fields, "mirror_of_task_id"))) {
    return null;
  }
  const raw = pick(fields, "mirrorOfTaskId", "mirror_of_task_id");
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed !== taskId ? trimmed : null;
};

export class SyncMaterializer {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly automationEngine: AutomationEngine;
  private readonly notifications: NotificationService;

  constructor(options: SyncMaterializerOptions | DatabaseSync) {
    let providedNotifications: NotificationService | undefined;
    if (typeof (options as DatabaseSync).prepare === "function") {
      this.db = options as DatabaseSync;
      this.now = () => new Date();
    } else {
      const { db, now, notifications } = options as SyncMaterializerOptions;
      this.db = db;
      this.now = now ?? (() => new Date());
      providedNotifications = notifications;
    }
    this.automationEngine = new AutomationEngine({ db: this.db, now: this.now });
    this.notifications =
      providedNotifications ?? new NotificationService({ db: this.db, now: this.now });
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private getWorkspace(id: string): WorkspaceRow | undefined {
    return this.db.prepare("SELECT id, kind FROM workspaces WHERE id = ?").get(id) as unknown as
      WorkspaceRow | undefined;
  }

  private getWorkspaceMeta(id: string): WorkspaceMetaRow | undefined {
    return this.db
      .prepare("SELECT id, name, color, icon, kind FROM workspaces WHERE id = ?")
      .get(id) as unknown as WorkspaceMetaRow | undefined;
  }

  private getProject(id: string): ProjectRow | undefined {
    return this.db
      .prepare(
        "SELECT id, workspace_id, name, color, icon, prefix, description, background, " +
          "archived_at, board_default_group_field, board_done_column_id, created_at, updated_at " +
          "FROM projects WHERE id = ?",
      )
      .get(id) as unknown as ProjectRow | undefined;
  }

  private getTask(id: string): TaskRow | undefined {
    return this.db
      .prepare(
        "SELECT id, project_id, workspace_id, human_id, title, description, column_id, " +
          "priority, color, pinned, due_date, due_time, completed_at, archived_at, created_by, " +
          "responsible_user_id, due_email_origin, due_email_origin_known, responsible_origin, " +
          "responsible_origin_known, parent_id, mirror_of_task_id, place_id, address, latitude, " +
          "longitude, position, created_at, updated_at FROM tasks WHERE id = ?",
      )
      .get(id) as unknown as TaskRow | undefined;
  }

  private getSavedView(id: string): SavedViewRow | undefined {
    return this.db
      .prepare(
        "SELECT id, workspace_id, scope_kind, scope_project_ids, kind, name, grouping_field, " +
          "filters, sort, hidden_columns, column_order, pinned, created_by, created_at, " +
          "updated_at FROM saved_views WHERE id = ?",
      )
      .get(id) as unknown as SavedViewRow | undefined;
  }

  private getNote(id: string): NoteRow | undefined {
    return this.db
      .prepare(
        "SELECT id, workspace_id, project_id, title, body, pinned, created_by, created_at, " +
          "updated_at, archived_at FROM notes WHERE id = ?",
      )
      .get(id) as unknown as NoteRow | undefined;
  }

  private readModelEntityExists(kind: SyncDocumentKind, id: string): boolean {
    switch (kind) {
      case "workspace": {
        return this.getWorkspace(id) !== undefined;
      }
      case "project": {
        const project = this.getProject(id);
        if (!project) {
          return false;
        }
        return this.getWorkspace(project.workspace_id) !== undefined;
      }
      case "task": {
        const task = this.getTask(id);
        if (!task) {
          return false;
        }
        return this.getWorkspace(task.workspace_id) !== undefined;
      }
      case "note": {
        const note = this.getNote(id);
        if (!note) {
          return false;
        }
        return this.getWorkspace(note.workspace_id) !== undefined;
      }
      case "view": {
        const view = this.getSavedView(id);
        if (!view) {
          return false;
        }
        return this.getWorkspace(view.workspace_id) !== undefined;
      }
    }
  }

  private userExists(id: string): boolean {
    return this.db.prepare("SELECT 1 AS ok FROM users WHERE id = ?").get(id) !== undefined;
  }

  private isWorkspaceMember(workspaceId: string, userId: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, userId) !== undefined
    );
  }

  readTaskImmutableFields(taskId: string): TaskImmutableFields | null {
    const task = this.getTask(taskId);
    if (!task) {
      return null;
    }
    return {
      id: task.id,
      workspaceId: task.workspace_id,
      projectId: task.project_id,
      humanId: task.human_id,
      createdBy: task.created_by,
      createdAt: task.created_at,
    };
  }

  readNoteImmutableFields(noteId: string): NoteImmutableFields | null {
    const note = this.getNote(noteId);
    if (!note) {
      return null;
    }
    return {
      id: note.id,
      workspaceId: note.workspace_id,
      createdBy: note.created_by,
      createdAt: note.created_at,
    };
  }

  normalizeNoteImmutableFields(
    noteId: string,
    doc: Y.Doc,
  ): { readonly valid: boolean; readonly changed: boolean } {
    const expected = this.readNoteImmutableFields(noteId);
    if (!expected) {
      return { valid: false, changed: false };
    }
    if (doc.share.has("meta") && !sharedMap(doc, "meta")) {
      return { valid: false, changed: false };
    }
    const meta = sharedMap(doc, "meta");
    if (!meta) {
      return { valid: true, changed: false };
    }
    let changed = false;
    doc.transact(() => {
      const ensureCanonical = (key: string, value: string, ...aliases: string[]): void => {
        for (const alias of aliases) {
          if (meta.has(alias) && meta.get(alias) !== value) {
            meta.delete(alias);
            changed = true;
          }
        }
        if (meta.get(key) !== value) {
          meta.set(key, value);
          changed = true;
        }
      };
      ensureCanonical("workspaceId", expected.workspaceId, "workspace_id");
      ensureCanonical("createdBy", expected.createdBy, "created_by");
      ensureCanonical("createdAt", expected.createdAt, "created_at");
      if (meta.has("id") && meta.get("id") !== expected.id) {
        meta.set("id", expected.id);
        changed = true;
      }
    }, "hydrate");
    return { valid: true, changed };
  }

  normalizeProjectBackground(projectId: string, doc: Y.Doc): { readonly changed: boolean } {
    const project = this.getProject(projectId);
    if (!project) {
      return { changed: false };
    }
    const meta = sharedMap(doc, "meta");
    if (!meta) {
      return { changed: false };
    }
    const hasBackground = meta.has("background");
    if (project.background === null && !hasBackground) {
      return { changed: false };
    }
    if (hasBackground && valuesEqual(meta.get("background"), project.background)) {
      return { changed: false };
    }
    doc.transact(() => {
      meta.set("background", project.background);
    }, "hydrate");
    return { changed: true };
  }

  normalizeTaskImmutableFields(
    taskId: string,
    doc: Y.Doc,
  ): { readonly valid: boolean; readonly changed: boolean } {
    const expected = this.readTaskImmutableFields(taskId);
    if (!expected) {
      return { valid: false, changed: false };
    }
    if (doc.share.has("fields") && !sharedMap(doc, "fields")) {
      return { valid: false, changed: false };
    }
    const fields = sharedMap(doc, "fields");
    if (!fields) {
      return { valid: true, changed: false };
    }
    let changed = false;
    doc.transact(() => {
      const ensureCanonical = (key: string, value: string, ...aliases: string[]): void => {
        for (const alias of aliases) {
          if (fields.has(alias) && fields.get(alias) !== value) {
            fields.delete(alias);
            changed = true;
          }
        }
        if (fields.get(key) !== value) {
          fields.set(key, value);
          changed = true;
        }
      };
      ensureCanonical("projectId", expected.projectId, "project_id");
      ensureCanonical("humanId", expected.humanId, "human_id");
      ensureCanonical("createdBy", expected.createdBy, "created_by");
      ensureCanonical("createdAt", expected.createdAt, "created_at");
      if (fields.has("id") && fields.get("id") !== expected.id) {
        fields.set("id", expected.id);
        changed = true;
      }
      if (fields.has("workspaceId") && fields.get("workspaceId") !== expected.workspaceId) {
        fields.set("workspaceId", expected.workspaceId);
        changed = true;
      }
      if (fields.has("workspace_id") && fields.get("workspace_id") !== expected.workspaceId) {
        fields.delete("workspace_id");
        changed = true;
      }
    }, "hydrate");
    return { valid: true, changed };
  }

  normalizeTaskPlaceId(taskId: string, doc: Y.Doc): { readonly changed: boolean } {
    const task = this.getTask(taskId);
    if (!task) {
      return { changed: false };
    }
    const workspace = this.getWorkspace(task.workspace_id);
    if (!workspace) {
      return { changed: false };
    }
    const fields = sharedMap(doc, "fields");
    if (!fields) {
      return { changed: false };
    }
    const hasPlaceIdAlias = fields.has("place_id");
    const target = task.place_id;
    const needsValueSet = fields.get("placeId") !== target;
    if (!hasPlaceIdAlias && !needsValueSet) {
      return { changed: false };
    }
    doc.transact(() => {
      if (hasPlaceIdAlias) {
        fields.delete("place_id");
      }
      if (needsValueSet) {
        fields.set("placeId", target);
      }
    }, "hydrate");
    return { changed: true };
  }

  normalizeTaskLocationFields(taskId: string, doc: Y.Doc): { readonly changed: boolean } {
    const task = this.getTask(taskId);
    if (!task) {
      return { changed: false };
    }
    const workspace = this.getWorkspace(task.workspace_id);
    if (!workspace) {
      return { changed: false };
    }
    const fields = sharedMap(doc, "fields");
    if (!fields) {
      return { changed: false };
    }

    const deletes: string[] = [];
    const updates: [string, string | number | null][] = [];

    const hasPlaceId = fields.has("placeId");
    const hasPlaceIdAlias = fields.has("place_id");
    if (hasPlaceId || hasPlaceIdAlias) {
      const rawPlaceId =
        hasPlaceId && fields.get("placeId") !== undefined
          ? fields.get("placeId")
          : fields.get("place_id");
      const resolved = this.resolveTaskPlaceId(task.workspace_id, rawPlaceId);
      if (hasPlaceIdAlias) {
        deletes.push("place_id");
      }
      if (!hasPlaceId || fields.get("placeId") !== resolved) {
        updates.push(["placeId", resolved]);
      }
    } else {
      updates.push(["placeId", task.place_id]);
    }

    if (fields.has("address")) {
      const addressResult = validateTaskAddress(fields.get("address"));
      const targetAddress = addressResult.ok ? addressResult.value : task.address;
      if (fields.get("address") !== targetAddress) {
        updates.push(["address", targetAddress]);
      }
    } else {
      updates.push(["address", task.address]);
    }

    const hasLatitude = fields.has("latitude");
    const hasLatAlias = fields.has("lat");
    const hasLongitude = fields.has("longitude");
    const hasLonAlias = fields.has("lon");
    const hasAnyLatitude = hasLatitude || hasLatAlias;
    const hasAnyLongitude = hasLongitude || hasLonAlias;
    if (hasAnyLatitude || hasAnyLongitude) {
      let rawLatitude: unknown = task.latitude;
      if (hasAnyLatitude) {
        rawLatitude =
          hasLatitude && fields.get("latitude") !== undefined
            ? fields.get("latitude")
            : fields.get("lat");
      }
      let rawLongitude: unknown = task.longitude;
      if (hasAnyLongitude) {
        rawLongitude =
          hasLongitude && fields.get("longitude") !== undefined
            ? fields.get("longitude")
            : fields.get("lon");
      }
      const coordinateResult = validateTaskCoordinates(rawLatitude, rawLongitude);
      const targetLatitude = coordinateResult.ok ? coordinateResult.value.latitude : task.latitude;
      const targetLongitude = coordinateResult.ok
        ? coordinateResult.value.longitude
        : task.longitude;
      if (hasLatAlias) {
        deletes.push("lat");
      }
      if (hasLonAlias) {
        deletes.push("lon");
      }
      if (!hasLatitude || fields.get("latitude") !== targetLatitude) {
        updates.push(["latitude", targetLatitude]);
      }
      if (!hasLongitude || fields.get("longitude") !== targetLongitude) {
        updates.push(["longitude", targetLongitude]);
      }
    } else {
      updates.push(["latitude", task.latitude]);
      updates.push(["longitude", task.longitude]);
    }

    if (deletes.length === 0 && updates.length === 0) {
      return { changed: false };
    }
    doc.transact(() => {
      for (const key of deletes) {
        fields.delete(key);
      }
      for (const [key, value] of updates) {
        fields.set(key, value);
      }
    }, "hydrate");
    return { changed: true };
  }

  normalizeTaskColor(taskId: string, doc: Y.Doc): { readonly changed: boolean } {
    const task = this.getTask(taskId);
    if (!task) {
      return { changed: false };
    }
    const fields = sharedMap(doc, "fields");
    if (!fields || !fields.has("color")) {
      return { changed: false };
    }
    const raw = fields.get("color");
    const colorResult = validateTaskColor(raw);
    const targetColor = colorResult.ok ? colorResult.value : task.color;
    if (raw === targetColor) {
      return { changed: false };
    }
    doc.transact(() => {
      fields.set("color", targetColor);
    }, "hydrate");
    return { changed: true };
  }

  normalizeTaskPinned(taskId: string, doc: Y.Doc): { readonly changed: boolean } {
    const task = this.getTask(taskId);
    if (!task) {
      return { changed: false };
    }
    const fields = sharedMap(doc, "fields");
    if (!fields || !fields.has("pinned")) {
      return { changed: false };
    }
    const raw = fields.get("pinned");
    const pinnedResult = validateTaskPinned(raw);
    const targetPinned = pinnedResult.ok ? pinnedResult.value : Number(task.pinned) === 1;
    if (raw === targetPinned) {
      return { changed: false };
    }
    doc.transact(() => {
      fields.set("pinned", targetPinned);
    }, "hydrate");
    return { changed: true };
  }

  normalizeTaskMirrorOfTaskId(taskId: string, doc: Y.Doc): { readonly changed: boolean } {
    const task = this.getTask(taskId);
    if (!task) {
      return { changed: false };
    }
    const fields = sharedMap(doc, "fields");
    if (!fields) {
      return { changed: false };
    }
    const hasCamel = fields.has("mirrorOfTaskId");
    const hasSnake = fields.has("mirror_of_task_id");
    if (!hasCamel && !hasSnake) {
      if (task.mirror_of_task_id === null) {
        return { changed: false };
      }
      doc.transact(() => {
        fields.set("mirrorOfTaskId", task.mirror_of_task_id);
      }, "hydrate");
      return { changed: true };
    }
    let changed = false;
    doc.transact(() => {
      if (hasSnake) {
        fields.delete("mirror_of_task_id");
        changed = true;
      }
      if (!hasCamel || fields.get("mirrorOfTaskId") !== task.mirror_of_task_id) {
        fields.set("mirrorOfTaskId", task.mirror_of_task_id);
        changed = true;
      }
    }, "hydrate");
    return { changed };
  }

  normalizeProjectFieldSettings(projectId: string, doc: Y.Doc): { readonly changed: boolean } {
    const project = this.getProject(projectId);
    if (!project) {
      return { changed: false };
    }
    const workspace = this.getWorkspace(project.workspace_id);
    if (!workspace) {
      return { changed: false };
    }
    const array = sharedArray(doc, "fieldSettings");
    if (!array) {
      return { changed: false };
    }
    const saved = new Map<string, Record<string, unknown>>();
    for (const row of this.readProjectFieldSettingsPlain(projectId)) {
      const fieldId = nonEmptyString(row.fieldId);
      if (fieldId) {
        saved.set(fieldId, row);
      }
    }
    const fieldStmt = this.db.prepare(
      "SELECT 1 AS ok FROM sticker_definitions " +
        "WHERE id = ? AND workspace_id = ? AND archived_at IS NULL",
    );
    const normalized: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const rawEntry of array.toArray()) {
      const record = asRecord(rawEntry);
      if (!record) {
        continue;
      }
      const rawFieldId = pick(record, "fieldId", "id", "field_id");
      if (typeof rawFieldId !== "string") {
        continue;
      }
      const fieldIdResult = validateFieldId(rawFieldId);
      if (!fieldIdResult.ok || rawFieldId !== fieldIdResult.value) {
        continue;
      }
      const fieldId = fieldIdResult.value;
      if (seen.has(fieldId)) {
        continue;
      }
      if (fieldStmt.get(fieldId, project.workspace_id) === undefined) {
        continue;
      }
      const setting = this.resolveProjectFieldSetting(record, fieldId, normalized.length);
      if (setting) {
        normalized.push(setting);
        seen.add(fieldId);
        continue;
      }
      const savedSetting = saved.get(fieldId);
      if (savedSetting) {
        normalized.push({ ...savedSetting });
        seen.add(fieldId);
      }
    }
    if (valuesEqual(toPlain(array), normalized)) {
      return { changed: false };
    }
    doc.transact(() => {
      this.writeProjectFieldSettingsArray(doc, normalized);
    }, "hydrate");
    return { changed: true };
  }

  private resolveProjectFieldSetting(
    record: Record<string, unknown>,
    fieldId: string,
    fallbackPosition: number,
  ): Record<string, unknown> | null {
    const allowedKeys = new Set([
      "fieldId",
      "id",
      "field_id",
      "position",
      "visible",
      "label",
      "color",
      "icon",
      "required",
      "showOnCard",
      "show_on_card",
    ]);
    for (const key of Object.keys(record)) {
      if (!allowedKeys.has(key)) {
        return null;
      }
    }
    const candidate: Record<string, unknown> = { fieldId };
    if (has(record, "position")) {
      candidate.position = record.position;
    }
    if (has(record, "visible")) {
      candidate.visible = record.visible;
    }
    if (has(record, "label")) {
      candidate.label = record.label;
    }
    if (has(record, "color")) {
      candidate.color = record.color;
    }
    if (has(record, "icon")) {
      candidate.icon = record.icon;
    }
    if (has(record, "required")) {
      candidate.required = record.required;
    }
    if (has(record, "showOnCard")) {
      candidate.showOnCard = record.showOnCard;
    } else if (has(record, "show_on_card")) {
      candidate.showOnCard = record.show_on_card;
    }
    const validated = validateProjectFieldSettingInput(candidate);
    if (!validated.ok) {
      return null;
    }
    const setting = validated.value;
    return {
      fieldId,
      position: setting.position ?? fallbackPosition,
      visible: setting.visible ?? true,
      label: setting.label ?? null,
      color: setting.color ?? null,
      icon: setting.icon ?? null,
      required: setting.required ?? false,
      showOnCard: setting.showOnCard ?? true,
    };
  }

  private requiredFieldIds(projectId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT field_id FROM board_automation_required_fields WHERE project_id = ? " +
            "ORDER BY position ASC, field_id ASC",
        )
        .all(projectId) as unknown as { field_id: string }[]
    ).map((row) => row.field_id);
  }

  normalizeTaskFieldValues(taskId: string, doc: Y.Doc): { readonly changed: boolean } {
    const task = this.getTask(taskId);
    if (!task) {
      return { changed: false };
    }
    const workspace = this.getWorkspace(task.workspace_id);
    if (!workspace) {
      return { changed: false };
    }
    const map = sharedMap(doc, "fieldValues");
    if (!map) {
      return { changed: false };
    }
    const saved = this.readTaskFieldValuesMap(task.id);
    const deletes: string[] = [];
    const updates: [string, unknown][] = [];
    for (const [rawFieldId, rawValue] of map.entries()) {
      const fieldId = nonEmptyString(rawFieldId);
      if (!fieldId || rawFieldId !== fieldId) {
        deletes.push(rawFieldId);
        continue;
      }
      const resolved = this.resolveTaskFieldValue(task, fieldId, rawValue);
      if (resolved.status === "skip") {
        deletes.push(fieldId);
        continue;
      }
      if (resolved.status === "invalid") {
        if (has(saved, fieldId)) {
          const savedResolved = this.resolveTaskFieldValue(task, fieldId, saved[fieldId]);
          if (savedResolved.status === "valid" && savedResolved.value !== null) {
            updates.push([fieldId, savedResolved.value]);
          } else {
            deletes.push(fieldId);
          }
        } else {
          deletes.push(fieldId);
        }
        continue;
      }
      if (resolved.value === null) {
        deletes.push(fieldId);
      } else if (!valuesEqual(toPlain(rawValue), resolved.value)) {
        updates.push([fieldId, resolved.value]);
      }
    }
    for (const fieldId of this.requiredFieldIds(task.project_id)) {
      if (!has(saved, fieldId)) {
        continue;
      }
      const savedResolved = this.resolveTaskFieldValue(task, fieldId, saved[fieldId]);
      if (savedResolved.status !== "valid" || savedResolved.value === null) {
        continue;
      }
      const rawPresent = map.has(fieldId);
      const rawValue = rawPresent ? map.get(fieldId) : undefined;
      const rawResolved = rawPresent ? this.resolveTaskFieldValue(task, fieldId, rawValue) : null;
      const rawKept =
        rawResolved !== null && rawResolved.status === "valid" && rawResolved.value !== null;
      if (rawKept) {
        continue;
      }
      for (let index = deletes.length - 1; index >= 0; index -= 1) {
        if (deletes[index] === fieldId) {
          deletes.splice(index, 1);
        }
      }
      for (let index = updates.length - 1; index >= 0; index -= 1) {
        if (updates[index]?.[0] === fieldId) {
          updates.splice(index, 1);
        }
      }
      updates.push([fieldId, savedResolved.value]);
    }
    if (deletes.length === 0 && updates.length === 0) {
      return { changed: false };
    }
    doc.transact(() => {
      for (const key of deletes) {
        map.delete(key);
      }
      for (const [key, value] of updates) {
        map.set(key, value);
      }
    }, "hydrate");
    return { changed: true };
  }

  private resolveTaskFieldValue(
    task: TaskRow,
    fieldId: string,
    rawValue: unknown,
  ):
    | { readonly status: "skip" }
    | { readonly status: "invalid" }
    | { readonly status: "valid"; readonly value: unknown } {
    const field = this.db
      .prepare(
        "SELECT id, workspace_id, type, options, archived_at FROM sticker_definitions WHERE id = ?",
      )
      .get(fieldId) as FieldRow | undefined;
    if (!field || field.workspace_id !== task.workspace_id || field.archived_at !== null) {
      return { status: "skip" };
    }
    const enabled = this.db
      .prepare("SELECT 1 AS ok FROM project_field_settings WHERE project_id = ? AND field_id = ?")
      .get(task.project_id, fieldId);
    if (enabled === undefined) {
      return { status: "skip" };
    }
    const typeResult = validateFieldType(field.type);
    if (!typeResult.ok) {
      return { status: "invalid" };
    }
    const parsedOptions = validateFieldOptions(parseJsonValue(field.options), typeResult.value);
    const options = parsedOptions.ok ? parsedOptions.value : [];
    const validated = validateFieldValue({
      type: typeResult.value,
      options,
      value: toPlain(rawValue),
    });
    if (!validated.ok) {
      return { status: "invalid" };
    }
    if (
      typeResult.value === "person" &&
      validated.value !== null &&
      validated.value !== undefined &&
      (typeof validated.value !== "string" ||
        !this.isWorkspaceMember(task.workspace_id, validated.value))
    ) {
      return { status: "invalid" };
    }
    return { status: "valid", value: validated.value ?? null };
  }

  private columnBelongsToProject(projectId: string, columnId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM columns WHERE id = ? AND project_id = ?")
      .get(columnId, projectId);
    return row !== undefined;
  }

  private resolveTaskPlaceId(workspaceId: string, raw: unknown): string | null {
    if (typeof raw !== "string") {
      return null;
    }
    const candidate = raw.trim();
    if (candidate.length === 0) {
      return null;
    }
    const row = this.db
      .prepare("SELECT 1 AS ok FROM places WHERE id = ? AND workspace_id = ?")
      .get(candidate, workspaceId);
    return row !== undefined ? candidate : null;
  }

  hydrateDocument(
    documentName: string,
    document: Y.Doc,
    options?: HydrateDocumentOptions,
  ): boolean {
    const parsed = parseDocumentName(documentName);
    if (!parsed) {
      return false;
    }
    const syncFromReadModel = options?.syncFromReadModel === true;
    const viewerUserId = options?.viewerUserId;
    switch (parsed.kind) {
      case "workspace":
        return this.hydrateWorkspace(parsed.id, document, syncFromReadModel);
      case "project":
        return this.hydrateProject(parsed.id, document, syncFromReadModel);
      case "task":
        return this.hydrateTask(parsed.id, document, syncFromReadModel, viewerUserId);
      case "view":
        return this.hydrateView(parsed.id, document, syncFromReadModel);
      case "note":
        return this.hydrateNote(parsed.id, document, syncFromReadModel);
      default:
        return false;
    }
  }

  private readWorkspaceMeta(workspaceId: string): Record<string, unknown> | null {
    const row = this.getWorkspaceMeta(workspaceId);
    if (!row) {
      return null;
    }
    return { name: row.name, color: row.color, icon: row.icon };
  }

  private hydrateWorkspace(workspaceId: string, doc: Y.Doc, syncFromReadModel: boolean): boolean {
    const row = this.readWorkspaceMeta(workspaceId);
    if (!row) {
      return false;
    }
    doc.transact(() => {
      const meta = sharedMap(doc, "meta") ?? (doc.share.has("meta") ? null : doc.getMap("meta"));
      if (!meta) {
        return;
      }
      for (const key of ["name", "color", "icon"] as const) {
        const value = row[key];
        if (!meta.has(key)) {
          if (value !== null || syncFromReadModel) {
            if (value !== null) {
              meta.set(key, value);
            }
          }
          continue;
        }
        if (syncFromReadModel && !valuesEqual(toPlain(meta.get(key)), value)) {
          meta.set(key, value);
        }
      }
    }, "hydrate");
    return true;
  }

  private readProjectColumnsPlain(projectId: string): Record<string, unknown>[] {
    const rows = this.db
      .prepare(
        "SELECT id, project_id, workspace_id, name, color, position, is_done_column, hidden, created_at " +
          "FROM columns WHERE project_id = ? ORDER BY position, created_at, id",
      )
      .all(projectId) as unknown as ColumnRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color,
      position: Number(row.position),
      isDoneColumn: Number(row.is_done_column) === 1,
      hidden: Number(row.hidden) === 1,
    }));
  }

  private readProjectRolesRows(projectId: string): RoleRow[] {
    return this.db
      .prepare(
        "SELECT id, project_id, name, preset, builtin, view_project, edit_tasks, " +
          "manage_board, manage_fields, manage_automations, manage_members, comment, own_only " +
          "FROM project_roles WHERE project_id = ? ORDER BY created_at, id",
      )
      .all(projectId) as unknown as RoleRow[];
  }

  private readProjectFieldSettingsRows(projectId: string): ProjectFieldSettingRow[] {
    return this.db
      .prepare(
        "SELECT s.workspace_id, s.project_id, s.field_id, s.position, s.visible, s.label, " +
          "s.color, s.icon, s.required, s.show_on_card FROM project_field_settings s " +
          "JOIN sticker_definitions f ON f.id = s.field_id AND f.workspace_id = s.workspace_id " +
          "WHERE s.project_id = ? AND f.archived_at IS NULL " +
          "ORDER BY s.position ASC, s.created_at ASC, s.field_id ASC",
      )
      .all(projectId) as unknown as ProjectFieldSettingRow[];
  }

  private readProjectFieldSettingsPlain(projectId: string): Record<string, unknown>[] {
    return this.readProjectFieldSettingsRows(projectId).map((row) => ({
      fieldId: row.field_id,
      position: Number(row.position),
      visible: Number(row.visible) === 1,
      label: row.label,
      color: row.color,
      icon: row.icon,
      required: Number(row.required) === 1,
      showOnCard: Number(row.show_on_card) === 1,
    }));
  }

  private writeProjectFieldSettingsArray(
    doc: Y.Doc,
    settings: readonly Record<string, unknown>[],
  ): void {
    const array = sharedArray(doc, "fieldSettings") ?? doc.getArray("fieldSettings");
    if (array.length > 0) {
      array.delete(0, array.length);
    }
    if (settings.length > 0) {
      array.push(
        settings.map((setting) => {
          const map = new Y.Map<unknown>();
          for (const [key, value] of Object.entries(setting)) {
            map.set(key, value);
          }
          return map;
        }),
      );
    }
  }

  private readTaskFieldValuesMap(taskId: string): Record<string, unknown> {
    const rows = this.db
      .prepare(
        "SELECT v.field_id, v.value FROM task_field_values v " +
          "JOIN tasks t ON t.id = v.task_id " +
          "JOIN sticker_definitions f ON f.id = v.field_id AND f.workspace_id = v.workspace_id " +
          "JOIN project_field_settings s ON s.project_id = t.project_id AND s.field_id = v.field_id " +
          "WHERE v.task_id = ? AND f.archived_at IS NULL",
      )
      .all(taskId) as unknown as { field_id: string; value: string }[];
    const result: Record<string, unknown> = {};
    for (const row of rows) {
      const parsed = parseJsonValue(row.value);
      if (parsed !== undefined && parsed !== null) {
        result[row.field_id] = parsed;
      }
    }
    return result;
  }

  private writeTaskFieldValuesMap(doc: Y.Doc, values: Record<string, unknown>): void {
    const map = sharedMap(doc, "fieldValues") ?? doc.getMap("fieldValues");
    map.clear();
    for (const [fieldId, value] of Object.entries(values)) {
      map.set(fieldId, value);
    }
  }

  private roleRowToPlain(row: RoleRow): Record<string, unknown> {
    return {
      id: row.id,
      name: row.name,
      preset: row.preset,
      builtin: Number(row.builtin) === 1,
      flags: {
        view_project: Number(row.view_project) === 1,
        edit_tasks: Number(row.edit_tasks) === 1,
        manage_board: Number(row.manage_board) === 1,
        manage_fields: Number(row.manage_fields) === 1,
        manage_automations: Number(row.manage_automations) === 1,
        manage_members: Number(row.manage_members) === 1,
        comment: Number(row.comment) === 1,
      },
      ownOnly: Number(row.own_only) === 1,
    };
  }

  private writeColumnsArray(doc: Y.Doc, columns: readonly Record<string, unknown>[]): void {
    const array = sharedArray(doc, "columns") ?? doc.getArray("columns");
    if (array.length > 0) {
      array.delete(0, array.length);
    }
    if (columns.length > 0) {
      array.push(
        columns.map((column) => {
          const map = new Y.Map<unknown>();
          for (const [key, value] of Object.entries(column)) {
            map.set(key, value);
          }
          return map;
        }),
      );
    }
  }

  private syncRolesArrayFromRows(doc: Y.Doc, rows: readonly RoleRow[]): boolean {
    const array = sharedArray(doc, "roles");
    if (!array) {
      return false;
    }
    const existingEntries = array.toArray().map(toPlain);
    const byId = new Map<string, RoleRow>();
    for (const row of rows) {
      byId.set(row.id, row);
    }
    const existingIds = new Set<string>();
    const hasBuiltinInDoc = existingEntries.some(
      (entry) =>
        isRecord(entry) &&
        (boolValue(entry.builtin) === true ||
          (typeof entry.preset === "string" && ROLE_PRESETS.has(entry.preset))),
    );
    const nextEntries: Record<string, unknown>[] = [];
    let changed = false;
    for (const entry of existingEntries) {
      if (!isRecord(entry)) {
        changed = true;
        continue;
      }
      const id = nonEmptyString(entry.id);
      if (!id) {
        changed = true;
        continue;
      }
      existingIds.add(id);
      const row = byId.get(id);
      if (!row) {
        changed = true;
        continue;
      }
      const plain = this.roleRowToPlain(row);
      if (!valuesEqual(entry, plain)) {
        changed = true;
      }
      nextEntries.push(plain);
    }
    for (const row of rows) {
      if (existingIds.has(row.id)) {
        continue;
      }
      if (Number(row.builtin) === 1 && !hasBuiltinInDoc) {
        continue;
      }
      nextEntries.push(this.roleRowToPlain(row));
      changed = true;
    }
    if (!changed) {
      return false;
    }
    if (array.length > 0) {
      array.delete(0, array.length);
    }
    if (nextEntries.length > 0) {
      array.push(
        nextEntries.map((entry) => {
          const map = new Y.Map<unknown>();
          for (const [key, value] of Object.entries(entry)) {
            map.set(key, value);
          }
          return map;
        }),
      );
    }
    return true;
  }

  private hydrateProject(projectId: string, doc: Y.Doc, syncFromReadModel: boolean): boolean {
    const project = this.getProject(projectId);
    if (!project) {
      return false;
    }
    const workspace = this.getWorkspace(project.workspace_id);
    if (!workspace) {
      return false;
    }
    const columns = this.readProjectColumnsPlain(projectId);
    const roleRows =
      syncFromReadModel && doc.share.has("roles") ? this.readProjectRolesRows(projectId) : [];

    doc.transact(() => {
      const meta = sharedMap(doc, "meta") ?? (doc.share.has("meta") ? null : doc.getMap("meta"));
      if (meta) {
        const setMeta = (key: string, value: unknown, ...aliases: string[]): void => {
          const present = meta.has(key) || aliases.some((alias) => meta.has(alias));
          if (!present) {
            if (value !== null) {
              meta.set(key, value);
            }
            return;
          }
          if (!syncFromReadModel) {
            return;
          }
          const current = pick(asRecord(meta) ?? {}, key, ...aliases);
          const normalizedCurrent =
            key === "archivedAt" && typeof current === "boolean"
              ? current
                ? (project.archived_at ?? true)
                : null
              : current;
          if (!valuesEqual(normalizedCurrent, value)) {
            for (const alias of aliases) {
              meta.delete(alias);
            }
            meta.set(key, value);
          }
        };
        setMeta("workspaceId", project.workspace_id, "workspace_id");
        setMeta("name", project.name);
        setMeta("color", project.color);
        setMeta("icon", project.icon);
        setMeta("prefix", project.prefix);
        setMeta("description", project.description);
        setMeta("background", project.background);
        setMeta("archivedAt", project.archived_at, "archived_at", "archived");
      }

      const hasNonDefaultBoard =
        project.board_default_group_field !== "status" || project.board_done_column_id !== null;
      const board =
        sharedMap(doc, "board") ??
        (doc.share.has("board") || !hasNonDefaultBoard ? null : doc.getMap("board"));
      if (board) {
        const setBoard = (key: string, value: unknown, ...aliases: string[]): void => {
          const present = board.has(key) || aliases.some((alias) => board.has(alias));
          if (!present) {
            if (value !== null) {
              board.set(key, value);
            }
            return;
          }
          if (!syncFromReadModel) {
            return;
          }
          const current = pick(asRecord(board) ?? {}, key, ...aliases);
          if (!valuesEqual(current, value)) {
            for (const alias of aliases) {
              board.delete(alias);
            }
            board.set(key, value);
          }
        };
        setBoard("defaultGroupField", project.board_default_group_field, "boardDefaultGroupField");
        setBoard("doneColumnId", project.board_done_column_id, "boardDoneColumnId");
      }

      if (!doc.share.has("columns")) {
        if (columns.length > 0) {
          this.writeColumnsArray(doc, columns);
        }
      } else if (syncFromReadModel) {
        const currentColumns = sharedArray(doc, "columns");
        if (currentColumns && !valuesEqual(toPlain(currentColumns), columns)) {
          this.writeColumnsArray(doc, columns);
        }
      }

      if (syncFromReadModel && doc.share.has("roles")) {
        this.syncRolesArrayFromRows(doc, roleRows);
      }

      const fieldSettings = this.readProjectFieldSettingsPlain(projectId);
      if (!doc.share.has("fieldSettings")) {
        if (fieldSettings.length > 0) {
          this.writeProjectFieldSettingsArray(doc, fieldSettings);
        }
      } else if (syncFromReadModel) {
        const currentFieldSettings = sharedArray(doc, "fieldSettings");
        if (currentFieldSettings && !valuesEqual(toPlain(currentFieldSettings), fieldSettings)) {
          this.writeProjectFieldSettingsArray(doc, fieldSettings);
        }
      }
    }, "hydrate");

    return true;
  }

  private readTaskChildren(taskId: string): {
    assignees: string[];
    assigneeOrigins: Record<string, ServerOriginTag>;
    tagIds: string[];
    checklists: Record<string, unknown>[];
    comments: Record<string, unknown>[];
    commentOrigins: Record<string, CommentOriginRecord>;
  } {
    const assigneeRows = this.db
      .prepare(
        "SELECT user_id, origin, origin_known FROM task_assignees " +
          "WHERE task_id = ? ORDER BY created_at, user_id",
      )
      .all(taskId) as unknown as { user_id: string; origin: string; origin_known: number }[];
    const tagRows = this.db
      .prepare("SELECT tag_id FROM task_tags WHERE task_id = ? ORDER BY created_at, tag_id")
      .all(taskId) as unknown as { tag_id: string }[];
    const checklistRows = this.db
      .prepare(
        "SELECT id, task_id, title, position, created_at FROM checklists " +
          "WHERE task_id = ? ORDER BY position, created_at, id",
      )
      .all(taskId) as unknown as ChecklistRow[];
    const itemRows =
      checklistRows.length > 0
        ? (this.db
            .prepare(
              "SELECT id, checklist_id, task_id, title, done, position, created_at " +
                "FROM checklist_items WHERE task_id = ? ORDER BY position, created_at, id",
            )
            .all(taskId) as unknown as ChecklistItemRow[])
        : [];
    const commentRows = this.db
      .prepare(
        "SELECT id, task_id, project_id, content_project_id, body_project_id, mentions_project_id, " +
          "author_id, body, mentions, created_at, edited_at FROM comments WHERE task_id = ? " +
          "ORDER BY created_at, id",
      )
      .all(taskId) as unknown as CommentRow[];

    const itemsByChecklist = new Map<string, ChecklistItemRow[]>();
    for (const item of itemRows) {
      const list = itemsByChecklist.get(item.checklist_id);
      if (list) {
        list.push(item);
      } else {
        itemsByChecklist.set(item.checklist_id, [item]);
      }
    }

    const assigneeOrigins: Record<string, ServerOriginTag> = {};
    for (const row of assigneeRows) {
      assigneeOrigins[row.user_id] = toOriginTag(row.origin, row.origin_known);
    }
    const commentOrigins: Record<string, CommentOriginRecord> = {};
    for (const row of commentRows) {
      commentOrigins[row.id] = {
        projectId: row.project_id ?? null,
        bodyProjectId: row.body_project_id ?? null,
        mentionsProjectId: row.mentions_project_id ?? null,
      };
    }

    return {
      assignees: assigneeRows.map((row) => row.user_id),
      assigneeOrigins,
      tagIds: tagRows.map((row) => row.tag_id),
      checklists: checklistRows.map((row) => ({
        id: row.id,
        title: row.title,
        position: Number(row.position),
        items: (itemsByChecklist.get(row.id) ?? []).map((item) => ({
          id: item.id,
          title: item.title,
          done: Number(item.done) === 1,
          position: Number(item.position),
        })),
      })),
      comments: commentRows.map((row) => ({
        id: row.id,
        authorId: row.author_id,
        body: row.body,
        mentions: parseMentionsArray(row.mentions),
        createdAt: row.created_at,
        editedAt: row.edited_at,
      })),
      commentOrigins,
    };
  }

  private writeStringArray(doc: Y.Doc, name: string, values: readonly string[]): void {
    const array = sharedArray(doc, name) ?? doc.getArray(name);
    if (array.length > 0) {
      array.delete(0, array.length);
    }
    if (values.length > 0) {
      array.push([...values]);
    }
  }

  private writeChecklistsArray(doc: Y.Doc, checklists: readonly Record<string, unknown>[]): void {
    const array = sharedArray(doc, "checklists") ?? doc.getArray("checklists");
    if (array.length > 0) {
      array.delete(0, array.length);
    }
    if (checklists.length > 0) {
      array.push(
        checklists.map((row) => {
          const checklistMap = new Y.Map<unknown>();
          checklistMap.set("id", row.id);
          checklistMap.set("title", row.title);
          checklistMap.set("position", row.position);
          const itemsArray = new Y.Array<Y.Map<unknown>>();
          const nestedItems = Array.isArray(row.items)
            ? (row.items as Record<string, unknown>[])
            : [];
          if (nestedItems.length > 0) {
            itemsArray.push(
              nestedItems.map((item) => {
                const itemMap = new Y.Map<unknown>();
                itemMap.set("id", item.id);
                itemMap.set("title", item.title);
                itemMap.set("done", item.done);
                itemMap.set("position", item.position);
                return itemMap;
              }),
            );
          }
          checklistMap.set("items", itemsArray);
          return checklistMap;
        }),
      );
    }
  }

  private toCommentYMap(row: Record<string, unknown>): Y.Map<unknown> {
    const commentMap = new Y.Map<unknown>();
    commentMap.set("id", row.id);
    commentMap.set("authorId", row.authorId);
    commentMap.set("body", row.body);
    commentMap.set("mentions", row.mentions);
    commentMap.set("createdAt", row.createdAt);
    commentMap.set("editedAt", row.editedAt);
    return commentMap;
  }

  private writeCommentsArray(doc: Y.Doc, comments: readonly Record<string, unknown>[]): void {
    const array = sharedArray(doc, "comments") ?? doc.getArray("comments");
    if (array.length > 0) {
      array.delete(0, array.length);
    }
    if (comments.length > 0) {
      array.push(comments.map((row) => this.toCommentYMap(row)));
    }
  }

  private hydrateView(viewId: string, doc: Y.Doc, syncFromReadModel: boolean): boolean {
    const row = this.getSavedView(viewId);
    if (!row) {
      return false;
    }
    const workspace = this.getWorkspace(row.workspace_id);
    if (!workspace) {
      return false;
    }
    const parseJson = <T>(raw: string, fallback: T): T => {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return fallback;
      }
    };
    doc.transact(() => {
      const meta = sharedMap(doc, "meta") ?? (doc.share.has("meta") ? null : doc.getMap("meta"));
      if (!meta) {
        return;
      }
      const setField = (key: string, value: unknown, ...aliases: string[]): void => {
        const present = meta.has(key) || aliases.some((alias) => meta.has(alias));
        if (!present) {
          if (!syncFromReadModel || value !== null) {
            meta.set(key, value);
          }
          return;
        }
        if (!syncFromReadModel) {
          return;
        }
        const current = pick(asRecord(meta) ?? {}, key, ...aliases);
        if (!valuesEqual(current, value)) {
          for (const alias of aliases) {
            meta.delete(alias);
          }
          meta.set(key, value);
        }
      };
      setField("workspaceId", row.workspace_id, "workspace_id");
      setField("scopeKind", row.scope_kind, "scope_kind");
      setField(
        "scopeProjectIds",
        parseJson<unknown[]>(row.scope_project_ids, []),
        "scope_project_ids",
      );
      setField("kind", row.kind);
      setField("name", row.name);
      setField("groupingField", row.grouping_field, "grouping_field");
      setField("filters", parseJson<Record<string, unknown>>(row.filters, {}));
      setField("sort", parseJson<unknown[]>(row.sort, []));
      setField("hiddenColumns", parseJson<unknown[]>(row.hidden_columns, []), "hidden_columns");
      setField("columnOrder", parseJson<unknown[]>(row.column_order, []), "column_order");
      setField("pinned", Number(row.pinned) === 1);
      setField("createdBy", row.created_by, "created_by");
      setField("createdAt", row.created_at, "created_at");
    }, "hydrate");
    return true;
  }

  private hydrateNote(noteId: string, doc: Y.Doc, syncFromReadModel: boolean): boolean {
    const row = this.getNote(noteId);
    if (!row) {
      return false;
    }
    const workspace = this.getWorkspace(row.workspace_id);
    if (!workspace) {
      return false;
    }
    doc.transact(() => {
      const meta = sharedMap(doc, "meta") ?? (doc.share.has("meta") ? null : doc.getMap("meta"));
      if (meta) {
        const setField = (key: string, value: unknown, ...aliases: string[]): void => {
          const present = meta.has(key) || aliases.some((alias) => meta.has(alias));
          if (!present) {
            if (!syncFromReadModel || value !== null || key === "projectId") {
              meta.set(key, value);
            }
            return;
          }
          if (!syncFromReadModel) {
            return;
          }
          const current = pick(asRecord(meta) ?? {}, key, ...aliases);
          if (!valuesEqual(current, value)) {
            for (const alias of aliases) {
              meta.delete(alias);
            }
            meta.set(key, value);
          }
        };
        setField("workspaceId", row.workspace_id, "workspace_id");
        setField("projectId", row.project_id, "project_id");
        setField("title", row.title);
        setField("pinned", Number(row.pinned) === 1);
        setField("createdBy", row.created_by, "created_by");
        setField("createdAt", row.created_at, "created_at");
        setField("updatedAt", row.updated_at, "updated_at");
        setField("archivedAt", row.archived_at, "archived_at", "archived");
      }

      const bodyText = sharedText(doc, "body");
      const currentBody = bodyText ? bodyText.toString() : "";
      if (syncFromReadModel) {
        if (currentBody !== row.body) {
          const target = bodyText ?? doc.getText("body");
          if (target.length > 0) {
            target.delete(0, target.length);
          }
          if (row.body.length > 0) {
            target.insert(0, row.body);
          }
        }
      } else if (!doc.share.has("body")) {
        if (row.body.length > 0) {
          doc.getText("body").insert(0, row.body);
        }
      }
    }, "hydrate");
    return true;
  }

  private hydrateTask(
    taskId: string,
    doc: Y.Doc,
    syncFromReadModel: boolean,
    viewerUserId?: string,
  ): boolean {
    const task = this.getTask(taskId);
    if (!task) {
      return false;
    }
    const workspace = this.getWorkspace(task.workspace_id);
    if (!workspace) {
      return false;
    }
    const children = this.readTaskChildren(taskId);
    const visibleMirrorOfTaskId = (mirrorOfTaskId: string | null): string | null => {
      if (mirrorOfTaskId === null || viewerUserId === undefined) {
        return mirrorOfTaskId;
      }
      const root = this.getTask(mirrorOfTaskId);
      if (!root) {
        return null;
      }
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: root.project_id,
        userId: viewerUserId,
      });
      if (!permissions) {
        return null;
      }
      return permissions.can("view_project", this.materializerTaskAssigned(root, viewerUserId))
        ? mirrorOfTaskId
        : null;
    };
    const mirrorOfTaskId = visibleMirrorOfTaskId(task.mirror_of_task_id);

    doc.transact(() => {
      const fields =
        sharedMap(doc, "fields") ?? (doc.share.has("fields") ? null : doc.getMap("fields"));
      if (fields) {
        const setField = (key: string, value: unknown, ...aliases: string[]): void => {
          const present = fields.has(key) || aliases.some((alias) => fields.has(alias));
          if (!present) {
            if (!syncFromReadModel || value !== null) {
              fields.set(key, value);
            }
            return;
          }
          if (!syncFromReadModel) {
            return;
          }
          const current = pick(asRecord(fields) ?? {}, key, ...aliases);
          const normalizedCurrent =
            key === "archivedAt" && typeof current === "boolean"
              ? current
                ? (task.archived_at ?? true)
                : null
              : current;
          if (!valuesEqual(normalizedCurrent, value)) {
            for (const alias of aliases) {
              fields.delete(alias);
            }
            fields.set(key, value);
          }
        };
        setField("projectId", task.project_id, "project_id");
        setField("humanId", task.human_id, "human_id");
        setField("title", task.title);
        setField("description", task.description);
        setField("columnId", task.column_id, "status", "column_id");
        setField("priority", task.priority);
        setField("color", task.color);
        setField("pinned", Number(task.pinned) === 1);
        setField("dueDate", task.due_date, "due_date");
        setField("dueTime", task.due_time, "due_time");
        setField("completedAt", task.completed_at, "completed_at");
        setField("archivedAt", task.archived_at, "archived_at", "archived");
        setField("createdBy", task.created_by, "created_by");
        if (fields.has("project_id") && fields.get("project_id") !== task.project_id) {
          fields.delete("project_id");
        }
        if (fields.has("human_id") && fields.get("human_id") !== task.human_id) {
          fields.delete("human_id");
        }
        if (fields.has("created_by") && fields.get("created_by") !== task.created_by) {
          fields.delete("created_by");
        }
        if (fields.has("id") && fields.get("id") !== task.id) {
          fields.set("id", task.id);
        }
        if (fields.has("workspaceId") && fields.get("workspaceId") !== task.workspace_id) {
          fields.set("workspaceId", task.workspace_id);
        }
        if (fields.has("workspace_id") && fields.get("workspace_id") !== task.workspace_id) {
          fields.delete("workspace_id");
        }
        setField(
          "responsible",
          task.responsible_user_id,
          "responsibleUserId",
          "responsible_user_id",
        );
        setField("parentId", task.parent_id, "parent_id");
        setField("mirrorOfTaskId", mirrorOfTaskId, "mirror_of_task_id");
        setField("placeId", task.place_id, "place_id");
        setField("address", task.address);
        setField("latitude", task.latitude, "lat");
        setField("longitude", task.longitude, "lon");
        setField("position", Number(task.position));
        setField("createdAt", task.created_at, "created_at");
        const locationDefaults: readonly [string, unknown, readonly string[]][] = [
          ["placeId", task.place_id, ["place_id"]],
          ["address", task.address, []],
          ["latitude", task.latitude, ["lat"]],
          ["longitude", task.longitude, ["lon"]],
        ];
        for (const [key, value, aliases] of locationDefaults) {
          if (!fields.has(key) && !aliases.some((alias) => fields.has(alias))) {
            fields.set(key, value);
          }
        }
      }

      if (!doc.share.has("assignees")) {
        if (children.assignees.length > 0) {
          this.writeStringArray(doc, "assignees", children.assignees);
        }
      } else if (syncFromReadModel) {
        const current = sharedArray(doc, "assignees");
        if (current && !valuesEqual(parseStringList(current), children.assignees)) {
          this.writeStringArray(doc, "assignees", children.assignees);
        }
      }

      const tagArrayName = doc.share.has("tagIds")
        ? "tagIds"
        : doc.share.has("tags")
          ? "tags"
          : null;
      if (!tagArrayName) {
        if (children.tagIds.length > 0) {
          this.writeStringArray(doc, "tagIds", children.tagIds);
        }
      } else if (syncFromReadModel) {
        const current = sharedArray(doc, tagArrayName);
        if (current && !valuesEqual(parseStringList(current), children.tagIds)) {
          this.writeStringArray(doc, tagArrayName, children.tagIds);
        }
      }

      if (!doc.share.has("checklists")) {
        if (children.checklists.length > 0) {
          this.writeChecklistsArray(doc, children.checklists);
        }
      } else if (syncFromReadModel) {
        const current = sharedArray(doc, "checklists");
        if (current && !valuesEqual(toPlain(current), children.checklists)) {
          this.writeChecklistsArray(doc, children.checklists);
        }
      }

      if (!doc.share.has("comments")) {
        if (children.comments.length > 0) {
          this.writeCommentsArray(doc, children.comments);
        }
      } else if (syncFromReadModel) {
        const current = sharedArray(doc, "comments");
        if (current && !valuesEqual(toPlain(current), children.comments)) {
          this.writeCommentsArray(doc, children.comments);
        }
      }

      const fieldValues = this.readTaskFieldValuesMap(taskId);
      if (!doc.share.has("fieldValues")) {
        if (Object.keys(fieldValues).length > 0) {
          this.writeTaskFieldValuesMap(doc, fieldValues);
        }
      } else if (syncFromReadModel) {
        const currentFieldValues = sharedMap(doc, "fieldValues");
        if (currentFieldValues && !valuesEqual(toPlain(currentFieldValues), fieldValues)) {
          this.writeTaskFieldValuesMap(doc, fieldValues);
        }
      }

      const nextServerOrigin: Record<string, unknown> = {
        notificationOriginsVersion: NOTIFICATION_ORIGINS_SNAPSHOT_VERSION,
        dueEmailOrigin: toOriginTag(task.due_email_origin, task.due_email_origin_known),
        responsibleOrigin: toOriginTag(task.responsible_origin, task.responsible_origin_known),
        assigneeOrigins: children.assigneeOrigins,
        commentOrigins: children.commentOrigins,
        commentOriginsVersion: COMMENT_ORIGINS_SNAPSHOT_VERSION,
      };
      if (!doc.share.has("serverOrigin")) {
        const originMap = doc.getMap("serverOrigin");
        for (const [key, value] of Object.entries(nextServerOrigin)) {
          originMap.set(key, value);
        }
      } else if (syncFromReadModel) {
        const originMap = sharedMap(doc, "serverOrigin");
        if (originMap && !valuesEqual(toPlain(originMap), nextServerOrigin)) {
          for (const [key, value] of Object.entries(nextServerOrigin)) {
            if (!valuesEqual(toPlain(originMap.get(key)), value)) {
              originMap.set(key, value);
            }
          }
          for (const existingKey of [...originMap.keys()]) {
            if (!Object.prototype.hasOwnProperty.call(nextServerOrigin, existingKey)) {
              originMap.delete(existingKey);
            }
          }
        }
      }
    }, "hydrate");

    return true;
  }

  syncTaskServerOriginFromReadModel(taskId: string, doc: Y.Doc): boolean {
    const task = this.getTask(taskId);
    if (!task) {
      return false;
    }
    const workspace = this.getWorkspace(task.workspace_id);
    if (!workspace) {
      return false;
    }
    const children = this.readTaskChildren(taskId);
    const nextServerOrigin: Record<string, unknown> = {
      notificationOriginsVersion: NOTIFICATION_ORIGINS_SNAPSHOT_VERSION,
      dueEmailOrigin: toOriginTag(task.due_email_origin, task.due_email_origin_known),
      responsibleOrigin: toOriginTag(task.responsible_origin, task.responsible_origin_known),
      assigneeOrigins: children.assigneeOrigins,
      commentOrigins: children.commentOrigins,
      commentOriginsVersion: COMMENT_ORIGINS_SNAPSHOT_VERSION,
    };
    let changed = false;
    doc.transact(() => {
      if (!doc.share.has("serverOrigin")) {
        const originMap = doc.getMap("serverOrigin");
        for (const [key, value] of Object.entries(nextServerOrigin)) {
          originMap.set(key, value);
        }
        changed = true;
        return;
      }
      const originMap = sharedMap(doc, "serverOrigin");
      if (!originMap) {
        return;
      }
      for (const [key, value] of Object.entries(nextServerOrigin)) {
        if (!valuesEqual(toPlain(originMap.get(key)), value)) {
          originMap.set(key, value);
          changed = true;
        }
      }
      for (const existingKey of [...originMap.keys()]) {
        if (!Object.prototype.hasOwnProperty.call(nextServerOrigin, existingKey)) {
          originMap.delete(existingKey);
          changed = true;
        }
      }
    }, "hydrate");
    return changed;
  }

  mergeRestCommentsIntoDoc(
    taskId: string,
    baselineDoc: Y.Doc | null,
    currentDoc: Y.Doc,
    mergedDoc: Y.Doc,
  ): boolean {
    const task = this.getTask(taskId);
    if (!task) {
      return false;
    }
    const workspace = this.getWorkspace(task.workspace_id);
    if (!workspace) {
      return false;
    }
    const currSnap = readTaskCommentsSnapshot(currentDoc);
    if (!currSnap.valid) {
      return false;
    }
    const emptyBase = baselineDoc ? null : new Y.Doc();
    let baseSnap: TaskCommentCollectionSnapshot;
    try {
      baseSnap = readTaskCommentsSnapshot(baselineDoc ?? (emptyBase as Y.Doc));
    } finally {
      emptyBase?.destroy();
    }
    if (!baseSnap.valid) {
      return false;
    }

    const sqliteComments = this.readTaskChildren(taskId).comments;
    const sqliteById = new Map<string, Record<string, unknown>>();
    const sqliteSnapById = new Map<string, TaskCommentSnapshot>();
    for (const entry of sqliteComments) {
      const id = nonEmptyString(entry.id);
      if (!id) {
        continue;
      }
      sqliteById.set(id, entry);
      sqliteSnapById.set(id, commentSnapshotFromPlain(entry));
    }

    const restAdded: Record<string, unknown>[] = [];
    for (const [id, entry] of sqliteById) {
      if (!currSnap.byId.has(id) && !baseSnap.byId.has(id)) {
        restAdded.push(entry);
      }
    }

    let changed = false;
    mergedDoc.transact(() => {
      const commentsArray = sharedArray(mergedDoc, "comments");
      if (commentsArray) {
        for (let index = commentsArray.length - 1; index >= 0; index -= 1) {
          const record = asRecord(commentsArray.get(index));
          const id = record ? nonEmptyString(record.id) : undefined;
          if (!id) {
            continue;
          }
          const base = baseSnap.byId.get(id);
          const curr = currSnap.byId.get(id);
          if (!base || !curr || !commentSnapshotsEqual(base, curr)) {
            continue;
          }
          const sqlPlain = sqliteById.get(id);
          if (!sqlPlain) {
            commentsArray.delete(index, 1);
            changed = true;
            continue;
          }
          const sqlSnap = sqliteSnapById.get(id);
          if (sqlSnap && !commentSnapshotsEqual(base, sqlSnap)) {
            commentsArray.delete(index, 1);
            commentsArray.insert(index, [this.toCommentYMap(sqlPlain)]);
            changed = true;
          }
        }
        if (restAdded.length > 0) {
          commentsArray.push(restAdded.map((entry) => this.toCommentYMap(entry)));
          changed = true;
        }
      } else if (restAdded.length > 0 && !mergedDoc.share.has("comments")) {
        this.writeCommentsArray(mergedDoc, restAdded);
        changed = true;
      }
    }, "hydrate");

    return changed;
  }

  syncDocumentFromReadModel(
    documentName: string,
    options?: SyncDocumentFromReadModelOptions,
  ): boolean {
    const parsed = parseDocumentName(documentName);
    if (!parsed) {
      return false;
    }
    const row = this.db
      .prepare(
        "SELECT document_name, state, checksum, updated_at FROM yjs_documents " +
          "WHERE document_name = ?",
      )
      .get(documentName) as unknown as YjsDocumentStateRow | undefined;
    if (!row) {
      if (!options?.createIfMissing || !this.readModelEntityExists(parsed.kind, parsed.id)) {
        return false;
      }
      const freshDoc = new Y.Doc();
      try {
        const hydrated = this.hydrateDocument(documentName, freshDoc, {
          syncFromReadModel: false,
        });
        if (!hydrated) {
          if (options?.throwOnError) {
            throw new SyncSnapshotError(documentName, "hydrate_failed");
          }
          return false;
        }
        const nextState = Y.encodeStateAsUpdate(freshDoc);
        const checksum = syncStateChecksum(nextState);
        const updatedAt = this.nowIso();
        this.db
          .prepare(
            "INSERT INTO yjs_documents (document_name, state, version, checksum, updated_at) " +
              "VALUES (?, ?, 1, ?, ?)",
          )
          .run(documentName, nextState, checksum, updatedAt);
        return true;
      } finally {
        freshDoc.destroy();
      }
    }
    if (!this.readModelEntityExists(parsed.kind, parsed.id)) {
      this.db.prepare("DELETE FROM yjs_documents WHERE document_name = ?").run(documentName);
      return true;
    }
    const decoded = this.decodeStoredState(row);
    if (!decoded.ok) {
      if (options?.throwOnError) {
        throw new SyncSnapshotError(documentName, decoded.reason);
      }
      return false;
    }
    let mutated = false;
    const onUpdate = (): void => {
      mutated = true;
    };
    try {
      decoded.document.on("update", onUpdate);
      const hydrated = this.hydrateDocument(documentName, decoded.document, {
        syncFromReadModel: true,
      });
      if (!hydrated) {
        if (options?.throwOnError) {
          throw new SyncSnapshotError(documentName, "hydrate_failed");
        }
        return false;
      }
      if (!mutated) {
        return false;
      }
      const nextState = Y.encodeStateAsUpdate(decoded.document);
      const checksum = syncStateChecksum(nextState);
      const updatedAt = this.nowIso();
      this.db
        .prepare(
          "UPDATE yjs_documents SET state = ?, version = version + 1, " +
            "checksum = ?, updated_at = ? WHERE document_name = ?",
        )
        .run(nextState, checksum, updatedAt, documentName);
      return true;
    } finally {
      decoded.document.off("update", onUpdate);
      decoded.document.destroy();
    }
  }

  mergeRestChangesIntoDoc(
    documentName: string,
    baselineDoc: Y.Doc,
    currentDoc: Y.Doc,
    mergedDoc: Y.Doc,
  ): MergeRestChangesResult {
    const parsed = parseDocumentName(documentName);
    if (!parsed) {
      return { restApplied: false };
    }
    const readField = (
      map: Record<string, unknown> | null,
      key: string,
      aliases: readonly string[],
    ): { present: boolean; value: unknown } => {
      if (!map) {
        return { present: false, value: undefined };
      }
      if (!has(map, key) && !aliases.some((alias) => has(map, alias))) {
        return { present: false, value: undefined };
      }
      return { present: true, value: pick(map, key, ...aliases) };
    };

    const mergeScalar = (
      targetMap: Y.Map<unknown>,
      baseRec: Record<string, unknown> | null,
      currRec: Record<string, unknown> | null,
      key: string,
      sqliteValue: unknown,
      aliases: readonly string[] = [],
      normalize?: (value: unknown) => unknown,
    ): boolean => {
      const base = readField(baseRec, key, aliases);
      const curr = readField(currRec, key, aliases);
      if (!base.present && !curr.present) {
        if (
          baseRec !== null &&
          currRec !== null &&
          sqliteValue !== null &&
          sqliteValue !== undefined
        ) {
          targetMap.set(key, sqliteValue);
          return true;
        }
        return false;
      }
      if (base.present !== curr.present) {
        return false;
      }
      const baseVal = normalize ? normalize(base.value) : base.value;
      const currVal = normalize ? normalize(curr.value) : curr.value;
      if (!valuesEqual(baseVal, currVal)) {
        return false;
      }
      if (valuesEqual(baseVal, sqliteValue)) {
        return false;
      }
      for (const alias of aliases) {
        targetMap.delete(alias);
      }
      targetMap.set(key, sqliteValue);
      return true;
    };

    let restApplied = false;
    if (parsed.kind === "workspace") {
      const row = this.readWorkspaceMeta(parsed.id);
      if (!row) {
        return { restApplied: false };
      }
      const baseRec = sharedMap(baselineDoc, "meta")
        ? asRecord(sharedMap(baselineDoc, "meta"))
        : null;
      const currRec = sharedMap(currentDoc, "meta")
        ? asRecord(sharedMap(currentDoc, "meta"))
        : null;
      mergedDoc.transact(() => {
        const meta = mergedDoc.getMap("meta");
        for (const key of ["name", "color", "icon"] as const) {
          if (mergeScalar(meta, baseRec, currRec, key, row[key])) {
            restApplied = true;
          }
        }
      }, "hydrate");
      return { restApplied };
    }

    if (parsed.kind === "project") {
      const project = this.getProject(parsed.id);
      if (!project) {
        return { restApplied: false };
      }
      const workspace = this.getWorkspace(project.workspace_id);
      if (!workspace) {
        return { restApplied: false };
      }
      const baseMeta = sharedMap(baselineDoc, "meta")
        ? asRecord(sharedMap(baselineDoc, "meta"))
        : null;
      const currMeta = sharedMap(currentDoc, "meta")
        ? asRecord(sharedMap(currentDoc, "meta"))
        : null;
      const baseBoard = sharedMap(baselineDoc, "board")
        ? asRecord(sharedMap(baselineDoc, "board"))
        : null;
      const currBoard = sharedMap(currentDoc, "board")
        ? asRecord(sharedMap(currentDoc, "board"))
        : null;

      const baseColsType = sharedArray(baselineDoc, "columns");
      const currColsType = sharedArray(currentDoc, "columns");
      const baseCols = baseColsType ? toPlain(baseColsType) : null;
      const currCols = currColsType ? toPlain(currColsType) : null;
      const wsChangedColumns = !valuesEqual(baseCols, currCols);
      const wsChangedRoles =
        readProjectRolesSnapshot(baselineDoc) !== readProjectRolesSnapshot(currentDoc);
      const baseFieldSettingsType = sharedArray(baselineDoc, "fieldSettings");
      const currFieldSettingsType = sharedArray(currentDoc, "fieldSettings");
      const baseFieldSettingsRaw = baseFieldSettingsType ? toPlain(baseFieldSettingsType) : null;
      const currFieldSettingsRaw = currFieldSettingsType ? toPlain(currFieldSettingsType) : null;
      const baseFieldSettingsList = Array.isArray(baseFieldSettingsRaw) ? baseFieldSettingsRaw : [];
      const currFieldSettingsList = Array.isArray(currFieldSettingsRaw) ? currFieldSettingsRaw : [];
      const wsChangedFieldSettings = !valuesEqual(baseFieldSettingsRaw, currFieldSettingsRaw);

      const columns = wsChangedColumns ? null : this.readProjectColumnsPlain(parsed.id);
      const roleRows =
        !wsChangedRoles && baselineDoc.share.has("roles")
          ? this.readProjectRolesRows(parsed.id)
          : null;
      const sqliteFieldSettings = this.readProjectFieldSettingsPlain(parsed.id);

      mergedDoc.transact(() => {
        const meta = mergedDoc.getMap("meta");
        const archivedNorm = (value: unknown): unknown =>
          typeof value === "boolean" ? (value ? project.archived_at : null) : value;
        if (mergeScalar(meta, baseMeta, currMeta, "name", project.name)) {
          restApplied = true;
        }
        if (mergeScalar(meta, baseMeta, currMeta, "color", project.color)) {
          restApplied = true;
        }
        if (mergeScalar(meta, baseMeta, currMeta, "icon", project.icon)) {
          restApplied = true;
        }
        if (mergeScalar(meta, baseMeta, currMeta, "prefix", project.prefix)) {
          restApplied = true;
        }
        if (mergeScalar(meta, baseMeta, currMeta, "description", project.description)) {
          restApplied = true;
        }
        const hasBackground = meta.has("background");
        if (
          (project.background !== null || hasBackground) &&
          (!hasBackground || !valuesEqual(meta.get("background"), project.background))
        ) {
          meta.set("background", project.background);
          restApplied = true;
        }
        if (
          mergeScalar(
            meta,
            baseMeta,
            currMeta,
            "archivedAt",
            project.archived_at,
            ["archived_at", "archived"],
            archivedNorm,
          )
        ) {
          restApplied = true;
        }

        if (baseBoard || currBoard) {
          const board = mergedDoc.getMap("board");
          if (
            mergeScalar(
              board,
              baseBoard,
              currBoard,
              "defaultGroupField",
              project.board_default_group_field,
              ["boardDefaultGroupField"],
            )
          ) {
            restApplied = true;
          }
          if (
            mergeScalar(board, baseBoard, currBoard, "doneColumnId", project.board_done_column_id, [
              "boardDoneColumnId",
            ])
          ) {
            restApplied = true;
          }
        }

        if (columns !== null) {
          if ((baseColsType || columns.length > 0) && !valuesEqual(baseCols ?? [], columns)) {
            this.writeColumnsArray(mergedDoc, columns);
            restApplied = true;
          }
        }

        if (roleRows !== null) {
          if (this.syncRolesArrayFromRows(mergedDoc, roleRows)) {
            restApplied = true;
          }
        }

        if (!wsChangedFieldSettings) {
          if (
            (baseFieldSettingsType || sqliteFieldSettings.length > 0) &&
            !valuesEqual(baseFieldSettingsRaw ?? [], sqliteFieldSettings)
          ) {
            this.writeProjectFieldSettingsArray(mergedDoc, sqliteFieldSettings);
            restApplied = true;
          }
        } else {
          const normalizeSetting = (
            raw: unknown,
            fallbackPosition: number,
          ): { fieldId: string; raw: unknown; normalized: Record<string, unknown> } | null => {
            const record = asRecord(raw);
            if (!record) {
              return null;
            }
            const fieldId = nonEmptyString(pick(record, "fieldId", "id", "field_id"));
            if (!fieldId) {
              return null;
            }
            return {
              fieldId,
              raw: toPlain(raw),
              normalized: {
                fieldId,
                position: intValue(record.position) ?? fallbackPosition,
                visible: boolValue(record.visible) ?? true,
                label: has(record, "label") ? (nullableString(record.label) ?? null) : null,
                color: has(record, "color") ? (nullableString(record.color) ?? null) : null,
                icon: has(record, "icon") ? (nullableString(record.icon) ?? null) : null,
                required: boolValue(record.required) ?? false,
                showOnCard: boolValue(pick(record, "showOnCard", "show_on_card")) ?? true,
              },
            };
          };
          const baseById = new Map<string, Record<string, unknown>>();
          for (let i = 0; i < baseFieldSettingsList.length; i += 1) {
            const entry = normalizeSetting(baseFieldSettingsList[i], i);
            if (entry) {
              baseById.set(entry.fieldId, entry.normalized);
            }
          }
          const sqliteById = new Map<string, Record<string, unknown>>();
          for (const row of sqliteFieldSettings) {
            const fieldId = nonEmptyString(row.fieldId);
            if (fieldId) {
              sqliteById.set(fieldId, row);
            }
          }
          const currIds = new Set<string>();
          const currNormalizedById = new Map<string, Record<string, unknown>>();
          for (let i = 0; i < currFieldSettingsList.length; i += 1) {
            const entry = normalizeSetting(currFieldSettingsList[i], i);
            if (entry) {
              currIds.add(entry.fieldId);
              currNormalizedById.set(entry.fieldId, entry.normalized);
            }
          }
          let mergedChanged = false;
          const mergedSettings: Record<string, unknown>[] = [];
          for (let i = 0; i < currFieldSettingsList.length; i += 1) {
            const entry = normalizeSetting(currFieldSettingsList[i], i);
            if (!entry) {
              const rec = asRecord(currFieldSettingsList[i]);
              if (rec) {
                mergedSettings.push(rec);
              }
              continue;
            }
            const baseNorm = baseById.get(entry.fieldId);
            const currNorm = currNormalizedById.get(entry.fieldId) ?? entry.normalized;
            const sqliteEntry = sqliteById.get(entry.fieldId);
            const fieldWsChanged = !valuesEqual(baseNorm, currNorm);
            const fieldRestChanged = !valuesEqual(baseNorm, sqliteEntry);
            if (!fieldWsChanged && fieldRestChanged) {
              mergedChanged = true;
              if (sqliteEntry) {
                mergedSettings.push(sqliteEntry);
              }
            } else {
              mergedSettings.push(entry.raw as Record<string, unknown>);
            }
          }
          for (const row of sqliteFieldSettings) {
            const fieldId = nonEmptyString(row.fieldId);
            if (fieldId && !currIds.has(fieldId) && !baseById.has(fieldId)) {
              mergedChanged = true;
              mergedSettings.push(row);
            }
          }
          if (mergedChanged) {
            this.writeProjectFieldSettingsArray(mergedDoc, mergedSettings);
            restApplied = true;
          }
        }
      }, "hydrate");

      return {
        restApplied,
        skipProjectColumns: !wsChangedColumns,
        skipProjectRoles: !wsChangedRoles,
        skipProjectFieldSettings: !wsChangedFieldSettings,
      };
    }

    if (parsed.kind === "task") {
      const task = this.getTask(parsed.id);
      if (!task) {
        return { restApplied: false };
      }
      const workspace = this.getWorkspace(task.workspace_id);
      if (!workspace) {
        return { restApplied: false };
      }
      const baseFields = sharedMap(baselineDoc, "fields")
        ? asRecord(sharedMap(baselineDoc, "fields"))
        : null;
      const currFields = sharedMap(currentDoc, "fields")
        ? asRecord(sharedMap(currentDoc, "fields"))
        : null;
      const baseFieldValuesType = sharedMap(baselineDoc, "fieldValues");
      const currFieldValuesType = sharedMap(currentDoc, "fieldValues");
      const baseFieldValues = baseFieldValuesType ? (asRecord(baseFieldValuesType) ?? {}) : {};
      const currFieldValues = currFieldValuesType ? (asRecord(currFieldValuesType) ?? {}) : {};
      const sqliteFieldValues = this.readTaskFieldValuesMap(parsed.id);
      const children = this.readTaskChildren(parsed.id);

      mergedDoc.transact(() => {
        const fields = mergedDoc.getMap("fields");
        const archivedNorm = (value: unknown): unknown =>
          typeof value === "boolean" ? (value ? task.archived_at : null) : value;
        const fieldSpecs: readonly [
          string,
          unknown,
          readonly string[],
          ((v: unknown) => unknown)?,
        ][] = [
          ["title", task.title, []],
          ["description", task.description, []],
          ["columnId", task.column_id, ["status", "column_id"]],
          ["priority", task.priority, []],
          ["color", task.color, []],
          ["pinned", Number(task.pinned) === 1, []],
          ["dueDate", task.due_date, ["due_date"]],
          ["dueTime", task.due_time, ["due_time"]],
          ["completedAt", task.completed_at, ["completed_at"]],
          ["archivedAt", task.archived_at, ["archived_at", "archived"], archivedNorm],
          ["responsible", task.responsible_user_id, ["responsibleUserId", "responsible_user_id"]],
          ["parentId", task.parent_id, ["parent_id"]],
          ["mirrorOfTaskId", task.mirror_of_task_id, ["mirror_of_task_id"]],
          ["placeId", task.place_id, ["place_id"]],
          ["address", task.address, []],
          ["latitude", task.latitude, ["lat"]],
          ["longitude", task.longitude, ["lon"]],
          ["position", Number(task.position), []],
        ];
        for (const [key, sqliteVal, aliases, norm] of fieldSpecs) {
          if (mergeScalar(fields, baseFields, currFields, key, sqliteVal, aliases, norm)) {
            restApplied = true;
          }
        }

        const baseAssigneesType = sharedArray(baselineDoc, "assignees");
        const currAssigneesType = sharedArray(currentDoc, "assignees");
        const baseAssignees = baseAssigneesType ? parseStringList(baseAssigneesType) : null;
        const currAssignees = currAssigneesType ? parseStringList(currAssigneesType) : null;
        if (
          (baseAssigneesType || children.assignees.length > 0) &&
          valuesEqual(baseAssignees, currAssignees) &&
          !valuesEqual(baseAssignees ?? [], children.assignees)
        ) {
          this.writeStringArray(mergedDoc, "assignees", children.assignees);
          restApplied = true;
        }

        const baseTagName = baselineDoc.share.has("tagIds")
          ? "tagIds"
          : baselineDoc.share.has("tags")
            ? "tags"
            : null;
        const currTagName = currentDoc.share.has("tagIds")
          ? "tagIds"
          : currentDoc.share.has("tags")
            ? "tags"
            : null;
        const baseTagsType = baseTagName ? sharedArray(baselineDoc, baseTagName) : null;
        const currTagsType = currTagName ? sharedArray(currentDoc, currTagName) : null;
        const baseTags = baseTagsType ? parseStringList(baseTagsType) : null;
        const currTags = currTagsType ? parseStringList(currTagsType) : null;
        if (
          (baseTagsType || children.tagIds.length > 0) &&
          valuesEqual(baseTags, currTags) &&
          !valuesEqual(baseTags ?? [], children.tagIds)
        ) {
          this.writeStringArray(mergedDoc, baseTagName ?? "tagIds", children.tagIds);
          restApplied = true;
        }

        const baseChecklistsType = sharedArray(baselineDoc, "checklists");
        const currChecklistsType = sharedArray(currentDoc, "checklists");
        const baseChecklists = baseChecklistsType ? toPlain(baseChecklistsType) : null;
        const currChecklists = currChecklistsType ? toPlain(currChecklistsType) : null;
        if (
          (baseChecklistsType || children.checklists.length > 0) &&
          valuesEqual(baseChecklists, currChecklists) &&
          !valuesEqual(baseChecklists ?? [], children.checklists)
        ) {
          this.writeChecklistsArray(mergedDoc, children.checklists);
          restApplied = true;
        }

        const fieldValueKeys = new Set([
          ...Object.keys(baseFieldValues),
          ...Object.keys(currFieldValues),
          ...Object.keys(sqliteFieldValues),
        ]);
        const normalizeTaskFieldVal = (value: unknown): unknown =>
          value === undefined || value === null ? undefined : value;
        for (const fieldId of fieldValueKeys) {
          const baseVal = has(baseFieldValues, fieldId)
            ? normalizeTaskFieldVal(baseFieldValues[fieldId])
            : undefined;
          const currVal = has(currFieldValues, fieldId)
            ? normalizeTaskFieldVal(currFieldValues[fieldId])
            : undefined;
          const sqliteVal = has(sqliteFieldValues, fieldId)
            ? normalizeTaskFieldVal(sqliteFieldValues[fieldId])
            : undefined;
          if (!valuesEqual(baseVal, currVal)) {
            continue;
          }
          if (valuesEqual(baseVal, sqliteVal)) {
            continue;
          }
          const fieldValuesMap = mergedDoc.getMap("fieldValues");
          if (sqliteVal === undefined) {
            fieldValuesMap.delete(fieldId);
          } else {
            fieldValuesMap.set(fieldId, sqliteVal);
          }
          restApplied = true;
        }
      }, "hydrate");

      if (this.mergeRestCommentsIntoDoc(parsed.id, baselineDoc, currentDoc, mergedDoc)) {
        restApplied = true;
      }

      return { restApplied };
    }

    if (parsed.kind === "note") {
      const note = this.getNote(parsed.id);
      if (!note) {
        return { restApplied: false };
      }
      const workspace = this.getWorkspace(note.workspace_id);
      if (!workspace) {
        return { restApplied: false };
      }
      const baseMeta = sharedMap(baselineDoc, "meta")
        ? asRecord(sharedMap(baselineDoc, "meta"))
        : null;
      const currMeta = sharedMap(currentDoc, "meta")
        ? asRecord(sharedMap(currentDoc, "meta"))
        : null;
      const baseBody = sharedText(baselineDoc, "body")?.toString() ?? "";
      const currBody = sharedText(currentDoc, "body")?.toString() ?? "";

      mergedDoc.transact(() => {
        const meta = mergedDoc.getMap("meta");
        const archivedNorm = (value: unknown): unknown =>
          typeof value === "boolean" ? (value ? note.archived_at : null) : value;
        const specs: readonly [
          string,
          unknown,
          readonly string[],
          ((value: unknown) => unknown)?,
        ][] = [
          ["title", note.title, []],
          ["pinned", Number(note.pinned) === 1, []],
          ["projectId", note.project_id, ["project_id"]],
          ["archivedAt", note.archived_at, ["archived_at", "archived"], archivedNorm],
          ["updatedAt", note.updated_at, ["updated_at"]],
        ];
        for (const [key, value, aliases, normalize] of specs) {
          if (mergeScalar(meta, baseMeta, currMeta, key, value, aliases, normalize)) {
            restApplied = true;
          }
        }
        if (baseBody === currBody && baseBody !== note.body) {
          const bodyText = sharedText(mergedDoc, "body") ?? mergedDoc.getText("body");
          if (bodyText.length > 0) {
            bodyText.delete(0, bodyText.length);
          }
          if (note.body.length > 0) {
            bodyText.insert(0, note.body);
          }
          restApplied = true;
        }
      }, "hydrate");
      return { restApplied };
    }

    return { restApplied: false };
  }

  applyDocument(
    documentName: string,
    document: Y.Doc,
    timestamp: string = this.nowIso(),
    options?: ApplyDocumentOptions,
  ): MaterializeDocumentResult {
    const parsed = parseDocumentName(documentName);
    if (!parsed) {
      return { documentName, kind: null, applied: false, reason: "invalid_document_name" };
    }
    const revocations: {
      projectArchived?: string;
      projectRoleUsers?: { projectId: string; userId: string }[];
      taskUnassignedUsers?: { taskId: string; userId: string }[];
      taskTransferred?: string[];
      noteProjectChanged?: string;
      noteArchived?: string;
    } = {};
    const automationState = { applied: false };
    const syncedMirrorTaskIds: string[] = [];
    const effectiveOptions =
      options?.untrustedReseed === true
        ? { ...options, skipAutomations: true, skipNotifications: true }
        : options;
    let reason: string | null = null;
    switch (parsed.kind) {
      case "workspace":
        reason = this.applyWorkspace(parsed.id, document, effectiveOptions);
        break;
      case "project":
        reason = this.applyProject(parsed.id, document, timestamp, effectiveOptions, revocations);
        break;
      case "task":
        reason = this.applyTask(
          parsed.id,
          document,
          timestamp,
          effectiveOptions,
          revocations,
          automationState,
          syncedMirrorTaskIds,
        );
        break;
      case "view":
        reason = this.applyView(parsed.id, document, timestamp, effectiveOptions);
        break;
      case "note":
        reason = this.applyNote(parsed.id, document, timestamp, effectiveOptions, revocations);
        break;
    }
    if (reason !== null) {
      return { documentName, kind: parsed.kind, applied: false, reason };
    }
    const base: MaterializeDocumentResult = {
      documentName,
      kind: parsed.kind,
      applied: true,
      ...(automationState.applied ? { automationsApplied: true } : {}),
      ...(syncedMirrorTaskIds.length > 0 ? { syncedMirrorTaskIds } : {}),
    };
    if (hasRevocations(revocations)) {
      return { ...base, revocations };
    }
    return base;
  }

  materializeDocument(
    documentName: string,
    documentOrState: Y.Doc | Uint8Array,
    timestamp: string = this.nowIso(),
    options?: ApplyDocumentOptions,
  ): MaterializeDocumentResult {
    let document: Y.Doc;
    if (documentOrState instanceof Y.Doc) {
      document = documentOrState;
    } else {
      document = new Y.Doc();
      try {
        Y.applyUpdate(document, documentOrState);
      } catch {
        document.destroy();
        return {
          documentName,
          kind: parseDocumentName(documentName)?.kind ?? null,
          applied: false,
          reason: "invalid_state",
        };
      }
    }
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const result = this.applyDocument(documentName, document, timestamp, options);
        if (result.applied) {
          if (result.automationsApplied) {
            this.hydrateDocument(documentName, document, { syncFromReadModel: true });
            const state = Y.encodeStateAsUpdate(document);
            const checksum = syncStateChecksum(state);
            this.db
              .prepare(
                "INSERT INTO yjs_documents (document_name, state, version, checksum, " +
                  "updated_at) VALUES (?, ?, 1, ?, ?) " +
                  "ON CONFLICT(document_name) DO UPDATE SET " +
                  "state = excluded.state, " +
                  "version = yjs_documents.version + 1, " +
                  "checksum = excluded.checksum, " +
                  "updated_at = excluded.updated_at",
              )
              .run(documentName, state, checksum, timestamp);
          }
          this.db.exec("COMMIT");
        } else {
          this.db.exec("ROLLBACK");
        }
        return result;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // rollback is best-effort
        }
        throw error;
      }
    } finally {
      if (!(documentOrState instanceof Y.Doc)) {
        document.destroy();
      }
    }
  }

  rebuildDocument(
    documentName: string,
    timestamp?: string,
    mirrorOptions?: { readonly mirrorActorUserId?: string } | string,
  ): MaterializeDocumentResult {
    const parsed = parseDocumentName(documentName);
    if (!parsed) {
      return { documentName, kind: null, applied: false, reason: "invalid_document_name" };
    }
    const row = this.db
      .prepare(
        "SELECT document_name, state, checksum, updated_at FROM yjs_documents " +
          "WHERE document_name = ?",
      )
      .get(documentName) as unknown as YjsDocumentStateRow | undefined;
    if (!row) {
      return { documentName, kind: parsed.kind, applied: false, reason: "missing_entity" };
    }
    const decoded = this.decodeStoredState(row);
    if (!decoded.ok) {
      return { documentName, kind: parsed.kind, applied: false, reason: decoded.reason };
    }
    const effectiveTimestamp = timestamp ?? timestampValue(row.updated_at) ?? this.nowIso();
    const mirrorActorUserId =
      typeof mirrorOptions === "string" ? mirrorOptions : mirrorOptions?.mirrorActorUserId;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      try {
        const result = this.applyDocument(documentName, decoded.document, effectiveTimestamp, {
          skipAutomations: true,
          skipNotifications: true,
          ...(mirrorActorUserId !== undefined ? { mirrorActorUserId } : {}),
        });
        if (result.applied) {
          this.db.exec("COMMIT");
        } else {
          this.db.exec("ROLLBACK");
        }
        return result;
      } catch (error) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // rollback is best-effort
        }
        throw error;
      }
    } finally {
      decoded.document.destroy();
    }
  }

  rebuildAll(options?: { readonly mirrorActorUserId?: string }): RebuildResult {
    const rows = this.db
      .prepare("SELECT document_name, state, checksum, updated_at FROM yjs_documents")
      .all() as unknown as YjsDocumentStateRow[];
    const ordered = [...rows].sort((left, right) => {
      const leftKind = parseDocumentName(left.document_name)?.kind ?? "";
      const rightKind = parseDocumentName(right.document_name)?.kind ?? "";
      const kindDiff = (DOCUMENT_ORDER[leftKind] ?? 9) - (DOCUMENT_ORDER[rightKind] ?? 9);
      if (kindDiff !== 0) {
        return kindDiff;
      }
      return left.document_name.localeCompare(right.document_name);
    });
    let applied = 0;
    const skipped: RebuildSkip[] = [];
    const pendingTaskParents: { taskId: string; parentId: string; timestamp: string }[] = [];
    const rebuiltTaskIds: string[] = [];
    const pendingTaskMirrors: {
      taskId: string;
      mirrorOfTaskId: string;
      timestamp: string;
    }[] = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of ordered) {
        const parsed = parseDocumentName(row.document_name);
        if (!parsed) {
          skipped.push({ documentName: row.document_name, reason: "invalid_document_name" });
          continue;
        }
        const decoded = this.decodeStoredState(row);
        if (!decoded.ok) {
          skipped.push({ documentName: row.document_name, reason: decoded.reason });
          continue;
        }
        const timestamp = timestampValue(row.updated_at) ?? this.nowIso();
        this.db.exec("SAVEPOINT materialize_document");
        try {
          const result = this.applyDocument(row.document_name, decoded.document, timestamp, {
            skipAutomations: true,
            skipNotifications: true,
            skipNoteLinks: true,
            ...(options?.mirrorActorUserId !== undefined
              ? { mirrorActorUserId: options.mirrorActorUserId }
              : { skipMirrorSync: true }),
          });
          if (result.applied) {
            this.db.exec("RELEASE SAVEPOINT materialize_document");
            applied += 1;
            if (parsed.kind === "task") {
              rebuiltTaskIds.push(parsed.id);
              const parentId = extractPendingTaskParent(parsed.id, decoded.document);
              if (parentId !== null) {
                pendingTaskParents.push({ taskId: parsed.id, parentId, timestamp });
              }
              const mirrorOfTaskId = extractPendingTaskMirror(parsed.id, decoded.document);
              if (mirrorOfTaskId !== null) {
                pendingTaskMirrors.push({ taskId: parsed.id, mirrorOfTaskId, timestamp });
              }
            }
          } else {
            if (result.reason === "forbidden") {
              throw new HttpError("forbidden", 403);
            }
            this.db.exec("ROLLBACK TO SAVEPOINT materialize_document");
            this.db.exec("RELEASE SAVEPOINT materialize_document");
            skipped.push({
              documentName: row.document_name,
              reason: result.reason ?? "skipped",
            });
          }
        } catch (error) {
          this.db.exec("ROLLBACK TO SAVEPOINT materialize_document");
          this.db.exec("RELEASE SAVEPOINT materialize_document");
          if (error instanceof HttpError) {
            throw error;
          }
          skipped.push({ documentName: row.document_name, reason: "invalid_data" });
        } finally {
          decoded.document.destroy();
        }
      }
      for (const pending of pendingTaskParents) {
        const task = this.getTask(pending.taskId);
        const parent = this.getTask(pending.parentId);
        if (
          task &&
          parent &&
          parent.project_id === task.project_id &&
          task.parent_id !== pending.parentId &&
          validateParent({
            taskId: pending.taskId,
            parentId: pending.parentId,
            getParentId: (id) => this.getTask(id)?.parent_id ?? null,
          }).ok
        ) {
          this.db
            .prepare("UPDATE tasks SET parent_id = ?, updated_at = ? WHERE id = ?")
            .run(pending.parentId, pending.timestamp, pending.taskId);
        }
      }
      const restoredMirrorRoots = new Set<string>();
      const pendingMirrorTaskIds = new Set(pendingTaskMirrors.map((pending) => pending.taskId));
      for (const pending of pendingTaskMirrors) {
        const task = this.getTask(pending.taskId);
        const mirrorTarget = this.getTask(pending.mirrorOfTaskId);
        if (
          !task ||
          !mirrorTarget ||
          mirrorTarget.workspace_id !== task.workspace_id ||
          mirrorTarget.mirror_of_task_id !== null ||
          !validateMirrorOf({
            taskId: pending.taskId,
            mirrorOfTaskId: pending.mirrorOfTaskId,
            getMirrorOfTaskId: (id) => this.getTask(id)?.mirror_of_task_id ?? null,
            hasMirrors: (id) =>
              this.db.prepare("SELECT 1 FROM tasks WHERE mirror_of_task_id = ?").get(id) !==
              undefined,
          }).ok
        ) {
          continue;
        }
        if (task.mirror_of_task_id !== pending.mirrorOfTaskId) {
          const mirrorActorIds =
            options?.mirrorActorUserId !== undefined ? [options.mirrorActorUserId] : [];
          if (
            !canActorsEditMirrorGroups(
              this.db,
              [task.id, pending.mirrorOfTaskId],
              mirrorActorIds,
              task.workspace_id,
            )
          ) {
            throw new HttpError("forbidden", 403);
          }
          this.db
            .prepare("UPDATE tasks SET mirror_of_task_id = ?, updated_at = ? WHERE id = ?")
            .run(pending.mirrorOfTaskId, pending.timestamp, pending.taskId);
        }
        restoredMirrorRoots.add(pending.mirrorOfTaskId);
      }
      for (const taskId of rebuiltTaskIds) {
        const task = this.getTask(taskId);
        if (task) {
          restoredMirrorRoots.add(task.mirror_of_task_id ?? task.id);
        }
      }
      if (options?.mirrorActorUserId === undefined) {
        const hasLinkedTask = this.db.prepare(
          "SELECT 1 FROM tasks WHERE id = ? AND (mirror_of_task_id IS NOT NULL OR " +
            "EXISTS (SELECT 1 FROM tasks AS mirror WHERE mirror.mirror_of_task_id = tasks.id))",
        );
        if (rebuiltTaskIds.some((id) => hasLinkedTask.get(id) !== undefined)) {
          throw new HttpError("forbidden", 403);
        }
      }
      if (options?.mirrorActorUserId !== undefined) {
        for (const rootId of restoredMirrorRoots) {
          const root = this.getTask(rootId);
          if (!root) {
            continue;
          }
          const mirrorIds = (
            this.db
              .prepare("SELECT id FROM tasks WHERE mirror_of_task_id = ? ORDER BY id ASC")
              .all(rootId) as unknown as { id: string }[]
          ).map((row) => row.id);
          const groupTasks = [root, ...mirrorIds.map((id) => this.getTask(id))].filter(
            (row): row is TaskRow => row !== undefined,
          );
          if (groupTasks.length <= 1) {
            continue;
          }
          const rebuiltGroupTasks = groupTasks.filter((task) => rebuiltTaskIds.includes(task.id));
          const candidates = rebuiltGroupTasks.length > 0 ? rebuiltGroupTasks : groupTasks;
          let source = candidates[0]!;
          for (const candidate of candidates.slice(1)) {
            if (
              candidate.updated_at > source.updated_at ||
              (candidate.updated_at === source.updated_at &&
                pendingMirrorTaskIds.has(candidate.id) &&
                !pendingMirrorTaskIds.has(source.id))
            ) {
              source = candidate;
            }
          }
          const syncResult = this.syncMirrorContentToPeers(source.id, source.updated_at, {
            skipAutomations: true,
            skipNotifications: true,
            mirrorActorUserId: options.mirrorActorUserId,
          });
          if (syncResult === "forbidden") {
            throw new HttpError("forbidden", 403);
          }
          for (const peerTaskId of syncResult) {
            this.syncDocumentFromReadModel(`task:${peerTaskId}`, { createIfMissing: true });
          }
        }
      }
      recalculateAllNoteLinks(this.db, this.nowIso());
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // rollback is best-effort
      }
      throw error;
    }
    return { documents: ordered.length, applied, skipped };
  }

  private decodeStoredState(row: YjsDocumentStateRow): DecodedDocumentState {
    if (!(row.state instanceof Uint8Array) || row.state.length === 0) {
      return { ok: false, reason: "invalid_state" };
    }
    const state = new Uint8Array(row.state);
    if (syncStateChecksum(state) !== row.checksum) {
      return { ok: false, reason: "checksum_mismatch" };
    }
    const document = new Y.Doc();
    try {
      Y.applyUpdate(document, state);
    } catch {
      document.destroy();
      return { ok: false, reason: "invalid_state" };
    }
    return { ok: true, document };
  }

  private applyWorkspace(
    workspaceId: string,
    doc: Y.Doc,
    options?: ApplyDocumentOptions,
  ): string | null {
    if (options?.expectedWorkspaceId !== undefined && workspaceId !== options.expectedWorkspaceId) {
      return "workspace_mismatch";
    }
    const row = this.getWorkspace(workspaceId);
    if (!row) {
      return "missing_entity";
    }
    const metaType = sharedMap(doc, "meta");
    if (!metaType) {
      return null;
    }
    const meta = asRecord(metaType);
    if (!meta) {
      return null;
    }
    const sets: string[] = [];
    const values: SqlValue[] = [];
    if (has(meta, "name")) {
      const name = nonEmptyString(meta.name);
      if (name !== undefined) {
        sets.push("name = ?");
        values.push(name);
      }
    }
    if (has(meta, "color")) {
      const color = nullableString(meta.color);
      if (color !== undefined) {
        sets.push("color = ?");
        values.push(color);
      }
    }
    if (has(meta, "icon")) {
      const icon = nullableString(meta.icon);
      if (icon !== undefined) {
        sets.push("icon = ?");
        values.push(icon);
      }
    }
    if (sets.length === 0) {
      return null;
    }
    this.db
      .prepare(`UPDATE workspaces SET ${sets.join(", ")} WHERE id = ?`)
      .run(...values, workspaceId);
    return null;
  }

  private applyProject(
    projectId: string,
    doc: Y.Doc,
    timestamp: string,
    options?: ApplyDocumentOptions,
    revocations?: {
      projectArchived?: string;
      projectRoleUsers?: { projectId: string; userId: string }[];
    },
  ): string | null {
    const metaType = sharedMap(doc, "meta");
    const meta = metaType ? (asRecord(metaType) ?? {}) : {};
    const boardType = sharedMap(doc, "board");
    const board = boardType ? (asRecord(boardType) ?? {}) : {};
    const boardSettings = isRecord(meta.boardSettings) ? meta.boardSettings : null;

    let project = this.getProject(projectId);
    const wasArchived = project ? project.archived_at !== null : false;
    if (!project) {
      const declaredWorkspace = readConsistentImmutableString(meta, "workspaceId", "workspace_id");
      if (!declaredWorkspace.ok) {
        return "invalid_data";
      }
      if (
        options?.expectedWorkspaceId !== undefined &&
        declaredWorkspace.value !== undefined &&
        declaredWorkspace.value !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
      const workspaceId = declaredWorkspace.value ?? options?.expectedWorkspaceId;
      if (!workspaceId) {
        return "missing_entity";
      }
      const workspace = this.getWorkspace(workspaceId);
      if (!workspace) {
        return "missing_entity";
      }
      const name = nonEmptyString(meta.name);
      const prefix = nonEmptyString(meta.prefix);
      if (!name || !prefix) {
        return "missing_entity";
      }
      const defaultGroupField =
        nonEmptyString(
          pick(board, "defaultGroupField", "boardDefaultGroupField") ??
            (boardSettings ? pick(boardSettings, "defaultGroupField") : undefined) ??
            pick(meta, "boardDefaultGroupField"),
        ) ?? "status";
      const doneColumnId = nullableString(
        pick(board, "doneColumnId", "boardDoneColumnId") ??
          (boardSettings ? pick(boardSettings, "doneColumnId") : undefined) ??
          pick(meta, "boardDoneColumnId"),
      );
      const color = nullableString(meta.color) ?? null;
      const icon = nullableString(meta.icon) ?? null;
      const description = nullableString(meta.description) ?? null;
      const background = null;
      const archivedAt = nullableString(pick(meta, "archivedAt", "archived_at")) ?? null;
      this.db
        .prepare(
          "INSERT INTO projects (id, workspace_id, name, color, icon, prefix, description, " +
            "background, archived_at, board_default_group_field, board_done_column_id, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          projectId,
          workspaceId,
          name,
          color,
          icon,
          prefix,
          description,
          background,
          archivedAt,
          defaultGroupField,
          doneColumnId ?? null,
          timestamp,
          timestamp,
        );
      project = this.getProject(projectId);
      if (!project) {
        return "missing_entity";
      }
    } else {
      if (
        options?.expectedWorkspaceId !== undefined &&
        project.workspace_id !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
      if (options?.expectedWorkspaceId !== undefined || options?.untrustedReseed === true) {
        const declaredWorkspace = readConsistentImmutableString(
          meta,
          "workspaceId",
          "workspace_id",
        );
        if (
          !declaredWorkspace.ok ||
          (declaredWorkspace.value !== undefined &&
            declaredWorkspace.value !== project.workspace_id)
        ) {
          return "workspace_mismatch";
        }
      }
      const workspace = this.getWorkspace(project.workspace_id);
      if (!workspace) {
        return "missing_entity";
      }
    }

    const sets: string[] = [];
    const values: SqlValue[] = [];
    const allowMetaChanges = options?.allowMetaChanges !== false;
    if (allowMetaChanges) {
      if (has(meta, "name")) {
        const name = nonEmptyString(meta.name);
        if (name !== undefined) {
          sets.push("name = ?");
          values.push(name);
        }
      }
      if (has(meta, "color")) {
        const color = nullableString(meta.color);
        if (color !== undefined) {
          sets.push("color = ?");
          values.push(color);
        }
      }
      if (has(meta, "icon")) {
        const icon = nullableString(meta.icon);
        if (icon !== undefined) {
          sets.push("icon = ?");
          values.push(icon);
        }
      }
      if (has(meta, "prefix")) {
        const prefix = nonEmptyString(meta.prefix);
        if (prefix !== undefined) {
          sets.push("prefix = ?");
          values.push(prefix);
        }
      }
      if (has(meta, "description")) {
        const description = nullableString(meta.description);
        if (description !== undefined) {
          sets.push("description = ?");
          values.push(description);
        }
      }
    }
    const allowBoardChanges = options?.allowBoardChanges !== false;
    if (allowBoardChanges) {
      if (has(meta, "archivedAt") || has(meta, "archived_at")) {
        const archivedAt = nullableString(pick(meta, "archivedAt", "archived_at"));
        if (archivedAt !== undefined) {
          sets.push("archived_at = ?");
          values.push(archivedAt);
        }
      } else if (has(meta, "archived")) {
        const archived = boolValue(meta.archived);
        if (archived !== undefined) {
          sets.push("archived_at = ?");
          values.push(archived ? (project.archived_at ?? timestamp) : null);
        }
      }
      const defaultGroupField = nonEmptyString(
        pick(board, "defaultGroupField", "boardDefaultGroupField") ??
          (boardSettings ? pick(boardSettings, "defaultGroupField") : undefined) ??
          pick(meta, "boardDefaultGroupField"),
      );
      if (defaultGroupField !== undefined) {
        sets.push("board_default_group_field = ?");
        values.push(defaultGroupField);
      }
      if (
        has(board, "doneColumnId") ||
        has(board, "boardDoneColumnId") ||
        (boardSettings !== null && has(boardSettings, "doneColumnId")) ||
        has(meta, "boardDoneColumnId")
      ) {
        const doneColumnId = nullableString(
          pick(board, "doneColumnId", "boardDoneColumnId") ??
            (boardSettings ? pick(boardSettings, "doneColumnId") : undefined) ??
            pick(meta, "boardDoneColumnId"),
        );
        if (doneColumnId !== undefined) {
          sets.push("board_done_column_id = ?");
          values.push(doneColumnId);
        }
      }
    }
    if (sets.length > 0) {
      sets.push("updated_at = ?");
      values.push(timestamp);
      this.db
        .prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`)
        .run(...values, projectId);
    }

    const syncColumns = allowBoardChanges && options?.syncProjectColumns !== false;
    const syncRoles = options?.allowRoleChanges !== false && options?.syncProjectRoles !== false;
    const syncFieldSettings =
      options?.allowFieldChanges !== false && options?.syncProjectFieldSettings !== false;
    if (syncColumns) {
      this.syncProjectColumns(project, doc, timestamp);
    }
    if (syncRoles) {
      const affectedUsers = this.syncProjectRoles(project, doc, timestamp);
      if (revocations && affectedUsers.length > 0) {
        revocations.projectRoleUsers = affectedUsers.map((userId) => ({
          projectId: project.id,
          userId,
        }));
      }
    }
    if (syncFieldSettings) {
      this.syncProjectFieldSettings(project, doc, timestamp);
    }
    if (allowBoardChanges) {
      this.db
        .prepare(
          "UPDATE projects SET board_done_column_id = NULL, updated_at = ? " +
            "WHERE id = ? AND board_done_column_id IS NOT NULL AND NOT EXISTS (" +
            "SELECT 1 FROM columns WHERE id = projects.board_done_column_id AND project_id = projects.id)",
        )
        .run(timestamp, projectId);
      const updatedProject = this.getProject(projectId);
      if (revocations && !wasArchived && updatedProject && updatedProject.archived_at !== null) {
        revocations.projectArchived = projectId;
      }
    }
    return null;
  }

  private syncProjectColumns(project: ProjectRow, doc: Y.Doc, timestamp: string): void {
    const array = sharedArray(doc, "columns");
    if (!array) {
      return;
    }
    const entries = array.toArray();
    const seen = new Set<string>();
    for (let index = 0; index < entries.length; index += 1) {
      const record = asRecord(entries[index]);
      if (!record) {
        continue;
      }
      const id = nonEmptyString(pick(record, "id", "columnId"));
      if (!id) {
        continue;
      }
      const existing = this.db
        .prepare(
          "SELECT id, project_id, workspace_id, name, color, position, is_done_column, hidden, created_at " +
            "FROM columns WHERE id = ?",
        )
        .get(id) as unknown as ColumnRow | undefined;
      if (existing && existing.project_id !== project.id) {
        continue;
      }
      const name = nonEmptyString(record.name) ?? existing?.name;
      if (!name) {
        continue;
      }
      const color = has(record, "color") ? nullableString(record.color) : (existing?.color ?? null);
      const position = intValue(record.position) ?? existing?.position ?? index;
      const isDone =
        boolValue(pick(record, "isDoneColumn", "is_done_column", "isDone")) ??
        Number(existing?.is_done_column ?? 0) === 1;
      const hidden = boolValue(record.hidden) ?? Number(existing?.hidden ?? 0) === 1;
      if (existing) {
        this.db
          .prepare(
            "UPDATE columns SET name = ?, color = ?, position = ?, is_done_column = ?, " +
              "hidden = ?, updated_at = ? WHERE id = ? AND project_id = ?",
          )
          .run(
            name,
            color ?? null,
            position,
            isDone ? 1 : 0,
            hidden ? 1 : 0,
            timestamp,
            id,
            project.id,
          );
      } else {
        this.db
          .prepare(
            "INSERT INTO columns (id, workspace_id, project_id, name, color, position, " +
              "is_done_column, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            id,
            project.workspace_id,
            project.id,
            name,
            color ?? null,
            position,
            isDone ? 1 : 0,
            hidden ? 1 : 0,
            timestamp,
            timestamp,
          );
      }
      seen.add(id);
    }
    const rows = this.db
      .prepare("SELECT id FROM columns WHERE project_id = ?")
      .all(project.id) as unknown as { id: string }[];
    const remove = this.db.prepare("DELETE FROM columns WHERE id = ? AND project_id = ?");
    for (const row of rows) {
      if (!seen.has(row.id)) {
        remove.run(row.id, project.id);
      }
    }
  }

  private syncProjectRoles(project: ProjectRow, doc: Y.Doc, timestamp: string): string[] {
    const array = sharedArray(doc, "roles");
    if (!array) {
      return [];
    }
    const entries = array.toArray();
    const seen = new Set<string>();
    const changedRoleIds = new Set<string>();
    for (const entry of entries) {
      const record = asRecord(entry);
      if (!record) {
        continue;
      }
      const id = nonEmptyString(record.id);
      if (!id) {
        continue;
      }
      const existing = this.db
        .prepare(
          "SELECT id, project_id, name, preset, builtin, view_project, edit_tasks, " +
            "manage_board, manage_fields, manage_automations, manage_members, comment, own_only " +
            "FROM project_roles WHERE id = ?",
        )
        .get(id) as unknown as RoleRow | undefined;
      if (existing && existing.project_id !== project.id) {
        continue;
      }
      const name = nonEmptyString(record.name) ?? existing?.name;
      if (!name) {
        continue;
      }
      let preset: string | null = null;
      if (has(record, "preset")) {
        const rawPreset = record.preset;
        if (rawPreset !== null && rawPreset !== undefined) {
          if (typeof rawPreset !== "string" || !ROLE_PRESETS.has(rawPreset)) {
            continue;
          }
          preset = rawPreset;
        }
      } else if (existing && existing.preset !== null) {
        preset = existing.preset;
      }
      if (boolValue(record.builtin) === true && preset === null) {
        continue;
      }
      const builtin = preset !== null;
      const flagsSource = isRecord(record.flags) ? record.flags : {};
      const camelAliases: Record<string, string> = {
        viewProject: "view_project",
        editTasks: "edit_tasks",
        manageBoard: "manage_board",
        manageFields: "manage_fields",
        manageAutomations: "manage_automations",
        manageMembers: "manage_members",
      };
      const flagValues: SqlValue[] = [];
      for (const flag of PROJECT_PERMISSION_COLUMNS) {
        const camelKey = Object.entries(camelAliases).find(([, value]) => value === flag)?.[0];
        const raw = pick(flagsSource, flag, ...(camelKey ? [camelKey] : []));
        const fallback = pick(record, flag, ...(camelKey ? [camelKey] : []));
        const existingFlag = existing !== undefined && Number(existing[flag]) === 1;
        flagValues.push((boolValue(raw) ?? boolValue(fallback) ?? existingFlag) ? 1 : 0);
      }
      const visibility = plainString(record.visibility);
      let ownOnly = boolValue(pick(record, "ownOnly", "own_only"));
      if (ownOnly === undefined) {
        if (visibility !== undefined) {
          ownOnly = visibility === "own_tasks";
        } else {
          ownOnly = existing ? Number(existing.own_only) === 1 : false;
        }
      }
      const conflictById = this.db
        .prepare(
          "SELECT id FROM project_roles WHERE project_id = ? AND id <> ? AND name = ? COLLATE NOCASE",
        )
        .get(project.id, id, name) as { id: string } | undefined;
      if (conflictById) {
        continue;
      }
      if (preset !== null) {
        const conflictByPreset = this.db
          .prepare("SELECT id FROM project_roles WHERE project_id = ? AND id <> ? AND preset = ?")
          .get(project.id, id, preset) as { id: string } | undefined;
        if (conflictByPreset) {
          continue;
        }
      }
      if (existing) {
        const permChanged =
          existing.preset !== preset ||
          Number(existing.builtin) !== (builtin ? 1 : 0) ||
          Number(existing.own_only) !== (ownOnly ? 1 : 0) ||
          PROJECT_PERMISSION_COLUMNS.some(
            (flag, idx) => Number(existing[flag]) !== Number(flagValues[idx]),
          );
        if (permChanged) {
          changedRoleIds.add(id);
        }
        this.db
          .prepare(
            "UPDATE project_roles SET name = ?, preset = ?, builtin = ?, view_project = ?, " +
              "edit_tasks = ?, manage_board = ?, manage_fields = ?, manage_automations = ?, " +
              "manage_members = ?, comment = ?, own_only = ?, updated_at = ? " +
              "WHERE id = ? AND project_id = ?",
          )
          .run(
            name,
            preset,
            builtin ? 1 : 0,
            ...flagValues,
            ownOnly ? 1 : 0,
            timestamp,
            id,
            project.id,
          );
      } else {
        this.db
          .prepare(
            "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin, " +
              "view_project, edit_tasks, manage_board, manage_fields, manage_automations, " +
              "manage_members, comment, own_only, created_at, updated_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            id,
            project.workspace_id,
            project.id,
            name,
            preset,
            builtin ? 1 : 0,
            ...flagValues,
            ownOnly ? 1 : 0,
            timestamp,
            timestamp,
          );
      }
      seen.add(id);
    }
    const rows = this.db
      .prepare("SELECT id, builtin FROM project_roles WHERE project_id = ?")
      .all(project.id) as unknown as { id: string; builtin: number }[];
    const referenced = this.db.prepare(
      "SELECT 1 AS ok FROM project_members WHERE project_id = ? AND role_id = ?",
    );
    const remove = this.db.prepare("DELETE FROM project_roles WHERE id = ? AND project_id = ?");
    for (const row of rows) {
      if (seen.has(row.id) || Number(row.builtin) === 1) {
        continue;
      }
      if (referenced.get(project.id, row.id) !== undefined) {
        continue;
      }
      remove.run(row.id, project.id);
    }
    if (changedRoleIds.size === 0) {
      return [];
    }
    const affectedUsers = new Set<string>();
    const findUsers = this.db.prepare(
      "SELECT DISTINCT user_id FROM project_members " +
        "WHERE project_id = ? AND role_id = ? AND user_id IS NOT NULL " +
        "UNION " +
        "SELECT DISTINCT gm.user_id FROM project_members pm " +
        "JOIN group_members gm ON gm.group_id = pm.group_id AND gm.workspace_id = pm.workspace_id " +
        "WHERE pm.project_id = ? AND pm.role_id = ? AND pm.group_id IS NOT NULL",
    );
    for (const roleId of changedRoleIds) {
      const userRows = findUsers.all(project.id, roleId, project.id, roleId) as unknown as {
        user_id: string;
      }[];
      for (const userRow of userRows) {
        affectedUsers.add(userRow.user_id);
      }
    }
    return [...affectedUsers];
  }

  private syncProjectFieldSettings(project: ProjectRow, doc: Y.Doc, timestamp: string): void {
    const array = sharedArray(doc, "fieldSettings");
    if (!array) {
      return;
    }
    const entries = array.toArray();
    const seen = new Set<string>();
    const fieldStmt = this.db.prepare(
      "SELECT id, workspace_id, type, options, archived_at FROM sticker_definitions WHERE id = ?",
    );
    const existingStmt = this.db.prepare(
      "SELECT 1 AS ok FROM project_field_settings WHERE project_id = ? AND field_id = ?",
    );
    for (let index = 0; index < entries.length; index += 1) {
      const record = asRecord(entries[index]);
      if (!record) {
        continue;
      }
      const fieldIdResult = validateFieldId(pick(record, "fieldId", "id", "field_id"));
      if (!fieldIdResult.ok) {
        continue;
      }
      const fieldId = fieldIdResult.value;
      if (seen.has(fieldId)) {
        continue;
      }
      const field = fieldStmt.get(fieldId) as FieldRow | undefined;
      if (!field || field.workspace_id !== project.workspace_id || field.archived_at !== null) {
        continue;
      }
      seen.add(fieldId);
      const candidate: Record<string, unknown> = { fieldId };
      if (has(record, "position")) {
        candidate.position = record.position;
      }
      if (has(record, "visible")) {
        candidate.visible = record.visible;
      }
      if (has(record, "label")) {
        candidate.label = record.label;
      }
      if (has(record, "color")) {
        candidate.color = record.color;
      }
      if (has(record, "icon")) {
        candidate.icon = record.icon;
      }
      if (has(record, "required")) {
        candidate.required = record.required;
      }
      if (has(record, "showOnCard")) {
        candidate.showOnCard = record.showOnCard;
      } else if (has(record, "show_on_card")) {
        candidate.showOnCard = record.show_on_card;
      }
      const validated = validateProjectFieldSettingInput(candidate);
      if (!validated.ok) {
        continue;
      }
      const setting = validated.value;
      const position = setting.position ?? index;
      const visible = setting.visible ?? true;
      const label = setting.label ?? null;
      const color = setting.color ?? null;
      const icon = setting.icon ?? null;
      const required = setting.required ?? false;
      const showOnCard = setting.showOnCard ?? true;
      if (existingStmt.get(project.id, fieldId) !== undefined) {
        this.db
          .prepare(
            "UPDATE project_field_settings SET position = ?, visible = ?, label = ?, color = ?, " +
              "icon = ?, required = ?, show_on_card = ?, updated_at = ? " +
              "WHERE project_id = ? AND field_id = ?",
          )
          .run(
            position,
            visible ? 1 : 0,
            label,
            color,
            icon,
            required ? 1 : 0,
            showOnCard ? 1 : 0,
            timestamp,
            project.id,
            fieldId,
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
            project.id,
            fieldId,
            position,
            visible ? 1 : 0,
            label,
            color,
            icon,
            required ? 1 : 0,
            showOnCard ? 1 : 0,
            timestamp,
            timestamp,
          );
      }
    }
    const rows = this.db
      .prepare("SELECT field_id FROM project_field_settings WHERE project_id = ?")
      .all(project.id) as unknown as { field_id: string }[];
    const remove = this.db.prepare(
      "DELETE FROM project_field_settings WHERE project_id = ? AND field_id = ?",
    );
    for (const row of rows) {
      if (!seen.has(row.field_id)) {
        remove.run(project.id, row.field_id);
      }
    }
  }

  private loadTaskAssigneeIds(taskId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY created_at ASC, user_id ASC",
        )
        .all(taskId) as unknown as { user_id: string }[]
    ).map((row) => row.user_id);
  }

  private loadTaskTagIds(taskId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT tt.tag_id FROM task_tags tt JOIN tags t ON t.id = tt.tag_id " +
            "WHERE tt.task_id = ? AND t.workspace_id = (SELECT workspace_id FROM tasks WHERE id = ?) " +
            "ORDER BY t.name COLLATE NOCASE ASC, t.id ASC",
        )
        .all(taskId, taskId) as unknown as { tag_id: string }[]
    ).map((row) => row.tag_id);
  }

  private readProjectEnabledFieldIds(projectId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT s.field_id FROM project_field_settings s " +
            "JOIN sticker_definitions f ON f.id = s.field_id AND f.workspace_id = s.workspace_id " +
            "WHERE s.project_id = ? AND f.archived_at IS NULL ORDER BY s.field_id ASC",
        )
        .all(projectId) as unknown as { field_id: string }[]
    ).map((row) => row.field_id);
  }

  shouldRedactTaskMirror(taskId: string, userId: string): boolean {
    const task = this.getTask(taskId);
    if (!task || task.mirror_of_task_id === null) {
      return false;
    }
    const root = this.getTask(task.mirror_of_task_id);
    if (!root) {
      return false;
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId: root.project_id,
      userId,
    });
    if (!permissions) {
      return true;
    }
    return !permissions.can("view_project", this.materializerTaskAssigned(root, userId));
  }

  private materializerTaskAssigned(row: TaskRow, userId: string): boolean {
    if (row.responsible_user_id === userId) {
      return true;
    }
    return (
      this.db
        .prepare("SELECT 1 AS ok FROM task_assignees WHERE task_id = ? AND user_id = ?")
        .get(row.id, userId) !== undefined
    );
  }

  private buildMirrorSnapshot(row: TaskRow): MirrorTaskSnapshot {
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      project_id: row.project_id,
      title: row.title,
      description: row.description,
      priority: row.priority,
      due_date: row.due_date,
      due_time: row.due_time,
      color: row.color,
      responsible_user_id: row.responsible_user_id,
      mirror_of_task_id: row.mirror_of_task_id,
      assignees: this.loadTaskAssigneeIds(row.id),
      tags: this.loadTaskTagIds(row.id),
      fieldValues: this.readTaskFieldValuesMap(row.id),
      enabledFieldIds: this.readProjectEnabledFieldIds(row.project_id),
    };
  }

  canEditMirrorGroup(taskId: string, actorId: string): boolean {
    const source = this.getTask(taskId);
    if (!source) {
      return false;
    }
    return canActorsEditMirrorGroups(this.db, [taskId], [actorId], source.workspace_id);
  }

  private syncMirrorContentToPeers(
    taskId: string,
    timestamp: string,
    options?: ApplyDocumentOptions,
    revocations?: {
      taskUnassignedUsers?: { taskId: string; userId: string }[];
    },
    patch?: MirrorContentPatch,
  ): string[] | "forbidden" {
    const source = this.getTask(taskId);
    if (!source) {
      return [];
    }
    const group = getMirrorGroupTaskRows(this.db, source.id);
    if (group.length <= 1) {
      return [];
    }
    const actorId = options?.mirrorActorUserId;
    const actorIds = options?.mirrorActorUserIds ?? (actorId !== undefined ? [actorId] : []);
    if (!canActorsEditMirrorGroups(this.db, [source.id], actorIds, source.workspace_id)) {
      return "forbidden";
    }
    const effectivePatch = patch ?? buildMirrorContentPatch(null, this.buildMirrorSnapshot(source));
    if (Object.keys(effectivePatch).length === 0) {
      return [];
    }
    const peers = group.filter((row) => row.id !== source.id);
    const insertActivity = this.db.prepare(
      "INSERT INTO activity_events (id, workspace_id, project_id, task_id, task_ref_id, actor_id, " +
        "type, changes, source, operation_id, mcp_token_id, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, 'task_updated', ?, 'user', NULL, NULL, ?)",
    );
    const removedAssignedUsers = revocations
      ? (revocations.taskUnassignedUsers ?? (revocations.taskUnassignedUsers = []))
      : undefined;
    return applyMirrorContentPatch({
      db: this.db,
      peers,
      source,
      patch: effectivePatch,
      validateFieldValues: (peerId, entries) =>
        this.automationEngine.assertRequiredFieldsNotCleared(peerId, entries, false),
      timestamp,
      assigneeOrigin: "user",
      filterAssigneesByWorkspace: true,
      filterTagsByWorkspace: true,
      removedAssignedUsers,
      recordActivity:
        options?.skipAutomations !== true
          ? (peer, changes) => {
              insertActivity.run(
                randomUUID(),
                peer.workspace_id,
                peer.project_id,
                peer.id,
                peer.id,
                actorId ?? null,
                JSON.stringify(changes),
                timestamp,
              );
            }
          : undefined,
    });
  }

  private applyTask(
    taskId: string,
    doc: Y.Doc,
    timestamp: string,
    options?: ApplyDocumentOptions,
    revocations?: {
      taskUnassignedUsers?: { taskId: string; userId: string }[];
      taskTransferred?: string[];
    },
    automationState?: { applied: boolean },
    syncedMirrorTaskIds?: string[],
  ): string | null {
    const fieldsType = sharedMap(doc, "fields");
    const fields = fieldsType ? (asRecord(fieldsType) ?? {}) : {};
    let task = this.getTask(taskId);
    const wasExisting = task !== undefined;
    const previousColumnId = task?.column_id ?? null;
    const previousCompletedAt = task?.completed_at ?? null;
    const previousAssignedUsers = new Set<string>();
    if (task) {
      if (task.responsible_user_id) {
        previousAssignedUsers.add(task.responsible_user_id);
      }
      const existingAssignees = this.db
        .prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
        .all(taskId) as unknown as { user_id: string }[];
      for (const row of existingAssignees) {
        previousAssignedUsers.add(row.user_id);
      }
    }
    const previousSnapshot = task ? this.buildMirrorSnapshot(task) : null;
    if (!task) {
      if (has(fields, "id") && fields.id !== undefined && nonEmptyString(fields.id) !== taskId) {
        return "invalid_data";
      }
      const projectIdField = readConsistentImmutableString(fields, "projectId", "project_id");
      if (!projectIdField.ok) {
        return "invalid_data";
      }
      const projectId = projectIdField.value;
      if (!projectId) {
        return "missing_entity";
      }
      const project = this.getProject(projectId);
      if (!project) {
        return "missing_entity";
      }
      const declaredWorkspace = readConsistentImmutableString(
        fields,
        "workspaceId",
        "workspace_id",
      );
      if (
        !declaredWorkspace.ok ||
        (declaredWorkspace.value !== undefined && declaredWorkspace.value !== project.workspace_id)
      ) {
        return "invalid_data";
      }
      if (
        options?.expectedWorkspaceId !== undefined &&
        project.workspace_id !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
      const workspace = this.getWorkspace(project.workspace_id);
      if (!workspace) {
        return "missing_entity";
      }
      const humanIdField = readConsistentImmutableString(fields, "humanId", "human_id");
      const createdByField = readConsistentImmutableString(fields, "createdBy", "created_by");
      if (!humanIdField.ok || !createdByField.ok) {
        return "invalid_data";
      }
      const humanId = humanIdField.value;
      const title = nonEmptyString(fields.title);
      const createdBy = createdByField.value;
      if (!humanId || !title || !createdBy || !this.userExists(createdBy)) {
        return "missing_entity";
      }
      const columnIdRaw = pick(fields, "columnId", "status", "column_id");
      const columnId =
        typeof columnIdRaw === "string" && this.columnBelongsToProject(projectId, columnIdRaw)
          ? columnIdRaw
          : null;
      const priorityRaw = plainString(fields.priority);
      const priority = priorityRaw && TASK_PRIORITIES.has(priorityRaw) ? priorityRaw : "none";
      const responsibleRaw = pick(
        fields,
        "responsible",
        "responsibleUserId",
        "responsible_user_id",
      );
      const responsibleCandidate = typeof responsibleRaw === "string" ? responsibleRaw.trim() : "";
      const responsible =
        responsibleCandidate.length > 0 &&
        this.isWorkspaceMember(project.workspace_id, responsibleCandidate)
          ? responsibleCandidate
          : null;
      const parentRaw = pick(fields, "parentId", "parent_id");
      let parentId: string | null = null;
      if (typeof parentRaw === "string" && parentRaw !== taskId) {
        const parentCandidate = parentRaw.trim();
        const parent = this.getTask(parentCandidate);
        if (
          parent &&
          parent.project_id === projectId &&
          validateParent({
            taskId,
            parentId: parentCandidate,
            getParentId: (id) => this.getTask(id)?.parent_id ?? null,
          }).ok
        ) {
          parentId = parentCandidate;
        }
      }
      const placeId = this.resolveTaskPlaceId(
        project.workspace_id,
        pick(fields, "placeId", "place_id"),
      );
      const addressResult = validateTaskAddress(fields.address);
      const address = addressResult.ok ? addressResult.value : null;
      const coordinateResult = validateTaskCoordinates(
        pick(fields, "latitude", "lat"),
        pick(fields, "longitude", "lon"),
      );
      const dueDateResult = validateDueDate(pick(fields, "dueDate", "due_date"));
      const dueDate = dueDateResult.ok ? dueDateResult.value : null;
      const colorResult = validateTaskColor(fields.color);
      const color = colorResult.ok ? colorResult.value : null;
      const pinnedResult = validateTaskPinned(fields.pinned);
      const pinned = pinnedResult.ok ? pinnedResult.value : false;
      const latitude = coordinateResult.ok ? coordinateResult.value.latitude : null;
      const longitude = coordinateResult.ok ? coordinateResult.value.longitude : null;
      const createdAt = timestampValue(pick(fields, "createdAt", "created_at")) ?? timestamp;
      const isRebuild = options?.skipAutomations === true;
      const isUntrustedReseed = options?.untrustedReseed === true;
      const serverOrigin = isUntrustedReseed ? null : readTaskServerOrigin(doc);
      const trustedOrigin =
        serverOrigin !== null &&
        serverOrigin.notificationOriginsVersion === NOTIFICATION_ORIGINS_SNAPSHOT_VERSION;
      const dueOrigin = isUntrustedReseed
        ? { origin: "user" as const, known: 0 }
        : isRebuild && trustedOrigin
          ? toDbOrigin(serverOrigin.dueEmailOrigin)
          : { origin: "user" as const, known: isRebuild ? 0 : 1 };
      const responsibleOrigin = isUntrustedReseed
        ? { origin: "user" as const, known: 0 }
        : isRebuild && trustedOrigin
          ? toDbOrigin(serverOrigin.responsibleOrigin)
          : { origin: "user" as const, known: isRebuild ? 0 : 1 };
      const mirrorRaw = pick(fields, "mirrorOfTaskId", "mirror_of_task_id");
      let mirrorOfTaskId: string | null = null;
      if (typeof mirrorRaw === "string" && mirrorRaw.trim().length > 0) {
        const candidate = mirrorRaw.trim();
        const mirrorTarget = this.getTask(candidate);
        if (
          mirrorTarget &&
          mirrorTarget.workspace_id === project.workspace_id &&
          mirrorTarget.mirror_of_task_id === null &&
          validateMirrorOf({
            taskId,
            mirrorOfTaskId: candidate,
            getMirrorOfTaskId: (id) => this.getTask(id)?.mirror_of_task_id ?? null,
            hasMirrors: (id) =>
              this.db.prepare("SELECT 1 FROM tasks WHERE mirror_of_task_id = ?").get(id) !==
              undefined,
          }).ok
        ) {
          mirrorOfTaskId = candidate;
        }
      }
      if (isRebuild && mirrorOfTaskId !== null) {
        const actorIds =
          options?.mirrorActorUserIds ??
          (options?.mirrorActorUserId !== undefined ? [options.mirrorActorUserId] : []);
        if (!canActorsEditMirrorGroups(this.db, [mirrorOfTaskId], actorIds, project.workspace_id)) {
          return "forbidden";
        }
      }
      this.db
        .prepare(
          "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, description, " +
            "column_id, priority, color, pinned, due_date, due_time, completed_at, archived_at, " +
            "created_by, responsible_user_id, due_email_origin, due_email_origin_known, " +
            "responsible_origin, responsible_origin_known, parent_id, mirror_of_task_id, " +
            "place_id, address, latitude, longitude, position, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
            "?, ?, ?, ?)",
        )
        .run(
          taskId,
          project.workspace_id,
          projectId,
          humanId,
          title,
          plainString(fields.description) ?? "",
          columnId,
          priority,
          color,
          pinned ? 1 : 0,
          dueDate,
          nullableString(pick(fields, "dueTime", "due_time")) ?? null,
          nullableString(pick(fields, "completedAt", "completed_at")) ?? null,
          nullableString(pick(fields, "archivedAt", "archived_at")) ?? null,
          createdBy,
          responsible,
          dueOrigin.origin,
          dueOrigin.known,
          responsibleOrigin.origin,
          responsibleOrigin.known,
          parentId,
          mirrorOfTaskId,
          placeId,
          address,
          latitude,
          longitude,
          intValue(fields.position) ?? 0,
          createdAt,
          timestamp,
        );
      const importedNumber = parseHumanIdNumber(project.prefix, humanId);
      if (importedNumber !== null) {
        this.db
          .prepare(
            "INSERT INTO project_task_counters (project_id, last_number) VALUES (?, ?) " +
              "ON CONFLICT(project_id) DO UPDATE " +
              "SET last_number = MAX(last_number, excluded.last_number)",
          )
          .run(projectId, importedNumber);
      }
      task = this.getTask(taskId);
      if (!task) {
        return "missing_entity";
      }
      if (options?.skipAutomations) {
        if (isUntrustedReseed) {
          this.db
            .prepare(
              "UPDATE activity_events SET task_id = ? " +
                "WHERE task_ref_id = ? AND workspace_id = ? AND task_id IS NULL",
            )
            .run(taskId, taskId, project.workspace_id);
        } else {
          this.db
            .prepare(
              "UPDATE activity_events SET task_id = ? WHERE task_ref_id = ? AND task_id IS NULL",
            )
            .run(taskId, taskId);
        }
      }
    } else {
      if (
        options?.expectedWorkspaceId !== undefined &&
        task.workspace_id !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
      if (options?.untrustedReseed === true) {
        const declaredProject = readConsistentImmutableString(fields, "projectId", "project_id");
        const declaredWorkspace = readConsistentImmutableString(
          fields,
          "workspaceId",
          "workspace_id",
        );
        if (
          !declaredProject.ok ||
          (declaredProject.value !== undefined && declaredProject.value !== task.project_id) ||
          !declaredWorkspace.ok ||
          (declaredWorkspace.value !== undefined && declaredWorkspace.value !== task.workspace_id)
        ) {
          return "workspace_mismatch";
        }
      }
      const workspace = this.getWorkspace(task.workspace_id);
      if (!workspace) {
        return "missing_entity";
      }
    }

    const automationTransitionId = !options?.skipAutomations
      ? (options?.automationTransitionId ?? `yjs:${syncStateChecksum(Y.encodeStateAsUpdate(doc))}`)
      : undefined;
    if (
      wasExisting &&
      automationTransitionId !== undefined &&
      this.automationEngine.hasRunForTransition(taskId, automationTransitionId)
    ) {
      return null;
    }

    if (fieldsType) {
      const sets: string[] = [];
      const values: SqlValue[] = [];
      if (has(fields, "title")) {
        const title = nonEmptyString(fields.title);
        if (title !== undefined) {
          sets.push("title = ?");
          values.push(title);
        }
      }
      if (has(fields, "description")) {
        const description = nullableString(fields.description);
        if (description !== undefined) {
          sets.push("description = ?");
          values.push(description ?? "");
        }
      }
      if (has(fields, "columnId") || has(fields, "status") || has(fields, "column_id")) {
        const raw = pick(fields, "columnId", "status", "column_id");
        let columnId: string | null = null;
        if (typeof raw === "string" && raw.trim().length > 0) {
          const trimmed = raw.trim();
          if (this.columnBelongsToProject(task.project_id, trimmed)) {
            columnId = trimmed;
          }
        }
        sets.push("column_id = ?");
        values.push(columnId);
      }
      if (has(fields, "priority")) {
        const priority = plainString(fields.priority);
        if (priority && TASK_PRIORITIES.has(priority)) {
          sets.push("priority = ?");
          values.push(priority);
        }
      }
      if (has(fields, "color")) {
        const colorResult = validateTaskColor(fields.color);
        if (colorResult.ok) {
          sets.push("color = ?");
          values.push(colorResult.value);
        }
      }
      if (has(fields, "pinned")) {
        const pinnedResult = validateTaskPinned(fields.pinned);
        if (pinnedResult.ok) {
          sets.push("pinned = ?");
          values.push(pinnedResult.value ? 1 : 0);
        }
      }
      let nextDueDate = task.due_date;
      let nextDueTime = task.due_time;
      let nextCompletedAt = task.completed_at;
      let nextArchivedAt = task.archived_at;
      let nextResponsible = task.responsible_user_id;
      if (has(fields, "dueDate") || has(fields, "due_date")) {
        const dueDateResult = validateDueDate(pick(fields, "dueDate", "due_date"));
        if (dueDateResult.ok) {
          nextDueDate = dueDateResult.value;
          sets.push("due_date = ?");
          values.push(dueDateResult.value);
        }
      }
      if (has(fields, "dueTime") || has(fields, "due_time")) {
        const dueTime = nullableString(pick(fields, "dueTime", "due_time"));
        if (dueTime !== undefined) {
          nextDueTime = dueTime;
          sets.push("due_time = ?");
          values.push(dueTime);
        }
      }
      if (has(fields, "completedAt") || has(fields, "completed_at")) {
        const completedAt = nullableString(pick(fields, "completedAt", "completed_at"));
        if (completedAt !== undefined) {
          nextCompletedAt = completedAt;
          sets.push("completed_at = ?");
          values.push(completedAt);
        }
      }
      if (has(fields, "archivedAt") || has(fields, "archived_at")) {
        const archivedAt = nullableString(pick(fields, "archivedAt", "archived_at"));
        if (archivedAt !== undefined) {
          nextArchivedAt = archivedAt;
          sets.push("archived_at = ?");
          values.push(archivedAt);
        }
      } else if (has(fields, "archived")) {
        const archived = boolValue(fields.archived);
        if (archived !== undefined) {
          nextArchivedAt = archived ? (task.archived_at ?? timestamp) : null;
          sets.push("archived_at = ?");
          values.push(nextArchivedAt);
        }
      }
      if (
        has(fields, "responsible") ||
        has(fields, "responsibleUserId") ||
        has(fields, "responsible_user_id")
      ) {
        const raw = pick(fields, "responsible", "responsibleUserId", "responsible_user_id");
        let responsible: string | null = null;
        if (typeof raw === "string" && raw.trim().length > 0) {
          const candidate = raw.trim();
          if (this.isWorkspaceMember(task.workspace_id, candidate)) {
            responsible = candidate;
          }
        }
        nextResponsible = responsible;
        sets.push("responsible_user_id = ?");
        values.push(responsible);
      }
      const isRebuild = options?.skipAutomations === true;
      const isUntrustedReseed = options?.untrustedReseed === true;
      if (isUntrustedReseed) {
        sets.push(
          "due_email_origin = 'user'",
          "due_email_origin_known = 0",
          "responsible_origin = 'user'",
          "responsible_origin_known = 0",
        );
      } else if (isRebuild) {
        const serverOrigin = readTaskServerOrigin(doc);
        if (serverOrigin.notificationOriginsVersion === NOTIFICATION_ORIGINS_SNAPSHOT_VERSION) {
          const restoredDue = toDbOrigin(serverOrigin.dueEmailOrigin);
          const restoredResp = toDbOrigin(serverOrigin.responsibleOrigin);
          sets.push(
            "due_email_origin = ?",
            "due_email_origin_known = ?",
            "responsible_origin = ?",
            "responsible_origin_known = ?",
          );
          values.push(
            restoredDue.origin,
            restoredDue.known,
            restoredResp.origin,
            restoredResp.known,
          );
        } else {
          if (nextDueDate !== task.due_date || nextDueTime !== task.due_time) {
            sets.push("due_email_origin = 'user'", "due_email_origin_known = 0");
          }
          if (nextResponsible !== task.responsible_user_id) {
            sets.push("responsible_origin = 'user'", "responsible_origin_known = 0");
          }
        }
      } else {
        const dueOrLifecycleReopened =
          nextDueDate !== task.due_date ||
          nextDueTime !== task.due_time ||
          (task.completed_at !== null && nextCompletedAt === null) ||
          (task.archived_at !== null && nextArchivedAt === null);
        if (dueOrLifecycleReopened) {
          sets.push("due_email_origin = 'user'", "due_email_origin_known = 1");
        }
        if (nextResponsible !== task.responsible_user_id && nextResponsible !== null) {
          sets.push("responsible_origin = 'user'", "responsible_origin_known = 1");
        }
      }
      if (has(fields, "parentId") || has(fields, "parent_id")) {
        const raw = pick(fields, "parentId", "parent_id");
        let parentId: string | null = null;
        if (typeof raw === "string" && raw.trim().length > 0 && raw.trim() !== taskId) {
          const candidate = raw.trim();
          const parent = this.getTask(candidate);
          if (
            parent &&
            parent.project_id === task.project_id &&
            validateParent({
              taskId,
              parentId: candidate,
              getParentId: (id) => this.getTask(id)?.parent_id ?? null,
            }).ok
          ) {
            parentId = candidate;
          }
        }
        sets.push("parent_id = ?");
        values.push(parentId);
      }
      if (isRebuild && (has(fields, "mirrorOfTaskId") || has(fields, "mirror_of_task_id"))) {
        const raw = pick(fields, "mirrorOfTaskId", "mirror_of_task_id");
        let mirrorOfTaskId: string | null = null;
        if (typeof raw === "string" && raw.trim().length > 0) {
          const candidate = raw.trim();
          const mirrorTarget = this.getTask(candidate);
          if (
            mirrorTarget &&
            mirrorTarget.workspace_id === task.workspace_id &&
            mirrorTarget.mirror_of_task_id === null &&
            validateMirrorOf({
              taskId,
              mirrorOfTaskId: candidate,
              getMirrorOfTaskId: (id) => this.getTask(id)?.mirror_of_task_id ?? null,
              hasMirrors: (id) =>
                this.db.prepare("SELECT 1 FROM tasks WHERE mirror_of_task_id = ?").get(id) !==
                undefined,
            }).ok
          ) {
            mirrorOfTaskId = candidate;
          } else if (
            this.db.prepare("SELECT 1 FROM tasks WHERE mirror_of_task_id = ?").get(taskId) !==
            undefined
          ) {
            return "invalid_data";
          }
        }
        if (mirrorOfTaskId !== task.mirror_of_task_id) {
          const actorIds =
            options?.mirrorActorUserIds ??
            (options?.mirrorActorUserId !== undefined ? [options.mirrorActorUserId] : []);
          const groupTaskIds = mirrorOfTaskId !== null ? [taskId, mirrorOfTaskId] : [taskId];
          if (!canActorsEditMirrorGroups(this.db, groupTaskIds, actorIds, task.workspace_id)) {
            return "forbidden";
          }
          sets.push("mirror_of_task_id = ?");
          values.push(mirrorOfTaskId);
        }
      }
      if (has(fields, "placeId") || has(fields, "place_id")) {
        const placeId = this.resolveTaskPlaceId(
          task.workspace_id,
          pick(fields, "placeId", "place_id"),
        );
        sets.push("place_id = ?");
        values.push(placeId);
      }
      if (has(fields, "address")) {
        const addressResult = validateTaskAddress(fields.address);
        if (addressResult.ok) {
          sets.push("address = ?");
          values.push(addressResult.value);
        }
      }
      const hasLatitude = has(fields, "latitude") || has(fields, "lat");
      const hasLongitude = has(fields, "longitude") || has(fields, "lon");
      if (hasLatitude || hasLongitude) {
        const rawLatitude = hasLatitude ? pick(fields, "latitude", "lat") : task.latitude;
        const rawLongitude = hasLongitude ? pick(fields, "longitude", "lon") : task.longitude;
        const coordinateResult = validateTaskCoordinates(rawLatitude, rawLongitude);
        if (coordinateResult.ok) {
          sets.push("latitude = ?");
          values.push(coordinateResult.value.latitude);
          sets.push("longitude = ?");
          values.push(coordinateResult.value.longitude);
        }
      }
      if (has(fields, "position")) {
        const position = intValue(fields.position);
        if (position !== undefined) {
          sets.push("position = ?");
          values.push(position);
        }
      }
      if (sets.length > 0) {
        sets.push("updated_at = ?");
        values.push(timestamp);
        this.db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values, taskId);
      }
    } else if (options?.untrustedReseed === true) {
      this.db
        .prepare(
          "UPDATE tasks SET due_email_origin = 'user', due_email_origin_known = 0, " +
            "responsible_origin = 'user', responsible_origin_known = 0, updated_at = ? WHERE id = ?",
        )
        .run(timestamp, taskId);
    }

    this.syncTaskAssignees(task, doc, timestamp, options);
    this.syncTaskTags(task, doc, timestamp);
    this.syncTaskChecklists(task, doc, timestamp);
    const pendingCommentNotifications = this.syncTaskComments(task, doc, timestamp, options);
    this.syncTaskFieldValues(task, doc, timestamp);

    if (!options?.skipAutomations) {
      const actorId =
        options?.automationActorId !== undefined
          ? options.automationActorId
          : (task.created_by ?? null);
      const collect = (result: AutomationExecutionResult): void => {
        if (result.automationsApplied) {
          if (automationState) {
            automationState.applied = true;
          }
        }
        for (const transferredTaskId of result.transferredTaskIds) {
          if (revocations) {
            const list = revocations.taskTransferred ?? [];
            if (!list.includes(transferredTaskId)) {
              list.push(transferredTaskId);
            }
            revocations.taskTransferred = list;
          }
        }
        for (const removed of result.removedAssigneeUserIds) {
          if (revocations) {
            const list = revocations.taskUnassignedUsers ?? [];
            if (
              !list.some(
                (entry) => entry.taskId === removed.taskId && entry.userId === removed.userId,
              )
            ) {
              list.push({ taskId: removed.taskId, userId: removed.userId });
            }
            revocations.taskUnassignedUsers = list;
          }
        }
        for (const childId of result.detachedChildIds) {
          this.syncDocumentFromReadModel(`task:${childId}`, { createIfMissing: true });
        }
      };
      if (!wasExisting) {
        const assigneesArray = sharedArray(doc, "assignees");
        const explicitAssigneeIds =
          assigneesArray !== null ? parseStringList(assigneesArray) : undefined;
        try {
          const result = this.automationEngine.runOnCreate({
            taskId,
            actorId,
            explicitAssigneeIds,
            fieldValues: {},
            transitionId: automationTransitionId,
          });
          collect(result);
        } catch (error) {
          if (error instanceof HttpError && error.code === "invalid_input") {
            return "required_fields_missing";
          }
          throw error;
        }
      } else if (automationTransitionId !== undefined) {
        let currentTask = this.getTask(taskId);
        if (!currentTask) {
          return "missing_entity";
        }
        let transitionFrom = previousColumnId;
        if (
          previousCompletedAt === null &&
          currentTask.completed_at !== null &&
          currentTask.column_id === previousColumnId
        ) {
          const result = this.automationEngine.runTaskCompleted({
            taskId,
            actorId,
            transitionId: automationTransitionId,
            completedInCaller: true,
          });
          collect(result);
          currentTask = this.getTask(taskId) ?? currentTask;
          transitionFrom = currentTask.column_id;
        } else if (
          previousCompletedAt !== null &&
          currentTask.completed_at === null &&
          currentTask.column_id === previousColumnId
        ) {
          const result = this.automationEngine.runTaskUncompleted({
            taskId,
            actorId,
            transitionId: automationTransitionId,
          });
          collect(result);
          currentTask = this.getTask(taskId) ?? currentTask;
          transitionFrom = currentTask.column_id;
        }
        if (currentTask.column_id !== transitionFrom) {
          const result = this.automationEngine.runTransition({
            taskId,
            actorId,
            fromColumnId: transitionFrom,
            toColumnId: currentTask.column_id,
            trigger: "move",
            transitionId: automationTransitionId,
          });
          collect(result);
        }
      }
    }

    const currentContentTask = this.getTask(taskId);
    if (currentContentTask && options?.skipNoteLinks !== true && options?.skipMirrorSync !== true) {
      const currentSnapshot = this.buildMirrorSnapshot(currentContentTask);
      const mirrorLinkChanged =
        previousSnapshot === null
          ? currentSnapshot.mirror_of_task_id !== null
          : previousSnapshot.mirror_of_task_id !== currentSnapshot.mirror_of_task_id;
      const mirrorPatch =
        previousSnapshot === null || mirrorLinkChanged
          ? buildMirrorContentPatch(null, currentSnapshot)
          : buildMirrorContentPatch(previousSnapshot, currentSnapshot);
      const shouldSyncMirrors =
        Object.keys(mirrorPatch).length > 0 &&
        (previousSnapshot !== null || currentSnapshot.mirror_of_task_id !== null);
      if (shouldSyncMirrors) {
        const mirrorSync = this.syncMirrorContentToPeers(
          taskId,
          timestamp,
          options,
          revocations,
          mirrorPatch,
        );
        if (mirrorSync === "forbidden") {
          return "forbidden";
        }
        for (const peerTaskId of mirrorSync) {
          this.syncDocumentFromReadModel(`task:${peerTaskId}`, { createIfMissing: true });
          if (syncedMirrorTaskIds && !syncedMirrorTaskIds.includes(peerTaskId)) {
            syncedMirrorTaskIds.push(peerTaskId);
          }
        }
      }
    }

    if (!options?.skipNotifications) {
      const updatedTask = this.getTask(taskId);
      const nextAssignedUsers = new Set<string>();
      if (updatedTask?.responsible_user_id) {
        nextAssignedUsers.add(updatedTask.responsible_user_id);
      }
      const nextAssigneeRows = this.db
        .prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
        .all(taskId) as unknown as { user_id: string }[];
      for (const row of nextAssigneeRows) {
        nextAssignedUsers.add(row.user_id);
      }
      const fallbackActorId =
        options?.automationActorId !== undefined
          ? options.automationActorId
          : (updatedTask?.created_by ?? task.created_by);
      const occurrence = automationTransitionId ?? (wasExisting ? "update" : "create");
      const addedByActor = new Map<string | null, string[]>();
      for (const assignedUserId of nextAssignedUsers) {
        if (previousAssignedUsers.has(assignedUserId)) {
          continue;
        }
        const actorId = options?.assignmentWriters?.get(assignedUserId) ?? fallbackActorId;
        if (assignedUserId === actorId) {
          continue;
        }
        const group = addedByActor.get(actorId) ?? [];
        group.push(assignedUserId);
        addedByActor.set(actorId, group);
      }
      for (const [actorId, recipientUserIds] of addedByActor) {
        this.notifications.notifyTaskAssignment({
          taskId,
          actorId,
          recipientUserIds,
          occurrence,
        });
      }
      for (const comment of pendingCommentNotifications) {
        this.notifications.notifyCommentCreated(comment);
      }
    }

    if (revocations && previousAssignedUsers.size > 0) {
      const updatedTask = this.getTask(taskId);
      const nextAssignedUsers = new Set<string>();
      if (updatedTask?.responsible_user_id) {
        nextAssignedUsers.add(updatedTask.responsible_user_id);
      }
      const nextAssignees = this.db
        .prepare("SELECT user_id FROM task_assignees WHERE task_id = ?")
        .all(taskId) as unknown as { user_id: string }[];
      for (const row of nextAssignees) {
        nextAssignedUsers.add(row.user_id);
      }
      const unassigned: { taskId: string; userId: string }[] = [];
      for (const prevUserId of previousAssignedUsers) {
        if (!nextAssignedUsers.has(prevUserId)) {
          unassigned.push({ taskId, userId: prevUserId });
        }
      }
      if (unassigned.length > 0) {
        const list = revocations.taskUnassignedUsers ?? [];
        for (const entry of unassigned) {
          if (!list.some((item) => item.taskId === entry.taskId && item.userId === entry.userId)) {
            list.push(entry);
          }
        }
        revocations.taskUnassignedUsers = list;
      }
    }
    return null;
  }

  private syncTaskAssignees(
    task: TaskRow,
    doc: Y.Doc,
    timestamp: string,
    options?: ApplyDocumentOptions,
  ): void {
    const array = sharedArray(doc, "assignees");
    if (!array) {
      return;
    }
    const userIds = parseStringList(array);
    const existingRows = this.db
      .prepare("SELECT user_id, origin, origin_known FROM task_assignees WHERE task_id = ?")
      .all(task.id) as unknown as { user_id: string; origin: string; origin_known: number }[];
    const existingMap = new Map<string, { origin: "user" | "mcp"; known: number }>(
      existingRows.map((row) => [
        row.user_id,
        {
          origin: row.origin === "mcp" ? "mcp" : "user",
          known: Number(row.origin_known) === 1 ? 1 : 0,
        },
      ]),
    );
    const isRebuild = options?.skipAutomations === true;
    const isUntrustedReseed = options?.untrustedReseed === true;
    const serverOrigin = isUntrustedReseed ? null : readTaskServerOrigin(doc);
    this.db.prepare("DELETE FROM task_assignees WHERE task_id = ?").run(task.id);
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO task_assignees (task_id, user_id, origin, origin_known, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    );
    for (const userId of userIds) {
      if (!this.isWorkspaceMember(task.workspace_id, userId)) {
        continue;
      }
      let resolved: { origin: "user" | "mcp"; known: number };
      if (isUntrustedReseed) {
        resolved = { origin: "user", known: 0 };
      } else if (isRebuild) {
        if (
          serverOrigin !== null &&
          serverOrigin.notificationOriginsVersion === NOTIFICATION_ORIGINS_SNAPSHOT_VERSION &&
          has(serverOrigin.assigneeOrigins, userId)
        ) {
          resolved = toDbOrigin(serverOrigin.assigneeOrigins[userId]);
        } else if (existingMap.has(userId)) {
          resolved = existingMap.get(userId)!;
        } else {
          resolved = { origin: "user", known: 0 };
        }
      } else {
        resolved = existingMap.get(userId) ?? { origin: "user", known: 1 };
      }
      insert.run(task.id, userId, resolved.origin, resolved.known, timestamp);
    }
  }

  private syncTaskTags(task: TaskRow, doc: Y.Doc, timestamp: string): void {
    const array = sharedArray(doc, "tagIds") ?? sharedArray(doc, "tags");
    if (!array) {
      return;
    }
    const tagIds = parseStringList(array);
    this.db.prepare("DELETE FROM task_tags WHERE task_id = ?").run(task.id);
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO task_tags (task_id, tag_id, created_at) VALUES (?, ?, ?)",
    );
    const exists = this.db.prepare("SELECT 1 AS ok FROM tags WHERE id = ? AND workspace_id = ?");
    for (const tagId of tagIds) {
      if (exists.get(tagId, task.workspace_id) !== undefined) {
        insert.run(task.id, tagId, timestamp);
      }
    }
  }

  private syncTaskChecklists(task: TaskRow, doc: Y.Doc, timestamp: string): void {
    const array = sharedArray(doc, "checklists");
    if (!array) {
      return;
    }
    const seenChecklists = new Set<string>();
    for (const entry of array.toArray()) {
      const record = asRecord(entry);
      if (!record) {
        continue;
      }
      const id = nonEmptyString(record.id);
      const title = nonEmptyString(record.title);
      if (!id || !title) {
        continue;
      }
      const existing = this.db
        .prepare("SELECT id, task_id, title, position, created_at FROM checklists WHERE id = ?")
        .get(id) as unknown as ChecklistRow | undefined;
      if (existing && existing.task_id !== task.id) {
        continue;
      }
      const position = intValue(record.position) ?? existing?.position ?? 0;
      if (existing) {
        this.db
          .prepare(
            "UPDATE checklists SET title = ?, position = ?, updated_at = ? " +
              "WHERE id = ? AND task_id = ?",
          )
          .run(title, position, timestamp, id, task.id);
      } else {
        this.db
          .prepare(
            "INSERT INTO checklists (id, task_id, title, position, created_at, updated_at) " +
              "VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(id, task.id, title, position, timestamp, timestamp);
      }
      seenChecklists.add(id);
      this.syncChecklistItems(task, id, record.items, timestamp);
    }
    const rows = this.db
      .prepare("SELECT id FROM checklists WHERE task_id = ?")
      .all(task.id) as unknown as { id: string }[];
    const remove = this.db.prepare("DELETE FROM checklists WHERE id = ? AND task_id = ?");
    for (const row of rows) {
      if (!seenChecklists.has(row.id)) {
        remove.run(row.id, task.id);
      }
    }
  }

  private syncChecklistItems(
    task: TaskRow,
    checklistId: string,
    rawItems: unknown,
    timestamp: string,
  ): void {
    const items = toPlain(rawItems);
    if (!Array.isArray(items)) {
      return;
    }
    const seenItems = new Set<string>();
    for (const rawItem of items) {
      const record = asRecord(rawItem);
      if (!record) {
        continue;
      }
      const id = nonEmptyString(record.id);
      const title = nonEmptyString(record.title);
      if (!id || !title) {
        continue;
      }
      const existing = this.db
        .prepare(
          "SELECT id, checklist_id, task_id, title, done, position, created_at " +
            "FROM checklist_items WHERE id = ?",
        )
        .get(id) as unknown as ChecklistItemRow | undefined;
      if (existing && (existing.task_id !== task.id || existing.checklist_id !== checklistId)) {
        continue;
      }
      const done = boolValue(record.done) ?? Number(existing?.done ?? 0) === 1;
      const position = intValue(record.position) ?? existing?.position ?? 0;
      if (existing) {
        this.db
          .prepare(
            "UPDATE checklist_items SET title = ?, done = ?, position = ?, updated_at = ? " +
              "WHERE id = ? AND checklist_id = ? AND task_id = ?",
          )
          .run(title, done ? 1 : 0, position, timestamp, id, checklistId, task.id);
      } else {
        this.db
          .prepare(
            "INSERT INTO checklist_items (id, checklist_id, task_id, title, done, position, " +
              "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(id, checklistId, task.id, title, done ? 1 : 0, position, timestamp, timestamp);
      }
      seenItems.add(id);
    }
    const rows = this.db
      .prepare("SELECT id FROM checklist_items WHERE checklist_id = ? AND task_id = ?")
      .all(checklistId, task.id) as unknown as { id: string }[];
    const remove = this.db.prepare(
      "DELETE FROM checklist_items WHERE id = ? AND checklist_id = ? AND task_id = ?",
    );
    for (const row of rows) {
      if (!seenItems.has(row.id)) {
        remove.run(row.id, checklistId, task.id);
      }
    }
  }

  private syncTaskComments(
    task: TaskRow,
    doc: Y.Doc,
    timestamp: string,
    options?: ApplyDocumentOptions,
  ): NotifyCommentCreatedInput[] {
    const array = sharedArray(doc, "comments");
    if (!array) {
      return [];
    }
    const isRebuild = options?.skipAutomations === true;
    const isUntrustedReseed = options?.untrustedReseed === true;
    const serverOrigin = isUntrustedReseed ? null : readTaskServerOrigin(doc);
    const pendingNotifications: NotifyCommentCreatedInput[] = [];
    const actorFor = (commentId: string): TaskCommentActor | undefined =>
      options?.commentWriters?.get(commentId) ?? options?.commentActor;
    const seen = new Set<string>();
    for (const entry of array.toArray()) {
      const record = asRecord(entry);
      if (!record) {
        continue;
      }
      const id = nonEmptyString(record.id);
      const authorId = nonEmptyString(pick(record, "authorId", "author_id"));
      const body = nonEmptyString(record.body);
      if (!id || !authorId || !body || !this.userExists(authorId)) {
        continue;
      }
      const existing = this.db
        .prepare(
          "SELECT id, task_id, project_id, content_project_id, body_project_id, " +
            "mentions_project_id, author_id, body, mentions, created_at, edited_at " +
            "FROM comments WHERE id = ?",
        )
        .get(id) as unknown as CommentRow | undefined;
      if (existing && existing.task_id !== task.id) {
        continue;
      }
      const rawMentions = record.mentions;
      const mentions =
        has(record, "mentions") || rawMentions !== undefined
          ? jsonListText(rawMentions, "[]")
          : (existing?.mentions ?? "[]");
      const createdAt =
        timestampValue(pick(record, "createdAt", "created_at")) ??
        existing?.created_at ??
        timestamp;
      const editedAt =
        has(record, "editedAt") || has(record, "edited_at")
          ? (nullableString(pick(record, "editedAt", "edited_at")) ?? null)
          : (existing?.edited_at ?? null);
      const actor = actorFor(id);
      const storedOrigin =
        serverOrigin !== null && has(serverOrigin.commentOrigins, id)
          ? serverOrigin.commentOrigins[id]
          : undefined;
      const trustedStoredOrigin =
        !isUntrustedReseed &&
        isRebuild &&
        storedOrigin &&
        serverOrigin !== null &&
        serverOrigin.commentOriginsVersion === COMMENT_ORIGINS_SNAPSHOT_VERSION
          ? storedOrigin
          : undefined;
      if (existing) {
        const existingMentionsNorm = normalizeMentionsText(existing.mentions);
        const nextMentionsNorm = normalizeMentionsText(mentions);
        const bodyChanged = existing.body !== body;
        const mentionsChanged = existingMentionsNorm !== nextMentionsNorm;
        const unchanged =
          !bodyChanged && !mentionsChanged && (existing.edited_at ?? null) === editedAt;
        if (unchanged) {
          if (isUntrustedReseed) {
            this.db
              .prepare(
                "UPDATE comments SET project_id = NULL, content_project_id = NULL, " +
                  "body_project_id = NULL, mentions_project_id = NULL WHERE id = ? AND task_id = ?",
              )
              .run(id, task.id);
          } else if (trustedStoredOrigin) {
            const restoredProjectId = trustedStoredOrigin.hasProjectId
              ? trustedStoredOrigin.projectId
              : (existing.project_id ?? null);
            const restoredBodyProjectId = trustedStoredOrigin.hasBodyProjectId
              ? trustedStoredOrigin.bodyProjectId
              : (existing.body_project_id ?? null);
            const restoredMentionsProjectId = trustedStoredOrigin.hasMentionsProjectId
              ? trustedStoredOrigin.mentionsProjectId
              : (existing.mentions_project_id ?? null);
            const restoredContentProjectId =
              restoredBodyProjectId !== null && restoredBodyProjectId === restoredMentionsProjectId
                ? restoredBodyProjectId
                : null;
            this.db
              .prepare(
                "UPDATE comments SET project_id = ?, content_project_id = ?, " +
                  "body_project_id = ?, mentions_project_id = ? WHERE id = ? AND task_id = ?",
              )
              .run(
                restoredProjectId,
                restoredContentProjectId,
                restoredBodyProjectId,
                restoredMentionsProjectId,
                id,
                task.id,
              );
          }
          seen.add(id);
          continue;
        }
        if (
          actor &&
          (!actor.canComment ||
            existing.author_id !== actor.userId ||
            authorId !== existing.author_id)
        ) {
          seen.add(id);
          continue;
        }
        const nextProjectId = isUntrustedReseed
          ? null
          : trustedStoredOrigin?.hasProjectId
            ? trustedStoredOrigin.projectId
            : (existing.project_id ?? null);
        const nextBodyProjectId = isUntrustedReseed
          ? null
          : trustedStoredOrigin?.hasBodyProjectId
            ? trustedStoredOrigin.bodyProjectId
            : isRebuild
              ? bodyChanged
                ? null
                : (existing.body_project_id ?? null)
              : bodyChanged
                ? task.project_id
                : (existing.body_project_id ?? null);
        const nextMentionsProjectId = isUntrustedReseed
          ? null
          : trustedStoredOrigin?.hasMentionsProjectId
            ? trustedStoredOrigin.mentionsProjectId
            : isRebuild
              ? mentionsChanged
                ? null
                : (existing.mentions_project_id ?? null)
              : mentionsChanged
                ? task.project_id
                : (existing.mentions_project_id ?? null);
        const nextContentProjectId =
          nextBodyProjectId !== null && nextBodyProjectId === nextMentionsProjectId
            ? nextBodyProjectId
            : null;
        this.db
          .prepare(
            "UPDATE comments SET project_id = ?, content_project_id = ?, body_project_id = ?, " +
              "mentions_project_id = ?, body = ?, mentions = ?, edited_at = ? " +
              "WHERE id = ? AND task_id = ?",
          )
          .run(
            nextProjectId,
            nextContentProjectId,
            nextBodyProjectId,
            nextMentionsProjectId,
            body,
            mentions,
            editedAt,
            id,
            task.id,
          );
      } else {
        if (actor && (!actor.canComment || authorId !== actor.userId)) {
          continue;
        }
        const projectId = isRebuild ? (trustedStoredOrigin?.projectId ?? null) : task.project_id;
        const bodyProjectId = isRebuild
          ? (trustedStoredOrigin?.bodyProjectId ?? null)
          : task.project_id;
        const mentionsProjectId = isRebuild
          ? (trustedStoredOrigin?.mentionsProjectId ?? null)
          : task.project_id;
        const contentProjectId =
          bodyProjectId !== null && bodyProjectId === mentionsProjectId ? bodyProjectId : null;
        this.db
          .prepare(
            "INSERT INTO comments (id, task_id, project_id, content_project_id, " +
              "body_project_id, mentions_project_id, author_id, body, mentions, created_at, " +
              "edited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            id,
            task.id,
            projectId,
            contentProjectId,
            bodyProjectId,
            mentionsProjectId,
            authorId,
            body,
            mentions,
            createdAt,
            editedAt,
          );
        if (!options?.skipNotifications) {
          const parsedMentions = parseJsonValue(mentions);
          const mentionIds = Array.isArray(parsedMentions)
            ? parsedMentions.filter((entry): entry is string => typeof entry === "string")
            : [];
          pendingNotifications.push({
            taskId: task.id,
            commentId: id,
            authorId,
            mentions: mentionIds,
            body,
          });
        }
      }
      seen.add(id);
    }
    const rows = this.db
      .prepare("SELECT id, author_id FROM comments WHERE task_id = ?")
      .all(task.id) as unknown as { id: string; author_id: string }[];
    const remove = this.db.prepare("DELETE FROM comments WHERE id = ? AND task_id = ?");
    for (const row of rows) {
      if (seen.has(row.id)) {
        continue;
      }
      if (options?.deletableCommentIds && !options.deletableCommentIds.has(row.id)) {
        continue;
      }
      const actor = actorFor(row.id);
      if (
        actor &&
        (!actor.canComment || (row.author_id !== actor.userId && !actor.canModerateComments))
      ) {
        continue;
      }
      remove.run(row.id, task.id);
    }
    return pendingNotifications;
  }

  private syncTaskFieldValues(task: TaskRow, doc: Y.Doc, timestamp: string): void {
    const map = sharedMap(doc, "fieldValues");
    if (!map) {
      return;
    }
    const seen = new Set<string>();
    const upsert = this.db.prepare(
      "INSERT INTO task_field_values (workspace_id, task_id, field_id, value, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(task_id, field_id) DO UPDATE SET " +
        "value = excluded.value, updated_at = excluded.updated_at",
    );
    const remove = this.db.prepare(
      "DELETE FROM task_field_values WHERE task_id = ? AND field_id = ?",
    );
    const saved = this.readTaskFieldValuesMap(task.id);
    for (const [rawFieldId, rawValue] of map.entries()) {
      const fieldId = nonEmptyString(rawFieldId);
      if (!fieldId || rawFieldId !== fieldId) {
        continue;
      }
      const resolved = this.resolveTaskFieldValue(task, fieldId, rawValue);
      if (resolved.status === "skip") {
        continue;
      }
      seen.add(fieldId);
      if (resolved.status === "invalid") {
        continue;
      }
      if (resolved.value === null) {
        remove.run(task.id, fieldId);
      } else {
        upsert.run(task.workspace_id, task.id, fieldId, JSON.stringify(resolved.value), timestamp);
      }
    }
    for (const fieldId of this.requiredFieldIds(task.project_id)) {
      if (!has(saved, fieldId)) {
        continue;
      }
      const savedResolved = this.resolveTaskFieldValue(task, fieldId, saved[fieldId]);
      if (savedResolved.status !== "valid" || savedResolved.value === null) {
        continue;
      }
      const rawPresent = map.has(fieldId);
      const rawValue = rawPresent ? map.get(fieldId) : undefined;
      const rawResolved = rawPresent ? this.resolveTaskFieldValue(task, fieldId, rawValue) : null;
      const rawKept =
        rawResolved !== null && rawResolved.status === "valid" && rawResolved.value !== null;
      if (rawKept) {
        continue;
      }
      seen.add(fieldId);
      upsert.run(
        task.workspace_id,
        task.id,
        fieldId,
        JSON.stringify(savedResolved.value),
        timestamp,
      );
    }
    const rows = this.db
      .prepare("SELECT field_id FROM task_field_values WHERE task_id = ?")
      .all(task.id) as unknown as { field_id: string }[];
    for (const row of rows) {
      if (!seen.has(row.field_id) && isMirrorFieldAvailable(this.db, task, task, row.field_id)) {
        remove.run(task.id, row.field_id);
      }
    }
  }

  private applyView(
    viewId: string,
    doc: Y.Doc,
    timestamp: string,
    options?: ApplyDocumentOptions,
  ): string | null {
    const metaType = sharedMap(doc, "meta");
    if (!metaType) {
      return null;
    }
    const meta = asRecord(metaType);
    if (!meta) {
      return null;
    }
    const existing = this.db
      .prepare(
        "SELECT id, workspace_id, scope_kind, scope_project_ids, kind, name, grouping_field, " +
          "filters, sort, hidden_columns, column_order, pinned, created_by, created_at, " +
          "updated_at FROM saved_views WHERE id = ?",
      )
      .get(viewId) as unknown as SavedViewRow | undefined;
    const declaredWorkspace = readConsistentImmutableString(meta, "workspaceId", "workspace_id");
    if (options?.expectedWorkspaceId !== undefined || options?.untrustedReseed === true) {
      if (!declaredWorkspace.ok) {
        return "workspace_mismatch";
      }
      if (existing) {
        if (
          options?.expectedWorkspaceId !== undefined &&
          existing.workspace_id !== options.expectedWorkspaceId
        ) {
          return "workspace_mismatch";
        }
        if (
          declaredWorkspace.value !== undefined &&
          declaredWorkspace.value !== existing.workspace_id
        ) {
          return "workspace_mismatch";
        }
      } else if (
        options?.expectedWorkspaceId !== undefined &&
        declaredWorkspace.value !== undefined &&
        declaredWorkspace.value !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
    }
    const workspaceId =
      existing?.workspace_id ??
      (declaredWorkspace.ok ? declaredWorkspace.value : undefined) ??
      options?.expectedWorkspaceId;
    if (!workspaceId) {
      return "missing_entity";
    }
    const workspace = this.getWorkspace(workspaceId);
    if (!workspace) {
      return "missing_entity";
    }

    if (!existing) {
      const name = nonEmptyString(meta.name);
      const kind = plainString(meta.kind);
      const scopeKind = plainString(pick(meta, "scopeKind", "scope_kind"));
      const createdBy = nonEmptyString(pick(meta, "createdBy", "created_by"));
      if (
        !name ||
        !kind ||
        !VIEW_KINDS.has(kind) ||
        !scopeKind ||
        !VIEW_SCOPE_KINDS.has(scopeKind) ||
        !createdBy ||
        !this.userExists(createdBy)
      ) {
        return "missing_entity";
      }
      const groupedRaw = pick(meta, "groupingField", "grouping_field");
      const groupingField =
        has(meta, "groupingField") || has(meta, "grouping_field")
          ? (nullableString(groupedRaw) ?? null)
          : null;
      const pinned = boolValue(meta.pinned) ?? false;
      this.db
        .prepare(
          "INSERT INTO saved_views (id, workspace_id, scope_kind, scope_project_ids, kind, " +
            "name, grouping_field, filters, sort, hidden_columns, column_order, pinned, " +
            "created_by, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          viewId,
          workspaceId,
          scopeKind,
          jsonListText(pick(meta, "scopeProjectIds", "scope_project_ids"), "[]"),
          kind,
          name,
          groupingField,
          jsonObjectText(meta.filters, "{}"),
          jsonListText(meta.sort, "[]"),
          jsonListText(pick(meta, "hiddenColumns", "hidden_columns"), "[]"),
          jsonListText(pick(meta, "columnOrder", "column_order"), "[]"),
          pinned ? 1 : 0,
          createdBy,
          timestampValue(pick(meta, "createdAt", "created_at")) ?? timestamp,
          timestamp,
        );
      return null;
    }

    const sets: string[] = [];
    const values: SqlValue[] = [];
    if (
      options?.untrustedReseed !== true &&
      options?.expectedWorkspaceId === undefined &&
      (has(meta, "workspaceId") || has(meta, "workspace_id"))
    ) {
      const nextWorkspaceId = nonEmptyString(pick(meta, "workspaceId", "workspace_id"));
      if (
        workspace.kind === "team" &&
        nextWorkspaceId &&
        this.getWorkspace(nextWorkspaceId)?.kind === "team"
      ) {
        sets.push("workspace_id = ?");
        values.push(nextWorkspaceId);
      }
    }
    if (has(meta, "scopeKind") || has(meta, "scope_kind")) {
      const scopeKind = plainString(pick(meta, "scopeKind", "scope_kind"));
      if (scopeKind && VIEW_SCOPE_KINDS.has(scopeKind)) {
        sets.push("scope_kind = ?");
        values.push(scopeKind);
      }
    }
    if (has(meta, "scopeProjectIds") || has(meta, "scope_project_ids")) {
      sets.push("scope_project_ids = ?");
      values.push(jsonListText(pick(meta, "scopeProjectIds", "scope_project_ids"), "[]"));
    }
    if (has(meta, "kind")) {
      const kind = plainString(meta.kind);
      if (kind && VIEW_KINDS.has(kind)) {
        sets.push("kind = ?");
        values.push(kind);
      }
    }
    if (has(meta, "name")) {
      const name = nonEmptyString(meta.name);
      if (name !== undefined) {
        sets.push("name = ?");
        values.push(name);
      }
    }
    if (has(meta, "groupingField") || has(meta, "grouping_field")) {
      const groupingField = nullableString(pick(meta, "groupingField", "grouping_field"));
      if (groupingField !== undefined) {
        sets.push("grouping_field = ?");
        values.push(groupingField);
      }
    }
    if (has(meta, "filters")) {
      sets.push("filters = ?");
      values.push(jsonObjectText(meta.filters, "{}"));
    }
    if (has(meta, "sort")) {
      sets.push("sort = ?");
      values.push(jsonListText(meta.sort, "[]"));
    }
    if (has(meta, "hiddenColumns") || has(meta, "hidden_columns")) {
      sets.push("hidden_columns = ?");
      values.push(jsonListText(pick(meta, "hiddenColumns", "hidden_columns"), "[]"));
    }
    if (has(meta, "columnOrder") || has(meta, "column_order")) {
      sets.push("column_order = ?");
      values.push(jsonListText(pick(meta, "columnOrder", "column_order"), "[]"));
    }
    if (has(meta, "pinned")) {
      const pinned = boolValue(meta.pinned);
      if (pinned !== undefined) {
        sets.push("pinned = ?");
        values.push(pinned ? 1 : 0);
      }
    }
    if (has(meta, "createdBy") || has(meta, "created_by")) {
      const createdBy = nonEmptyString(pick(meta, "createdBy", "created_by"));
      if (createdBy && this.userExists(createdBy)) {
        sets.push("created_by = ?");
        values.push(createdBy);
      }
    }
    if (sets.length > 0) {
      sets.push("updated_at = ?");
      values.push(timestamp);
      this.db
        .prepare(`UPDATE saved_views SET ${sets.join(", ")} WHERE id = ?`)
        .run(...values, viewId);
    }
    return null;
  }

  private applyNote(
    noteId: string,
    doc: Y.Doc,
    timestamp: string,
    options?: ApplyDocumentOptions,
    revocations?: { noteProjectChanged?: string; noteArchived?: string },
  ): string | null {
    const metaType = sharedMap(doc, "meta");
    const meta = metaType ? (asRecord(metaType) ?? {}) : {};
    const bodyValue = readNoteBodyValue(doc);
    let note = this.getNote(noteId);
    const wasExisting = note !== undefined;
    let workspaceIdForLinks: string;
    if (!note) {
      const declaredWorkspace = readConsistentImmutableString(meta, "workspaceId", "workspace_id");
      if (!declaredWorkspace.ok) {
        return "invalid_data";
      }
      if (
        options?.expectedWorkspaceId !== undefined &&
        declaredWorkspace.value !== undefined &&
        declaredWorkspace.value !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
      const workspaceId = declaredWorkspace.value ?? options?.expectedWorkspaceId;
      if (!workspaceId) {
        return "missing_entity";
      }
      const workspace = this.getWorkspace(workspaceId);
      if (!workspace) {
        return "missing_entity";
      }
      const titleResult = validateNoteTitle(meta.title);
      if (!titleResult.ok) {
        return titleResult.error === "note_title_too_long" ? "invalid_data" : "missing_entity";
      }
      const bodyResult = validateNoteBody(bodyValue);
      if (!bodyResult.ok) {
        return "invalid_data";
      }
      const title = titleResult.value;
      const body = bodyResult.value;
      const createdBy = nonEmptyString(pick(meta, "createdBy", "created_by"));
      if (!createdBy || !this.userExists(createdBy)) {
        return "missing_entity";
      }
      const projectField = readStrictNoteProjectId(meta);
      if (!projectField.present) {
        return "missing_entity";
      }
      if (!projectField.valid) {
        return "invalid_data";
      }
      const projectRaw = projectField.value as string | null;
      let projectId: string | null = null;
      if (projectRaw !== null) {
        const exists = this.db
          .prepare("SELECT 1 AS ok FROM projects WHERE id = ? AND workspace_id = ?")
          .get(projectRaw, workspaceId);
        if (exists === undefined) {
          return "missing_entity";
        }
        projectId = projectRaw;
      }
      const pinned = normalizeNotePinned(meta.pinned, false);
      if (metaType && (!metaType.has("pinned") || !validateNotePinned(metaType.get("pinned")).ok)) {
        doc.transact(() => {
          metaType.set("pinned", pinned);
        }, "hydrate");
      }
      const archivedAt =
        normalizeNoteArchivedAt(
          pick(meta, "archivedAt", "archived_at", "archived"),
          null,
          timestamp,
        ) ?? null;
      const createdAt = timestampValue(pick(meta, "createdAt", "created_at")) ?? timestamp;
      const updatedAt = timestampValue(pick(meta, "updatedAt", "updated_at")) ?? timestamp;
      canonicalizeNoteUpdatedAt(doc, metaType, updatedAt);
      this.db
        .prepare(
          "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by, " +
            "created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          noteId,
          workspaceId,
          projectId,
          title,
          body,
          pinned ? 1 : 0,
          createdBy,
          createdAt,
          updatedAt,
          archivedAt,
        );
      note = this.getNote(noteId);
      if (!note) {
        return "missing_entity";
      }
      workspaceIdForLinks = workspaceId;
    } else {
      if (
        options?.expectedWorkspaceId !== undefined &&
        note.workspace_id !== options.expectedWorkspaceId
      ) {
        return "workspace_mismatch";
      }
      if (options?.expectedWorkspaceId !== undefined || options?.untrustedReseed === true) {
        const declaredWorkspace = readConsistentImmutableString(
          meta,
          "workspaceId",
          "workspace_id",
        );
        if (
          !declaredWorkspace.ok ||
          (declaredWorkspace.value !== undefined && declaredWorkspace.value !== note.workspace_id)
        ) {
          return "workspace_mismatch";
        }
      }
      const workspace = this.getWorkspace(note.workspace_id);
      if (!workspace) {
        return "missing_entity";
      }
      const sets: string[] = [];
      const values: SqlValue[] = [];
      let titleChanged = false;
      let projectChanged = false;
      if (has(meta, "title")) {
        const titleResult = validateNoteTitle(meta.title);
        if (!titleResult.ok) {
          return "invalid_data";
        }
        if (titleResult.value !== note.title) {
          sets.push("title = ?");
          values.push(titleResult.value);
          titleChanged = true;
        }
      }
      const existingPinned = Number(note.pinned) === 1;
      const pinned = has(meta, "pinned")
        ? normalizeNotePinned(meta.pinned, existingPinned)
        : existingPinned;
      if ((pinned ? 1 : 0) !== Number(note.pinned)) {
        sets.push("pinned = ?");
        values.push(pinned ? 1 : 0);
      }
      if (metaType && (!metaType.has("pinned") || !validateNotePinned(metaType.get("pinned")).ok)) {
        doc.transact(() => {
          metaType.set("pinned", pinned);
        }, "hydrate");
      }
      if (has(meta, "projectId") || has(meta, "project_id")) {
        const projectField = readStrictNoteProjectId(meta);
        if (projectField.valid) {
          const candidate = projectField.value as string | null;
          let nextProjectId: string | null | undefined = candidate;
          if (candidate !== null && candidate !== note.project_id) {
            const projectRow = this.db
              .prepare("SELECT id, archived_at FROM projects WHERE id = ? AND workspace_id = ?")
              .get(candidate, note.workspace_id) as
              { id: string; archived_at: string | null } | undefined;
            const allowed =
              projectRow !== undefined &&
              (options?.noteActorId === undefined ||
                (projectRow.archived_at === null &&
                  canWriteNoteProject(this.db, options.noteActorId, note.workspace_id, candidate)));
            nextProjectId = allowed ? candidate : undefined;
          }
          if (nextProjectId !== undefined && nextProjectId !== note.project_id) {
            sets.push("project_id = ?");
            values.push(nextProjectId);
            projectChanged = true;
          }
        }
      }
      let archivedChanged = false;
      let newlyArchived = false;
      if (has(meta, "archivedAt") || has(meta, "archived_at") || has(meta, "archived")) {
        const archivedRaw = pick(meta, "archivedAt", "archived_at", "archived");
        const normalized = normalizeNoteArchivedAt(archivedRaw, note.archived_at, timestamp);
        if (normalized !== undefined && normalized !== note.archived_at) {
          sets.push("archived_at = ?");
          values.push(normalized);
          archivedChanged = true;
          if (note.archived_at === null && normalized !== null) {
            newlyArchived = true;
          }
        }
      }
      let bodyChanged = false;
      const bodyResult = validateNoteBody(bodyValue);
      if (!bodyResult.ok) {
        return "invalid_data";
      }
      if (bodyResult.value !== note.body) {
        sets.push("body = ?");
        values.push(bodyResult.value);
        bodyChanged = true;
      }
      workspaceIdForLinks = note.workspace_id;
      canonicalizeNoteUpdatedAt(doc, metaType, sets.length > 0 ? timestamp : note.updated_at);
      if (sets.length > 0) {
        sets.push("updated_at = ?");
        values.push(timestamp);
        this.db.prepare(`UPDATE notes SET ${sets.join(", ")} WHERE id = ?`).run(...values, noteId);
        if (projectChanged && revocations) {
          revocations.noteProjectChanged = noteId;
        }
        if (newlyArchived && revocations) {
          revocations.noteArchived = noteId;
        }
        if (!options?.skipNoteLinks) {
          if (titleChanged || projectChanged || archivedChanged) {
            recalculateWorkspaceNoteLinks(this.db, workspaceIdForLinks, timestamp);
          } else if (bodyChanged) {
            recalculateNoteLinks(this.db, noteId, timestamp);
          }
        }
      } else if (!options?.skipNoteLinks) {
        recalculateNoteLinks(this.db, noteId, timestamp);
      }
      return null;
    }

    if (!options?.skipNoteLinks) {
      if (!wasExisting) {
        recalculateWorkspaceNoteLinks(this.db, workspaceIdForLinks, timestamp);
      } else {
        recalculateNoteLinks(this.db, noteId, timestamp);
      }
    }
    return null;
  }
}

export const materializeDocument = (
  db: DatabaseSync,
  documentName: string,
  documentOrState: Y.Doc | Uint8Array,
  now?: () => Date,
): MaterializeDocumentResult =>
  new SyncMaterializer({ db, now }).materializeDocument(documentName, documentOrState);

export const rebuildDocument = (
  db: DatabaseSync,
  documentName: string,
  now?: () => Date,
  mirrorOptions?: { readonly mirrorActorUserId?: string } | string,
): MaterializeDocumentResult =>
  new SyncMaterializer({ db, now }).rebuildDocument(documentName, undefined, mirrorOptions);

export const rebuildAll = (
  db: DatabaseSync,
  now?: () => Date,
  options?: { readonly mirrorActorUserId?: string },
): RebuildResult => new SyncMaterializer({ db, now }).rebuildAll(options);

export const syncDocumentFromReadModel = (
  db: DatabaseSync,
  documentName: string,
  now?: () => Date,
): boolean => new SyncMaterializer({ db, now }).syncDocumentFromReadModel(documentName);
