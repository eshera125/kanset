import type { ProjectFieldSettingDto, TaskPriority, UpdateTaskRequest } from "@kanset/shared";
import { describeApiError } from "./errors";
import { fieldEditorValue, type FieldEditorValue } from "./fields";
import { validateTaskLocationDraft, type ValidatedTaskLocation } from "./places";

export const TASK_AUTOSAVE_DEBOUNCE_MS = 700;
export const DEFAULT_ACTIVITY_LIMIT = 5;

export interface TaskDraftState {
  title: string;
  description: string;
  priority: TaskPriority;
  color: string | null;
  dueDate: string;
  dueTime: string;
  columnId: string;
  assignees: string[];
  responsible: string;
  tagIds: string[];
  parentId: string;
  placeId: string;
  address: string;
  latitude: string;
  longitude: string;
}

export type TaskDraftField = keyof TaskDraftState;

export type TaskSaveStatus = "idle" | "dirty" | "saving" | "saved" | "error" | "invalid";

export type TaskCloseAction = "close" | "flush_then_close" | "confirm_dialog";

export type TaskDraftValidationResult =
  | { readonly ok: true; readonly location: ValidatedTaskLocation }
  | {
      readonly ok: false;
      readonly field: "title" | "dueDate" | "location";
      readonly message: string;
    };

export const TASK_DRAFT_FIELDS: readonly TaskDraftField[] = [
  "title",
  "description",
  "priority",
  "color",
  "dueDate",
  "dueTime",
  "columnId",
  "assignees",
  "responsible",
  "tagIds",
  "parentId",
  "placeId",
  "address",
  "latitude",
  "longitude",
];

const AUTOSAVE_FIELD_SET: ReadonlySet<TaskDraftField> = new Set<TaskDraftField>([
  "title",
  "description",
  "priority",
  "color",
  "columnId",
  "assignees",
  "responsible",
  "tagIds",
]);

export const isAutosaveTaskField = (field: TaskDraftField): boolean =>
  AUTOSAVE_FIELD_SET.has(field);

export const areStringArraysEqual = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  const left = [...a].sort();
  const right = [...b].sort();
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
};

export const getDirtyTaskFields = (
  baseline: TaskDraftState,
  draft: TaskDraftState,
): TaskDraftField[] => {
  const dirty: TaskDraftField[] = [];
  for (const field of TASK_DRAFT_FIELDS) {
    if (field === "assignees" || field === "tagIds") {
      if (!areStringArraysEqual(baseline[field], draft[field])) {
        dirty.push(field);
      }
      continue;
    }
    if (baseline[field] !== draft[field]) {
      dirty.push(field);
    }
  }
  return dirty;
};

export const getDirtyCustomFields = (
  settings: readonly ProjectFieldSettingDto[],
  values: Readonly<Record<string, unknown>>,
  drafts: Readonly<Record<string, FieldEditorValue>>,
): ProjectFieldSettingDto[] => {
  const dirty: ProjectFieldSettingDto[] = [];
  for (const setting of settings) {
    if (!setting.visible) {
      continue;
    }
    const fieldId = setting.fieldId;
    if (!(fieldId in drafts)) {
      continue;
    }
    const draftValue = drafts[fieldId];
    if (draftValue === undefined) {
      continue;
    }
    const baselineValue = fieldEditorValue(setting, values[fieldId]);
    if (Array.isArray(baselineValue) && Array.isArray(draftValue)) {
      if (!areStringArraysEqual(baselineValue, draftValue)) {
        dirty.push(setting);
      }
      continue;
    }
    if (baselineValue !== draftValue) {
      dirty.push(setting);
    }
  }
  return dirty;
};

export const areTaskDraftsEqual = (baseline: TaskDraftState, draft: TaskDraftState): boolean =>
  getDirtyTaskFields(baseline, draft).length === 0;

export const buildChangedTaskColorPayload = (
  baseline: Pick<TaskDraftState, "color">,
  draft: Pick<TaskDraftState, "color">,
): Pick<UpdateTaskRequest, "color"> =>
  baseline.color === draft.color ? {} : { color: draft.color };

export const reconcileSavedTaskColor = (
  draft: TaskDraftState,
  savedColor: string | null,
  updatedColor: string | null,
): TaskDraftState => (draft.color === savedColor ? { ...draft, color: updatedColor } : draft);

export const shouldScheduleTaskAutosave = (input: {
  readonly canEdit: boolean;
  readonly dirtyFields: readonly TaskDraftField[];
}): boolean =>
  input.canEdit &&
  input.dirtyFields.length > 0 &&
  input.dirtyFields.every((field) => isAutosaveTaskField(field));

export const validateTaskDraft = (draft: TaskDraftState): TaskDraftValidationResult => {
  if (!draft.title.trim()) {
    return {
      ok: false,
      field: "title",
      message: "Укажите название задачи.",
    };
  }
  if (draft.dueTime && !draft.dueDate) {
    return {
      ok: false,
      field: "dueDate",
      message: "Укажите дату, чтобы задать время срока.",
    };
  }
  const location = validateTaskLocationDraft({
    placeId: draft.placeId,
    address: draft.address,
    latitude: draft.latitude,
    longitude: draft.longitude,
  });
  if (!location.ok) {
    return {
      ok: false,
      field: "location",
      message: describeApiError(400, location.error),
    };
  }
  return {
    ok: true,
    location: location.value,
  };
};

export const decideTaskCloseAction = (input: {
  readonly canEdit: boolean;
  readonly isDirty: boolean;
  readonly saveStatus: TaskSaveStatus;
}): TaskCloseAction => {
  if (!input.canEdit || !input.isDirty) {
    return "close";
  }
  if (input.saveStatus === "error" || input.saveStatus === "invalid") {
    return "confirm_dialog";
  }
  return "flush_then_close";
};

export const getTaskSaveStatusLabel = (status: TaskSaveStatus): string => {
  switch (status) {
    case "saving":
      return "Сохранение…";
    case "saved":
      return "Сохранено";
    case "error":
      return "Ошибка сохранения";
    case "invalid":
      return "Проверьте поля";
    case "dirty":
      return "Есть несохранённые изменения";
    case "idle":
      return "Все изменения сохранены";
  }
};

export interface VisibleActivitySlice<T> {
  readonly visible: T[];
  readonly hiddenCount: number;
}

export const getVisibleActivity = <T>(
  items: readonly T[],
  expanded: boolean,
  limit = DEFAULT_ACTIVITY_LIMIT,
): VisibleActivitySlice<T> => {
  const safeLimit = Math.max(0, limit);
  if (expanded || items.length <= safeLimit) {
    return { visible: [...items], hiddenCount: 0 };
  }
  return {
    visible: items.slice(items.length - safeLimit),
    hiddenCount: items.length - safeLimit,
  };
};
