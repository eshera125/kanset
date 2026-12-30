import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  activeFilterKeys,
  cardChipLimits,
  fitChipsByWidth,
  isCustomSort,
  resetTaskFilters,
  toggleFilterOption,
} from "./filters";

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

  it("fits measured widths at the boundary and reserves the actual overflow width", () => {
    const widths = [30, 40, 50, 60];
    const options = {
      maxRows: 1,
      maxCount: 4,
      gap: 4,
      measureItem: (width: number) => width,
      overflowWidth: (count: number) => (count === 1 ? 25 : 30),
    };
    expect(fitChipsByWidth(widths, { ...options, maxWidth: 192 }).hidden).toEqual([]);
    expect(fitChipsByWidth(widths, { ...options, maxWidth: 191 })).toEqual({
      visible: [30, 40, 50],
      hidden: [60],
    });
    expect(fitChipsByWidth(widths, { ...options, maxWidth: 75 })).toEqual({
      visible: [30],
      hidden: [40, 50, 60],
    });
    expect(fitChipsByWidth(widths, { ...options, maxWidth: 0 }).visible).toEqual([]);
  });

  it("packs stickers into the space left by preceding metadata", () => {
    const options = {
      maxRows: 1,
      maxCount: 4,
      gap: 4,
      measureItem: (width: number) => width,
      overflowWidth: (count: number) => (count === 1 ? 20 : 24),
    };
    const remaining = (row: number) => row - 80 - 5;
    expect(fitChipsByWidth([40, 50], { ...options, maxWidth: remaining(179) })).toEqual({
      visible: [40, 50],
      hidden: [],
    });
    expect(fitChipsByWidth([40, 50], { ...options, maxWidth: remaining(178) })).toEqual({
      visible: [40],
      hidden: [50],
    });
    expect(fitChipsByWidth([40, 50, 60], { ...options, maxWidth: remaining(153) })).toEqual({
      visible: [40],
      hidden: [50, 60],
    });
  });
});
