import {
  BOARD_GROUP_FIELDS,
  FIELD_TYPES,
  TASK_FIELDS_BATCH_MAX_IDS,
  customFieldIdFromGroupField,
  isCustomFieldGroupField,
  validateFieldColor,
  validateFieldIcon,
  validateFieldName,
  validateFieldOptions,
  validateFieldValue,
  type BoardGroupField,
  type BoardGroupingField,
  type CreateFieldRequest,
  type CustomFieldGroupField,
  type FieldDefinitionDto,
  type FieldOptionDto,
  type FieldType,
  type ProjectFieldSettingDto,
  type ProjectFieldSettingInput,
  type ProjectPermissionsDto,
  type ValidationResult,
  type ViewFiltersDto,
  type WorkspaceMemberDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { BOARD_GROUP_LABELS } from "./format";

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: "Текст",
  number: "Число",
  date: "Дата",
  select: "Список",
  multi_select: "Несколько вариантов",
  checkbox: "Флажок",
  link: "Ссылка",
  person: "Участник",
};

export const fieldTypeLabel = (type: FieldType): string => FIELD_TYPE_LABELS[type];

export const isOptionFieldType = (type: FieldType): boolean =>
  type === "select" || type === "multi_select";

const trimmedOrNull = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const resolveFieldLabel = (setting: ProjectFieldSettingDto): string =>
  trimmedOrNull(setting.label) ?? setting.field.name;

export interface FieldPresentation {
  readonly label: string;
  readonly color: string | null;
  readonly icon: string | null;
}

export const resolveFieldPresentation = (
  setting: ProjectFieldSettingDto,
  option?: FieldOptionDto | null,
): FieldPresentation => ({
  label: resolveFieldLabel(setting),
  color:
    trimmedOrNull(option?.color) ??
    trimmedOrNull(setting.color) ??
    trimmedOrNull(setting.field.color),
  icon:
    trimmedOrNull(option?.icon) ?? trimmedOrNull(setting.icon) ?? trimmedOrNull(setting.field.icon),
});

export interface FieldChipContext {
  readonly members?: readonly WorkspaceMemberDto[];
}

export interface FieldChip {
  readonly key: string;
  readonly fieldId: string;
  readonly fieldLabel: string;
  readonly text: string;
  readonly color: string | null;
  readonly icon: string | null;
  readonly href: string | null;
  readonly hideFieldLabel?: boolean;
}

export const formatFieldDate = (value: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const year = match?.[1];
  const month = match?.[2];
  const day = match?.[3];
  if (!year || !month || !day) {
    return value;
  }
  return `${day}.${month}.${year}`;
};

const makeChip = (
  setting: ProjectFieldSettingDto,
  keySuffix: string,
  text: string,
  option?: FieldOptionDto | null,
  href: string | null = null,
  options: { readonly hideFieldLabel?: boolean } = {},
): FieldChip => {
  const presentation = resolveFieldPresentation(setting, option);
  return {
    key: `${setting.fieldId}:${keySuffix}`,
    fieldId: setting.fieldId,
    fieldLabel: presentation.label,
    text,
    color: presentation.color,
    icon: presentation.icon,
    href,
    ...(options.hideFieldLabel ? { hideFieldLabel: true } : {}),
  };
};

const optionChips = (
  setting: ProjectFieldSettingDto,
  optionIds: readonly string[],
): FieldChip[] => {
  const options = new Map(setting.field.options.map((option) => [option.id, option]));
  return optionIds.map((optionId) => {
    const option = options.get(optionId);
    return makeChip(setting, optionId, option?.label ?? "Опция недоступна", option ?? null);
  });
};

export const buildFieldChips = (
  setting: ProjectFieldSettingDto,
  value: unknown,
  context: FieldChipContext = {},
): FieldChip[] => {
  if (value === null || value === undefined) {
    return [];
  }
  const { type } = setting.field;
  switch (type) {
    case "text": {
      if (typeof value !== "string") {
        return [];
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? [makeChip(setting, "value", trimmed)] : [];
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return [];
      }
      return [makeChip(setting, "value", String(value))];
    }
    case "date": {
      if (typeof value !== "string" || value.trim().length === 0) {
        return [];
      }
      return [makeChip(setting, "value", formatFieldDate(value.trim()))];
    }
    case "select": {
      if (typeof value !== "string" || value.trim().length === 0) {
        return [];
      }
      return optionChips(setting, [value.trim()]);
    }
    case "multi_select": {
      if (!Array.isArray(value)) {
        return [];
      }
      const ids = value.filter((item): item is string => typeof item === "string");
      return optionChips(setting, ids);
    }
    case "checkbox": {
      if (value !== true) {
        return [];
      }
      const presentation = resolveFieldPresentation(setting);
      if (presentation.color !== null || presentation.icon !== null) {
        return [
          makeChip(setting, "value", presentation.label, null, null, { hideFieldLabel: true }),
        ];
      }
      return [makeChip(setting, "value", "Да")];
    }
    case "link": {
      if (typeof value !== "string") {
        return [];
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return [];
      }
      const href = /^https?:\/\//i.test(trimmed) ? trimmed : null;
      return [makeChip(setting, "value", trimmed, null, href)];
    }
    case "person": {
      if (typeof value !== "string" || value.trim().length === 0) {
        return [];
      }
      const userId = value.trim();
      const member = context.members?.find((item) => item.userId === userId);
      return [makeChip(setting, "value", member?.displayName ?? "Неизвестный участник")];
    }
  }
};

export interface FieldChipsForSettingsOptions {
  readonly onlyShowOnCard?: boolean;
}

export const buildFieldChipsForSettings = (
  settings: readonly ProjectFieldSettingDto[],
  values: Readonly<Record<string, unknown>> | null | undefined,
  context: FieldChipContext = {},
  options: FieldChipsForSettingsOptions = {},
): FieldChip[] => {
  if (!values) {
    return [];
  }
  const chips: FieldChip[] = [];
  for (const setting of settings) {
    if (!setting.visible) {
      continue;
    }
    if (options.onlyShowOnCard && !setting.showOnCard) {
      continue;
    }
    chips.push(...buildFieldChips(setting, values[setting.fieldId], context));
  }
  return chips;
};

export const buildCardFieldChips = (
  settings: readonly ProjectFieldSettingDto[],
  values: Readonly<Record<string, unknown>> | null | undefined,
  context: FieldChipContext = {},
): FieldChip[] => buildFieldChipsForSettings(settings, values, context, { onlyShowOnCard: true });

export type FieldEditorValue = string | boolean | string[];

export const fieldEditorValue = (
  setting: ProjectFieldSettingDto,
  value: unknown,
): FieldEditorValue => {
  switch (setting.field.type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    case "date":
      return typeof value === "string" ? value.slice(0, 10) : "";
    case "checkbox":
      return value === true;
    case "multi_select":
      return Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string")
        : [];
    case "text":
    case "select":
    case "link":
    case "person":
      return typeof value === "string" ? value : "";
  }
};

export const buildFieldEditorDrafts = (
  settings: readonly ProjectFieldSettingDto[],
  values: Readonly<Record<string, unknown>>,
): Record<string, FieldEditorValue> => {
  const drafts: Record<string, FieldEditorValue> = {};
  for (const setting of settings) {
    drafts[setting.fieldId] = fieldEditorValue(setting, values[setting.fieldId]);
  }
  return drafts;
};

export const isFieldValueEmpty = (type: FieldType, value: unknown): boolean => {
  if (value === null || value === undefined) {
    return true;
  }
  switch (type) {
    case "text":
    case "date":
    case "select":
    case "link":
    case "person":
      return typeof value !== "string" || value.trim().length === 0;
    case "number":
      return typeof value !== "number" || !Number.isFinite(value);
    case "multi_select":
      return !Array.isArray(value) || value.length === 0;
    case "checkbox":
      return value !== true;
  }
};

const validateParsedValue = (
  type: FieldType,
  value: unknown,
  options: readonly FieldOptionDto[],
  required: boolean,
): ValidationResult<unknown> => {
  const parsed = validateFieldValue({ type, options, value });
  if (!parsed.ok) {
    return parsed;
  }
  if (required && isFieldValueEmpty(type, parsed.value)) {
    return { ok: false, error: "field_value_required" };
  }
  return parsed;
};

export const parseFieldEditorValue = (
  type: FieldType,
  value: FieldEditorValue,
  options: readonly FieldOptionDto[] = [],
  required = false,
): ValidationResult<unknown> => {
  if (type === "checkbox") {
    const candidate = typeof value === "boolean" ? value : value === "true";
    return validateParsedValue(type, candidate, options, required);
  }
  if (type === "multi_select") {
    if (!Array.isArray(value)) {
      return { ok: false, error: "field_value_invalid" };
    }
    const selected: string[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      const trimmed = item.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      selected.push(trimmed);
    }
    return validateParsedValue(type, selected, options, required);
  }
  const raw = typeof value === "string" ? value.trim() : "";
  if (type === "number") {
    if (raw.length === 0) {
      return validateParsedValue(type, null, options, required);
    }
    const parsed = Number(raw.replace(",", "."));
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: "field_value_invalid" };
    }
    return validateParsedValue(type, parsed, options, required);
  }
  if (raw.length === 0) {
    return validateParsedValue(type, null, options, required);
  }
  return validateParsedValue(type, raw, options, required);
};

export const toggleMultiSelectValue = (current: readonly string[], optionId: string): string[] =>
  current.includes(optionId) ? current.filter((item) => item !== optionId) : [...current, optionId];

export const validateFieldDefinitionForm = (input: {
  readonly name: string;
  readonly type: FieldType;
  readonly options?: readonly FieldOptionDto[] | null;
  readonly color?: string | null;
  readonly icon?: string | null;
  readonly projectId?: string;
}): ValidationResult<CreateFieldRequest> => {
  const name = validateFieldName(input.name);
  if (!name.ok) {
    return name;
  }
  const options = validateFieldOptions(input.options ?? [], input.type);
  if (!options.ok) {
    return options;
  }
  const color = validateFieldColor(input.color ?? null);
  if (!color.ok) {
    return color;
  }
  const icon = validateFieldIcon(input.icon ?? null);
  if (!icon.ok) {
    return icon;
  }
  const projectId = input.projectId?.trim() || undefined;
  return {
    ok: true,
    value: {
      name: name.value,
      type: input.type,
      options: options.value,
      color: color.value,
      icon: icon.value,
      ...(projectId ? { projectId } : {}),
    },
  };
};

export const nextFieldOptionId = (existing: Iterable<string>): string => {
  const used = new Set(existing);
  let index = used.size + 1;
  while (used.has(`option-${index}`)) {
    index += 1;
  }
  return `option-${index}`;
};

export interface ProjectFieldDraft {
  readonly fieldId: string;
  readonly field: FieldDefinitionDto;
  readonly position: number;
  readonly visible: boolean;
  readonly label: string;
  readonly color: string;
  readonly icon: string;
  readonly required: boolean;
  readonly showOnCard: boolean;
}

const draftFromSetting = (
  field: FieldDefinitionDto,
  setting: ProjectFieldSettingDto | undefined,
  position: number,
): ProjectFieldDraft => ({
  fieldId: field.id,
  field,
  position,
  visible: setting?.visible ?? false,
  label: setting?.label ?? "",
  color: setting?.color ?? "",
  icon: setting?.icon ?? "",
  required: setting?.required ?? false,
  showOnCard: setting?.showOnCard ?? true,
});

export const buildProjectFieldDrafts = (
  fields: readonly FieldDefinitionDto[],
  settings: readonly ProjectFieldSettingDto[],
): ProjectFieldDraft[] => {
  const activeFields = fields.filter((field) => field.archivedAt === null);
  const fieldById = new Map(activeFields.map((field) => [field.id, field]));
  const orderedSettings = [...settings].sort(
    (left, right) => left.position - right.position || left.fieldId.localeCompare(right.fieldId),
  );
  const drafts: ProjectFieldDraft[] = [];
  const seen = new Set<string>();
  for (const setting of orderedSettings) {
    if (seen.has(setting.fieldId)) {
      continue;
    }
    const field =
      fieldById.get(setting.fieldId) ??
      (setting.field.archivedAt === null ? setting.field : undefined);
    if (!field) {
      continue;
    }
    seen.add(setting.fieldId);
    drafts.push(draftFromSetting(field, setting, drafts.length));
  }
  for (const field of activeFields) {
    if (seen.has(field.id)) {
      continue;
    }
    seen.add(field.id);
    drafts.push(draftFromSetting(field, undefined, drafts.length));
  }
  return drafts.map((draft, index) => ({ ...draft, position: index }));
};

export const moveProjectFieldDraft = (
  drafts: readonly ProjectFieldDraft[],
  fieldId: string,
  direction: -1 | 1,
): ProjectFieldDraft[] => {
  const index = drafts.findIndex((draft) => draft.fieldId === fieldId);
  const targetIndex = index + direction;
  if (index < 0 || targetIndex < 0 || targetIndex >= drafts.length) {
    return [...drafts];
  }
  const next = [...drafts];
  const current = next[index];
  const target = next[targetIndex];
  if (!current || !target) {
    return next;
  }
  next[index] = target;
  next[targetIndex] = current;
  return next.map((draft, position) => ({ ...draft, position }));
};

export const buildProjectFieldSettingsInput = (
  drafts: readonly ProjectFieldDraft[],
): ProjectFieldSettingInput[] =>
  drafts.map((draft, index) => ({
    fieldId: draft.fieldId,
    position: index,
    visible: draft.visible,
    label: trimmedOrNull(draft.label),
    color: trimmedOrNull(draft.color),
    icon: trimmedOrNull(draft.icon),
    required: draft.required,
    showOnCard: draft.showOnCard,
  }));

export interface BoardGroupingOption {
  readonly value: BoardGroupingField;
  readonly label: string;
  readonly isCustomField: boolean;
}

export const buildBoardGroupingOptions = (
  settings: readonly ProjectFieldSettingDto[],
  current: BoardGroupingField | null = null,
): BoardGroupingOption[] => {
  const options: BoardGroupingOption[] = BOARD_GROUP_FIELDS.map((field: BoardGroupField) => ({
    value: field,
    label: BOARD_GROUP_LABELS[field],
    isCustomField: false,
  }));
  const orderedSettings = [...settings].sort(
    (left, right) => left.position - right.position || left.fieldId.localeCompare(right.fieldId),
  );
  for (const setting of orderedSettings) {
    if (!setting.visible || setting.field.archivedAt !== null) {
      continue;
    }
    const value: CustomFieldGroupField = `field:${setting.fieldId}`;
    if (options.some((option) => option.value === value)) {
      continue;
    }
    options.push({ value, label: resolveFieldLabel(setting), isCustomField: true });
  }
  if (
    current &&
    isCustomFieldGroupField(current) &&
    !options.some((option) => option.value === current)
  ) {
    const setting = settings.find((item) => item.fieldId === customFieldIdFromGroupField(current));
    options.push({
      value: current,
      label: setting ? resolveFieldLabel(setting) : "Недоступное поле",
      isCustomField: true,
    });
  }
  return options;
};

export const groupingFieldLabel = (
  value: BoardGroupingField,
  settings: readonly ProjectFieldSettingDto[],
): string => {
  if (!isCustomFieldGroupField(value)) {
    return BOARD_GROUP_LABELS[value];
  }
  const fieldId = customFieldIdFromGroupField(value);
  const setting = settings.find((item) => item.fieldId === fieldId);
  return setting ? resolveFieldLabel(setting) : "Пользовательское поле";
};

export const isCustomFieldGroupingDragDisabled = (value: BoardGroupingField): boolean =>
  isCustomFieldGroupField(value);

export const canManageProjectFields = (permissions: ProjectPermissionsDto | null): boolean =>
  permissions?.projectFlags.manage_fields ?? false;

export const canManageWorkspaceFields = (role: WorkspaceRole | null | undefined): boolean =>
  role === "owner" || role === "admin";

export interface TaskFieldValuesBatchResult {
  readonly fieldValuesByTask: Record<string, Record<string, unknown>>;
}

export interface BoardLikeForFieldValues {
  readonly columns: readonly {
    readonly tasks: readonly {
      readonly id: string;
    }[];
  }[];
}

export const collectBoardTaskIds = (board: BoardLikeForFieldValues | null): string[] => {
  if (!board) {
    return [];
  }
  const ids = new Set<string>();
  for (const group of board.columns) {
    for (const task of group.tasks) {
      ids.add(task.id);
    }
  }
  return [...ids].sort();
};

export const loadTaskFieldValuesBatch = async (
  taskIds: readonly string[],
  fetchBatch: (taskIds: string[]) => Promise<TaskFieldValuesBatchResult>,
  batchSize = TASK_FIELDS_BATCH_MAX_IDS,
): Promise<Record<string, Record<string, unknown>>> => {
  const uniqueIds = [...new Set(taskIds.filter((id) => id.trim().length > 0))];
  if (uniqueIds.length === 0) {
    return {};
  }
  const safeBatchSize = Math.max(1, Math.floor(batchSize));
  const chunks: string[][] = [];
  for (let index = 0; index < uniqueIds.length; index += safeBatchSize) {
    chunks.push(uniqueIds.slice(index, index + safeBatchSize));
  }
  const invoke = async (chunk: string[]): Promise<TaskFieldValuesBatchResult> => fetchBatch(chunk);
  const results = await Promise.allSettled(chunks.map((chunk) => invoke(chunk)));
  const merged: Record<string, Record<string, unknown>> = {};
  for (const result of results) {
    if (result.status === "fulfilled") {
      Object.assign(merged, result.value.fieldValuesByTask);
    }
  }
  return merged;
};

export const FIELD_TYPES_LIST = FIELD_TYPES;

export const splitCardFieldChips = (
  chips: readonly FieldChip[],
  limit: number,
): { readonly visible: FieldChip[]; readonly hidden: FieldChip[] } => {
  const safeLimit = Math.max(0, Math.floor(limit));
  return {
    visible: chips.slice(0, safeLimit),
    hidden: chips.slice(safeLimit),
  };
};

export const formatFieldFilterToken = (setting: ProjectFieldSettingDto, token: string): string => {
  if (setting.field.type === "checkbox") {
    if (token === "true") {
      return "Отмечено";
    }
    if (token === "false") {
      return "Не отмечено";
    }
  }
  if (token === "__empty__") {
    return "Не заполнено";
  }
  const option = setting.field.options.find((item) => item.id === token);
  return option?.label ?? token;
};

export const setFieldFilterValues = (
  filters: ViewFiltersDto,
  fieldId: string,
  values: readonly string[] | undefined,
): ViewFiltersDto => {
  const next: Record<string, string[]> = { ...(filters.fieldFilters ?? {}) };
  if (values === undefined || values.length === 0) {
    delete next[fieldId];
  } else {
    next[fieldId] = [...values];
  }
  const rest: ViewFiltersDto = { ...filters };
  delete rest.fieldFilters;
  return Object.keys(next).length > 0 ? { ...rest, fieldFilters: next } : rest;
};

export const toggleFieldFilterValue = (
  filters: ViewFiltersDto,
  fieldId: string,
  value: string,
): ViewFiltersDto => {
  const current = filters.fieldFilters?.[fieldId] ?? [];
  const nextValues = current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];
  return setFieldFilterValues(filters, fieldId, nextValues.length > 0 ? nextValues : undefined);
};
