import type { ValidationResult } from "./auth";

export const NOTIFICATION_KINDS = ["assignment", "mention", "comment", "due_reminder"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_EMAIL_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
  "skipped",
] as const;
export type NotificationEmailStatus = (typeof NOTIFICATION_EMAIL_STATUSES)[number];

export const NOTIFICATION_TITLE_MAX_LENGTH = 500;
export const NOTIFICATION_BODY_MAX_LENGTH = 5000;
export const NOTIFICATION_DUE_REMINDER_BEFORE_DEFAULT_MINUTES = 60;
export const NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES = 43200;
export const NOTIFICATION_LIST_DEFAULT_LIMIT = 50;
export const NOTIFICATION_LIST_MAX_LIMIT = 100;
export const NOTIFICATION_ID_MAX_LENGTH = 100;

export interface NotificationPreferencesDto {
  userId: string;
  inAppAssignment: boolean;
  emailAssignment: boolean;
  inAppMention: boolean;
  emailMention: boolean;
  inAppComment: boolean;
  emailComment: boolean;
  inAppDueReminder: boolean;
  emailDueReminder: boolean;
  dueReminderBeforeMinutes: number;
  updatedAt: string | null;
}

export interface NotificationPreferencesResponse {
  preferences: NotificationPreferencesDto;
}

export interface UpdateNotificationPreferencesRequest {
  inAppAssignment?: boolean;
  emailAssignment?: boolean;
  inAppMention?: boolean;
  emailMention?: boolean;
  inAppComment?: boolean;
  emailComment?: boolean;
  inAppDueReminder?: boolean;
  emailDueReminder?: boolean;
  dueReminderBeforeMinutes?: number;
}

export type NotificationPreferencesUpdate = UpdateNotificationPreferencesRequest;

export interface NotificationDto {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  data: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
  emailStatus: NotificationEmailStatus | null;
}

export interface NotificationResponse {
  notification: NotificationDto;
}

export interface NotificationListResponse {
  notifications: NotificationDto[];
  total: number;
  unreadCount: number;
}

export interface NotificationEditRequest {
  read: boolean;
}

export interface NotificationReadAllResponse {
  ok: true;
  unreadCount: number;
}

export interface NotificationListQuery {
  unreadOnly?: unknown;
  limit?: unknown;
  offset?: unknown;
}

export interface ParsedNotificationListQuery {
  unreadOnly: boolean;
  limit: number;
  offset: number;
}

export function validateNotificationKind(kind: unknown): ValidationResult<NotificationKind> {
  if (
    typeof kind !== "string" ||
    !(NOTIFICATION_KINDS as readonly string[]).includes(kind.trim())
  ) {
    return { ok: false, error: "notification_kind_invalid" };
  }
  return { ok: true, value: kind.trim() as NotificationKind };
}

export function validateNotificationFlag(value: unknown): ValidationResult<boolean> {
  if (typeof value !== "boolean") {
    return { ok: false, error: "notification_flag_invalid" };
  }
  return { ok: true, value };
}

export function validateDueReminderBeforeMinutes(value: unknown): ValidationResult<number> {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES
  ) {
    return { ok: false, error: "notification_due_reminder_before_minutes_invalid" };
  }
  return { ok: true, value };
}

const FLAG_FIELDS: readonly Exclude<
  keyof UpdateNotificationPreferencesRequest,
  "dueReminderBeforeMinutes"
>[] = [
  "inAppAssignment",
  "emailAssignment",
  "inAppMention",
  "emailMention",
  "inAppComment",
  "emailComment",
  "inAppDueReminder",
  "emailDueReminder",
];

const PREFERENCES_FIELDS = new Set<string>([...FLAG_FIELDS, "dueReminderBeforeMinutes"]);

export function validateNotificationPreferencesUpdate(
  input: Record<string, unknown>,
): ValidationResult<NotificationPreferencesUpdate> {
  for (const key of Object.keys(input)) {
    if (!PREFERENCES_FIELDS.has(key)) {
      return { ok: false, error: "notification_preferences_field_invalid" };
    }
  }
  const update: NotificationPreferencesUpdate = {};
  for (const field of FLAG_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined) {
      const result = validateNotificationFlag(input[field]);
      if (!result.ok) {
        return result;
      }
      update[field] = result.value;
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(input, "dueReminderBeforeMinutes") &&
    input.dueReminderBeforeMinutes !== undefined
  ) {
    const result = validateDueReminderBeforeMinutes(input.dueReminderBeforeMinutes);
    if (!result.ok) {
      return result;
    }
    update.dueReminderBeforeMinutes = result.value;
  }
  return { ok: true, value: update };
}

export function validateNotificationEditRequest(
  input: Record<string, unknown>,
): ValidationResult<NotificationEditRequest> {
  if (typeof input.read !== "boolean") {
    return { ok: false, error: "notification_read_invalid" };
  }
  return { ok: true, value: { read: input.read } };
}

const parseUnreadOnly = (value: unknown): ValidationResult<boolean> => {
  if (value === undefined || value === null) {
    return { ok: true, value: false };
  }
  if (typeof value === "boolean") {
    return { ok: true, value };
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "" || normalized === "false" || normalized === "0") {
      return { ok: true, value: false };
    }
    if (normalized === "true" || normalized === "1") {
      return { ok: true, value: true };
    }
  }
  return { ok: false, error: "notification_unread_only_invalid" };
};

const parseIntegerQuery = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  error: string,
): ValidationResult<number> => {
  if (value === undefined || value === null || value === "") {
    return { ok: true, value: fallback };
  }
  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    return { ok: false, error };
  }
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return { ok: false, error };
  }
  return { ok: true, value: parsed };
};

export function validateNotificationListQuery(
  input: NotificationListQuery = {},
): ValidationResult<ParsedNotificationListQuery> {
  const unreadOnly = parseUnreadOnly(input.unreadOnly);
  if (!unreadOnly.ok) {
    return unreadOnly;
  }
  const limit = parseIntegerQuery(
    input.limit,
    NOTIFICATION_LIST_DEFAULT_LIMIT,
    1,
    NOTIFICATION_LIST_MAX_LIMIT,
    "notification_limit_invalid",
  );
  if (!limit.ok) {
    return limit;
  }
  const offset = parseIntegerQuery(
    input.offset,
    0,
    0,
    Number.MAX_SAFE_INTEGER,
    "notification_offset_invalid",
  );
  if (!offset.ok) {
    return offset;
  }
  return {
    ok: true,
    value: { unreadOnly: unreadOnly.value, limit: limit.value, offset: offset.value },
  };
}
