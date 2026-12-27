import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  NOTE_ID_MAX_LENGTH,
  NOTE_LIST_DEFAULT_LIMIT,
  NOTE_LIST_MAX_LIMIT,
  validateNoteBody,
  validateNotePinned,
  validateNoteSearch,
  validateNoteTitle,
  type NoteDto,
  type NoteLinkDto,
  type NoteLinkTargetKind,
  type NoteListResponse,
  type ValidationResult,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { resolveProjectPermissions, type ProjectPermissions } from "../projects/permissions";
import { SyncMaterializer } from "../sync/materializer";
import type { SyncAccessRevoker } from "../sync/registry";
import { recalculateNoteLinks, recalculateWorkspaceNoteLinks, type NoteRow } from "./links";

export type NoteErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "project_not_found"
  | "note_not_found"
  | "task_not_found"
  | "service_unavailable";

export class NoteError extends HttpError {
  readonly code: NoteErrorCode;

  constructor(code: NoteErrorCode, status: number) {
    super(code, status);
    this.name = "NoteError";
    this.code = code;
  }
}

export interface NotesServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
}

export interface CreateNoteInput {
  readonly title?: unknown;
  readonly body?: unknown;
  readonly pinned?: unknown;
  readonly projectId?: unknown;
}

export interface UpdateNoteInput extends CreateNoteInput {}

export interface NoteListQueryInput {
  readonly projectId?: unknown;
  readonly q?: unknown;
  readonly search?: unknown;
  readonly pinned?: unknown;
  readonly limit?: unknown;
  readonly offset?: unknown;
}

interface NoteProjectRow {
  id: string;
  workspace_id: string;
  archived_at: string | null;
  workspace_kind: string;
}

interface NoteLinkRow {
  source_note_id: string;
  workspace_id: string;
  target_kind: string;
  target_id: string;
  raw: string;
  label: string | null;
  position: number;
  created_at: string;
}

interface TaskBacklinkRow {
  id: string;
  project_id: string;
  workspace_id: string;
  responsible_user_id: string | null;
  archived_at: string | null;
  workspace_kind: string;
}

interface ParsedNoteQuery {
  readonly projectId?: string;
  readonly search?: string;
  readonly pinned?: boolean;
  readonly limit: number;
  readonly offset: number;
}

const NOTE_SELECT =
  "SELECT id, workspace_id, project_id, title, body, pinned, created_by, created_at, " +
  "updated_at, archived_at FROM notes ";

const LINK_SELECT =
  "SELECT source_note_id, workspace_id, target_kind, target_id, raw, label, position, " +
  "created_at FROM note_links ";

const invalidInput: () => never = () => {
  throw new NoteError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const parseNonNegativeInt = (raw: unknown, fallback: number, min: number, max: number): number => {
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    return invalidInput();
  }
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return invalidInput();
  }
  return value;
};

const parsePinnedFilter = (raw: unknown): boolean | undefined => {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw === "boolean") {
    return raw;
  }
  if (raw === "true" || raw === "1") {
    return true;
  }
  if (raw === "false" || raw === "0") {
    return false;
  }
  return invalidInput();
};

export class NotesService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly syncMaterializer: SyncMaterializer;
  private transactionDepth = 0;

  constructor({ db, now, revoker }: NotesServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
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

  private syncSnapshot(documentName: string, createIfMissing = false): void {
    if (this.transactionDepth > 0) {
      return;
    }
    this.syncMaterializer.syncDocumentFromReadModel(
      documentName,
      createIfMissing ? { createIfMissing: true } : undefined,
    );
  }

  private findWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): { kind: string; role: string } | undefined {
    return this.db
      .prepare(
        "SELECT w.kind AS kind, wm.role AS role FROM workspaces w " +
          "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "WHERE w.id = ?",
      )
      .get(userId, workspaceId) as { kind: string; role: string } | undefined;
  }

  private requireWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): { workspaceId: string; role: string } {
    const membership = this.findWorkspaceMembership(userId, workspaceId);
    if (membership) {
      if (membership.kind !== "team") {
        throw new NoteError("workspace_not_team", 400);
      }
      return { workspaceId, role: membership.role };
    }
    const workspace = this.db
      .prepare("SELECT kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { kind: string } | undefined;
    if (!workspace || workspace.kind !== "team") {
      throw new NoteError("workspace_not_found", 404);
    }
    throw new NoteError("forbidden", 403);
  }

  private getNoteProjectRow(projectId: string): NoteProjectRow | undefined {
    return this.db
      .prepare(
        "SELECT p.id, p.workspace_id, p.archived_at, w.kind AS workspace_kind " +
          "FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?",
      )
      .get(projectId) as unknown as NoteProjectRow | undefined;
  }

  private requireProjectAccess(
    userId: string,
    projectId: string,
  ): { project: NoteProjectRow; permissions: ProjectPermissions } {
    const project = this.getNoteProjectRow(projectId);
    if (!project || project.archived_at !== null) {
      throw new NoteError("project_not_found", 404);
    }
    const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
    if (!permissions || !permissions.canView()) {
      throw new NoteError("project_not_found", 404);
    }
    if (project.workspace_kind !== "team") {
      throw new NoteError("workspace_not_team", 400);
    }
    return { project, permissions };
  }

  private canWriteProjectNotes(permissions: ProjectPermissions): boolean {
    return (
      !permissions.ownOnly &&
      (permissions.canProject("edit_tasks") || permissions.canProject("manage_board"))
    );
  }

  private accessibleProjectSet(userId: string, workspaceId: string): Set<string> {
    const rows = this.db
      .prepare(
        "SELECT id FROM projects WHERE workspace_id = ? AND archived_at IS NULL " +
          "ORDER BY created_at ASC, id ASC",
      )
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

  private getNoteRow(noteId: string): NoteRow | undefined {
    const row = this.db.prepare(`${NOTE_SELECT}WHERE id = ?`).get(noteId);
    return row as unknown as NoteRow | undefined;
  }

  private getNoteRowOrThrow(noteId: string): NoteRow {
    const row = this.getNoteRow(noteId);
    if (!row) {
      throw new NoteError("note_not_found", 404);
    }
    return row;
  }

  private noteReadableByUser(userId: string, row: NoteRow): boolean {
    if (row.archived_at !== null) {
      return false;
    }
    const membership = this.findWorkspaceMembership(userId, row.workspace_id);
    if (!membership || membership.kind !== "team") {
      return false;
    }
    if (row.project_id === null) {
      return true;
    }
    const project = this.getNoteProjectRow(row.project_id);
    if (!project || project.workspace_id !== row.workspace_id || project.archived_at !== null) {
      return false;
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId: row.project_id,
      userId,
    });
    return permissions !== null && permissions.canView();
  }

  private requireNoteRead(
    userId: string,
    noteId: string,
  ): { row: NoteRow; workspaceRole: string; projectPermissions: ProjectPermissions | null } {
    const row = this.getNoteRow(noteId);
    if (!row) {
      throw new NoteError("note_not_found", 404);
    }
    const membership = this.findWorkspaceMembership(userId, row.workspace_id);
    if (!membership) {
      throw new NoteError("note_not_found", 404);
    }
    if (membership.kind !== "team") {
      throw new NoteError("workspace_not_team", 400);
    }
    if (row.archived_at !== null) {
      throw new NoteError("note_not_found", 404);
    }
    if (row.project_id !== null) {
      const project = this.getNoteProjectRow(row.project_id);
      if (!project || project.workspace_id !== row.workspace_id || project.archived_at !== null) {
        throw new NoteError("note_not_found", 404);
      }
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: row.project_id,
        userId,
      });
      if (!permissions || !permissions.canView()) {
        throw new NoteError("note_not_found", 404);
      }
      return { row, workspaceRole: membership.role, projectPermissions: permissions };
    }
    return { row, workspaceRole: membership.role, projectPermissions: null };
  }

  private requireNoteWrite(
    userId: string,
    noteId: string,
  ): { row: NoteRow; workspaceRole: string; projectPermissions: ProjectPermissions | null } {
    const access = this.requireNoteRead(userId, noteId);
    if (access.row.project_id !== null) {
      if (!access.projectPermissions || !this.canWriteProjectNotes(access.projectPermissions)) {
        throw new NoteError("forbidden", 403);
      }
    } else if (
      access.row.created_by !== userId &&
      access.workspaceRole !== "owner" &&
      access.workspaceRole !== "admin"
    ) {
      throw new NoteError("forbidden", 403);
    }
    return access;
  }

  private toNoteDto(row: NoteRow): NoteDto {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      title: row.title,
      body: row.body,
      pinned: Number(row.pinned) === 1,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at,
    };
  }

  private toLinkDto(row: NoteLinkRow): NoteLinkDto {
    return {
      sourceNoteId: row.source_note_id,
      workspaceId: row.workspace_id,
      targetKind: row.target_kind as NoteLinkTargetKind,
      targetId: row.target_id,
      raw: row.raw,
      label: row.label,
      position: Number(row.position),
      createdAt: row.created_at,
    };
  }

  private parseNoteListQuery(input: NoteListQueryInput): ParsedNoteQuery {
    const search = unwrap(validateNoteSearch(input.q ?? input.search));
    let projectId: string | undefined;
    if (input.projectId !== undefined && input.projectId !== null && input.projectId !== "") {
      if (typeof input.projectId !== "string") {
        invalidInput();
      }
      const trimmed = input.projectId.trim();
      if (trimmed.length > 0) {
        if (trimmed.length > NOTE_ID_MAX_LENGTH) {
          invalidInput();
        }
        projectId = trimmed;
      }
    }
    return {
      projectId,
      search,
      pinned: parsePinnedFilter(input.pinned),
      limit: parseNonNegativeInt(input.limit, NOTE_LIST_DEFAULT_LIMIT, 1, NOTE_LIST_MAX_LIMIT),
      offset: parseNonNegativeInt(input.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    };
  }

  private filterAndPaginateNotes(
    rows: readonly NoteRow[],
    query: ParsedNoteQuery,
  ): NoteListResponse {
    let filtered = [...rows];
    if (query.pinned !== undefined) {
      filtered = filtered.filter((row) => (Number(row.pinned) === 1) === query.pinned);
    }
    if (query.search !== undefined) {
      const needle = query.search.toLowerCase();
      filtered = filtered.filter(
        (row) =>
          row.title.toLowerCase().includes(needle) || row.body.toLowerCase().includes(needle),
      );
    }
    const total = filtered.length;
    const page = filtered.slice(query.offset, query.offset + query.limit);
    return {
      notes: page.map((row) => this.toNoteDto(row)),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  listWorkspaceNotes(
    userId: string,
    workspaceId: string,
    input: NoteListQueryInput = {},
  ): NoteListResponse {
    const membership = this.requireWorkspaceMembership(userId, workspaceId);
    const query = this.parseNoteListQuery(input);
    let accessible: Set<string>;
    if (query.projectId !== undefined) {
      const { project, permissions } = this.requireProjectAccess(userId, query.projectId);
      if (project.workspace_id !== workspaceId) {
        throw new NoteError("project_not_found", 404);
      }
      if (!permissions.canView()) {
        throw new NoteError("project_not_found", 404);
      }
      accessible = new Set([project.id]);
    } else {
      accessible = this.accessibleProjectSet(userId, membership.workspaceId);
    }
    const rows = this.db
      .prepare(
        `${NOTE_SELECT}WHERE workspace_id = ? AND archived_at IS NULL ` +
          "ORDER BY pinned DESC, updated_at DESC, id ASC",
      )
      .all(workspaceId) as unknown as NoteRow[];
    const visible = rows.filter((row) =>
      query.projectId !== undefined
        ? row.project_id === query.projectId
        : row.project_id === null || accessible.has(row.project_id),
    );
    return this.filterAndPaginateNotes(visible, query);
  }

  listProjectNotes(
    userId: string,
    projectId: string,
    input: NoteListQueryInput = {},
  ): NoteListResponse {
    const { project } = this.requireProjectAccess(userId, projectId);
    const query = this.parseNoteListQuery(input);
    const rows = this.db
      .prepare(
        `${NOTE_SELECT}WHERE workspace_id = ? AND project_id = ? AND archived_at IS NULL ` +
          "ORDER BY pinned DESC, updated_at DESC, id ASC",
      )
      .all(project.workspace_id, projectId) as unknown as NoteRow[];
    return this.filterAndPaginateNotes(rows, query);
  }

  createWorkspaceNote(userId: string, workspaceId: string, input: CreateNoteInput): NoteDto {
    const membership = this.requireWorkspaceMembership(userId, workspaceId);
    if (input.projectId !== undefined && input.projectId !== null) {
      invalidInput();
    }
    const title = unwrap(validateNoteTitle(input.title));
    const body = unwrap(validateNoteBody(input.body));
    const pinned = input.pinned === undefined ? false : unwrap(validateNotePinned(input.pinned));
    const noteId = randomUUID();
    const now = this.nowIso();
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by, " +
            "created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)",
        )
        .run(noteId, membership.workspaceId, title, body, pinned ? 1 : 0, userId, now, now);
      recalculateWorkspaceNoteLinks(this.db, membership.workspaceId, now);
    });
    this.syncSnapshot(`note:${noteId}`, true);
    return this.toNoteDto(this.getNoteRowOrThrow(noteId));
  }

  createProjectNote(userId: string, projectId: string, input: CreateNoteInput): NoteDto {
    const { project, permissions } = this.requireProjectAccess(userId, projectId);
    if (!this.canWriteProjectNotes(permissions)) {
      throw new NoteError("forbidden", 403);
    }
    if (
      input.projectId !== undefined &&
      input.projectId !== null &&
      (typeof input.projectId !== "string" || input.projectId.trim() !== projectId)
    ) {
      invalidInput();
    }
    const title = unwrap(validateNoteTitle(input.title));
    const body = unwrap(validateNoteBody(input.body));
    const pinned = input.pinned === undefined ? false : unwrap(validateNotePinned(input.pinned));
    const noteId = randomUUID();
    const now = this.nowIso();
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO notes (id, workspace_id, project_id, title, body, pinned, created_by, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          noteId,
          project.workspace_id,
          projectId,
          title,
          body,
          pinned ? 1 : 0,
          userId,
          now,
          now,
        );
      recalculateWorkspaceNoteLinks(this.db, project.workspace_id, now);
    });
    this.syncSnapshot(`note:${noteId}`, true);
    return this.toNoteDto(this.getNoteRowOrThrow(noteId));
  }

  getNote(userId: string, noteId: string): NoteDto {
    const { row } = this.requireNoteRead(userId, noteId);
    return this.toNoteDto(row);
  }

  updateNote(userId: string, noteId: string, input: UpdateNoteInput): NoteDto {
    const access = this.requireNoteWrite(userId, noteId);
    const row = access.row;
    const title = input.title === undefined ? row.title : unwrap(validateNoteTitle(input.title));
    const body = input.body === undefined ? row.body : unwrap(validateNoteBody(input.body));
    const pinned =
      input.pinned === undefined
        ? Number(row.pinned) === 1
        : unwrap(validateNotePinned(input.pinned));
    let nextProjectId = row.project_id;
    if (input.projectId !== undefined) {
      if (input.projectId === null) {
        nextProjectId = null;
      } else if (typeof input.projectId === "string") {
        const trimmed = input.projectId.trim();
        if (trimmed.length === 0 || trimmed.length > NOTE_ID_MAX_LENGTH) {
          invalidInput();
        }
        nextProjectId = trimmed;
      } else {
        invalidInput();
      }
      if (nextProjectId !== row.project_id && nextProjectId !== null) {
        const destination = this.getNoteProjectRow(nextProjectId);
        if (!destination || destination.archived_at !== null) {
          throw new NoteError("project_not_found", 404);
        }
        const destinationPermissions = resolveProjectPermissions({
          db: this.db,
          projectId: nextProjectId,
          userId,
        });
        if (
          !destinationPermissions ||
          !destinationPermissions.canView() ||
          destination.workspace_id !== row.workspace_id
        ) {
          throw new NoteError("project_not_found", 404);
        }
        if (destination.workspace_kind !== "team") {
          throw new NoteError("workspace_not_team", 400);
        }
        if (!this.canWriteProjectNotes(destinationPermissions)) {
          throw new NoteError("forbidden", 403);
        }
      }
    }
    const scopeChanged = nextProjectId !== row.project_id;
    const titleChanged = title !== row.title;
    const bodyChanged = body !== row.body;
    const pinnedChanged = pinned !== (Number(row.pinned) === 1);
    if (!scopeChanged && !titleChanged && !bodyChanged && !pinnedChanged) {
      return this.toNoteDto(row);
    }
    const now = this.nowIso();
    this.transaction(() => {
      this.db
        .prepare(
          "UPDATE notes SET title = ?, body = ?, pinned = ?, project_id = ?, updated_at = ? " +
            "WHERE id = ?",
        )
        .run(title, body, pinned ? 1 : 0, nextProjectId, now, row.id);
      if (titleChanged || scopeChanged) {
        recalculateWorkspaceNoteLinks(this.db, row.workspace_id, now);
      } else {
        recalculateNoteLinks(this.db, row.id, now);
      }
    });
    this.syncSnapshot(`note:${row.id}`, true);
    if (scopeChanged) {
      this.revoker?.revokeNote(row.id);
    }
    return this.toNoteDto(this.getNoteRowOrThrow(row.id));
  }

  deleteNote(userId: string, noteId: string): void {
    const { row } = this.requireNoteWrite(userId, noteId);
    const now = this.nowIso();
    this.transaction(() => {
      this.db.prepare("DELETE FROM notes WHERE id = ?").run(row.id);
      recalculateWorkspaceNoteLinks(this.db, row.workspace_id, now);
    });
    this.syncSnapshot(`note:${row.id}`);
    this.revoker?.revokeNote(row.id);
  }

  private linkTargetVisible(
    userId: string,
    workspaceId: string,
    targetKind: string,
    targetId: string,
  ): boolean {
    if (targetKind === "note") {
      const row = this.getNoteRow(targetId);
      return (
        row !== undefined &&
        row.workspace_id === workspaceId &&
        this.noteReadableByUser(userId, row)
      );
    }
    if (targetKind === "project") {
      const project = this.getNoteProjectRow(targetId);
      if (!project || project.workspace_id !== workspaceId || project.archived_at !== null) {
        return false;
      }
      if (project.workspace_kind !== "team") {
        return false;
      }
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: targetId,
        userId,
      });
      return permissions !== null && permissions.canView();
    }
    if (targetKind === "task") {
      const task = this.db
        .prepare(
          "SELECT t.id, t.project_id, t.workspace_id, t.responsible_user_id, t.archived_at, " +
            "w.kind AS workspace_kind FROM tasks t JOIN workspaces w ON w.id = t.workspace_id " +
            "WHERE t.id = ?",
        )
        .get(targetId) as unknown as TaskBacklinkRow | undefined;
      if (
        !task ||
        task.workspace_id !== workspaceId ||
        task.archived_at !== null ||
        task.workspace_kind !== "team"
      ) {
        return false;
      }
      const project = this.getNoteProjectRow(task.project_id);
      if (!project || project.workspace_id !== workspaceId || project.archived_at !== null) {
        return false;
      }
      const permissions = resolveProjectPermissions({
        db: this.db,
        projectId: task.project_id,
        userId,
      });
      if (!permissions) {
        return false;
      }
      const assigned =
        task.responsible_user_id === userId ||
        Boolean(
          this.db
            .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
            .get(task.id, userId),
        );
      return permissions.can("view_project", assigned);
    }
    return false;
  }

  private loadBacklinks(
    userId: string,
    workspaceId: string,
    targetKind: NoteLinkTargetKind,
    targetId: string,
  ): NoteLinkDto[] {
    const rows = this.db
      .prepare(
        `${LINK_SELECT}WHERE workspace_id = ? AND target_kind = ? AND target_id = ? ` +
          "ORDER BY created_at ASC, position ASC, source_note_id ASC",
      )
      .all(workspaceId, targetKind, targetId) as unknown as NoteLinkRow[];
    const readable = new Map<string, boolean>();
    const filtered = rows.filter((row) => {
      const cached = readable.get(row.source_note_id);
      if (cached !== undefined) {
        return cached;
      }
      const source = this.getNoteRow(row.source_note_id);
      const visible =
        source !== undefined &&
        source.workspace_id === workspaceId &&
        this.noteReadableByUser(userId, source);
      readable.set(row.source_note_id, visible);
      return visible;
    });
    return filtered.map((row) => this.toLinkDto(row));
  }

  listNoteLinks(userId: string, noteId: string): NoteLinkDto[] {
    const { row } = this.requireNoteRead(userId, noteId);
    const rows = this.db
      .prepare(
        `${LINK_SELECT}WHERE source_note_id = ? ` +
          "ORDER BY position ASC, target_kind ASC, target_id ASC",
      )
      .all(row.id) as unknown as NoteLinkRow[];
    return rows
      .filter((link) =>
        this.linkTargetVisible(userId, link.workspace_id, link.target_kind, link.target_id),
      )
      .map((link) => this.toLinkDto(link));
  }

  listNoteBacklinks(userId: string, noteId: string): NoteLinkDto[] {
    const { row } = this.requireNoteRead(userId, noteId);
    return this.loadBacklinks(userId, row.workspace_id, "note", row.id);
  }

  listProjectBacklinks(userId: string, projectId: string): NoteLinkDto[] {
    const { project } = this.requireProjectAccess(userId, projectId);
    return this.loadBacklinks(userId, project.workspace_id, "project", project.id);
  }

  listTaskBacklinks(userId: string, taskId: string): NoteLinkDto[] {
    const task = this.db
      .prepare(
        "SELECT t.id, t.project_id, t.workspace_id, t.responsible_user_id, t.archived_at, " +
          "w.kind AS workspace_kind FROM tasks t JOIN workspaces w ON w.id = t.workspace_id " +
          "WHERE t.id = ?",
      )
      .get(taskId) as unknown as TaskBacklinkRow | undefined;
    if (!task || task.archived_at !== null) {
      throw new NoteError("task_not_found", 404);
    }
    const project = this.getNoteProjectRow(task.project_id);
    if (!project || project.workspace_id !== task.workspace_id || project.archived_at !== null) {
      throw new NoteError("task_not_found", 404);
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
      throw new NoteError("task_not_found", 404);
    }
    if (task.workspace_kind !== "team") {
      throw new NoteError("workspace_not_team", 400);
    }
    return this.loadBacklinks(userId, task.workspace_id, "task", task.id);
  }
}
