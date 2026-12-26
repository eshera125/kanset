export const APP_NAME = "KanSet";
export const APP_VERSION = "0.0.0";
export const APP_TAGLINE = "Local-first team task management";

export type WorkspaceKind = "personal" | "team";
export type WorkspaceRole = "owner" | "admin" | "member";
export type TaskPriority = "none" | "low" | "medium" | "high" | "urgent";

export interface HealthResponse {
  name: string;
  version: string;
  status: "ok";
}

export type {
  Checklist,
  ChecklistItem,
  ParentValidationError,
  ParentValidationInput,
  ParentValidationResult,
  Task,
  TaskTitleError,
  TaskTitleValidationResult,
} from "./tasks";
export { TASK_TITLE_MAX_LENGTH, validateParent, validateTaskTitle } from "./tasks";

export type {
  AcceptInviteRequest,
  AcceptInviteResponse,
  ApiErrorResponse,
  AuthResponse,
  CreateInviteRequest,
  CreateInviteResponse,
  InviteRole,
  LoginRequest,
  MeResponse,
  RegisterRequest,
  UserDto,
  ValidationResult,
} from "./auth";
export {
  DISPLAY_NAME_MAX_LENGTH,
  EMAIL_MAX_LENGTH,
  INVITE_DEFAULT_TTL_HOURS,
  INVITE_MAX_TTL_HOURS,
  INVITE_MIN_TTL_HOURS,
  INVITE_ROLES,
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  validateDisplayName,
  validateEmail,
  validateInviteRole,
  validateInviteTtlHours,
  validatePassword,
} from "./auth";

export type {
  AddGroupMemberRequest,
  AddWorkspaceMemberRequest,
  CreateGroupRequest,
  CreateWorkspaceInviteRequest,
  CreateWorkspaceRequest,
  GroupDto,
  GroupListResponse,
  GroupMemberDto,
  GroupMemberResponse,
  GroupMembersResponse,
  GroupResponse,
  UpdateGroupRequest,
  UpdateWorkspaceMemberRoleRequest,
  UpdateWorkspaceRequest,
  WorkspaceDto,
  WorkspaceInviteDto,
  WorkspaceInviteResponse,
  WorkspaceInvitesResponse,
  WorkspaceListResponse,
  WorkspaceMemberDto,
  WorkspaceMemberResponse,
  WorkspaceMembersResponse,
  WorkspaceResponse,
} from "./workspaces";
export {
  GROUP_NAME_MAX_LENGTH,
  validateGroupName,
  validateRequiredWorkspaceRole,
  validateUserId,
  validateWorkspaceColor,
  validateWorkspaceIcon,
  validateWorkspaceName,
  validateWorkspaceRole,
  WORKSPACE_COLOR_MAX_LENGTH,
  WORKSPACE_ICON_MAX_LENGTH,
  WORKSPACE_NAME_MAX_LENGTH,
  WORKSPACE_ROLES,
} from "./workspaces";
