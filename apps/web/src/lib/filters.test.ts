import { describe, expect, it } from "vitest";
import { activeFilterKeys, cardChipLimits } from "./filters";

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

describe("cardChipLimits", () => {
  it("reserves space for due date and assignees before tags and fields", () => {
    expect(cardChipLimits(true, true, 1)).toEqual({ tags: 2, fields: 1 });
    expect(cardChipLimits(true, true, 5)).toEqual({ tags: 2, fields: 0 });
    expect(cardChipLimits(false, false, 0)).toEqual({ tags: 4, fields: 4 });
  });
});
