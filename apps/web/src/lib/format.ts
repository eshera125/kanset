import type {
  ActivityChanges,
  BoardGroupField,
  TaskSortField,
  WorkspaceKind,
} from "@kanset/shared";

export const displayWorkspaceName = (workspace: {
  readonly kind: WorkspaceKind;
  readonly name: string;
}): string => {
  if (workspace.kind === "personal" && workspace.name.trim().toLowerCase() === "personal") {
    return "Личное";
  }
  return workspace.name;
};

export const formatDateTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export const formatDate = (value: string | null | undefined): string => {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
};

export const formatDueDate = (dueDate: string | null, dueTime: string | null): string => {
  if (!dueDate) {
    return "—";
  }
  const datePart = dueDate.slice(0, 10);
  return dueTime ? `${datePart} ${dueTime.slice(0, 5)}` : datePart;
};

const ACTIVITY_LABELS: Record<string, string> = {
  task_created: "Задача создана",
  task_updated: "Задача изменена",
  task_completed: "Задача выполнена",
  task_uncompleted: "Задача возвращена в работу",
  task_archived: "Задача архивирована",
  task_unarchived: "Задача разархивирована",
  task_deleted: "Задача удалена",
  checklist_created: "Чек-лист создан",
  checklist_updated: "Чек-лист изменён",
  checklist_deleted: "Чек-лист удалён",
  checklist_item_created: "Пункт чек-листа создан",
  checklist_item_updated: "Пункт чек-листа изменён",
  checklist_item_deleted: "Пункт чек-листа удалён",
  comment_created: "Комментарий добавлен",
  comment_updated: "Комментарий изменён",
  comment_deleted: "Комментарий удалён",
};

export const activityLabel = (type: string): string => ACTIVITY_LABELS[type] ?? type;

const FIELD_LABELS: Record<string, string> = {
  humanId: "ID",
  title: "Название",
  description: "Описание",
  status: "Статус",
  priority: "Приоритет",
  dueDate: "Срок",
  dueTime: "Время",
  assignees: "Назначенные",
  responsible: "Ответственный",
  parentId: "Родительская задача",
  tags: "Теги",
  position: "Позиция",
  archivedAt: "Архив",
  completedAt: "Выполнено",
  body: "Текст",
  mentions: "Упоминания",
  done: "Выполнено",
  hard: "Полное удаление",
};

const formatActivityValue = (value: unknown): string => {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  if (typeof value === "boolean") {
    return value ? "да" : "нет";
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "—" : value.map((item) => String(item)).join(", ");
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
};

export const summarizeActivityChanges = (changes: ActivityChanges): string[] => {
  const lines: string[] = [];
  for (const [field, change] of Object.entries(changes)) {
    if (change === null || typeof change !== "object") {
      continue;
    }
    const label = FIELD_LABELS[field] ?? field;
    const from = formatActivityValue(change.from);
    const to = formatActivityValue(change.to);
    lines.push(`${label}: ${from} → ${to}`);
  }
  return lines;
};

export const BOARD_GROUP_LABELS: Record<BoardGroupField, string> = {
  status: "Статус",
  priority: "Приоритет",
  assignee: "Назначенные",
  tag: "Теги",
  responsible: "Ответственный",
};

export const TASK_SORT_LABELS: Record<TaskSortField, string> = {
  position: "Позиция",
  createdAt: "Создано",
  updatedAt: "Обновлено",
  dueDate: "Срок",
  priority: "Приоритет",
  title: "Название",
};
