import { describe, expect, it } from "vitest";
import { activeFilterCount, activeFilterKeys, cardChipLimits } from "./filters";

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

describe("cardChipLimits", () => {
  it("reserves space for due date and assignees before tags and fields", () => {
    expect(cardChipLimits(true, true, 1)).toEqual({ tags: 2, fields: 1 });
    expect(cardChipLimits(true, true, 5)).toEqual({ tags: 2, fields: 0 });
    expect(cardChipLimits(true, false, 1)).toEqual({ tags: 3, fields: 2 });
    expect(cardChipLimits(false, true, 2)).toEqual({ tags: 3, fields: 1 });
    expect(cardChipLimits(false, false, 0)).toEqual({ tags: 4, fields: 4 });
  });
});
