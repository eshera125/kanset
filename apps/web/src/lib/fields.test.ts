import { describe, expect, it } from "vitest";
import {
  makeProjectPermissionFlags,
  type FieldDefinitionDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import {
  buildBoardGroupingOptions,
  buildCardFieldChips,
  buildFieldChips,
  buildFieldChipsForSettings,
  buildFieldEditorDrafts,
  buildProjectFieldDrafts,
  buildProjectFieldSettingsInput,
  canManageProjectFields,
  canManageWorkspaceFields,
  fieldEditorValue,
  formatFieldFilterToken,
  groupingFieldLabel,
  isCustomFieldGroupingDragDisabled,
  moveProjectFieldDraft,
  nextFieldOptionId,
  parseFieldEditorValue,
  resolveFieldLabel,
  resolveFieldPresentation,
  setFieldFilterValues,
  splitCardFieldChips,
  toggleFieldFilterValue,
  toggleMultiSelectValue,
  validateFieldDefinitionForm,
} from "./fields";

const makeField = (overrides: Partial<FieldDefinitionDto> = {}): FieldDefinitionDto => ({
  id: "f-1",
  workspaceId: "ws-1",
  name: "Этап",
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
  fieldId: "f-1",
  field: makeField(fieldOverrides),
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

const members: WorkspaceMemberDto[] = [
  {
    workspaceId: "ws-1",
    userId: "u-1",
    displayName: "Анна",
    email: "anna@example.com",
    role: "member",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

describe("field presentation helpers", () => {
  it("applies field and option overrides", () => {
    const setting = makeSetting(
      { label: "Стадия", color: "#111111", icon: "★" },
      { options: [{ id: "a", label: "Готово", color: "#22c55e", icon: "✅" }] },
    );
    expect(resolveFieldLabel(setting)).toBe("Стадия");
    expect(resolveFieldPresentation(setting)).toEqual({
      label: "Стадия",
      color: "#111111",
      icon: "★",
    });
    expect(resolveFieldPresentation(setting, setting.field.options[0])).toEqual({
      label: "Стадия",
      color: "#22c55e",
      icon: "✅",
    });
    const fallback = makeSetting({ color: null, icon: null }, { color: "#3b82f6", icon: "🔥" });
    expect(resolveFieldPresentation(fallback)).toEqual({
      label: "Этап",
      color: "#3b82f6",
      icon: "🔥",
    });
  });

  it("formats chips for all field types", () => {
    expect(buildFieldChips(makeSetting({}, { type: "text" }), "  Привет ")).toMatchObject([
      { text: "Привет", color: null, icon: null, href: null },
    ]);
    expect(buildFieldChips(makeSetting({}, { type: "number" }), 42)[0]?.text).toBe("42");
    expect(buildFieldChips(makeSetting({}, { type: "date" }), "2026-12-30")[0]?.text).toBe(
      "30.12.2026",
    );
    expect(buildFieldChips(makeSetting({}, { type: "checkbox" }), true)[0]?.text).toBe("Да");
    expect(buildFieldChips(makeSetting({}, { type: "checkbox" }), false)).toEqual([]);
    expect(
      buildFieldChips(makeSetting({}, { type: "link" }), "https://example.com/a")[0],
    ).toMatchObject({ text: "https://example.com/a", href: "https://example.com/a" });
    expect(buildFieldChips(makeSetting({}, { type: "person" }), "u-1", { members })[0]?.text).toBe(
      "Анна",
    );
    expect(buildFieldChips(makeSetting({}, { type: "person" }), "u-9")).toMatchObject([
      { text: "Неизвестный участник" },
    ]);
    expect(buildFieldChips(makeSetting({}, { type: "person" }), "u-9", { members })[0]?.text).toBe(
      "Неизвестный участник",
    );
  });

  it("formats select and multi select chips with option colors and fallback overrides", () => {
    const setting = makeSetting(
      { color: "#abcabc", icon: "◆" },
      {
        options: [
          { id: "a", label: "Высокий", color: "#ff0000", icon: "🔥" },
          { id: "b", label: "Низкий", color: null, icon: null },
        ],
      },
    );
    expect(buildFieldChips(setting, "a")).toMatchObject([
      { key: "f-1:a", fieldLabel: "Этап", text: "Высокий", color: "#ff0000", icon: "🔥" },
    ]);
    expect(
      buildFieldChips(
        makeSetting(
          { color: "#abcabc", icon: "◆" },
          {
            type: "multi_select",
            options: [
              { id: "a", label: "Высокий", color: "#ff0000", icon: "🔥" },
              { id: "b", label: "Низкий", color: null, icon: null },
            ],
          },
        ),
        ["a", "b"],
      ),
    ).toMatchObject([
      { key: "f-1:a", text: "Высокий" },
      { key: "f-1:b", text: "Низкий", color: "#abcabc", icon: "◆" },
    ]);
    expect(buildFieldChips(setting, "missing")).toMatchObject([{ text: "Опция недоступна" }]);
    const sticker = makeSetting(
      { label: null, color: null, icon: null },
      { type: "checkbox", name: "Срочно", color: "#e5484d", icon: "🔥" },
    );
    expect(buildFieldChips(sticker, true)).toMatchObject([
      { text: "Срочно", color: "#e5484d", icon: "🔥", hideFieldLabel: true },
    ]);
    expect(buildFieldChips(sticker, false)).toEqual([]);
  });

  it("filters visible and showOnCard settings for card chips", () => {
    const textField = makeSetting({}, { id: "f-1", type: "text" });
    const hiddenField = makeSetting(
      { fieldId: "f-2", visible: false },
      { id: "f-2", type: "text", name: "Скрыто" },
    );
    const cardField = makeSetting(
      { fieldId: "f-3", showOnCard: false },
      { id: "f-3", type: "text", name: "Без карточки" },
    );
    const values = { "f-1": "A", "f-2": "B", "f-3": "C" };
    expect(buildCardFieldChips([textField, hiddenField, cardField], values)).toHaveLength(1);
    expect(
      buildFieldChipsForSettings([textField, hiddenField, cardField], values).map(
        (chip) => chip.text,
      ),
    ).toEqual(["A", "C"]);
    const chips = buildFieldChips(makeSetting({}, { type: "text" }), "A");
    expect(splitCardFieldChips([...chips, ...chips, ...chips], 2)).toMatchObject({
      visible: [{ text: "A" }, { text: "A" }],
      hidden: [{ text: "A" }],
    });
    expect(splitCardFieldChips([...chips, ...chips], 0)).toMatchObject({
      visible: [],
      hidden: [{ text: "A" }, { text: "A" }],
    });
  });
});

describe("field editor helpers", () => {
  it("converts stored values to editor values", () => {
    expect(fieldEditorValue(makeSetting({}, { type: "number" }), 12.5)).toBe("12.5");
    expect(fieldEditorValue(makeSetting({}, { type: "date" }), "2026-12-30T00:00:00Z")).toBe(
      "2026-12-30",
    );
    expect(fieldEditorValue(makeSetting({}, { type: "checkbox" }), true)).toBe(true);
    expect(fieldEditorValue(makeSetting({}, { type: "multi_select" }), ["a", "b"])).toEqual([
      "a",
      "b",
    ]);
    const setting = makeSetting({}, { type: "select" });
    expect(buildFieldEditorDrafts([setting], { "f-1": "a" })).toEqual({ "f-1": "a" });
  });

  it("parses and validates editor input for all types", () => {
    expect(parseFieldEditorValue("text", "  hi ")).toEqual({ ok: true, value: "hi" });
    expect(parseFieldEditorValue("text", "   ")).toEqual({ ok: true, value: null });
    expect(parseFieldEditorValue("number", "1,5")).toEqual({ ok: true, value: 1.5 });
    expect(parseFieldEditorValue("number", "abc").ok).toBe(false);
    expect(parseFieldEditorValue("date", "2026-12-30")).toEqual({ ok: true, value: "2026-12-30" });
    expect(parseFieldEditorValue("date", "2026-02-30").ok).toBe(false);
    expect(parseFieldEditorValue("link", "https://example.com")).toEqual({
      ok: true,
      value: "https://example.com",
    });
    expect(parseFieldEditorValue("link", "ftp://example.com").ok).toBe(false);
    expect(parseFieldEditorValue("person", "u-1")).toEqual({ ok: true, value: "u-1" });
    expect(parseFieldEditorValue("checkbox", true)).toEqual({ ok: true, value: true });
    const options = [
      { id: "a", label: "A", color: null, icon: null },
      { id: "b", label: "B", color: null, icon: null },
    ];
    expect(parseFieldEditorValue("select", "a", options)).toEqual({ ok: true, value: "a" });
    expect(parseFieldEditorValue("select", "c", options).ok).toBe(false);
    expect(parseFieldEditorValue("multi_select", ["a", "a", "b"], options)).toEqual({
      ok: true,
      value: ["a", "b"],
    });
    expect(parseFieldEditorValue("multi_select", ["c"], options).ok).toBe(false);
  });

  it("enforces required fields", () => {
    expect(parseFieldEditorValue("text", "  ", [], true)).toEqual({
      ok: false,
      error: "field_value_required",
    });
    expect(parseFieldEditorValue("checkbox", false, [], true)).toEqual({
      ok: false,
      error: "field_value_required",
    });
    expect(parseFieldEditorValue("number", "0", [], true)).toEqual({ ok: true, value: 0 });
  });

  it("toggles multi select values without duplicates", () => {
    expect(toggleMultiSelectValue([], "a")).toEqual(["a"]);
    expect(toggleMultiSelectValue(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleMultiSelectValue(["a"], "b")).toEqual(["a", "b"]);
  });
});

describe("field definition and project settings helpers", () => {
  it("validates field definition forms and generates option ids", () => {
    const ok = validateFieldDefinitionForm({
      name: "  Приоритет ",
      type: "select",
      options: [{ id: "a", label: " Высокий ", color: " #f00 ", icon: null }],
    });
    expect(ok).toEqual({
      ok: true,
      value: {
        name: "Приоритет",
        type: "select",
        options: [{ id: "a", label: "Высокий", color: "#f00", icon: null }],
        color: null,
        icon: null,
      },
    });
    expect(
      validateFieldDefinitionForm({
        name: " Срочно ",
        type: "checkbox",
        color: "#e5484d",
        icon: "🔥",
        projectId: " p-1 ",
      }),
    ).toEqual({
      ok: true,
      value: {
        name: "Срочно",
        type: "checkbox",
        options: [],
        color: "#e5484d",
        icon: "🔥",
        projectId: "p-1",
      },
    });
    expect(
      validateFieldDefinitionForm({ name: "Срочно", type: "checkbox", color: "x".repeat(33) }).ok,
    ).toBe(false);
    expect(validateFieldDefinitionForm({ name: "", type: "text" })).toEqual({
      ok: false,
      error: "field_name_required",
    });
    expect(
      validateFieldDefinitionForm({
        name: "Число",
        type: "number",
        options: [{ id: "a", label: "A", color: null, icon: null }],
      }),
    ).toEqual({ ok: false, error: "field_options_not_allowed" });
    expect(nextFieldOptionId([])).toBe("option-1");
    expect(nextFieldOptionId(["option-1", "option-2"])).toBe("option-3");
  });

  it("merges project drafts, reorders them and builds settings payload", () => {
    const first = makeField({ id: "f-1", name: "Первый", type: "text" });
    const second = makeField({ id: "f-2", name: "Второй", type: "number" });
    const archived = makeField({
      id: "f-3",
      name: "Архив",
      type: "text",
      archivedAt: "2026-01-02T00:00:00.000Z",
    });
    const setting = makeSetting(
      {
        fieldId: "f-1",
        position: 1,
        visible: true,
        label: " Подпись ",
        color: " #123456 ",
        icon: " ★ ",
        required: true,
        showOnCard: false,
      },
      { id: "f-1", name: "Первый", type: "text" },
    );
    const drafts = buildProjectFieldDrafts([first, second, archived], [setting]);
    expect(drafts.map((draft) => draft.fieldId)).toEqual(["f-1", "f-2"]);
    expect(drafts[0]).toMatchObject({
      visible: true,
      label: " Подпись ",
      required: true,
      showOnCard: false,
    });
    expect(drafts[1]).toMatchObject({ visible: false, required: false, showOnCard: true });
    const moved = moveProjectFieldDraft(drafts, "f-2", -1);
    expect(moved.map((draft) => draft.fieldId)).toEqual(["f-2", "f-1"]);
    expect(buildProjectFieldSettingsInput(moved)).toEqual([
      {
        fieldId: "f-2",
        position: 0,
        visible: false,
        label: null,
        color: null,
        icon: null,
        required: false,
        showOnCard: true,
      },
      {
        fieldId: "f-1",
        position: 1,
        visible: true,
        label: "Подпись",
        color: "#123456",
        icon: "★",
        required: true,
        showOnCard: false,
      },
    ]);
    expect(moveProjectFieldDraft(drafts, "f-1", -1).map((draft) => draft.fieldId)).toEqual([
      "f-1",
      "f-2",
    ]);
  });

  it("builds grouping options with custom fields and labels", () => {
    const stage = makeSetting(
      { fieldId: "f-1", position: 0, label: "Стадия" },
      { id: "f-1", name: "Этап", type: "select" },
    );
    const hidden = makeSetting(
      { fieldId: "f-2", position: 1, visible: false },
      { id: "f-2", name: "Скрытое", type: "text" },
    );
    const options = buildBoardGroupingOptions([hidden, stage]);
    expect(options.map((option) => option.value)).toEqual([
      "status",
      "priority",
      "assignee",
      "tag",
      "responsible",
      "field:f-1",
    ]);
    expect(options[5]?.label).toBe("Стадия");
    expect(options.map((option) => option.isCustomField)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(buildBoardGroupingOptions([hidden], "field:f-2").at(-1)).toEqual({
      value: "field:f-2",
      label: "Скрытое",
      isCustomField: true,
    });
    expect(buildBoardGroupingOptions([hidden], "field:missing").at(-1)).toEqual({
      value: "field:missing",
      label: "Недоступное поле",
      isCustomField: true,
    });
    expect(groupingFieldLabel("status", [stage])).toBe("Статус");
    expect(groupingFieldLabel("field:f-1", [stage])).toBe("Стадия");
    expect(groupingFieldLabel("field:missing", [stage])).toBe("Пользовательское поле");
    expect(isCustomFieldGroupingDragDisabled("status")).toBe(false);
    expect(isCustomFieldGroupingDragDisabled("field:f-1")).toBe(true);
  });

  it("checks field management permissions", () => {
    const permissions: ProjectPermissionsDto = {
      projectId: "p-1",
      workspaceId: "ws-1",
      userId: "u-1",
      workspaceRole: "member",
      workspaceAdmin: false,
      ownOnly: false,
      projectFlags: makeProjectPermissionFlags(["view_project", "manage_fields"]),
      taskFlags: {
        assigned: makeProjectPermissionFlags(["view_project"]),
        unassigned: makeProjectPermissionFlags(["view_project"]),
      },
      roles: [],
    };
    expect(canManageProjectFields(permissions)).toBe(true);
    expect(
      canManageProjectFields({
        ...permissions,
        projectFlags: makeProjectPermissionFlags(["view_project"]),
      }),
    ).toBe(false);
    expect(canManageProjectFields(null)).toBe(false);
    expect(canManageWorkspaceFields("owner")).toBe(true);
    expect(canManageWorkspaceFields("admin")).toBe(true);
    expect(canManageWorkspaceFields("member")).toBe(false);
    expect(canManageWorkspaceFields("guest")).toBe(false);
    expect(canManageWorkspaceFields(null)).toBe(false);
  });
});

describe("field filter helpers", () => {
  it("formats filter tokens and updates fieldFilters immutably", () => {
    const checkbox = makeSetting({ fieldId: "f-check" }, { id: "f-check", type: "checkbox" });
    const select = makeSetting(
      { fieldId: "f-select" },
      {
        id: "f-select",
        type: "select",
        options: [{ id: "a", label: "Высокий", color: null, icon: null }],
      },
    );
    expect(formatFieldFilterToken(checkbox, "true")).toBe("Отмечено");
    expect(formatFieldFilterToken(checkbox, "false")).toBe("Не отмечено");
    expect(formatFieldFilterToken(select, "a")).toBe("Высокий");
    expect(formatFieldFilterToken(select, "__empty__")).toBe("Не заполнено");
    expect(formatFieldFilterToken(select, "missing")).toBe("missing");

    const base = { archived: "active" as const };
    const withFilter = setFieldFilterValues(base, "f-1", ["a"]);
    expect(withFilter).toEqual({ archived: "active", fieldFilters: { "f-1": ["a"] } });
    expect(base).toEqual({ archived: "active" });
    expect(setFieldFilterValues(withFilter, "f-1", undefined)).toEqual({ archived: "active" });
    expect(setFieldFilterValues(withFilter, "f-2", ["b"])).toEqual({
      archived: "active",
      fieldFilters: { "f-1": ["a"], "f-2": ["b"] },
    });
    const multi = toggleFieldFilterValue(withFilter, "f-1", "b");
    expect(multi).toEqual({ archived: "active", fieldFilters: { "f-1": ["a", "b"] } });
    expect(toggleFieldFilterValue(multi, "f-1", "a")).toEqual({
      archived: "active",
      fieldFilters: { "f-1": ["b"] },
    });
    expect(toggleFieldFilterValue(base, "f-1", "a")).toEqual(withFilter);
    expect(toggleFieldFilterValue(withFilter, "f-1", "a")).toEqual({ archived: "active" });
  });
});
