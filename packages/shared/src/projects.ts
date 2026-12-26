import type { ValidationResult } from "./auth";
import type { WorkspaceRole } from "./index";

export const PROJECT_NAME_MAX_LENGTH = 100;
export const PROJECT_COLOR_MAX_LENGTH = 32;
export const PROJECT_ICON_MAX_LENGTH = 100;
export const PROJECT_PREFIX_MAX_LENGTH = 10;
export const PROJECT_DESCRIPTION_MAX_LENGTH = 2000;
export const PROJECT_BACKGROUND_MAX_LENGTH = 500;
export const PROJECT_BOARD_FIELD_MAX_LENGTH = 100;
export const PROJECT_ROLE_NAME_MAX_LENGTH = 100;

export const PROJECT_PERMISSION_FLAGS = [
  "view_project",
  "edit_tasks",
  "manage_board",
  "manage_fields",
  "manage_automations",
  "manage_members",
  "comment",
] as const;

export type ProjectPermissionFlag = (typeof PROJECT_PERMISSION_FLAGS)[number];
export type ProjectPermissionFlags = Record<ProjectPermissionFlag, boolean>;

export const PROJECT_ROLE_PRESETS = ["manager", "member", "viewer"] as const;
export type ProjectRolePreset = (typeof PROJECT_ROLE_PRESETS)[number];

export const PROJECT_VISIBILITY_MODES = ["all_tasks", "own_tasks"] as const;
export type ProjectVisibilityMode = (typeof PROJECT_VISIBILITY_MODES)[number];

export type ProjectRoleSource = "workspace_admin" | "direct" | "group";

export function makeProjectPermissionFlags(
  enabled: readonly ProjectPermissionFlag[] = [],
): ProjectPermissionFlags {
  const active = new Set(enabled);
  const flags = {} as ProjectPermissionFlags;
  for (const flag of PROJECT_PERMISSION_FLAGS) {
    flags[flag] = active.has(flag);
  }
  return flags;
}

export const PROJECT_PRESET_FLAGS: Record<ProjectRolePreset, ProjectPermissionFlags> = {
  manager: makeProjectPermissionFlags(PROJECT_PERMISSION_FLAGS),
  member: makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]),
  viewer: makeProjectPermissionFlags(["view_project"]),
};

export interface ProjectBoardSettingsDto {
  defaultGroupField: string;
  doneColumnId: string | null;
}

export interface ProjectBoardSettingsInput {
  defaultGroupField?: string;
  doneColumnId?: string | null;
}

export const DEFAULT_PROJECT_BOARD_SETTINGS: ProjectBoardSettingsDto = {
  defaultGroupField: "status",
  doneColumnId: null,
};

export interface ProjectDto {
  id: string;
  workspaceId: string;
  name: string;
  color: string | null;
  icon: string | null;
  prefix: string;
  description: string | null;
  background: string | null;
  archivedAt: string | null;
  boardSettings: ProjectBoardSettingsDto;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectListResponse {
  projects: ProjectDto[];
}

export interface ProjectResponse {
  project: ProjectDto;
}

export interface CreateProjectRequest {
  name: string;
  prefix?: string;
  color?: string | null;
  icon?: string | null;
  description?: string | null;
  background?: string | null;
  boardSettings?: ProjectBoardSettingsInput | null;
}

export interface UpdateProjectRequest {
  name?: string;
  prefix?: string;
  color?: string | null;
  icon?: string | null;
  description?: string | null;
  background?: string | null;
  boardSettings?: ProjectBoardSettingsInput | null;
  archived?: boolean;
}

export interface ProjectRoleDto {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  preset: ProjectRolePreset | null;
  builtin: boolean;
  flags: ProjectPermissionFlags;
  ownOnly: boolean;
  visibility: ProjectVisibilityMode;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRoleListResponse {
  roles: ProjectRoleDto[];
}

export interface ProjectRoleResponse {
  role: ProjectRoleDto;
}

export interface CreateProjectRoleRequest {
  name: string;
  flags?: Partial<ProjectPermissionFlags>;
  ownOnly?: boolean;
  visibility?: ProjectVisibilityMode;
}

export interface UpdateProjectRoleRequest {
  name?: string;
  flags?: Partial<ProjectPermissionFlags>;
  ownOnly?: boolean;
  visibility?: ProjectVisibilityMode;
}

export interface ProjectMemberDto {
  id: string;
  workspaceId: string;
  projectId: string;
  userId: string | null;
  groupId: string | null;
  roleId: string;
  roleName: string;
  rolePreset: ProjectRolePreset | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMembersResponse {
  members: ProjectMemberDto[];
}

export interface ProjectMemberResponse {
  member: ProjectMemberDto;
}

export interface AddProjectMemberRequest {
  userId?: string;
  groupId?: string;
  roleId: string;
}

export interface UpdateProjectMemberRequest {
  roleId: string;
}

export interface ProjectEffectiveRoleDto {
  roleId: string;
  name: string;
  preset: ProjectRolePreset | null;
  builtin: boolean;
  flags: ProjectPermissionFlags;
  ownOnly: boolean;
  source: ProjectRoleSource;
  groupId: string | null;
}

export interface ProjectTaskFlagsDto {
  assigned: ProjectPermissionFlags;
  unassigned: ProjectPermissionFlags;
}

export interface ProjectPermissionsDto {
  projectId: string;
  workspaceId: string;
  userId: string;
  workspaceRole: WorkspaceRole | null;
  workspaceAdmin: boolean;
  ownOnly: boolean;
  projectFlags: ProjectPermissionFlags;
  taskFlags: ProjectTaskFlagsDto;
  roles: ProjectEffectiveRoleDto[];
}

export interface ProjectPermissionsResponse {
  permissions: ProjectPermissionsDto;
}

export function validateProjectName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "project_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "project_name_required" };
  }
  if (value.length > PROJECT_NAME_MAX_LENGTH) {
    return { ok: false, error: "project_name_too_long" };
  }
  return { ok: true, value };
}

export function validateProjectPrefix(prefix: unknown): ValidationResult<string> {
  if (typeof prefix !== "string") {
    return { ok: false, error: "project_prefix_required" };
  }
  const value = prefix.trim().toUpperCase();
  if (value.length === 0) {
    return { ok: false, error: "project_prefix_required" };
  }
  if (value.length > PROJECT_PREFIX_MAX_LENGTH) {
    return { ok: false, error: "project_prefix_too_long" };
  }
  if (!/^[A-Z][A-Z0-9]*$/.test(value)) {
    return { ok: false, error: "project_prefix_invalid" };
  }
  return { ok: true, value };
}

export function validateProjectColor(color: unknown): ValidationResult<string | null> {
  if (color === undefined || color === null) {
    return { ok: true, value: null };
  }
  if (typeof color !== "string") {
    return { ok: false, error: "project_color_invalid" };
  }
  const value = color.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > PROJECT_COLOR_MAX_LENGTH) {
    return { ok: false, error: "project_color_too_long" };
  }
  return { ok: true, value };
}

export function validateProjectIcon(icon: unknown): ValidationResult<string | null> {
  if (icon === undefined || icon === null) {
    return { ok: true, value: null };
  }
  if (typeof icon !== "string") {
    return { ok: false, error: "project_icon_invalid" };
  }
  const value = icon.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > PROJECT_ICON_MAX_LENGTH) {
    return { ok: false, error: "project_icon_too_long" };
  }
  return { ok: true, value };
}

export function validateProjectDescription(description: unknown): ValidationResult<string | null> {
  if (description === undefined || description === null) {
    return { ok: true, value: null };
  }
  if (typeof description !== "string") {
    return { ok: false, error: "project_description_invalid" };
  }
  const value = description.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > PROJECT_DESCRIPTION_MAX_LENGTH) {
    return { ok: false, error: "project_description_too_long" };
  }
  return { ok: true, value };
}

export function validateProjectBackground(background: unknown): ValidationResult<string | null> {
  if (background === undefined || background === null) {
    return { ok: true, value: null };
  }
  if (typeof background !== "string") {
    return { ok: false, error: "project_background_invalid" };
  }
  const value = background.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > PROJECT_BACKGROUND_MAX_LENGTH) {
    return { ok: false, error: "project_background_too_long" };
  }
  return { ok: true, value };
}

export function validateProjectBoardSettings(
  input: unknown,
  current: ProjectBoardSettingsDto = DEFAULT_PROJECT_BOARD_SETTINGS,
): ValidationResult<ProjectBoardSettingsDto> {
  if (input === undefined || input === null) {
    return {
      ok: true,
      value: {
        defaultGroupField: current.defaultGroupField,
        doneColumnId: current.doneColumnId,
      },
    };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "project_board_settings_invalid" };
  }
  const record = input as Record<string, unknown>;
  let defaultGroupField = current.defaultGroupField;
  let doneColumnId = current.doneColumnId;
  for (const key of Object.keys(record)) {
    if (key !== "defaultGroupField" && key !== "doneColumnId") {
      return { ok: false, error: "project_board_settings_invalid" };
    }
  }
  if (record.defaultGroupField !== undefined) {
    if (typeof record.defaultGroupField !== "string") {
      return { ok: false, error: "project_board_group_field_invalid" };
    }
    const value = record.defaultGroupField.trim();
    if (value.length === 0) {
      return { ok: false, error: "project_board_group_field_required" };
    }
    if (value.length > PROJECT_BOARD_FIELD_MAX_LENGTH) {
      return { ok: false, error: "project_board_group_field_too_long" };
    }
    defaultGroupField = value;
  }
  if (record.doneColumnId !== undefined) {
    if (record.doneColumnId === null) {
      doneColumnId = null;
    } else if (typeof record.doneColumnId !== "string") {
      return { ok: false, error: "project_board_done_column_invalid" };
    } else {
      const value = record.doneColumnId.trim();
      if (value.length === 0) {
        doneColumnId = null;
      } else if (value.length > PROJECT_BOARD_FIELD_MAX_LENGTH) {
        return { ok: false, error: "project_board_done_column_too_long" };
      } else {
        doneColumnId = value;
      }
    }
  }
  return { ok: true, value: { defaultGroupField, doneColumnId } };
}

export function validateProjectRoleName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "project_role_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "project_role_name_required" };
  }
  if (value.length > PROJECT_ROLE_NAME_MAX_LENGTH) {
    return { ok: false, error: "project_role_name_too_long" };
  }
  return { ok: true, value };
}

export function validateProjectPermissionFlags(
  input: unknown,
): ValidationResult<Partial<ProjectPermissionFlags>> {
  if (input === undefined) {
    return { ok: true, value: {} };
  }
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "project_flags_invalid" };
  }
  const record = input as Record<string, unknown>;
  const patch: Partial<ProjectPermissionFlags> = {};
  for (const key of Object.keys(record)) {
    if (!PROJECT_PERMISSION_FLAGS.includes(key as ProjectPermissionFlag)) {
      return { ok: false, error: "project_flags_invalid" };
    }
    const value = record[key];
    if (typeof value !== "boolean") {
      return { ok: false, error: "project_flags_invalid" };
    }
    patch[key as ProjectPermissionFlag] = value;
  }
  return { ok: true, value: patch };
}

export function validateProjectOwnOnly(value: unknown): ValidationResult<boolean> {
  if (typeof value !== "boolean") {
    return { ok: false, error: "project_visibility_invalid" };
  }
  return { ok: true, value };
}

export function validateProjectVisibilityMode(value: unknown): ValidationResult<boolean> {
  if (value === "all_tasks") {
    return { ok: true, value: false };
  }
  if (value === "own_tasks") {
    return { ok: true, value: true };
  }
  return { ok: false, error: "project_visibility_invalid" };
}

export function validateGroupId(groupId: unknown): ValidationResult<string> {
  if (typeof groupId !== "string") {
    return { ok: false, error: "group_id_required" };
  }
  const value = groupId.trim();
  if (value.length === 0) {
    return { ok: false, error: "group_id_required" };
  }
  return { ok: true, value };
}
