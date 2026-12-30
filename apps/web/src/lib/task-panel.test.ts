import type { FieldDefinitionDto, ProjectFieldSettingDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaskChecklistsSection, TaskSubtasksSection } from "../components/TaskPanelSections";
import {
  DEFAULT_ACTIVITY_LIMIT,
  TASK_AUTOSAVE_DEBOUNCE_MS,
  areStringArraysEqual,
  areTaskDraftsEqual,
  buildChangedTaskColorPayload,
  decideTaskCloseAction,
  getDirtyCustomFields,
  getDirtyTaskFields,
  getTaskSaveStatusLabel,
  getVisibleActivity,
  isAutosaveTaskField,
  reconcileSavedTaskColor,
  shouldScheduleTaskAutosave,
  validateTaskDraft,
  type TaskDraftState,
} from "./task-panel";

const baseDraft = (overrides: Partial<TaskDraftState> = {}): TaskDraftState => ({
  title: "Подготовить релиз",
  description: "Проверить чек-лист",
  priority: "medium",
  color: null,
  dueDate: "2026-12-30",
  dueTime: "10:00",
  columnId: "col-1",
  assignees: ["u1", "u2"],
  responsible: "u1",
  tagIds: ["t1"],
  parentId: "",
  placeId: "",
  address: "",
  latitude: "",
  longitude: "",
  ...overrides,
});

describe("task-panel helpers", () => {
  it("uses debounce inside the 600-800ms range", () => {
    expect(TASK_AUTOSAVE_DEBOUNCE_MS).toBeGreaterThanOrEqual(600);
    expect(TASK_AUTOSAVE_DEBOUNCE_MS).toBeLessThanOrEqual(800);
  });

  it("compares string arrays regardless of order", () => {
    expect(areStringArraysEqual(["a", "b"], ["b", "a"])).toBe(true);
    expect(areStringArraysEqual(["a"], ["a", "b"])).toBe(false);
    expect(areStringArraysEqual(["a", "b"], ["a", "c"])).toBe(false);
  });

  it("detects dirty fields across all draft properties", () => {
    const baseline = baseDraft();
    expect(areTaskDraftsEqual(baseline, baseDraft({ assignees: ["u2", "u1"] }))).toBe(true);
    expect(getDirtyTaskFields(baseline, baseDraft({ title: "Новый заголовок" }))).toEqual([
      "title",
    ]);
    expect(getDirtyTaskFields(baseline, baseDraft({ color: "#3e63dd" }))).toEqual(["color"]);
    expect(
      getDirtyTaskFields(
        baseline,
        baseDraft({ dueDate: "2026-12-31", latitude: "55.75", tagIds: ["t2"] }),
      ),
    ).toEqual(["dueDate", "tagIds", "latitude"]);
  });

  it("includes color in task update payload only when changed from baseline", () => {
    expect(
      buildChangedTaskColorPayload(baseDraft({ color: null }), baseDraft({ color: null })),
    ).toEqual({});
    expect(
      "color" in buildChangedTaskColorPayload({ color: "#3e63dd" }, { color: "#3e63dd" }),
    ).toBe(false);
    expect(buildChangedTaskColorPayload({ color: null }, { color: "#3e63dd" })).toEqual({
      color: "#3e63dd",
    });
    expect(buildChangedTaskColorPayload({ color: "#3e63dd" }, { color: null })).toEqual({
      color: null,
    });
    expect(buildChangedTaskColorPayload({ color: "#3e63dd" }, { color: "#30a46c" })).toEqual({
      color: "#30a46c",
    });
  });

  it("preserves a remote color while a title changes during a save", () => {
    const sent = baseDraft({ title: "First" });
    const current = { ...sent, title: "Second" };
    const updated = { ...sent, color: "#3e63dd" };
    const reconciled = reconcileSavedTaskColor(current, sent.color, updated.color);
    expect(reconciled.title).toBe("Second");
    expect(reconciled.color).toBe("#3e63dd");
    expect(buildChangedTaskColorPayload(updated, reconciled)).toEqual({});

    const editedColor = { ...current, color: "#30a46c" };
    const preserved = reconcileSavedTaskColor(editedColor, sent.color, updated.color);
    expect(buildChangedTaskColorPayload(updated, preserved)).toEqual({ color: "#30a46c" });
  });

  it("distinguishes autosave fields from blur/validation fields", () => {
    expect(isAutosaveTaskField("title")).toBe(true);
    expect(isAutosaveTaskField("description")).toBe(true);
    expect(isAutosaveTaskField("priority")).toBe(true);
    expect(isAutosaveTaskField("color")).toBe(true);
    expect(isAutosaveTaskField("columnId")).toBe(true);
    expect(isAutosaveTaskField("assignees")).toBe(true);
    expect(isAutosaveTaskField("responsible")).toBe(true);
    expect(isAutosaveTaskField("tagIds")).toBe(true);

    expect(isAutosaveTaskField("dueDate")).toBe(false);
    expect(isAutosaveTaskField("dueTime")).toBe(false);
    expect(isAutosaveTaskField("parentId")).toBe(false);
    expect(isAutosaveTaskField("placeId")).toBe(false);
    expect(isAutosaveTaskField("address")).toBe(false);
    expect(isAutosaveTaskField("latitude")).toBe(false);
    expect(isAutosaveTaskField("longitude")).toBe(false);

    expect(shouldScheduleTaskAutosave({ canEdit: true, dirtyFields: ["title", "tagIds"] })).toBe(
      true,
    );
    expect(shouldScheduleTaskAutosave({ canEdit: false, dirtyFields: ["title"] })).toBe(false);
    expect(shouldScheduleTaskAutosave({ canEdit: true, dirtyFields: [] })).toBe(false);
    expect(shouldScheduleTaskAutosave({ canEdit: true, dirtyFields: ["title", "latitude"] })).toBe(
      false,
    );
  });

  it("validates title, due date/time, and coordinates", () => {
    expect(validateTaskDraft(baseDraft()).ok).toBe(true);

    const emptyTitle = validateTaskDraft(baseDraft({ title: "   " }));
    expect(emptyTitle).toMatchObject({ ok: false, field: "title" });

    const timeWithoutDate = validateTaskDraft(baseDraft({ dueDate: "", dueTime: "12:00" }));
    expect(timeWithoutDate).toMatchObject({ ok: false, field: "dueDate" });

    const incompleteCoords = validateTaskDraft(baseDraft({ latitude: "55.75", longitude: "" }));
    expect(incompleteCoords).toMatchObject({ ok: false, field: "location" });

    const validCoords = validateTaskDraft(baseDraft({ latitude: "55.75", longitude: "37.61" }));
    expect(validCoords.ok).toBe(true);
  });

  it("decides close action using hybrid guard rules", () => {
    expect(decideTaskCloseAction({ canEdit: false, isDirty: true, saveStatus: "dirty" })).toBe(
      "close",
    );
    expect(decideTaskCloseAction({ canEdit: true, isDirty: false, saveStatus: "error" })).toBe(
      "close",
    );
    expect(decideTaskCloseAction({ canEdit: true, isDirty: true, saveStatus: "dirty" })).toBe(
      "flush_then_close",
    );
    expect(decideTaskCloseAction({ canEdit: true, isDirty: true, saveStatus: "saving" })).toBe(
      "flush_then_close",
    );
    expect(decideTaskCloseAction({ canEdit: true, isDirty: true, saveStatus: "error" })).toBe(
      "confirm_dialog",
    );
    expect(decideTaskCloseAction({ canEdit: true, isDirty: true, saveStatus: "invalid" })).toBe(
      "confirm_dialog",
    );
  });

  it("returns localized save status labels", () => {
    expect(getTaskSaveStatusLabel("saving")).toBe("Сохранение…");
    expect(getTaskSaveStatusLabel("saved")).toBe("Сохранено");
    expect(getTaskSaveStatusLabel("error")).toBe("Ошибка сохранения");
    expect(getTaskSaveStatusLabel("invalid")).toBe("Проверьте поля");
    expect(getTaskSaveStatusLabel("dirty")).toBe("Есть несохранённые изменения");
    expect(getTaskSaveStatusLabel("idle")).toBe("Все изменения сохранены");
  });

  it("limits activity history to the most recent events unless expanded", () => {
    const items = ["e1", "e2", "e3", "e4", "e5", "e6", "e7"];
    expect(DEFAULT_ACTIVITY_LIMIT).toBe(5);
    expect(getVisibleActivity(items, false)).toEqual({
      visible: ["e3", "e4", "e5", "e6", "e7"],
      hiddenCount: 2,
    });
    expect(getVisibleActivity(items, true)).toEqual({
      visible: items,
      hiddenCount: 0,
    });
    expect(getVisibleActivity(["e1", "e2"], false)).toEqual({
      visible: ["e1", "e2"],
      hiddenCount: 0,
    });
    expect(getVisibleActivity(items, false, 0)).toEqual({
      visible: [],
      hiddenCount: 7,
    });
  });

  it("detects dirty custom field drafts across text, number, date, link and multi-select", () => {
    const makeSetting = (
      id: string,
      type: FieldDefinitionDto["type"],
      overrides: Partial<ProjectFieldSettingDto> = {},
    ): ProjectFieldSettingDto => ({
      projectId: "p-1",
      workspaceId: "ws-1",
      fieldId: id,
      field: {
        id,
        workspaceId: "ws-1",
        name: id,
        type,
        options: [],
        createdBy: "u-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        archivedAt: null,
      },
      position: 0,
      visible: true,
      label: null,
      color: null,
      icon: null,
      required: false,
      showOnCard: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...overrides,
    });

    const settings = [
      makeSetting("f-text", "text"),
      makeSetting("f-num", "number"),
      makeSetting("f-date", "date"),
      makeSetting("f-link", "link"),
      makeSetting("f-multi", "multi_select"),
      makeSetting("f-hidden", "text", { visible: false }),
      makeSetting("f-missing", "text"),
    ];
    const values: Record<string, unknown> = {
      "f-text": "old",
      "f-num": 10,
      "f-date": "2026-12-01T00:00:00.000Z",
      "f-link": "https://example.com",
      "f-multi": ["a", "b"],
      "f-hidden": "a",
      "f-missing": "x",
    };

    expect(
      getDirtyCustomFields(settings, values, {
        "f-text": "old",
        "f-num": "10",
        "f-date": "2026-12-01",
        "f-link": "https://example.com",
        "f-multi": ["b", "a"],
        "f-hidden": "changed",
      }),
    ).toEqual([]);

    expect(
      getDirtyCustomFields(settings, values, {
        "f-text": "new",
        "f-num": "12.5",
        "f-date": "2026-12-31",
        "f-link": "https://kanset.example",
        "f-multi": ["a", "c"],
        "f-hidden": "changed",
      }).map((setting) => setting.fieldId),
    ).toEqual(["f-text", "f-num", "f-date", "f-link", "f-multi"]);
  });

  it("renders empty subtasks section differently for editor and reader", () => {
    const noop = () => {};
    const editorHtml = renderToStaticMarkup(
      createElement(TaskSubtasksSection, {
        subtasks: [],
        canEdit: true,
        busy: false,
        subtaskTitle: "",
        onSubtaskTitleChange: noop,
        onAddSubtask: noop,
        onOpenTask: noop,
      }),
    );
    expect(editorHtml).toContain("Новая подзадача");
    expect(editorHtml).toContain("Добавить");
    expect(editorHtml).not.toContain("Подзадач пока нет.");

    const readerHtml = renderToStaticMarkup(
      createElement(TaskSubtasksSection, {
        subtasks: [],
        canEdit: false,
        busy: false,
        subtaskTitle: "",
        onSubtaskTitleChange: noop,
        onAddSubtask: noop,
        onOpenTask: noop,
      }),
    );
    expect(readerHtml).toContain("Подзадач пока нет.");
    expect(readerHtml).not.toContain("inline-form");
    expect(readerHtml).not.toContain("Новая подзадача");
    expect(readerHtml).not.toContain("Добавить");

    const filledReaderHtml = renderToStaticMarkup(
      createElement(TaskSubtasksSection, {
        subtasks: [{ id: "sub-1", humanId: "APP-2", title: "Подзадача" }],
        canEdit: false,
        busy: false,
        subtaskTitle: "",
        onSubtaskTitleChange: noop,
        onAddSubtask: noop,
        onOpenTask: noop,
      }),
    );
    expect(filledReaderHtml).toContain("APP-2 — Подзадача");
    expect(filledReaderHtml).not.toContain("Подзадач пока нет.");
    expect(filledReaderHtml).not.toContain("inline-form");
  });

  it("renders empty checklists section differently for editor and reader", () => {
    const noop = () => {};
    const editorHtml = renderToStaticMarkup(
      createElement(TaskChecklistsSection, {
        hasChecklists: false,
        canEdit: true,
        busy: false,
        checklistTitle: "",
        onChecklistTitleChange: noop,
        onCreateChecklist: noop,
      }),
    );
    expect(editorHtml).toContain("Новый чек-лист");
    expect(editorHtml).toContain("Создать");
    expect(editorHtml).not.toContain("Чек-листов пока нет.");

    const readerHtml = renderToStaticMarkup(
      createElement(TaskChecklistsSection, {
        hasChecklists: false,
        canEdit: false,
        busy: false,
        checklistTitle: "",
        onChecklistTitleChange: noop,
        onCreateChecklist: noop,
      }),
    );
    expect(readerHtml).toContain("Чек-листов пока нет.");
    expect(readerHtml).not.toContain("inline-form");
    expect(readerHtml).not.toContain("Новый чек-лист");
    expect(readerHtml).not.toContain("Создать");

    const filledReaderHtml = renderToStaticMarkup(
      createElement(
        TaskChecklistsSection,
        {
          hasChecklists: true,
          canEdit: false,
          busy: false,
          checklistTitle: "",
          onChecklistTitleChange: noop,
          onCreateChecklist: noop,
        },
        createElement("div", { className: "checklist" }, "Список шагов"),
      ),
    );
    expect(filledReaderHtml).toContain("Список шагов");
    expect(filledReaderHtml).not.toContain("Чек-листов пока нет.");
    expect(filledReaderHtml).not.toContain("inline-form");
  });
});
