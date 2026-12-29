import type { WorkspaceRole } from "./index";
import {
  PROJECT_BACKGROUND_MAX_LENGTH,
  PROJECT_BACKGROUND_NONE,
  PROJECT_WALLPAPER_MAX_SIZE_BYTES,
  PROJECT_WALLPAPER_MIME_TYPES,
  PROJECT_WALLPAPER_PRESET_IDS,
  type ProjectRolePreset,
  type ProjectWallpaperMimeType,
} from "./projects";

export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const DISPLAY_NAME_MAX_LENGTH = 100;
export const USER_BACKGROUND_MAX_LENGTH = PROJECT_BACKGROUND_MAX_LENGTH;
export const USER_BACKGROUND_NONE = PROJECT_BACKGROUND_NONE;
export const USER_WALLPAPER_UPLOAD_PREFIX = "upload:user:";
export const USER_WALLPAPER_MIME_TYPES = PROJECT_WALLPAPER_MIME_TYPES;
export const USER_WALLPAPER_MAX_SIZE_BYTES = PROJECT_WALLPAPER_MAX_SIZE_BYTES;
export type UserWallpaperMimeType = ProjectWallpaperMimeType;

export const INVITE_ROLES = ["admin", "member", "guest"] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export const INVITE_DEFAULT_TTL_HOURS = 168;
export const INVITE_MIN_TTL_HOURS = 1;
export const INVITE_MAX_TTL_HOURS = 720;

export interface UserDto {
  id: string;
  email: string;
  displayName: string;
  background: string | null;
  createdAt: string;
}

export interface UserWallpaperDto {
  url: string;
  mime: UserWallpaperMimeType;
  size: number;
  checksum: string;
  updatedAt: string;
}

export interface UserWallpaperResponse {
  user: UserDto;
  wallpaper: UserWallpaperDto;
}

export interface AuthResponse {
  user: UserDto;
  token: string;
}

export interface MeResponse {
  user: UserDto;
}

export interface CreateInviteRequest {
  workspaceId: string;
  role?: InviteRole;
  expiresInHours?: number;
  projectId?: string | null;
  projectRoleId?: string | null;
}

export interface CreateInviteResponse {
  id: string;
  workspaceId: string;
  role: WorkspaceRole;
  projectId?: string | null;
  projectName?: string | null;
  projectRoleId?: string | null;
  projectRoleName?: string | null;
  projectRolePreset?: ProjectRolePreset | null;
  expiresAt: string;
  token: string;
  inviteUrl: string;
}

export interface AcceptInviteRequest {
  token: string;
}

export interface AcceptInviteResponse {
  workspaceId: string;
  role: WorkspaceRole;
  projectId?: string;
  projectRoleId?: string;
}

export interface InvitePreviewRequest {
  token: string;
}

export interface InvitePreviewResponse {
  workspaceName: string;
  workspaceColor: string | null;
  workspaceIcon: string | null;
  role: WorkspaceRole;
  projectId: string | null;
  projectName: string | null;
  projectRoleId: string | null;
  projectRoleName: string | null;
  projectRolePreset: ProjectRolePreset | null;
  expiresAt: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  displayName: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface UpdateProfileRequest {
  displayName?: string;
  email?: string;
  background?: string | null;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface UpdateProfileResponse {
  user: UserDto;
}

export interface ApiErrorResponse {
  error: string;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validateEmail(email: unknown): ValidationResult<string> {
  if (typeof email !== "string") {
    return { ok: false, error: "email_required" };
  }
  const value = normalizeEmail(email);
  if (value.length === 0) {
    return { ok: false, error: "email_required" };
  }
  if (value.length > EMAIL_MAX_LENGTH) {
    return { ok: false, error: "email_too_long" };
  }
  if (!EMAIL_PATTERN.test(value)) {
    return { ok: false, error: "email_invalid" };
  }
  return { ok: true, value };
}

export function validatePassword(password: unknown): ValidationResult<string> {
  if (typeof password !== "string" || password.length === 0) {
    return { ok: false, error: "password_required" };
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, error: "password_too_short" };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: "password_too_long" };
  }
  return { ok: true, value: password };
}

export function validateDisplayName(displayName: unknown): ValidationResult<string> {
  if (typeof displayName !== "string") {
    return { ok: false, error: "display_name_required" };
  }
  const value = displayName.trim();
  if (value.length === 0) {
    return { ok: false, error: "display_name_required" };
  }
  if (value.length > DISPLAY_NAME_MAX_LENGTH) {
    return { ok: false, error: "display_name_too_long" };
  }
  return { ok: true, value };
}

export function validateCurrentPassword(password: unknown): ValidationResult<string> {
  if (typeof password !== "string" || password.length === 0) {
    return { ok: false, error: "current_password_required" };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: "current_password_too_long" };
  }
  return { ok: true, value: password };
}

export interface ValidatedProfileUpdate {
  displayName?: string;
  email?: string;
  background?: string | null;
}

const USER_WALLPAPER_UPLOAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const makeUserWallpaperMarker = (userId: string): string =>
  `${USER_WALLPAPER_UPLOAD_PREFIX}${userId}`;

export const parseUserWallpaperUploadMarker = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith(USER_WALLPAPER_UPLOAD_PREFIX)) {
    return null;
  }
  const userId = trimmed.slice(USER_WALLPAPER_UPLOAD_PREFIX.length);
  return USER_WALLPAPER_UPLOAD_ID_PATTERN.test(userId) ? userId : null;
};

export const userWallpaperUrl = (version?: string | null): string => {
  const base = "/api/auth/wallpaper";
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
};

export interface ValidateUserBackgroundOptions {
  readonly allowUploadMarker?: boolean;
  readonly userId?: string;
}

export function validateUserBackground(
  background: unknown,
  options: ValidateUserBackgroundOptions = {},
): ValidationResult<string | null> {
  if (background === undefined || background === null) {
    return { ok: true, value: null };
  }
  if (typeof background !== "string") {
    return { ok: false, error: "user_background_invalid" };
  }
  const value = background.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > USER_BACKGROUND_MAX_LENGTH) {
    return { ok: false, error: "user_background_too_long" };
  }
  if (value === USER_BACKGROUND_NONE) {
    return { ok: true, value };
  }
  if (value.startsWith(USER_WALLPAPER_UPLOAD_PREFIX)) {
    if (options.allowUploadMarker === false) {
      return { ok: false, error: "user_background_invalid" };
    }
    const userId = parseUserWallpaperUploadMarker(value);
    if (userId === null) {
      return { ok: false, error: "user_background_invalid" };
    }
    if (options.userId !== undefined && userId !== options.userId) {
      return { ok: false, error: "user_background_invalid" };
    }
    return { ok: true, value };
  }
  if (!(PROJECT_WALLPAPER_PRESET_IDS as readonly string[]).includes(value)) {
    return { ok: false, error: "user_background_invalid" };
  }
  return { ok: true, value };
}

export function validateProfileUpdate(input: {
  displayName?: unknown;
  email?: unknown;
  background?: unknown;
}): ValidationResult<ValidatedProfileUpdate> {
  const hasDisplayName = input.displayName !== undefined;
  const hasEmail = input.email !== undefined;
  const hasBackground = input.background !== undefined;
  if (!hasDisplayName && !hasEmail && !hasBackground) {
    return { ok: false, error: "invalid_input" };
  }
  const result: ValidatedProfileUpdate = {};
  if (hasDisplayName) {
    const displayName = validateDisplayName(input.displayName);
    if (!displayName.ok) {
      return displayName;
    }
    result.displayName = displayName.value;
  }
  if (hasEmail) {
    const email = validateEmail(input.email);
    if (!email.ok) {
      return email;
    }
    result.email = email.value;
  }
  if (hasBackground) {
    const background = validateUserBackground(input.background, { allowUploadMarker: false });
    if (!background.ok) {
      return background;
    }
    result.background = background.value;
  }
  return { ok: true, value: result };
}

export function validateChangePasswordInput(input: {
  currentPassword?: unknown;
  newPassword?: unknown;
}): ValidationResult<ChangePasswordRequest> {
  const currentPassword = validateCurrentPassword(input.currentPassword);
  if (!currentPassword.ok) {
    return currentPassword;
  }
  const newPassword = validatePassword(input.newPassword);
  if (!newPassword.ok) {
    return newPassword;
  }
  return {
    ok: true,
    value: { currentPassword: currentPassword.value, newPassword: newPassword.value },
  };
}

export function validateInviteRole(role: unknown): ValidationResult<InviteRole> {
  if (role === undefined) {
    return { ok: true, value: "member" };
  }
  if (role === "admin" || role === "member" || role === "guest") {
    return { ok: true, value: role };
  }
  return { ok: false, error: "invite_role_invalid" };
}

export function validateInviteTtlHours(hours: unknown): ValidationResult<number> {
  if (hours === undefined) {
    return { ok: true, value: INVITE_DEFAULT_TTL_HOURS };
  }
  if (
    typeof hours !== "number" ||
    !Number.isFinite(hours) ||
    hours < INVITE_MIN_TTL_HOURS ||
    hours > INVITE_MAX_TTL_HOURS
  ) {
    return { ok: false, error: "invite_ttl_invalid" };
  }
  return { ok: true, value: Math.floor(hours) };
}

export interface InviteProjectBinding {
  projectId: string | null;
  projectRoleId: string | null;
}

export function inviteRoleAllowsProjectBinding(role: InviteRole): boolean {
  return role === "member" || role === "guest";
}

export function validateInviteProjectBinding(
  projectId: unknown,
  projectRoleId: unknown,
  role?: InviteRole,
): ValidationResult<InviteProjectBinding> {
  if (
    role !== undefined &&
    !inviteRoleAllowsProjectBinding(role) &&
    projectId !== undefined &&
    projectId !== null
  ) {
    return { ok: false, error: "invite_project_invalid" };
  }
  const emptyRole =
    projectRoleId === undefined ||
    projectRoleId === null ||
    (typeof projectRoleId === "string" && projectRoleId.trim().length === 0);
  if (projectId === undefined || projectId === null) {
    if (!emptyRole) {
      return { ok: false, error: "invite_project_role_invalid" };
    }
    return { ok: true, value: { projectId: null, projectRoleId: null } };
  }
  if (typeof projectId !== "string" || projectId.trim().length === 0) {
    return { ok: false, error: "invite_project_invalid" };
  }
  if (emptyRole) {
    return { ok: true, value: { projectId: projectId.trim(), projectRoleId: null } };
  }
  if (typeof projectRoleId !== "string" || projectRoleId.trim().length === 0) {
    return { ok: false, error: "invite_project_role_invalid" };
  }
  return {
    ok: true,
    value: { projectId: projectId.trim(), projectRoleId: projectRoleId.trim() },
  };
}
