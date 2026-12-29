import type { InviteRole, ValidationResult } from "./auth";
import type { WorkspaceKind, WorkspaceRole } from "./index";
import {
  PROJECT_BACKGROUND_MAX_LENGTH,
  PROJECT_BACKGROUND_NONE,
  PROJECT_WALLPAPER_MIME_TYPES,
  PROJECT_WALLPAPER_PRESET_IDS,
  type ProjectPermissionFlags,
  type ProjectRolePreset,
  type ProjectRoleSource,
  type ProjectWallpaperMimeType,
} from "./projects";

export const WORKSPACE_NAME_MAX_LENGTH = 100;
export const WORKSPACE_COLOR_MAX_LENGTH = 32;
export const WORKSPACE_ICON_MAX_LENGTH = 100;
export const GROUP_NAME_MAX_LENGTH = 100;
export const WORKSPACE_BACKGROUND_MAX_LENGTH = PROJECT_BACKGROUND_MAX_LENGTH;
export const WORKSPACE_BACKGROUND_NONE = PROJECT_BACKGROUND_NONE;
export const WORKSPACE_WALLPAPER_UPLOAD_PREFIX = "upload:workspace:";
export const WORKSPACE_WALLPAPER_MIME_TYPES = PROJECT_WALLPAPER_MIME_TYPES;
export const WORKSPACE_WALLPAPER_MAX_SIZE_BYTES = 5 * 1024 * 1024;
export type WorkspaceWallpaperMimeType = ProjectWallpaperMimeType;

export const WORKSPACE_ROLES = ["owner", "admin", "member", "guest"] as const;
export const WORKSPACE_MEMBER_STATUSES = ["active", "disabled"] as const;
export type WorkspaceMemberStatus = (typeof WORKSPACE_MEMBER_STATUSES)[number];

export function isWorkspaceMemberStatus(value: unknown): value is WorkspaceMemberStatus {
  return (
    typeof value === "string" && (WORKSPACE_MEMBER_STATUSES as readonly string[]).includes(value)
  );
}

export interface WorkspaceDto {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  kind: WorkspaceKind;
  background: string | null;
  ownerId: string;
  createdAt: string;
  role: WorkspaceRole;
}

export interface WorkspaceListResponse {
  workspaces: WorkspaceDto[];
}

export interface WorkspaceResponse {
  workspace: WorkspaceDto;
}

export interface CreateWorkspaceRequest {
  name: string;
  color?: string | null;
  icon?: string | null;
}

export interface UpdateWorkspaceRequest {
  name?: string;
  color?: string | null;
  icon?: string | null;
  background?: string | null;
}

export interface WorkspaceWallpaperDto {
  url: string;
  mime: WorkspaceWallpaperMimeType;
  size: number;
  checksum: string;
  updatedAt: string;
}

export interface WorkspaceWallpaperResponse {
  workspace: WorkspaceDto;
  wallpaper: WorkspaceWallpaperDto;
}

export interface WorkspaceMemberDto {
  workspaceId: string;
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface WorkspaceMembersResponse {
  members: WorkspaceMemberDto[];
}

export interface WorkspaceMemberResponse {
  member: WorkspaceMemberDto;
}

export interface AddWorkspaceMemberRequest {
  userId: string;
  role?: WorkspaceRole;
}

export interface UpdateWorkspaceMemberRoleRequest {
  role: WorkspaceRole;
}

export interface GroupDto {
  id: string;
  workspaceId: string;
  name: string;
  createdAt: string;
  memberCount: number;
}

export interface GroupListResponse {
  groups: GroupDto[];
}

export interface GroupResponse {
  group: GroupDto;
}

export interface CreateGroupRequest {
  name: string;
}

export interface UpdateGroupRequest {
  name: string;
}

export interface GroupMemberDto {
  groupId: string;
  userId: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface GroupMembersResponse {
  members: GroupMemberDto[];
}

export interface GroupMemberResponse {
  member: GroupMemberDto;
}

export interface AddGroupMemberRequest {
  userId: string;
}

export interface AccessMatrixRoleDto {
  id: string;
  name: string;
  preset: ProjectRolePreset | null;
  builtin: boolean;
  flags: ProjectPermissionFlags;
  ownOnly: boolean;
}

export interface AccessMatrixProjectDto {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  prefix: string;
  archivedAt: string | null;
  roles: AccessMatrixRoleDto[];
}

export interface AccessMatrixEntryDto {
  projectId: string;
  projectMemberId: string | null;
  roleId: string;
  roleName: string;
  rolePreset: ProjectRolePreset | null;
  flags: ProjectPermissionFlags;
  ownOnly: boolean;
  source: ProjectRoleSource;
  groupId: string | null;
  groupName: string | null;
}

export interface AccessMatrixMemberDto {
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  status: WorkspaceMemberStatus;
  createdAt: string;
  access: AccessMatrixEntryDto[];
}

export interface WorkspaceAccessMatrixResponse {
  workspaceId: string;
  canManage: boolean;
  projects: AccessMatrixProjectDto[];
  members: AccessMatrixMemberDto[];
}

export interface WorkspaceInviteDto {
  id: string;
  workspaceId: string;
  role: WorkspaceRole;
  projectId?: string | null;
  projectName?: string | null;
  projectRoleId?: string | null;
  projectRoleName?: string | null;
  projectRolePreset?: ProjectRolePreset | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
  revokedAt: string | null;
}

export interface WorkspaceInvitesResponse {
  invites: WorkspaceInviteDto[];
}

export interface WorkspaceInviteResponse {
  invite: WorkspaceInviteDto;
}

export interface CreateWorkspaceInviteRequest {
  role?: InviteRole;
  expiresInHours?: number;
  projectId?: string | null;
  projectRoleId?: string | null;
}

export function validateWorkspaceName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "workspace_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "workspace_name_required" };
  }
  if (value.length > WORKSPACE_NAME_MAX_LENGTH) {
    return { ok: false, error: "workspace_name_too_long" };
  }
  return { ok: true, value };
}

export function validateWorkspaceColor(color: unknown): ValidationResult<string | null> {
  if (color === undefined || color === null) {
    return { ok: true, value: null };
  }
  if (typeof color !== "string") {
    return { ok: false, error: "workspace_color_invalid" };
  }
  const value = color.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > WORKSPACE_COLOR_MAX_LENGTH) {
    return { ok: false, error: "workspace_color_too_long" };
  }
  return { ok: true, value };
}

export function validateWorkspaceIcon(icon: unknown): ValidationResult<string | null> {
  if (icon === undefined || icon === null) {
    return { ok: true, value: null };
  }
  if (typeof icon !== "string") {
    return { ok: false, error: "workspace_icon_invalid" };
  }
  const value = icon.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > WORKSPACE_ICON_MAX_LENGTH) {
    return { ok: false, error: "workspace_icon_too_long" };
  }
  return { ok: true, value };
}

const WORKSPACE_WALLPAPER_UPLOAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const makeWorkspaceWallpaperMarker = (workspaceId: string): string =>
  `${WORKSPACE_WALLPAPER_UPLOAD_PREFIX}${workspaceId}`;

export const parseWorkspaceWallpaperUploadMarker = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith(WORKSPACE_WALLPAPER_UPLOAD_PREFIX)) {
    return null;
  }
  const workspaceId = trimmed.slice(WORKSPACE_WALLPAPER_UPLOAD_PREFIX.length);
  return WORKSPACE_WALLPAPER_UPLOAD_ID_PATTERN.test(workspaceId) ? workspaceId : null;
};

export const workspaceWallpaperUrl = (workspaceId: string, version?: string | null): string => {
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/wallpaper`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
};

export interface ValidateWorkspaceBackgroundOptions {
  readonly allowUploadMarker?: boolean;
  readonly workspaceId?: string;
}

export function validateWorkspaceBackground(
  background: unknown,
  options: ValidateWorkspaceBackgroundOptions = {},
): ValidationResult<string | null> {
  if (background === undefined || background === null) {
    return { ok: true, value: null };
  }
  if (typeof background !== "string") {
    return { ok: false, error: "workspace_background_invalid" };
  }
  const value = background.trim();
  if (value.length === 0 || value === WORKSPACE_BACKGROUND_NONE) {
    return { ok: true, value: null };
  }
  if (value.length > WORKSPACE_BACKGROUND_MAX_LENGTH) {
    return { ok: false, error: "workspace_background_too_long" };
  }
  if (value.startsWith(WORKSPACE_WALLPAPER_UPLOAD_PREFIX)) {
    if (options.allowUploadMarker === false) {
      return { ok: false, error: "workspace_background_invalid" };
    }
    const workspaceId = parseWorkspaceWallpaperUploadMarker(value);
    if (workspaceId === null) {
      return { ok: false, error: "workspace_background_invalid" };
    }
    if (options.workspaceId !== undefined && workspaceId !== options.workspaceId) {
      return { ok: false, error: "workspace_background_invalid" };
    }
    return { ok: true, value };
  }
  if (!(PROJECT_WALLPAPER_PRESET_IDS as readonly string[]).includes(value)) {
    return { ok: false, error: "workspace_background_invalid" };
  }
  return { ok: true, value };
}

export function validateWorkspaceRole(role: unknown): ValidationResult<WorkspaceRole> {
  if (role === undefined) {
    return { ok: true, value: "member" };
  }
  if (role === "owner" || role === "admin" || role === "member" || role === "guest") {
    return { ok: true, value: role };
  }
  return { ok: false, error: "workspace_role_invalid" };
}

export function validateRequiredWorkspaceRole(role: unknown): ValidationResult<WorkspaceRole> {
  if (role === "owner" || role === "admin" || role === "member" || role === "guest") {
    return { ok: true, value: role };
  }
  return { ok: false, error: "workspace_role_invalid" };
}

export function validateGroupName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "group_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "group_name_required" };
  }
  if (value.length > GROUP_NAME_MAX_LENGTH) {
    return { ok: false, error: "group_name_too_long" };
  }
  return { ok: true, value };
}

export function validateUserId(userId: unknown): ValidationResult<string> {
  if (typeof userId !== "string") {
    return { ok: false, error: "user_id_required" };
  }
  const value = userId.trim();
  if (value.length === 0) {
    return { ok: false, error: "user_id_required" };
  }
  return { ok: true, value };
}
