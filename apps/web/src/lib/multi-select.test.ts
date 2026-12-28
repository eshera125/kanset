import { describe, expect, it } from "vitest";
import {
  filterMultiSelectOptions,
  mergeSelectedFallbackOptions,
  normalizeMultiSelectQuery,
  removeMultiSelectId,
  resolveSelectedOptions,
  toggleMultiSelectId,
  type MultiSelectOption,
} from "./multi-select";

const sampleOptions: readonly MultiSelectOption[] = [
  { id: "u1", label: "Анна Петрова", meta: "anna@example.com" },
  { id: "u2", label: "Борис Иванов", meta: "boris@example.com" },
  { id: "u3", label: "Дизайн", color: "#60a5fa" },
];

describe("multi-select helpers", () => {
  it("normalizes search queries by trimming and lowercasing", () => {
    expect(normalizeMultiSelectQuery("  АнНа  ")).toBe("анна");
    expect(normalizeMultiSelectQuery("   ")).toBe("");
  });

  it("filters options by label and metadata case-insensitively", () => {
    expect(filterMultiSelectOptions(sampleOptions, "")).toEqual(sampleOptions);
    expect(filterMultiSelectOptions(sampleOptions, "   ")).toEqual(sampleOptions);
    expect(filterMultiSelectOptions(sampleOptions, "анна").map((item) => item.id)).toEqual(["u1"]);
    expect(filterMultiSelectOptions(sampleOptions, "BORIS@").map((item) => item.id)).toEqual([
      "u2",
    ]);
    expect(filterMultiSelectOptions(sampleOptions, "диз").map((item) => item.id)).toEqual(["u3"]);
    expect(filterMultiSelectOptions(sampleOptions, "нет-такого")).toEqual([]);
  });

  it("toggles ids immutably and removes duplicates", () => {
    const initial = ["u1", "u2"];
    expect(toggleMultiSelectId(initial, "u3")).toEqual(["u1", "u2", "u3"]);
    expect(toggleMultiSelectId(initial, "u1")).toEqual(["u2"]);
    expect(toggleMultiSelectId(["u1", "u1", "u2"], "u3")).toEqual(["u1", "u2", "u3"]);
    expect(toggleMultiSelectId(["u1", "u1", "u2"], "u1")).toEqual(["u2"]);
    expect(initial).toEqual(["u1", "u2"]);
  });

  it("removes ids immutably and deduplicates remaining items", () => {
    const initial = ["u1", "u2", "u1", "u3"];
    expect(removeMultiSelectId(initial, "u1")).toEqual(["u2", "u3"]);
    expect(removeMultiSelectId(initial, "missing")).toEqual(["u1", "u2", "u3"]);
    expect(initial).toEqual(["u1", "u2", "u1", "u3"]);
  });

  it("resolves selected options in selection order with fallback labels", () => {
    expect(
      resolveSelectedOptions(sampleOptions, ["u2", "u-missing", "u2", "u1"], (id) => `ID:${id}`),
    ).toEqual([sampleOptions[1], { id: "u-missing", label: "ID:u-missing" }, sampleOptions[0]]);
    expect(resolveSelectedOptions(sampleOptions, ["u-raw"])).toEqual([
      { id: "u-raw", label: "u-raw" },
    ]);
    expect(resolveSelectedOptions(sampleOptions, [])).toEqual([]);
  });

  it("appends unknown selected ids to picker options without duplicating known ones", () => {
    expect(
      mergeSelectedFallbackOptions(
        sampleOptions,
        ["u1", "u-old", "u-old", "u-deleted"],
        (id) => `Удалён (${id})`,
      ),
    ).toEqual([
      ...sampleOptions,
      { id: "u-old", label: "Удалён (u-old)" },
      { id: "u-deleted", label: "Удалён (u-deleted)" },
    ]);
  });
});
