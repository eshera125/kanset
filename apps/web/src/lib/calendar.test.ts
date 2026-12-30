import { describe, expect, it } from "vitest";
import type {
  CalendarEventDto,
  CalendarFeedTokenDto,
  CalendarSubscriptionDto,
  CreateCalendarFeedTokenResponse,
  TaskDto,
} from "@kanset/shared";
import {
  addMonths,
  applyFeedTokenRevokeToCreatedToken,
  beginCalendarFeedTokenOperation,
  beginSubscriptionEditorSave,
  beginSubscriptionOperation,
  buildCalendarEventsQuery,
  buildMonthGrid,
  calendarAgendaGroups,
  calendarEventKindLabel,
  calendarScopeKey,
  calendarWarningMessage,
  canStartCalendarFeedTokenOperation,
  canStartSubscriptionOperation,
  countEventsInMonth,
  createCalendarFeedTokenLockState,
  createSubscriptionLockState,
  daysInMonth,
  feedTokenDisplayLabel,
  feedTokenStatusLabel,
  finishCalendarFeedTokenOperation,
  finishSubscriptionEditorSave,
  finishSubscriptionOperation,
  formatCalendarEventShortTime,
  formatCalendarEventTime,
  formatMonthLabel,
  groupCalendarEventsByDay,
  groupTasksByDueDate,
  isCalendarFeedTokenBusy,
  isCalendarFeedTokenIdBusy,
  isCalendarTaskOverdue,
  isSubscriptionBusy,
  isSubscriptionIdBusy,
  monthGridRange,
  monthOfDate,
  monthRange,
  parseIsoDate,
  runLockedCalendarFeedTokenOperation,
  runLockedSubscriptionOperation,
  safeCalendarColor,
  safeCalendarEventUrl,
  splitCalendarTasks,
  syncSubscriptionEditorWithUpdate,
  tasksForMonth,
  toIsoDate,
  toPublicFeedUrl,
  todayIsoDate,
  validateCalendarFeedTokenLabelInput,
  validateCalendarSubscriptionForm,
  type CalendarSubscriptionEditorSnapshot,
} from "./calendar";
import { isDueDateOverdue } from "./format";

const makeTask = (overrides: Partial<TaskDto> = {}): TaskDto => ({
  id: "t-1",
  projectId: "p-1",
  humanId: "PRJ-1",
  title: "Task",
  description: "",
  status: "todo",
  columnId: "col-1",
  priority: "none",
  color: null,
  pinned: false,
  coverVersion: null,
  coverUrl: null,
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "u-1",
  assignees: [],
  responsible: null,
  parentId: null,
  mirrorOfTaskId: null,
  position: 0,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  tags: [],
  tagIds: [],
  checklists: [],
  ...overrides,
});

describe("calendarAgendaGroups", () => {
  it("filters by month and selected day, including empty and stale selections", () => {
    const groups = [{ date: "2026-11-30" }, { date: "2026-12-01" }, { date: "2026-12-02" }];
    const month = { year: 2026, month: 12 };
    expect(calendarAgendaGroups(groups, month, null)).toEqual(groups.slice(1));
    expect(calendarAgendaGroups(groups, month, "2026-12-02")).toEqual([groups[2]]);
    expect(calendarAgendaGroups(groups, month, "2026-12-03")).toEqual([]);
    expect(calendarAgendaGroups(groups, month, "2026-11-30")).toEqual(groups.slice(1));
    expect(calendarAgendaGroups(groups, month, "invalid")).toEqual(groups.slice(1));
  });
});

const makeEvent = (overrides: Partial<CalendarEventDto> = {}): CalendarEventDto => ({
  id: "e-1",
  kind: "task",
  title: "Event",
  start: "2026-12-26T09:00:00.000Z",
  end: "2026-12-26T10:00:00.000Z",
  allDay: false,
  description: null,
  location: null,
  taskId: "t-1",
  projectId: "p-1",
  workspaceId: "w-1",
  subscriptionId: null,
  color: null,
  url: null,
  ...overrides,
});

describe("calendar helpers", () => {
  it("marks overdue task events in the workspace calendar", () => {
    const now = new Date(2026, 11, 28, 12, 0);
    expect(isCalendarTaskOverdue(makeEvent({ completedAt: "2026-12-27T12:00:00.000Z" }), now)).toBe(
      false,
    );
    expect(
      isCalendarTaskOverdue(
        makeEvent({ kind: "task", allDay: true, start: "2026-12-27T00:00:00.000Z" }),
        now,
      ),
    ).toBe(true);
    expect(
      isCalendarTaskOverdue(
        makeEvent({ kind: "task", allDay: true, start: "2026-12-28T00:00:00.000Z" }),
        now,
      ),
    ).toBe(false);
    expect(
      isCalendarTaskOverdue(
        makeEvent({
          kind: "task",
          allDay: false,
          start: "2026-12-28T11:00:00.000Z",
        }),
        now,
      ),
    ).toBe(true);
    expect(
      isCalendarTaskOverdue(
        makeEvent({ kind: "external", allDay: true, start: "2026-12-27T00:00:00.000Z" }),
        now,
      ),
    ).toBe(false);
  });

  it("matches isDueDateOverdue for timed task events in the local wall-clock basis", () => {
    const timedEvent = makeEvent({
      kind: "task",
      allDay: false,
      start: "2026-12-28T10:00:00.000Z",
    });
    const beforeDue = new Date(2026, 11, 28, 9, 59, 0);
    const atDue = new Date(2026, 11, 28, 10, 0, 0);
    const afterDue = new Date(2026, 11, 28, 10, 30, 0);
    expect(isCalendarTaskOverdue(timedEvent, beforeDue)).toBe(
      isDueDateOverdue("2026-12-28", "10:00", beforeDue),
    );
    expect(isCalendarTaskOverdue(timedEvent, beforeDue)).toBe(false);
    expect(isCalendarTaskOverdue(timedEvent, atDue)).toBe(false);
    expect(isCalendarTaskOverdue(timedEvent, afterDue)).toBe(
      isDueDateOverdue("2026-12-28", "10:00", afterDue),
    );
    expect(isCalendarTaskOverdue(timedEvent, afterDue)).toBe(true);
    expect(
      isCalendarTaskOverdue(makeEvent({ kind: "task", allDay: false, start: "invalid" }), afterDue),
    ).toBe(false);

    const offsetEvent = makeEvent({
      kind: "task",
      allDay: false,
      start: "2026-12-28T10:00:00+03:00",
    });
    expect(isCalendarTaskOverdue(offsetEvent, beforeDue)).toBe(
      isDueDateOverdue("2026-12-28", "07:00", beforeDue),
    );
    expect(isCalendarTaskOverdue(offsetEvent, beforeDue)).toBe(true);
  });
  it("formats and parses local date-only values without UTC shifts", () => {
    expect(todayIsoDate(new Date(2026, 11, 26, 23, 30))).toBe("2026-12-26");
    expect(todayIsoDate(new Date(2026, 0, 5, 0, 5))).toBe("2026-01-05");
    expect(toIsoDate(2026, 3, 7)).toBe("2026-03-07");
    expect(parseIsoDate("2026-12-26")).toEqual({ year: 2026, month: 12, day: 26 });
    expect(parseIsoDate("2026-12-26T23:59:00.000Z")).toEqual({ year: 2026, month: 12, day: 26 });
    expect(parseIsoDate("2026-02-30")).toBeNull();
    expect(parseIsoDate("not-a-date")).toBeNull();
    expect(parseIsoDate(null)).toBeNull();
  });

  it("navigates months across year boundaries", () => {
    expect(addMonths({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(addMonths({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(addMonths({ year: 2026, month: 6 }, -13)).toEqual({ year: 2025, month: 5 });
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(formatMonthLabel({ year: 2026, month: 12 })).toBe("Декабрь 2026");
  });

  it("resolves month from ISO date or fallback", () => {
    const fallback = new Date(2026, 4, 15);
    expect(monthOfDate("2027-01-09", fallback)).toEqual({ year: 2027, month: 1 });
    expect(monthOfDate("bad-date", fallback)).toEqual({ year: 2026, month: 5 });
    expect(monthOfDate(null, fallback)).toEqual({ year: 2026, month: 5 });
  });

  it("builds a six-week Monday-first month grid", () => {
    const grid = buildMonthGrid({ year: 2026, month: 12 }, { todayIso: "2026-12-26" });
    expect(grid).toHaveLength(42);
    expect(grid[0]).toMatchObject({ date: "2026-11-30", inMonth: false, isToday: false });
    expect(grid[1]).toMatchObject({ date: "2026-12-01", inMonth: true, isToday: false });
    expect(grid[41]).toMatchObject({ date: "2027-01-10", inMonth: false });
    const today = grid.find((cell) => cell.date === "2026-12-26");
    expect(today).toMatchObject({ inMonth: true, isToday: true });
    expect(grid.filter((cell) => cell.inMonth)).toHaveLength(31);
  });

  it("groups tasks by due date ordered by date and time", () => {
    const allDay = makeTask({
      id: "all-day",
      humanId: "PRJ-2",
      dueDate: "2026-12-26",
      position: 0,
    });
    const late = makeTask({
      id: "late",
      humanId: "PRJ-3",
      dueDate: "2026-12-26",
      dueTime: "18:30",
      position: 1,
    });
    const early = makeTask({
      id: "early",
      humanId: "PRJ-1",
      dueDate: "2026-12-26",
      dueTime: "09:15",
      position: 2,
    });
    const next = makeTask({ id: "next", humanId: "PRJ-4", dueDate: "2026-12-27" });
    const undated = makeTask({ id: "undated", humanId: "PRJ-5", dueDate: null });
    const bad = makeTask({ id: "bad", humanId: "PRJ-6", dueDate: "oops" });

    const groups = groupTasksByDueDate([allDay, next, late, undated, early, bad]);
    expect(groups.map((group) => group.date)).toEqual(["2026-12-26", "2026-12-27"]);
    expect(groups[0]?.tasks.map((task) => task.id)).toEqual(["early", "late", "all-day"]);
    expect(groups[1]?.tasks.map((task) => task.id)).toEqual(["next"]);

    const split = splitCalendarTasks([allDay, next, undated, bad]);
    expect(split.scheduled).toHaveLength(2);
    expect(split.unscheduled.map((task) => task.id)).toEqual(["undated", "bad"]);
  });

  it("filters grouped tasks by month", () => {
    const december = makeTask({ id: "dec", dueDate: "2026-12-31" });
    const january = makeTask({ id: "jan", dueDate: "2027-01-01" });
    expect(
      tasksForMonth([december, january], { year: 2026, month: 12 }).map((g) => g.date),
    ).toEqual(["2026-12-31"]);
    expect(tasksForMonth([december, january], { year: 2027, month: 1 }).map((g) => g.date)).toEqual(
      ["2027-01-01"],
    );
  });

  it("builds deterministic calendar scope keys and distinguishes view changes", () => {
    expect(calendarScopeKey("p-1", null)).toBe("project:p-1");
    expect(calendarScopeKey("p-2", null)).not.toBe(calendarScopeKey("p-1", null));

    const viewA = calendarScopeKey("p-1", {
      id: "v-1",
      scopeKind: "selected_projects",
      scopeProjectIds: ["p-2", "p-1"],
      updatedAt: "2026-12-26T10:00:00.000Z",
    });
    const viewAReordered = calendarScopeKey("p-1", {
      id: "v-1",
      scopeKind: "selected_projects",
      scopeProjectIds: ["p-1", "p-2"],
      updatedAt: "2026-12-26T10:00:00.000Z",
    });
    const viewB = calendarScopeKey("p-1", {
      id: "v-2",
      scopeKind: "selected_projects",
      scopeProjectIds: ["p-1", "p-2"],
      updatedAt: "2026-12-26T10:00:00.000Z",
    });
    const viewAUpdated = calendarScopeKey("p-1", {
      id: "v-1",
      scopeKind: "selected_projects",
      scopeProjectIds: ["p-1", "p-2"],
      updatedAt: "2026-12-26T10:05:00.000Z",
    });
    const viewAWorkspace = calendarScopeKey("p-1", {
      id: "v-1",
      scopeKind: "workspace",
      scopeProjectIds: [],
      updatedAt: "2026-12-26T10:00:00.000Z",
    });

    expect(viewA).toBe(viewAReordered);
    expect(viewA).not.toBe(calendarScopeKey("p-1", null));
    expect(viewA).not.toBe(viewB);
    expect(viewA).not.toBe(viewAUpdated);
    expect(viewA).not.toBe(viewAWorkspace);
  });

  it("computes inclusive month and visible grid ranges", () => {
    expect(monthRange({ year: 2026, month: 12 })).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(monthRange({ year: 2024, month: 2 })).toEqual({
      from: "2024-02-01",
      to: "2024-02-29",
    });
    expect(monthRange({ year: 2026, month: 2 })).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });

    const grid = buildMonthGrid({ year: 2026, month: 12 });
    const range = monthGridRange({ year: 2026, month: 12 });
    expect(range).toEqual({ from: "2026-11-30", to: "2027-01-10" });
    expect(range.from).toBe(grid[0]?.date);
    expect(range.to).toBe(grid[41]?.date);
    expect(grid.every((cell) => cell.date >= range.from && cell.date <= range.to)).toBe(true);

    expect(monthGridRange({ year: 2026, month: 6 })).toEqual({
      from: "2026-06-01",
      to: "2026-07-12",
    });
    expect(monthGridRange({ year: 2026, month: 2 })).toEqual({
      from: "2026-01-26",
      to: "2026-03-08",
    });
  });

  it("groups events by UTC day with all-day and multi-day handling", () => {
    const allDay = makeEvent({
      id: "all-day",
      allDay: true,
      title: "Отпуск",
      start: "2026-12-26T00:00:00.000Z",
      end: "2026-12-28T00:00:00.000Z",
    });
    const early = makeEvent({
      id: "early",
      title: "Ранняя",
      start: "2026-12-26T09:00:00.000Z",
      end: "2026-12-26T10:00:00.000Z",
    });
    const sameTimeB = makeEvent({
      id: "b",
      title: "Бета",
      start: "2026-12-26T11:00:00.000Z",
      end: "2026-12-26T12:00:00.000Z",
    });
    const sameTimeA = makeEvent({
      id: "a",
      title: "Альфа",
      start: "2026-12-26T11:00:00.000Z",
      end: "2026-12-26T12:00:00.000Z",
    });
    const late = makeEvent({
      id: "late",
      title: "Поздняя",
      start: "2026-12-26T18:00:00.000Z",
      end: "2026-12-26T19:00:00.000Z",
    });
    const midnight = makeEvent({
      id: "midnight",
      title: "До полуночи",
      start: "2026-12-26T22:00:00.000Z",
      end: "2026-12-27T00:00:00.000Z",
    });
    const crossing = makeEvent({
      id: "cross",
      title: "Ночная",
      start: "2026-12-26T23:00:00.000Z",
      end: "2026-12-27T01:00:00.000Z",
    });
    const offset = makeEvent({
      id: "offset",
      title: "Смещение",
      start: "2026-12-26T23:30:00-02:00",
      end: "2026-12-27T01:30:00-02:00",
    });
    const bad = makeEvent({ id: "bad", title: "Плохая", start: "oops", end: "oops" });

    const groups = groupCalendarEventsByDay([
      late,
      allDay,
      sameTimeB,
      early,
      bad,
      midnight,
      crossing,
      sameTimeA,
      offset,
    ]);
    expect(groups.map((group) => group.date)).toEqual(["2026-12-26", "2026-12-27"]);
    expect(groups[0]?.events.map((event) => event.id)).toEqual([
      "all-day",
      "early",
      "a",
      "b",
      "late",
      "midnight",
      "cross",
    ]);
    expect(groups[1]?.events.map((event) => event.id)).toEqual(["all-day", "cross", "offset"]);
  });

  it("handles single-day all-day, id tie-break, invalid end and span cap", () => {
    const singleAllDay = makeEvent({
      id: "single-all-day",
      allDay: true,
      title: "Дедлайн",
      start: "2026-12-26T00:00:00.000Z",
      end: "2026-12-27T00:00:00.000Z",
    });
    const invalidEnd = makeEvent({
      id: "invalid-end",
      title: "Без конца",
      start: "2026-12-26T10:00:00.000Z",
      end: "not-a-date",
    });
    const tieB = makeEvent({
      id: "tie-b",
      title: "Одинаковое",
      start: "2026-12-26T12:00:00.000Z",
      end: "2026-12-26T13:00:00.000Z",
    });
    const tieA = makeEvent({
      id: "tie-a",
      title: "Одинаковое",
      start: "2026-12-26T12:00:00.000Z",
      end: "2026-12-26T13:00:00.000Z",
    });
    const groups = groupCalendarEventsByDay([tieB, invalidEnd, singleAllDay, tieA]);
    expect(groups.map((group) => group.date)).toEqual(["2026-12-26"]);
    expect(groups[0]?.events.map((event) => event.id)).toEqual([
      "single-all-day",
      "invalid-end",
      "tie-a",
      "tie-b",
    ]);
    expect(formatCalendarEventTime(invalidEnd)).toBe("10:00");

    const veryLong = makeEvent({
      id: "very-long",
      allDay: true,
      title: "Долгое",
      start: "2026-01-01T00:00:00.000Z",
      end: "2028-01-01T00:00:00.000Z",
    });
    expect(groupCalendarEventsByDay([veryLong])).toHaveLength(366);
  });

  it("clamps events to visible range and counts unique monthly events", () => {
    const longEvent = makeEvent({
      id: "long-over-year",
      kind: "external",
      allDay: true,
      title: "Многолетнее",
      start: "2025-01-01T00:00:00.000Z",
      end: "2028-01-01T00:00:00.000Z",
    });
    const multiDayInMonth = makeEvent({
      id: "multi-dec",
      allDay: true,
      title: "Спринт",
      start: "2026-12-10T00:00:00.000Z",
      end: "2026-12-13T00:00:00.000Z",
    });
    const gridOnlyNov = makeEvent({
      id: "nov-only",
      title: "Ноябрь",
      start: "2026-11-30T10:00:00.000Z",
      end: "2026-11-30T11:00:00.000Z",
    });
    const gridOnlyJan = makeEvent({
      id: "jan-only",
      title: "Январь",
      start: "2027-01-02T10:00:00.000Z",
      end: "2027-01-02T11:00:00.000Z",
    });
    const outsideBefore = makeEvent({
      id: "before",
      allDay: true,
      title: "Раньше",
      start: "2026-11-20T00:00:00.000Z",
      end: "2026-11-30T00:00:00.000Z",
    });
    const outsideAfter = makeEvent({
      id: "after",
      title: "Позже",
      start: "2027-01-11T00:00:00.000Z",
      end: "2027-01-12T00:00:00.000Z",
    });

    const month = { year: 2026, month: 12 };
    const range = monthGridRange(month);
    const groups = groupCalendarEventsByDay(
      [longEvent, multiDayInMonth, gridOnlyNov, gridOnlyJan, outsideBefore, outsideAfter],
      range,
    );

    expect(groups).toHaveLength(42);
    expect(groups[0]?.date).toBe("2026-11-30");
    expect(groups[41]?.date).toBe("2027-01-10");
    expect(groups.every((group) => group.date >= range.from && group.date <= range.to)).toBe(true);
    expect(groups.every((group) => group.events.some((event) => event.id === longEvent.id))).toBe(
      true,
    );
    expect(countEventsInMonth(groups, month)).toBe(2);
    expect(groupCalendarEventsByDay([outsideBefore], range)).toEqual([]);
    const invertedRange = { from: "2027-02-01", to: "2027-01-01" };
    expect(groupCalendarEventsByDay([longEvent], invertedRange)).toEqual([]);
    expect(countEventsInMonth([], month)).toBe(0);
  });

  it("formats event times, kind labels and safe colors/urls", () => {
    expect(formatCalendarEventShortTime(makeEvent())).toBe("09:00");
    expect(formatCalendarEventShortTime(makeEvent({ allDay: true }))).toBe("Весь день");
    expect(formatCalendarEventShortTime(makeEvent({ start: "bad" }))).toBe("");
    expect(formatCalendarEventTime(makeEvent({ allDay: true }))).toBe("Весь день");
    expect(formatCalendarEventTime(makeEvent())).toBe("09:00–10:00");
    expect(
      formatCalendarEventTime(
        makeEvent({
          start: "2026-12-26T23:00:00.000Z",
          end: "2026-12-27T01:00:00.000Z",
        }),
      ),
    ).toBe("26.12 23:00 – 27.12 01:00");
    expect(
      formatCalendarEventTime(
        makeEvent({
          start: "2026-12-26T09:00:00.000Z",
          end: "2026-12-26T09:00:00.000Z",
        }),
      ),
    ).toBe("09:00");
    expect(formatCalendarEventTime(makeEvent({ start: "bad" }))).toBe("");

    expect(calendarEventKindLabel("task")).toBe("Задача");
    expect(calendarEventKindLabel("external")).toBe("Внешнее");

    expect(safeCalendarColor("  #336699 ")).toBe("#336699");
    expect(safeCalendarColor("#abc")).toBe("#abc");
    expect(safeCalendarColor("red")).toBe("red");
    expect(safeCalendarColor(null)).toBeNull();
    expect(safeCalendarColor("url(javascript:alert(1))")).toBeNull();

    expect(safeCalendarEventUrl("https://example.com/event")).toBe("https://example.com/event");
    expect(safeCalendarEventUrl("http://example.com")).toBe("http://example.com");
    expect(safeCalendarEventUrl("javascript:alert(1)")).toBeNull();
    expect(safeCalendarEventUrl("data:text/html,test")).toBeNull();
    expect(safeCalendarEventUrl("not a url")).toBeNull();
    expect(safeCalendarEventUrl(null)).toBeNull();
  });

  it("validates feed token labels and subscription forms with shared validators", () => {
    expect(validateCalendarFeedTokenLabelInput("  Laptop ")).toEqual({
      ok: true,
      value: "Laptop",
    });
    expect(validateCalendarFeedTokenLabelInput("   ")).toEqual({ ok: true, value: null });
    expect(validateCalendarFeedTokenLabelInput("a".repeat(201)).ok).toBe(false);

    const valid = validateCalendarSubscriptionForm({
      name: "  Work ",
      url: " https://example.com/cal.ics ",
      color: " #336699 ",
      enabled: false,
    });
    expect(valid).toEqual({
      ok: true,
      value: {
        name: "Work",
        url: "https://example.com/cal.ics",
        color: "#336699",
        enabled: false,
      },
    });
    const emptyColor = validateCalendarSubscriptionForm({
      name: "Home",
      url: "http://example.com/cal.ics",
      color: "   ",
      enabled: true,
    });
    expect(emptyColor).toEqual({
      ok: true,
      value: { name: "Home", url: "http://example.com/cal.ics", color: null, enabled: true },
    });
    expect(
      validateCalendarSubscriptionForm({
        name: " ",
        url: "https://example.com",
        color: "",
        enabled: true,
      }),
    ).toEqual({ ok: false, error: "calendar_subscription_name_required" });
    expect(
      validateCalendarSubscriptionForm({
        name: "Work",
        url: "ftp://example.com/cal.ics",
        color: "",
        enabled: true,
      }),
    ).toEqual({ ok: false, error: "calendar_subscription_url_protocol" });
    expect(
      validateCalendarSubscriptionForm({
        name: "Work",
        url: "https://example.com/cal.ics",
        color: "a".repeat(33),
        enabled: true,
      }),
    ).toEqual({ ok: false, error: "calendar_subscription_color_too_long" });
  });

  it("builds public feed urls, event queries and warning text", () => {
    expect(toPublicFeedUrl("https://static.example/feed.ics", "https://app.example")).toBe(
      "https://static.example/feed.ics",
    );
    expect(toPublicFeedUrl("/api/calendar/feed/token.ics", "https://app.example/")).toBe(
      "https://app.example/api/calendar/feed/token.ics",
    );
    expect(toPublicFeedUrl("/api/calendar/feed/token.ics")).toBe("/api/calendar/feed/token.ics");

    const query = buildCalendarEventsQuery({
      from: "2026-11-30",
      to: "2027-01-10",
      workspaceId: "w-1",
      projectIds: ["p-1", "p-2"],
      refresh: true,
    });
    expect(query.get("from")).toBe("2026-11-30");
    expect(query.get("to")).toBe("2027-01-10");
    expect(query.get("workspaceId")).toBe("w-1");
    expect(query.get("projectIds")).toBe("p-1,p-2");
    expect(query.get("refresh")).toBe("true");
    expect(query.has("includeArchived")).toBe(false);
    const archivedQuery = buildCalendarEventsQuery({ projectIds: [], includeArchived: true });
    expect(archivedQuery.has("projectIds")).toBe(false);
    expect(archivedQuery.get("includeArchived")).toBe("true");
    expect(buildCalendarEventsQuery({}).toString()).toBe("");

    expect(feedTokenStatusLabel({ revokedAt: null })).toBe("Активен");
    expect(feedTokenStatusLabel({ revokedAt: "2026-12-26T10:00:00.000Z" })).toBe("Отозван");
    expect(feedTokenDisplayLabel({ label: "  Laptop " })).toBe("Laptop");
    expect(feedTokenDisplayLabel({ label: null })).toBe("Без названия");
    expect(feedTokenDisplayLabel({ label: "   " })).toBe("Без названия");
    expect(calendarWarningMessage({ subscriptionId: "s-1", code: "fetch_failed" }, "Work")).toBe(
      "Календарь «Work» не загружен: не удалось загрузить внешний календарь.",
    );
    expect(
      calendarWarningMessage(
        { subscriptionId: "s-2", code: "invalid_feed", message: "bad ics" },
        null,
      ),
    ).toBe("Календарь s-2 не загружен: bad ics.");
  });

  it("syncs enabled state in the subscription editor when toggled in the list", () => {
    const subscription: CalendarSubscriptionDto = {
      id: "sub-1",
      userId: "u-1",
      name: "Work",
      url: "https://example.com/work.ics",
      color: "#336699",
      enabled: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const disabledSubscription: CalendarSubscriptionDto = {
      ...subscription,
      enabled: false,
      updatedAt: "2026-12-02T00:00:00.000Z",
    };
    const otherDisabled: CalendarSubscriptionDto = {
      ...subscription,
      id: "sub-2",
      enabled: false,
    };

    const editing = {
      editor: { mode: "edit" as const, subscription },
      draft: {
        name: subscription.name,
        url: subscription.url,
        color: subscription.color ?? "",
        enabled: subscription.enabled,
      },
    };

    // disable -> edit name -> save keeps enabled=false
    const afterDisable = syncSubscriptionEditorWithUpdate(editing, disabledSubscription);
    expect(afterDisable.editor).toEqual({ mode: "edit", subscription: disabledSubscription });
    expect(afterDisable.draft.enabled).toBe(false);
    const afterRename = {
      ...afterDisable,
      draft: { ...afterDisable.draft, name: "Work Renamed" },
    };
    expect(validateCalendarSubscriptionForm(afterRename.draft)).toEqual({
      ok: true,
      value: {
        name: "Work Renamed",
        url: "https://example.com/work.ics",
        color: "#336699",
        enabled: false,
      },
    });

    // edit name first -> disable in list keeps edited name and updates enabled
    const withEditedName = {
      ...editing,
      draft: { ...editing.draft, name: "Edited Draft", color: "#112233" },
    };
    const syncedLate = syncSubscriptionEditorWithUpdate(withEditedName, disabledSubscription);
    expect(syncedLate.draft).toEqual({
      name: "Edited Draft",
      url: "https://example.com/work.ics",
      color: "#112233",
      enabled: false,
    });

    // unrelated subscription or non-edit mode stays unchanged
    expect(syncSubscriptionEditorWithUpdate(editing, otherDisabled)).toBe(editing);
    const creating = {
      editor: { mode: "create" as const },
      draft: { name: "New", url: "https://example.com/new.ics", color: "", enabled: true },
    };
    expect(syncSubscriptionEditorWithUpdate(creating, disabledSubscription)).toBe(creating);
    const closed = {
      editor: null,
      draft: { name: "", url: "", color: "", enabled: true },
    };
    expect(syncSubscriptionEditorWithUpdate(closed, disabledSubscription)).toBe(closed);
  });

  it("blocks conflicting subscription operations during concurrent PATCH and editor save", async () => {
    const subA: CalendarSubscriptionDto = {
      id: "sub-a",
      userId: "u-1",
      name: "Alpha",
      url: "https://example.com/a.ics",
      color: "#336699",
      enabled: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const subB: CalendarSubscriptionDto = { ...subA, id: "sub-b", name: "Beta" };

    let state = createSubscriptionLockState();
    const controller = {
      getState: () => state,
      setState: (next: typeof state) => {
        state = next;
      },
    };
    let editorState: CalendarSubscriptionEditorSnapshot = {
      editor: { mode: "edit" as const, subscription: subA },
      draft: {
        name: subA.name,
        url: subA.url,
        color: subA.color ?? "",
        enabled: subA.enabled,
      },
    };
    let serverEnabledA = true;
    let serverEnabledB = true;

    let resolvePatchA!: () => void;
    const patchADeferred = new Promise<void>((resolve) => {
      resolvePatchA = resolve;
    });

    // Start PATCH on A (disabling it)
    const patchA = runLockedSubscriptionOperation(
      controller,
      { kind: "subscription", id: subA.id },
      async () => {
        await patchADeferred;
        serverEnabledA = false;
        editorState = syncSubscriptionEditorWithUpdate(editorState, {
          ...subA,
          enabled: serverEnabledA,
        });
      },
    );

    expect(isSubscriptionBusy(state)).toBe(true);
    expect(isSubscriptionIdBusy(state, subA.id)).toBe(true);
    expect(isSubscriptionIdBusy(state, subB.id)).toBe(false);
    expect(canStartSubscriptionOperation(state)).toBe(false);

    // Concurrent toggle on B and save on A must be rejected while PATCH A is in flight
    const toggleB = await runLockedSubscriptionOperation(
      controller,
      { kind: "subscription", id: subB.id },
      async () => {
        serverEnabledB = false;
      },
    );
    const saveA = await runLockedSubscriptionOperation(controller, { kind: "editor" }, async () => {
      serverEnabledA = editorState.draft.enabled;
    });

    expect(toggleB).toBe(false);
    expect(saveA).toBe(false);
    expect(serverEnabledB).toBe(true);
    expect(isSubscriptionIdBusy(state, subA.id)).toBe(true);
    expect(beginSubscriptionOperation(state, subB.id)).toBeNull();
    expect(beginSubscriptionEditorSave(state)).toBeNull();

    // Finish PATCH A: lock releases and editor draft syncs enabled=false
    resolvePatchA();
    expect(await patchA).toBe(true);
    expect(isSubscriptionBusy(state)).toBe(false);
    expect(canStartSubscriptionOperation(state)).toBe(true);
    expect(serverEnabledA).toBe(false);
    expect(editorState.draft.enabled).toBe(false);

    // After completion, toggle B and editor save are allowed again, and unlock on error
    let rejectSave!: (reason: Error) => void;
    const saveDeferred = new Promise<void>((_, reject) => {
      rejectSave = reject;
    });
    const failedSave = runLockedSubscriptionOperation(controller, { kind: "editor" }, () => {
      return saveDeferred;
    });
    expect(isSubscriptionBusy(state)).toBe(true);
    expect(state.editorSaving).toBe(true);
    expect(
      await runLockedSubscriptionOperation(
        controller,
        { kind: "subscription", id: subB.id },
        async () => {
          serverEnabledB = false;
        },
      ),
    ).toBe(false);
    expect(serverEnabledB).toBe(true);

    rejectSave(new Error("boom"));
    await expect(failedSave).rejects.toThrow("boom");
    expect(isSubscriptionBusy(state)).toBe(false);
    expect(state.editorSaving).toBe(false);
    expect(
      await runLockedSubscriptionOperation(
        controller,
        { kind: "subscription", id: subB.id },
        async () => {
          serverEnabledB = false;
        },
      ),
    ).toBe(true);
    expect(serverEnabledB).toBe(false);

    // Multi-id state stays locked until every id and editorSaving are released
    const multiBusy = { busyIds: [subA.id, subB.id], editorSaving: true };
    expect(isSubscriptionBusy(finishSubscriptionOperation(multiBusy, subB.id))).toBe(true);
    const onlyA = finishSubscriptionEditorSave(finishSubscriptionOperation(multiBusy, subB.id));
    expect(isSubscriptionIdBusy(onlyA, subA.id)).toBe(true);
    expect(isSubscriptionBusy(onlyA)).toBe(true);
    expect(isSubscriptionBusy(finishSubscriptionOperation(onlyA, subA.id))).toBe(false);
  });

  it("keeps fresh token B plaintext when create races revoke of token A", async () => {
    const tokenA: CalendarFeedTokenDto = {
      id: "tok-a",
      userId: "u-1",
      label: "A",
      createdAt: "2026-12-01T00:00:00.000Z",
      revokedAt: null,
      lastUsedAt: null,
    };
    const tokenB: CalendarFeedTokenDto = {
      ...tokenA,
      id: "tok-b",
      label: "B",
    };
    const createdA: CreateCalendarFeedTokenResponse = {
      token: tokenA,
      plaintext: "plaintext-a",
      feedUrl: "/api/calendar/feed/a.ics",
    };
    const createdB: CreateCalendarFeedTokenResponse = {
      token: tokenB,
      plaintext: "plaintext-b",
      feedUrl: "/api/calendar/feed/b.ics",
    };
    const revokedA: CalendarFeedTokenDto = {
      ...tokenA,
      revokedAt: "2026-12-02T00:00:00.000Z",
    };

    let lock = createCalendarFeedTokenLockState();
    const controller = {
      getState: () => lock,
      setState: (next: typeof lock) => {
        lock = next;
      },
    };
    let createdToken: CreateCalendarFeedTokenResponse | null = createdA;

    let resolveRevokeA!: (updated: CalendarFeedTokenDto) => void;
    const revokeADeferred = new Promise<CalendarFeedTokenDto>((resolve) => {
      resolveRevokeA = resolve;
    });

    // Revoke A is in flight.
    const revokeA = runLockedCalendarFeedTokenOperation(
      controller,
      { kind: "revoke", id: tokenA.id },
      async () => {
        const updated = await revokeADeferred;
        createdToken = applyFeedTokenRevokeToCreatedToken(createdToken, updated);
      },
    );

    expect(isCalendarFeedTokenBusy(lock)).toBe(true);
    expect(isCalendarFeedTokenIdBusy(lock, tokenA.id)).toBe(true);
    expect(isCalendarFeedTokenIdBusy(lock, tokenB.id)).toBe(false);
    expect(canStartCalendarFeedTokenOperation(lock)).toBe(false);
    expect(beginCalendarFeedTokenOperation(lock, { kind: "create" })).toBeNull();

    // Creating B while revoke A runs is blocked and cannot lose A's state.
    const createDuringRevoke = await runLockedCalendarFeedTokenOperation(
      controller,
      { kind: "create" },
      async () => {
        createdToken = createdB;
      },
    );
    expect(createDuringRevoke).toBe(false);
    expect(createdToken).toBe(createdA);

    // Revoke A completes and clears A's plaintext; then B can be created.
    resolveRevokeA(revokedA);
    expect(await revokeA).toBe(true);
    expect(isCalendarFeedTokenBusy(lock)).toBe(false);
    expect(canStartCalendarFeedTokenOperation(lock)).toBe(true);
    expect(createdToken).toBeNull();

    const createAfterRevoke = await runLockedCalendarFeedTokenOperation(
      controller,
      { kind: "create" },
      async () => {
        createdToken = createdB;
      },
    );
    expect(createAfterRevoke).toBe(true);
    expect(isCalendarFeedTokenBusy(lock)).toBe(false);
    expect(createdToken).toBe(createdB);
    expect(createdToken?.plaintext).toBe("plaintext-b");

    // A late revoke response for A must not hide plaintext of the newer token B.
    const afterLateRevokeA = applyFeedTokenRevokeToCreatedToken(createdToken, revokedA);
    expect(afterLateRevokeA).toBe(createdB);
    expect(afterLateRevokeA?.plaintext).toBe("plaintext-b");
    expect(createdToken?.token.id).toBe(tokenB.id);

    // Revoking B itself still clears B's one-time plaintext.
    expect(
      applyFeedTokenRevokeToCreatedToken(createdToken, {
        ...tokenB,
        revokedAt: "2026-12-03T00:00:00.000Z",
      }),
    ).toBeNull();

    // Lock is released even when the token operation throws.
    await expect(
      runLockedCalendarFeedTokenOperation(controller, { kind: "create" }, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(isCalendarFeedTokenBusy(lock)).toBe(false);
    expect(isCalendarFeedTokenBusy(finishCalendarFeedTokenOperation(lock))).toBe(false);
  });
});
