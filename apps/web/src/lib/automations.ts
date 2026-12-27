import {
  AUTOMATION_DELAY_MAX_DAYS,
  DEFAULT_BOARD_AUTOMATION_SETTINGS,
  ON_CREATE_ASSIGNEE_MODES,
  validateDueDate,
  validateDueTime,
  type AutomationRuleKind,
  type AutomationRunDto,
  type AutomationRunListFilter,
  type AutomationRunStatus,
  type BoardAutomationSettingsInput,
  type BoardAutomationSettingsValues,
  type ColumnDto,
  type FieldType,
  type OnCreateAssigneeMode,
  type OnDropRuleDto,
  type OnDropRuleInput,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TransferRuleDto,
  type TransferRuleInput,
  type ValidationResult,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import {
  fieldEditorValue,
  parseFieldEditorValue,
  resolveFieldLabel,
  type FieldEditorValue,
} from "./fields";
import { formatDueDate } from "./format";

const ok = <T>(value: T): ValidationResult<T> => ({ ok: true, value });
const fail = (error: string): ValidationResult<never> => ({ ok: false, error });

export const canViewAutomations = (permissions: ProjectPermissionsDto | null): boolean =>
  permissions?.projectFlags.view_project ?? false;

export const canManageAutomations = (permissions: ProjectPermissionsDto | null): boolean =>
  permissions?.projectFlags.manage_automations ?? false;

export interface AutomationEditorLockState {
  readonly transferSaving: boolean;
  readonly onDropSaving: boolean;
}

export const isAutomationEditorLocked = (state: AutomationEditorLockState): boolean =>
  state.transferSaving || state.onDropSaving;

export const AUTOMATION_TAB_LABELS = {
  settings: "Настройки доски",
  transfer: "Правила передачи",
  onDrop: "Правила on-drop",
  runs: "История запусков",
} as const;

export type AutomationTab = keyof typeof AUTOMATION_TAB_LABELS;

export const AUTOMATION_RULE_KIND_LABELS: Record<AutomationRuleKind, string> = {
  board_settings: "Настройки доски",
  transfer_rule: "Передача задачи",
  on_drop_rule: "Правило on-drop",
};

export const AUTOMATION_RUN_STATUS_LABELS: Record<AutomationRunStatus, string> = {
  applied: "Применено",
  skipped: "Пропущено",
  failed: "Ошибка",
};

export const ON_CREATE_ASSIGNEE_MODE_LABELS: Record<OnCreateAssigneeMode, string> = {
  none: "Не назначать",
  author: "Автор задачи",
  specific: "Конкретный участник",
};

export const AUTOMATION_RUN_REASON_LABELS: Record<string, string> = {
  no_default_values: "Нет значений по умолчанию",
  already_assigned: "Участник уже назначен",
  loop_detected: "Обнаружен цикл правил",
  max_chain_depth: "Достигнута максимальная глубина цепочки",
  no_changes: "Изменений нет",
  target_project_unavailable: "Целевой проект недоступен",
  target_column_unavailable: "Целевая колонка недоступна",
  target_project_inaccessible: "Нет доступа к целевому проекту",
};

export const AUTOMATION_RUN_ACTION_LABELS: Record<string, string> = {
  on_create_defaults: "Значения полей по умолчанию",
  on_create_assignee: "Назначение участника при создании",
  auto_move_on_complete: "Перенос в готовую колонку при завершении",
  auto_complete_on_drop: "Завершение при переносе в готовую колонку",
  auto_archive_completed: "Архивация завершённых задач",
  loop_guard: "Защита от циклов",
};

export const formatAutomationRuleKind = (kind: string): string =>
  AUTOMATION_RULE_KIND_LABELS[kind as AutomationRuleKind] ?? kind;

export const formatAutomationRunStatus = (status: string): string =>
  AUTOMATION_RUN_STATUS_LABELS[status as AutomationRunStatus] ?? status;

export const formatOnCreateAssigneeMode = (mode: string): string =>
  ON_CREATE_ASSIGNEE_MODE_LABELS[mode as OnCreateAssigneeMode] ?? mode;

export const formatAutomationRuleId = (ruleId: string | null): string => {
  if (!ruleId) {
    return "—";
  }
  return AUTOMATION_RUN_ACTION_LABELS[ruleId] ?? ruleId;
};

export const formatAutomationRunResult = (
  run: Pick<AutomationRunDto, "status" | "result" | "ruleId">,
): string => {
  const reason = run.result.reason;
  if (typeof reason === "string" && reason.trim().length > 0) {
    return AUTOMATION_RUN_REASON_LABELS[reason] ?? reason;
  }
  const details: string[] = [];
  const fieldValues = run.result.fieldValues;
  if (
    fieldValues !== null &&
    typeof fieldValues === "object" &&
    !Array.isArray(fieldValues) &&
    Object.keys(fieldValues).length > 0
  ) {
    details.push(`Полей: ${Object.keys(fieldValues).length}`);
  }
  if (details.length === 0 && run.ruleId) {
    const action = AUTOMATION_RUN_ACTION_LABELS[run.ruleId];
    if (action) {
      details.push(action);
    }
  }
  if (details.length > 0) {
    return details.join("; ");
  }
  if (run.status === "failed") {
    return "Ошибка выполнения";
  }
  if (run.status === "skipped") {
    return "Действие не требовалось";
  }
  return "Изменения применены";
};

export const buildAutomationRunsQuery = (filter: AutomationRunListFilter = {}): URLSearchParams => {
  const query = new URLSearchParams();
  const taskId = filter.taskId?.trim();
  if (taskId) {
    query.set("taskId", taskId);
  }
  if (filter.ruleKind) {
    query.set("ruleKind", filter.ruleKind);
  }
  if (filter.status) {
    query.set("status", filter.status);
  }
  if (filter.limit !== undefined) {
    query.set("limit", String(filter.limit));
  }
  if (filter.offset !== undefined) {
    query.set("offset", String(filter.offset));
  }
  return query;
};

export const normalizeAutomationIds = (ids: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
};

export const enabledAutomationFieldSettings = (
  settings: readonly ProjectFieldSettingDto[],
): ProjectFieldSettingDto[] =>
  [...settings]
    .filter((setting) => setting.field.archivedAt === null)
    .sort(
      (left, right) => left.position - right.position || left.fieldId.localeCompare(right.fieldId),
    );

export interface AutomationFieldOption {
  readonly fieldId: string;
  readonly label: string;
  readonly type: FieldType;
  readonly setting: ProjectFieldSettingDto;
}

export const buildAutomationFieldOptions = (
  settings: readonly ProjectFieldSettingDto[],
): AutomationFieldOption[] =>
  enabledAutomationFieldSettings(settings).map((setting) => ({
    fieldId: setting.fieldId,
    label: resolveFieldLabel(setting),
    type: setting.field.type,
    setting,
  }));

export const buildAutomationColumnOptions = (columns: readonly ColumnDto[]): ColumnDto[] =>
  [...columns].sort(
    (left, right) => left.position - right.position || left.name.localeCompare(right.name, "ru"),
  );

export const buildAutomationMemberOptions = (
  members: readonly WorkspaceMemberDto[],
): WorkspaceMemberDto[] =>
  [...members].sort((left, right) => left.displayName.localeCompare(right.displayName, "ru"));

export const resolveAutomationColumnName = (
  columns: readonly ColumnDto[],
  columnId: string,
): string => columns.find((column) => column.id === columnId)?.name ?? columnId;

export const resolveAutomationMemberName = (
  members: readonly WorkspaceMemberDto[],
  userId: string,
): string => members.find((member) => member.userId === userId)?.displayName ?? userId;

export const resolveAutomationProjectName = (
  projects: readonly ProjectDto[],
  projectId: string,
): string => projects.find((project) => project.id === projectId)?.name ?? projectId;

export interface TransferRuleSummaryContext {
  readonly columns: readonly ColumnDto[];
  readonly projects: readonly ProjectDto[];
  readonly targetColumnsByProject?: Readonly<Record<string, readonly ColumnDto[]>>;
  readonly members?: readonly WorkspaceMemberDto[];
}

export const summarizeTransferRule = (
  rule: TransferRuleDto,
  context: TransferRuleSummaryContext,
): string => {
  const sources =
    rule.sourceColumnIds.length > 0
      ? rule.sourceColumnIds
          .map((columnId) => resolveAutomationColumnName(context.columns, columnId))
          .join(", ")
      : "—";
  const targetProject = resolveAutomationProjectName(context.projects, rule.targetProjectId);
  const targetColumns = context.targetColumnsByProject?.[rule.targetProjectId] ?? [];
  const targetColumn = resolveAutomationColumnName(targetColumns, rule.targetColumnId);
  const parts = [`Колонки: ${sources}`, `Цель: ${targetProject} / ${targetColumn}`];
  if (rule.addAssigneeIds.length > 0) {
    const names = rule.addAssigneeIds.map((userId) =>
      resolveAutomationMemberName(context.members ?? [], userId),
    );
    parts.push(`Добавить: ${names.join(", ")}`);
  }
  if (rule.removeAssigneeIds.length > 0) {
    const names = rule.removeAssigneeIds.map((userId) =>
      resolveAutomationMemberName(context.members ?? [], userId),
    );
    parts.push(`Убрать: ${names.join(", ")}`);
  }
  const fieldCount = Object.keys(rule.fieldValues).length;
  if (fieldCount > 0) {
    parts.push(`Полей: ${fieldCount}`);
  }
  return parts.join(" · ");
};

export interface OnDropRuleSummaryContext {
  readonly columns: readonly ColumnDto[];
  readonly members?: readonly WorkspaceMemberDto[];
}

export const summarizeOnDropRule = (
  rule: OnDropRuleDto,
  context: OnDropRuleSummaryContext,
): string => {
  const triggerColumn = resolveAutomationColumnName(context.columns, rule.columnId);
  const parts = [`При попадании в «${triggerColumn}»`];
  if (rule.setColumnId) {
    parts.push(`перенести в «${resolveAutomationColumnName(context.columns, rule.setColumnId)}»`);
  }
  if (rule.dueDate) {
    parts.push(`срок ${formatDueDate(rule.dueDate, rule.dueTime)}`);
  }
  if (rule.assigneeUserId) {
    parts.push(
      `назначить ${resolveAutomationMemberName(context.members ?? [], rule.assigneeUserId)}`,
    );
  }
  const fieldCount = Object.keys(rule.fieldValues).length;
  if (fieldCount > 0) {
    parts.push(`полей: ${fieldCount}`);
  }
  return parts.join("; ");
};

export interface BoardSettingsDraft {
  readonly autoMoveOnComplete: boolean;
  readonly autoCompleteOnDropToDone: boolean;
  readonly autoArchiveCompleted: boolean;
  readonly autoArchiveDelayDays: string;
  readonly onCreateDefaultFieldIds: string[];
  readonly onCreateRequiredFieldIds: string[];
  readonly onCreateAssigneeMode: OnCreateAssigneeMode;
  readonly onCreateAssigneeUserId: string;
}

export interface BoardSettingsValidationContext {
  readonly enabledFieldIds?: readonly string[];
  readonly memberIds?: readonly string[];
}

export const buildBoardSettingsDraft = (
  settings?: BoardAutomationSettingsValues | null,
): BoardSettingsDraft => {
  const source = settings ?? DEFAULT_BOARD_AUTOMATION_SETTINGS;
  return {
    autoMoveOnComplete: source.autoMoveOnComplete,
    autoCompleteOnDropToDone: source.autoCompleteOnDropToDone,
    autoArchiveCompleted: source.autoArchiveCompleted,
    autoArchiveDelayDays: String(source.autoArchiveDelayDays),
    onCreateDefaultFieldIds: [...source.onCreateDefaultFieldIds],
    onCreateRequiredFieldIds: [...source.onCreateRequiredFieldIds],
    onCreateAssigneeMode: source.onCreateAssigneeMode,
    onCreateAssigneeUserId: source.onCreateAssigneeUserId ?? "",
  };
};

const parseDelayDays = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > AUTOMATION_DELAY_MAX_DAYS) {
    return null;
  }
  return value;
};

const validateFieldIds = (
  ids: readonly string[],
  enabledFieldIds: readonly string[] | undefined,
): ValidationResult<string[]> => {
  const normalized = normalizeAutomationIds(ids);
  if (enabledFieldIds) {
    const allowed = new Set(enabledFieldIds);
    if (normalized.some((fieldId) => !allowed.has(fieldId))) {
      return fail("automation_field_unavailable");
    }
  }
  return ok(normalized);
};

export const validateBoardSettingsDraft = (
  draft: BoardSettingsDraft,
  context: BoardSettingsValidationContext = {},
): ValidationResult<BoardAutomationSettingsInput> => {
  let delayDays = 0;
  if (draft.autoArchiveCompleted) {
    const parsedDelay = parseDelayDays(draft.autoArchiveDelayDays);
    if (parsedDelay === null) {
      return fail("automation_delay_invalid");
    }
    delayDays = parsedDelay;
  }
  if (!ON_CREATE_ASSIGNEE_MODES.includes(draft.onCreateAssigneeMode)) {
    return fail("assignee_mode_invalid");
  }
  const defaultFields = validateFieldIds(draft.onCreateDefaultFieldIds, context.enabledFieldIds);
  if (!defaultFields.ok) {
    return defaultFields;
  }
  const requiredFields = validateFieldIds(draft.onCreateRequiredFieldIds, context.enabledFieldIds);
  if (!requiredFields.ok) {
    return requiredFields;
  }
  let assigneeUserId: string | null = null;
  if (draft.onCreateAssigneeMode === "specific") {
    const trimmed = draft.onCreateAssigneeUserId.trim();
    if (trimmed.length === 0) {
      return fail("automation_assignee_required");
    }
    if (context.memberIds && !context.memberIds.includes(trimmed)) {
      return fail("automation_member_unavailable");
    }
    assigneeUserId = trimmed;
  }
  return ok({
    autoMoveOnComplete: draft.autoMoveOnComplete,
    autoCompleteOnDropToDone: draft.autoCompleteOnDropToDone,
    autoArchiveCompleted: draft.autoArchiveCompleted,
    autoArchiveDelayDays: delayDays,
    onCreateDefaultFieldIds: defaultFields.value,
    onCreateRequiredFieldIds: requiredFields.value,
    onCreateAssigneeMode: draft.onCreateAssigneeMode,
    onCreateAssigneeUserId: assigneeUserId,
  });
};

const sameStringList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

export const buildBoardSettingsPatch = (
  previous: BoardAutomationSettingsValues | null,
  next: BoardAutomationSettingsInput,
): BoardAutomationSettingsInput => {
  if (!previous) {
    return { ...next };
  }
  const patch: BoardAutomationSettingsInput = {};
  if (
    next.autoMoveOnComplete !== undefined &&
    next.autoMoveOnComplete !== previous.autoMoveOnComplete
  ) {
    patch.autoMoveOnComplete = next.autoMoveOnComplete;
  }
  if (
    next.autoCompleteOnDropToDone !== undefined &&
    next.autoCompleteOnDropToDone !== previous.autoCompleteOnDropToDone
  ) {
    patch.autoCompleteOnDropToDone = next.autoCompleteOnDropToDone;
  }
  if (
    next.autoArchiveCompleted !== undefined &&
    next.autoArchiveCompleted !== previous.autoArchiveCompleted
  ) {
    patch.autoArchiveCompleted = next.autoArchiveCompleted;
  }
  if (
    next.autoArchiveDelayDays !== undefined &&
    next.autoArchiveDelayDays !== previous.autoArchiveDelayDays
  ) {
    patch.autoArchiveDelayDays = next.autoArchiveDelayDays;
  }
  if (
    next.onCreateDefaultFieldIds !== undefined &&
    !sameStringList(next.onCreateDefaultFieldIds, previous.onCreateDefaultFieldIds)
  ) {
    patch.onCreateDefaultFieldIds = next.onCreateDefaultFieldIds;
  }
  if (
    next.onCreateRequiredFieldIds !== undefined &&
    !sameStringList(next.onCreateRequiredFieldIds, previous.onCreateRequiredFieldIds)
  ) {
    patch.onCreateRequiredFieldIds = next.onCreateRequiredFieldIds;
  }
  if (
    next.onCreateAssigneeMode !== undefined &&
    next.onCreateAssigneeMode !== previous.onCreateAssigneeMode
  ) {
    patch.onCreateAssigneeMode = next.onCreateAssigneeMode;
  }
  if (
    next.onCreateAssigneeUserId !== undefined &&
    next.onCreateAssigneeUserId !== previous.onCreateAssigneeUserId
  ) {
    patch.onCreateAssigneeUserId = next.onCreateAssigneeUserId;
  }
  return patch;
};

export type AutomationFieldDraftValue = FieldEditorValue | null;

export type AutomationFieldAction = "ignore" | "set" | "clear";

const hasOwn = (record: Readonly<Record<string, unknown>>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

export const automationFieldAction = (
  drafts: Readonly<Record<string, AutomationFieldDraftValue>>,
  fieldId: string,
): AutomationFieldAction => {
  if (!hasOwn(drafts, fieldId) || drafts[fieldId] === undefined) {
    return "ignore";
  }
  return drafts[fieldId] === null ? "clear" : "set";
};

export const setAutomationFieldAction = (
  drafts: Readonly<Record<string, AutomationFieldDraftValue>>,
  setting: ProjectFieldSettingDto,
  action: AutomationFieldAction,
): Record<string, AutomationFieldDraftValue> => {
  const next = { ...drafts };
  if (action === "ignore") {
    delete next[setting.fieldId];
    return next;
  }
  if (action === "clear") {
    next[setting.fieldId] = null;
    return next;
  }
  const existing = next[setting.fieldId];
  if (existing !== undefined && existing !== null) {
    return next;
  }
  next[setting.fieldId] = fieldEditorValue(setting, undefined);
  return next;
};

const editableValue = (value: unknown): AutomationFieldDraftValue | undefined => {
  if (value === null) {
    return null;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return undefined;
};

export const toEditableFieldValues = (
  values?: Readonly<Record<string, unknown>> | null,
): Record<string, AutomationFieldDraftValue> => {
  const drafts: Record<string, AutomationFieldDraftValue> = {};
  if (!values) {
    return drafts;
  }
  for (const [fieldId, value] of Object.entries(values)) {
    const converted = editableValue(value);
    if (converted !== undefined) {
      drafts[fieldId] = converted;
    }
  }
  return drafts;
};

const buildRuleFieldDrafts = (
  values: Readonly<Record<string, unknown>>,
  settings?: readonly ProjectFieldSettingDto[],
): Record<string, AutomationFieldDraftValue> => {
  const drafts = toEditableFieldValues(values);
  if (!settings) {
    return drafts;
  }
  const settingById = new Map(
    enabledAutomationFieldSettings(settings).map((setting) => [setting.fieldId, setting]),
  );
  for (const [fieldId, value] of Object.entries(values)) {
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      drafts[fieldId] = null;
      continue;
    }
    const setting = settingById.get(fieldId);
    if (setting) {
      drafts[fieldId] = fieldEditorValue(setting, value);
    }
  }
  return drafts;
};

export interface TransferRuleDraft {
  readonly sourceColumnIds: string[];
  readonly targetProjectId: string;
  readonly targetColumnId: string;
  readonly addAssigneeIds: string[];
  readonly removeAssigneeIds: string[];
  readonly fieldValues: Record<string, AutomationFieldDraftValue>;
}

export const emptyTransferRuleDraft = (): TransferRuleDraft => ({
  sourceColumnIds: [],
  targetProjectId: "",
  targetColumnId: "",
  addAssigneeIds: [],
  removeAssigneeIds: [],
  fieldValues: {},
});

export const buildTransferRuleDraft = (
  rule?: TransferRuleDto | null,
  targetFieldSettings?: readonly ProjectFieldSettingDto[],
): TransferRuleDraft => {
  if (!rule) {
    return emptyTransferRuleDraft();
  }
  return {
    sourceColumnIds: [...rule.sourceColumnIds],
    targetProjectId: rule.targetProjectId,
    targetColumnId: rule.targetColumnId,
    addAssigneeIds: [...rule.addAssigneeIds],
    removeAssigneeIds: [...rule.removeAssigneeIds],
    fieldValues: buildRuleFieldDrafts(rule.fieldValues, targetFieldSettings),
  };
};

export interface TransferRuleValidationContext {
  readonly currentColumns?: readonly ColumnDto[];
  readonly targetColumns?: readonly ColumnDto[];
  readonly targetFieldSettings?: readonly ProjectFieldSettingDto[];
  readonly memberIds?: readonly string[];
}

const buildFieldValuesPayload = (
  drafts: Readonly<Record<string, AutomationFieldDraftValue>>,
  settings?: readonly ProjectFieldSettingDto[],
): ValidationResult<Record<string, unknown>> => {
  const payload: Record<string, unknown> = {};
  const enabledSettings = settings ? enabledAutomationFieldSettings(settings) : null;
  const settingById = enabledSettings
    ? new Map(enabledSettings.map((setting) => [setting.fieldId, setting]))
    : null;
  for (const [fieldId, raw] of Object.entries(drafts)) {
    if (raw === undefined) {
      continue;
    }
    if (raw === null) {
      payload[fieldId] = null;
      continue;
    }
    const setting = settingById?.get(fieldId);
    if (setting) {
      const parsed = parseFieldEditorValue(setting.field.type, raw, setting.field.options, false);
      if (!parsed.ok) {
        return fail(parsed.error);
      }
      if (parsed.value === null) {
        return fail("field_value_required");
      }
      payload[fieldId] = parsed.value;
      continue;
    }
    if (typeof raw === "boolean") {
      payload[fieldId] = raw;
      continue;
    }
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        return fail("field_value_required");
      }
      payload[fieldId] = trimmed;
      continue;
    }
    payload[fieldId] = raw;
  }
  return ok(payload);
};

export const validateTransferRuleDraft = (
  draft: TransferRuleDraft,
  context: TransferRuleValidationContext = {},
): ValidationResult<TransferRuleInput> => {
  const sourceColumnIds = normalizeAutomationIds(draft.sourceColumnIds);
  if (sourceColumnIds.length === 0) {
    return fail("automation_source_columns_required");
  }
  if (context.currentColumns) {
    const allowed = new Set(context.currentColumns.map((column) => column.id));
    if (sourceColumnIds.some((columnId) => !allowed.has(columnId))) {
      return fail("automation_source_column_unavailable");
    }
  }
  const targetProjectId = draft.targetProjectId.trim();
  if (targetProjectId.length === 0) {
    return fail("automation_target_project_required");
  }
  const targetColumnId = draft.targetColumnId.trim();
  if (targetColumnId.length === 0) {
    return fail("automation_target_column_required");
  }
  if (
    context.targetColumns &&
    !context.targetColumns.some((column) => column.id === targetColumnId)
  ) {
    return fail("automation_target_column_unavailable");
  }
  const addAssigneeIds = normalizeAutomationIds(draft.addAssigneeIds);
  const removeAssigneeIds = normalizeAutomationIds(draft.removeAssigneeIds);
  if (addAssigneeIds.some((userId) => removeAssigneeIds.includes(userId))) {
    return fail("assignee_conflict");
  }
  if (context.memberIds) {
    const allowed = new Set(context.memberIds);
    if (
      addAssigneeIds.some((userId) => !allowed.has(userId)) ||
      removeAssigneeIds.some((userId) => !allowed.has(userId))
    ) {
      return fail("automation_member_unavailable");
    }
  }
  const fieldValues = buildFieldValuesPayload(draft.fieldValues, context.targetFieldSettings);
  if (!fieldValues.ok) {
    return fieldValues;
  }
  return ok({
    sourceColumnIds,
    targetProjectId,
    targetColumnId,
    addAssigneeIds,
    removeAssigneeIds,
    fieldValues: fieldValues.value,
  });
};

export interface OnDropRuleDraft {
  readonly columnId: string;
  readonly setColumnId: string;
  readonly dueDate: string;
  readonly dueTime: string;
  readonly assigneeUserId: string;
  readonly fieldValues: Record<string, AutomationFieldDraftValue>;
}

export const emptyOnDropRuleDraft = (): OnDropRuleDraft => ({
  columnId: "",
  setColumnId: "",
  dueDate: "",
  dueTime: "",
  assigneeUserId: "",
  fieldValues: {},
});

export const buildOnDropRuleDraft = (
  rule?: OnDropRuleDto | null,
  fieldSettings?: readonly ProjectFieldSettingDto[],
): OnDropRuleDraft => {
  if (!rule) {
    return emptyOnDropRuleDraft();
  }
  return {
    columnId: rule.columnId,
    setColumnId: rule.setColumnId ?? "",
    dueDate: rule.dueDate ?? "",
    dueTime: rule.dueTime ?? "",
    assigneeUserId: rule.assigneeUserId ?? "",
    fieldValues: buildRuleFieldDrafts(rule.fieldValues, fieldSettings),
  };
};

export const onDropDueDateInputValue = (dueDate: string): string =>
  dueDate.length > 0 ? dueDate.slice(0, 10) : "";

export const findOnDropRuleForColumn = (
  rules: readonly OnDropRuleDto[] | undefined,
  columnId: string,
  excludeRuleId: string | null = null,
): OnDropRuleDto | null => {
  const trimmed = columnId.trim();
  if (trimmed.length === 0 || !rules) {
    return null;
  }
  return rules.find((rule) => rule.columnId === trimmed && rule.id !== excludeRuleId) ?? null;
};

export interface OnDropRuleValidationContext {
  readonly columns?: readonly ColumnDto[];
  readonly rules?: readonly OnDropRuleDto[];
  readonly editingRuleId?: string | null;
  readonly fieldSettings?: readonly ProjectFieldSettingDto[];
  readonly memberIds?: readonly string[];
}

export const validateOnDropRuleDraft = (
  draft: OnDropRuleDraft,
  context: OnDropRuleValidationContext = {},
): ValidationResult<OnDropRuleInput> => {
  const columnId = draft.columnId.trim();
  if (columnId.length === 0) {
    return fail("automation_on_drop_column_required");
  }
  if (context.columns && !context.columns.some((column) => column.id === columnId)) {
    return fail("automation_on_drop_column_unavailable");
  }
  if (findOnDropRuleForColumn(context.rules, columnId, context.editingRuleId ?? null)) {
    return fail("automation_on_drop_column_duplicate");
  }
  const rawSetColumnId = draft.setColumnId.trim();
  if (rawSetColumnId.length > 0 && context.columns) {
    if (!context.columns.some((column) => column.id === rawSetColumnId)) {
      return fail("automation_set_column_unavailable");
    }
  }
  const setColumnId = rawSetColumnId.length > 0 ? rawSetColumnId : null;
  const parsedDueDate = validateDueDate(draft.dueDate);
  if (!parsedDueDate.ok) {
    return fail(parsedDueDate.error);
  }
  const parsedDueTime = validateDueTime(draft.dueTime);
  if (!parsedDueTime.ok) {
    return fail(parsedDueTime.error);
  }
  if (parsedDueTime.value !== null && parsedDueDate.value === null) {
    return fail("due_date_required");
  }
  const rawAssignee = draft.assigneeUserId.trim();
  if (rawAssignee.length > 0 && context.memberIds) {
    if (!context.memberIds.includes(rawAssignee)) {
      return fail("automation_member_unavailable");
    }
  }
  const assigneeUserId = rawAssignee.length > 0 ? rawAssignee : null;
  const fieldValues = buildFieldValuesPayload(draft.fieldValues, context.fieldSettings);
  if (!fieldValues.ok) {
    return fieldValues;
  }
  if (
    setColumnId === null &&
    parsedDueDate.value === null &&
    parsedDueTime.value === null &&
    assigneeUserId === null &&
    Object.keys(fieldValues.value).length === 0
  ) {
    return fail("automation_action_required");
  }
  return ok({
    columnId,
    setColumnId,
    dueDate: parsedDueDate.value,
    dueTime: parsedDueTime.value,
    assigneeUserId,
    fieldValues: fieldValues.value,
  });
};
