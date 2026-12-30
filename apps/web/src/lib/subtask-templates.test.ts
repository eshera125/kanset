import { describe, expect, it } from "vitest";
import {
  CHECKLIST_TITLE_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
} from "@kanset/shared";
import { task } from "../components/board-fixtures";
import {
  DEFAULT_SUBTASK_TEMPLATES,
  SUBTASK_TEMPLATE_MAX_ITEMS,
  SUBTASK_TEMPLATES_STORAGE_KEY,
  addSubtaskTemplate,
  deleteSubtaskTemplate,
  readSubtaskTemplates,
  resetStarterSubtaskTemplates,
  subtaskTemplateDraftFromTask,
  validateSubtaskTemplateInput,
  type TemplateStorageLike,
} from "./subtask-templates";

const createMemoryStorage = (initial: Record<string, string> = {}): TemplateStorageLike => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
};

describe("subtask templates", () => {
  it("provides starter templates when empty and preserves [] after deletion", () => {
    const storage = createMemoryStorage();
    const initial = readSubtaskTemplates(storage);
    expect(initial).toEqual(DEFAULT_SUBTASK_TEMPLATES);

    let remaining = initial;
    for (const item of initial) {
      remaining = deleteSubtaskTemplate(item.id, storage);
    }
    expect(remaining).toEqual([]);
    expect(readSubtaskTemplates(storage)).toEqual([]);

    expect(resetStarterSubtaskTemplates(storage)).toEqual(DEFAULT_SUBTASK_TEMPLATES);
  });

  it("validates, adds, persists, and deletes custom templates", () => {
    const storage = createMemoryStorage({ [SUBTASK_TEMPLATES_STORAGE_KEY]: "[]" });
    expect(validateSubtaskTemplateInput({ title: "   " }).ok).toBe(false);
    expect(validateSubtaskTemplateInput({ title: "x".repeat(TASK_TITLE_MAX_LENGTH + 1) }).ok).toBe(
      false,
    );

    const { template, templates } = addSubtaskTemplate(
      {
        title: "  Проверить макет  ",
        description: "  Сверить отступы  ",
        checklistItems: "  Desktop \n\n Mobile  ",
      },
      storage,
    );
    expect(templates).toHaveLength(1);
    expect(template.title).toBe("Проверить макет");
    expect(template.description).toBe("Сверить отступы");
    expect(template.checklistTitle).toBe("Чек-лист");
    expect(template.checklistItems).toEqual(["Desktop", "Mobile"]);
    expect(readSubtaskTemplates(storage)).toEqual([template]);

    expect(deleteSubtaskTemplate(template.id, storage)).toEqual([]);
  });

  it("validates description/checklist limits and falls back on malformed storage JSON", () => {
    expect(
      validateSubtaskTemplateInput({
        title: "Valid",
        description: "d".repeat(TASK_DESCRIPTION_MAX_LENGTH + 1),
      }).ok,
    ).toBe(false);
    expect(
      validateSubtaskTemplateInput({
        title: "Valid",
        checklistTitle: "c".repeat(CHECKLIST_TITLE_MAX_LENGTH + 1),
      }).ok,
    ).toBe(false);
    expect(
      validateSubtaskTemplateInput({
        title: "Valid",
        checklistItems: Array.from(
          { length: SUBTASK_TEMPLATE_MAX_ITEMS + 1 },
          (_, index) => `Item ${index + 1}`,
        ),
      }).ok,
    ).toBe(false);
    expect(
      validateSubtaskTemplateInput({
        title: "Valid",
        checklistItems: ["x".repeat(TASK_TITLE_MAX_LENGTH + 1)],
      }).ok,
    ).toBe(false);

    const brokenStorage = createMemoryStorage({
      [SUBTASK_TEMPLATES_STORAGE_KEY]: "{not-valid-json",
    });
    expect(readSubtaskTemplates(brokenStorage)).toEqual(DEFAULT_SUBTASK_TEMPLATES);
  });

  it("builds template draft from an existing task and its first checklist", () => {
    const draft = subtaskTemplateDraftFromTask({
      ...task,
      title: "Исправить баг",
      description: "Шаги воспроизведения",
      checklists: [
        {
          id: "cl-1",
          taskId: task.id,
          title: "Этапы",
          position: 0,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
          progress: { completed: 0, total: 2 },
          items: [
            {
              id: "i-1",
              checklistId: "cl-1",
              taskId: task.id,
              title: "Воспроизвести",
              done: false,
              position: 0,
            },
            {
              id: "i-2",
              checklistId: "cl-1",
              taskId: task.id,
              title: "Добавить тест",
              done: false,
              position: 1,
            },
          ],
        },
      ],
    });
    expect(draft).toEqual({
      title: "Исправить баг",
      description: "Шаги воспроизведения",
      checklistTitle: "Этапы",
      checklistItems: ["Воспроизвести", "Добавить тест"],
    });
  });
});
