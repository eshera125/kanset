import { describe, expect, it } from "vitest";
import {
  FIELD_OPTIONS_MAX_COUNT,
  FIELD_TEXT_MAX_LENGTH,
  validateFieldId,
  matchesFieldFilterValue,
  validateFieldColor,
  validateFieldIcon,
  validateFieldName,
  validateFieldOptions,
  validateFieldType,
  validateFieldValue,
  validateProjectFieldSettingsInput,
  validateTaskFieldValuesMap,
  type FieldOptionDto,
} from "./fields";
import { validateBoardGroupField } from "./views";

const selectOptions: FieldOptionDto[] = [
  { id: "todo", label: "To do", color: "#ff0000", icon: null },
  { id: "done", label: "Done", color: null, icon: "check" },
];

describe("field validators", () => {
  it("validates field types, names, ids and options", () => {
    for (const type of [
      "text",
      "number",
      "date",
      "select",
      "multi_select",
      "checkbox",
      "link",
      "person",
    ]) {
      expect(validateFieldType(type)).toEqual({ ok: true, value: type });
    }
    expect(validateFieldType("custom").ok).toBe(false);
    expect(validateFieldName("  Priority  ")).toEqual({ ok: true, value: "Priority" });
    expect(validateFieldName("   ").ok).toBe(false);
    expect(validateFieldName("a".repeat(101)).ok).toBe(false);
    expect(validateFieldId(" field-1 ")).toEqual({ ok: true, value: "field-1" });
    expect(validateFieldId("").ok).toBe(false);
    expect(validateFieldOptions(selectOptions, "select")).toEqual({
      ok: true,
      value: selectOptions,
    });
    expect(validateFieldOptions([{ id: "only-id" }], "select")).toEqual({
      ok: true,
      value: [{ id: "only-id", label: "only-id", color: null, icon: null }],
    });
    expect(
      validateFieldOptions(
        [
          { id: "a", label: "A" },
          { id: "a", label: "Dup" },
        ],
        "multi_select",
      ).ok,
    ).toBe(false);
    expect(validateFieldOptions(selectOptions, "text").ok).toBe(false);
    expect(validateFieldColor("  #60a5fa  ")).toEqual({ ok: true, value: "#60a5fa" });
    expect(validateFieldColor("")).toEqual({ ok: true, value: null });
    expect(validateFieldColor("x".repeat(33)).ok).toBe(false);
    expect(validateFieldColor(42).ok).toBe(false);
    expect(validateFieldIcon("  🔥  ")).toEqual({ ok: true, value: "🔥" });
    expect(validateFieldIcon(undefined)).toEqual({ ok: true, value: null });
    expect(validateFieldIcon("x".repeat(101)).ok).toBe(false);
    expect(validateFieldOptions([{ id: "a", label: "A", extra: 1 }], "select").ok).toBe(false);
    expect(
      validateFieldOptions(
        Array.from({ length: FIELD_OPTIONS_MAX_COUNT + 1 }, (_, index) => ({
          id: `o${index}`,
          label: `O${index}`,
        })),
        "select",
      ).ok,
    ).toBe(false);
  });

  it("validates typed field values for all eight types", () => {
    expect(validateFieldValue({ type: "text", value: "  Note  " })).toEqual({
      ok: true,
      value: "Note",
    });
    expect(validateFieldValue({ type: "text", value: "   " })).toEqual({ ok: true, value: null });
    expect(
      validateFieldValue({ type: "text", value: "x".repeat(FIELD_TEXT_MAX_LENGTH + 1) }).ok,
    ).toBe(false);
    expect(validateFieldValue({ type: "number", value: 42 })).toEqual({ ok: true, value: 42 });
    expect(validateFieldValue({ type: "number", value: Number.NaN }).ok).toBe(false);
    expect(validateFieldValue({ type: "number", value: "42" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-28" })).toEqual({
      ok: true,
      value: "2026-02-28",
    });
    expect(validateFieldValue({ type: "date", value: "2024-02-29" })).toEqual({
      ok: true,
      value: "2024-02-29",
    });
    expect(validateFieldValue({ type: "date", value: "2026-02-28T12:30:45.123Z" })).toEqual({
      ok: true,
      value: "2026-02-28T12:30:45.123Z",
    });
    expect(validateFieldValue({ type: "date", value: "2026-02-29" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-30" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-30T00:00:00Z" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-30T12:00:00+03:00" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-31" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-28T25:00:00Z" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "2026-02-28T12:00:00+25:00" }).ok).toBe(false);
    expect(validateFieldValue({ type: "date", value: "tomorrow" }).ok).toBe(false);
    expect(validateFieldValue({ type: "select", options: selectOptions, value: "todo" })).toEqual({
      ok: true,
      value: "todo",
    });
    expect(validateFieldValue({ type: "select", options: selectOptions, value: "nope" }).ok).toBe(
      false,
    );
    expect(
      validateFieldValue({ type: "multi_select", options: selectOptions, value: ["todo", "done"] }),
    ).toEqual({ ok: true, value: ["todo", "done"] });
    expect(
      validateFieldValue({ type: "multi_select", options: selectOptions, value: ["todo", "todo"] })
        .ok,
    ).toBe(false);
    expect(
      validateFieldValue({ type: "multi_select", options: selectOptions, value: "todo" }).ok,
    ).toBe(false);
    expect(validateFieldValue({ type: "checkbox", value: true })).toEqual({
      ok: true,
      value: true,
    });
    expect(validateFieldValue({ type: "checkbox", value: "true" }).ok).toBe(false);
    expect(validateFieldValue({ type: "link", value: "https://example.com/a" })).toEqual({
      ok: true,
      value: "https://example.com/a",
    });
    expect(validateFieldValue({ type: "link", value: "ftp://example.com" }).ok).toBe(false);
    expect(validateFieldValue({ type: "link", value: "not a url" }).ok).toBe(false);
    expect(validateFieldValue({ type: "person", value: " user-1 " })).toEqual({
      ok: true,
      value: "user-1",
    });
    expect(validateFieldValue({ type: "person", value: 123 }).ok).toBe(false);
    expect(validateFieldValue({ type: "select", options: selectOptions, value: null })).toEqual({
      ok: true,
      value: null,
    });
  });

  it("validates board field settings and task values maps", () => {
    expect(
      validateProjectFieldSettingsInput({
        fields: [
          {
            fieldId: "f1",
            position: 1,
            visible: false,
            label: "  Display  ",
            color: "#fff",
            icon: "star",
            required: true,
            showOnCard: false,
          },
        ],
      }),
    ).toEqual({
      ok: true,
      value: [
        {
          fieldId: "f1",
          position: 1,
          visible: false,
          label: "Display",
          color: "#fff",
          icon: "star",
          required: true,
          showOnCard: false,
        },
      ],
    });
    expect(validateProjectFieldSettingsInput([{ fieldId: "f1" }])).toEqual({
      ok: true,
      value: [{ fieldId: "f1" }],
    });
    expect(validateProjectFieldSettingsInput([{ fieldId: "f1" }, { fieldId: "f1" }]).ok).toBe(
      false,
    );
    expect(validateProjectFieldSettingsInput([{ fieldId: "f1", position: -1 }]).ok).toBe(false);
    expect(validateProjectFieldSettingsInput([{ fieldId: "f1", visible: "yes" }]).ok).toBe(false);
    expect(validateProjectFieldSettingsInput({ fields: "no" }).ok).toBe(false);

    expect(validateTaskFieldValuesMap({ f1: "text", f2: null })).toEqual({
      ok: true,
      value: { f1: "text", f2: null },
    });
    expect(validateTaskFieldValuesMap({ " ": 1 }).ok).toBe(false);
    expect(validateTaskFieldValuesMap([]).ok).toBe(false);
  });

  it("validates custom field board grouping keys", () => {
    expect(validateBoardGroupField("field:field-1")).toEqual({
      ok: true,
      value: "field:field-1",
    });
    expect(validateBoardGroupField(" status ")).toEqual({ ok: true, value: "status" });
    expect(validateBoardGroupField("field:").ok).toBe(false);
    expect(validateBoardGroupField("field:   ").ok).toBe(false);
    expect(validateBoardGroupField(`field:${"a".repeat(120)}`).ok).toBe(false);
  });
});

describe("field filter value matching", () => {
  it("matches scalars, arrays, booleans and empty values", () => {
    expect(matchesFieldFilterValue("low", ["low", "high"])).toBe(true);
    expect(matchesFieldFilterValue("low", ["high"])).toBe(false);
    expect(matchesFieldFilterValue(["a", "b"], ["b"])).toBe(true);
    expect(matchesFieldFilterValue(["a"], ["b"])).toBe(false);
    expect(matchesFieldFilterValue(true, ["true"])).toBe(true);
    expect(matchesFieldFilterValue(false, ["false"])).toBe(true);
    expect(matchesFieldFilterValue(null, ["true"])).toBe(false);
    expect(matchesFieldFilterValue(null, ["false"])).toBe(true);
    expect(matchesFieldFilterValue(null, ["__empty__"])).toBe(true);
    expect(matchesFieldFilterValue(5, ["5"])).toBe(true);
    expect(matchesFieldFilterValue("low", [])).toBe(true);
  });
});
