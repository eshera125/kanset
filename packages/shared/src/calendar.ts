import type { ValidationResult } from "./auth";

export const CALENDAR_FEED_TOKEN_LABEL_MAX_LENGTH = 200;
export const CALENDAR_FEED_TOKENS_MAX_PER_USER = 20;
export const CALENDAR_SUBSCRIPTION_NAME_MAX_LENGTH = 200;
export const CALENDAR_SUBSCRIPTION_URL_MAX_LENGTH = 2000;
export const CALENDAR_SUBSCRIPTION_COLOR_MAX_LENGTH = 32;
export const CALENDAR_SUBSCRIPTIONS_MAX_PER_USER = 20;
export const CALENDAR_MAX_PROJECT_IDS = 50;
export const CALENDAR_ID_MAX_LENGTH = 100;
export const CALENDAR_RANGE_PAST_DAYS = 30;
export const CALENDAR_RANGE_FUTURE_DAYS = 60;

export interface CalendarFeedTokenDto {
  id: string;
  userId: string;
  label: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface CalendarFeedTokenListResponse {
  tokens: CalendarFeedTokenDto[];
}

export interface CreateCalendarFeedTokenRequest {
  label?: string | null;
}

export interface CreateCalendarFeedTokenResponse {
  token: CalendarFeedTokenDto;
  plaintext: string;
  feedUrl: string;
}

export interface RevokeCalendarFeedTokenResponse {
  token: CalendarFeedTokenDto;
}

export interface CalendarSubscriptionDto {
  id: string;
  userId: string;
  name: string;
  url: string;
  color: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarSubscriptionListResponse {
  subscriptions: CalendarSubscriptionDto[];
}

export interface CalendarSubscriptionResponse {
  subscription: CalendarSubscriptionDto;
}

export interface CreateCalendarSubscriptionRequest {
  name: string;
  url: string;
  color?: string | null;
  enabled?: boolean;
}

export interface UpdateCalendarSubscriptionRequest {
  name?: string;
  url?: string;
  color?: string | null;
  enabled?: boolean;
}

export type CalendarEventKind = "task" | "external";

export interface CalendarEventDto {
  id: string;
  kind: CalendarEventKind;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  description?: string | null;
  location?: string | null;
  taskId?: string | null;
  completedAt?: string | null;
  projectId?: string | null;
  workspaceId?: string | null;
  subscriptionId?: string | null;
  color?: string | null;
  url?: string | null;
}

export interface CalendarSubscriptionWarningDto {
  subscriptionId: string;
  code: "fetch_failed" | "invalid_feed";
  message?: string;
}

export interface CalendarEventsResponse {
  events: CalendarEventDto[];
  from: string;
  to: string;
  warnings: CalendarSubscriptionWarningDto[];
}

export interface CalendarSubscriptionRefreshResponse {
  subscriptionId: string;
  events: CalendarEventDto[];
}

export type CalendarFeedTokenValidationError =
  "calendar_feed_label_invalid" | "calendar_feed_label_too_long";

export function validateCalendarFeedTokenLabel(label: unknown): ValidationResult<string | null> {
  if (label === undefined || label === null) {
    return { ok: true, value: null };
  }
  if (typeof label !== "string") {
    return { ok: false, error: "calendar_feed_label_invalid" };
  }
  const value = label.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > CALENDAR_FEED_TOKEN_LABEL_MAX_LENGTH) {
    return { ok: false, error: "calendar_feed_label_too_long" };
  }
  return { ok: true, value };
}

export function validateCalendarSubscriptionName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "calendar_subscription_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "calendar_subscription_name_required" };
  }
  if (value.length > CALENDAR_SUBSCRIPTION_NAME_MAX_LENGTH) {
    return { ok: false, error: "calendar_subscription_name_too_long" };
  }
  return { ok: true, value };
}

export function validateCalendarSubscriptionUrl(url: unknown): ValidationResult<string> {
  if (typeof url !== "string") {
    return { ok: false, error: "calendar_subscription_url_required" };
  }
  const value = url.trim();
  if (value.length === 0) {
    return { ok: false, error: "calendar_subscription_url_required" };
  }
  if (value.length > CALENDAR_SUBSCRIPTION_URL_MAX_LENGTH) {
    return { ok: false, error: "calendar_subscription_url_too_long" };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: "calendar_subscription_url_invalid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "calendar_subscription_url_protocol" };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, error: "calendar_subscription_url_invalid" };
  }
  if (parsed.hostname.length === 0) {
    return { ok: false, error: "calendar_subscription_url_invalid" };
  }
  return { ok: true, value };
}

export function validateCalendarSubscriptionColor(color: unknown): ValidationResult<string | null> {
  if (color === undefined || color === null) {
    return { ok: true, value: null };
  }
  if (typeof color !== "string") {
    return { ok: false, error: "calendar_subscription_color_invalid" };
  }
  const value = color.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > CALENDAR_SUBSCRIPTION_COLOR_MAX_LENGTH) {
    return { ok: false, error: "calendar_subscription_color_too_long" };
  }
  return { ok: true, value };
}

export function validateCalendarSubscriptionEnabled(enabled: unknown): ValidationResult<boolean> {
  if (enabled === undefined) {
    return { ok: true, value: true };
  }
  if (typeof enabled !== "boolean") {
    return { ok: false, error: "calendar_subscription_enabled_invalid" };
  }
  return { ok: true, value: enabled };
}

export function validateCalendarWorkspaceId(workspaceId: unknown): ValidationResult<string | null> {
  if (workspaceId === undefined || workspaceId === null) {
    return { ok: true, value: null };
  }
  if (typeof workspaceId !== "string") {
    return { ok: false, error: "calendar_workspace_id_invalid" };
  }
  const value = workspaceId.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > CALENDAR_ID_MAX_LENGTH) {
    return { ok: false, error: "calendar_workspace_id_too_long" };
  }
  return { ok: true, value };
}

export function validateCalendarProjectIds(projectIds: unknown): ValidationResult<string[] | null> {
  if (projectIds === undefined || projectIds === null) {
    return { ok: true, value: null };
  }
  let rawValues: unknown[];
  if (typeof projectIds === "string") {
    const trimmed = projectIds.trim();
    if (trimmed.length === 0) {
      return { ok: true, value: null };
    }
    rawValues = trimmed.split(",");
  } else if (Array.isArray(projectIds)) {
    rawValues = projectIds;
  } else {
    return { ok: false, error: "calendar_project_ids_invalid" };
  }
  const seen = new Set<string>();
  const values: string[] = [];
  for (const raw of rawValues) {
    if (typeof raw !== "string") {
      return { ok: false, error: "calendar_project_ids_invalid" };
    }
    const value = raw.trim();
    if (value.length === 0) {
      continue;
    }
    if (value.length > CALENDAR_ID_MAX_LENGTH) {
      return { ok: false, error: "calendar_project_ids_invalid" };
    }
    if (!seen.has(value)) {
      seen.add(value);
      values.push(value);
    }
  }
  if (values.length === 0) {
    return { ok: true, value: null };
  }
  if (values.length > CALENDAR_MAX_PROJECT_IDS) {
    return { ok: false, error: "calendar_project_ids_too_many" };
  }
  return { ok: true, value: values };
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

const isValidCalendarDateOnly = (value: string): boolean => {
  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

const isValidCalendarDateTime = (value: string): boolean => {
  const match = ISO_DATETIME_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const datePart = match[1];
  const hourText = match[2];
  const minuteText = match[3];
  const secondText = match[4];
  const offsetHourText = match[7];
  const offsetMinuteText = match[8];
  if (!datePart || !hourText || !minuteText || !isValidCalendarDateOnly(datePart)) {
    return false;
  }
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = secondText !== undefined ? Number(secondText) : 0;
  if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (offsetHourText !== undefined && offsetMinuteText !== undefined) {
    if (Number(offsetHourText) > 23 || Number(offsetMinuteText) > 59) {
      return false;
    }
  }
  return !Number.isNaN(Date.parse(value));
};

const validateCalendarQueryDateValue = (
  value: unknown,
  errorCode: string,
): ValidationResult<string | null> => {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: errorCode };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (DATE_ONLY_PATTERN.test(trimmed)) {
    return isValidCalendarDateOnly(trimmed)
      ? { ok: true, value: trimmed }
      : { ok: false, error: errorCode };
  }
  if (isValidCalendarDateTime(trimmed)) {
    return { ok: true, value: trimmed };
  }
  return { ok: false, error: errorCode };
};

export function validateCalendarFrom(value: unknown): ValidationResult<string | null> {
  return validateCalendarQueryDateValue(value, "calendar_from_invalid");
}

export function validateCalendarTo(value: unknown): ValidationResult<string | null> {
  return validateCalendarQueryDateValue(value, "calendar_to_invalid");
}
