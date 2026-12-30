import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  isProjectWallpaperMime,
  isWorkspaceMemberStatus,
  makeWorkspaceWallpaperMarker,
  parseWorkspaceWallpaperUploadMarker,
  validateGroupName,
  validateRequiredWorkspaceRole,
  validateUserId,
  validateWorkspaceBackground,
  validateWorkspaceColor,
  validateWorkspaceIcon,
  validateWorkspaceName,
  validateWorkspaceRole,
  WORKSPACE_WALLPAPER_MAX_SIZE_BYTES,
  workspaceWallpaperUrl,
  type AccessMatrixEntryDto,
  type AccessMatrixMemberDto,
  type AccessMatrixProjectDto,
  type AccessMatrixRoleDto,
  type GroupDto,
  type GroupMemberDto,
  type ProjectPermissionFlags,
  type ProjectRolePreset,
  type WorkspaceAccessMatrixResponse,
  type WorkspaceDto,
  type WorkspaceKind,
  type WorkspaceMemberDto,
  type WorkspaceRole,
  type WorkspaceWallpaperDto,
  type WorkspaceWallpaperMimeType,
  type WorkspaceWallpaperResponse,
} from "@kanset/shared";
import { loadWallpapersDir } from "../config";
import type { EntitlementsService } from "../entitlements/service";
import { HttpError } from "../errors";
import { resolveProjectPermissions } from "../projects/permissions";
import { countProjectManagers } from "../projects/service";
import {
  detectProjectWallpaperMime,
  projectWallpaperChecksum,
  ProjectWallpaperStore,
  sanitizeProjectWallpaperFilename,
} from "../projects/wallpaper-store";
import { SyncMaterializer } from "../sync/materializer";
import type { SyncAccessRevoker } from "../sync/registry";

export type WorkspaceErrorCode =
  | "invalid_input"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "member_exists"
  | "member_not_found"
  | "last_owner"
  | "last_manager"
  | "user_not_found"
  | "group_not_found"
  | "group_member_exists"
  | "group_member_not_found"
  | "wallpaper_type_invalid"
  | "wallpaper_too_large"
  | "wallpaper_not_found"
  | "service_unavailable";

export class WorkspaceError extends HttpError {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, status: number) {
    super(code, status);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export interface WorkspaceServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
  readonly wallpapersDir?: string;
  readonly entitlements?: EntitlementsService;
}

interface WorkspaceRow {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  kind: WorkspaceKind;
  background: string | null;
  owner_id: string;
  created_at: string;
  role: WorkspaceRole;
}

interface WorkspaceWallpaperRow {
  workspace_id: string;
  storage_key: string;
  filename: string;
  mime: WorkspaceWallpaperMimeType;
  size_bytes: number;
  checksum: string;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface UploadWorkspaceWallpaperInput {
  readonly contentType?: string | null;
  readonly bytes?: Uint8Array;
  readonly filename?: string | null;
}

export interface WorkspaceWallpaperFile {
  readonly bytes: Buffer;
  readonly mime: WorkspaceWallpaperMimeType;
  readonly checksum: string;
  readonly updatedAt: string;
  readonly size: number;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
}

interface MemberRow {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  created_at: string;
  email: string;
  display_name: string;
}

interface MatrixMemberRow {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  created_at: string;
  email: string;
  display_name: string;
  state: string;
}

interface MatrixProjectRow {
  id: string;
  workspace_id: string;
  name: string;
  color: string | null;
  icon: string | null;
  prefix: string;
  archived_at: string | null;
  created_at: string;
}

interface MatrixRoleRow {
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
}

interface MatrixGrantRow extends MatrixRoleRow {
  project_member_id: string;
  user_id: string;
  group_id: string | null;
  group_name: string | null;
}

interface GroupBaseRow {
  id: string;
  workspace_id: string;
  name: string;
  created_at: string;
}

interface GroupRow {
  id: string;
  workspace_id: string;
  name: string;
  created_at: string;
  member_count: number;
}

interface GroupMemberRow {
  group_id: string;
  user_id: string;
  created_at: string;
  email: string;
  display_name: string;
}

const WORKSPACE_SELECT =
  "SELECT w.id, w.name, w.color, w.icon, w.kind, w.background, w.owner_id, w.created_at, " +
  "wm.role FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id " +
  "AND wm.user_id = ? ";

const MEMBER_SELECT =
  "SELECT wm.workspace_id, wm.user_id, wm.role, wm.created_at, u.email, u.display_name " +
  "FROM workspace_members wm JOIN users u ON u.id = wm.user_id ";

const toWorkspaceDto = (row: WorkspaceRow): WorkspaceDto => ({
  id: row.id,
  name: row.name,
  color: row.color,
  icon: row.icon,
  kind: row.kind,
  background: row.background,
  ownerId: row.owner_id,
  createdAt: row.created_at,
  role: row.role,
});

const toMemberDto = (row: MemberRow): WorkspaceMemberDto => ({
  workspaceId: row.workspace_id,
  userId: row.user_id,
  email: row.email,
  displayName: row.display_name,
  role: row.role,
  createdAt: row.created_at,
});

const toGroupDto = (row: GroupRow): GroupDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  name: row.name,
  createdAt: row.created_at,
  memberCount: Number(row.member_count),
});

const toGroupMemberDto = (row: GroupMemberRow): GroupMemberDto => ({
  groupId: row.group_id,
  userId: row.user_id,
  email: row.email,
  displayName: row.display_name,
  createdAt: row.created_at,
});

export class WorkspaceService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly syncMaterializer: SyncMaterializer;
  private readonly wallpaperStore: ProjectWallpaperStore;
  private readonly taskCoverStore: ProjectWallpaperStore;
  private readonly entitlements?: EntitlementsService;

  constructor({ db, now, revoker, wallpapersDir, entitlements }: WorkspaceServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
    const resolvedWallpapersDir = wallpapersDir ?? loadWallpapersDir();
    this.wallpaperStore = new ProjectWallpaperStore(resolvedWallpapersDir);
    this.taskCoverStore = new ProjectWallpaperStore(join(resolvedWallpapersDir, "task-covers"));
    this.entitlements = entitlements;
  }

  private syncSnapshot(documentName: string): void {
    this.syncMaterializer.syncDocumentFromReadModel(documentName);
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

  private requireWorkspaceAccess(userId: string, workspaceId: string): WorkspaceRow {
    const row = this.db
      .prepare(`${WORKSPACE_SELECT}WHERE w.id = ?`)
      .get(userId, workspaceId) as unknown as WorkspaceRow | undefined;
    if (row) {
      return row;
    }
    const exists = this.db
      .prepare("SELECT id, kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { id: string; kind: string } | undefined;
    if (!exists || exists.kind !== "team") {
      throw new WorkspaceError("workspace_not_found", 404);
    }
    throw new WorkspaceError("forbidden", 403);
  }

  private requireManagerRole(row: WorkspaceRow): void {
    if (row.role !== "owner" && row.role !== "admin") {
      throw new WorkspaceError("forbidden", 403);
    }
  }

  private requireOwnerRole(row: WorkspaceRow): void {
    if (row.role !== "owner") {
      throw new WorkspaceError("forbidden", 403);
    }
  }

  private requireTeamKind(row: WorkspaceRow): void {
    if (row.kind !== "team") {
      throw new WorkspaceError("workspace_not_team", 400);
    }
  }

  private countOwners(workspaceId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM workspace_members " +
          "WHERE workspace_id = ? AND role = 'owner'",
      )
      .get(workspaceId);
    return Number(row?.count ?? 0);
  }

  private transferOwnerId(workspaceId: string, previousOwnerId: string): void {
    const replacement = this.db
      .prepare(
        "SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role = 'owner' " +
          "AND user_id != ? ORDER BY created_at ASC, user_id ASC LIMIT 1",
      )
      .get(workspaceId, previousOwnerId) as unknown as { user_id: string } | undefined;
    if (!replacement) {
      throw new WorkspaceError("last_owner", 409);
    }
    this.db
      .prepare("UPDATE workspaces SET owner_id = ? WHERE id = ?")
      .run(replacement.user_id, workspaceId);
  }

  private getMatrixRowFlags(row: MatrixRoleRow): ProjectPermissionFlags {
    return {
      view_project: Number(row.view_project) === 1,
      edit_tasks: Number(row.edit_tasks) === 1,
      manage_board: Number(row.manage_board) === 1,
      manage_fields: Number(row.manage_fields) === 1,
      manage_automations: Number(row.manage_automations) === 1,
      manage_members: Number(row.manage_members) === 1,
      comment: Number(row.comment) === 1,
    };
  }

  private toMatrixRole(row: MatrixRoleRow): AccessMatrixRoleDto {
    return {
      id: row.id,
      name: row.name,
      preset: row.preset as ProjectRolePreset | null,
      builtin: Number(row.builtin) === 1,
      flags: this.getMatrixRowFlags(row),
      ownOnly: Number(row.own_only) === 1,
    };
  }

  private toMatrixGrantEntry(
    row: MatrixGrantRow,
    source: "direct" | "group",
  ): AccessMatrixEntryDto {
    return {
      projectId: row.project_id,
      projectMemberId: source === "direct" ? row.project_member_id : null,
      roleId: row.id,
      roleName: row.name,
      rolePreset: row.preset as ProjectRolePreset | null,
      flags: this.getMatrixRowFlags(row),
      ownOnly: Number(row.own_only) === 1,
      source,
      groupId: source === "group" ? row.group_id : null,
      groupName: source === "group" ? row.group_name : null,
    };
  }

  private getMatrixGrantRows(workspaceId: string, source: "direct" | "group"): MatrixGrantRow[] {
    if (source === "direct") {
      return this.db
        .prepare(
          "SELECT pm.id AS project_member_id, pm.user_id, pm.project_id, NULL AS group_id, " +
            "NULL AS group_name, pr.id, pr.workspace_id, pr.name, pr.preset, pr.builtin, " +
            "pr.view_project, pr.edit_tasks, pr.manage_board, pr.manage_fields, " +
            "pr.manage_automations, pr.manage_members, pr.comment, pr.own_only, pr.created_at " +
            "FROM project_members pm " +
            "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
            "WHERE pm.workspace_id = ? AND pm.user_id IS NOT NULL",
        )
        .all(workspaceId) as unknown as MatrixGrantRow[];
    }
    return this.db
      .prepare(
        "SELECT pm.id AS project_member_id, gm.user_id, pm.project_id, pm.group_id, " +
          "g.name AS group_name, pr.id, pr.workspace_id, pr.name, pr.preset, pr.builtin, " +
          "pr.view_project, pr.edit_tasks, pr.manage_board, pr.manage_fields, " +
          "pr.manage_automations, pr.manage_members, pr.comment, pr.own_only, pr.created_at " +
          "FROM project_members pm " +
          "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
          "JOIN group_members gm ON gm.group_id = pm.group_id " +
          "AND gm.workspace_id = pm.workspace_id " +
          "JOIN groups g ON g.id = pm.group_id AND g.workspace_id = pm.workspace_id " +
          "WHERE pm.workspace_id = ? AND pm.group_id IS NOT NULL",
      )
      .all(workspaceId) as unknown as MatrixGrantRow[];
  }

  getAccessMatrix(userId: string, workspaceId: string): WorkspaceAccessMatrixResponse {
    const workspace = this.requireWorkspaceAccess(userId, workspaceId);
    const canManage = workspace.role === "owner" || workspace.role === "admin";
    const projectRows = this.db
      .prepare(
        "SELECT p.id, p.workspace_id, p.name, p.color, p.icon, p.prefix, p.archived_at, " +
          "p.created_at FROM projects p WHERE p.workspace_id = ? " +
          "ORDER BY CASE WHEN p.archived_at IS NULL THEN 0 ELSE 1 END, " +
          "p.created_at ASC, p.id ASC",
      )
      .all(workspaceId) as unknown as MatrixProjectRow[];
    const visibleProjects = canManage
      ? projectRows
      : projectRows.filter((project) => {
          const permissions = resolveProjectPermissions({
            db: this.db,
            projectId: project.id,
            userId,
          });
          return permissions?.canView() ?? false;
        });
    const visibleProjectIds = new Set(visibleProjects.map((project) => project.id));

    const roleRows = this.db
      .prepare(
        "SELECT pr.id, pr.workspace_id, pr.project_id, pr.name, pr.preset, pr.builtin, " +
          "pr.view_project, pr.edit_tasks, pr.manage_board, pr.manage_fields, " +
          "pr.manage_automations, pr.manage_members, pr.comment, pr.own_only, pr.created_at " +
          "FROM project_roles pr JOIN projects p ON p.id = pr.project_id " +
          "AND p.workspace_id = pr.workspace_id WHERE pr.workspace_id = ? " +
          "ORDER BY CASE pr.preset WHEN 'manager' THEN 0 WHEN 'member' THEN 1 " +
          "WHEN 'viewer' THEN 2 ELSE 3 END, CASE WHEN pr.builtin = 1 THEN 0 ELSE 1 END, " +
          "pr.created_at ASC, pr.id ASC",
      )
      .all(workspaceId) as unknown as MatrixRoleRow[];
    const rolesByProject = new Map<string, AccessMatrixRoleDto[]>();
    for (const row of roleRows) {
      if (!visibleProjectIds.has(row.project_id)) {
        continue;
      }
      const roles = rolesByProject.get(row.project_id) ?? [];
      roles.push(this.toMatrixRole(row));
      rolesByProject.set(row.project_id, roles);
    }
    const projects: AccessMatrixProjectDto[] = visibleProjects.map((project) => ({
      id: project.id,
      name: project.name,
      color: project.color,
      icon: project.icon,
      prefix: project.prefix,
      archivedAt: project.archived_at,
      roles: rolesByProject.get(project.id) ?? [],
    }));

    const memberRows = this.db
      .prepare(
        "SELECT wm.workspace_id, wm.user_id, wm.role, wm.created_at, u.email, " +
          "u.display_name, u.state FROM workspace_members wm " +
          "JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = ? " +
          "ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, " +
          "wm.created_at ASC, wm.user_id ASC",
      )
      .all(workspaceId) as unknown as MatrixMemberRow[];

    const directRows = this.getMatrixGrantRows(workspaceId, "direct").filter((row) =>
      visibleProjectIds.has(row.project_id),
    );
    const groupRows = this.getMatrixGrantRows(workspaceId, "group").filter((row) =>
      visibleProjectIds.has(row.project_id),
    );
    const grantsByUser = new Map<string, AccessMatrixEntryDto[]>();
    for (const row of [...directRows, ...groupRows]) {
      const entry = this.toMatrixGrantEntry(row, row.group_id === null ? "direct" : "group");
      const entries = grantsByUser.get(row.user_id) ?? [];
      entries.push(entry);
      grantsByUser.set(row.user_id, entries);
    }
    const projectOrder = new Map(visibleProjects.map((project, index) => [project.id, index]));
    const sortEntries = (entries: AccessMatrixEntryDto[]): AccessMatrixEntryDto[] =>
      entries.sort((left, right) => {
        const byProject =
          (projectOrder.get(left.projectId) ?? 0) - (projectOrder.get(right.projectId) ?? 0);
        if (byProject !== 0) {
          return byProject;
        }
        if (left.source !== right.source) {
          return left.source === "direct" ? -1 : 1;
        }
        return (
          left.roleName.localeCompare(right.roleName, "ru") ||
          left.roleId.localeCompare(right.roleId)
        );
      });

    const members: AccessMatrixMemberDto[] = memberRows.map((row) => {
      const isWorkspaceAdmin = row.role === "owner" || row.role === "admin";
      const isGuest = row.role === "guest";
      const grantedAccess = sortEntries([...(grantsByUser.get(row.user_id) ?? [])]);
      const effectiveAccess = isGuest
        ? grantedAccess.map((entry) => ({
            ...entry,
            flags: {
              view_project: entry.flags.view_project,
              edit_tasks: false,
              manage_board: false,
              manage_fields: false,
              manage_automations: false,
              manage_members: false,
              comment: false,
            },
          }))
        : grantedAccess;
      const access: AccessMatrixEntryDto[] = isWorkspaceAdmin
        ? visibleProjects.map((project) => ({
            projectId: project.id,
            projectMemberId: null,
            roleId: "workspace_admin",
            roleName: row.role,
            rolePreset: null,
            flags: {
              view_project: true,
              edit_tasks: true,
              manage_board: true,
              manage_fields: true,
              manage_automations: true,
              manage_members: true,
              comment: true,
            },
            ownOnly: false,
            source: "workspace_admin",
            groupId: null,
            groupName: null,
          }))
        : effectiveAccess;
      const status = isWorkspaceMemberStatus(row.state) ? row.state : "active";
      return {
        userId: row.user_id,
        email: row.email,
        displayName: row.display_name,
        role: row.role,
        status,
        createdAt: row.created_at,
        access,
      };
    });

    return { workspaceId, canManage, projects, members };
  }

  private getMemberRow(workspaceId: string, userId: string): MemberRow | undefined {
    return this.db
      .prepare(`${MEMBER_SELECT}WHERE wm.workspace_id = ? AND wm.user_id = ?`)
      .get(workspaceId, userId) as unknown as MemberRow | undefined;
  }

  private requireGroup(workspaceId: string, groupId: string): GroupBaseRow {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, name, created_at FROM groups " +
          "WHERE id = ? AND workspace_id = ?",
      )
      .get(groupId, workspaceId) as unknown as GroupBaseRow | undefined;
    if (!row) {
      throw new WorkspaceError("group_not_found", 404);
    }
    return row;
  }

  private groupMemberCount(groupId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM group_members WHERE group_id = ?")
      .get(groupId);
    return Number(row?.count ?? 0);
  }

  private getManagedProjectIdsForUser(workspaceId: string, userId: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT pm.project_id FROM project_members pm " +
          "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
          "WHERE pm.workspace_id = ? AND pr.builtin = 1 AND pr.preset = 'manager' " +
          "AND (pm.user_id = ? OR (pm.group_id IS NOT NULL AND EXISTS (" +
          "SELECT 1 FROM group_members gm WHERE gm.group_id = pm.group_id " +
          "AND gm.workspace_id = pm.workspace_id AND gm.user_id = ?)))",
      )
      .all(workspaceId, userId, userId) as unknown as { project_id: string }[];
    return rows.map((row) => row.project_id);
  }

  private getProjectIdsForGroup(workspaceId: string, groupId: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT pm.project_id FROM project_members pm " +
          "WHERE pm.workspace_id = ? AND pm.group_id = ?",
      )
      .all(workspaceId, groupId) as unknown as { project_id: string }[];
    return rows.map((row) => row.project_id);
  }

  private revokeUserInProjects(projectIds: readonly string[], userId: string): void {
    for (const projectId of projectIds) {
      this.revoker?.revokeUserInProject(projectId, userId);
    }
  }

  private getManagedProjectIdsForGroup(workspaceId: string, groupId: string): string[] {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT pm.project_id FROM project_members pm " +
          "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
          "WHERE pm.workspace_id = ? AND pm.group_id = ? " +
          "AND pr.builtin = 1 AND pr.preset = 'manager' " +
          "AND EXISTS (SELECT 1 FROM group_members gm " +
          "WHERE gm.group_id = pm.group_id AND gm.workspace_id = pm.workspace_id)",
      )
      .all(workspaceId, groupId) as unknown as { project_id: string }[];
    return rows.map((row) => row.project_id);
  }

  private ensureProjectsHaveManager(projectIds: readonly string[]): void {
    for (const projectId of projectIds) {
      if (countProjectManagers(this.db, projectId) === 0) {
        throw new WorkspaceError("last_manager", 409);
      }
    }
  }

  listWorkspaces(userId: string): WorkspaceDto[] {
    const rows = this.db
      .prepare(
        `${WORKSPACE_SELECT}` +
          "ORDER BY CASE w.kind WHEN 'personal' THEN 0 ELSE 1 END, w.created_at ASC, w.id ASC",
      )
      .all(userId) as unknown as WorkspaceRow[];
    return rows.map(toWorkspaceDto);
  }

  createWorkspace(
    userId: string,
    input: { name: unknown; color: unknown; icon: unknown },
  ): WorkspaceDto {
    const name = validateWorkspaceName(input.name);
    if (!name.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const color = validateWorkspaceColor(input.color);
    if (!color.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const icon = validateWorkspaceIcon(input.icon);
    if (!icon.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const id = randomUUID();
    const createdAt = this.nowIso();
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO workspaces (id, name, color, icon, kind, owner_id, created_at) " +
            "VALUES (?, ?, ?, ?, 'team', ?, ?)",
        )
        .run(id, name.value, color.value, icon.value, userId, createdAt);
      this.db
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, 'owner', ?)",
        )
        .run(id, userId, createdAt);
    });
    return {
      id,
      name: name.value,
      color: color.value,
      icon: icon.value,
      kind: "team",
      background: null,
      ownerId: userId,
      createdAt,
      role: "owner",
    };
  }

  getWorkspace(userId: string, workspaceId: string): WorkspaceDto {
    return toWorkspaceDto(this.requireWorkspaceAccess(userId, workspaceId));
  }

  updateWorkspace(
    userId: string,
    workspaceId: string,
    input: { name?: unknown; color?: unknown; icon?: unknown; background?: unknown },
  ): WorkspaceDto {
    const row = this.requireWorkspaceAccess(userId, workspaceId);
    const hasIdentityInput =
      input.name !== undefined || input.color !== undefined || input.icon !== undefined;
    if (hasIdentityInput || input.background === undefined) {
      this.requireOwnerRole(row);
    } else {
      this.requireManagerRole(row);
    }
    let nextName = row.name;
    let nextColor = row.color;
    let nextIcon = row.icon;
    let nextBackground = row.background;
    if (input.name !== undefined) {
      const name = validateWorkspaceName(input.name);
      if (!name.ok) {
        throw new WorkspaceError("invalid_input", 400);
      }
      nextName = name.value;
    }
    if (input.color !== undefined) {
      const color = validateWorkspaceColor(input.color);
      if (!color.ok) {
        throw new WorkspaceError("invalid_input", 400);
      }
      nextColor = color.value;
    }
    if (input.icon !== undefined) {
      const icon = validateWorkspaceIcon(input.icon);
      if (!icon.ok) {
        throw new WorkspaceError("invalid_input", 400);
      }
      nextIcon = icon.value;
    }
    if (input.background !== undefined) {
      const background = validateWorkspaceBackground(input.background, {
        allowUploadMarker: false,
      });
      if (!background.ok) {
        throw new WorkspaceError("invalid_input", 400);
      }
      nextBackground = background.value;
    }
    const committed = this.transaction(() => {
      this.db
        .prepare("UPDATE workspaces SET name = ?, color = ?, icon = ?, background = ? WHERE id = ?")
        .run(nextName, nextColor, nextIcon, nextBackground, workspaceId);
      let removedWallpaperKey: string | null = null;
      if (input.background !== undefined && nextBackground !== row.background) {
        const wallpaper = this.getWallpaperRow(workspaceId);
        if (wallpaper) {
          removedWallpaperKey = wallpaper.storage_key;
          this.db
            .prepare("DELETE FROM workspace_wallpapers WHERE workspace_id = ?")
            .run(workspaceId);
        }
      }
      return { removedWallpaperKey };
    });
    if (committed.removedWallpaperKey) {
      this.wallpaperStore.remove(committed.removedWallpaperKey);
    }
    this.syncSnapshot(`workspace:${workspaceId}`);
    return {
      ...toWorkspaceDto(row),
      name: nextName,
      color: nextColor,
      icon: nextIcon,
      background: nextBackground,
    };
  }

  deleteWorkspace(userId: string, workspaceId: string): void {
    const row = this.requireWorkspaceAccess(userId, workspaceId);
    this.requireOwnerRole(row);
    const projectIds = (
      this.db
        .prepare("SELECT id FROM projects WHERE workspace_id = ?")
        .all(workspaceId) as unknown as { id: string }[]
    ).map((item) => item.id);
    const wallpaperKeys = (
      this.db
        .prepare(
          "SELECT pw.storage_key FROM project_wallpapers pw " +
            "JOIN projects p ON p.id = pw.project_id WHERE p.workspace_id = ? " +
            "UNION ALL SELECT ww.storage_key FROM workspace_wallpapers ww " +
            "WHERE ww.workspace_id = ?",
        )
        .all(workspaceId, workspaceId) as unknown as { storage_key: string }[]
    ).map((item) => item.storage_key);
    const taskCoverKeys = (
      this.db
        .prepare(
          "SELECT tc.storage_key FROM task_cover_assets tc " +
            "JOIN tasks t ON t.id = tc.task_id WHERE t.workspace_id = ?",
        )
        .all(workspaceId) as unknown as { storage_key: string }[]
    ).map((item) => item.storage_key);
    const taskIds = (
      this.db
        .prepare("SELECT id FROM tasks WHERE workspace_id = ?")
        .all(workspaceId) as unknown as { id: string }[]
    ).map((item) => item.id);
    const viewIds = (
      this.db
        .prepare("SELECT id FROM saved_views WHERE workspace_id = ?")
        .all(workspaceId) as unknown as { id: string }[]
    ).map((item) => item.id);
    this.db
      .prepare(
        "DELETE FROM task_cover_assets WHERE task_id IN (SELECT id FROM tasks WHERE workspace_id = ?)",
      )
      .run(workspaceId);
    this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
    for (const storageKey of wallpaperKeys) {
      this.wallpaperStore.remove(storageKey);
    }
    for (const coverKey of new Set(taskCoverKeys)) {
      const stillReferenced = this.db
        .prepare("SELECT 1 AS ok FROM task_cover_refs WHERE storage_key = ?")
        .get(coverKey);
      if (stillReferenced === undefined) {
        this.taskCoverStore.remove(coverKey);
      }
    }
    this.syncSnapshot(`workspace:${workspaceId}`);
    for (const projectId of projectIds) {
      this.syncSnapshot(`project:${projectId}`);
    }
    for (const taskId of taskIds) {
      this.syncSnapshot(`task:${taskId}`);
    }
    for (const viewId of viewIds) {
      this.syncSnapshot(`view:${viewId}`);
    }
    this.revoker?.revokeWorkspace(workspaceId);
  }

  private requireWallpaperTeamAccess(userId: string, workspaceId: string): WorkspaceRow {
    return this.requireWorkspaceAccess(userId, workspaceId);
  }

  private requireWallpaperManageAccess(userId: string, workspaceId: string): WorkspaceRow {
    const row = this.requireWallpaperTeamAccess(userId, workspaceId);
    this.requireManagerRole(row);
    return row;
  }

  assertCanManageWallpaper(userId: string, workspaceId: string): void {
    this.requireWallpaperManageAccess(userId, workspaceId);
  }

  private getWallpaperRow(workspaceId: string): WorkspaceWallpaperRow | undefined {
    return this.db
      .prepare(
        "SELECT workspace_id, storage_key, filename, mime, size_bytes, checksum, uploaded_by, " +
          "created_at, updated_at FROM workspace_wallpapers WHERE workspace_id = ?",
      )
      .get(workspaceId) as unknown as WorkspaceWallpaperRow | undefined;
  }

  uploadWallpaper(
    userId: string,
    workspaceId: string,
    input: UploadWorkspaceWallpaperInput,
  ): WorkspaceWallpaperResponse {
    this.requireWallpaperManageAccess(userId, workspaceId);
    const rawContentType = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!isProjectWallpaperMime(rawContentType)) {
      throw new WorkspaceError("wallpaper_type_invalid", 400);
    }
    const mime = rawContentType;
    const bytes = input.bytes ?? new Uint8Array();
    if (bytes.length === 0 || bytes.length > WORKSPACE_WALLPAPER_MAX_SIZE_BYTES) {
      throw new WorkspaceError(
        bytes.length > WORKSPACE_WALLPAPER_MAX_SIZE_BYTES
          ? "wallpaper_too_large"
          : "wallpaper_type_invalid",
        bytes.length > WORKSPACE_WALLPAPER_MAX_SIZE_BYTES ? 413 : 400,
      );
    }
    if (detectProjectWallpaperMime(bytes) !== mime) {
      throw new WorkspaceError("wallpaper_type_invalid", 400);
    }
    const checksum = projectWallpaperChecksum(bytes);
    let storageKey: string | null = null;
    let committed: { result: WorkspaceWallpaperResponse; previousStorageKey: string | null };
    try {
      committed = this.transaction(() => {
        const access = this.requireWallpaperManageAccess(userId, workspaceId);
        const existing = this.getWallpaperRow(workspaceId);
        this.entitlements?.assertCanUseStorage(bytes.length - (existing?.size_bytes ?? 0));
        storageKey = this.wallpaperStore.write(bytes, mime);
        const now = this.nowIso();
        this.db
          .prepare(
            "INSERT INTO workspace_wallpapers (workspace_id, storage_key, filename, mime, " +
              "size_bytes, checksum, uploaded_by, created_at, updated_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
              "ON CONFLICT(workspace_id) DO UPDATE SET storage_key = excluded.storage_key, " +
              "filename = excluded.filename, mime = excluded.mime, " +
              "size_bytes = excluded.size_bytes, checksum = excluded.checksum, " +
              "uploaded_by = excluded.uploaded_by, updated_at = excluded.updated_at",
          )
          .run(
            workspaceId,
            storageKey,
            sanitizeProjectWallpaperFilename(input.filename, mime),
            mime,
            bytes.length,
            checksum,
            userId,
            now,
            now,
          );
        const background = makeWorkspaceWallpaperMarker(workspaceId);
        this.db
          .prepare("UPDATE workspaces SET background = ? WHERE id = ?")
          .run(background, workspaceId);
        const wallpaper: WorkspaceWallpaperDto = {
          url: workspaceWallpaperUrl(workspaceId, checksum),
          mime,
          size: bytes.length,
          checksum,
          updatedAt: now,
        };
        return {
          result: { workspace: { ...toWorkspaceDto(access), background }, wallpaper },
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
    this.syncSnapshot(`workspace:${workspaceId}`);
    return committed.result;
  }

  getWallpaper(userId: string, workspaceId: string): WorkspaceWallpaperFile {
    this.requireWallpaperTeamAccess(userId, workspaceId);
    const row = this.getWallpaperRow(workspaceId);
    if (!row) {
      throw new WorkspaceError("wallpaper_not_found", 404);
    }
    const bytes = this.wallpaperStore.read(row.storage_key);
    if (!bytes) {
      throw new WorkspaceError("wallpaper_not_found", 404);
    }
    return {
      bytes,
      mime: row.mime,
      checksum: row.checksum,
      updatedAt: row.updated_at,
      size: Number(row.size_bytes),
    };
  }

  deleteWallpaper(userId: string, workspaceId: string): WorkspaceDto {
    this.requireWallpaperManageAccess(userId, workspaceId);
    const committed = this.transaction(() => {
      const access = this.requireWallpaperManageAccess(userId, workspaceId);
      const row = this.getWallpaperRow(workspaceId);
      const hasMarker = parseWorkspaceWallpaperUploadMarker(access.background) === workspaceId;
      if (!row && !hasMarker) {
        throw new WorkspaceError("wallpaper_not_found", 404);
      }
      if (row) {
        this.db.prepare("DELETE FROM workspace_wallpapers WHERE workspace_id = ?").run(workspaceId);
      }
      this.db.prepare("UPDATE workspaces SET background = NULL WHERE id = ?").run(workspaceId);
      return {
        workspace: { ...toWorkspaceDto(access), background: null },
        previousStorageKey: row?.storage_key ?? null,
      };
    });
    if (committed.previousStorageKey) {
      this.wallpaperStore.remove(committed.previousStorageKey);
    }
    this.syncSnapshot(`workspace:${workspaceId}`);
    return committed.workspace;
  }

  listMembers(userId: string, workspaceId: string): WorkspaceMemberDto[] {
    this.requireWorkspaceAccess(userId, workspaceId);
    const rows = this.db
      .prepare(
        `${MEMBER_SELECT}` +
          "WHERE wm.workspace_id = ? " +
          "ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, " +
          "wm.created_at ASC, wm.user_id ASC",
      )
      .all(workspaceId) as unknown as MemberRow[];
    return rows.map(toMemberDto);
  }

  addMember(
    userId: string,
    workspaceId: string,
    input: { userId: unknown; role: unknown },
  ): WorkspaceMemberDto {
    const targetId = validateUserId(input.userId);
    if (!targetId.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const roleResult = validateWorkspaceRole(input.role);
    if (!roleResult.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const role = roleResult.value;
    return this.transaction(() => {
      const workspace = this.requireWorkspaceAccess(userId, workspaceId);
      this.requireManagerRole(workspace);
      this.requireTeamKind(workspace);
      if (workspace.role === "admin" && role !== "member" && role !== "guest") {
        throw new WorkspaceError("forbidden", 403);
      }
      const target = this.db
        .prepare("SELECT id, email, display_name FROM users WHERE id = ?")
        .get(targetId.value) as unknown as UserRow | undefined;
      if (!target) {
        throw new WorkspaceError("user_not_found", 404);
      }
      const existing = this.db
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, targetId.value);
      if (existing) {
        throw new WorkspaceError("member_exists", 409);
      }
      const createdAt = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, ?, ?)",
        )
        .run(workspaceId, targetId.value, role, createdAt);
      return {
        workspaceId,
        userId: target.id,
        email: target.email,
        displayName: target.display_name,
        role,
        createdAt,
      };
    });
  }

  updateMemberRole(
    userId: string,
    workspaceId: string,
    targetUserId: string,
    input: { role: unknown },
  ): WorkspaceMemberDto {
    const targetId = validateUserId(targetUserId);
    if (!targetId.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const roleResult = validateRequiredWorkspaceRole(input.role);
    if (!roleResult.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const nextRole = roleResult.value;
    const result = this.transaction(() => {
      const workspace = this.requireWorkspaceAccess(userId, workspaceId);
      this.requireManagerRole(workspace);
      const target = this.getMemberRow(workspaceId, targetId.value);
      if (!target) {
        throw new WorkspaceError("member_not_found", 404);
      }
      const adminManageableRole = (role: WorkspaceRole): boolean =>
        role === "member" || role === "guest";
      if (
        workspace.role === "admin" &&
        (!adminManageableRole(target.role) || !adminManageableRole(nextRole))
      ) {
        throw new WorkspaceError("forbidden", 403);
      }
      if (target.role === nextRole) {
        return { member: toMemberDto(target), changed: false };
      }
      if (target.role === "owner" && nextRole !== "owner" && this.countOwners(workspaceId) <= 1) {
        throw new WorkspaceError("last_owner", 409);
      }
      this.db
        .prepare("UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?")
        .run(nextRole, workspaceId, targetId.value);
      if (
        target.role === "owner" &&
        nextRole !== "owner" &&
        workspace.owner_id === targetId.value
      ) {
        this.transferOwnerId(workspaceId, targetId.value);
      }
      return { member: { ...toMemberDto(target), role: nextRole }, changed: true };
    });
    if (result.changed) {
      this.revoker?.revokeUserInWorkspace(workspaceId, targetId.value);
    }
    return result.member;
  }

  removeMember(userId: string, workspaceId: string, targetUserId: string): void {
    const targetId = validateUserId(targetUserId);
    if (!targetId.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    this.transaction(() => {
      const workspace = this.requireWorkspaceAccess(userId, workspaceId);
      this.requireManagerRole(workspace);
      const target = this.getMemberRow(workspaceId, targetId.value);
      if (!target) {
        throw new WorkspaceError("member_not_found", 404);
      }
      if (workspace.role === "admin" && target.role !== "member" && target.role !== "guest") {
        throw new WorkspaceError("forbidden", 403);
      }
      if (target.role === "owner" && this.countOwners(workspaceId) <= 1) {
        throw new WorkspaceError("last_owner", 409);
      }
      const managerProjects = this.getManagedProjectIdsForUser(workspaceId, targetId.value);
      this.db
        .prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .run(workspaceId, targetId.value);
      this.ensureProjectsHaveManager(managerProjects);
      if (target.role === "owner" && workspace.owner_id === targetId.value) {
        this.transferOwnerId(workspaceId, targetId.value);
      }
    });
    this.revoker?.revokeUserInWorkspace(workspaceId, targetId.value);
  }

  listGroups(userId: string, workspaceId: string): GroupDto[] {
    this.requireWorkspaceAccess(userId, workspaceId);
    const rows = this.db
      .prepare(
        "SELECT g.id, g.workspace_id, g.name, g.created_at, COUNT(gm.user_id) AS member_count " +
          "FROM groups g LEFT JOIN group_members gm ON gm.group_id = g.id " +
          "WHERE g.workspace_id = ? GROUP BY g.id, g.workspace_id, g.name, g.created_at " +
          "ORDER BY g.created_at ASC, g.name ASC, g.id ASC",
      )
      .all(workspaceId) as unknown as GroupRow[];
    return rows.map(toGroupDto);
  }

  createGroup(userId: string, workspaceId: string, input: { name: unknown }): GroupDto {
    const workspace = this.requireWorkspaceAccess(userId, workspaceId);
    this.requireManagerRole(workspace);
    this.requireTeamKind(workspace);
    const name = validateGroupName(input.name);
    if (!name.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const id = randomUUID();
    const createdAt = this.nowIso();
    this.db
      .prepare("INSERT INTO groups (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)")
      .run(id, workspaceId, name.value, createdAt);
    return { id, workspaceId, name: name.value, createdAt, memberCount: 0 };
  }

  updateGroup(
    userId: string,
    workspaceId: string,
    groupId: string,
    input: { name: unknown },
  ): GroupDto {
    const workspace = this.requireWorkspaceAccess(userId, workspaceId);
    this.requireManagerRole(workspace);
    this.requireTeamKind(workspace);
    const group = this.requireGroup(workspaceId, groupId);
    const name = validateGroupName(input.name);
    if (!name.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    this.db
      .prepare("UPDATE groups SET name = ? WHERE id = ? AND workspace_id = ?")
      .run(name.value, group.id, workspaceId);
    return {
      id: group.id,
      workspaceId: group.workspace_id,
      name: name.value,
      createdAt: group.created_at,
      memberCount: this.groupMemberCount(group.id),
    };
  }

  deleteGroup(userId: string, workspaceId: string, groupId: string): void {
    const result = this.transaction(() => {
      const workspace = this.requireWorkspaceAccess(userId, workspaceId);
      this.requireManagerRole(workspace);
      this.requireTeamKind(workspace);
      const group = this.requireGroup(workspaceId, groupId);
      const managerProjects = this.getManagedProjectIdsForGroup(workspaceId, group.id);
      const projectIds = this.getProjectIdsForGroup(workspaceId, group.id);
      const groupMembers = this.db
        .prepare("SELECT user_id FROM group_members WHERE group_id = ? AND workspace_id = ?")
        .all(group.id, workspaceId) as unknown as { user_id: string }[];
      this.db
        .prepare("DELETE FROM groups WHERE id = ? AND workspace_id = ?")
        .run(group.id, workspaceId);
      this.ensureProjectsHaveManager(managerProjects);
      return { groupMembers, projectIds };
    });
    for (const member of result.groupMembers) {
      this.revokeUserInProjects(result.projectIds, member.user_id);
    }
  }

  listGroupMembers(userId: string, workspaceId: string, groupId: string): GroupMemberDto[] {
    this.requireWorkspaceAccess(userId, workspaceId);
    const group = this.requireGroup(workspaceId, groupId);
    const rows = this.db
      .prepare(
        "SELECT gm.group_id, gm.user_id, gm.created_at, u.email, u.display_name " +
          "FROM group_members gm JOIN users u ON u.id = gm.user_id " +
          "WHERE gm.group_id = ? AND gm.workspace_id = ? " +
          "ORDER BY gm.created_at ASC, gm.user_id ASC",
      )
      .all(group.id, workspaceId) as unknown as GroupMemberRow[];
    return rows.map(toGroupMemberDto);
  }

  addGroupMember(
    userId: string,
    workspaceId: string,
    groupId: string,
    input: { userId: unknown },
  ): GroupMemberDto {
    const targetId = validateUserId(input.userId);
    if (!targetId.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const result = this.transaction(() => {
      const workspace = this.requireWorkspaceAccess(userId, workspaceId);
      this.requireManagerRole(workspace);
      this.requireTeamKind(workspace);
      const group = this.requireGroup(workspaceId, groupId);
      const target = this.getMemberRow(workspaceId, targetId.value);
      if (!target) {
        throw new WorkspaceError("member_not_found", 404);
      }
      const existing = this.db
        .prepare("SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ?")
        .get(group.id, targetId.value);
      if (existing) {
        throw new WorkspaceError("group_member_exists", 409);
      }
      const createdAt = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO group_members (group_id, workspace_id, user_id, created_at) " +
            "VALUES (?, ?, ?, ?)",
        )
        .run(group.id, workspaceId, targetId.value, createdAt);
      return {
        member: {
          groupId: group.id,
          userId: target.user_id,
          email: target.email,
          displayName: target.display_name,
          createdAt,
        },
        projectIds: this.getProjectIdsForGroup(workspaceId, group.id),
      };
    });
    this.revokeUserInProjects(result.projectIds, targetId.value);
    return result.member;
  }

  removeGroupMember(
    userId: string,
    workspaceId: string,
    groupId: string,
    targetUserId: string,
  ): void {
    const targetId = validateUserId(targetUserId);
    if (!targetId.ok) {
      throw new WorkspaceError("invalid_input", 400);
    }
    const projectIds = this.transaction(() => {
      const workspace = this.requireWorkspaceAccess(userId, workspaceId);
      this.requireManagerRole(workspace);
      this.requireTeamKind(workspace);
      const group = this.requireGroup(workspaceId, groupId);
      const existing = this.db
        .prepare(
          "SELECT user_id FROM group_members " +
            "WHERE group_id = ? AND workspace_id = ? AND user_id = ?",
        )
        .get(group.id, workspaceId, targetId.value);
      if (!existing) {
        throw new WorkspaceError("group_member_not_found", 404);
      }
      const managerProjects = this.getManagedProjectIdsForGroup(workspaceId, group.id);
      const groupProjectIds = this.getProjectIdsForGroup(workspaceId, group.id);
      this.db
        .prepare(
          "DELETE FROM group_members WHERE group_id = ? AND workspace_id = ? AND user_id = ?",
        )
        .run(group.id, workspaceId, targetId.value);
      this.ensureProjectsHaveManager(managerProjects);
      return groupProjectIds;
    });
    this.revokeUserInProjects(projectIds, targetId.value);
  }
}
