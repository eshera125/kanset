import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CALENDAR_FEED_TOKENS_MAX_PER_USER,
  CALENDAR_RANGE_FUTURE_DAYS,
  CALENDAR_RANGE_PAST_DAYS,
  CALENDAR_SUBSCRIPTIONS_MAX_PER_USER,
  validateCalendarFeedTokenLabel,
  validateCalendarFrom,
  validateCalendarProjectIds,
  validateCalendarSubscriptionColor,
  validateCalendarSubscriptionEnabled,
  validateCalendarSubscriptionName,
  validateCalendarSubscriptionUrl,
  validateCalendarTo,
  validateCalendarWorkspaceId,
  type CalendarEventDto,
  type CalendarEventsResponse,
  type CalendarFeedTokenDto,
  type CalendarFeedTokenListResponse,
  type CalendarSubscriptionDto,
  type CalendarSubscriptionListResponse,
  type CalendarSubscriptionRefreshResponse,
  type CalendarSubscriptionWarningDto,
  type CreateCalendarFeedTokenResponse,
  type RevokeCalendarFeedTokenResponse,
  type ValidationResult,
} from "@kanset/shared";
import { generateOpaqueToken, hashToken } from "../auth/crypto";
import { HttpError } from "../errors";
import { resolveProjectPermissions, type ProjectPermissions } from "../projects/permissions";
import { safeFetchCalendar, type CalendarFetchOptions } from "./fetcher";
import {
  buildICS,
  isCalendarIcsText,
  parseICS,
  type IcsCalendarEvent,
  type ParsedCalendarEvent,
} from "./ics";

export const CALENDAR_CACHE_TTL_MS = 600_000;
export const CALENDAR_CACHE_MAX_ENTRIES = 500;
export const CALENDAR_SUBSCRIPTION_FETCH_CONCURRENCY = 4;
const TASK_EVENT_DURATION_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type CalendarErrorCode =
  | "invalid_input"
  | "feed_token_not_found"
  | "feed_token_limit_reached"
  | "subscription_not_found"
  | "subscription_limit_reached"
  | "subscription_url_taken"
  | "workspace_not_found"
  | "forbidden"
  | "calendar_fetch_failed"
  | "service_unavailable";

export class CalendarError extends HttpError {
  readonly code: CalendarErrorCode;

  constructor(code: CalendarErrorCode, status: number) {
    super(code, status);
    this.name = "CalendarError";
    this.code = code;
  }
}

export interface CalendarServiceOptions extends CalendarFetchOptions {
  readonly db: DatabaseSync;
  readonly now?: () => Date;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
}

export interface CreateCalendarFeedTokenInput {
  readonly label?: unknown;
  readonly workspaceId?: unknown;
}

export interface CalendarSubscriptionInput {
  readonly name?: unknown;
  readonly url?: unknown;
  readonly color?: unknown;
  readonly enabled?: unknown;
  readonly workspaceId?: unknown;
}

export interface CalendarEventsQueryInput {
  readonly from?: unknown;
  readonly to?: unknown;
  readonly workspaceId?: unknown;
  readonly projectIds?: unknown;
  readonly includeArchived?: unknown;
  readonly refresh?: unknown;
}

export interface PublicFeedOptions {
  readonly includeArchived?: unknown;
}

interface FeedTokenRow {
  id: string;
  user_id: string;
  label: string | null;
  token_hash: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

interface SubscriptionRow {
  id: string;
  user_id: string;
  name: string;
  url: string;
  color: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}

interface CalendarTaskRow {
  id: string;
  workspace_id: string;
  project_id: string;
  human_id: string;
  title: string;
  description: string;
  due_date: string;
  due_time: string | null;
  completed_at: string | null;
  archived_at: string | null;
  responsible_user_id: string | null;
  address: string | null;
  project_name: string;
  project_color: string | null;
}

interface CachedSubscriptionEvents {
  readonly url: string;
  readonly events: readonly ParsedCalendarEvent[];
  readonly expiresAt: number;
}

interface LoadedSubscriptionEvents {
  readonly events: readonly ParsedCalendarEvent[];
  readonly warnings: readonly CalendarSubscriptionWarningDto[];
}

const FEED_TOKEN_SELECT =
  "SELECT id, user_id, label, token_hash, created_at, revoked_at, last_used_at " +
  "FROM calendar_feed_tokens ";

const SUBSCRIPTION_SELECT =
  "SELECT id, user_id, name, url, color, enabled, created_at, updated_at " +
  "FROM calendar_subscriptions ";

const TASK_SELECT =
  "SELECT t.id, t.workspace_id, t.project_id, t.human_id, t.title, t.description, " +
  "t.due_date, t.due_time, t.completed_at, t.archived_at, t.responsible_user_id, t.address, " +
  "p.name AS project_name, p.color AS project_color " +
  "FROM tasks t " +
  "JOIN projects p ON p.id = t.project_id " +
  "JOIN workspaces w ON w.id = p.workspace_id " +
  "WHERE t.due_date IS NOT NULL ";

const invalidInput = (): never => {
  throw new CalendarError("invalid_input", 400);
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    return invalidInput();
  }
  return result.value;
};

const parseFlag = (value: unknown): boolean => {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value !== "string") {
    return invalidInput();
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "" || normalized === "0" || normalized === "false") {
    return false;
  }
  if (normalized === "1" || normalized === "true") {
    return true;
  }
  return invalidInput();
};

const formatDateOnlyUtc = (date: Date): string => {
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const isDateOnly = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

const rangeStartInstant = (value: string): Date =>
  isDateOnly(value) ? new Date(`${value}T00:00:00.000Z`) : new Date(value);

const rangeEndInstant = (value: string): Date => {
  if (!isDateOnly(value)) {
    return new Date(value);
  }
  const start = new Date(`${value}T00:00:00.000Z`);
  return new Date(start.getTime() + DAY_MS);
};

const TIME_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

interface TaskEventTimes {
  readonly start: Date;
  readonly end: Date;
  readonly allDay: boolean;
}

const parseTaskEventTimes = (dueDate: string, dueTime: string | null): TaskEventTimes | null => {
  const trimmedDate = dueDate.trim();
  if (trimmedDate.includes("T")) {
    const parsed = new Date(trimmedDate);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }
    return {
      start: parsed,
      end: new Date(parsed.getTime() + TASK_EVENT_DURATION_MS),
      allDay: false,
    };
  }
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmedDate);
  if (!dateMatch) {
    return null;
  }
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const dayStart = new Date(Date.UTC(year, month - 1, day));
  if (
    dayStart.getUTCFullYear() !== year ||
    dayStart.getUTCMonth() !== month - 1 ||
    dayStart.getUTCDate() !== day
  ) {
    return null;
  }
  if (dueTime === null || dueTime.trim().length === 0) {
    return { start: dayStart, end: new Date(dayStart.getTime() + DAY_MS), allDay: true };
  }
  const timeMatch = TIME_PATTERN.exec(dueTime.trim());
  if (!timeMatch) {
    return null;
  }
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] ?? "0");
  const start = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return { start, end: new Date(start.getTime() + TASK_EVENT_DURATION_MS), allDay: false };
};

const taskSummary = (row: CalendarTaskRow): string => `${row.human_id} ${row.title}`;

const taskDescription = (row: CalendarTaskRow): string | null => {
  const parts: string[] = [];
  const description = row.description.trim();
  if (description.length > 0) {
    parts.push(description);
  }
  if (row.project_name.trim().length > 0) {
    parts.push(`Project: ${row.project_name}`);
  }
  return parts.length > 0 ? parts.join("\n") : null;
};

const overlapsRange = (start: Date, end: Date, rangeStart: Date, rangeEnd: Date): boolean =>
  start.getTime() < rangeEnd.getTime() && end.getTime() > rangeStart.getTime();

const taskDueInRange = (times: TaskEventTimes, rangeStart: Date, rangeEnd: Date): boolean => {
  if (times.allDay) {
    return overlapsRange(times.start, times.end, rangeStart, rangeEnd);
  }
  const startMs = times.start.getTime();
  return startMs >= rangeStart.getTime() && startMs < rangeEnd.getTime();
};

export class CalendarService {
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;
  private readonly fetchOptions: CalendarFetchOptions;
  private readonly cache = new Map<string, CachedSubscriptionEvents>();

  constructor(options: CalendarServiceOptions) {
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
    this.cacheTtlMs =
      options.cacheTtlMs !== undefined && options.cacheTtlMs >= 0
        ? options.cacheTtlMs
        : CALENDAR_CACHE_TTL_MS;
    this.cacheMaxEntries =
      options.cacheMaxEntries !== undefined &&
      Number.isInteger(options.cacheMaxEntries) &&
      options.cacheMaxEntries >= 0
        ? options.cacheMaxEntries
        : CALENDAR_CACHE_MAX_ENTRIES;
    this.fetchOptions = {
      fetchImpl: options.fetchImpl,
      requestImpl: options.requestImpl,
      lookupImpl: options.lookupImpl,
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes,
      maxRedirects: options.maxRedirects,
    };
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private nowMs(): number {
    return this.now().getTime();
  }

  private toFeedTokenDto(row: FeedTokenRow): CalendarFeedTokenDto {
    return {
      id: row.id,
      userId: row.user_id,
      label: row.label,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      lastUsedAt: row.last_used_at,
    };
  }

  private toSubscriptionDto(row: SubscriptionRow): CalendarSubscriptionDto {
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      url: row.url,
      color: row.color,
      enabled: Number(row.enabled) === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getFeedTokenRow(userId: string, tokenId: string): FeedTokenRow | undefined {
    return this.db
      .prepare(`${FEED_TOKEN_SELECT}WHERE id = ? AND user_id = ?`)
      .get(tokenId, userId) as unknown as FeedTokenRow | undefined;
  }

  private getSubscriptionRow(userId: string, subscriptionId: string): SubscriptionRow | undefined {
    return this.db
      .prepare(`${SUBSCRIPTION_SELECT}WHERE id = ? AND user_id = ?`)
      .get(subscriptionId, userId) as unknown as SubscriptionRow | undefined;
  }

  private assertCanWriteCalendar(userId: string, workspaceId: unknown): void {
    const scopedWorkspaceId = unwrap(validateCalendarWorkspaceId(workspaceId));
    if (scopedWorkspaceId !== null) {
      const membership = this.db
        .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(scopedWorkspaceId, userId) as { role: string } | undefined;
      if (!membership) {
        throw new CalendarError("workspace_not_found", 404);
      }
      if (membership.role === "guest") {
        throw new CalendarError("forbidden", 403);
      }
      return;
    }
    // Unscoped legacy calls keep the conservative global check.
    const guest = this.db
      .prepare(
        "SELECT 1 AS guest FROM workspace_members WHERE user_id = ? AND role = 'guest' LIMIT 1",
      )
      .get(userId);
    if (guest) {
      throw new CalendarError("forbidden", 403);
    }
  }

  listFeedTokens(userId: string): CalendarFeedTokenListResponse {
    const rows = this.db
      .prepare(`${FEED_TOKEN_SELECT}WHERE user_id = ? ORDER BY created_at DESC, id DESC`)
      .all(userId) as unknown as FeedTokenRow[];
    return { tokens: rows.map((row) => this.toFeedTokenDto(row)) };
  }

  createFeedToken(
    userId: string,
    input: CreateCalendarFeedTokenInput = {},
  ): CreateCalendarFeedTokenResponse {
    this.assertCanWriteCalendar(userId, input.workspaceId);
    const label = unwrap(validateCalendarFeedTokenLabel(input.label));
    const activeRow = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM calendar_feed_tokens " +
          "WHERE user_id = ? AND revoked_at IS NULL",
      )
      .get(userId) as { count: number };
    if (Number(activeRow.count) >= CALENDAR_FEED_TOKENS_MAX_PER_USER) {
      throw new CalendarError("feed_token_limit_reached", 409);
    }
    const id = randomUUID();
    const plaintext = generateOpaqueToken();
    const tokenHash = hashToken(plaintext);
    const now = this.nowIso();
    this.db
      .prepare(
        "INSERT INTO calendar_feed_tokens (id, user_id, label, token_hash, created_at) " +
          "VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, userId, label, tokenHash, now);
    const row = this.getFeedTokenRow(userId, id) as FeedTokenRow;
    return {
      token: this.toFeedTokenDto(row),
      plaintext,
      feedUrl: `/api/calendar/feed/${plaintext}.ics`,
    };
  }

  revokeFeedToken(
    userId: string,
    tokenId: string,
    workspaceId?: unknown,
  ): RevokeCalendarFeedTokenResponse {
    this.assertCanWriteCalendar(userId, workspaceId);
    const row = this.getFeedTokenRow(userId, tokenId);
    if (!row) {
      throw new CalendarError("feed_token_not_found", 404);
    }
    if (row.revoked_at === null) {
      this.db
        .prepare("UPDATE calendar_feed_tokens SET revoked_at = ? WHERE id = ?")
        .run(this.nowIso(), row.id);
    }
    const updated = this.getFeedTokenRow(userId, tokenId) as FeedTokenRow;
    return { token: this.toFeedTokenDto(updated) };
  }

  private getVisibleTaskRows(
    userId: string,
    options: {
      readonly workspaceId?: string | null;
      readonly projectIds?: readonly string[] | null;
      readonly includeArchived: boolean;
      readonly permissionCache?: Map<string, ProjectPermissions | null>;
    },
  ): CalendarTaskRow[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.workspaceId) {
      clauses.push("p.workspace_id = ?");
      params.push(options.workspaceId);
    }
    if (options.projectIds && options.projectIds.length > 0) {
      clauses.push(`t.project_id IN (${options.projectIds.map(() => "?").join(", ")})`);
      params.push(...options.projectIds);
    }
    if (!options.includeArchived) {
      clauses.push("t.archived_at IS NULL");
      clauses.push("p.archived_at IS NULL");
    }
    const where = clauses.length > 0 ? `AND ${clauses.join(" AND ")} ` : "";
    const rows = this.db
      .prepare(`${TASK_SELECT}${where}ORDER BY t.due_date ASC, t.due_time ASC, t.id ASC`)
      .all(...params) as unknown as CalendarTaskRow[];
    const permissionCache = options.permissionCache ?? new Map<string, ProjectPermissions | null>();
    const assigneeStatement = this.db.prepare(
      "SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?",
    );
    return rows.filter((row) => {
      let permissions = permissionCache.get(row.project_id);
      if (permissions === undefined) {
        permissions = resolveProjectPermissions({
          db: this.db,
          projectId: row.project_id,
          userId,
        });
        permissionCache.set(row.project_id, permissions);
      }
      if (!permissions) {
        return false;
      }
      const assigned =
        row.responsible_user_id === userId || Boolean(assigneeStatement.get(row.id, userId));
      return permissions.can("view_project", assigned);
    });
  }

  private toIcsEvents(rows: readonly CalendarTaskRow[]): IcsCalendarEvent[] {
    const events: IcsCalendarEvent[] = [];
    for (const row of rows) {
      const times = parseTaskEventTimes(row.due_date, row.due_time);
      if (!times) {
        continue;
      }
      events.push({
        uid: `task:${row.id}@kanset`,
        start: times.start,
        end: times.end,
        allDay: times.allDay,
        summary: taskSummary(row),
        description: taskDescription(row),
        location: row.address,
      });
    }
    return events;
  }

  private buildFeedIcs(userId: string, includeArchived: boolean): string {
    const rows = this.getVisibleTaskRows(userId, { includeArchived });
    return buildICS(this.toIcsEvents(rows), {
      calendarName: "KanSet tasks",
      now: this.now(),
    });
  }

  getPublicFeedIcs(fileName: string, options: PublicFeedOptions = {}): string | null {
    const match = /^([A-Za-z0-9_-]{16,200})\.ics$/.exec(fileName);
    if (!match) {
      return null;
    }
    const token = match[1] as string;
    const tokenHash = hashToken(token);
    const row = this.db
      .prepare(`${FEED_TOKEN_SELECT}WHERE token_hash = ? AND revoked_at IS NULL`)
      .get(tokenHash) as unknown as FeedTokenRow | undefined;
    if (!row) {
      return null;
    }
    const includeArchived = parseFlag(options.includeArchived);
    this.db
      .prepare("UPDATE calendar_feed_tokens SET last_used_at = ? WHERE id = ?")
      .run(this.nowIso(), row.id);
    return this.buildFeedIcs(row.user_id, includeArchived);
  }

  listSubscriptions(userId: string): CalendarSubscriptionListResponse {
    const rows = this.db
      .prepare(`${SUBSCRIPTION_SELECT}WHERE user_id = ? ORDER BY created_at ASC, id ASC`)
      .all(userId) as unknown as SubscriptionRow[];
    return { subscriptions: rows.map((row) => this.toSubscriptionDto(row)) };
  }

  private ensureSubscriptionUrlAvailable(userId: string, url: string, excludeId?: string): void {
    const existing = this.db
      .prepare("SELECT id FROM calendar_subscriptions WHERE user_id = ? AND url = ?")
      .get(userId, url) as { id: string } | undefined;
    if (existing && existing.id !== excludeId) {
      throw new CalendarError("subscription_url_taken", 409);
    }
  }

  createSubscription(userId: string, input: CalendarSubscriptionInput): CalendarSubscriptionDto {
    this.assertCanWriteCalendar(userId, input.workspaceId);
    const name = unwrap(validateCalendarSubscriptionName(input.name));
    const url = unwrap(validateCalendarSubscriptionUrl(input.url));
    const color = unwrap(validateCalendarSubscriptionColor(input.color));
    const enabled =
      input.enabled === undefined
        ? true
        : unwrap(validateCalendarSubscriptionEnabled(input.enabled));
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM calendar_subscriptions WHERE user_id = ?")
      .get(userId) as { count: number };
    if (Number(countRow.count) >= CALENDAR_SUBSCRIPTIONS_MAX_PER_USER) {
      throw new CalendarError("subscription_limit_reached", 409);
    }
    this.ensureSubscriptionUrlAvailable(userId, url);
    const id = randomUUID();
    const now = this.nowIso();
    this.db
      .prepare(
        "INSERT INTO calendar_subscriptions (id, user_id, name, url, color, enabled, " +
          "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, userId, name, url, color, enabled ? 1 : 0, now, now);
    return this.toSubscriptionDto(this.getSubscriptionRow(userId, id) as SubscriptionRow);
  }

  updateSubscription(
    userId: string,
    subscriptionId: string,
    input: CalendarSubscriptionInput,
  ): CalendarSubscriptionDto {
    this.assertCanWriteCalendar(userId, input.workspaceId);
    const row = this.getSubscriptionRow(userId, subscriptionId);
    if (!row) {
      throw new CalendarError("subscription_not_found", 404);
    }
    const name =
      input.name === undefined ? row.name : unwrap(validateCalendarSubscriptionName(input.name));
    const url =
      input.url === undefined ? row.url : unwrap(validateCalendarSubscriptionUrl(input.url));
    const color =
      input.color === undefined
        ? row.color
        : unwrap(validateCalendarSubscriptionColor(input.color));
    const enabled =
      input.enabled === undefined
        ? Number(row.enabled) === 1
        : unwrap(validateCalendarSubscriptionEnabled(input.enabled));
    if (
      name === row.name &&
      url === row.url &&
      color === row.color &&
      enabled === (Number(row.enabled) === 1)
    ) {
      return this.toSubscriptionDto(row);
    }
    if (url !== row.url) {
      this.ensureSubscriptionUrlAvailable(userId, url, row.id);
    }
    this.db
      .prepare(
        "UPDATE calendar_subscriptions SET name = ?, url = ?, color = ?, enabled = ?, " +
          "updated_at = ? WHERE id = ? AND user_id = ?",
      )
      .run(name, url, color, enabled ? 1 : 0, this.nowIso(), row.id, userId);
    if (url !== row.url) {
      this.cache.delete(row.id);
    }
    return this.toSubscriptionDto(this.getSubscriptionRow(userId, row.id) as SubscriptionRow);
  }

  deleteSubscription(userId: string, subscriptionId: string, workspaceId?: unknown): void {
    this.assertCanWriteCalendar(userId, workspaceId);
    const row = this.getSubscriptionRow(userId, subscriptionId);
    if (!row) {
      throw new CalendarError("subscription_not_found", 404);
    }
    this.db
      .prepare("DELETE FROM calendar_subscriptions WHERE id = ? AND user_id = ?")
      .run(row.id, userId);
    this.cache.delete(row.id);
  }

  private parseOptionalBoolean(value: unknown): boolean {
    return parseFlag(value);
  }

  private pruneExpiredCache(nowMs: number): void {
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= nowMs) {
        this.cache.delete(key);
      }
    }
  }

  private getCachedEvents(
    subscription: SubscriptionRow,
    nowMs: number,
  ): readonly ParsedCalendarEvent[] | null {
    const cached = this.cache.get(subscription.id);
    if (!cached) {
      return null;
    }
    if (cached.expiresAt <= nowMs || cached.url !== subscription.url) {
      this.cache.delete(subscription.id);
      return null;
    }
    this.cache.delete(subscription.id);
    this.cache.set(subscription.id, cached);
    return cached.events;
  }

  private setCachedEvents(
    subscriptionId: string,
    url: string,
    events: readonly ParsedCalendarEvent[],
    nowMs: number,
  ): void {
    if (this.cacheTtlMs <= 0 || this.cacheMaxEntries <= 0) {
      this.cache.delete(subscriptionId);
      return;
    }
    this.pruneExpiredCache(nowMs);
    this.cache.delete(subscriptionId);
    while (this.cache.size >= this.cacheMaxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.cache.delete(oldestKey);
    }
    this.cache.set(subscriptionId, {
      url,
      events,
      expiresAt: nowMs + this.cacheTtlMs,
    });
  }

  private async loadSubscriptionEvents(
    subscription: SubscriptionRow,
    refresh: boolean,
  ): Promise<LoadedSubscriptionEvents> {
    const nowMs = this.nowMs();
    this.pruneExpiredCache(nowMs);
    if (!refresh) {
      const cached = this.getCachedEvents(subscription, nowMs);
      if (cached) {
        return { events: cached, warnings: [] };
      }
    }
    let text: string;
    try {
      text = await safeFetchCalendar(subscription.url, this.fetchOptions);
    } catch {
      return {
        events: [],
        warnings: [{ subscriptionId: subscription.id, code: "fetch_failed" }],
      };
    }
    if (!isCalendarIcsText(text)) {
      return {
        events: [],
        warnings: [{ subscriptionId: subscription.id, code: "invalid_feed" }],
      };
    }
    let events: ParsedCalendarEvent[];
    try {
      events = parseICS(text);
    } catch {
      return {
        events: [],
        warnings: [{ subscriptionId: subscription.id, code: "invalid_feed" }],
      };
    }
    this.setCachedEvents(subscription.id, subscription.url, events, nowMs);
    return { events, warnings: [] };
  }

  private toExternalEventDto(
    subscription: SubscriptionRow,
    event: ParsedCalendarEvent,
    index: number,
  ): CalendarEventDto {
    return {
      id: `external:${subscription.id}:${event.uid ?? String(index)}`,
      kind: "external",
      title: event.title,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      description: event.description,
      location: event.location,
      taskId: null,
      projectId: null,
      workspaceId: null,
      subscriptionId: subscription.id,
      color: subscription.color,
      url: event.url,
    };
  }

  async listEvents(
    userId: string,
    query: CalendarEventsQueryInput = {},
  ): Promise<CalendarEventsResponse> {
    const fromValue = unwrap(validateCalendarFrom(query.from));
    const toValue = unwrap(validateCalendarTo(query.to));
    const workspaceId = unwrap(validateCalendarWorkspaceId(query.workspaceId));
    const projectIds = unwrap(validateCalendarProjectIds(query.projectIds));
    const includeArchived = this.parseOptionalBoolean(query.includeArchived);
    const refresh = this.parseOptionalBoolean(query.refresh);

    const now = this.now();
    const defaultFrom = new Date(now.getTime() - CALENDAR_RANGE_PAST_DAYS * DAY_MS);
    const defaultTo = new Date(now.getTime() + CALENDAR_RANGE_FUTURE_DAYS * DAY_MS);
    const from = fromValue ?? formatDateOnlyUtc(defaultFrom);
    const to = toValue ?? formatDateOnlyUtc(defaultTo);
    const rangeStart = rangeStartInstant(from);
    const rangeEnd = rangeEndInstant(to);
    if (
      Number.isNaN(rangeStart.getTime()) ||
      Number.isNaN(rangeEnd.getTime()) ||
      rangeEnd.getTime() <= rangeStart.getTime()
    ) {
      return invalidInput();
    }

    if (workspaceId !== null) {
      const workspace = this.db
        .prepare("SELECT id FROM workspaces WHERE id = ?")
        .get(workspaceId) as { id: string } | undefined;
      if (!workspace) {
        throw new CalendarError("workspace_not_found", 404);
      }
      const membership = this.db
        .prepare("SELECT 1 AS member FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, userId);
      if (!membership) {
        throw new CalendarError("workspace_not_found", 404);
      }
    }

    const events: CalendarEventDto[] = [];
    const warnings: CalendarSubscriptionWarningDto[] = [];

    const taskRows = this.getVisibleTaskRows(userId, { workspaceId, projectIds, includeArchived });
    for (const row of taskRows) {
      const times = parseTaskEventTimes(row.due_date, row.due_time);
      if (!times || !taskDueInRange(times, rangeStart, rangeEnd)) {
        continue;
      }
      const description = row.description.trim();
      events.push({
        id: `task:${row.id}`,
        kind: "task",
        title: taskSummary(row),
        start: times.start.toISOString(),
        end: times.end.toISOString(),
        allDay: times.allDay,
        description: description.length > 0 ? description : null,
        location: row.address,
        taskId: row.id,
        completedAt: row.completed_at,
        projectId: row.project_id,
        workspaceId: row.workspace_id,
        subscriptionId: null,
        color: row.project_color,
        url: null,
      });
    }

    const subscriptions = this.db
      .prepare(
        `${SUBSCRIPTION_SELECT}WHERE user_id = ? AND enabled = 1 ORDER BY created_at ASC, id ASC`,
      )
      .all(userId) as unknown as SubscriptionRow[];
    const loaded: (LoadedSubscriptionEvents | undefined)[] = Array.from(
      { length: subscriptions.length },
      () => undefined,
    );
    let nextSubscriptionIndex = 0;
    const loadNextSubscription = async (): Promise<void> => {
      for (;;) {
        const index = nextSubscriptionIndex;
        nextSubscriptionIndex += 1;
        const subscription = subscriptions[index];
        if (!subscription) {
          return;
        }
        loaded[index] = await this.loadSubscriptionEvents(subscription, refresh);
      }
    };
    const workerCount = Math.min(CALENDAR_SUBSCRIPTION_FETCH_CONCURRENCY, subscriptions.length);
    const workers = Array.from({ length: workerCount }, () => loadNextSubscription());
    await Promise.all(workers);
    for (let index = 0; index < subscriptions.length; index += 1) {
      const subscription = subscriptions[index];
      const result = loaded[index];
      if (!subscription || !result) {
        continue;
      }
      warnings.push(...result.warnings);
      result.events.forEach((event, eventIndex) => {
        const start = new Date(event.start);
        const end = new Date(event.end);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
          return;
        }
        if (!overlapsRange(start, end, rangeStart, rangeEnd)) {
          return;
        }
        events.push(this.toExternalEventDto(subscription, event, eventIndex));
      });
    }

    events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
    return { events, from, to, warnings };
  }

  async refreshSubscription(
    userId: string,
    subscriptionId: string,
    workspaceId?: unknown,
  ): Promise<CalendarSubscriptionRefreshResponse> {
    this.assertCanWriteCalendar(userId, workspaceId);
    const subscription = this.getSubscriptionRow(userId, subscriptionId);
    if (!subscription) {
      throw new CalendarError("subscription_not_found", 404);
    }
    let text: string;
    try {
      text = await safeFetchCalendar(subscription.url, this.fetchOptions);
    } catch {
      throw new CalendarError("calendar_fetch_failed", 502);
    }
    if (!isCalendarIcsText(text)) {
      throw new CalendarError("calendar_fetch_failed", 502);
    }
    let parsed: ParsedCalendarEvent[];
    try {
      parsed = parseICS(text);
    } catch {
      throw new CalendarError("calendar_fetch_failed", 502);
    }
    this.setCachedEvents(subscription.id, subscription.url, parsed, this.nowMs());
    const events = parsed
      .map((event, index) => this.toExternalEventDto(subscription, event, index))
      .sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
    return { subscriptionId: subscription.id, events };
  }
}
