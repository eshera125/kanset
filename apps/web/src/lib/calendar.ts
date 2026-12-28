import {
  validateCalendarFeedTokenLabel,
  validateCalendarSubscriptionColor,
  validateCalendarSubscriptionEnabled,
  validateCalendarSubscriptionName,
  validateCalendarSubscriptionUrl,
} from "@kanset/shared";
import type {
  CalendarEventDto,
  CalendarEventKind,
  CalendarFeedTokenDto,
  CalendarSubscriptionDto,
  CalendarSubscriptionWarningDto,
  CreateCalendarFeedTokenResponse,
  CreateCalendarSubscriptionRequest,
  SavedViewDto,
  TaskDto,
  ValidationResult,
} from "@kanset/shared";
import { isDueDateOverdue } from "./format";

export type CalendarViewScope = Pick<
  SavedViewDto,
  "id" | "scopeKind" | "scopeProjectIds" | "updatedAt"
>;

export const calendarScopeKey = (projectId: string, view: CalendarViewScope | null): string => {
  if (!view) {
    return `project:${projectId}`;
  }
  const scopeProjects = [...view.scopeProjectIds].sort().join(",");
  return `view:${view.id}:${view.scopeKind}:${scopeProjects}:${view.updatedAt}`;
};

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

export interface CalendarMonth {
  year: number;
  month: number;
}

export interface CalendarDayCell {
  date: string;
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

export interface CalendarDayGroup {
  date: string;
  tasks: TaskDto[];
}

export interface CalendarTaskGroups {
  scheduled: CalendarDayGroup[];
  unscheduled: TaskDto[];
}

export const MONTH_LABELS_RU: readonly string[] = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
];

export const WEEKDAY_LABELS_MONDAY: readonly string[] = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const pad2 = (value: number): string => String(value).padStart(2, "0");

export const toIsoDate = (year: number, month: number, day: number): string =>
  `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;

export const parseIsoDate = (value: string | null | undefined): CalendarDateParts | null => {
  if (!value) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
};

export const todayIsoDate = (now: Date = new Date()): string =>
  toIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());

export const monthOfDate = (
  iso: string | null | undefined,
  fallback: Date = new Date(),
): CalendarMonth => {
  const parts = parseIsoDate(iso);
  if (parts) {
    return { year: parts.year, month: parts.month };
  }
  return { year: fallback.getFullYear(), month: fallback.getMonth() + 1 };
};

export const addMonths = (month: CalendarMonth, delta: number): CalendarMonth => {
  const total = month.year * 12 + (month.month - 1) + delta;
  const year = Math.floor(total / 12);
  const monthIndex = ((total % 12) + 12) % 12;
  return { year, month: monthIndex + 1 };
};

export const daysInMonth = (year: number, month: number): number =>
  new Date(year, month, 0).getDate();

export const formatMonthLabel = (month: CalendarMonth): string =>
  `${MONTH_LABELS_RU[month.month - 1] ?? ""} ${month.year}`.trim();

export const calendarAgendaGroups = <T extends { date: string }>(
  groups: readonly T[],
  month: CalendarMonth,
  selectedDate: string | null,
): T[] => {
  const selected = parseIsoDate(selectedDate);
  const activeDate =
    selected && selected.year === month.year && selected.month === month.month
      ? selectedDate
      : null;
  return groups.filter((group) => {
    const date = parseIsoDate(group.date);
    return (
      date !== null &&
      date.year === month.year &&
      date.month === month.month &&
      (activeDate === null || group.date === activeDate)
    );
  });
};

export const buildMonthGrid = (
  anchor: CalendarMonth,
  options: { todayIso?: string; weekStartsOn?: number } = {},
): CalendarDayCell[] => {
  const weekStartsOn = options.weekStartsOn ?? 1;
  const first = new Date(anchor.year, anchor.month - 1, 1);
  const offset = (first.getDay() - weekStartsOn + 7) % 7;
  const cells: CalendarDayCell[] = [];
  for (let index = 0; index < 42; index += 1) {
    const current = new Date(anchor.year, anchor.month - 1, 1 - offset + index);
    const date = toIsoDate(current.getFullYear(), current.getMonth() + 1, current.getDate());
    cells.push({
      date,
      year: current.getFullYear(),
      month: current.getMonth() + 1,
      day: current.getDate(),
      inMonth: current.getFullYear() === anchor.year && current.getMonth() === anchor.month - 1,
      isToday: options.todayIso === date,
    });
  }
  return cells;
};

const compareCalendarTasks = (left: TaskDto, right: TaskDto): number => {
  const leftTime = left.dueTime ? left.dueTime.slice(0, 5) : "";
  const rightTime = right.dueTime ? right.dueTime.slice(0, 5) : "";
  if (leftTime !== rightTime) {
    if (!leftTime) {
      return 1;
    }
    if (!rightTime) {
      return -1;
    }
    return leftTime < rightTime ? -1 : 1;
  }
  const positionComparison = left.position - right.position;
  if (positionComparison !== 0) {
    return positionComparison;
  }
  const humanComparison = left.humanId.localeCompare(right.humanId);
  if (humanComparison !== 0) {
    return humanComparison;
  }
  return left.id.localeCompare(right.id);
};

export const groupTasksByDueDate = (tasks: readonly TaskDto[]): CalendarDayGroup[] => {
  const buckets = new Map<string, TaskDto[]>();
  for (const task of tasks) {
    const parts = parseIsoDate(task.dueDate);
    if (!parts) {
      continue;
    }
    const key = toIsoDate(parts.year, parts.month, parts.day);
    const list = buckets.get(key);
    if (list) {
      list.push(task);
    } else {
      buckets.set(key, [task]);
    }
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, list]) => ({ date, tasks: [...list].sort(compareCalendarTasks) }));
};

export const splitCalendarTasks = (tasks: readonly TaskDto[]): CalendarTaskGroups => {
  const scheduled = groupTasksByDueDate(tasks);
  if (scheduled.length === 0) {
    return { scheduled, unscheduled: [...tasks] };
  }
  const scheduledIds = new Set<string>();
  for (const group of scheduled) {
    for (const task of group.tasks) {
      scheduledIds.add(task.id);
    }
  }
  const unscheduled = tasks.filter((task) => !scheduledIds.has(task.id));
  return { scheduled, unscheduled };
};

export const tasksForMonth = (
  tasks: readonly TaskDto[],
  month: CalendarMonth,
): CalendarDayGroup[] =>
  groupTasksByDueDate(tasks).filter((group) => {
    const parts = parseIsoDate(group.date);
    return parts !== null && parts.year === month.year && parts.month === month.month;
  });

export interface CalendarRange {
  from: string;
  to: string;
}

export const monthRange = (month: CalendarMonth): CalendarRange => ({
  from: toIsoDate(month.year, month.month, 1),
  to: toIsoDate(month.year, month.month, daysInMonth(month.year, month.month)),
});

export const monthGridRange = (
  anchor: CalendarMonth,
  options: { todayIso?: string; weekStartsOn?: number } = {},
): CalendarRange => {
  const grid = buildMonthGrid(anchor, options);
  const first = grid[0];
  const last = grid[grid.length - 1];
  if (!first || !last) {
    return monthRange(anchor);
  }
  return { from: first.date, to: last.date };
};

export interface CalendarEventDayGroup {
  date: string;
  events: CalendarEventDto[];
}

export const CALENDAR_EVENT_KIND_LABELS: Record<CalendarEventKind, string> = {
  task: "Задача",
  external: "Внешнее",
};

export const calendarEventKindLabel = (kind: CalendarEventKind): string =>
  CALENDAR_EVENT_KIND_LABELS[kind];

const MS_PER_DAY = 86_400_000;
const MAX_EVENT_SPANNING_DAYS = 366;
const CALENDAR_COLOR_PATTERN =
  /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|[a-z]{3,20})$/i;

const utcDayStartMs = (date: Date): number =>
  Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

const parseUtcDayStartMs = (isoDate: string): number | null => {
  const parts = parseIsoDate(isoDate);
  if (!parts) {
    return null;
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day);
};

const parseRangeBounds = (range?: CalendarRange): { fromMs: number; toMs: number } | null => {
  if (!range) {
    return null;
  }
  const fromMs = parseUtcDayStartMs(range.from);
  const toMs = parseUtcDayStartMs(range.to);
  if (fromMs === null || toMs === null) {
    return null;
  }
  return { fromMs, toMs };
};

const utcDateOnly = (date: Date): string =>
  toIsoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());

const eventDayDates = (
  event: CalendarEventDto,
  bounds?: { fromMs: number; toMs: number } | null,
): string[] => {
  const startMs = Date.parse(event.start);
  if (Number.isNaN(startMs)) {
    return [];
  }
  const startDate = new Date(startMs);
  const firstDayMs = utcDayStartMs(startDate);
  let lastDayMs = firstDayMs;
  const endMs = Date.parse(event.end);
  if (!Number.isNaN(endMs) && endMs > startMs) {
    const endDate = new Date(endMs);
    const endDayMs = utcDayStartMs(endDate);
    lastDayMs = endDayMs;
    if (event.allDay) {
      lastDayMs = endDayMs - MS_PER_DAY;
    } else {
      const endsAtMidnight =
        endDate.getUTCHours() === 0 &&
        endDate.getUTCMinutes() === 0 &&
        endDate.getUTCSeconds() === 0 &&
        endDate.getUTCMilliseconds() === 0;
      if (endsAtMidnight && endDayMs > firstDayMs) {
        lastDayMs = endDayMs - MS_PER_DAY;
      }
    }
    if (lastDayMs < firstDayMs) {
      lastDayMs = firstDayMs;
    }
  }
  const clampedFirstMs = bounds ? Math.max(firstDayMs, bounds.fromMs) : firstDayMs;
  const clampedLastMs = bounds ? Math.min(lastDayMs, bounds.toMs) : lastDayMs;
  if (clampedLastMs < clampedFirstMs) {
    return [];
  }
  const days: string[] = [];
  for (
    let cursor = clampedFirstMs;
    cursor <= clampedLastMs && days.length < MAX_EVENT_SPANNING_DAYS;
    cursor += MS_PER_DAY
  ) {
    days.push(utcDateOnly(new Date(cursor)));
  }
  return days;
};

const compareCalendarEvents = (left: CalendarEventDto, right: CalendarEventDto): number => {
  if (left.allDay !== right.allDay) {
    return left.allDay ? -1 : 1;
  }
  const leftStart = Date.parse(left.start);
  const rightStart = Date.parse(right.start);
  const leftMs = Number.isNaN(leftStart) ? Number.MAX_SAFE_INTEGER : leftStart;
  const rightMs = Number.isNaN(rightStart) ? Number.MAX_SAFE_INTEGER : rightStart;
  if (leftMs !== rightMs) {
    return leftMs - rightMs;
  }
  const titleComparison = left.title.localeCompare(right.title);
  if (titleComparison !== 0) {
    return titleComparison;
  }
  return left.id.localeCompare(right.id);
};

export const groupCalendarEventsByDay = (
  events: readonly CalendarEventDto[],
  range?: CalendarRange,
): CalendarEventDayGroup[] => {
  const bounds = parseRangeBounds(range);
  const buckets = new Map<string, CalendarEventDto[]>();
  for (const event of events) {
    for (const date of eventDayDates(event, bounds)) {
      const list = buckets.get(date);
      if (list) {
        list.push(event);
      } else {
        buckets.set(date, [event]);
      }
    }
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, list]) => ({ date, events: [...list].sort(compareCalendarEvents) }));
};

export const countEventsInMonth = (
  dayGroups: readonly CalendarEventDayGroup[],
  month: CalendarMonth,
): number => {
  const monthPrefix = toIsoDate(month.year, month.month, 1).slice(0, 7);
  const uniqueIds = new Set<string>();
  for (const group of dayGroups) {
    if (!group.date.startsWith(monthPrefix)) {
      continue;
    }
    for (const event of group.events) {
      uniqueIds.add(event.id);
    }
  }
  return uniqueIds.size;
};

const formatUtcTime = (date: Date): string =>
  `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;

export const isCalendarTaskOverdue = (event: CalendarEventDto, now: Date = new Date()): boolean => {
  if (event.kind !== "task" || event.completedAt) {
    return false;
  }
  const startMs = Date.parse(event.start);
  if (Number.isNaN(startMs)) {
    return false;
  }
  const startDate = new Date(startMs);
  const dueDate = utcDateOnly(startDate);
  if (event.allDay) {
    return isDueDateOverdue(dueDate, null, now);
  }
  return isDueDateOverdue(dueDate, formatUtcTime(startDate), now);
};

const formatUtcDayMonth = (date: Date): string =>
  `${pad2(date.getUTCDate())}.${pad2(date.getUTCMonth() + 1)}`;

export const formatCalendarEventShortTime = (event: CalendarEventDto): string => {
  if (event.allDay) return "Весь день";
  const start = Date.parse(event.start);
  return Number.isNaN(start) ? "" : formatUtcTime(new Date(start));
};

export const formatCalendarEventTime = (event: CalendarEventDto): string => {
  const startMs = Date.parse(event.start);
  if (Number.isNaN(startMs)) {
    return "";
  }
  if (event.allDay) {
    return "Весь день";
  }
  const startDate = new Date(startMs);
  const endMs = Date.parse(event.end);
  if (Number.isNaN(endMs) || endMs <= startMs) {
    return formatUtcTime(startDate);
  }
  const endDate = new Date(endMs);
  const sameDay =
    startDate.getUTCFullYear() === endDate.getUTCFullYear() &&
    startDate.getUTCMonth() === endDate.getUTCMonth() &&
    startDate.getUTCDate() === endDate.getUTCDate();
  if (sameDay) {
    return `${formatUtcTime(startDate)}–${formatUtcTime(endDate)}`;
  }
  return `${formatUtcDayMonth(startDate)} ${formatUtcTime(startDate)} – ${formatUtcDayMonth(
    endDate,
  )} ${formatUtcTime(endDate)}`;
};

export const safeCalendarColor = (color: string | null | undefined): string | null => {
  if (!color) {
    return null;
  }
  const value = color.trim();
  return CALENDAR_COLOR_PATTERN.test(value) ? value : null;
};

export const safeCalendarEventUrl = (url: string | null | undefined): string | null => {
  if (!url) {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
};

export const toPublicFeedUrl = (feedUrl: string, origin?: string | null): string => {
  const trimmed = feedUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const normalizedOrigin = origin?.trim() ?? "";
  if (trimmed.startsWith("/") && /^https?:\/\//i.test(normalizedOrigin)) {
    return `${normalizedOrigin.replace(/\/+$/, "")}${trimmed}`;
  }
  return trimmed;
};

export interface CalendarEventsQueryInput {
  from?: string;
  to?: string;
  workspaceId?: string;
  projectIds?: string[];
  includeArchived?: boolean;
  refresh?: boolean;
}

export const buildCalendarEventsQuery = (input: CalendarEventsQueryInput): URLSearchParams => {
  const query = new URLSearchParams();
  if (input.from) {
    query.set("from", input.from);
  }
  if (input.to) {
    query.set("to", input.to);
  }
  if (input.workspaceId) {
    query.set("workspaceId", input.workspaceId);
  }
  if (input.projectIds && input.projectIds.length > 0) {
    query.set("projectIds", input.projectIds.join(","));
  }
  if (input.includeArchived) {
    query.set("includeArchived", "true");
  }
  if (input.refresh) {
    query.set("refresh", "true");
  }
  return query;
};

export interface CalendarSubscriptionFormDraft {
  name: string;
  url: string;
  color: string;
  enabled: boolean;
}

export type CalendarSubscriptionEditorState =
  | { readonly mode: "create" }
  | { readonly mode: "edit"; readonly subscription: CalendarSubscriptionDto }
  | null;

export interface CalendarSubscriptionEditorSnapshot {
  editor: CalendarSubscriptionEditorState;
  draft: CalendarSubscriptionFormDraft;
}

export interface CalendarSubscriptionLockState {
  readonly busyIds: readonly string[];
  readonly editorSaving: boolean;
}

export const createSubscriptionLockState = (): CalendarSubscriptionLockState => ({
  busyIds: [],
  editorSaving: false,
});

export const isSubscriptionBusy = (state: CalendarSubscriptionLockState): boolean =>
  state.editorSaving || state.busyIds.length > 0;

export const isSubscriptionIdBusy = (
  state: CalendarSubscriptionLockState,
  subscriptionId: string,
): boolean => state.busyIds.includes(subscriptionId);

export const canStartSubscriptionOperation = (state: CalendarSubscriptionLockState): boolean =>
  !isSubscriptionBusy(state);

export const beginSubscriptionOperation = (
  state: CalendarSubscriptionLockState,
  subscriptionId: string,
): CalendarSubscriptionLockState | null =>
  canStartSubscriptionOperation(state)
    ? { ...state, busyIds: [...state.busyIds, subscriptionId] }
    : null;

export const finishSubscriptionOperation = (
  state: CalendarSubscriptionLockState,
  subscriptionId: string,
): CalendarSubscriptionLockState => ({
  ...state,
  busyIds: state.busyIds.filter((id) => id !== subscriptionId),
});

export const beginSubscriptionEditorSave = (
  state: CalendarSubscriptionLockState,
): CalendarSubscriptionLockState | null =>
  canStartSubscriptionOperation(state) ? { ...state, editorSaving: true } : null;

export const finishSubscriptionEditorSave = (
  state: CalendarSubscriptionLockState,
): CalendarSubscriptionLockState => ({ ...state, editorSaving: false });

export interface SubscriptionLockController {
  getState: () => CalendarSubscriptionLockState;
  setState: (next: CalendarSubscriptionLockState) => void;
}

export type SubscriptionLockTarget =
  { readonly kind: "subscription"; readonly id: string } | { readonly kind: "editor" };

export const runLockedSubscriptionOperation = async (
  controller: SubscriptionLockController,
  target: SubscriptionLockTarget,
  operation: () => Promise<void>,
): Promise<boolean> => {
  const current = controller.getState();
  const next =
    target.kind === "editor"
      ? beginSubscriptionEditorSave(current)
      : beginSubscriptionOperation(current, target.id);
  if (!next) {
    return false;
  }
  controller.setState(next);
  try {
    await operation();
    return true;
  } finally {
    const latest = controller.getState();
    controller.setState(
      target.kind === "editor"
        ? finishSubscriptionEditorSave(latest)
        : finishSubscriptionOperation(latest, target.id),
    );
  }
};

export const syncSubscriptionEditorWithUpdate = (
  state: CalendarSubscriptionEditorSnapshot,
  updated: CalendarSubscriptionDto,
): CalendarSubscriptionEditorSnapshot => {
  if (state.editor?.mode !== "edit" || state.editor.subscription.id !== updated.id) {
    return state;
  }
  return {
    editor: { mode: "edit", subscription: updated },
    draft: { ...state.draft, enabled: updated.enabled },
  };
};

export type CalendarFeedTokenLockTarget =
  { readonly kind: "create" } | { readonly kind: "revoke"; readonly id: string };

export interface CalendarFeedTokenLockState {
  readonly active: CalendarFeedTokenLockTarget | null;
}

export const createCalendarFeedTokenLockState = (): CalendarFeedTokenLockState => ({
  active: null,
});

export const isCalendarFeedTokenBusy = (state: CalendarFeedTokenLockState): boolean =>
  state.active !== null;

export const canStartCalendarFeedTokenOperation = (state: CalendarFeedTokenLockState): boolean =>
  !isCalendarFeedTokenBusy(state);

export const isCalendarFeedTokenIdBusy = (
  state: CalendarFeedTokenLockState,
  tokenId: string,
): boolean => state.active?.kind === "revoke" && state.active.id === tokenId;

export const beginCalendarFeedTokenOperation = (
  state: CalendarFeedTokenLockState,
  target: CalendarFeedTokenLockTarget,
): CalendarFeedTokenLockState | null =>
  canStartCalendarFeedTokenOperation(state) ? { active: target } : null;

export const finishCalendarFeedTokenOperation = (
  state: CalendarFeedTokenLockState,
): CalendarFeedTokenLockState => {
  if (state.active === null) {
    return state;
  }
  return { active: null };
};

export interface CalendarFeedTokenLockController {
  getState: () => CalendarFeedTokenLockState;
  setState: (next: CalendarFeedTokenLockState) => void;
}

export const runLockedCalendarFeedTokenOperation = async (
  controller: CalendarFeedTokenLockController,
  target: CalendarFeedTokenLockTarget,
  operation: () => Promise<void>,
): Promise<boolean> => {
  const next = beginCalendarFeedTokenOperation(controller.getState(), target);
  if (!next) {
    return false;
  }
  controller.setState(next);
  try {
    await operation();
    return true;
  } finally {
    controller.setState(finishCalendarFeedTokenOperation(controller.getState()));
  }
};

export const applyFeedTokenRevokeToCreatedToken = (
  current: CreateCalendarFeedTokenResponse | null,
  revoked: CalendarFeedTokenDto,
): CreateCalendarFeedTokenResponse | null =>
  current && current.token.id === revoked.id ? null : current;

export const validateCalendarFeedTokenLabelInput = (
  label: string,
): ValidationResult<string | null> => validateCalendarFeedTokenLabel(label);

export const validateCalendarSubscriptionForm = (
  draft: CalendarSubscriptionFormDraft,
): ValidationResult<CreateCalendarSubscriptionRequest> => {
  const name = validateCalendarSubscriptionName(draft.name);
  if (!name.ok) {
    return name;
  }
  const url = validateCalendarSubscriptionUrl(draft.url);
  if (!url.ok) {
    return url;
  }
  const color = validateCalendarSubscriptionColor(draft.color);
  if (!color.ok) {
    return color;
  }
  const enabled = validateCalendarSubscriptionEnabled(draft.enabled);
  if (!enabled.ok) {
    return enabled;
  }
  return {
    ok: true,
    value: {
      name: name.value,
      url: url.value,
      color: color.value,
      enabled: enabled.value,
    },
  };
};

export const feedTokenStatusLabel = (token: Pick<CalendarFeedTokenDto, "revokedAt">): string =>
  token.revokedAt ? "Отозван" : "Активен";

export const feedTokenDisplayLabel = (token: Pick<CalendarFeedTokenDto, "label">): string =>
  token.label?.trim() || "Без названия";

const SUBSCRIPTION_WARNING_MESSAGES: Record<CalendarSubscriptionWarningDto["code"], string> = {
  fetch_failed: "не удалось загрузить внешний календарь",
  invalid_feed: "файл календаря некорректен",
};

export const calendarWarningMessage = (
  warning: CalendarSubscriptionWarningDto,
  subscriptionName?: string | null,
): string => {
  const label =
    subscriptionName && subscriptionName.trim().length > 0
      ? `«${subscriptionName.trim()}»`
      : warning.subscriptionId;
  const reason =
    warning.message && warning.message.trim().length > 0
      ? warning.message.trim()
      : SUBSCRIPTION_WARNING_MESSAGES[warning.code];
  return `Календарь ${label} не загружен: ${reason}.`;
};
