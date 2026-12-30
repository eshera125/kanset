import {
  PRIORITY_LABELS,
  type ActivityChanges,
  type BoardGroupField,
  type TaskPriority,
  type TaskSortField,
  type WorkspaceKind,
} from "@kanset/shared";

export const APP_DOCUMENT_TITLE = "KanSet — задачи команды";

export const projectDocumentTitle = (projectName: string): string =>
  `${projectName.trim() || "Проект"} — KanSet`;

export const taskDocumentTitle = (humanId: string): string => `Задача ${humanId} — KanSet`;

export const sectionDocumentTitle = (section: string): string => `${section} — KanSet`;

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

const DUE_MONTHS_SHORT = [
  "янв",
  "фев",
  "мар",
  "апр",
  "май",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
] as const;

const DUE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/;

interface DueDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const parseDueDateParts = (value: string): DueDateParts | null => {
  const match = DUE_DATE_PATTERN.exec(value.trim());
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

const pad2 = (value: number): string => String(value).padStart(2, "0");

const normalizeDueTime = (dueTime: string | null): string | null => {
  if (!dueTime) {
    return null;
  }
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(dueTime.trim());
  if (!match) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] === undefined ? 0 : Number(match[3]);
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return null;
  }
  return `${pad2(hours)}:${pad2(minutes)}`;
};

export const formatDueTime = (dueTime: string | null): string => {
  if (!dueTime) {
    return "";
  }
  return normalizeDueTime(dueTime) ?? dueTime.trim().slice(0, 5);
};

export const formatDueDate = (
  dueDate: string | null,
  dueTime: string | null,
  now: Date = new Date(),
): string => {
  if (!dueDate) {
    return "—";
  }
  const parts = parseDueDateParts(dueDate);
  if (!parts) {
    return dueDate;
  }
  const dateLabel =
    parts.year === now.getFullYear()
      ? `${parts.day} ${DUE_MONTHS_SHORT[parts.month - 1] ?? ""}`.trim()
      : `${pad2(parts.day)}.${pad2(parts.month)}.${parts.year}`;
  const timeLabel = normalizeDueTime(dueTime);
  return timeLabel ? `${dateLabel} ${timeLabel}` : dateLabel;
};

export const isDueDateOverdue = (
  dueDate: string | null,
  dueTime: string | null,
  now: Date = new Date(),
): boolean => {
  if (!dueDate) {
    return false;
  }
  const parts = parseDueDateParts(dueDate);
  if (!parts) {
    return false;
  }
  const time = normalizeDueTime(dueTime);
  if (time) {
    const [hoursText = "0", minutesText = "0"] = time.split(":");
    const dueAt = new Date(
      parts.year,
      parts.month - 1,
      parts.day,
      Number(hoursText),
      Number(minutesText),
      0,
      0,
    );
    return dueAt.getTime() < now.getTime();
  }
  const dueDayEnd = new Date(parts.year, parts.month - 1, parts.day, 23, 59, 59, 999);
  return dueDayEnd.getTime() < now.getTime();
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
  columnId: "Статус",
  priority: "Приоритет",
  dueDate: "Срок",
  dueTime: "Время",
  assignees: "Назначенные",
  assigneeIds: "Назначенные",
  responsible: "Ответственный",
  responsibleUserId: "Ответственный",
  parentId: "Родительская задача",
  tags: "Теги",
  tagIds: "Теги",
  position: "Позиция",
  archivedAt: "Архив",
  completedAt: "Выполнено",
  body: "Текст",
  mentions: "Упоминания",
  done: "Выполнено",
  hard: "Полное удаление",
  placeId: "Место",
  address: "Адрес",
  latitude: "Широта",
  longitude: "Долгота",
  fieldValues: "Дополнительные поля",
  automation: "Автоматизация",
  createdAt: "Создано",
  updatedAt: "Обновлено",
  projectId: "Проект",
  workspaceId: "Пространство",
  checklistId: "Чек-лист",
  itemId: "Пункт чек-листа",
  taskId: "Задача",
  authorId: "Автор",
  actorId: "Пользователь",
  noteId: "Заметка",
};

const UNKNOWN_FIELD_LABEL = "Поле";
const UNKNOWN_STATUS_LABEL = "Недоступный статус";
const UNKNOWN_USER_LABEL = "Недоступный пользователь";
const UNKNOWN_TAG_LABEL = "Недоступный тег";
const UNKNOWN_PLACE_LABEL = "Недоступное место";
const UNKNOWN_TASK_LABEL = "Недоступная задача";
const UNKNOWN_PROJECT_LABEL = "Недоступный проект";
const UNKNOWN_NOTE_LABEL = "Недоступная заметка";
const UNKNOWN_WORKSPACE_LABEL = "Недоступное пространство";
const UNKNOWN_CHECKLIST_LABEL = "Недоступный чек-лист";
const UNKNOWN_CHECKLIST_ITEM_LABEL = "Недоступный пункт чек-листа";

export interface ActivityTaskReference {
  readonly humanId: string;
  readonly title: string;
}

export interface ActivityLookup {
  readonly columns?: ReadonlyMap<string, string>;
  readonly users?: ReadonlyMap<string, string>;
  readonly tags?: ReadonlyMap<string, string>;
  readonly places?: ReadonlyMap<string, string>;
  readonly tasks?: ReadonlyMap<string, ActivityTaskReference>;
  readonly projects?: ReadonlyMap<string, string>;
  readonly now?: Date;
}

const formatColumnValue = (value: unknown, lookup: ActivityLookup): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  return lookup.columns?.get(value) ?? UNKNOWN_STATUS_LABEL;
};

const formatUserValue = (value: unknown, lookup: ActivityLookup): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  return lookup.users?.get(value) ?? UNKNOWN_USER_LABEL;
};

const formatUserListValue = (value: unknown, lookup: ActivityLookup): string => {
  if (!Array.isArray(value)) {
    return formatUserValue(value, lookup);
  }
  if (value.length === 0) {
    return "—";
  }
  return value.map((item) => formatUserValue(item, lookup)).join(", ");
};

const formatTagValue = (value: unknown, lookup: ActivityLookup): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  return lookup.tags?.get(value) ?? UNKNOWN_TAG_LABEL;
};

const formatTagListValue = (value: unknown, lookup: ActivityLookup): string => {
  if (!Array.isArray(value)) {
    return formatTagValue(value, lookup);
  }
  if (value.length === 0) {
    return "—";
  }
  return value.map((item) => formatTagValue(item, lookup)).join(", ");
};

const formatPlaceValue = (value: unknown, lookup: ActivityLookup): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  return lookup.places?.get(value) ?? UNKNOWN_PLACE_LABEL;
};

const formatTaskReferenceValue = (value: unknown, lookup: ActivityLookup): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  const task = lookup.tasks?.get(value);
  return task ? `${task.humanId} — ${task.title}` : UNKNOWN_TASK_LABEL;
};

const formatProjectValue = (value: unknown, lookup: ActivityLookup): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  return lookup.projects?.get(value) ?? UNKNOWN_PROJECT_LABEL;
};

const formatReferencePlaceholder = (value: unknown, placeholder: string): string =>
  typeof value === "string" && value.length > 0 ? placeholder : "—";

const formatPriorityValue = (value: unknown): string => {
  if (typeof value !== "string" || value.length === 0) {
    return "—";
  }
  return PRIORITY_LABELS[value as TaskPriority] ?? "Без приоритета";
};

const formatGenericValue = (value: unknown): string => {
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
    return "—";
  }
  return String(value);
};

const formatActivityValue = (field: string, value: unknown, lookup: ActivityLookup): string => {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  switch (field) {
    case "automation": {
      if (typeof value !== "object" || Array.isArray(value)) {
        return "Неизвестное правило";
      }
      const ruleKind = (value as Record<string, unknown>).ruleKind;
      switch (ruleKind) {
        case "on_drop_rule":
          return "Правило при перемещении";
        case "transfer_rule":
          return "Передача задачи";
        case "board_settings":
          return "Настройки доски";
        default:
          return "Неизвестное правило";
      }
    }
    case "fieldValues":
      return typeof value === "object" && !Array.isArray(value)
        ? `Полей: ${Object.keys(value).length}`
        : "—";
    case "status":
    case "columnId":
      return formatColumnValue(value, lookup);
    case "priority":
      return formatPriorityValue(value);
    case "assignees":
    case "assigneeIds":
    case "mentions":
      return formatUserListValue(value, lookup);
    case "responsible":
    case "responsibleUserId":
    case "authorId":
    case "actorId":
      return formatUserValue(value, lookup);
    case "tags":
    case "tagIds":
      return formatTagListValue(value, lookup);
    case "placeId":
      return formatPlaceValue(value, lookup);
    case "parentId":
    case "taskId":
      return formatTaskReferenceValue(value, lookup);
    case "projectId":
      return formatProjectValue(value, lookup);
    case "workspaceId":
      return formatReferencePlaceholder(value, UNKNOWN_WORKSPACE_LABEL);
    case "noteId":
      return formatReferencePlaceholder(value, UNKNOWN_NOTE_LABEL);
    case "checklistId":
      return formatReferencePlaceholder(value, UNKNOWN_CHECKLIST_LABEL);
    case "itemId":
      return formatReferencePlaceholder(value, UNKNOWN_CHECKLIST_ITEM_LABEL);
    case "dueDate":
      return typeof value === "string" ? formatDueDate(value, null, lookup.now) : "—";
    case "dueTime":
      return typeof value === "string" ? (normalizeDueTime(value) ?? value) : "—";
    case "createdAt":
    case "updatedAt":
    case "completedAt":
    case "archivedAt":
      return typeof value === "string" ? formatDateTime(value) : "—";
    default:
      return formatGenericValue(value);
  }
};

export const summarizeActivityChanges = (
  changes: ActivityChanges,
  lookup: ActivityLookup = {},
): string[] => {
  const lines: string[] = [];
  for (const [field, change] of Object.entries(changes)) {
    if (change === null || typeof change !== "object") {
      continue;
    }
    const knownField = Object.prototype.hasOwnProperty.call(FIELD_LABELS, field);
    const label = knownField ? (FIELD_LABELS[field] ?? UNKNOWN_FIELD_LABEL) : UNKNOWN_FIELD_LABEL;
    const from = knownField ? formatActivityValue(field, change.from, lookup) : "—";
    const to = knownField ? formatActivityValue(field, change.to, lookup) : "—";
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
  archivedAt: "Архив",
};
