import {
  CHECKLIST_TITLE_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  validateTaskTitle,
  type TaskDto,
} from "@kanset/shared";

export const SUBTASK_TEMPLATES_STORAGE_KEY = "kanset.subtaskTemplates";
export const SUBTASK_TEMPLATE_MAX_ITEMS = 20;

export interface SubtaskTemplate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly checklistTitle: string | null;
  readonly checklistItems: readonly string[];
}

export interface SubtaskTemplateInput {
  readonly title: string;
  readonly description?: string;
  readonly checklistTitle?: string | null;
  readonly checklistItems?: string | readonly string[];
}

export type SubtaskTemplateValidationResult =
  | {
      readonly ok: true;
      readonly value: Omit<SubtaskTemplate, "id">;
    }
  | { readonly ok: false; readonly error: string };

export interface TemplateStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const DEFAULT_SUBTASK_TEMPLATES: readonly SubtaskTemplate[] = [
  {
    id: "starter-review",
    title: "Проверка и ревью",
    description: "Проверить реализацию, edge cases и оформление перед завершением.",
    checklistTitle: "Чек-лист проверки",
    checklistItems: ["Проверить требования", "Проверить крайние случаи"],
  },
  {
    id: "starter-release",
    title: "Подготовка к релизу",
    description: "Проверить конфигурацию, тесты и changelog.",
    checklistTitle: "Перед выкладкой",
    checklistItems: ["Проверить сборку", "Обновить документацию"],
  },
];

const getStorage = (storage?: TemplateStorageLike | null): TemplateStorageLike | null => {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
};

export const normalizeTemplateChecklistItems = (
  input: string | readonly string[] | undefined,
): string[] => {
  const rawLines =
    typeof input === "string" ? input.split(/\r?\n/) : Array.isArray(input) ? input : [];
  const items: string[] = [];
  for (const line of rawLines) {
    const trimmed = typeof line === "string" ? line.trim() : "";
    if (trimmed.length > 0) {
      items.push(trimmed);
    }
  }
  return items;
};

export const validateSubtaskTemplateInput = (
  input: SubtaskTemplateInput,
): SubtaskTemplateValidationResult => {
  const titleResult = validateTaskTitle(input.title);
  if (!titleResult.ok) {
    return {
      ok: false,
      error:
        titleResult.error === "title_too_long"
          ? `Название не длиннее ${TASK_TITLE_MAX_LENGTH} символов.`
          : "Укажите название шаблона подзадачи.",
    };
  }

  const description = (input.description ?? "").trim();
  if (description.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return {
      ok: false,
      error: `Описание не длиннее ${TASK_DESCRIPTION_MAX_LENGTH} символов.`,
    };
  }

  const rawChecklistTitle = (input.checklistTitle ?? "").trim();
  if (rawChecklistTitle.length > CHECKLIST_TITLE_MAX_LENGTH) {
    return {
      ok: false,
      error: `Название чек-листа не длиннее ${CHECKLIST_TITLE_MAX_LENGTH} символов.`,
    };
  }

  const checklistItems = normalizeTemplateChecklistItems(input.checklistItems);
  if (checklistItems.length > SUBTASK_TEMPLATE_MAX_ITEMS) {
    return {
      ok: false,
      error: `Не более ${SUBTASK_TEMPLATE_MAX_ITEMS} пунктов в чек-листе шаблона.`,
    };
  }
  for (const item of checklistItems) {
    if (item.length > TASK_TITLE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Пункт чек-листа не длиннее ${TASK_TITLE_MAX_LENGTH} символов.`,
      };
    }
  }

  const checklistTitle =
    rawChecklistTitle.length > 0
      ? rawChecklistTitle
      : checklistItems.length > 0
        ? "Чек-лист"
        : null;

  return {
    ok: true,
    value: {
      title: titleResult.value,
      description,
      checklistTitle,
      checklistItems,
    },
  };
};

const parseStoredTemplate = (raw: unknown): SubtaskTemplate | null => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) {
    return null;
  }
  const validated = validateSubtaskTemplateInput({
    title: typeof record.title === "string" ? record.title : "",
    description: typeof record.description === "string" ? record.description : "",
    checklistTitle: typeof record.checklistTitle === "string" ? record.checklistTitle : "",
    checklistItems: Array.isArray(record.checklistItems)
      ? record.checklistItems.filter((item): item is string => typeof item === "string")
      : [],
  });
  if (!validated.ok) {
    return null;
  }
  return {
    id,
    ...validated.value,
  };
};

export const readSubtaskTemplates = (storage?: TemplateStorageLike | null): SubtaskTemplate[] => {
  const target = getStorage(storage);
  if (!target) {
    return [...DEFAULT_SUBTASK_TEMPLATES];
  }
  try {
    const raw = target.getItem(SUBTASK_TEMPLATES_STORAGE_KEY);
    if (raw === null) {
      return [...DEFAULT_SUBTASK_TEMPLATES];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [...DEFAULT_SUBTASK_TEMPLATES];
    }
    return parsed.map(parseStoredTemplate).filter((item): item is SubtaskTemplate => item !== null);
  } catch {
    return [...DEFAULT_SUBTASK_TEMPLATES];
  }
};

export const writeSubtaskTemplates = (
  templates: readonly SubtaskTemplate[],
  storage?: TemplateStorageLike | null,
): void => {
  const target = getStorage(storage);
  if (!target) {
    return;
  }
  try {
    target.setItem(SUBTASK_TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // storage may be unavailable
  }
};

const createTemplateId = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `tpl-${crypto.randomUUID()}`;
  }
  return `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
};

export const addSubtaskTemplate = (
  input: SubtaskTemplateInput,
  storage?: TemplateStorageLike | null,
): { readonly template: SubtaskTemplate; readonly templates: SubtaskTemplate[] } => {
  const validated = validateSubtaskTemplateInput(input);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const current = readSubtaskTemplates(storage);
  const template: SubtaskTemplate = {
    id: createTemplateId(),
    ...validated.value,
  };
  const next = [...current, template];
  writeSubtaskTemplates(next, storage);
  return { template, templates: next };
};

export const deleteSubtaskTemplate = (
  templateId: string,
  storage?: TemplateStorageLike | null,
): SubtaskTemplate[] => {
  const current = readSubtaskTemplates(storage);
  const next = current.filter((item) => item.id !== templateId);
  writeSubtaskTemplates(next, storage);
  return next;
};

export const resetStarterSubtaskTemplates = (
  storage?: TemplateStorageLike | null,
): SubtaskTemplate[] => {
  const next = [...DEFAULT_SUBTASK_TEMPLATES];
  writeSubtaskTemplates(next, storage);
  return next;
};

export const subtaskTemplateDraftFromTask = (task: TaskDto): SubtaskTemplateInput => {
  const firstChecklist = task.checklists[0];
  return {
    title: task.title,
    description: task.description,
    checklistTitle: firstChecklist?.title ?? "",
    checklistItems: firstChecklist ? firstChecklist.items.map((item) => item.title) : [],
  };
};
