import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  PASSWORD_MAX_LENGTH,
  validateDisplayName,
  validateEmail,
  validateInviteRole,
  validateInviteTtlHours,
  validatePassword,
  type AcceptInviteResponse,
  type CreateInviteResponse,
  type InviteRole,
  type UserDto,
  type WorkspaceInviteDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { HttpError } from "../errors";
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
  readonly entitlements?: import("../entitlements/service").EntitlementsService;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  state: string;
  created_at: string;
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
}

interface InviteListRow {
  id: string;
  workspace_id: string;
  role: WorkspaceRole;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
}

const toUserDto = (row: UserRow): UserDto => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  createdAt: row.created_at,
});

const toInviteDto = (row: InviteListRow): WorkspaceInviteDto => ({
  id: row.id,
  workspaceId: row.workspace_id,
  role: row.role,
  createdBy: row.created_by,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  usedAt: row.used_at,
  usedBy: row.used_by,
  revokedAt: row.revoked_at,
});

const isUniqueConstraintError = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed/i.test(error.message);

export class AuthService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly revoker?: SyncAccessRevoker;
  private readonly entitlements?: import("../entitlements/service").EntitlementsService;

  constructor({ db, now, revoker, entitlements }: AuthServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.revoker = revoker;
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
            "VALUES (?, 'Personal', NULL, NULL, 'personal', ?, ?)",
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
      user: { id, email: email.value, displayName: displayName.value, createdAt },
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

    const row = this.db
      .prepare(
        "SELECT id, email, display_name, password_hash, state, created_at FROM users WHERE email = ?",
      )
      .get(email.value) as UserRow | undefined;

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
      .prepare(
        "SELECT u.id, u.email, u.display_name, u.password_hash, u.state, u.created_at, " +
          "s.id AS session_id, s.expires_at AS session_expires_at " +
          "FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
      )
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
    const row = this.db
      .prepare(
        "SELECT u.id, u.email, u.display_name, u.password_hash, u.state, u.created_at, " +
          "s.id AS session_id, s.expires_at AS session_expires_at " +
          "FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?",
      )
      .get(sessionId) as SessionUserRow | undefined;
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

    const manager = this.requireInviteManager(input.userId, input.workspaceId);
    const invitedRole: InviteRole = roleResult.value;
    if (manager.role === "admin" && invitedRole !== "member") {
      throw new AuthError("forbidden", 403);
    }
    const workspaceId = manager.workspaceId;
    const token = generateOpaqueToken();
    const id = randomUUID();
    const expiresAt = new Date(
      this.now().getTime() + ttlResult.value * 60 * 60 * 1000,
    ).toISOString();
    this.db
      .prepare(
        "INSERT INTO invites (id, workspace_id, token_hash, role, expires_at, created_by, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, workspaceId, hashToken(token), invitedRole, expiresAt, input.userId, this.nowIso());

    return {
      id,
      workspaceId,
      role: invitedRole,
      expiresAt,
      token,
      inviteUrl: `/invite/${token}`,
    };
  }

  listInvites(input: { userId: string; workspaceId: unknown }): WorkspaceInviteDto[] {
    const { workspaceId } = this.requireInviteManager(input.userId, input.workspaceId);
    const rows = this.db
      .prepare(
        "SELECT id, workspace_id, role, expires_at, used_at, used_by, created_by, created_at, " +
          "revoked_at FROM invites WHERE workspace_id = ? " +
          "ORDER BY created_at DESC, id DESC",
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
    if (existing.revoked_at !== null) {
      return toInviteDto(existing);
    }
    this.db
      .prepare(
        "UPDATE invites SET revoked_at = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL",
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
      .prepare(
        "SELECT id, workspace_id, role, expires_at, used_at, used_by, created_by, created_at, " +
          "revoked_at FROM invites WHERE id = ? AND workspace_id = ?",
      )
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
    const role = membership?.role;
    if (role !== "owner" && role !== "admin") {
      throw new AuthError("forbidden", 403);
    }
    if (workspace.kind !== "team") {
      throw new AuthError("workspace_not_team", 400);
    }
    return { workspaceId: workspace.id, role };
  }

  acceptInvite(input: { userId: string; token: unknown }): AcceptInviteResponse {
    if (typeof input.token !== "string" || input.token.trim().length === 0) {
      throw new AuthError("invite_invalid", 404);
    }
    const tokenHash = hashToken(input.token.trim());

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const invite = this.db
        .prepare(
          "SELECT i.id, i.workspace_id, i.role, i.expires_at, i.used_at, i.created_by, " +
            "i.revoked_at, w.kind AS workspace_kind " +
            "FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE i.token_hash = ?",
        )
        .get(tokenHash) as InviteRow | undefined;

      if (!invite) {
        throw new AuthError("invite_invalid", 404);
      }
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

      const result = this.db
        .prepare(
          "UPDATE invites SET used_at = ?, used_by = ? " +
            "WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL",
        )
        .run(this.nowIso(), input.userId, invite.id);
      if (Number(result.changes) !== 1) {
        throw new AuthError("invite_used", 410);
      }

      this.db
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) " +
            "VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, user_id) DO NOTHING",
        )
        .run(invite.workspace_id, input.userId, invite.role, this.nowIso());

      const membership = this.db
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(invite.workspace_id, input.userId) as { role: WorkspaceRole };

      this.db.exec("COMMIT");
      return { workspaceId: invite.workspace_id, role: membership.role };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
