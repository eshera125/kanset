import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  NOTIFICATION_BODY_MAX_LENGTH,
  NOTIFICATION_DUE_REMINDER_BEFORE_DEFAULT_MINUTES,
  NOTIFICATION_TITLE_MAX_LENGTH,
  validateNotificationEditRequest,
  validateNotificationListQuery,
  validateNotificationPreferencesUpdate,
  type NotificationDto,
  type NotificationEditRequest,
  type NotificationEmailStatus,
  type NotificationKind,
  type NotificationListQuery,
  type NotificationListResponse,
  type NotificationPreferencesDto,
  type NotificationPreferencesUpdate,
  type NotificationReadAllResponse,
  type NotificationResponse,
  type ValidationResult,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { resolveProjectPermissions } from "../projects/permissions";
import { sanitizeMailError, sanitizeSubject, type Mailer } from "./mailer";

export type NotificationErrorCode =
  "invalid_input" | "notification_not_found" | "service_unavailable";

export class NotificationError extends HttpError {
  readonly code: NotificationErrorCode;

  constructor(code: NotificationErrorCode, status: number) {
    super(code, status);
    this.name = "NotificationError";
    this.code = code;
  }
}

export interface NotificationServiceOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly mailer?: Mailer;
}

export interface NotificationSweepResult {
  readonly checked: number;
  readonly created: number;
}

export interface NotifyTaskAssignmentInput {
  readonly taskId: string;
  readonly actorId: string | null;
  readonly recipientUserIds: readonly string[];
  readonly occurrence: string;
}

export interface NotifyCommentCreatedInput {
  readonly taskId: string;
  readonly commentId: string;
  readonly authorId: string;
  readonly mentions: readonly string[];
  readonly body: string;
}

interface PreferencesRow {
  user_id: string;
  in_app_assignment: number;
  email_assignment: number;
  in_app_mention: number;
  email_mention: number;
  in_app_comment: number;
  email_comment: number;
  in_app_due_reminder: number;
  email_due_reminder: number;
  due_reminder_before_minutes: number;
  updated_at: string;
}

interface NotificationRow {
  id: string;
  user_id: string;
  workspace_id: string | null;
  project_id: string | null;
  task_id: string | null;
  comment_id: string | null;
  actor_id: string | null;
  kind: string;
  title: string;
  body: string;
  data: string;
  in_app: number;
  dedupe_key: string;
  read_at: string | null;
  email_status: string | null;
  email_sent_at: string | null;
  email_error: string | null;
  created_at: string;
}

interface TaskNotificationRow {
  id: string;
  workspace_id: string;
  project_id: string;
  human_id: string;
  title: string;
  created_by: string;
  responsible_user_id: string | null;
  project_name: string;
}

interface DueTaskRow {
  id: string;
  workspace_id: string;
  project_id: string;
  human_id: string;
  title: string;
  due_date: string | null;
  due_time: string | null;
  responsible_user_id: string | null;
  due_email_origin: string;
  due_email_origin_known: number;
  responsible_origin: string;
  responsible_origin_known: number;
  project_name: string;
}

interface WorkspaceKindRow {
  kind: string;
}

interface UserContactRow {
  id: string;
  email: string;
  display_name: string;
  state: string;
}

interface CreateNotificationInput {
  readonly userId: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly taskId: string | null;
  readonly commentId: string | null;
  readonly actorId: string | null;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body: string;
  readonly data: Record<string, unknown>;
  readonly dedupeKey: string;
  readonly inApp: boolean;
  readonly email: boolean;
}

const PREFERENCES_SELECT =
  "SELECT user_id, in_app_assignment, email_assignment, in_app_mention, email_mention, " +
  "in_app_comment, email_comment, in_app_due_reminder, email_due_reminder, " +
  "due_reminder_before_minutes, updated_at FROM notification_preferences WHERE user_id = ?";

const NOTIFICATION_SELECT =
  "SELECT id, user_id, workspace_id, project_id, task_id, comment_id, actor_id, kind, title, " +
  "body, data, in_app, dedupe_key, read_at, email_status, email_sent_at, email_error, " +
  "created_at FROM notifications ";

const TASK_NOTIFICATION_SELECT =
  "SELECT t.id, t.workspace_id, t.project_id, t.human_id, t.title, t.created_by, " +
  "t.responsible_user_id, p.name AS project_name FROM tasks t " +
  "JOIN projects p ON p.id = t.project_id WHERE t.id = ?";

const invalidInput: () => never = () => {
  throw new NotificationError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const truncate = (value: string, maxLength: number): string =>
  value.length > maxLength ? value.slice(0, maxLength) : value;

const parseData = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
};

const uniqueStrings = (values: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }
  return result;
};

const TIME_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const ISO_DUE_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};

interface DueTimeParts {
  hour: number;
  minute: number;
  second: number;
}

const parseDueDateTime = (dueTime: string | null): DueTimeParts | null => {
  if (dueTime === null || dueTime.trim().length === 0) {
    return null;
  }
  const match = TIME_PATTERN.exec(dueTime.trim());
  if (!match) {
    return null;
  }
  return {
    hour: Number(match[1]),
    minute: Number(match[2]),
    second: Number(match[3] ?? "0"),
  };
};

export const resolveTaskDueInstant = (dueDate: string, dueTime: string | null): Date | null => {
  const trimmedDate = dueDate.trim();
  if (trimmedDate.includes("T")) {
    const isoMatch = ISO_DUE_DATE_TIME_PATTERN.exec(trimmedDate);
    if (!isoMatch) {
      return null;
    }
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    const parsed = new Date(trimmedDate);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmedDate);
  if (!dateMatch) {
    return null;
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }
  const dayStart = new Date(Date.UTC(year, month - 1, day));
  if (dueTime === null || dueTime.trim().length === 0) {
    return dayStart;
  }
  const parsedTime = parseDueDateTime(dueTime);
  if (!parsedTime) {
    return null;
  }
  return new Date(
    Date.UTC(year, month - 1, day, parsedTime.hour, parsedTime.minute, parsedTime.second),
  );
};

export class NotificationService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly mailer: Mailer | null;
  private flushScheduled = false;
  private savepointCounter = 0;

  constructor({ db, now, mailer }: NotificationServiceOptions) {
    this.db = db;
    this.now = now ?? (() => new Date());
    this.mailer = mailer ?? null;
    this.recoverInterruptedSends();
    if (this.mailer?.enabled === true) {
      this.scheduleFlush();
    }
  }

  private recoverInterruptedSends(): void {
    this.db
      .prepare("UPDATE notifications SET email_status = 'pending' WHERE email_status = 'sending'")
      .run();
  }

  private nowIso(at?: Date): string {
    return (at ?? this.now()).toISOString();
  }

  private withSavepoint<T>(action: () => T): T {
    this.savepointCounter += 1;
    const name = `notification_op_${this.savepointCounter}`;
    this.db.exec(`SAVEPOINT ${name}`);
    try {
      const result = action();
      this.db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      try {
        this.db.exec(`ROLLBACK TO ${name}`);
        this.db.exec(`RELEASE ${name}`);
      } catch {
        // rollback is best-effort
      }
      throw error;
    }
  }

  private loadPreferencesRow(userId: string): PreferencesRow | undefined {
    return this.db.prepare(PREFERENCES_SELECT).get(userId) as unknown as PreferencesRow | undefined;
  }

  private defaultPreferences(userId: string): NotificationPreferencesDto {
    return {
      userId,
      inAppAssignment: false,
      emailAssignment: false,
      inAppMention: false,
      emailMention: false,
      inAppComment: false,
      emailComment: false,
      inAppDueReminder: false,
      emailDueReminder: false,
      dueReminderBeforeMinutes: NOTIFICATION_DUE_REMINDER_BEFORE_DEFAULT_MINUTES,
      updatedAt: null,
    };
  }

  private toPreferencesDto(
    userId: string,
    row: PreferencesRow | undefined,
  ): NotificationPreferencesDto {
    if (!row) {
      return this.defaultPreferences(userId);
    }
    return {
      userId,
      inAppAssignment: Number(row.in_app_assignment) === 1,
      emailAssignment: Number(row.email_assignment) === 1,
      inAppMention: Number(row.in_app_mention) === 1,
      emailMention: Number(row.email_mention) === 1,
      inAppComment: Number(row.in_app_comment) === 1,
      emailComment: Number(row.email_comment) === 1,
      inAppDueReminder: Number(row.in_app_due_reminder) === 1,
      emailDueReminder: Number(row.email_due_reminder) === 1,
      dueReminderBeforeMinutes: Number(row.due_reminder_before_minutes),
      updatedAt: row.updated_at,
    };
  }

  private toNotificationDto(row: NotificationRow): NotificationDto {
    return {
      id: row.id,
      kind: row.kind as NotificationKind,
      title: row.title,
      body: row.body,
      data: parseData(row.data),
      readAt: row.read_at,
      createdAt: row.created_at,
      emailStatus: (row.email_status as NotificationEmailStatus | null) ?? null,
    };
  }

  getPreferences(userId: string): NotificationPreferencesDto {
    return this.toPreferencesDto(userId, this.loadPreferencesRow(userId));
  }

  private savePreferences(
    userId: string,
    update: NotificationPreferencesUpdate,
    base: NotificationPreferencesDto,
  ): NotificationPreferencesDto {
    const current: NotificationPreferencesDto = {
      ...base,
      inAppAssignment: update.inAppAssignment ?? base.inAppAssignment,
      emailAssignment: update.emailAssignment ?? base.emailAssignment,
      inAppMention: update.inAppMention ?? base.inAppMention,
      emailMention: update.emailMention ?? base.emailMention,
      inAppComment: update.inAppComment ?? base.inAppComment,
      emailComment: update.emailComment ?? base.emailComment,
      inAppDueReminder: update.inAppDueReminder ?? base.inAppDueReminder,
      emailDueReminder: update.emailDueReminder ?? base.emailDueReminder,
      dueReminderBeforeMinutes: update.dueReminderBeforeMinutes ?? base.dueReminderBeforeMinutes,
    };
    const updatedAt = this.nowIso();
    this.db
      .prepare(
        "INSERT INTO notification_preferences (user_id, in_app_assignment, email_assignment, " +
          "in_app_mention, email_mention, in_app_comment, email_comment, in_app_due_reminder, " +
          "email_due_reminder, due_reminder_before_minutes, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(user_id) DO UPDATE SET " +
          "in_app_assignment = excluded.in_app_assignment, " +
          "email_assignment = excluded.email_assignment, " +
          "in_app_mention = excluded.in_app_mention, " +
          "email_mention = excluded.email_mention, " +
          "in_app_comment = excluded.in_app_comment, " +
          "email_comment = excluded.email_comment, " +
          "in_app_due_reminder = excluded.in_app_due_reminder, " +
          "email_due_reminder = excluded.email_due_reminder, " +
          "due_reminder_before_minutes = excluded.due_reminder_before_minutes, " +
          "updated_at = excluded.updated_at",
      )
      .run(
        userId,
        current.inAppAssignment ? 1 : 0,
        current.emailAssignment ? 1 : 0,
        current.inAppMention ? 1 : 0,
        current.emailMention ? 1 : 0,
        current.inAppComment ? 1 : 0,
        current.emailComment ? 1 : 0,
        current.inAppDueReminder ? 1 : 0,
        current.emailDueReminder ? 1 : 0,
        current.dueReminderBeforeMinutes,
        updatedAt,
      );
    return { ...current, updatedAt };
  }

  patchPreferences(userId: string, input: Record<string, unknown>): NotificationPreferencesDto {
    const update = unwrap(validateNotificationPreferencesUpdate(input));
    const base = this.toPreferencesDto(userId, this.loadPreferencesRow(userId));
    return this.savePreferences(userId, update, base);
  }

  putPreferences(userId: string, input: Record<string, unknown>): NotificationPreferencesDto {
    const update = unwrap(validateNotificationPreferencesUpdate(input));
    const base = this.defaultPreferences(userId);
    return this.savePreferences(userId, update, base);
  }

  listNotifications(userId: string, query: NotificationListQuery = {}): NotificationListResponse {
    const parsed = unwrap(validateNotificationListQuery(query));
    const where = parsed.unreadOnly
      ? "user_id = ? AND in_app = 1 AND read_at IS NULL"
      : "user_id = ? AND in_app = 1";
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM notifications WHERE ${where}`)
      .get(userId) as unknown as { count: number };
    const unreadRow = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM notifications " +
          "WHERE user_id = ? AND in_app = 1 AND read_at IS NULL",
      )
      .get(userId) as unknown as { count: number };
    const rows = this.db
      .prepare(
        `${NOTIFICATION_SELECT}WHERE ${where} ` +
          "ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
      )
      .all(userId, parsed.limit, parsed.offset) as unknown as NotificationRow[];
    return {
      notifications: rows.map((row) => this.toNotificationDto(row)),
      total: Number(totalRow.count),
      unreadCount: Number(unreadRow.count),
    };
  }

  updateNotification(
    userId: string,
    notificationId: string,
    input: Record<string, unknown>,
  ): NotificationResponse {
    const edit: NotificationEditRequest = unwrap(validateNotificationEditRequest(input));
    const row = this.db
      .prepare(`${NOTIFICATION_SELECT}WHERE id = ? AND user_id = ? AND in_app = 1`)
      .get(notificationId, userId) as unknown as NotificationRow | undefined;
    if (!row) {
      throw new NotificationError("notification_not_found", 404);
    }
    const readAt = edit.read ? (row.read_at ?? this.nowIso()) : null;
    this.db
      .prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?")
      .run(readAt, notificationId, userId);
    const updated = this.db
      .prepare(`${NOTIFICATION_SELECT}WHERE id = ? AND user_id = ?`)
      .get(notificationId, userId) as unknown as NotificationRow;
    return { notification: this.toNotificationDto(updated) };
  }

  markAllRead(userId: string): NotificationReadAllResponse {
    this.db
      .prepare(
        "UPDATE notifications SET read_at = ? " +
          "WHERE user_id = ? AND in_app = 1 AND read_at IS NULL",
      )
      .run(this.nowIso(), userId);
    return { ok: true, unreadCount: 0 };
  }

  private isWorkspaceMember(workspaceId: string, userId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .get(workspaceId, userId);
    return Boolean(row);
  }

  private taskIsAssigned(
    taskId: string,
    responsibleUserId: string | null,
    userId: string,
  ): boolean {
    if (responsibleUserId === userId) {
      return true;
    }
    const row = this.db
      .prepare("SELECT 1 AS ok FROM task_assignees WHERE task_id = ? AND user_id = ?")
      .get(taskId, userId);
    return Boolean(row);
  }

  private canViewTask(projectId: string, taskId: string, userId: string): boolean {
    const task = this.db
      .prepare("SELECT responsible_user_id FROM tasks WHERE id = ? AND project_id = ?")
      .get(taskId, projectId) as unknown as { responsible_user_id: string | null } | undefined;
    if (!task) {
      return false;
    }
    const permissions = resolveProjectPermissions({
      db: this.db,
      projectId,
      userId,
    });
    if (!permissions) {
      return false;
    }
    return permissions.can(
      "view_project",
      this.taskIsAssigned(taskId, task.responsible_user_id, userId),
    );
  }

  private hasNotificationByDedupeKey(dedupeKey: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM notifications WHERE dedupe_key = ?")
      .get(dedupeKey);
    return Boolean(row);
  }

  private loadWorkspaceKind(workspaceId: string): string | undefined {
    const row = this.db
      .prepare("SELECT kind FROM workspaces WHERE id = ?")
      .get(workspaceId) as unknown as WorkspaceKindRow | undefined;
    return row?.kind;
  }

  private loadActiveUser(userId: string): UserContactRow | undefined {
    return this.db
      .prepare("SELECT id, email, display_name, state FROM users WHERE id = ?")
      .get(userId) as unknown as UserContactRow | undefined;
  }

  private createNotification(input: CreateNotificationInput): boolean {
    if (!input.inApp && !input.email) {
      return false;
    }
    if (this.loadWorkspaceKind(input.workspaceId) !== "team") {
      return false;
    }
    if (!this.isWorkspaceMember(input.workspaceId, input.userId)) {
      return false;
    }
    if (input.projectId !== null && input.taskId !== null) {
      if (!this.canViewTask(input.projectId, input.taskId, input.userId)) {
        return false;
      }
    }
    const user = this.loadActiveUser(input.userId);
    if (!user || user.state !== "active") {
      return false;
    }
    const mailerEnabled = this.mailer?.enabled === true;
    if (!input.inApp && !(input.email && mailerEnabled)) {
      return false;
    }
    const emailStatus: NotificationEmailStatus | null = input.email
      ? mailerEnabled
        ? "pending"
        : "skipped"
      : null;
    const title = truncate(input.title.trim(), NOTIFICATION_TITLE_MAX_LENGTH) || "Notification";
    const body = truncate(input.body.trim(), NOTIFICATION_BODY_MAX_LENGTH);
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO notifications " +
          "(id, user_id, workspace_id, project_id, task_id, comment_id, actor_id, kind, title, " +
          "body, data, in_app, dedupe_key, read_at, email_status, email_sent_at, email_error, " +
          "created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?)",
      )
      .run(
        randomUUID(),
        input.userId,
        input.workspaceId,
        input.projectId,
        input.taskId,
        input.commentId,
        input.actorId,
        input.kind,
        title,
        body,
        JSON.stringify(input.data),
        input.inApp ? 1 : 0,
        input.dedupeKey,
        emailStatus,
        this.nowIso(),
      );
    if (Number(result.changes) === 0) {
      return false;
    }
    if (emailStatus === "pending") {
      this.scheduleFlush();
    }
    return true;
  }

  private scheduleFlush(): void {
    if (!this.mailer?.enabled || this.flushScheduled) {
      return;
    }
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      if (this.db.isTransaction) {
        this.scheduleFlushAfterTransaction();
        return;
      }
      this.triggerFlush();
    });
  }

  private scheduleFlushAfterTransaction(): void {
    if (!this.mailer?.enabled || this.flushScheduled) {
      return;
    }
    this.flushScheduled = true;
    const timer = setImmediate(() => {
      this.flushScheduled = false;
      if (this.db.isTransaction) {
        this.scheduleFlushAfterTransaction();
        return;
      }
      this.triggerFlush();
    });
    timer.unref?.();
  }

  private triggerFlush(): void {
    void this.flushPendingEmails().catch(() => {
      // email delivery is best-effort and never breaks the main action
    });
  }

  private isEmailEnabledForKind(prefs: PreferencesRow | undefined, kind: string): boolean {
    if (!prefs) {
      return false;
    }
    switch (kind) {
      case "assignment":
        return Number(prefs.email_assignment) === 1;
      case "mention":
        return Number(prefs.email_mention) === 1;
      case "comment":
        return Number(prefs.email_comment) === 1;
      case "due_reminder":
        return Number(prefs.email_due_reminder) === 1;
      default:
        return false;
    }
  }

  private canSendNotificationEmail(row: NotificationRow): boolean {
    if (!this.isEmailEnabledForKind(this.loadPreferencesRow(row.user_id), row.kind)) {
      return false;
    }
    if (row.task_id === null) {
      return false;
    }
    const currentTask = this.db
      .prepare("SELECT workspace_id, project_id FROM tasks WHERE id = ?")
      .get(row.task_id) as unknown as { workspace_id: string; project_id: string } | undefined;
    if (!currentTask) {
      return false;
    }
    if (this.loadWorkspaceKind(currentTask.workspace_id) !== "team") {
      return false;
    }
    if (!this.isWorkspaceMember(currentTask.workspace_id, row.user_id)) {
      return false;
    }
    return this.canViewTask(currentTask.project_id, row.task_id, row.user_id);
  }

  async flushPendingEmails(): Promise<number> {
    if (this.db.isTransaction) {
      this.scheduleFlush();
      return 0;
    }
    const rows = this.db
      .prepare(
        `${NOTIFICATION_SELECT}WHERE email_status = 'pending' ORDER BY created_at ASC, id ASC`,
      )
      .all() as unknown as NotificationRow[];
    let sent = 0;
    for (const row of rows) {
      const mailer = this.mailer;
      if (!mailer || !mailer.enabled) {
        this.db
          .prepare(
            "UPDATE notifications SET email_status = 'skipped' " +
              "WHERE id = ? AND email_status = 'pending'",
          )
          .run(row.id);
        continue;
      }
      const claim = this.db
        .prepare(
          "UPDATE notifications SET email_status = 'sending' " +
            "WHERE id = ? AND email_status = 'pending'",
        )
        .run(row.id);
      if (Number(claim.changes) !== 1) {
        continue;
      }
      const recipient = this.loadActiveUser(row.user_id);
      if (!recipient || recipient.state !== "active" || recipient.email.trim().length === 0) {
        this.db
          .prepare("UPDATE notifications SET email_status = 'failed', email_error = ? WHERE id = ?")
          .run("recipient_missing", row.id);
        continue;
      }
      if (!this.canSendNotificationEmail(row)) {
        this.db
          .prepare(
            "UPDATE notifications SET email_status = 'skipped', email_error = NULL WHERE id = ?",
          )
          .run(row.id);
        continue;
      }
      try {
        await mailer.send({
          to: recipient.email,
          subject: sanitizeSubject(`[KanSet] ${row.title}`),
          text:
            `${row.body}\n\n--\n` +
            "KanSet notifications. You can change notification settings in KanSet.",
        });
        this.db
          .prepare(
            "UPDATE notifications SET email_status = 'sent', email_sent_at = ?, " +
              "email_error = NULL WHERE id = ?",
          )
          .run(this.nowIso(), row.id);
        sent += 1;
      } catch (error) {
        const safe = sanitizeMailError(error) || "smtp_send_failed";
        this.db
          .prepare("UPDATE notifications SET email_status = 'failed', email_error = ? WHERE id = ?")
          .run(safe, row.id);
      }
    }
    return sent;
  }

  notifyTaskAssignment(input: NotifyTaskAssignmentInput): number {
    const task = this.db.prepare(TASK_NOTIFICATION_SELECT).get(input.taskId) as unknown as
      TaskNotificationRow | undefined;
    if (!task) {
      return 0;
    }
    const recipients = uniqueStrings(input.recipientUserIds);
    let created = 0;
    for (const userId of recipients) {
      if (userId === input.actorId) {
        continue;
      }
      const prefs = this.loadPreferencesRow(userId);
      const inApp = Number(prefs?.in_app_assignment ?? 0) === 1;
      const email = Number(prefs?.email_assignment ?? 0) === 1;
      if (!inApp && !email) {
        continue;
      }
      const inserted = this.createNotification({
        userId,
        workspaceId: task.workspace_id,
        projectId: task.project_id,
        taskId: task.id,
        commentId: null,
        actorId: input.actorId,
        kind: "assignment",
        title: `You were assigned to ${task.human_id}: ${task.title}`,
        body:
          `You were assigned to task ${task.human_id} "${task.title}" ` +
          `in project ${task.project_name}.`,
        data: {
          taskId: task.id,
          projectId: task.project_id,
          workspaceId: task.workspace_id,
          humanId: task.human_id,
        },
        dedupeKey: `assignment:${task.id}:${userId}:${input.occurrence}`,
        inApp,
        email,
      });
      if (inserted) {
        created += 1;
      }
    }
    return created;
  }

  notifyCommentCreated(input: NotifyCommentCreatedInput): number {
    const task = this.db.prepare(TASK_NOTIFICATION_SELECT).get(input.taskId) as unknown as
      TaskNotificationRow | undefined;
    if (!task) {
      return 0;
    }
    const author = this.loadActiveUser(input.authorId);
    const authorName = author?.display_name ?? "Someone";
    const bodyText = input.body.trim();
    let created = 0;
    const notifiedByMention = new Set<string>();
    for (const userId of uniqueStrings(input.mentions)) {
      if (userId === input.authorId) {
        continue;
      }
      const mentionDedupeKey = `mention:${input.commentId}:${userId}`;
      if (this.hasNotificationByDedupeKey(mentionDedupeKey)) {
        notifiedByMention.add(userId);
        continue;
      }
      const user = this.loadActiveUser(userId);
      if (!user || user.state !== "active") {
        continue;
      }
      if (!this.canViewTask(task.project_id, task.id, userId)) {
        continue;
      }
      const prefs = this.loadPreferencesRow(userId);
      const inApp = Number(prefs?.in_app_mention ?? 0) === 1;
      const email = Number(prefs?.email_mention ?? 0) === 1;
      if (!inApp && !email) {
        continue;
      }
      const inserted = this.createNotification({
        userId,
        workspaceId: task.workspace_id,
        projectId: task.project_id,
        taskId: task.id,
        commentId: input.commentId,
        actorId: input.authorId,
        kind: "mention",
        title: `You were mentioned in ${task.human_id}: ${task.title}`,
        body: `${authorName} mentioned you in ${task.human_id}: ${bodyText}`,
        data: {
          taskId: task.id,
          commentId: input.commentId,
          projectId: task.project_id,
          workspaceId: task.workspace_id,
          humanId: task.human_id,
        },
        dedupeKey: mentionDedupeKey,
        inApp,
        email,
      });
      if (inserted) {
        notifiedByMention.add(userId);
        created += 1;
      }
    }
    const assigneeRows = this.db
      .prepare("SELECT user_id FROM task_assignees WHERE task_id = ? ORDER BY user_id ASC")
      .all(task.id) as unknown as { user_id: string }[];
    const commentRecipients = new Set<string>(assigneeRows.map((row) => row.user_id));
    if (task.responsible_user_id !== null) {
      commentRecipients.add(task.responsible_user_id);
    }
    commentRecipients.add(task.created_by);
    for (const userId of commentRecipients) {
      if (
        userId === input.authorId ||
        notifiedByMention.has(userId) ||
        this.hasNotificationByDedupeKey(`mention:${input.commentId}:${userId}`)
      ) {
        continue;
      }
      const prefs = this.loadPreferencesRow(userId);
      const inApp = Number(prefs?.in_app_comment ?? 0) === 1;
      const email = Number(prefs?.email_comment ?? 0) === 1;
      if (!inApp && !email) {
        continue;
      }
      const inserted = this.createNotification({
        userId,
        workspaceId: task.workspace_id,
        projectId: task.project_id,
        taskId: task.id,
        commentId: input.commentId,
        actorId: input.authorId,
        kind: "comment",
        title: `New comment on ${task.human_id}: ${task.title}`,
        body: `${authorName} commented on ${task.human_id}: ${bodyText}`,
        data: {
          taskId: task.id,
          commentId: input.commentId,
          projectId: task.project_id,
          workspaceId: task.workspace_id,
          humanId: task.human_id,
        },
        dedupeKey: `comment:${input.commentId}:${userId}`,
        inApp,
        email,
      });
      if (inserted) {
        created += 1;
      }
    }
    return created;
  }

  runScheduledNotifications(at?: Date): NotificationSweepResult {
    const now = at ?? this.now();
    if (Number.isNaN(now.getTime())) {
      return { checked: 0, created: 0 };
    }
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    return this.withSavepoint(() => {
      const tasks = this.db
        .prepare(
          "SELECT t.id, t.workspace_id, t.project_id, t.human_id, t.title, t.due_date, " +
            "t.due_time, t.responsible_user_id, t.due_email_origin, t.due_email_origin_known, " +
            "t.responsible_origin, t.responsible_origin_known, p.name AS project_name " +
            "FROM tasks t " +
            "JOIN projects p ON p.id = t.project_id " +
            "JOIN workspaces w ON w.id = p.workspace_id " +
            "WHERE w.kind = 'team' AND p.archived_at IS NULL AND t.archived_at IS NULL " +
            "AND t.completed_at IS NULL AND t.due_date IS NOT NULL",
        )
        .all() as unknown as DueTaskRow[];
      let checked = 0;
      let created = 0;
      for (const task of tasks) {
        if (task.due_date === null) {
          continue;
        }
        const dueAt = resolveTaskDueInstant(task.due_date, task.due_time);
        if (!dueAt) {
          continue;
        }
        const dueMs = dueAt.getTime();
        const dueOccurrence = dueAt.toISOString();
        checked += 1;
        const recipients = new Set<string>();
        const userOriginatedRecipients = new Set<string>();
        const assigneeRows = this.db
          .prepare(
            "SELECT user_id, origin, origin_known FROM task_assignees " +
              "WHERE task_id = ? ORDER BY user_id ASC",
          )
          .all(task.id) as unknown as { user_id: string; origin: string; origin_known: number }[];
        for (const row of assigneeRows) {
          recipients.add(row.user_id);
          if (row.origin === "user" && Number(row.origin_known) === 1) {
            userOriginatedRecipients.add(row.user_id);
          }
        }
        if (task.responsible_user_id !== null) {
          recipients.add(task.responsible_user_id);
          if (task.responsible_origin === "user" && Number(task.responsible_origin_known) === 1) {
            userOriginatedRecipients.add(task.responsible_user_id);
          }
        }
        const scheduleAllowsEmail =
          task.due_email_origin === "user" && Number(task.due_email_origin_known) === 1;
        for (const userId of recipients) {
          const prefs = this.loadPreferencesRow(userId);
          if (!prefs) {
            continue;
          }
          const inApp = Number(prefs.in_app_due_reminder) === 1;
          const email =
            Number(prefs.email_due_reminder) === 1 &&
            scheduleAllowsEmail &&
            userOriginatedRecipients.has(userId);
          if (!inApp && !email) {
            continue;
          }
          const beforeMinutes = Number(prefs.due_reminder_before_minutes);
          const reminders: ("before" | "at")[] = [];
          if (beforeMinutes > 0 && nowMs >= dueMs - beforeMinutes * 60_000) {
            reminders.push("before");
          }
          if (nowMs >= dueMs) {
            reminders.push("at");
          }
          for (const reminderKind of reminders) {
            const alreadyRecorded = this.db
              .prepare(
                "SELECT 1 AS ok FROM task_due_reminders " +
                  "WHERE user_id = ? AND task_id = ? AND reminder_kind = ? " +
                  "AND due_occurrence = ?",
              )
              .get(userId, task.id, reminderKind, dueOccurrence);
            if (alreadyRecorded) {
              continue;
            }
            const inserted = this.createNotification({
              userId,
              workspaceId: task.workspace_id,
              projectId: task.project_id,
              taskId: task.id,
              commentId: null,
              actorId: null,
              kind: "due_reminder",
              title:
                reminderKind === "before"
                  ? `Task ${task.human_id} is due soon: ${task.title}`
                  : `Task ${task.human_id} is due: ${task.title}`,
              body:
                `Task ${task.human_id} "${task.title}" in project ${task.project_name} ` +
                `is due at ${dueOccurrence}.`,
              data: {
                taskId: task.id,
                projectId: task.project_id,
                workspaceId: task.workspace_id,
                humanId: task.human_id,
                dueAt: dueOccurrence,
                reminderKind,
              },
              dedupeKey: `due_reminder:${task.id}:${userId}:${reminderKind}:${dueOccurrence}`,
              inApp,
              email,
            });
            if (inserted) {
              this.db
                .prepare(
                  "INSERT OR IGNORE INTO task_due_reminders " +
                    "(id, task_id, user_id, reminder_kind, due_occurrence, sent_at) " +
                    "VALUES (?, ?, ?, ?, ?, ?)",
                )
                .run(randomUUID(), task.id, userId, reminderKind, dueOccurrence, nowIso);
              created += 1;
            }
          }
        }
      }
      return { checked, created };
    });
  }
}
