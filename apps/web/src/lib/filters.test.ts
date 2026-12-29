import { describe, expect, it } from "vitest";
import type { FieldChip } from "./fields";
import {
  activeFilterCount,
  activeFilterKeys,
  cardChipLimits,
  estimateFieldChipWidth,
  fitChipsByWidth,
  isCustomSort,
  resetTaskFilters,
  toggleFilterOption,
} from "./filters";

const makeChip = (index: number, text = "Да", hideFieldLabel = false): FieldChip => ({
  key: `f-${index}:value`,
  fieldId: `f-${index}`,
  fieldLabel: `Sticker ${index}`,
  text,
  color: null,
  icon: null,
  href: null,
  ...(hideFieldLabel ? { hideFieldLabel: true } : {}),
});

describe("activeFilterKeys", () => {
  it("ignores defaults and empty arrays but includes saved-view filters", () => {
    expect(activeFilterKeys({ archived: "active", statusIds: [], search: "  " })).toEqual([]);
    expect(activeFilterKeys({ archived: "all", priorities: ["high"], rootOnly: true })).toEqual([
      "archived",
      "priorities",
      "rootOnly",
    ]);
    expect(activeFilterKeys({ fieldFilters: {} })).toEqual([]);
    expect(activeFilterKeys({ fieldFilters: { "f-1": ["a"] } })).toEqual(["fieldFilters"]);
  });
});

describe("activeFilterCount", () => {
  it("counts active keys and non-empty field filter groups", () => {
    expect(activeFilterCount({ archived: "active", statusIds: [], search: "  " })).toBe(0);
    expect(activeFilterCount({ archived: "all", priorities: ["high"], rootOnly: true })).toBe(3);
    expect(activeFilterCount({ fieldFilters: { "f-1": ["a"], "f-2": ["b"] } })).toBe(2);
  });
});

describe("sort and draft helpers", () => {
  it("detects non-default sort and resets only filter defaults", () => {
    expect(isCustomSort(undefined)).toBe(false);
    expect(isCustomSort({ field: "position", direction: "asc" })).toBe(false);
    expect(isCustomSort({ field: "position", direction: "desc" })).toBe(true);
    expect(isCustomSort([{ field: "priority", direction: "asc" }])).toBe(true);
    expect(resetTaskFilters()).toEqual({ archived: "active" });
  });

  it("toggles array filter options cleanly", () => {
    expect(toggleFilterOption(undefined, "high")).toEqual(["high"]);
    expect(toggleFilterOption(["high"], "low")).toEqual(["high", "low"]);
    expect(toggleFilterOption(["high"], "high")).toBeUndefined();
  });
});

describe("cardChipLimits and width fitting", () => {
  it("keeps tag and field limits independent", () => {
    expect(cardChipLimits()).toEqual({ tags: 3, fields: 4 });
  });

  it("caps short stickers at 4 and fits long stickers within card width", () => {
    const shortChips = Array.from({ length: 6 }, (_, index) => makeChip(index));
    const fittedShort = fitChipsByWidth(shortChips, {
      maxWidth: 280,
      maxRows: 2,
      maxCount: 4,
      measureItem: estimateFieldChipWidth,
    });
    expect(fittedShort.visible).toHaveLength(4);
    expect(fittedShort.hidden).toHaveLength(2);

    const longChips = Array.from({ length: 4 }, (_, index) =>
      makeChip(index, "Очень длинное значение пользовательского поля для карточки", true),
    );
    const fittedLong = fitChipsByWidth(longChips, {
      maxWidth: 280,
      maxRows: 2,
      maxCount: 4,
      measureItem: estimateFieldChipWidth,
    });
    expect(fittedLong.visible).toHaveLength(1);
    expect(fittedLong.hidden).toHaveLength(3);
  });
});
