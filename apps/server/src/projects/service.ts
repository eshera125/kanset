import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  isProjectWallpaperMime,
  makeProjectPermissionFlags,
  makeProjectWallpaperMarker,
  parseProjectWallpaperUploadMarker,
  PROJECT_PERMISSION_FLAGS,
  PROJECT_PREFIX_MAX_LENGTH,
  PROJECT_PRESET_FLAGS,
  PROJECT_ROLE_PRESETS,
  PROJECT_WALLPAPER_MAX_SIZE_BYTES,
  projectWallpaperUrl,
  validateGroupId,
  validateProjectBackground,
  validateProjectBoardSettings,
  validateProjectColor,
  validateProjectDescription,
  validateProjectIcon,
  validateProjectName,
  validateProjectOwnOnly,
  validateProjectPermissionFlags,
  validateProjectPrefix,
  validateProjectRoleName,
  validateProjectVisibilityMode,
  validateUserId,
  type ProjectDto,
  type ProjectMemberDto,
  type ProjectPermissionFlag,
  type ProjectPermissionFlags,
  type ProjectPermissionsDto,
  type ProjectRoleDto,
  type ProjectRolePreset,
  type ProjectWallpaperDto,
  type ProjectWallpaperMimeType,
  type ProjectWallpaperResponse,
  type ValidationResult,
  type WorkspaceRole,
} from "@kanset/shared";
import { loadWallpapersDir } from "../config";
import { HttpError } from "../errors";
import { recalculateWorkspaceNoteLinks } from "../notes/links";
import { SyncMaterializer, type SyncDocumentFromReadModelOptions } from "../sync/materializer";
import type { SyncAccessRevoker } from "../sync/registry";
import { resolveProjectPermissions, type ProjectPermissions } from "./permissions";
import {
  detectProjectWallpaperMime,
  projectWallpaperChecksum,
  ProjectWallpaperStore,
  sanitizeProjectWallpaperFilename,
} from "./wallpaper-store";

export type ProjectErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "project_not_found"
  | "prefix_taken"
  | "role_not_found"
  | "role_immutable"
  | "role_name_taken"
  | "role_in_use"
  | "project_member_not_found"
  | "project_member_exists"
  | "last_manager"
  | "user_not_found"
  | "member_not_found"
  | "group_not_found"
  | "wallpaper_type_invalid"
  | "wallpaper_too_large"
  | "wallpaper_not_found"
  | "service_unavailable";

export class ProjectError extends HttpError {
  readonly code: ProjectErrorCode;

  constructor(code: ProjectErrorCode, status: number) {
    super(code, status);
    this.name = "ProjectError";
    this.code = code;
  }
}

export interface ProjectServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
  readonly wallpapersDir?: string;
  readonly entitlements?: import("../entitlements/service").EntitlementsService;
}

export interface UploadProjectWallpaperInput {
  readonly contentType?: string | null;
  readonly bytes?: Uint8Array;
  readonly filename?: string | null;
}

export interface ProjectWallpaperFile {
  readonly bytes: Buffer;
  readonly mime: ProjectWallpaperMimeType;
  readonly checksum: string;
  readonly updatedAt: string;
  readonly size: number;
}

export interface CreateProjectInput {
  readonly name?: unknown;
  readonly prefix?: unknown;
  readonly color?: unknown;
  readonly icon?: unknown;
  readonly description?: unknown;
  readonly background?: unknown;
  readonly boardSettings?: unknown;
}

export interface UpdateProjectInput {
  readonly name?: unknown;
  readonly prefix?: unknown;
  readonly color?: unknown;
  readonly icon?: unknown;
  readonly description?: unknown;
  readonly background?: unknown;
  readonly boardSettings?: unknown;
  readonly archived?: unknown;
}

export interface CreateProjectRoleInput {
  readonly name?: unknown;
  readonly flags?: unknown;
  readonly ownOnly?: unknown;
  readonly visibility?: unknown;
}

export interface UpdateProjectRoleInput {
  readonly name?: unknown;
  readonly flags?: unknown;
  readonly ownOnly?: unknown;
  readonly visibility?: unknown;
}

export interface AddProjectMemberInput {
  readonly userId?: unknown;
  readonly groupId?: unknown;
  readonly roleId?: unknown;
}

export interface UpdateProjectMemberInput {
  readonly roleId?: unknown;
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

interface ProjectRoleRow {
  id: string;
  workspace_id: string;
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
  created_at: string;
  updated_at: string;
}

interface ProjectMemberRow {
  id: string;
  workspace_id: string;
  project_id: string;
  user_id: string | null;
  group_id: string | null;
  role_id: string;
  role_name: string;
  role_preset: string | null;
  created_at: string;
  updated_at: string;
}

interface ProjectWallpaperRow {
  project_id: string;
  storage_key: string;
  filename: string;
  mime: ProjectWallpaperMimeType;
  size_bytes: number;
  checksum: string;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

const PROJECT_SELECT =
  "SELECT p.id, p.workspace_id, p.name, p.color, p.icon, p.prefix, p.description, " +
  "p.background, p.archived_at, p.board_default_group_field, p.board_done_column_id, " +
  "p.created_at, p.updated_at FROM projects p ";

const PROJECT_ROLE_SELECT =
  "SELECT pr.id, pr.workspace_id, pr.project_id, pr.name, pr.preset, pr.builtin, " +
  "pr.view_project, pr.edit_tasks, pr.manage_board, pr.manage_fields, " +
  "pr.manage_automations, pr.manage_members, pr.comment, pr.own_only, " +
  "pr.created_at, pr.updated_at FROM project_roles pr ";

const PROJECT_MEMBER_SELECT =
  "SELECT pm.id, pm.workspace_id, pm.project_id, pm.user_id, pm.group_id, pm.role_id, " +
  "pm.created_at, pm.updated_at, pr.name AS role_name, pr.preset AS role_preset " +
  "FROM project_members pm " +
  "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id ";

const invalidInput = (): never => {
  throw new ProjectError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const requireId = (value: unknown): string => {
  if (typeof value !== "string") {
    return invalidInput();
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return invalidInput();
  }
  return trimmed;
};

const rowFlags = (row: ProjectRoleRow): ProjectPermissionFlags => ({
  view_project: Number(row.view_project) === 1,
  edit_tasks: Number(row.edit_tasks) === 1,
  manage_board: Number(row.manage_board) === 1,
  manage_fields: Number(row.manage_fields) === 1,
  manage_automations: Number(row.manage_automations) === 1,
  manage_members: Number(row.manage_members) === 1,
  comment: Number(row.comment) === 1,
});

const flagColumns = (flags: ProjectPermissionFlags): number[] => [
  flags.view_project ? 1 : 0,
  flags.edit_tasks ? 1 : 0,
  flags.manage_board ? 1 : 0,
  flags.manage_fields ? 1 : 0,
  flags.manage_automations ? 1 : 0,
  flags.manage_members ? 1 : 0,
  flags.comment ? 1 : 0,
];

const isManagerRole = (row: ProjectRoleRow): boolean =>
  Number(row.builtin) === 1 && row.preset === "manager";

const canGrantRole = (
  permissions: ProjectPermissions,
  flags: ProjectPermissionFlags,
  ownOnly: boolean,
): boolean => {
  if (permissions.workspaceAdmin) {
    return true;
  }
  if (permissions.ownOnly && !ownOnly) {
    return false;
  }
  return PROJECT_PERMISSION_FLAGS.every(
    (flag) =>
      !flags[flag] ||
      permissions.roles.some((role) => role.flags[flag] && (!role.ownOnly || ownOnly)),
  );
};

const roleExpands = (
  currentFlags: ProjectPermissionFlags,
  currentOwnOnly: boolean,
  nextFlags: ProjectPermissionFlags,
  nextOwnOnly: boolean,
): boolean => {
  if (currentOwnOnly && !nextOwnOnly) {
    return true;
  }
  return PROJECT_PERMISSION_FLAGS.some((flag) => !currentFlags[flag] && nextFlags[flag]);
};

const isSelfMembership = (
  permissions: ProjectPermissions,
  userId: string,
  member: ProjectMemberRow,
): boolean => {
  if (member.user_id === userId) {
    return true;
  }
  if (member.group_id !== null) {
    return permissions.roles.some(
      (role) => role.source === "group" && role.groupId === member.group_id,
    );
  }
  return false;
};

const parseOwnOnly = (
  input: { readonly ownOnly?: unknown; readonly visibility?: unknown },
  fallback: boolean,
): boolean => {
  const hasOwnOnly = input.ownOnly !== undefined;
  const hasVisibility = input.visibility !== undefined;
  if (!hasOwnOnly && !hasVisibility) {
    return fallback;
  }
  let value: boolean | undefined;
  if (hasOwnOnly) {
    value = unwrap(validateProjectOwnOnly(input.ownOnly));
  }
  if (hasVisibility) {
    const mapped = unwrap(validateProjectVisibilityMode(input.visibility));
    if (value !== undefined && value !== mapped) {
      invalidInput();
    }
    value = mapped;
  }
  return value ?? fallback;
};

const toProjectDto = (row: ProjectRow): ProjectDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  color: row.color,
  icon: row.icon,
  prefix: row.prefix,
  description: row.description,
  background: row.background,
  archivedAt: row.archived_at,
  boardSettings: {
    defaultGroupField: row.board_default_group_field,
    doneColumnId: row.board_done_column_id,
  },
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toRoleDto = (row: ProjectRoleRow): ProjectRoleDto => {
  const ownOnly = Number(row.own_only) === 1;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    name: row.name,
    preset: row.preset as ProjectRolePreset | null,
    builtin: Number(row.builtin) === 1,
    flags: rowFlags(row),
    ownOnly,
    visibility: ownOnly ? "own_tasks" : "all_tasks",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const toMemberDto = (row: ProjectMemberRow): ProjectMemberDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  projectId: row.project_id,
  userId: row.user_id,
  groupId: row.group_id,
  roleId: row.role_id,
  roleName: row.role_name,
  rolePreset: row.role_preset as ProjectRolePreset | null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const countProjectManagers = (db: DatabaseSync, projectId: string): number => {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS count FROM (" +
        "SELECT pm.user_id AS user_id FROM project_members pm " +
        "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
        "WHERE pm.project_id = ? AND pr.builtin = 1 AND pr.preset = 'manager' " +
        "AND pm.user_id IS NOT NULL " +
        "UNION " +
        "SELECT gm.user_id AS user_id FROM project_members pm " +
        "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
        "JOIN group_members gm ON gm.group_id = pm.group_id " +
        "AND gm.workspace_id = pm.workspace_id " +
        "WHERE pm.project_id = ? AND pr.builtin = 1 AND pr.preset = 'manager' " +
        "AND pm.group_id IS NOT NULL" +
        ")",
    )
    .get(projectId, projectId);
  return Number(row?.count ?? 0);
};

export class ProjectService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly syncMaterializer: SyncMaterializer;
  private readonly wallpaperStore: ProjectWallpaperStore;
  private readonly taskCoverStore: ProjectWallpaperStore;
  private readonly entitlements?: import("../entitlements/service").EntitlementsService;

  constructor({ db, now, revoker, wallpapersDir, entitlements }: ProjectServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.entitlements = entitlements;
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
    const resolvedWallpapersDir = wallpapersDir ?? loadWallpapersDir();
    this.wallpaperStore = new ProjectWallpaperStore(resolvedWallpapersDir);
    this.taskCoverStore = new ProjectWallpaperStore(join(resolvedWallpapersDir, "task-covers"));
  }

  private syncSnapshot(documentName: string, options?: SyncDocumentFromReadModelOptions): void {
    this.syncMaterializer.syncDocumentFromReadModel(documentName, options);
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

  private requireWorkspaceMembership(
    userId: string,
    workspaceId: string,
  ): { workspaceId: string; role: WorkspaceRole } {
    const row = this.db
      .prepare(
        "SELECT w.id AS workspace_id, wm.role FROM workspaces w " +
          "JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
          "WHERE w.id = ?",
      )
      .get(userId, workspaceId) as { workspace_id: string; role: WorkspaceRole } | undefined;
    if (row) {
      return { workspaceId: row.workspace_id, role: row.role };
    }
    const exists = this.db
      .prepare("SELECT id, kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { id: string; kind: string } | undefined;
    if (!exists || exists.kind !== "team") {
      throw new ProjectError("workspace_not_found", 404);
    }
    throw new ProjectError("forbidden", 403);
  }

  private getProjectRow(projectId: string): ProjectRow | undefined {
    return this.db.prepare(`${PROJECT_SELECT}WHERE p.id = ?`).get(projectId) as unknown as
      ProjectRow | undefined;
  }

  private getProjectDtoOrThrow(projectId: string): ProjectDto {
    const row = this.getProjectRow(projectId);
    if (!row) {
      throw new ProjectError("project_not_found", 404);
    }
    return toProjectDto(row);
  }

  private requireProjectAccess(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const project = this.getProjectRow(projectId);
    if (!project) {
      throw new ProjectError("project_not_found", 404);
    }
    const membership = this.db
      .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .get(project.workspace_id, userId) as { role: WorkspaceRole } | undefined;
    if (!membership) {
      throw new ProjectError("project_not_found", 404);
    }
    const permissions = resolveProjectPermissions({ db: this.db, projectId, userId });
    if (!permissions || !permissions.canView()) {
      throw new ProjectError("project_not_found", 404);
    }
    return { project, permissions };
  }

  private requireProjectFlag(
    userId: string,
    projectId: string,
    flag: ProjectPermissionFlag,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const access = this.requireProjectAccess(userId, projectId);
    if (!access.permissions.canProject(flag)) {
      throw new ProjectError("forbidden", 403);
    }
    return access;
  }

  private requireWallpaperTeamAccess(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    return this.requireProjectAccess(userId, projectId);
  }

  private requireWallpaperManageAccess(
    userId: string,
    projectId: string,
  ): { project: ProjectRow; permissions: ProjectPermissions } {
    const access = this.requireWallpaperTeamAccess(userId, projectId);
    if (!access.permissions.canProject("manage_board")) {
      throw new ProjectError("forbidden", 403);
    }
    return access;
  }

  assertCanManageWallpaper(userId: string, projectId: string): void {
    this.requireWallpaperManageAccess(userId, projectId);
  }

  private getWallpaperRow(projectId: string): ProjectWallpaperRow | undefined {
    return this.db
      .prepare(
        "SELECT project_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by, " +
          "created_at, updated_at FROM project_wallpapers WHERE project_id = ?",
      )
      .get(projectId) as unknown as ProjectWallpaperRow | undefined;
  }

  uploadWallpaper(
    userId: string,
    projectId: string,
    input: UploadProjectWallpaperInput,
  ): ProjectWallpaperResponse {
    this.requireWallpaperManageAccess(userId, projectId);
    const rawContentType = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!isProjectWallpaperMime(rawContentType)) {
      throw new ProjectError("wallpaper_type_invalid", 400);
    }
    const mime = rawContentType;
    const bytes = input.bytes ?? new Uint8Array();
    if (bytes.length === 0 || bytes.length > PROJECT_WALLPAPER_MAX_SIZE_BYTES) {
      throw new ProjectError(
        bytes.length > PROJECT_WALLPAPER_MAX_SIZE_BYTES
          ? "wallpaper_too_large"
          : "wallpaper_type_invalid",
        bytes.length > PROJECT_WALLPAPER_MAX_SIZE_BYTES ? 413 : 400,
      );
    }
    if (detectProjectWallpaperMime(bytes) !== mime) {
      throw new ProjectError("wallpaper_type_invalid", 400);
    }
    const checksum = projectWallpaperChecksum(bytes);
    let storageKey: string | null = null;
    let committed: { result: ProjectWallpaperResponse; previousStorageKey: string | null };
    try {
      committed = this.transaction(() => {
        this.requireWallpaperManageAccess(userId, projectId);
        const existing = this.getWallpaperRow(projectId);
        this.entitlements?.assertCanUseStorage(bytes.length - (existing?.size_bytes ?? 0));
        storageKey = this.wallpaperStore.write(bytes, mime);
        const now = this.nowIso();
        this.db
          .prepare(
            "INSERT INTO project_wallpapers (project_id, storage_key, filename, mime, " +
              "size_bytes, checksum, uploaded_by, created_at, updated_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT(project_id) DO UPDATE SET storage_key = excluded.storage_key, " +
              "filename = excluded.filename, mime = excluded.mime, " +
              "size_bytes = excluded.size_bytes, checksum = excluded.checksum, " +
              "uploaded_by = excluded.uploaded_by, updated_at = excluded.updated_at",
          )
          .run(
            projectId,
            storageKey,
            sanitizeProjectWallpaperFilename(input.filename, mime),
            mime,
            bytes.length,
            checksum,
            userId,
            now,
            now,
          );
        this.db
          .prepare("UPDATE projects SET background = ?, updated_at = ? WHERE id = ?")
          .run(makeProjectWallpaperMarker(projectId), now, projectId);
        const project = this.getProjectDtoOrThrow(projectId);
        const wallpaper: ProjectWallpaperDto = {
          url: projectWallpaperUrl(projectId, checksum),
          mime,
          size: bytes.length,
          checksum,
          updatedAt: now,
        };
        return {
          result: { project, wallpaper },
          previousStorageKey: existing?.storage_key ?? null,
        };
      });
    } catch (error) {
      if (storageKey !== null) this.wallpaperStore.remove(storageKey);
      throw error;
    }
    if (committed.previousStorageKey && committed.previousStorageKey !== storageKey) {
      this.wallpaperStore.remove(committed.previousStorageKey);
    }
    this.syncSnapshot(`project:${projectId}`, { createIfMissing: true });
    return committed.result;
  }

  getWallpaper(userId: string, projectId: string): ProjectWallpaperFile {
    this.requireWallpaperTeamAccess(userId, projectId);
    const row = this.getWallpaperRow(projectId);
    if (!row) {
      throw new ProjectError("wallpaper_not_found", 404);
    }
    const bytes = this.wallpaperStore.read(row.storage_key);
    if (!bytes) {
      throw new ProjectError("wallpaper_not_found", 404);
    }
    return {
      bytes,
      mime: row.mime,
      checksum: row.checksum,
      updatedAt: row.updated_at,
      size: Number(row.size_bytes),
    };
  }

  deleteWallpaper(userId: string, projectId: string): ProjectDto {
    this.requireWallpaperManageAccess(userId, projectId);
    const committed = this.transaction(() => {
      const access = this.requireWallpaperManageAccess(userId, projectId);
      const row = this.getWallpaperRow(projectId);
      const hasMarker = parseProjectWallpaperUploadMarker(access.project.background) !== null;
      if (!row && !hasMarker) {
        throw new ProjectError("wallpaper_not_found", 404);
      }
      if (row) {
        this.db.prepare("DELETE FROM project_wallpapers WHERE project_id = ?").run(projectId);
      }
      this.db
        .prepare("UPDATE projects SET background = NULL, updated_at = ? WHERE id = ?")
        .run(this.nowIso(), projectId);
      return {
        project: this.getProjectDtoOrThrow(projectId),
        previousStorageKey: row?.storage_key ?? null,
      };
    });
    if (committed.previousStorageKey) {
      this.wallpaperStore.remove(committed.previousStorageKey);
    }
    this.syncSnapshot(`project:${projectId}`);
    return committed.project;
  }

  private hasPrefixConflict(
    workspaceId: string,
    prefix: string,
    excludeProjectId?: string,
  ): boolean {
    const row =
      excludeProjectId === undefined
        ? this.db
            .prepare("SELECT id FROM projects WHERE workspace_id = ? AND prefix = ?")
            .get(workspaceId, prefix)
        : this.db
            .prepare("SELECT id FROM projects WHERE workspace_id = ? AND prefix = ? AND id != ?")
            .get(workspaceId, prefix, excludeProjectId);
    return Boolean(row);
  }

  private deriveProjectPrefix(workspaceId: string, name: string): string {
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
    while (this.hasPrefixConflict(workspaceId, candidate)) {
      const suffixText = String(suffix);
      candidate = `${base.slice(0, PROJECT_PREFIX_MAX_LENGTH - suffixText.length)}${suffixText}`;
      suffix += 1;
    }
    return candidate;
  }

  private getRoleRow(projectId: string, roleId: string): ProjectRoleRow | undefined {
    return this.db
      .prepare(`${PROJECT_ROLE_SELECT}WHERE pr.project_id = ? AND pr.id = ?`)
      .get(projectId, roleId) as unknown as ProjectRoleRow | undefined;
  }

  private getRoleDtoOrThrow(projectId: string, roleId: string): ProjectRoleDto {
    const row = this.getRoleRow(projectId, roleId);
    if (!row) {
      throw new ProjectError("role_not_found", 404);
    }
    return toRoleDto(row);
  }

  private hasRoleNameConflict(projectId: string, name: string, excludeRoleId?: string): boolean {
    const row =
      excludeRoleId === undefined
        ? this.db
            .prepare("SELECT id FROM project_roles WHERE project_id = ? AND name = ?")
            .get(projectId, name)
        : this.db
            .prepare("SELECT id FROM project_roles WHERE project_id = ? AND name = ? AND id != ?")
            .get(projectId, name, excludeRoleId);
    return Boolean(row);
  }

  private getMemberRow(projectId: string, memberId: string): ProjectMemberRow | undefined {
    return this.db
      .prepare(`${PROJECT_MEMBER_SELECT}WHERE pm.project_id = ? AND pm.id = ?`)
      .get(projectId, memberId) as unknown as ProjectMemberRow | undefined;
  }

  private getMemberDtoOrThrow(projectId: string, memberId: string): ProjectMemberDto {
    const row = this.getMemberRow(projectId, memberId);
    if (!row) {
      throw new ProjectError("project_member_not_found", 404);
    }
    return toMemberDto(row);
  }

  private countManagers(projectId: string): number {
    return countProjectManagers(this.db, projectId);
  }

  private getRoleAffectedUserIds(projectId: string, roleId: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT pm.user_id AS user_id FROM project_members pm " +
          "WHERE pm.project_id = ? AND pm.role_id = ? AND pm.user_id IS NOT NULL " +
          "UNION " +
          "SELECT gm.user_id AS user_id FROM project_members pm " +
          "JOIN group_members gm ON gm.group_id = pm.group_id " +
          "AND gm.workspace_id = pm.workspace_id " +
          "WHERE pm.project_id = ? AND pm.role_id = ? AND pm.group_id IS NOT NULL",
      )
      .all(projectId, roleId, projectId, roleId) as unknown as { user_id: string }[];
    return rows.map((row) => row.user_id);
  }

  private getMemberAffectedUserIds(member: ProjectMemberRow): string[] {
    if (member.user_id !== null) {
      return [member.user_id];
    }
    if (member.group_id === null) {
      return [];
    }
    const rows = this.db
      .prepare("SELECT user_id FROM group_members WHERE group_id = ? AND workspace_id = ?")
      .all(member.group_id, member.workspace_id) as unknown as { user_id: string }[];
    return rows.map((row) => row.user_id);
  }

  listProjects(userId: string, workspaceId: string): ProjectDto[] {
    const workspace = this.requireWorkspaceMembership(userId, workspaceId);
    const rows =
      workspace.role === "owner" || workspace.role === "admin"
        ? (this.db
            .prepare(
              `${PROJECT_SELECT}WHERE p.workspace_id = ? ORDER BY p.created_at ASC, p.id ASC`,
            )
            .all(workspaceId) as unknown as ProjectRow[])
        : (this.db
            .prepare(
              "SELECT DISTINCT p.id, p.workspace_id, p.name, p.color, p.icon, p.prefix, " +
                "p.description, p.background, p.archived_at, p.board_default_group_field, " +
                "p.board_done_column_id, p.created_at, p.updated_at FROM projects p " +
                "JOIN project_members pm ON pm.project_id = p.id " +
                "AND pm.workspace_id = p.workspace_id " +
                "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
                "WHERE p.workspace_id = ? AND pr.view_project = 1 AND (" +
                "pm.user_id = ? OR (pm.group_id IS NOT NULL AND EXISTS (" +
                "SELECT 1 FROM group_members gm WHERE gm.group_id = pm.group_id " +
                "AND gm.workspace_id = pm.workspace_id AND gm.user_id = ?))) " +
                "ORDER BY p.created_at ASC, p.id ASC",
            )
            .all(workspaceId, userId, userId) as unknown as ProjectRow[]);
    return rows.map(toProjectDto);
  }

  createProject(userId: string, workspaceId: string, input: CreateProjectInput): ProjectDto {
    const membership = this.requireWorkspaceMembership(userId, workspaceId);
    if (membership.role === "guest") {
      throw new ProjectError("forbidden", 403);
    }
    const name = unwrap(validateProjectName(input.name));
    const explicitPrefix =
      input.prefix !== undefined && input.prefix !== null
        ? unwrap(validateProjectPrefix(input.prefix))
        : null;
    const color = unwrap(validateProjectColor(input.color));
    const icon = unwrap(validateProjectIcon(input.icon));
    const description = unwrap(validateProjectDescription(input.description));
    const background = unwrap(
      validateProjectBackground(input.background, { allowUploadMarker: false }),
    );
    const boardSettings = unwrap(validateProjectBoardSettings(input.boardSettings));
    const createdAt = this.nowIso();
    const projectId = randomUUID();

    return this.transaction(() => {
      const prefix = explicitPrefix ?? this.deriveProjectPrefix(workspaceId, name);
      if (explicitPrefix !== null && this.hasPrefixConflict(workspaceId, prefix)) {
        throw new ProjectError("prefix_taken", 409);
      }
      this.db
        .prepare(
          "INSERT INTO projects (id, workspace_id, name, color, icon, prefix, description, " +
            "background, archived_at, board_default_group_field, board_done_column_id, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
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
          boardSettings.defaultGroupField,
          boardSettings.doneColumnId,
          createdAt,
          createdAt,
        );

      let managerRoleId: string | null = null;
      for (const preset of PROJECT_ROLE_PRESETS) {
        const roleId = randomUUID();
        const flags = PROJECT_PRESET_FLAGS[preset];
        this.db
          .prepare(
            "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin, " +
              "view_project, edit_tasks, manage_board, manage_fields, manage_automations, " +
              "manage_members, comment, own_only, created_at, updated_at) " +
              "VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
          )
          .run(
            roleId,
            workspaceId,
            projectId,
            preset,
            preset,
            ...flagColumns(flags),
            createdAt,
            createdAt,
          );
        if (preset === "manager") {
          managerRoleId = roleId;
        }
      }
      if (managerRoleId === null) {
        throw new Error("manager preset role was not created");
      }
      this.db
        .prepare(
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, group_id, role_id, " +
            "created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
        )
        .run(randomUUID(), workspaceId, projectId, userId, managerRoleId, createdAt, createdAt);
      return this.getProjectDtoOrThrow(projectId);
    });
  }

  getProject(userId: string, projectId: string): ProjectDto {
    return toProjectDto(this.requireProjectAccess(userId, projectId).project);
  }

  updateProject(userId: string, projectId: string, input: UpdateProjectInput): ProjectDto {
    const { project } = this.requireProjectFlag(userId, projectId, "manage_board");
    let nextName = project.name;
    let nextPrefix = project.prefix;
    let nextColor = project.color;
    let nextIcon = project.icon;
    let nextDescription = project.description;
    let nextBackground = project.background;
    let nextArchivedAt = project.archived_at;
    let nextBoardSettings = {
      defaultGroupField: project.board_default_group_field,
      doneColumnId: project.board_done_column_id,
    };
    let hasChanges = false;

    if (input.name !== undefined) {
      nextName = unwrap(validateProjectName(input.name));
      hasChanges = true;
    }
    if (input.prefix !== undefined) {
      nextPrefix = unwrap(validateProjectPrefix(input.prefix));
      hasChanges = true;
    }
    if (input.color !== undefined) {
      nextColor = unwrap(validateProjectColor(input.color));
      hasChanges = true;
    }
    if (input.icon !== undefined) {
      nextIcon = unwrap(validateProjectIcon(input.icon));
      hasChanges = true;
    }
    if (input.description !== undefined) {
      nextDescription = unwrap(validateProjectDescription(input.description));
      hasChanges = true;
    }
    if (input.background !== undefined) {
      nextBackground = unwrap(
        validateProjectBackground(input.background, { allowUploadMarker: false }),
      );
      hasChanges = true;
    }
    if (input.boardSettings !== undefined) {
      nextBoardSettings = unwrap(
        validateProjectBoardSettings(input.boardSettings, nextBoardSettings),
      );
      hasChanges = true;
    }
    if (input.archived !== undefined) {
      if (typeof input.archived !== "boolean") {
        invalidInput();
      }
      nextArchivedAt = input.archived ? (project.archived_at ?? this.nowIso()) : null;
      hasChanges = true;
    }

    const committed = this.transaction(() => {
      if (nextPrefix !== project.prefix) {
        if (this.hasPrefixConflict(project.workspace_id, nextPrefix, projectId)) {
          throw new ProjectError("prefix_taken", 409);
        }
      }
      if (!hasChanges) {
        return { project: toProjectDto(project), removedWallpaperKey: null };
      }
      this.db
        .prepare(
          "UPDATE projects SET name = ?, color = ?, icon = ?, prefix = ?, description = ?, " +
            "background = ?, archived_at = ?, board_default_group_field = ?, " +
            "board_done_column_id = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          nextName,
          nextColor,
          nextIcon,
          nextPrefix,
          nextDescription,
          nextBackground,
          nextArchivedAt,
          nextBoardSettings.defaultGroupField,
          nextBoardSettings.doneColumnId,
          this.nowIso(),
          projectId,
        );
      let removedWallpaperKey: string | null = null;
      if (input.background !== undefined && nextBackground !== project.background) {
        const wallpaper = this.getWallpaperRow(projectId);
        if (wallpaper) {
          removedWallpaperKey = wallpaper.storage_key;
          this.db.prepare("DELETE FROM project_wallpapers WHERE project_id = ?").run(projectId);
        }
      }
      return { project: this.getProjectDtoOrThrow(projectId), removedWallpaperKey };
    });
    if (committed.removedWallpaperKey) {
      this.wallpaperStore.remove(committed.removedWallpaperKey);
    }
    if (hasChanges) {
      this.syncSnapshot(`project:${projectId}`);
    }
    const result = committed.project;
    if (project.archived_at === null && result.archivedAt !== null) {
      this.revoker?.revokeProject(projectId);
    }
    return result;
  }

  archiveProject(userId: string, projectId: string): ProjectDto {
    const { project } = this.requireProjectFlag(userId, projectId, "manage_board");
    if (project.archived_at !== null) {
      return toProjectDto(project);
    }
    const now = this.nowIso();
    this.db
      .prepare("UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, projectId);
    this.syncSnapshot(`project:${projectId}`);
    this.revoker?.revokeProject(projectId);
    return this.getProjectDtoOrThrow(projectId);
  }

  restoreProject(userId: string, projectId: string): ProjectDto {
    const { project } = this.requireProjectFlag(userId, projectId, "manage_board");
    if (project.archived_at === null) {
      return toProjectDto(project);
    }
    const now = this.nowIso();
    this.db
      .prepare("UPDATE projects SET archived_at = NULL, updated_at = ? WHERE id = ?")
      .run(now, projectId);
    this.syncSnapshot(`project:${projectId}`);
    return this.getProjectDtoOrThrow(projectId);
  }

  deleteProject(userId: string, projectId: string): void {
    const { project } = this.requireProjectFlag(userId, projectId, "manage_members");
    const now = this.nowIso();
    const { taskIds, mirrorIds, noteIds, wallpaperKey, taskCoverKeys } = this.transaction(() => {
      const ids = (
        this.db.prepare("SELECT id FROM tasks WHERE project_id = ?").all(projectId) as unknown as {
          id: string;
        }[]
      ).map((item) => item.id);
      const externalMirrorIds = (
        this.db
          .prepare(
            "SELECT m.id FROM tasks m JOIN tasks src ON src.id = m.mirror_of_task_id " +
              "WHERE src.project_id = ? AND m.project_id <> ?",
          )
          .all(projectId, projectId) as unknown as { id: string }[]
      ).map((item) => item.id);
      const coverKeys = (
        this.db
          .prepare(
            "SELECT tc.storage_key FROM task_cover_assets tc " +
              "JOIN tasks t ON t.id = tc.task_id WHERE t.project_id = ?",
          )
          .all(projectId) as unknown as { storage_key: string }[]
      ).map((item) => item.storage_key);
      const keptNoteIds = (
        this.db.prepare("SELECT id FROM notes WHERE project_id = ?").all(projectId) as unknown as {
          id: string;
        }[]
      ).map((item) => item.id);
      const wallpaper = this.getWallpaperRow(projectId);
      this.db
        .prepare(
          "DELETE FROM task_cover_assets WHERE task_id IN " +
            "(SELECT id FROM tasks WHERE project_id = ?)",
        )
        .run(projectId);
      this.db.prepare("DELETE FROM project_wallpapers WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM project_members WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM project_roles WHERE project_id = ?").run(projectId);
      this.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
      if (keptNoteIds.length > 0) {
        recalculateWorkspaceNoteLinks(this.db, project.workspace_id, now);
      }
      return {
        taskIds: ids,
        mirrorIds: externalMirrorIds,
        noteIds: keptNoteIds,
        wallpaperKey: wallpaper?.storage_key ?? null,
        taskCoverKeys: coverKeys,
      };
    });
    this.wallpaperStore.remove(wallpaperKey);
    for (const coverKey of new Set(taskCoverKeys)) {
      const stillReferenced = this.db
        .prepare("SELECT 1 AS ok FROM task_cover_refs WHERE storage_key = ?")
        .get(coverKey);
      if (stillReferenced === undefined) {
        this.taskCoverStore.remove(coverKey);
      }
    }
    this.syncSnapshot(`project:${projectId}`);
    for (const taskId of taskIds) {
      this.syncSnapshot(`task:${taskId}`);
    }
    for (const mirrorId of mirrorIds) {
      this.syncSnapshot(`task:${mirrorId}`);
    }
    for (const noteId of noteIds) {
      this.syncSnapshot(`note:${noteId}`);
    }
    this.revoker?.revokeProject(projectId);
  }

  getPermissions(userId: string, projectId: string): ProjectPermissionsDto {
    return this.requireProjectAccess(userId, projectId).permissions.toDto();
  }

  listRoles(userId: string, projectId: string): ProjectRoleDto[] {
    this.requireProjectAccess(userId, projectId);
    const rows = this.db
      .prepare(
        `${PROJECT_ROLE_SELECT}WHERE pr.project_id = ? ` +
          "ORDER BY CASE pr.preset WHEN 'manager' THEN 0 WHEN 'member' THEN 1 " +
          "WHEN 'viewer' THEN 2 ELSE 3 END, pr.created_at ASC, pr.id ASC",
      )
      .all(projectId) as unknown as ProjectRoleRow[];
    return rows.map(toRoleDto);
  }

  createRole(userId: string, projectId: string, input: CreateProjectRoleInput): ProjectRoleDto {
    this.requireProjectFlag(userId, projectId, "manage_members");
    const name = unwrap(validateProjectRoleName(input.name));
    const flagsPatch = unwrap(validateProjectPermissionFlags(input.flags));
    const flags: ProjectPermissionFlags = { ...makeProjectPermissionFlags(), ...flagsPatch };
    const ownOnly = parseOwnOnly(input, false);
    const now = this.nowIso();
    const roleId = randomUUID();

    const result = this.transaction(() => {
      const { project, permissions } = this.requireProjectFlag(userId, projectId, "manage_members");
      if (!canGrantRole(permissions, flags, ownOnly)) {
        throw new ProjectError("forbidden", 403);
      }
      if (this.hasRoleNameConflict(projectId, name)) {
        throw new ProjectError("role_name_taken", 409);
      }
      this.db
        .prepare(
          "INSERT INTO project_roles (id, workspace_id, project_id, name, preset, builtin, " +
            "view_project, edit_tasks, manage_board, manage_fields, manage_automations, " +
            "manage_members, comment, own_only, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          roleId,
          project.workspace_id,
          projectId,
          name,
          ...flagColumns(flags),
          ownOnly ? 1 : 0,
          now,
          now,
        );
      return this.getRoleDtoOrThrow(projectId, roleId);
    });
    this.syncSnapshot(`project:${projectId}`);
    return result;
  }

  updateRole(
    userId: string,
    projectId: string,
    roleId: string,
    input: UpdateProjectRoleInput,
  ): ProjectRoleDto {
    this.requireProjectFlag(userId, projectId, "manage_members");
    const existing = this.getRoleRow(projectId, roleId);
    if (!existing) {
      throw new ProjectError("role_not_found", 404);
    }
    if (Number(existing.builtin) === 1) {
      throw new ProjectError("role_immutable", 403);
    }
    let nextName = existing.name;
    let nextFlags = rowFlags(existing);
    let nextOwnOnly = Number(existing.own_only) === 1;
    let hasChanges = false;

    if (input.name !== undefined) {
      nextName = unwrap(validateProjectRoleName(input.name));
      hasChanges = true;
    }
    if (input.flags !== undefined) {
      const patch = unwrap(validateProjectPermissionFlags(input.flags));
      nextFlags = { ...nextFlags, ...patch };
      hasChanges = true;
    }
    if (input.ownOnly !== undefined || input.visibility !== undefined) {
      nextOwnOnly = parseOwnOnly(input, nextOwnOnly);
      hasChanges = true;
    }
    if (!hasChanges) {
      return toRoleDto(existing);
    }

    let affectedUserIds: string[] = [];
    const result = this.transaction(() => {
      const { permissions } = this.requireProjectFlag(userId, projectId, "manage_members");
      const current = this.getRoleRow(projectId, roleId);
      if (!current) {
        throw new ProjectError("role_not_found", 404);
      }
      if (Number(current.builtin) === 1) {
        throw new ProjectError("role_immutable", 403);
      }
      affectedUserIds = this.getRoleAffectedUserIds(projectId, roleId);
      const currentFlags = rowFlags(current);
      const currentOwnOnly = Number(current.own_only) === 1;
      if (!canGrantRole(permissions, nextFlags, nextOwnOnly)) {
        throw new ProjectError("forbidden", 403);
      }
      const isOwnRole = permissions.roles.some((role) => role.roleId === current.id);
      if (
        !permissions.workspaceAdmin &&
        isOwnRole &&
        roleExpands(currentFlags, currentOwnOnly, nextFlags, nextOwnOnly)
      ) {
        throw new ProjectError("forbidden", 403);
      }
      if (this.hasRoleNameConflict(projectId, nextName, roleId)) {
        throw new ProjectError("role_name_taken", 409);
      }
      this.db
        .prepare(
          "UPDATE project_roles SET name = ?, view_project = ?, edit_tasks = ?, " +
            "manage_board = ?, manage_fields = ?, manage_automations = ?, " +
            "manage_members = ?, comment = ?, own_only = ?, updated_at = ? " +
            "WHERE project_id = ? AND id = ?",
        )
        .run(
          nextName,
          ...flagColumns(nextFlags),
          nextOwnOnly ? 1 : 0,
          this.nowIso(),
          projectId,
          roleId,
        );
      return this.getRoleDtoOrThrow(projectId, roleId);
    });
    this.syncSnapshot(`project:${projectId}`);
    for (const affectedUserId of affectedUserIds) {
      this.revoker?.revokeUserInProject(projectId, affectedUserId);
    }
    return result;
  }

  deleteRole(userId: string, projectId: string, roleId: string): void {
    this.requireProjectFlag(userId, projectId, "manage_members");
    const existing = this.getRoleRow(projectId, roleId);
    if (!existing) {
      throw new ProjectError("role_not_found", 404);
    }
    if (Number(existing.builtin) === 1) {
      throw new ProjectError("role_immutable", 403);
    }
    this.transaction(() => {
      const usage = this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM project_members WHERE project_id = ? AND role_id = ?",
        )
        .get(projectId, roleId);
      if (Number(usage?.count ?? 0) > 0) {
        throw new ProjectError("role_in_use", 409);
      }
      this.db
        .prepare("DELETE FROM project_roles WHERE project_id = ? AND id = ?")
        .run(projectId, roleId);
    });
    this.syncSnapshot(`project:${projectId}`);
  }

  listMembers(userId: string, projectId: string): ProjectMemberDto[] {
    this.requireProjectAccess(userId, projectId);
    const rows = this.db
      .prepare(
        `${PROJECT_MEMBER_SELECT}WHERE pm.project_id = ? ORDER BY pm.created_at ASC, pm.id ASC`,
      )
      .all(projectId) as unknown as ProjectMemberRow[];
    return rows.map(toMemberDto);
  }

  addMember(userId: string, projectId: string, input: AddProjectMemberInput): ProjectMemberDto {
    this.requireProjectFlag(userId, projectId, "manage_members");
    const roleId = requireId(input.roleId);
    const hasUser = input.userId !== undefined && input.userId !== null;
    const hasGroup = input.groupId !== undefined && input.groupId !== null;
    if (hasUser === hasGroup) {
      invalidInput();
    }
    const target: { kind: "user" | "group"; id: string } = hasUser
      ? { kind: "user", id: unwrap(validateUserId(input.userId)) }
      : { kind: "group", id: unwrap(validateGroupId(input.groupId)) };
    const now = this.nowIso();
    const memberId = randomUUID();

    let affectedUserIds: string[] = [];
    const result = this.transaction(() => {
      const { project, permissions } = this.requireProjectFlag(userId, projectId, "manage_members");
      const role = this.getRoleRow(projectId, roleId);
      if (!role) {
        throw new ProjectError("role_not_found", 404);
      }
      if (!canGrantRole(permissions, rowFlags(role), Number(role.own_only) === 1)) {
        throw new ProjectError("forbidden", 403);
      }
      if (target.kind === "user") {
        if (!permissions.workspaceAdmin && target.id === userId) {
          throw new ProjectError("forbidden", 403);
        }
        const member = this.db
          .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
          .get(project.workspace_id, target.id);
        if (!member) {
          throw new ProjectError("member_not_found", 404);
        }
        const existing = this.db
          .prepare("SELECT id FROM project_members WHERE project_id = ? AND user_id = ?")
          .get(projectId, target.id);
        if (existing) {
          throw new ProjectError("project_member_exists", 409);
        }
        affectedUserIds = [target.id];
      } else {
        const group = this.db
          .prepare("SELECT id FROM groups WHERE id = ? AND workspace_id = ?")
          .get(target.id, project.workspace_id);
        if (!group) {
          throw new ProjectError("group_not_found", 404);
        }
        if (!permissions.workspaceAdmin) {
          const selfInGroup = this.db
            .prepare(
              "SELECT 1 FROM group_members " +
                "WHERE group_id = ? AND workspace_id = ? AND user_id = ?",
            )
            .get(target.id, project.workspace_id, userId);
          if (selfInGroup) {
            throw new ProjectError("forbidden", 403);
          }
        }
        const existing = this.db
          .prepare("SELECT id FROM project_members WHERE project_id = ? AND group_id = ?")
          .get(projectId, target.id);
        if (existing) {
          throw new ProjectError("project_member_exists", 409);
        }
        const rows = this.db
          .prepare("SELECT user_id FROM group_members WHERE group_id = ? AND workspace_id = ?")
          .all(target.id, project.workspace_id) as unknown as { user_id: string }[];
        affectedUserIds = rows.map((row) => row.user_id);
      }
      this.db
        .prepare(
          "INSERT INTO project_members (id, workspace_id, project_id, user_id, group_id, " +
            "role_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          memberId,
          project.workspace_id,
          projectId,
          target.kind === "user" ? target.id : null,
          target.kind === "group" ? target.id : null,
          roleId,
          now,
          now,
        );
      return this.getMemberDtoOrThrow(projectId, memberId);
    });
    for (const affectedUserId of affectedUserIds) {
      this.revoker?.revokeUserInProject(projectId, affectedUserId);
    }
    return result;
  }

  updateMember(
    userId: string,
    projectId: string,
    memberId: string,
    input: UpdateProjectMemberInput,
  ): ProjectMemberDto {
    this.requireProjectFlag(userId, projectId, "manage_members");
    const roleId = requireId(input.roleId);
    let affectedUserIds: string[] = [];

    const result = this.transaction(() => {
      const { permissions } = this.requireProjectFlag(userId, projectId, "manage_members");
      const member = this.getMemberRow(projectId, memberId);
      if (!member) {
        throw new ProjectError("project_member_not_found", 404);
      }
      const nextRole = this.getRoleRow(projectId, roleId);
      if (!nextRole) {
        throw new ProjectError("role_not_found", 404);
      }
      if (member.role_id === nextRole.id) {
        return toMemberDto(member);
      }
      const nextFlags = rowFlags(nextRole);
      const nextOwnOnly = Number(nextRole.own_only) === 1;
      if (!canGrantRole(permissions, nextFlags, nextOwnOnly)) {
        throw new ProjectError("forbidden", 403);
      }
      const currentRole = this.getRoleRow(projectId, member.role_id);
      if (
        !permissions.workspaceAdmin &&
        currentRole &&
        isSelfMembership(permissions, userId, member) &&
        roleExpands(
          rowFlags(currentRole),
          Number(currentRole.own_only) === 1,
          nextFlags,
          nextOwnOnly,
        )
      ) {
        throw new ProjectError("forbidden", 403);
      }
      affectedUserIds = this.getMemberAffectedUserIds(member);
      this.db
        .prepare(
          "UPDATE project_members SET role_id = ?, updated_at = ? " +
            "WHERE project_id = ? AND id = ?",
        )
        .run(nextRole.id, this.nowIso(), projectId, memberId);
      if (
        currentRole &&
        isManagerRole(currentRole) &&
        !isManagerRole(nextRole) &&
        this.countManagers(projectId) === 0
      ) {
        throw new ProjectError("last_manager", 409);
      }
      return this.getMemberDtoOrThrow(projectId, memberId);
    });
    for (const affectedUserId of affectedUserIds) {
      this.revoker?.revokeUserInProject(projectId, affectedUserId);
    }
    return result;
  }

  removeMember(userId: string, projectId: string, memberId: string): void {
    this.requireProjectFlag(userId, projectId, "manage_members");
    let affectedUserIds: string[] = [];
    this.transaction(() => {
      const member = this.getMemberRow(projectId, memberId);
      if (!member) {
        throw new ProjectError("project_member_not_found", 404);
      }
      affectedUserIds = this.getMemberAffectedUserIds(member);
      const role = this.getRoleRow(projectId, member.role_id);
      this.db
        .prepare("DELETE FROM project_members WHERE project_id = ? AND id = ?")
        .run(projectId, memberId);
      if (role && isManagerRole(role) && this.countManagers(projectId) === 0) {
        throw new ProjectError("last_manager", 409);
      }
    });
    for (const affectedUserId of affectedUserIds) {
      this.revoker?.revokeUserInProject(projectId, affectedUserId);
    }
  }
}
