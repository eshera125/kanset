import { describe, expect, it } from "vitest";
import {
  AUTOMATION_DELAY_MAX_DAYS,
  makeProjectPermissionFlags,
  type AutomationRunDto,
  type BoardAutomationSettingsDto,
  type ColumnDto,
  type FieldDefinitionDto,
  type OnDropRuleDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TransferRuleDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import {
  automationFieldAction,
  buildAutomationColumnOptions,
  buildAutomationFieldOptions,
  buildAutomationMemberOptions,
  buildAutomationRunsQuery,
  buildBoardSettingsDraft,
  buildBoardSettingsPatch,
  buildOnDropRuleDraft,
  buildTransferRuleDraft,
  canManageAutomations,
  canViewAutomations,
  findOnDropRuleForColumn,
  formatAutomationRuleId,
  formatAutomationRuleKind,
  formatAutomationRunResult,
  formatAutomationRunStatus,
  formatOnCreateAssigneeMode,
  isAutomationEditorLocked,
  onDropDueDateInputValue,
  setAutomationFieldAction,
  summarizeOnDropRule,
  summarizeTransferRule,
  validateBoardSettingsDraft,
  validateOnDropRuleDraft,
  validateTransferRuleDraft,
} from "./automations";
import { formatDueDate } from "./format";

const makeColumn = (overrides: Partial<ColumnDto> = {}): ColumnDto => ({
  id: "c-1",
  workspaceId: "ws-1",
  projectId: "p-1",
  name: "В работе",
  color: null,
  position: 0,
  isDoneColumn: false,
  hidden: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const makeField = (overrides: Partial<FieldDefinitionDto> = {}): FieldDefinitionDto => ({
  id: "f-1",
  workspaceId: "ws-1",
  name: "Поле",
  type: "select",
  options: [],
  createdBy: "u-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

const makeSetting = (
  overrides: Partial<ProjectFieldSettingDto> = {},
  fieldOverrides: Partial<FieldDefinitionDto> = {},
): ProjectFieldSettingDto => ({
  projectId: "p-1",
  workspaceId: "ws-1",
  fieldId: overrides.fieldId ?? "f-1",
  field: makeField({ id: overrides.fieldId ?? "f-1", ...fieldOverrides }),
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

const makeProject = (overrides: Partial<ProjectDto> = {}): ProjectDto => ({
  id: "p-1",
  workspaceId: "ws-1",
  name: "Основной",
  color: null,
  icon: null,
  prefix: "MAIN",
  description: null,
  background: null,
  archivedAt: null,
  boardSettings: { defaultGroupField: "status", doneColumnId: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const members: WorkspaceMemberDto[] = [
  {
    workspaceId: "ws-1",
    userId: "u-2",
    displayName: "Борис",
    email: "boris@example.com",
    role: "member",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    workspaceId: "ws-1",
    userId: "u-1",
    displayName: "Анна",
    email: "anna@example.com",
    role: "owner",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

const makeTransferRule = (overrides: Partial<TransferRuleDto> = {}): TransferRuleDto => ({
  id: "r-1",
  workspaceId: "ws-1",
  projectId: "p-1",
  sourceColumnIds: ["c-1"],
  targetProjectId: "p-2",
  targetColumnId: "c-2",
  addAssigneeIds: ["u-1"],
  removeAssigneeIds: [],
  fieldValues: { "f-1": "opt-a" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const makeOnDropRule = (overrides: Partial<OnDropRuleDto> = {}): OnDropRuleDto => ({
  id: "od-1",
  workspaceId: "ws-1",
  projectId: "p-1",
  columnId: "c-1",
  setColumnId: "c-2",
  dueDate: null,
  dueTime: null,
  assigneeUserId: null,
  fieldValues: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const makeSettings = (
  overrides: Partial<BoardAutomationSettingsDto> = {},
): BoardAutomationSettingsDto => ({
  workspaceId: "ws-1",
  projectId: "p-1",
  autoMoveOnComplete: true,
  autoCompleteOnDropToDone: false,
  autoArchiveCompleted: false,
  autoArchiveDelayDays: 0,
  onCreateDefaultFieldIds: [],
  onCreateRequiredFieldIds: [],
  onCreateAssigneeMode: "none",
  onCreateAssigneeUserId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const makeRun = (overrides: Partial<AutomationRunDto> = {}): AutomationRunDto => ({
  id: "run-1",
  workspaceId: "ws-1",
  projectId: "p-1",
  idempotencyKey: "key",
  ruleKind: "board_settings",
  ruleId: "auto_move_on_complete",
  taskId: "t-1",
  actorId: "u-1",
  status: "applied",
  result: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const makePermissions = (flags: Parameters<typeof makeProjectPermissionFlags>[0]) => {
  const projectFlags = makeProjectPermissionFlags(flags);
  return {
    projectId: "p-1",
    workspaceId: "ws-1",
    userId: "u-1",
    workspaceRole: "member",
    workspaceAdmin: false,
    ownOnly: false,
    projectFlags,
    taskFlags: { assigned: projectFlags, unassigned: projectFlags },
    roles: [],
  } satisfies ProjectPermissionsDto;
};

describe("automation permissions and labels", () => {
  it("maps view and manage permissions", () => {
    const viewer = makePermissions(["view_project"]);
    const manager = makePermissions(["view_project", "manage_automations"]);
    expect(canViewAutomations(viewer)).toBe(true);
    expect(canManageAutomations(viewer)).toBe(false);
    expect(canManageAutomations(manager)).toBe(true);
    expect(canViewAutomations(null)).toBe(false);
    expect(canManageAutomations(null)).toBe(false);
  });

  it("formats rule kinds, statuses, modes and run results", () => {
    expect(formatAutomationRuleKind("transfer_rule")).toBe("Передача задачи");
    expect(formatAutomationRuleKind("unknown")).toBe("unknown");
    expect(formatAutomationRunStatus("skipped")).toBe("Пропущено");
    expect(formatOnCreateAssigneeMode("specific")).toBe("Конкретный участник");
    expect(formatAutomationRuleId("on_create_defaults")).toBe("Значения полей по умолчанию");
    expect(formatAutomationRuleId(null)).toBe("—");
    expect(formatAutomationRuleId("custom-id")).toBe("custom-id");
    expect(
      formatAutomationRunResult(makeRun({ status: "skipped", result: { reason: "no_changes" } })),
    ).toBe("Изменений нет");
    expect(
      formatAutomationRunResult(makeRun({ ruleId: "auto_move_on_complete", result: {} })),
    ).toBe("Перенос в готовую колонку при завершении");
    expect(
      formatAutomationRunResult(
        makeRun({ ruleId: "on_create_defaults", result: { fieldValues: { a: 1 } } }),
      ),
    ).toBe("Полей: 1");
    expect(formatAutomationRunResult(makeRun({ status: "failed", ruleId: "r-1" }))).toBe(
      "Ошибка выполнения",
    );
    expect(formatAutomationRunResult(makeRun({ status: "skipped", ruleId: "r-1" }))).toBe(
      "Действие не требовалось",
    );
    expect(formatAutomationRunResult(makeRun({ status: "applied", ruleId: "r-1" }))).toBe(
      "Изменения применены",
    );
  });

  it("builds runs query parameters", () => {
    const query = buildAutomationRunsQuery({
      taskId: " t-1 ",
      ruleKind: "on_drop_rule",
      status: "failed",
      limit: 25,
      offset: 50,
    });
    expect(query.get("taskId")).toBe("t-1");
    expect(query.get("ruleKind")).toBe("on_drop_rule");
    expect(query.get("status")).toBe("failed");
    expect(query.get("limit")).toBe("25");
    expect(query.get("offset")).toBe("50");
    expect(buildAutomationRunsQuery().toString()).toBe("");
  });
});

describe("automation selectors and summaries", () => {
  it("includes hidden non-archived fields and sorts columns, members and fields", () => {
    const settings = [
      makeSetting({ fieldId: "f-2", position: 2 }, { type: "text", name: "Второе" }),
      makeSetting({ fieldId: "f-1", position: 1, label: "Первое" }, { type: "date" }),
      makeSetting({ fieldId: "f-3", position: 0, visible: false }),
      makeSetting({ fieldId: "f-4", position: 0 }, { archivedAt: "2026-01-01T00:00:00.000Z" }),
    ];
    const options = buildAutomationFieldOptions(settings);
    expect(options.map((option) => option.fieldId)).toEqual(["f-3", "f-1", "f-2"]);
    expect(options[0]?.setting.visible).toBe(false);
    expect(options[1]?.label).toBe("Первое");
    expect(options[1]?.type).toBe("date");
    expect(
      buildAutomationColumnOptions([
        makeColumn({ id: "c-2", name: "Готово", position: 2 }),
        makeColumn({ id: "c-1", name: "В работе", position: 1 }),
      ]).map((column) => column.id),
    ).toEqual(["c-1", "c-2"]);
    expect(buildAutomationMemberOptions(members).map((member) => member.userId)).toEqual([
      "u-1",
      "u-2",
    ]);
  });

  it("summarizes transfer and on-drop rules", () => {
    expect(
      summarizeTransferRule(makeTransferRule(), {
        columns: [makeColumn({ id: "c-1", name: "Исходная" })],
        projects: [makeProject({ id: "p-2", name: "Целевой" })],
        targetColumnsByProject: { "p-2": [makeColumn({ id: "c-2", name: "Приём" })] },
        members,
      }),
    ).toBe("Колонки: Исходная · Цель: Целевой / Приём · Добавить: Анна · Полей: 1");
    expect(
      summarizeOnDropRule(
        makeOnDropRule({
          dueDate: "2026-12-31",
          dueTime: "09:30",
          assigneeUserId: "u-2",
          fieldValues: { "f-1": "a" },
        }),
        {
          columns: [
            makeColumn({ id: "c-1", name: "Новая" }),
            makeColumn({ id: "c-2", name: "Готово" }),
          ],
          members,
        },
      ),
    ).toBe(
      `При попадании в «Новая»; перенести в «Готово»; срок ${formatDueDate("2026-12-31", "09:30")}; назначить Борис; полей: 1`,
    );
  });
});

describe("board settings drafts", () => {
  it("builds draft from settings and validates dependent fields", () => {
    expect(buildBoardSettingsDraft(makeSettings({ autoArchiveDelayDays: 7 }))).toEqual({
      autoMoveOnComplete: true,
      autoCompleteOnDropToDone: false,
      autoArchiveCompleted: false,
      autoArchiveDelayDays: "7",
      onCreateDefaultFieldIds: [],
      onCreateRequiredFieldIds: [],
      onCreateAssigneeMode: "none",
      onCreateAssigneeUserId: "",
    });
    const disabledArchive = validateBoardSettingsDraft({
      ...buildBoardSettingsDraft(),
      autoArchiveDelayDays: "999999",
    });
    expect(disabledArchive).toEqual({
      ok: true,
      value: {
        autoMoveOnComplete: true,
        autoCompleteOnDropToDone: false,
        autoArchiveCompleted: false,
        autoArchiveDelayDays: 0,
        onCreateDefaultFieldIds: [],
        onCreateRequiredFieldIds: [],
        onCreateAssigneeMode: "none",
        onCreateAssigneeUserId: null,
      },
    });
    expect(
      validateBoardSettingsDraft({
        ...buildBoardSettingsDraft(),
        autoArchiveCompleted: true,
        autoArchiveDelayDays: String(AUTOMATION_DELAY_MAX_DAYS + 1),
      }),
    ).toEqual({ ok: false, error: "automation_delay_invalid" });
    expect(
      validateBoardSettingsDraft({
        ...buildBoardSettingsDraft(),
        autoArchiveCompleted: true,
        autoArchiveDelayDays: "-1",
      }),
    ).toEqual({ ok: false, error: "automation_delay_invalid" });
  });

  it("validates specific assignee and selected fields", () => {
    const base = buildBoardSettingsDraft();
    expect(
      validateBoardSettingsDraft({
        ...base,
        onCreateAssigneeMode: "specific",
      }),
    ).toEqual({ ok: false, error: "automation_assignee_required" });
    expect(
      validateBoardSettingsDraft(
        {
          ...base,
          onCreateAssigneeMode: "specific",
          onCreateAssigneeUserId: "u-9",
        },
        { memberIds: ["u-1"] },
      ),
    ).toEqual({ ok: false, error: "automation_member_unavailable" });
    expect(
      validateBoardSettingsDraft(
        {
          ...base,
          onCreateAssigneeMode: "specific",
          onCreateAssigneeUserId: " u-1 ",
          onCreateDefaultFieldIds: ["f-1", "f-1"],
          onCreateRequiredFieldIds: ["f-2"],
        },
        { enabledFieldIds: ["f-1", "f-2"], memberIds: ["u-1"] },
      ),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({
        onCreateAssigneeMode: "specific",
        onCreateAssigneeUserId: "u-1",
        onCreateDefaultFieldIds: ["f-1"],
        onCreateRequiredFieldIds: ["f-2"],
      }),
    });
    const hiddenField = makeSetting({ fieldId: "f-hidden", visible: false }, { type: "text" });
    const hiddenOptions = buildAutomationFieldOptions([hiddenField]);
    expect(
      validateBoardSettingsDraft(
        {
          ...base,
          onCreateDefaultFieldIds: ["f-hidden"],
          onCreateRequiredFieldIds: ["f-hidden"],
        },
        { enabledFieldIds: hiddenOptions.map((option) => option.fieldId) },
      ),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({
        onCreateDefaultFieldIds: ["f-hidden"],
        onCreateRequiredFieldIds: ["f-hidden"],
      }),
    });
    expect(
      validateBoardSettingsDraft(
        {
          ...base,
          onCreateAssigneeMode: "none",
          onCreateAssigneeUserId: "u-1",
          onCreateDefaultFieldIds: ["f-9"],
        },
        { enabledFieldIds: ["f-1"] },
      ),
    ).toEqual({ ok: false, error: "automation_field_unavailable" });
    const author = validateBoardSettingsDraft({
      ...base,
      onCreateAssigneeMode: "author",
      onCreateAssigneeUserId: "u-1",
    });
    expect(author.ok && author.value.onCreateAssigneeUserId).toBe(null);
  });

  it("builds a patch with only changed settings", () => {
    const previous = makeSettings();
    const unchanged = buildBoardSettingsDraft(previous);
    const validated = validateBoardSettingsDraft(unchanged);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(buildBoardSettingsPatch(previous, validated.value)).toEqual({});
    }
    const changed = validateBoardSettingsDraft({
      ...unchanged,
      autoArchiveCompleted: true,
      autoArchiveDelayDays: "3",
      onCreateDefaultFieldIds: ["f-1"],
    });
    expect(changed.ok).toBe(true);
    if (changed.ok) {
      expect(buildBoardSettingsPatch(previous, changed.value)).toEqual({
        autoArchiveCompleted: true,
        autoArchiveDelayDays: 3,
        onCreateDefaultFieldIds: ["f-1"],
      });
    }
    expect(buildBoardSettingsPatch(null, { autoMoveOnComplete: false })).toEqual({
      autoMoveOnComplete: false,
    });
  });
});

describe("transfer rule drafts", () => {
  it("builds drafts from DTO with typed field values", () => {
    const fieldSettings = [
      makeSetting(
        { fieldId: "f-1" },
        { type: "select", options: [{ id: "opt-a", label: "A", color: null, icon: null }] },
      ),
      makeSetting({ fieldId: "f-2" }, { type: "multi_select" }),
      makeSetting({ fieldId: "f-3" }, { type: "checkbox" }),
      makeSetting({ fieldId: "f-5", visible: false }, { type: "text" }),
      makeSetting({ fieldId: "f-6" }, { type: "checkbox" }),
    ];
    const rule = makeTransferRule({
      fieldValues: {
        "f-1": "opt-a",
        "f-2": ["x"],
        "f-3": true,
        "f-4": 5,
        "f-5": null,
        "f-6": false,
      },
    });
    const draft = buildTransferRuleDraft(rule, fieldSettings);
    expect(draft.targetProjectId).toBe("p-2");
    expect(draft.fieldValues).toEqual({
      "f-1": "opt-a",
      "f-2": ["x"],
      "f-3": true,
      "f-4": "5",
      "f-5": null,
      "f-6": false,
    });
    expect("f-absent" in draft.fieldValues).toBe(false);
    expect(buildTransferRuleDraft(null)).toEqual({
      sourceColumnIds: [],
      targetProjectId: "",
      targetColumnId: "",
      addAssigneeIds: [],
      removeAssigneeIds: [],
      fieldValues: {},
    });
  });

  it("distinguishes ignored, set and cleared field actions", () => {
    const checkbox = makeSetting({ fieldId: "f-bool" }, { type: "checkbox" });
    const text = makeSetting({ fieldId: "f-text", visible: false }, { type: "text" });
    expect(automationFieldAction({}, "f-bool")).toBe("ignore");
    const withFalse = setAutomationFieldAction({}, checkbox, "set");
    expect(withFalse).toEqual({ "f-bool": false });
    expect(automationFieldAction(withFalse, "f-bool")).toBe("set");
    const withClear = setAutomationFieldAction(withFalse, text, "clear");
    expect(withClear).toEqual({ "f-bool": false, "f-text": null });
    expect(automationFieldAction(withClear, "f-text")).toBe("clear");
    const ignored = setAutomationFieldAction(withClear, checkbox, "ignore");
    expect(ignored).toEqual({ "f-text": null });
    expect(automationFieldAction(ignored, "f-bool")).toBe("ignore");
  });

  it("preserves explicit false, null and hidden fields when editing a rule", () => {
    const fieldSettings = [
      makeSetting({ fieldId: "f-bool" }, { type: "checkbox" }),
      makeSetting({ fieldId: "f-clear" }, { type: "text" }),
      makeSetting({ fieldId: "f-hidden", visible: false }, { type: "text" }),
      makeSetting({ fieldId: "f-untouched" }, { type: "checkbox" }),
    ];
    const existing = makeTransferRule({
      fieldValues: { "f-bool": false, "f-clear": null, "f-hidden": "secret-val" },
    });
    const draft = buildTransferRuleDraft(existing, fieldSettings);
    const updated = validateTransferRuleDraft(
      { ...draft, targetColumnId: "c-9" },
      {
        currentColumns: [makeColumn({ id: "c-1" })],
        targetColumns: [makeColumn({ id: "c-9" })],
        targetFieldSettings: fieldSettings,
        memberIds: ["u-1"],
      },
    );
    expect(updated).toEqual({
      ok: true,
      value: {
        sourceColumnIds: ["c-1"],
        targetProjectId: "p-2",
        targetColumnId: "c-9",
        addAssigneeIds: ["u-1"],
        removeAssigneeIds: [],
        fieldValues: { "f-bool": false, "f-clear": null, "f-hidden": "secret-val" },
      },
    });
    const untyped = validateTransferRuleDraft({
      ...draft,
      fieldValues: { "f-bool": false, "f-clear": null },
    });
    expect(untyped).toEqual({
      ok: true,
      value: expect.objectContaining({ fieldValues: { "f-bool": false, "f-clear": null } }),
    });
  });

  it("validates source, target, assignees and field values", () => {
    const fieldSettings = [
      makeSetting(
        { fieldId: "f-1" },
        { type: "select", options: [{ id: "opt-a", label: "A", color: null, icon: null }] },
      ),
      makeSetting({ fieldId: "f-2" }, { type: "checkbox" }),
      makeSetting({ fieldId: "f-3" }, { type: "number" }),
    ];
    const draft = buildTransferRuleDraft(makeTransferRule(), fieldSettings);
    const validated = validateTransferRuleDraft(
      { ...draft, fieldValues: { "f-1": "opt-a", "f-2": false, "f-3": "12.5" } },
      {
        currentColumns: [makeColumn({ id: "c-1" })],
        targetColumns: [makeColumn({ id: "c-2" })],
        targetFieldSettings: fieldSettings,
        memberIds: ["u-1"],
      },
    );
    expect(validated).toEqual({
      ok: true,
      value: {
        sourceColumnIds: ["c-1"],
        targetProjectId: "p-2",
        targetColumnId: "c-2",
        addAssigneeIds: ["u-1"],
        removeAssigneeIds: [],
        fieldValues: { "f-1": "opt-a", "f-2": false, "f-3": 12.5 },
      },
    });
    expect(validateTransferRuleDraft({ ...draft, sourceColumnIds: [] })).toEqual({
      ok: false,
      error: "automation_source_columns_required",
    });
    expect(validateTransferRuleDraft({ ...draft, targetProjectId: "" })).toEqual({
      ok: false,
      error: "automation_target_project_required",
    });
    expect(validateTransferRuleDraft({ ...draft, targetColumnId: "" })).toEqual({
      ok: false,
      error: "automation_target_column_required",
    });
    expect(
      validateTransferRuleDraft(draft, {
        currentColumns: [makeColumn({ id: "c-9" })],
      }),
    ).toEqual({ ok: false, error: "automation_source_column_unavailable" });
    expect(
      validateTransferRuleDraft(draft, {
        targetColumns: [makeColumn({ id: "c-9" })],
      }),
    ).toEqual({ ok: false, error: "automation_target_column_unavailable" });
    expect(
      validateTransferRuleDraft({ ...draft, addAssigneeIds: ["u-1"], removeAssigneeIds: ["u-1"] }),
    ).toEqual({ ok: false, error: "assignee_conflict" });
    expect(validateTransferRuleDraft(draft, { memberIds: ["u-2"] })).toEqual({
      ok: false,
      error: "automation_member_unavailable",
    });
    expect(
      validateTransferRuleDraft(
        { ...draft, fieldValues: { "f-1": "bad-option" } },
        { targetFieldSettings: fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_invalid" });
  });

  it("rejects empty field values when action is set instead of dropping them", () => {
    const fieldSettings = [
      makeSetting({ fieldId: "f-text" }, { type: "text" }),
      makeSetting({ fieldId: "f-select" }, { type: "select" }),
      makeSetting({ fieldId: "f-number" }, { type: "number" }),
    ];
    const draft = buildTransferRuleDraft(makeTransferRule({ fieldValues: {} }), fieldSettings);
    expect(
      validateTransferRuleDraft(
        { ...draft, fieldValues: { "f-text": "   " } },
        { targetFieldSettings: fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_required" });
    expect(
      validateTransferRuleDraft(
        { ...draft, fieldValues: { "f-select": "" } },
        { targetFieldSettings: fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_required" });
    expect(
      validateTransferRuleDraft(
        { ...draft, fieldValues: { "f-number": "" } },
        { targetFieldSettings: fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_required" });
    expect(validateTransferRuleDraft({ ...draft, fieldValues: { "f-untyped": "  " } })).toEqual({
      ok: false,
      error: "field_value_required",
    });
  });

  it("preserves explicit empty multi_select arrays in transfer rules", () => {
    const fieldSettings = [
      makeSetting(
        { fieldId: "f-multi" },
        { type: "multi_select", options: [{ id: "opt-a", label: "A", color: null, icon: null }] },
      ),
    ];
    const existing = makeTransferRule({ fieldValues: { "f-multi": [] } });
    const draft = buildTransferRuleDraft(existing, fieldSettings);
    expect(draft.fieldValues).toEqual({ "f-multi": [] });
    expect(automationFieldAction(draft.fieldValues, "f-multi")).toBe("set");
    expect(validateTransferRuleDraft(draft, { targetFieldSettings: fieldSettings })).toEqual({
      ok: true,
      value: expect.objectContaining({ fieldValues: { "f-multi": [] } }),
    });
    expect(validateTransferRuleDraft({ ...draft, fieldValues: { "f-multi": [] } })).toEqual({
      ok: true,
      value: expect.objectContaining({ fieldValues: { "f-multi": [] } }),
    });
  });
});

describe("on-drop rule drafts", () => {
  it("builds drafts from DTO", () => {
    const fieldSettings = [makeSetting({ fieldId: "f-1" }, { type: "text" })];
    const draft = buildOnDropRuleDraft(
      makeOnDropRule({
        dueDate: "2026-12-31T10:00:00.000Z",
        dueTime: "10:00",
        assigneeUserId: "u-1",
        fieldValues: { "f-1": "Значение" },
      }),
      fieldSettings,
    );
    expect(draft).toEqual({
      columnId: "c-1",
      setColumnId: "c-2",
      dueDate: "2026-12-31T10:00:00.000Z",
      dueTime: "10:00",
      assigneeUserId: "u-1",
      fieldValues: { "f-1": "Значение" },
    });
    expect(buildOnDropRuleDraft(null)).toEqual({
      columnId: "",
      setColumnId: "",
      dueDate: "",
      dueTime: "",
      assigneeUserId: "",
      fieldValues: {},
    });
  });

  it("preserves ISO dueDate with timezone when editing other fields", () => {
    const isoDueDate = "2026-12-31T10:00:00.000+03:00";
    const draft = buildOnDropRuleDraft(makeOnDropRule({ dueDate: isoDueDate }));
    expect(draft.dueDate).toBe(isoDueDate);
    expect(onDropDueDateInputValue(draft.dueDate)).toBe("2026-12-31");
    expect(onDropDueDateInputValue("")).toBe("");

    const editedOtherField = validateOnDropRuleDraft(
      { ...draft, assigneeUserId: "u-1" },
      {
        columns: [makeColumn({ id: "c-1" }), makeColumn({ id: "c-2" })],
        rules: [makeOnDropRule({ id: "od-1", columnId: "c-1" })],
        editingRuleId: "od-1",
        memberIds: ["u-1"],
      },
    );
    expect(editedOtherField).toEqual({
      ok: true,
      value: expect.objectContaining({
        dueDate: isoDueDate,
        assigneeUserId: "u-1",
      }),
    });

    const editedDate = validateOnDropRuleDraft(
      { ...draft, dueDate: "2027-01-15" },
      {
        columns: [makeColumn({ id: "c-1" }), makeColumn({ id: "c-2" })],
        rules: [makeOnDropRule({ id: "od-1", columnId: "c-1" })],
        editingRuleId: "od-1",
        memberIds: ["u-1"],
      },
    );
    expect(editedDate).toEqual({
      ok: true,
      value: expect.objectContaining({ dueDate: "2027-01-15" }),
    });
  });

  it("locks automation editors while either rule form is saving", () => {
    expect(isAutomationEditorLocked({ transferSaving: true, onDropSaving: false })).toBe(true);
    expect(isAutomationEditorLocked({ transferSaving: false, onDropSaving: true })).toBe(true);
    expect(isAutomationEditorLocked({ transferSaving: true, onDropSaving: true })).toBe(true);
    expect(isAutomationEditorLocked({ transferSaving: false, onDropSaving: false })).toBe(false);
  });

  it("validates unique trigger column, due time and actions", () => {
    const fieldSettings = [makeSetting({ fieldId: "f-1" }, { type: "text" })];
    const draft = buildOnDropRuleDraft(makeOnDropRule());
    const validated = validateOnDropRuleDraft(
      { ...draft, dueDate: "2026-12-31", dueTime: "09:30", assigneeUserId: "u-1" },
      {
        columns: [makeColumn({ id: "c-1" }), makeColumn({ id: "c-2" })],
        rules: [makeOnDropRule({ id: "od-1", columnId: "c-1" })],
        editingRuleId: "od-1",
        fieldSettings,
        memberIds: ["u-1"],
      },
    );
    expect(validated).toEqual({
      ok: true,
      value: {
        columnId: "c-1",
        setColumnId: "c-2",
        dueDate: "2026-12-31",
        dueTime: "09:30",
        assigneeUserId: "u-1",
        fieldValues: {},
      },
    });
    expect(
      validateOnDropRuleDraft(draft, {
        rules: [makeOnDropRule({ id: "od-2", columnId: "c-1" })],
        editingRuleId: "od-1",
      }),
    ).toEqual({ ok: false, error: "automation_on_drop_column_duplicate" });
    expect(
      findOnDropRuleForColumn([makeOnDropRule({ id: "od-2", columnId: "c-1" })], " c-1 ", "od-1")
        ?.id,
    ).toBe("od-2");
    expect(
      findOnDropRuleForColumn([makeOnDropRule({ id: "od-2", columnId: "c-1" })], "c-1", "od-2"),
    ).toBe(null);
    expect(validateOnDropRuleDraft({ ...draft, columnId: "" })).toEqual({
      ok: false,
      error: "automation_on_drop_column_required",
    });
    expect(validateOnDropRuleDraft(draft, { columns: [makeColumn({ id: "c-9" })] })).toEqual({
      ok: false,
      error: "automation_on_drop_column_unavailable",
    });
    expect(
      validateOnDropRuleDraft(
        { ...draft, setColumnId: "c-9" },
        { columns: [makeColumn({ id: "c-1" })] },
      ),
    ).toEqual({ ok: false, error: "automation_set_column_unavailable" });
    expect(
      validateOnDropRuleDraft({
        ...draft,
        setColumnId: "",
        dueTime: "09:30",
        dueDate: "",
      }),
    ).toEqual({ ok: false, error: "due_date_required" });
    expect(
      validateOnDropRuleDraft({
        ...draft,
        setColumnId: "",
        dueDate: "",
        dueTime: "",
        assigneeUserId: "",
        fieldValues: {},
      }),
    ).toEqual({ ok: false, error: "automation_action_required" });
    expect(
      validateOnDropRuleDraft(
        {
          ...draft,
          setColumnId: "",
          assigneeUserId: "u-9",
        },
        { memberIds: ["u-1"] },
      ),
    ).toEqual({ ok: false, error: "automation_member_unavailable" });
    expect(
      validateOnDropRuleDraft(
        {
          ...draft,
          setColumnId: "",
          fieldValues: { "f-1": "  Привет  " },
        },
        { fieldSettings },
      ),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({
        setColumnId: null,
        dueDate: null,
        dueTime: null,
        assigneeUserId: null,
        fieldValues: { "f-1": "Привет" },
      }),
    });
  });

  it("preserves explicit false, null and hidden fields in on-drop rules", () => {
    const fieldSettings = [
      makeSetting({ fieldId: "f-bool" }, { type: "checkbox" }),
      makeSetting({ fieldId: "f-clear", visible: false }, { type: "text" }),
      makeSetting({ fieldId: "f-hidden", visible: false }, { type: "text" }),
      makeSetting({ fieldId: "f-unused" }, { type: "checkbox" }),
    ];
    const existing = makeOnDropRule({
      setColumnId: null,
      fieldValues: { "f-bool": false, "f-clear": null, "f-hidden": "keep" },
    });
    const draft = buildOnDropRuleDraft(existing, fieldSettings);
    expect(draft.fieldValues).toEqual({
      "f-bool": false,
      "f-clear": null,
      "f-hidden": "keep",
    });
    expect("f-unused" in draft.fieldValues).toBe(false);
    expect(
      validateOnDropRuleDraft(
        { ...draft, dueDate: "2026-12-31" },
        { columns: [makeColumn({ id: "c-1" })], fieldSettings },
      ),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({
        dueDate: "2026-12-31",
        fieldValues: { "f-bool": false, "f-clear": null, "f-hidden": "keep" },
      }),
    });
    expect(
      validateOnDropRuleDraft(
        { ...draft, fieldValues: { "f-clear": null } },
        { columns: [makeColumn({ id: "c-1" })], fieldSettings },
      ),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({ fieldValues: { "f-clear": null } }),
    });
    expect(
      validateOnDropRuleDraft(
        { ...draft, fieldValues: { "f-bool": false } },
        { columns: [makeColumn({ id: "c-1" })], fieldSettings },
      ),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({ fieldValues: { "f-bool": false } }),
    });
  });

  it("rejects empty field values when action is set instead of dropping them", () => {
    const fieldSettings = [
      makeSetting({ fieldId: "f-text" }, { type: "text" }),
      makeSetting({ fieldId: "f-date" }, { type: "date" }),
      makeSetting({ fieldId: "f-person" }, { type: "person" }),
    ];
    const columns = [makeColumn({ id: "c-1" }), makeColumn({ id: "c-2" })];
    const draft = buildOnDropRuleDraft(makeOnDropRule(), fieldSettings);
    expect(
      validateOnDropRuleDraft(
        { ...draft, fieldValues: { "f-text": "" } },
        { columns, fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_required" });
    expect(
      validateOnDropRuleDraft(
        { ...draft, fieldValues: { "f-date": "   " } },
        { columns, fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_required" });
    expect(
      validateOnDropRuleDraft(
        { ...draft, fieldValues: { "f-person": "" } },
        { columns, fieldSettings },
      ),
    ).toEqual({ ok: false, error: "field_value_required" });
    expect(validateOnDropRuleDraft({ ...draft, fieldValues: { "f-untyped": "" } })).toEqual({
      ok: false,
      error: "field_value_required",
    });
  });

  it("preserves explicit empty multi_select arrays in on-drop rules", () => {
    const fieldSettings = [
      makeSetting(
        { fieldId: "f-multi" },
        { type: "multi_select", options: [{ id: "opt-a", label: "A", color: null, icon: null }] },
      ),
    ];
    const existing = makeOnDropRule({ setColumnId: null, fieldValues: { "f-multi": [] } });
    const draft = buildOnDropRuleDraft(existing, fieldSettings);
    expect(draft.fieldValues).toEqual({ "f-multi": [] });
    expect(automationFieldAction(draft.fieldValues, "f-multi")).toBe("set");
    expect(
      validateOnDropRuleDraft(draft, { columns: [makeColumn({ id: "c-1" })], fieldSettings }),
    ).toEqual({
      ok: true,
      value: expect.objectContaining({ fieldValues: { "f-multi": [] } }),
    });
  });
});
