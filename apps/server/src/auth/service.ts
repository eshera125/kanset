import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  isProjectWallpaperMime,
  makeUserWallpaperMarker,
  parseUserWallpaperUploadMarker,
  PASSWORD_MAX_LENGTH,
  USER_BACKGROUND_NONE,
  USER_WALLPAPER_MAX_SIZE_BYTES,
  userWallpaperUrl,
  validateChangePasswordInput,
  validateDisplayName,
  validateEmail,
  validateInviteProjectBinding,
  validateInviteRole,
  validateInviteTtlHours,
  validatePassword,
  validateProfileUpdate,
  type AcceptInviteResponse,
  type CreateInviteResponse,
  type InvitePreviewResponse,
  type InviteRole,
  type ProjectRolePreset,
  type UserDto,
  type UserWallpaperDto,
  type UserWallpaperMimeType,
  type UserWallpaperResponse,
  type WorkspaceInviteDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { loadWallpapersDir } from "../config";
import { HttpError } from "../errors";
import {
  detectProjectWallpaperMime,
  projectWallpaperChecksum,
  ProjectWallpaperStore,
  sanitizeProjectWallpaperFilename,
} from "../projects/wallpaper-store";
import type { SyncAccessRevoker } from "../sync/registry";
import {
  dummyPasswordCheck,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  verifyPassword,
} from "./crypto";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type AuthErrorCode =
  | "invalid_input"
  | "email_taken"
  | "invalid_credentials"
  | "invalid_current_password"
  | "unauthorized"
  | "account_disabled"
  | "workspace_not_found"
  | "workspace_not_team"
  | "forbidden"
  | "invite_invalid"
  | "invite_not_found"
  | "invite_expired"
  | "invite_used"
  | "invite_revoked"
  | "wallpaper_type_invalid"
  | "wallpaper_too_large"
  | "wallpaper_not_found"
  | "service_unavailable";

export class AuthError extends HttpError {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, status: number) {
    super(code, status);
    this.name = "AuthError";
    this.code = code;
  }
}

export interface AuthServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly revoker?: SyncAccessRevoker;
  readonly wallpapersDir?: string;
  readonly entitlements?: import("../entitlements/service").EntitlementsService;
}

export interface UploadUserWallpaperInput {
  readonly filename?: string | null;
  readonly contentType?: string | null;
  readonly bytes: Uint8Array;
}

export interface UserWallpaperFile {
  readonly bytes: Buffer;
  readonly mime: UserWallpaperMimeType;
  readonly checksum: string;
  readonly updatedAt: string;
  readonly size: number;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  state: string;
  background: string | null;
  created_at: string;
}

interface UserWallpaperRow {
  user_id: string;
  storage_key: string;
  filename: string;
  mime: UserWallpaperMimeType;
  size_bytes: number;
  checksum: string;
  created_at: string;
  updated_at: string;
}

interface SessionUserRow extends UserRow {
  session_id: string;
  session_expires_at: string | null;
}

interface InviteRow {
  id: string;
  workspace_id: string;
  role: WorkspaceRole;
  expires_at: string;
  used_at: string | null;
  created_by: string;
  workspace_kind: string;
  revoked_at: string | null;
  project_id: string | null;
  project_role_id: string | null;
}

interface InviteListRow {
  id: string;
  workspace_id: string;
  role: WorkspaceRole;
  project_id: string | null;
  project_name: string | null;
  project_role_id: string | null;
  project_role_name: string | null;
  project_role_preset: string | null;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
}

interface InvitePreviewRow extends InviteRow {
  workspace_name: string;
  workspace_color: string | null;
  workspace_icon: string | null;
  project_name: string | null;
  project_role_name: string | null;
  project_role_preset: string | null;
}

interface ProjectRow {
  id: string;
  name: string;
}

interface ProjectRoleRow {
  id: string;
  name: string;
  preset: string | null;
}

interface IdRow {
  id: string;
}

const USER_SELECT =
  "SELECT id, email, display_name, password_hash, state, background, created_at FROM users ";

const USER_SESSION_SELECT =
  "SELECT u.id, u.email, u.display_name, u.password_hash, u.state, u.background, u.created_at, " +
  "s.id AS session_id, s.expires_at AS session_expires_at " +
  "FROM sessions s JOIN users u ON u.id = s.user_id ";

const toUserDto = (row: UserRow): UserDto => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  background: row.background ?? null,
  createdAt: row.created_at,
});

const toInviteDto = (row: InviteListRow): WorkspaceInviteDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  role: row.role,
  projectId: row.project_id,
  projectName: row.project_name,
  projectRoleId: row.project_role_id,
  projectRoleName: row.project_role_name,
  projectRolePreset: row.project_role_preset as ProjectRolePreset | null,
  createdBy: row.created_by,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  usedAt: row.used_at,
  usedBy: row.used_by,
  revokedAt: row.revoked_at,
});

const INVITE_LIST_SELECT =
  "SELECT i.id, i.workspace_id, i.role, i.project_id, p.name AS project_name, " +
  "i.project_role_id, pr.name AS project_role_name, pr.preset AS project_role_preset, " +
  "i.expires_at, i.used_at, i.used_by, " +
  "i.created_by, i.created_at, i.revoked_at " +
  "FROM invites i LEFT JOIN projects p ON p.id = i.project_id AND p.workspace_id = i.workspace_id " +
  "LEFT JOIN project_roles pr ON pr.id = i.project_role_id AND pr.project_id = i.project_id ";

const INVITE_ACCEPT_SELECT =
  "SELECT i.id, i.workspace_id, i.role, i.expires_at, i.used_at, i.created_by, " +
  "i.revoked_at, i.project_id, i.project_role_id, w.kind AS workspace_kind " +
  "FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE i.token_hash = ?";

const isUniqueConstraintError = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

export class AuthService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly wallpaperStore: ProjectWallpaperStore;
  private readonly entitlements?: import("../entitlements/service").EntitlementsService;

  constructor({ db, now, revoker, wallpapersDir, entitlements }: AuthServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
    this.wallpaperStore = new ProjectWallpaperStore(
      wallpapersDir ?? loadWallpapersDir(process.env),
    );
    this.entitlements = entitlements;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  async register(input: {
    email: unknown;
    password: unknown;
    displayName: unknown;
  }): Promise<{ user: UserDto; token: string }> {
    const email = validateEmail(input.email);
    if (!email.ok) {
      throw new AuthError("invalid_input", 400);
    }
    const password = validatePassword(input.password);
    if (!password.ok) {
      throw new AuthError("invalid_input", 400);
    }
    const displayName = validateDisplayName(input.displayName);
    if (!displayName.ok) {
      throw new AuthError("invalid_input", 400);
    }

    const existing = this.db.prepare("SELECT id FROM users WHERE email = ?").get(email.value);
    if (existing) {
      throw new AuthError("email_taken", 409);
    }

    const passwordHash = await hashPassword(password.value);
    const id = randomUUID();
    const nowDate = this.now();
    const createdAt = nowDate.toISOString();
    const personalWorkspaceId = randomUUID();
    const token = generateOpaqueToken();
    const sessionId = randomUUID();
    const expiresAt = new Date(nowDate.getTime() + SESSION_TTL_MS).toISOString();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.entitlements?.assertCanAddSeat(1);
      this.db
        .prepare(
          "INSERT INTO users (id, email, display_name, password_hash, state, created_at) " +
            "VALUES (?, ?, ?, ?, 'active', ?)",
        )
        .run(id, email.value, displayName.value, passwordHash, createdAt);
      this.db
        .prepare(
          "INSERT INTO workspaces (id, name, color, icon, kind, owner_id, created_at) " +
            "VALUES (?, 'Личное', NULL, NULL, 'personal', ?, ?)",
        )
        .run(personalWorkspaceId, id, createdAt);
      this.db
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, 'owner', ?)",
        )
        .run(personalWorkspaceId, id, createdAt);
      this.db
        .prepare(
          "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) " +
            "VALUES (?, ?, ?, ?, ?)",
        )
        .run(sessionId, id, hashToken(token), expiresAt, createdAt);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (isUniqueConstraintError(error)) {
        throw new AuthError("email_taken", 409);
      }
      throw error;
    }

    return {
      user: {
        id,
        email: email.value,
        displayName: displayName.value,
        background: null,
        createdAt,
      },
      token,
    };
  }

  async login(input: {
    email: unknown;
    password: unknown;
  }): Promise<{ user: UserDto; token: string }> {
    const email = validateEmail(input.email);
    const password = typeof input.password === "string" ? input.password : "";
    if (!email.ok || password.length === 0 || password.length > PASSWORD_MAX_LENGTH) {
      throw new AuthError("invalid_credentials", 401);
    }

    const row = this.db.prepare(`${USER_SELECT}WHERE email = ?`).get(email.value) as
      UserRow | undefined;

    if (!row) {
      await dummyPasswordCheck(password);
      throw new AuthError("invalid_credentials", 401);
    }

    const valid = await verifyPassword(password, row.password_hash);
    if (!valid) {
      throw new AuthError("invalid_credentials", 401);
    }
    if (row.state !== "active") {
      throw new AuthError("account_disabled", 403);
    }

    const token = this.createSession(row.id);
    return { user: toUserDto(row), token };
  }

  private getWallpaperRow(userId: string): UserWallpaperRow | undefined {
    return this.db
      .prepare(
        "SELECT user_id, storage_key, filename, mime, size_bytes, checksum, " +
          "created_at, updated_at FROM user_wallpapers WHERE user_id = ?",
      )
      .get(userId) as unknown as UserWallpaperRow | undefined;
  }

  updateProfile(input: {
    userId: string;
    displayName?: unknown;
    email?: unknown;
    background?: unknown;
  }): UserDto {
    const validated = validateProfileUpdate({
      displayName: input.displayName,
      email: input.email,
      background: input.background,
    });
    if (!validated.ok) {
      throw new AuthError("invalid_input", 400);
    }
    const { displayName, email, background } = validated.value;
    if (email !== undefined) {
      const existing = this.db
        .prepare("SELECT id FROM users WHERE email = ? AND id <> ?")
        .get(email, input.userId) as IdRow | undefined;
      if (existing) {
        throw new AuthError("email_taken", 409);
      }
    }

    const updates: string[] = [];
    const params: (string | null)[] = [];
    if (displayName !== undefined) {
      updates.push("display_name = ?");
      params.push(displayName);
    }
    if (email !== undefined) {
      updates.push("email = ?");
      params.push(email);
    }
    if (background !== undefined) {
      updates.push("background = ?");
      params.push(background);
    }

    let removedWallpaperKey: string | null = null;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`)
        .run(...params, input.userId);
      if (background !== undefined) {
        const wallpaper = this.getWallpaperRow(input.userId);
        if (wallpaper) {
          removedWallpaperKey = wallpaper.storage_key;
          this.db.prepare("DELETE FROM user_wallpapers WHERE user_id = ?").run(input.userId);
        }
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (isUniqueConstraintError(error)) {
        throw new AuthError("email_taken", 409);
      }
      throw error;
    }
    if (removedWallpaperKey) {
      this.wallpaperStore.remove(removedWallpaperKey);
    }
    const row = this.db.prepare(`${USER_SELECT}WHERE id = ?`).get(input.userId) as
      UserRow | undefined;
    if (!row) {
      throw new AuthError("unauthorized", 401);
    }
    return toUserDto(row);
  }

  uploadWallpaper(userId: string, input: UploadUserWallpaperInput): UserWallpaperResponse {
    const rawContentType = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!isProjectWallpaperMime(rawContentType)) {
      throw new AuthError("wallpaper_type_invalid", 400);
    }
    const mime = rawContentType;
    const bytes = input.bytes ?? new Uint8Array();
    if (bytes.length === 0 || bytes.length > USER_WALLPAPER_MAX_SIZE_BYTES) {
      throw new AuthError(
        bytes.length > USER_WALLPAPER_MAX_SIZE_BYTES
          ? "wallpaper_too_large"
          : "wallpaper_type_invalid",
        bytes.length > USER_WALLPAPER_MAX_SIZE_BYTES ? 413 : 400,
      );
    }
    if (detectProjectWallpaperMime(bytes) !== mime) {
      throw new AuthError("wallpaper_type_invalid", 400);
    }
    const checksum = projectWallpaperChecksum(bytes);
    let storageKey: string | null = null;
    let committed: { result: UserWallpaperResponse; previousStorageKey: string | null };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const userRow = this.db.prepare(`${USER_SELECT}WHERE id = ?`).get(userId) as
        UserRow | undefined;
      if (!userRow) {
        throw new AuthError("unauthorized", 401);
      }
      if (userRow.state !== "active") {
        throw new AuthError("account_disabled", 403);
      }
      const existing = this.getWallpaperRow(userId);
      this.entitlements?.assertCanUseStorage(bytes.length - (existing?.size_bytes ?? 0));
      storageKey = this.wallpaperStore.write(bytes, mime);
      const now = this.nowIso();
      this.db
        .prepare(
          "INSERT INTO user_wallpapers (user_id, storage_key, filename, mime, " +
            "size_bytes, checksum, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(user_id) DO UPDATE SET storage_key = excluded.storage_key, " +
            "filename = excluded.filename, mime = excluded.mime, " +
            "size_bytes = excluded.size_bytes, checksum = excluded.checksum, " +
            "updated_at = excluded.updated_at",
        )
        .run(
          userId,
          storageKey,
          sanitizeProjectWallpaperFilename(input.filename, mime),
          mime,
          bytes.length,
          checksum,
          now,
          now,
        );
      const background = makeUserWallpaperMarker(userId);
      this.db.prepare("UPDATE users SET background = ? WHERE id = ?").run(background, userId);
      const wallpaper: UserWallpaperDto = {
        url: userWallpaperUrl(checksum),
        mime,
        size: bytes.length,
        checksum,
        updatedAt: now,
      };
      committed = {
        result: { user: { ...toUserDto(userRow), background }, wallpaper },
        previousStorageKey: existing?.storage_key ?? null,
      };
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (storageKey !== null) {
        this.wallpaperStore.remove(storageKey);
      }
      throw error;
    }
    if (committed.previousStorageKey && committed.previousStorageKey !== storageKey) {
      this.wallpaperStore.remove(committed.previousStorageKey);
    }
    return committed.result;
  }

  getWallpaper(userId: string): UserWallpaperFile {
    const row = this.getWallpaperRow(userId);
    if (!row) {
      throw new AuthError("wallpaper_not_found", 404);
    }
    const bytes = this.wallpaperStore.read(row.storage_key);
    if (!bytes) {
      throw new AuthError("wallpaper_not_found", 404);
    }
    return {
      bytes,
      mime: row.mime,
      checksum: row.checksum,
      updatedAt: row.updated_at,
      size: Number(row.size_bytes),
    };
  }

  deleteWallpaper(userId: string): UserDto {
    let committed: { user: UserDto; previousStorageKey: string | null };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const userRow = this.db.prepare(`${USER_SELECT}WHERE id = ?`).get(userId) as
        UserRow | undefined;
      if (!userRow) {
        throw new AuthError("unauthorized", 401);
      }
      if (userRow.state !== "active") {
        throw new AuthError("account_disabled", 403);
      }
      const row = this.getWallpaperRow(userId);
      const hasMarker = parseUserWallpaperUploadMarker(userRow.background) === userId;
      if (!row && !hasMarker) {
        throw new AuthError("wallpaper_not_found", 404);
      }
      if (row) {
        this.db.prepare("DELETE FROM user_wallpapers WHERE user_id = ?").run(userId);
      }
      this.db
        .prepare("UPDATE users SET background = ? WHERE id = ?")
        .run(USER_BACKGROUND_NONE, userId);
      committed = {
        user: { ...toUserDto(userRow), background: USER_BACKGROUND_NONE },
        previousStorageKey: row?.storage_key ?? null,
      };
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (committed.previousStorageKey) {
      this.wallpaperStore.remove(committed.previousStorageKey);
    }
    return committed.user;
  }

  async changePassword(input: {
    userId: string;
    currentSessionToken: string | null;
    currentPassword: unknown;
    newPassword: unknown;
  }): Promise<void> {
    const validated = validateChangePasswordInput({
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
    });
    if (!validated.ok) {
      if (
        validated.error === "current_password_required" ||
        validated.error === "current_password_too_long"
      ) {
        throw new AuthError("invalid_current_password", 400);
      }
      throw new AuthError("invalid_input", 400);
    }
    const row = this.db.prepare(`${USER_SELECT}WHERE id = ?`).get(input.userId) as
      UserRow | undefined;
    if (!row) {
      throw new AuthError("unauthorized", 401);
    }
    const valid = await verifyPassword(validated.value.currentPassword, row.password_hash);
    if (!valid) {
      throw new AuthError("invalid_current_password", 400);
    }
    const passwordHash = await hashPassword(validated.value.newPassword);
    const currentTokenHash =
      input.currentSessionToken === null ? null : hashToken(input.currentSessionToken);

    this.db.exec("BEGIN IMMEDIATE");
    let otherSessions: IdRow[] = [];
    try {
      const sessionRows =
        currentTokenHash === null
          ? this.db.prepare("SELECT id FROM sessions WHERE user_id = ?").all(input.userId)
          : this.db
              .prepare("SELECT id FROM sessions WHERE user_id = ? AND token_hash <> ?")
              .all(input.userId, currentTokenHash);
      otherSessions = sessionRows as unknown as IdRow[];
      this.db
        .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
        .run(passwordHash, input.userId);
      if (currentTokenHash === null) {
        this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(input.userId);
      } else {
        this.db
          .prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?")
          .run(input.userId, currentTokenHash);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    for (const session of otherSessions) {
      this.revoker?.revokeSession(session.id);
    }
  }

  private createSession(userId: string): string {
    const token = generateOpaqueToken();
    const id = randomUUID();
    const expiresAt = new Date(this.now().getTime() + SESSION_TTL_MS).toISOString();
    this.db
      .prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) " +
          "VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, userId, hashToken(token), expiresAt, this.nowIso());
    return token;
  }

  logout(token: string | null): void {
    if (!token) {
      return;
    }
    const tokenHash = hashToken(token);
    const session = this.db
      .prepare("SELECT id FROM sessions WHERE token_hash = ?")
      .get(tokenHash) as { id: string } | undefined;
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
    if (session) {
      this.revoker?.revokeSession(session.id);
    }
  }

  private validateSessionRow(row: SessionUserRow | undefined): SessionUserRow | null {
    if (!row) {
      return null;
    }
    if (row.session_expires_at !== null && row.session_expires_at <= this.nowIso()) {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
      return null;
    }
    if (row.state !== "active") {
      return null;
    }
    return row;
  }

  private getActiveSessionByToken(token: string | null): SessionUserRow | null {
    if (!token) {
      return null;
    }
    const row = this.db
      .prepare(`${USER_SESSION_SELECT}WHERE s.token_hash = ?`)
      .get(hashToken(token)) as SessionUserRow | undefined;
    return this.validateSessionRow(row);
  }

  getUserBySessionToken(token: string | null): UserDto | null {
    const row = this.getActiveSessionByToken(token);
    return row ? toUserDto(row) : null;
  }

  getSessionIdByToken(token: string | null): string | null {
    return this.getActiveSessionByToken(token)?.session_id ?? null;
  }

  getActiveSessionById(
    sessionId: string | null,
  ): { user: UserDto; sessionId: string; expiresAt: string | null } | null {
    if (!sessionId) {
      return null;
    }
    const row = this.db.prepare(`${USER_SESSION_SELECT}WHERE s.id = ?`).get(sessionId) as
      SessionUserRow | undefined;
    const active = this.validateSessionRow(row);
    if (!active) {
      return null;
    }
    return {
      user: toUserDto(active),
      sessionId: active.session_id,
      expiresAt: active.session_expires_at,
    };
  }

  getActiveUserBySessionId(sessionId: string | null): UserDto | null {
    return this.getActiveSessionById(sessionId)?.user ?? null;
  }

  createInvite(input: {
    userId: string;
    workspaceId: unknown;
    role: unknown;
    expiresInHours: unknown;
    projectId?: unknown;
    projectRoleId?: unknown;
  }): CreateInviteResponse {
    if (typeof input.workspaceId !== "string" || input.workspaceId.length === 0) {
      throw new AuthError("invalid_input", 400);
    }
    const roleResult = validateInviteRole(input.role);
    if (!roleResult.ok) {
      throw new AuthError("invalid_input", 400);
    }
    const ttlResult = validateInviteTtlHours(input.expiresInHours);
    if (!ttlResult.ok) {
      throw new AuthError("invalid_input", 400);
    }
    const invitedRole: InviteRole = roleResult.value;
    const binding = validateInviteProjectBinding(input.projectId, input.projectRoleId, invitedRole);
    if (!binding.ok) {
      throw new AuthError("invalid_input", 400);
    }

    const manager = this.requireInviteManager(input.userId, input.workspaceId);
    if (manager.role === "admin" && invitedRole !== "member" && invitedRole !== "guest") {
      throw new AuthError("forbidden", 403);
    }
    const workspaceId = manager.workspaceId;
    let projectId: string | null = null;
    let projectName: string | null = null;
    let projectRoleId: string | null = null;
    let projectRoleName: string | null = null;
    let projectRolePreset: ProjectRolePreset | null = null;
    if (binding.value.projectId !== null) {
      const project = this.db
        .prepare("SELECT id, name FROM projects WHERE id = ? AND workspace_id = ?")
        .get(binding.value.projectId, workspaceId) as ProjectRow | undefined;
      if (!project) {
        throw new AuthError("invalid_input", 400);
      }
      projectId = project.id;
      projectName = project.name;
      if (binding.value.projectRoleId !== null) {
        const role = this.db
          .prepare(
            "SELECT id, name, preset FROM project_roles " +
              "WHERE id = ? AND project_id = ? AND workspace_id = ?",
          )
          .get(binding.value.projectRoleId, project.id, workspaceId) as ProjectRoleRow | undefined;
        if (!role) {
          throw new AuthError("invalid_input", 400);
        }
        projectRoleId = role.id;
        projectRoleName = role.name;
        projectRolePreset = role.preset as ProjectRolePreset | null;
      } else {
        const role = this.db
          .prepare(
            "SELECT id, name, preset FROM project_roles " +
              "WHERE project_id = ? AND workspace_id = ? " +
              "ORDER BY CASE WHEN builtin = 1 AND preset = ? THEN 0 " +
              "WHEN preset = 'viewer' THEN 1 WHEN preset = 'manager' THEN 2 ELSE 3 END, " +
              "created_at ASC, id ASC LIMIT 1",
          )
          .get(project.id, workspaceId, invitedRole === "guest" ? "viewer" : "member") as
          ProjectRoleRow | undefined;
        if (!role) {
          throw new AuthError("invalid_input", 400);
        }
        projectRoleId = role.id;
        projectRoleName = role.name;
        projectRolePreset = role.preset as ProjectRolePreset | null;
      }
    }
    const token = generateOpaqueToken();
    const id = randomUUID();
    const expiresAt = new Date(
      this.now().getTime() + ttlResult.value * 60 * 60 * 1000,
    ).toISOString();
    this.db
      .prepare(
        "INSERT INTO invites (id, workspace_id, token_hash, role, project_id, project_role_id, " +
          "expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        workspaceId,
        hashToken(token),
        invitedRole,
        projectId,
        projectRoleId,
        expiresAt,
        input.userId,
        this.nowIso(),
      );

    return {
      id,
      workspaceId,
      role: invitedRole,
      projectId,
      projectName,
      projectRoleId,
      projectRoleName,
      projectRolePreset,
      expiresAt,
      token,
      inviteUrl: `/invite/${token}`,
    };
  }

  listInvites(input: { userId: string; workspaceId: unknown }): WorkspaceInviteDto[] {
    const { workspaceId } = this.requireInviteManager(input.userId, input.workspaceId);
    const rows = this.db
      .prepare(
        `${INVITE_LIST_SELECT}WHERE i.workspace_id = ? ORDER BY i.created_at DESC, i.id DESC`,
      )
      .all(workspaceId) as unknown as InviteListRow[];
    return rows.map(toInviteDto);
  }

  revokeInvite(input: {
    userId: string;
    workspaceId: unknown;
    inviteId: unknown;
  }): WorkspaceInviteDto {
    const { workspaceId } = this.requireInviteManager(input.userId, input.workspaceId);
    if (typeof input.inviteId !== "string" || input.inviteId.length === 0) {
      throw new AuthError("invalid_input", 400);
    }
    const existing = this.getInviteRow(workspaceId, input.inviteId);
    if (!existing) {
      throw new AuthError("invite_not_found", 404);
    }
    if (existing.used_at !== null || existing.revoked_at !== null) {
      return toInviteDto(existing);
    }
    this.db
      .prepare(
        "UPDATE invites SET revoked_at = ? WHERE id = ? AND workspace_id = ? " +
          "AND revoked_at IS NULL AND used_at IS NULL",
      )
      .run(this.nowIso(), input.inviteId, workspaceId);
    const updated = this.getInviteRow(workspaceId, input.inviteId);
    if (!updated) {
      throw new AuthError("invite_not_found", 404);
    }
    return toInviteDto(updated);
  }

  private getInviteRow(workspaceId: string, inviteId: string): InviteListRow | undefined {
    return this.db
      .prepare(`${INVITE_LIST_SELECT}WHERE i.id = ? AND i.workspace_id = ?`)
      .get(inviteId, workspaceId) as unknown as InviteListRow | undefined;
  }

  private requireInviteManager(
    userId: string,
    workspaceId: unknown,
  ): { workspaceId: string; role: "owner" | "admin" } {
    if (typeof workspaceId !== "string" || workspaceId.length === 0) {
      throw new AuthError("invalid_input", 400);
    }
    const workspace = this.db
      .prepare("SELECT id, kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as { id: string; kind: string } | undefined;
    if (!workspace) {
      throw new AuthError("workspace_not_found", 404);
    }
    const membership = this.db
      .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .get(workspaceId, userId) as { role: WorkspaceRole } | undefined;
    if (!membership && workspace.kind !== "team") {
      throw new AuthError("workspace_not_found", 404);
    }
    const role = membership?.role;
    if (role !== "owner" && role !== "admin") {
      throw new AuthError("forbidden", 403);
    }
    if (workspace.kind !== "team") {
      throw new AuthError("workspace_not_team", 400);
    }
    return { workspaceId: workspace.id, role };
  }

  private validateInviteUsable(invite: InviteRow): void {
    if (invite.workspace_kind !== "team") {
      throw new AuthError("workspace_not_team", 400);
    }
    if (invite.revoked_at !== null) {
      throw new AuthError("invite_revoked", 410);
    }
    if (invite.used_at !== null) {
      throw new AuthError("invite_used", 410);
    }
    if (invite.expires_at <= this.nowIso()) {
      throw new AuthError("invite_expired", 410);
    }
  }

  previewInvite(input: { token: unknown }): InvitePreviewResponse {
    if (typeof input.token !== "string" || input.token.trim().length === 0) {
      throw new AuthError("invite_invalid", 404);
    }
    const tokenHash = hashToken(input.token.trim());
    const row = this.db
      .prepare(
        "SELECT i.id, i.workspace_id, i.role, i.expires_at, i.used_at, i.created_by, " +
          "i.revoked_at, i.project_id, i.project_role_id, w.kind AS workspace_kind, " +
          "w.name AS workspace_name, w.color AS workspace_color, w.icon AS workspace_icon, " +
          "p.name AS project_name, pr.name AS project_role_name, " +
          "pr.preset AS project_role_preset " +
          "FROM invites i JOIN workspaces w ON w.id = i.workspace_id " +
          "LEFT JOIN projects p ON p.id = i.project_id AND p.workspace_id = i.workspace_id " +
          "LEFT JOIN project_roles pr ON pr.id = i.project_role_id AND pr.project_id = i.project_id " +
          "WHERE i.token_hash = ?",
      )
      .get(tokenHash) as InvitePreviewRow | undefined;
    if (!row) {
      throw new AuthError("invite_invalid", 404);
    }
    this.validateInviteUsable(row);
    const hasProject = row.project_id !== null && row.project_name !== null;
    return {
      workspaceName: row.workspace_name,
      workspaceColor: row.workspace_color,
      workspaceIcon: row.workspace_icon,
      role: row.role,
      projectId: hasProject ? row.project_id : null,
      projectName: hasProject ? row.project_name : null,
      projectRoleId:
        hasProject && row.project_role_id !== null && row.project_role_name !== null
          ? row.project_role_id
          : null,
      projectRoleName: hasProject ? row.project_role_name : null,
      projectRolePreset:
        hasProject && row.project_role_preset !== null
          ? (row.project_role_preset as ProjectRolePreset)
          : null,
      expiresAt: row.expires_at,
    };
  }

  acceptInvite(input: { userId: string; token: unknown }): AcceptInviteResponse {
    if (typeof input.token !== "string" || input.token.trim().length === 0) {
      throw new AuthError("invite_invalid", 404);
    }
    const tokenHash = hashToken(input.token.trim());

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const invite = this.db.prepare(INVITE_ACCEPT_SELECT).get(tokenHash) as InviteRow | undefined;

      if (!invite) {
        throw new AuthError("invite_invalid", 404);
      }
      this.validateInviteUsable(invite);

      const nowIso = this.nowIso();
      const result = this.db
        .prepare(
          "UPDATE invites SET used_at = ?, used_by = ? " +
            "WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL",
        )
        .run(nowIso, input.userId, invite.id);
      if (Number(result.changes) !== 1) {
        throw new AuthError("invite_used", 410);
      }

      this.db
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, user_id) DO NOTHING",
        )
        .run(invite.workspace_id, input.userId, invite.role, nowIso);

      const membership = this.db
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(invite.workspace_id, input.userId) as { role: WorkspaceRole };

      let projectBinding: { projectId: string; projectRoleId: string } | null = null;
      if (invite.project_id !== null) {
        const project = this.db
          .prepare("SELECT id FROM projects WHERE id = ? AND workspace_id = ?")
          .get(invite.project_id, invite.workspace_id) as { id: string } | undefined;
        if (project) {
          let roleId: string | null = null;
          if (invite.project_role_id !== null) {
            const role = this.db
              .prepare(
                "SELECT id FROM project_roles WHERE id = ? AND project_id = ? AND workspace_id = ?",
              )
              .get(invite.project_role_id, project.id, invite.workspace_id) as IdRow | undefined;
            roleId = role?.id ?? null;
          }
          if (roleId === null) {
            const fallback = this.db
              .prepare(
                "SELECT id FROM project_roles WHERE project_id = ? AND workspace_id = ? " +
                  "ORDER BY CASE WHEN builtin = 1 AND preset = ? THEN 0 " +
                  "WHEN preset = 'viewer' THEN 1 WHEN preset = 'manager' THEN 2 ELSE 3 END, " +
                  "created_at ASC, id ASC LIMIT 1",
              )
              .get(
                project.id,
                invite.workspace_id,
                membership.role === "guest" ? "viewer" : "member",
              ) as { id: string } | undefined;
            roleId = fallback?.id ?? null;
          }
          if (roleId !== null) {
            if (membership.role === "member" || membership.role === "guest") {
              const existing = this.db
                .prepare("SELECT id FROM project_members WHERE project_id = ? AND user_id = ?")
                .get(project.id, input.userId);
              if (!existing) {
                this.db
                  .prepare(
                    "INSERT INTO project_members (id, workspace_id, project_id, user_id, " +
                      "group_id, role_id, created_at, updated_at) " +
                      "VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
                  )
                  .run(
                    randomUUID(),
                    invite.workspace_id,
                    project.id,
                    input.userId,
                    roleId,
                    nowIso,
                    nowIso,
                  );
              }
            }
            projectBinding = { projectId: project.id, projectRoleId: roleId };
          }
        }
      }

      this.db.exec("COMMIT");
      if (projectBinding) {
        return {
          workspaceId: invite.workspace_id,
          role: membership.role,
          projectId: projectBinding.projectId,
          projectRoleId: projectBinding.projectRoleId,
        };
      }
      return { workspaceId: invite.workspace_id, role: membership.role };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
