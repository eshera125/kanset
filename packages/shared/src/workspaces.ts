import type { InviteRole, ValidationResult } from "./auth";
import type { WorkspaceKind, WorkspaceRole } from "./index";

export const WORKSPACE_NAME_MAX_LENGTH = 100;
export const WORKSPACE_COLOR_MAX_LENGTH = 32;
export const WORKSPACE_ICON_MAX_LENGTH = 100;
export const GROUP_NAME_MAX_LENGTH = 100;

export const WORKSPACE_ROLES = ["owner", "admin", "member"] as const;

export interface WorkspaceDto {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  kind: WorkspaceKind;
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

export interface WorkspaceInviteDto {
  id: string;
  workspaceId: string;
  role: WorkspaceRole;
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

export function validateWorkspaceRole(role: unknown): ValidationResult<WorkspaceRole> {
  if (role === undefined) {
    return { ok: true, value: "member" };
  }
  if (role === "owner" || role === "admin" || role === "member") {
    return { ok: true, value: role };
  }
  return { ok: false, error: "workspace_role_invalid" };
}

export function validateRequiredWorkspaceRole(role: unknown): ValidationResult<WorkspaceRole> {
  if (role === "owner" || role === "admin" || role === "member") {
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
