import { describe, expect, it } from "vitest";
import {
  applyQuickMoveKey,
  buildQuickMoveTargets,
  clampQuickMoveIndex,
  resolveQuickMoveKey,
  stepQuickMoveIndex,
} from "./quick-move";

const groups = [
  { key: "todo", title: "К выполнению" },
  { key: "doing", title: "В работе" },
  { key: "done", title: "Готово" },
];

describe("quick move helpers", () => {
  it("builds targets without the source group and keeps the given order", () => {
    expect(
      buildQuickMoveTargets({
        groups,
        sourceKey: "todo",
        labelFor: (group) => group.title,
        canMove: () => true,
      }),
    ).toEqual([
      { key: "doing", label: "В работе", group: groups[1] },
      { key: "done", label: "Готово", group: groups[2] },
    ]);
  });

  it("filters unreachable groups and ignores duplicate keys", () => {
    const withDuplicate = [...groups, { key: "done", title: "Дубль" }];
    expect(
      buildQuickMoveTargets({
        groups: withDuplicate,
        sourceKey: "todo",
        labelFor: (group) => group.title,
        canMove: (group) => group.key !== "doing",
      }),
    ).toEqual([{ key: "done", label: "Готово", group: groups[2] }]);
  });

  it("returns an empty list when no target can be moved to", () => {
    expect(
      buildQuickMoveTargets({
        groups: [{ key: "todo", title: "К выполнению" }],
        sourceKey: "todo",
        labelFor: (group) => group.title,
        canMove: () => true,
      }),
    ).toEqual([]);
  });

  it("maps keyboard keys to navigation actions", () => {
    expect(resolveQuickMoveKey("ArrowDown")).toBe("next");
    expect(resolveQuickMoveKey("ArrowUp")).toBe("previous");
    expect(resolveQuickMoveKey("Home")).toBe("first");
    expect(resolveQuickMoveKey("End")).toBe("last");
    expect(resolveQuickMoveKey("Enter")).toBe("select");
    expect(resolveQuickMoveKey(" ")).toBe("select");
    expect(resolveQuickMoveKey("Escape")).toBe("close");
    expect(resolveQuickMoveKey("Tab")).toBeNull();
  });

  it("clamps and wraps option indexes", () => {
    expect(clampQuickMoveIndex(0, 0)).toBe(-1);
    expect(clampQuickMoveIndex(-3, 3)).toBe(0);
    expect(clampQuickMoveIndex(5, 3)).toBe(2);
    expect(clampQuickMoveIndex(1.9, 3)).toBe(1);
    expect(stepQuickMoveIndex(0, -1, 3)).toBe(2);
    expect(stepQuickMoveIndex(2, 1, 3)).toBe(0);
    expect(stepQuickMoveIndex(0, 1, 0)).toBe(-1);
  });

  it("applies keyboard navigation with wrapping and selection", () => {
    expect(applyQuickMoveKey("ArrowDown", 0, 3)).toEqual({ action: "next", index: 1 });
    expect(applyQuickMoveKey("ArrowDown", 2, 3)).toEqual({ action: "next", index: 0 });
    expect(applyQuickMoveKey("ArrowUp", 0, 3)).toEqual({ action: "previous", index: 2 });
    expect(applyQuickMoveKey("Home", 2, 3)).toEqual({ action: "first", index: 0 });
    expect(applyQuickMoveKey("End", 0, 3)).toEqual({ action: "last", index: 2 });
    expect(applyQuickMoveKey("Enter", 5, 3)).toEqual({ action: "select", index: 2 });
    expect(applyQuickMoveKey(" ", 1, 3)).toEqual({ action: "select", index: 1 });
    expect(applyQuickMoveKey("Escape", 1, 3)).toEqual({ action: "close", index: 1 });
    expect(applyQuickMoveKey("x", 1, 3)).toBeNull();
    expect(applyQuickMoveKey("ArrowDown", 0, 0)).toBeNull();
    expect(applyQuickMoveKey("Enter", 0, 0)).toBeNull();
    expect(applyQuickMoveKey("Escape", 0, 0)).toEqual({ action: "close", index: -1 });
  });
});
