import type { ValidationResult } from "./auth";
import { validateFieldId, validateTaskFieldValuesMap } from "./fields";
import { validateDueDate, validateDueTime } from "./tasks";

export const AUTOMATION_ID_MAX_LENGTH = 100;
export const AUTOMATION_ID_LIST_MAX = 100;
export const AUTOMATION_FIELD_VALUES_MAX = 100;
export const AUTOMATION_DELAY_MAX_DAYS = 3650;
export const AUTOMATION_RULES_MAX_PER_PROJECT = 100;

export const ON_CREATE_ASSIGNEE_MODES = ["none", "author", "specific"] as const;
export type OnCreateAssigneeMode = (typeof ON_CREATE_ASSIGNEE_MODES)[number];

export const AUTOMATION_RULE_KINDS = ["board_settings", "transfer_rule", "on_drop_rule"] as const;
export type AutomationRuleKind = (typeof AUTOMATION_RULE_KINDS)[number];

export const AUTOMATION_RUN_STATUSES = ["applied", "skipped", "failed"] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export interface BoardAutomationSettingsValues {
  autoMoveOnComplete: boolean;
  autoCompleteOnDropToDone: boolean;
  autoArchiveCompleted: boolean;
  autoArchiveDelayDays: number;
  onCreateDefaultFieldIds: string[];
  onCreateRequiredFieldIds: string[];
  onCreateAssigneeMode: OnCreateAssigneeMode;
  onCreateAssigneeUserId: string | null;
}

export const DEFAULT_BOARD_AUTOMATION_SETTINGS: BoardAutomationSettingsValues = {
  autoMoveOnComplete: true,
  autoCompleteOnDropToDone: false,
  autoArchiveCompleted: false,
  autoArchiveDelayDays: 0,
  onCreateDefaultFieldIds: [],
  onCreateRequiredFieldIds: [],
  onCreateAssigneeMode: "none",
  onCreateAssigneeUserId: null,
};

export interface BoardAutomationSettingsDto extends BoardAutomationSettingsValues {
  workspaceId: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
}

export interface BoardAutomationSettingsInput {
  autoMoveOnComplete?: boolean;
  autoCompleteOnDropToDone?: boolean;
  autoArchiveCompleted?: boolean;
  autoArchiveDelayDays?: number;
  onCreateDefaultFieldIds?: string[];
  onCreateRequiredFieldIds?: string[];
  onCreateAssigneeMode?: OnCreateAssigneeMode;
  onCreateAssigneeUserId?: string | null;
}

export interface BoardAutomationSettingsResponse {
  settings: BoardAutomationSettingsDto;
}

export interface TransferRuleDto {
  id: string;
  workspaceId: string;
  projectId: string;
  sourceColumnIds: string[];
  targetProjectId: string;
  targetColumnId: string;
  addAssigneeIds: string[];
  removeAssigneeIds: string[];
  fieldValues: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface TransferRuleInput {
  sourceColumnIds: string[];
  targetProjectId: string;
  targetColumnId: string;
  addAssigneeIds: string[];
  removeAssigneeIds: string[];
  fieldValues: Record<string, unknown>;
}

export interface TransferRulePatch {
  sourceColumnIds?: string[];
  targetProjectId?: string;
  targetColumnId?: string;
  addAssigneeIds?: string[];
  removeAssigneeIds?: string[];
  fieldValues?: Record<string, unknown>;
}

export interface TransferRuleListResponse {
  rules: TransferRuleDto[];
}

export interface TransferRuleResponse {
  rule: TransferRuleDto;
}

export interface OnDropRuleDto {
  id: string;
  workspaceId: string;
  projectId: string;
  columnId: string;
  setColumnId: string | null;
  dueDate: string | null;
  dueTime: string | null;
  assigneeUserId: string | null;
  fieldValues: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface OnDropRuleInput {
  columnId: string;
  setColumnId: string | null;
  dueDate: string | null;
  dueTime: string | null;
  assigneeUserId: string | null;
  fieldValues: Record<string, unknown>;
}

export interface OnDropRulePatch {
  columnId?: string;
  setColumnId?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  assigneeUserId?: string | null;
  fieldValues?: Record<string, unknown>;
}

export interface OnDropRuleListResponse {
  rules: OnDropRuleDto[];
}

export interface OnDropRuleResponse {
  rule: OnDropRuleDto;
}

export const AUTOMATION_RUNS_DEFAULT_LIMIT = 50;
export const AUTOMATION_RUNS_MAX_LIMIT = 100;

export interface AutomationRunDto {
  id: string;
  workspaceId: string;
  projectId: string;
  idempotencyKey: string;
  ruleKind: AutomationRuleKind;
  ruleId: string | null;
  taskId: string | null;
  actorId: string | null;
  status: AutomationRunStatus;
  result: Record<string, unknown>;
  createdAt: string;
}

export interface AutomationRunListResponse {
  runs: AutomationRunDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface AutomationRunListFilter {
  taskId?: string;
  ruleKind?: AutomationRuleKind;
  status?: AutomationRunStatus;
  limit?: number;
  offset?: number;
}

const ok = <T>(value: T): ValidationResult<T> => ({ ok: true, value });
const fail = (error: string): ValidationResult<never> => ({ ok: false, error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const SETTINGS_KEYS = new Set([
  "autoMoveOnComplete",
  "autoCompleteOnDropToDone",
  "autoArchiveCompleted",
  "autoArchiveDelayDays",
  "onCreateDefaultFieldIds",
  "onCreateRequiredFieldIds",
  "onCreateAssigneeMode",
  "onCreateAssigneeUserId",
]);

const TRANSFER_RULE_KEYS = new Set([
  "sourceColumnIds",
  "targetProjectId",
  "targetColumnId",
  "addAssigneeIds",
  "removeAssigneeIds",
  "fieldValues",
]);

const ON_DROP_RULE_KEYS = new Set([
  "columnId",
  "setColumnId",
  "dueDate",
  "dueTime",
  "assigneeUserId",
  "fieldValues",
]);

export function validateAutomationId(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return fail("automation_id_invalid");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > AUTOMATION_ID_MAX_LENGTH) {
    return fail("automation_id_invalid");
  }
  return ok(trimmed);
}

export function validateOnCreateAssigneeMode(
  value: unknown,
): ValidationResult<OnCreateAssigneeMode> {
  if (
    typeof value !== "string" ||
    !ON_CREATE_ASSIGNEE_MODES.includes(value as OnCreateAssigneeMode)
  ) {
    return fail("assignee_mode_invalid");
  }
  return ok(value as OnCreateAssigneeMode);
}

const parseIdList = (
  value: unknown,
  options: { max: number; allowEmpty: boolean; fieldIds?: boolean },
): ValidationResult<string[]> => {
  if (!Array.isArray(value)) {
    return fail("automation_ids_invalid");
  }
  if (!options.allowEmpty && value.length === 0) {
    return fail("automation_ids_required");
  }
  if (value.length > options.max) {
    return fail("automation_ids_too_many");
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const parsed = options.fieldIds ? validateFieldId(item) : validateAutomationId(item);
    if (!parsed.ok) {
      return fail("automation_ids_invalid");
    }
    if (seen.has(parsed.value)) {
      return fail("automation_ids_duplicate");
    }
    seen.add(parsed.value);
    ids.push(parsed.value);
  }
  return ok(ids);
};

const parseFieldValuesMap = (value: unknown): ValidationResult<Record<string, unknown>> => {
  const parsed = validateTaskFieldValuesMap(value);
  if (!parsed.ok) {
    return fail(parsed.error);
  }
  if (Object.keys(parsed.value).length > AUTOMATION_FIELD_VALUES_MAX) {
    return fail("field_values_too_many");
  }
  return ok(parsed.value);
};

const parseNullableId = (value: unknown): ValidationResult<string | null> => {
  if (value === null) {
    return ok(null);
  }
  return validateAutomationId(value);
};

export function validateBoardAutomationSettingsInput(
  input: unknown,
): ValidationResult<BoardAutomationSettingsInput> {
  if (!isRecord(input)) {
    return fail("automation_settings_invalid");
  }
  for (const key of Object.keys(input)) {
    if (!SETTINGS_KEYS.has(key)) {
      return fail("automation_settings_invalid");
    }
  }
  const settings: BoardAutomationSettingsInput = {};
  const booleanKeys = [
    "autoMoveOnComplete",
    "autoCompleteOnDropToDone",
    "autoArchiveCompleted",
  ] as const;
  for (const key of booleanKeys) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== "boolean") {
        return fail("automation_settings_invalid");
      }
      settings[key] = input[key];
    }
  }
  if (input.autoArchiveDelayDays !== undefined) {
    const delay = input.autoArchiveDelayDays;
    if (
      typeof delay !== "number" ||
      !Number.isInteger(delay) ||
      delay < 0 ||
      delay > AUTOMATION_DELAY_MAX_DAYS
    ) {
      return fail("automation_settings_invalid");
    }
    settings.autoArchiveDelayDays = delay;
  }
  if (input.onCreateDefaultFieldIds !== undefined) {
    const parsed = parseIdList(input.onCreateDefaultFieldIds, {
      max: AUTOMATION_ID_LIST_MAX,
      allowEmpty: true,
      fieldIds: true,
    });
    if (!parsed.ok) {
      return fail("automation_settings_invalid");
    }
    settings.onCreateDefaultFieldIds = parsed.value;
  }
  if (input.onCreateRequiredFieldIds !== undefined) {
    const parsed = parseIdList(input.onCreateRequiredFieldIds, {
      max: AUTOMATION_ID_LIST_MAX,
      allowEmpty: true,
      fieldIds: true,
    });
    if (!parsed.ok) {
      return fail("automation_settings_invalid");
    }
    settings.onCreateRequiredFieldIds = parsed.value;
  }
  if (input.onCreateAssigneeMode !== undefined) {
    const parsed = validateOnCreateAssigneeMode(input.onCreateAssigneeMode);
    if (!parsed.ok) {
      return fail("automation_settings_invalid");
    }
    settings.onCreateAssigneeMode = parsed.value;
  }
  if (input.onCreateAssigneeUserId !== undefined) {
    if (input.onCreateAssigneeUserId === null) {
      settings.onCreateAssigneeUserId = null;
    } else {
      const parsed = validateAutomationId(input.onCreateAssigneeUserId);
      if (!parsed.ok) {
        return fail("automation_settings_invalid");
      }
      settings.onCreateAssigneeUserId = parsed.value;
    }
  }
  return ok(settings);
}

export function validateTransferRuleInput(input: unknown): ValidationResult<TransferRuleInput> {
  if (!isRecord(input)) {
    return fail("transfer_rule_invalid");
  }
  for (const key of Object.keys(input)) {
    if (!TRANSFER_RULE_KEYS.has(key)) {
      return fail("transfer_rule_invalid");
    }
  }
  const sourceColumns = parseIdList(input.sourceColumnIds, {
    max: AUTOMATION_ID_LIST_MAX,
    allowEmpty: false,
  });
  if (!sourceColumns.ok) {
    return fail("transfer_rule_invalid");
  }
  const targetProject = validateAutomationId(input.targetProjectId);
  if (!targetProject.ok) {
    return fail("transfer_rule_invalid");
  }
  const targetColumn = validateAutomationId(input.targetColumnId);
  if (!targetColumn.ok) {
    return fail("transfer_rule_invalid");
  }
  const addAssignees =
    input.addAssigneeIds === undefined
      ? ok<string[]>([])
      : parseIdList(input.addAssigneeIds, { max: AUTOMATION_ID_LIST_MAX, allowEmpty: true });
  if (!addAssignees.ok) {
    return fail("transfer_rule_invalid");
  }
  const removeAssignees =
    input.removeAssigneeIds === undefined
      ? ok<string[]>([])
      : parseIdList(input.removeAssigneeIds, { max: AUTOMATION_ID_LIST_MAX, allowEmpty: true });
  if (!removeAssignees.ok) {
    return fail("transfer_rule_invalid");
  }
  const removeSet = new Set(removeAssignees.value);
  if (addAssignees.value.some((userId) => removeSet.has(userId))) {
    return fail("assignee_conflict");
  }
  const fieldValues =
    input.fieldValues === undefined
      ? ok<Record<string, unknown>>({})
      : parseFieldValuesMap(input.fieldValues);
  if (!fieldValues.ok) {
    return fail("transfer_rule_invalid");
  }
  return ok({
    sourceColumnIds: sourceColumns.value,
    targetProjectId: targetProject.value,
    targetColumnId: targetColumn.value,
    addAssigneeIds: addAssignees.value,
    removeAssigneeIds: removeAssignees.value,
    fieldValues: fieldValues.value,
  });
}

export function validateTransferRulePatch(input: unknown): ValidationResult<TransferRulePatch> {
  if (!isRecord(input)) {
    return fail("transfer_rule_invalid");
  }
  for (const key of Object.keys(input)) {
    if (!TRANSFER_RULE_KEYS.has(key)) {
      return fail("transfer_rule_invalid");
    }
  }
  const patch: TransferRulePatch = {};
  if (input.sourceColumnIds !== undefined) {
    const parsed = parseIdList(input.sourceColumnIds, {
      max: AUTOMATION_ID_LIST_MAX,
      allowEmpty: false,
    });
    if (!parsed.ok) {
      return fail("transfer_rule_invalid");
    }
    patch.sourceColumnIds = parsed.value;
  }
  if (input.targetProjectId !== undefined) {
    const parsed = validateAutomationId(input.targetProjectId);
    if (!parsed.ok) {
      return fail("transfer_rule_invalid");
    }
    patch.targetProjectId = parsed.value;
  }
  if (input.targetColumnId !== undefined) {
    const parsed = validateAutomationId(input.targetColumnId);
    if (!parsed.ok) {
      return fail("transfer_rule_invalid");
    }
    patch.targetColumnId = parsed.value;
  }
  if (input.addAssigneeIds !== undefined) {
    const parsed = parseIdList(input.addAssigneeIds, {
      max: AUTOMATION_ID_LIST_MAX,
      allowEmpty: true,
    });
    if (!parsed.ok) {
      return fail("transfer_rule_invalid");
    }
    patch.addAssigneeIds = parsed.value;
  }
  if (input.removeAssigneeIds !== undefined) {
    const parsed = parseIdList(input.removeAssigneeIds, {
      max: AUTOMATION_ID_LIST_MAX,
      allowEmpty: true,
    });
    if (!parsed.ok) {
      return fail("transfer_rule_invalid");
    }
    patch.removeAssigneeIds = parsed.value;
  }
  if (patch.addAssigneeIds && patch.removeAssigneeIds) {
    const removeSet = new Set(patch.removeAssigneeIds);
    if (patch.addAssigneeIds.some((userId) => removeSet.has(userId))) {
      return fail("assignee_conflict");
    }
  }
  if (input.fieldValues !== undefined) {
    const parsed = parseFieldValuesMap(input.fieldValues);
    if (!parsed.ok) {
      return fail("transfer_rule_invalid");
    }
    patch.fieldValues = parsed.value;
  }
  return ok(patch);
}

export function validateOnDropRuleInput(input: unknown): ValidationResult<OnDropRuleInput> {
  if (!isRecord(input)) {
    return fail("on_drop_rule_invalid");
  }
  for (const key of Object.keys(input)) {
    if (!ON_DROP_RULE_KEYS.has(key)) {
      return fail("on_drop_rule_invalid");
    }
  }
  const column = validateAutomationId(input.columnId);
  if (!column.ok) {
    return fail("on_drop_rule_invalid");
  }
  const setColumn =
    input.setColumnId === undefined || input.setColumnId === null
      ? ok<string | null>(null)
      : parseNullableId(input.setColumnId);
  if (!setColumn.ok) {
    return fail("on_drop_rule_invalid");
  }
  const dueDate = validateDueDate(input.dueDate);
  if (!dueDate.ok) {
    return fail("on_drop_rule_invalid");
  }
  const dueTime = validateDueTime(input.dueTime);
  if (!dueTime.ok) {
    return fail("on_drop_rule_invalid");
  }
  if (dueTime.value !== null && dueDate.value === null) {
    return fail("due_date_required");
  }
  const assignee =
    input.assigneeUserId === undefined || input.assigneeUserId === null
      ? ok<string | null>(null)
      : parseNullableId(input.assigneeUserId);
  if (!assignee.ok) {
    return fail("on_drop_rule_invalid");
  }
  const fieldValues =
    input.fieldValues === undefined
      ? ok<Record<string, unknown>>({})
      : parseFieldValuesMap(input.fieldValues);
  if (!fieldValues.ok) {
    return fail("on_drop_rule_invalid");
  }
  if (
    setColumn.value === null &&
    dueDate.value === null &&
    dueTime.value === null &&
    assignee.value === null &&
    Object.keys(fieldValues.value).length === 0
  ) {
    return fail("automation_action_required");
  }
  return ok({
    columnId: column.value,
    setColumnId: setColumn.value,
    dueDate: dueDate.value,
    dueTime: dueTime.value,
    assigneeUserId: assignee.value,
    fieldValues: fieldValues.value,
  });
}

export function validateOnDropRulePatch(input: unknown): ValidationResult<OnDropRulePatch> {
  if (!isRecord(input)) {
    return fail("on_drop_rule_invalid");
  }
  for (const key of Object.keys(input)) {
    if (!ON_DROP_RULE_KEYS.has(key)) {
      return fail("on_drop_rule_invalid");
    }
  }
  const patch: OnDropRulePatch = {};
  if (input.columnId !== undefined) {
    const parsed = validateAutomationId(input.columnId);
    if (!parsed.ok) {
      return fail("on_drop_rule_invalid");
    }
    patch.columnId = parsed.value;
  }
  if (input.setColumnId !== undefined) {
    const parsed = parseNullableId(input.setColumnId);
    if (!parsed.ok) {
      return fail("on_drop_rule_invalid");
    }
    patch.setColumnId = parsed.value;
  }
  if (input.dueDate !== undefined) {
    const parsed = validateDueDate(input.dueDate);
    if (!parsed.ok) {
      return fail("on_drop_rule_invalid");
    }
    patch.dueDate = parsed.value;
  }
  if (input.dueTime !== undefined) {
    const parsed = validateDueTime(input.dueTime);
    if (!parsed.ok) {
      return fail("on_drop_rule_invalid");
    }
    patch.dueTime = parsed.value;
  }
  if (input.assigneeUserId !== undefined) {
    const parsed = parseNullableId(input.assigneeUserId);
    if (!parsed.ok) {
      return fail("on_drop_rule_invalid");
    }
    patch.assigneeUserId = parsed.value;
  }
  if (input.fieldValues !== undefined) {
    const parsed = parseFieldValuesMap(input.fieldValues);
    if (!parsed.ok) {
      return fail("on_drop_rule_invalid");
    }
    patch.fieldValues = parsed.value;
  }
  return ok(patch);
}
