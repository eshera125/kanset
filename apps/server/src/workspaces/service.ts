import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  validateGroupName,
  validateRequiredWorkspaceRole,
  validateUserId,
  validateWorkspaceColor,
  validateWorkspaceIcon,
  validateWorkspaceName,
  validateWorkspaceRole,
  type GroupDto,
  type GroupMemberDto,
  type WorkspaceDto,
  type WorkspaceKind,
  type WorkspaceMemberDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { loadWallpapersDir } from "../config";
import { HttpError } from "../errors";
import { countProjectManagers } from "../projects/service";
import { ProjectWallpaperStore } from "../projects/wallpaper-store";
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
}

interface WorkspaceRow {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  kind: WorkspaceKind;
  owner_id: string;
  created_at: string;
  role: WorkspaceRole;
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
  "SELECT w.id, w.name, w.color, w.icon, w.kind, w.owner_id, w.created_at, wm.role " +
  "FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id " +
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

  constructor({ db, now, revoker, wallpapersDir }: WorkspaceServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.syncMaterializer = new SyncMaterializer({ db, now: this.now });
    this.wallpaperStore = new ProjectWallpaperStore(wallpapersDir ?? loadWallpapersDir());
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
    const exists = this.db.prepare("SELECT id FROM workspaces WHERE id = ?").get(workspaceId);
    if (!exists) {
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
    input: { name?: unknown; color?: unknown; icon?: unknown },
  ): WorkspaceDto {
    const row = this.requireWorkspaceAccess(userId, workspaceId);
    this.requireOwnerRole(row);
    let nextName = row.name;
    let nextColor = row.color;
    let nextIcon = row.icon;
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
    this.db
      .prepare("UPDATE workspaces SET name = ?, color = ?, icon = ? WHERE id = ?")
      .run(nextName, nextColor, nextIcon, workspaceId);
    this.syncSnapshot(`workspace:${workspaceId}`);
    return { ...toWorkspaceDto(row), name: nextName, color: nextColor, icon: nextIcon };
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
            "JOIN projects p ON p.id = pw.project_id WHERE p.workspace_id = ?",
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
    this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
    for (const storageKey of wallpaperKeys) {
      this.wallpaperStore.remove(storageKey);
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
      if (workspace.role === "admin" && role !== "member") {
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
      if (workspace.role === "admin" && (target.role !== "member" || nextRole !== "member")) {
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
      if (workspace.role === "admin" && target.role !== "member") {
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
