import type { ValidationResult } from "./auth";

export const FIELD_TYPES = [
  "text",
  "number",
  "date",
  "select",
  "multi_select",
  "checkbox",
  "link",
  "person",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_NAME_MAX_LENGTH = 100;
export const FIELD_TEXT_MAX_LENGTH = 5000;
export const FIELD_LINK_MAX_LENGTH = 2000;
export const FIELD_DATE_MAX_LENGTH = 40;
export const FIELD_COLOR_MAX_LENGTH = 32;
export const FIELD_ICON_MAX_LENGTH = 100;
export const FIELD_LABEL_MAX_LENGTH = 100;
export const FIELD_OPTION_ID_MAX_LENGTH = 100;
export const FIELD_OPTION_LABEL_MAX_LENGTH = 100;
export const FIELD_OPTIONS_MAX_COUNT = 200;
export const FIELD_ID_MAX_LENGTH = 100;
export const FIELD_VALUES_MAX_ENTRIES = 200;
export const TASK_FIELDS_BATCH_MAX_IDS = 100;

export interface FieldOptionDto {
  id: string;
  label: string;
  color: string | null;
  icon: string | null;
}

export interface FieldDefinitionDto {
  id: string;
  workspaceId: string;
  name: string;
  type: FieldType;
  options: FieldOptionDto[];
  color?: string | null;
  icon?: string | null;
  usageCount?: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface FieldDefinitionListResponse {
  fields: FieldDefinitionDto[];
}

export interface FieldDefinitionResponse {
  field: FieldDefinitionDto;
}

export interface CreateFieldRequest {
  name: string;
  type: FieldType;
  options?: FieldOptionDto[] | null;
  color?: string | null;
  icon?: string | null;
  projectId?: string;
}

export interface UpdateFieldRequest {
  name?: string;
  options?: FieldOptionDto[] | null;
  color?: string | null;
  icon?: string | null;
  archived?: boolean;
}

export interface DuplicateFieldRequest {
  projectId?: string;
}

export interface ProjectFieldSettingDto {
  projectId: string;
  workspaceId: string;
  fieldId: string;
  field: FieldDefinitionDto;
  position: number;
  visible: boolean;
  label: string | null;
  color: string | null;
  icon: string | null;
  required: boolean;
  showOnCard: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectFieldSettingInput {
  fieldId: string;
  position?: number;
  visible?: boolean;
  label?: string | null;
  color?: string | null;
  icon?: string | null;
  required?: boolean;
  showOnCard?: boolean;
}

export interface ProjectFieldSettingsRequest {
  fields: ProjectFieldSettingInput[];
}

export interface ProjectFieldSettingsResponse {
  fields: ProjectFieldSettingDto[];
}

export interface TaskFieldValuesDto {
  fieldValues: Record<string, unknown>;
}

export interface TaskFieldValuesRequest {
  values?: Record<string, unknown>;
  fieldValues?: Record<string, unknown>;
}

const ok = <T>(value: T): ValidationResult<T> => ({ ok: true, value });
const fail = (error: string): ValidationResult<never> => ({ ok: false, error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isSelectType = (type: FieldType): boolean => type === "select" || type === "multi_select";

export function validateFieldType(value: unknown): ValidationResult<FieldType> {
  if (typeof value !== "string" || !FIELD_TYPES.includes(value as FieldType)) {
    return fail("field_type_invalid");
  }
  return ok(value as FieldType);
}

export function validateFieldName(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return fail("field_name_required");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return fail("field_name_required");
  }
  if (trimmed.length > FIELD_NAME_MAX_LENGTH) {
    return fail("field_name_too_long");
  }
  return ok(trimmed);
}

export function validateFieldId(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return fail("field_id_invalid");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > FIELD_ID_MAX_LENGTH) {
    return fail("field_id_invalid");
  }
  return ok(trimmed);
}

const parseNullableLabel = (
  value: unknown,
  maxLength: number,
  error: string,
): ValidationResult<string | null> => {
  if (value === undefined || value === null) {
    return ok(null);
  }
  if (typeof value !== "string") {
    return fail(error);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return ok(null);
  }
  if (trimmed.length > maxLength) {
    return fail(error);
  }
  return ok(trimmed);
};

const parseOption = (input: unknown): ValidationResult<FieldOptionDto> => {
  if (!isRecord(input)) {
    return fail("field_options_invalid");
  }
  for (const key of Object.keys(input)) {
    if (key !== "id" && key !== "label" && key !== "color" && key !== "icon") {
      return fail("field_options_invalid");
    }
  }
  const idResult = validateFieldId(input.id);
  if (!idResult.ok) {
    return idResult;
  }
  const labelRaw = input.label === undefined || input.label === null ? idResult.value : input.label;
  if (typeof labelRaw !== "string") {
    return fail("field_options_invalid");
  }
  const label = labelRaw.trim();
  if (label.length === 0) {
    return fail("field_options_invalid");
  }
  if (label.length > FIELD_OPTION_LABEL_MAX_LENGTH) {
    return fail("field_options_invalid");
  }
  const colorResult = parseNullableLabel(
    input.color,
    FIELD_COLOR_MAX_LENGTH,
    "field_options_invalid",
  );
  if (!colorResult.ok) {
    return colorResult;
  }
  const iconResult = parseNullableLabel(input.icon, FIELD_ICON_MAX_LENGTH, "field_options_invalid");
  if (!iconResult.ok) {
    return iconResult;
  }
  return ok({
    id: idResult.value,
    label,
    color: colorResult.value,
    icon: iconResult.value,
  });
};

export function validateFieldColor(value: unknown): ValidationResult<string | null> {
  if (value !== undefined && value !== null && typeof value !== "string") {
    return fail("field_color_invalid");
  }
  const parsed = parseNullableLabel(value, FIELD_COLOR_MAX_LENGTH, "field_color_invalid");
  return parsed;
}

export function validateFieldIcon(value: unknown): ValidationResult<string | null> {
  if (value !== undefined && value !== null && typeof value !== "string") {
    return fail("field_icon_invalid");
  }
  const parsed = parseNullableLabel(value, FIELD_ICON_MAX_LENGTH, "field_icon_invalid");
  return parsed;
}

export function validateFieldOptions(
  input: unknown,
  type: FieldType,
): ValidationResult<FieldOptionDto[]> {
  if (input === undefined || input === null) {
    return ok([]);
  }
  if (!Array.isArray(input)) {
    return fail("field_options_invalid");
  }
  if (input.length > FIELD_OPTIONS_MAX_COUNT) {
    return fail("field_options_invalid");
  }
  if (!isSelectType(type) && input.length > 0) {
    return fail("field_options_not_allowed");
  }
  const options: FieldOptionDto[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    const parsed = parseOption(entry);
    if (!parsed.ok) {
      return parsed;
    }
    if (seen.has(parsed.value.id)) {
      return fail("field_options_invalid");
    }
    seen.add(parsed.value.id);
    options.push(parsed.value);
  }
  return ok(options);
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

const isValidCalendarDate = (year: number, month: number, day: number): boolean => {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

const isValidIsoDate = (value: string): boolean => {
  const dateMatch = ISO_DATE_PATTERN.exec(value);
  if (dateMatch) {
    return isValidCalendarDate(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]));
  }
  const dateTimeMatch = ISO_DATE_TIME_PATTERN.exec(value);
  if (!dateTimeMatch) {
    return false;
  }
  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = dateTimeMatch[6] === undefined ? 0 : Number(dateTimeMatch[6]);
  if (!isValidCalendarDate(year, month, day)) {
    return false;
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (dateTimeMatch[7] !== "Z") {
    const offsetHour = Number(dateTimeMatch[9]);
    const offsetMinute = Number(dateTimeMatch[10]);
    if (offsetHour > 23 || offsetMinute > 59) {
      return false;
    }
  }
  return true;
};

const optionIds = (options: readonly FieldOptionDto[]): Set<string> =>
  new Set(options.map((option) => option.id));

export interface FieldValueValidationInput {
  readonly type: FieldType;
  readonly options?: readonly FieldOptionDto[];
  readonly value: unknown;
}

export function validateFieldValue(input: FieldValueValidationInput): ValidationResult<unknown> {
  const { type, value } = input;
  const options = input.options ?? [];
  if (value === null || value === undefined) {
    return ok(null);
  }
  switch (type) {
    case "text": {
      if (typeof value !== "string") {
        return fail("field_value_invalid");
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return ok(null);
      }
      if (trimmed.length > FIELD_TEXT_MAX_LENGTH) {
        return fail("field_value_invalid");
      }
      return ok(trimmed);
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return fail("field_value_invalid");
      }
      return ok(value);
    }
    case "date": {
      if (typeof value !== "string") {
        return fail("field_value_invalid");
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return ok(null);
      }
      if (trimmed.length > FIELD_DATE_MAX_LENGTH || !isValidIsoDate(trimmed)) {
        return fail("field_value_invalid");
      }
      return ok(trimmed);
    }
    case "select": {
      if (typeof value !== "string") {
        return fail("field_value_invalid");
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return ok(null);
      }
      if (!optionIds(options).has(trimmed)) {
        return fail("field_value_invalid");
      }
      return ok(trimmed);
    }
    case "multi_select": {
      if (!Array.isArray(value)) {
        return fail("field_value_invalid");
      }
      const allowed = optionIds(options);
      const seen = new Set<string>();
      const result: string[] = [];
      for (const item of value) {
        if (typeof item !== "string") {
          return fail("field_value_invalid");
        }
        const trimmed = item.trim();
        if (trimmed.length === 0 || !allowed.has(trimmed) || seen.has(trimmed)) {
          return fail("field_value_invalid");
        }
        seen.add(trimmed);
        result.push(trimmed);
      }
      return ok(result);
    }
    case "checkbox": {
      if (typeof value !== "boolean") {
        return fail("field_value_invalid");
      }
      return ok(value);
    }
    case "link": {
      if (typeof value !== "string") {
        return fail("field_value_invalid");
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return ok(null);
      }
      if (trimmed.length > FIELD_LINK_MAX_LENGTH) {
        return fail("field_value_invalid");
      }
      try {
        const url = new URL(trimmed);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          return fail("field_value_invalid");
        }
      } catch {
        return fail("field_value_invalid");
      }
      return ok(trimmed);
    }
    case "person": {
      if (typeof value !== "string") {
        return fail("field_value_invalid");
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return ok(null);
      }
      if (trimmed.length > FIELD_ID_MAX_LENGTH) {
        return fail("field_value_invalid");
      }
      return ok(trimmed);
    }
  }
}

export function validateProjectFieldSettingInput(
  input: unknown,
): ValidationResult<ProjectFieldSettingInput> {
  if (!isRecord(input)) {
    return fail("field_setting_invalid");
  }
  for (const key of Object.keys(input)) {
    if (
      key !== "fieldId" &&
      key !== "position" &&
      key !== "visible" &&
      key !== "label" &&
      key !== "color" &&
      key !== "icon" &&
      key !== "required" &&
      key !== "showOnCard"
    ) {
      return fail("field_setting_invalid");
    }
  }
  const fieldIdResult = validateFieldId(input.fieldId);
  if (!fieldIdResult.ok) {
    return fieldIdResult;
  }
  const setting: ProjectFieldSettingInput = { fieldId: fieldIdResult.value };
  if (input.position !== undefined) {
    if (
      typeof input.position !== "number" ||
      !Number.isInteger(input.position) ||
      input.position < 0
    ) {
      return fail("field_setting_invalid");
    }
    setting.position = input.position;
  }
  if (input.visible !== undefined) {
    if (typeof input.visible !== "boolean") {
      return fail("field_setting_invalid");
    }
    setting.visible = input.visible;
  }
  if (input.required !== undefined) {
    if (typeof input.required !== "boolean") {
      return fail("field_setting_invalid");
    }
    setting.required = input.required;
  }
  if (input.showOnCard !== undefined) {
    if (typeof input.showOnCard !== "boolean") {
      return fail("field_setting_invalid");
    }
    setting.showOnCard = input.showOnCard;
  }
  if (input.label !== undefined) {
    const parsed = parseNullableLabel(input.label, FIELD_LABEL_MAX_LENGTH, "field_setting_invalid");
    if (!parsed.ok) {
      return parsed;
    }
    setting.label = parsed.value;
  }
  if (input.color !== undefined) {
    const parsed = parseNullableLabel(input.color, FIELD_COLOR_MAX_LENGTH, "field_setting_invalid");
    if (!parsed.ok) {
      return parsed;
    }
    setting.color = parsed.value;
  }
  if (input.icon !== undefined) {
    const parsed = parseNullableLabel(input.icon, FIELD_ICON_MAX_LENGTH, "field_setting_invalid");
    if (!parsed.ok) {
      return parsed;
    }
    setting.icon = parsed.value;
  }
  return ok(setting);
}

export function validateProjectFieldSettingsInput(
  input: unknown,
): ValidationResult<ProjectFieldSettingInput[]> {
  let raw: unknown = input;
  if (isRecord(input)) {
    for (const key of Object.keys(input)) {
      if (key !== "fields") {
        return fail("field_setting_invalid");
      }
    }
    raw = input.fields;
  }
  if (!Array.isArray(raw)) {
    return fail("field_setting_invalid");
  }
  if (raw.length > FIELD_OPTIONS_MAX_COUNT) {
    return fail("field_setting_invalid");
  }
  const settings: ProjectFieldSettingInput[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const parsed = validateProjectFieldSettingInput(entry);
    if (!parsed.ok) {
      return parsed;
    }
    if (seen.has(parsed.value.fieldId)) {
      return fail("field_setting_invalid");
    }
    seen.add(parsed.value.fieldId);
    settings.push(parsed.value);
  }
  return ok(settings);
}

export function validateTaskFieldValuesMap(
  input: unknown,
): ValidationResult<Record<string, unknown>> {
  if (!isRecord(input)) {
    return fail("field_values_invalid");
  }
  const entries = Object.entries(input);
  if (entries.length > FIELD_VALUES_MAX_ENTRIES) {
    return fail("field_values_invalid");
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    const idResult = validateFieldId(key);
    if (!idResult.ok) {
      return fail("field_values_invalid");
    }
    result[idResult.value] = value;
  }
  return ok(result);
}

export const FIELD_FILTER_EMPTY_TOKEN = "__empty__";

export function matchesFieldFilterValue(value: unknown, tokens: readonly string[]): boolean {
  if (tokens.length === 0) {
    return true;
  }
  const normalized = new Set(
    tokens.map((token) => token.trim()).filter((token) => token.length > 0),
  );
  if (normalized.size === 0) {
    return true;
  }
  if (value === null || value === undefined) {
    return normalized.has(FIELD_FILTER_EMPTY_TOKEN) || normalized.has("false");
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return normalized.has(FIELD_FILTER_EMPTY_TOKEN);
    }
    return value.some((item) => matchesFieldFilterValue(item, tokens));
  }
  if (typeof value === "boolean") {
    return (
      normalized.has(value ? "true" : "false") ||
      (!value && normalized.has(FIELD_FILTER_EMPTY_TOKEN))
    );
  }
  if (typeof value === "string") {
    if (value.trim().length === 0) {
      return normalized.has(FIELD_FILTER_EMPTY_TOKEN) || normalized.has("false");
    }
    return normalized.has(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) && normalized.has(String(value));
  }
  return false;
}
