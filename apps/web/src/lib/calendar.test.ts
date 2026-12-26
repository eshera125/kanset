import { describe, expect, it } from "vitest";
import type { TaskDto } from "@kanset/shared";
import {
  addMonths,
  buildMonthGrid,
  calendarScopeKey,
  daysInMonth,
  formatMonthLabel,
  groupTasksByDueDate,
  monthOfDate,
  parseIsoDate,
  splitCalendarTasks,
  tasksForMonth,
  todayIsoDate,
  toIsoDate,
} from "./calendar";

const makeTask = (overrides: Partial<TaskDto> = {}): TaskDto => ({
  id: "t-1",
  projectId: "p-1",
  humanId: "PRJ-1",
  title: "Task",
  description: "",
  status: "todo",
  columnId: "col-1",
  priority: "none",
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "u-1",
  assignees: [],
  responsible: null,
  parentId: null,
  position: 0,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  tags: [],
  tagIds: [],
  checklists: [],
  ...overrides,
});

describe("calendar helpers", () => {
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
});
