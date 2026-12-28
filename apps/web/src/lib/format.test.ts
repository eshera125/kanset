import { describe, expect, it } from "vitest";
import {
  activityLabel,
  displayWorkspaceName,
  formatDate,
  formatDateTime,
  formatDueDate,
  summarizeActivityChanges,
} from "./format";

describe("format helpers", () => {
  it("maps legacy personal workspace names to Russian while keeping team names intact", () => {
    expect(displayWorkspaceName({ kind: "personal", name: "Personal" })).toBe("Личное");
    expect(displayWorkspaceName({ kind: "personal", name: " personal " })).toBe("Личное");
    expect(displayWorkspaceName({ kind: "personal", name: "Личное" })).toBe("Личное");
    expect(displayWorkspaceName({ kind: "personal", name: "Секреты" })).toBe("Секреты");
    expect(displayWorkspaceName({ kind: "team", name: "Personal" })).toBe("Personal");
    expect(displayWorkspaceName({ kind: "team", name: "Студия" })).toBe("Студия");
  });

  it("formats due dates including ISO timestamps and times", () => {
    expect(formatDueDate(null, null)).toBe("—");
    expect(formatDueDate("2026-12-30", null)).toBe("2026-12-30");
    expect(formatDueDate("2026-12-30T00:00:00.000Z", null)).toBe("2026-12-30");
    expect(formatDueDate("2026-12-30", "09:45:00")).toBe("2026-12-30 09:45");
    expect(formatDueDate("2026-12-30T12:00:00Z", "14:15")).toBe("2026-12-30 14:15");
  });

  it("formats dates and falls back on empty or invalid input", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("not-a-date")).toBe("not-a-date");
    expect(formatDateTime("not-a-date")).toBe("not-a-date");
  });

  it("maps activity event types and summarizes field changes", () => {
    expect(activityLabel("task_created")).toBe("Задача создана");
    expect(activityLabel("custom_event")).toBe("custom_event");
    expect(
      summarizeActivityChanges({
        title: { from: "Old", to: "New" },
        tags: { from: [], to: ["bug", "ui"] },
        done: { from: false, to: true },
        dueDate: { from: null, to: "2026-12-30" },
        custom: { from: { a: 1 }, to: "ok" },
      }),
    ).toEqual([
      "Название: Old → New",
      "Теги: — → bug, ui",
      "Выполнено: нет → да",
      "Срок: — → 2026-12-30",
      'custom: {"a":1} → ok',
    ]);
  });
});
