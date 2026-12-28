import { describe, expect, it } from "vitest";
import {
  APP_DOCUMENT_TITLE,
  activityLabel,
  displayWorkspaceName,
  formatDate,
  formatDateTime,
  formatDueDate,
  formatDueTime,
  isDueDateOverdue,
  projectDocumentTitle,
  sectionDocumentTitle,
  summarizeActivityChanges,
  taskDocumentTitle,
  type ActivityLookup,
} from "./format";

describe("format helpers", () => {
  it("localizes automation and custom field activity without exposing identifiers", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    for (const [ruleKind, label] of [
      ["on_drop_rule", "Правило при перемещении"],
      ["transfer_rule", "Передача задачи"],
      ["board_settings", "Настройки доски"],
    ] as const) {
      const lines = summarizeActivityChanges({
        automation: { from: null, to: { ruleKind, ruleId: id } },
        fieldValues: { from: { [id]: "old" }, to: { [id]: "new" } },
      });
      expect(lines).toEqual([
        `Автоматизация: — → ${label}`,
        "Дополнительные поля: Полей: 1 → Полей: 1",
      ]);
      expect(lines.join(" ")).not.toContain(id);
      expect(lines.join(" ")).not.toContain(ruleKind);
    }
  });
  it("maps legacy personal workspace names to Russian while keeping team names intact", () => {
    expect(displayWorkspaceName({ kind: "personal", name: "Personal" })).toBe("Личное");
    expect(displayWorkspaceName({ kind: "personal", name: " personal " })).toBe("Личное");
    expect(displayWorkspaceName({ kind: "personal", name: "Личное" })).toBe("Личное");
    expect(displayWorkspaceName({ kind: "personal", name: "Секреты" })).toBe("Секреты");
    expect(displayWorkspaceName({ kind: "team", name: "Personal" })).toBe("Personal");
    expect(displayWorkspaceName({ kind: "team", name: "Студия" })).toBe("Студия");
  });

  it("formats due dates in a readable Russian format with time", () => {
    const now = new Date(2026, 11, 28, 10, 0, 0);
    expect(formatDueDate(null, null, now)).toBe("—");
    expect(formatDueDate("2026-12-30", null, now)).toBe("30 дек");
    expect(formatDueDate("2026-12-30T00:00:00.000Z", null, now)).toBe("30 дек");
    expect(formatDueDate("2026-12-30", "09:45:00", now)).toBe("30 дек 09:45");
    expect(formatDueDate("2026-12-30", "9:45", now)).toBe("30 дек 09:45");
    expect(formatDueDate("2026-12-30T12:00:00Z", "14:15", now)).toBe("30 дек 14:15");
    expect(formatDueDate("2025-12-29", null, now)).toBe("29.12.2025");
    expect(formatDueDate("2027-01-01", null, now)).toBe("01.01.2027");
    expect(formatDueDate("bad-date", "10:00", now)).toBe("bad-date");
    expect(formatDueDate("2026-12-30", "not-a-time", now)).toBe("30 дек");
    expect(formatDueDate("2026-02-30", null, now)).toBe("2026-02-30");
    expect(formatDueTime(null)).toBe("");
    expect(formatDueTime("9:05")).toBe("09:05");
    expect(formatDueTime("09:05:30")).toBe("09:05");
    expect(formatDueTime("25:00")).toBe("25:00");
  });

  it("handles the year boundary when choosing the short due date format", () => {
    const newYear = new Date(2027, 0, 1, 0, 5, 0);
    expect(formatDueDate("2026-12-31", "23:59", newYear)).toBe("31.12.2026 23:59");
    expect(formatDueDate("2027-01-01", "09:05", newYear)).toBe("1 янв 09:05");
    expect(formatDueDate("2027-12-31", null, newYear)).toBe("31 дек");
  });

  it("detects overdue dates and times across day and year boundaries", () => {
    const now = new Date(2026, 11, 28, 10, 30, 0);
    expect(isDueDateOverdue(null, null, now)).toBe(false);
    expect(isDueDateOverdue("invalid", "10:00", now)).toBe(false);
    expect(isDueDateOverdue("2026-12-28", null, now)).toBe(false);
    expect(isDueDateOverdue("2026-12-27", null, now)).toBe(true);
    expect(isDueDateOverdue("2026-12-28", "10:00", now)).toBe(true);
    expect(isDueDateOverdue("2026-12-28", "10:30", now)).toBe(false);
    expect(isDueDateOverdue("2026-12-28", "10:31", now)).toBe(false);
    expect(isDueDateOverdue("2026-12-31", "09:00", new Date(2027, 0, 1, 0, 0, 0))).toBe(true);
  });

  it("formats dates and falls back on empty or invalid input", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("not-a-date")).toBe("not-a-date");
    expect(formatDateTime("not-a-date")).toBe("not-a-date");
  });

  it("builds contextual document titles", () => {
    expect(APP_DOCUMENT_TITLE).toBe("KanSet — задачи команды");
    expect(projectDocumentTitle("Проект")).toBe("Проект — KanSet");
    expect(taskDocumentTitle("KAN-1")).toBe("Задача KAN-1 — KanSet");
    expect(sectionDocumentTitle("Заметки")).toBe("Заметки — KanSet");
  });

  it("maps activity event types and localizes field changes with entity names", () => {
    expect(activityLabel("task_created")).toBe("Задача создана");
    expect(activityLabel("custom_event")).toBe("custom_event");
    const lookup: ActivityLookup = {
      columns: new Map([
        ["col-todo", "К выполнению"],
        ["col-done", "Готово"],
      ]),
      users: new Map([["u-1", "Анна"]]),
      tags: new Map([["tag-1", "Срочно"]]),
      places: new Map([["place-1", "Офис"]]),
      tasks: new Map([["task-parent", { humanId: "KAN-1", title: "Родитель" }]]),
      projects: new Map([["proj-1", "KanSet"]]),
      now: new Date(2026, 11, 28),
    };
    expect(
      summarizeActivityChanges(
        {
          title: { from: "Old", to: "New" },
          status: { from: "col-todo", to: "col-done" },
          priority: { from: "none", to: "high" },
          assignees: { from: ["u-1"], to: ["u-1", "u-2"] },
          responsible: { from: null, to: "u-1" },
          mentions: { from: ["u-1"], to: ["u-2"] },
          tags: { from: [], to: ["tag-1", "tag-missing"] },
          placeId: { from: null, to: "place-1" },
          address: { from: null, to: "ул. Тверская, 1" },
          latitude: { from: null, to: 55.7558 },
          longitude: { from: null, to: 37.6173 },
          parentId: { from: null, to: "task-parent" },
          projectId: { from: "proj-removed", to: "proj-1" },
          dueDate: { from: null, to: "2026-12-30" },
          done: { from: false, to: true },
          custom: { from: { a: 1 }, to: "ok" },
        },
        lookup,
      ),
    ).toEqual([
      "Название: Old → New",
      "Статус: К выполнению → Готово",
      "Приоритет: Без приоритета → Высокий",
      "Назначенные: Анна → Анна, Недоступный пользователь",
      "Ответственный: — → Анна",
      "Упоминания: Анна → Недоступный пользователь",
      "Теги: — → Срочно, Недоступный тег",
      "Место: — → Офис",
      "Адрес: — → ул. Тверская, 1",
      "Широта: — → 55.7558",
      "Долгота: — → 37.6173",
      "Родительская задача: — → KAN-1 — Родитель",
      "Проект: Недоступный проект → KanSet",
      "Срок: — → 30 дек",
      "Выполнено: нет → да",
      "Поле: — → —",
    ]);
  });

  it("hides identifiers and objects in unknown activity fields", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(
      summarizeActivityChanges({
        unknown: { from: id, to: { id } },
        title: { from: { raw: id }, to: "Новое название" },
      }),
    ).toEqual(["Поле: — → —", "Название: — → Новое название"]);
  });

  it("shows Russian placeholders for deleted entities and keeps priority none localized", () => {
    const removedId = "11111111-1111-4111-8111-111111111111";
    const lines = summarizeActivityChanges(
      {
        status: { from: "col-removed", to: "col-done" },
        priority: { from: "none", to: "none" },
        placeId: { from: "place-removed", to: null },
        tags: { from: ["tag-removed"], to: [] },
        assignees: { from: ["u-removed"], to: ["u-1"] },
        workspaceId: { from: null, to: removedId },
        noteId: { from: removedId, to: "note-1" },
        checklistId: { from: removedId, to: null },
        itemId: { from: null, to: removedId },
      },
      {
        columns: new Map([["col-done", "Готово"]]),
        users: new Map([["u-1", "Анна"]]),
      },
    );
    expect(lines).toEqual([
      "Статус: Недоступный статус → Готово",
      "Приоритет: Без приоритета → Без приоритета",
      "Место: Недоступное место → —",
      "Теги: Недоступный тег → —",
      "Назначенные: Недоступный пользователь → Анна",
      "Пространство: — → Недоступное пространство",
      "Заметка: Недоступная заметка → Недоступная заметка",
      "Чек-лист: Недоступный чек-лист → —",
      "Пункт чек-листа: — → Недоступный пункт чек-листа",
    ]);
    expect(lines.join("\n")).not.toContain(removedId);
  });
});
