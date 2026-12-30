import { describe, expect, it } from "vitest";
import {
  columnPreferencesStorageKey,
  emptyColumnPreferences,
  moveColumnProject,
  normalizeProjectOrder,
  parseColumnPreferences,
  resolveColumnColor,
  resolveColumnSortPreference,
  serializeColumnPreferences,
  setColumnColorPreference,
  setColumnProjectOrder,
  setColumnSortMode,
  sortColumnTasks,
  summaryColumnPreferencesStorageKey,
} from "./column-preferences";

const makeTask = (id: string, projectId: string) => ({ id, projectId });

describe("column preferences", () => {
  it("builds stable per-user storage keys for project and summary boards", () => {
    expect(columnPreferencesStorageKey("u-1", "project:p-1")).toBe(
      "kanset.columnPreferences.u-1.project:p-1",
    );
    expect(summaryColumnPreferencesStorageKey("u-1", ["w-2", "w-1"])).toBe(
      "kanset.columnPreferences.u-1.summary:w-1,w-2",
    );
    expect(summaryColumnPreferencesStorageKey("u-1", [])).toBe(
      "kanset.columnPreferences.u-1.summary:none",
    );
  });

  it("normalizes project order and appends missing projects at the end", () => {
    expect(normalizeProjectOrder(["p-3", "missing", "p-1", "p-3"], ["p-1", "p-2", "p-3"])).toEqual([
      "p-3",
      "p-1",
      "p-2",
    ]);
    expect(normalizeProjectOrder(undefined, ["p-1", "p-2"])).toEqual(["p-1", "p-2"]);
  });

  it("changes sort mode and project order per column independently", () => {
    const empty = emptyColumnPreferences();
    const withMode = setColumnSortMode(empty, "col-1", "project", ["p-1", "p-2"]);
    expect(resolveColumnSortPreference(withMode, "col-1", ["p-1", "p-2"])).toEqual({
      mode: "project",
      projectOrder: ["p-1", "p-2"],
    });
    expect(resolveColumnSortPreference(withMode, "col-2", ["p-1", "p-2"])).toEqual({
      mode: "default",
      projectOrder: ["p-1", "p-2"],
    });

    const movedUp = moveColumnProject(withMode, "col-1", "p-2", "up", ["p-1", "p-2"]);
    expect(resolveColumnSortPreference(movedUp, "col-1", ["p-1", "p-2"]).projectOrder).toEqual([
      "p-2",
      "p-1",
    ]);
    expect(moveColumnProject(movedUp, "col-1", "p-2", "up", ["p-1", "p-2"])).toBe(movedUp);
    const movedDown = moveColumnProject(movedUp, "col-1", "p-2", "down", ["p-1", "p-2"]);
    expect(resolveColumnSortPreference(movedDown, "col-1", ["p-1", "p-2"]).projectOrder).toEqual([
      "p-1",
      "p-2",
    ]);

    const ordered = setColumnProjectOrder(empty, "col-1", ["p-2"], ["p-1", "p-2"]);
    expect(resolveColumnSortPreference(ordered, "col-1", ["p-1", "p-2"]).projectOrder).toEqual([
      "p-2",
      "p-1",
    ]);
    const reset = setColumnSortMode(movedUp, "col-1", "default", ["p-1", "p-2"]);
    expect(resolveColumnSortPreference(reset, "col-1", ["p-1", "p-2"]).mode).toBe("default");
  });

  it("sorts column tasks by configured project order while keeping stable within-project order", () => {
    const tasks = [
      makeTask("t-1", "p-1"),
      makeTask("t-2", "p-2"),
      makeTask("t-3", "p-1"),
      makeTask("t-4", "p-3"),
      makeTask("t-5", "p-2"),
    ];
    const preference = { mode: "project" as const, projectOrder: ["p-2", "p-3", "p-1"] };
    expect(sortColumnTasks(tasks, preference).map((task) => task.id)).toEqual([
      "t-2",
      "t-5",
      "t-4",
      "t-1",
      "t-3",
    ]);
    expect(sortColumnTasks(tasks, { mode: "default", projectOrder: [] })).toEqual(tasks);
    expect(
      sortColumnTasks(tasks, { mode: "project", projectOrder: ["p-2"] }).map((task) => task.id),
    ).toEqual(["t-2", "t-5", "t-1", "t-3", "t-4"]);

    const withPinned = [
      { id: "t-1", projectId: "p-1", pinned: false },
      { id: "t-2", projectId: "p-2", pinned: true },
      { id: "t-3", projectId: "p-1", pinned: true },
      { id: "t-4", projectId: "p-2", pinned: false },
    ];
    expect(
      sortColumnTasks(withPinned, { mode: "default", projectOrder: [] }).map((t) => t.id),
    ).toEqual(["t-2", "t-3", "t-1", "t-4"]);
    expect(sortColumnTasks(withPinned, preference).map((t) => t.id)).toEqual([
      "t-2",
      "t-3",
      "t-4",
      "t-1",
    ]);
  });

  it("resolves color overrides including explicit no-color and stores them persistently", () => {
    const colored = setColumnColorPreference(emptyColumnPreferences(), "col-1", "#30a46c");
    expect(resolveColumnColor(colored, "col-1", null)).toBe("#30a46c");
    expect(resolveColumnColor(colored, "col-2", "#3e63dd")).toBe("#3e63dd");
    const cleared = setColumnColorPreference(colored, "col-1", null);
    expect(resolveColumnColor(cleared, "col-1", "#3e63dd")).toBeNull();
  });

  it("persists and parses safe preferences without invalid entries", () => {
    const preferences = {
      sort: {
        "col-1": { mode: "project" as const, projectOrder: ["p-2", "p-1"] },
      },
      colors: { "col-1": "#e5484d" as string | null, "col-2": null },
    };
    expect(parseColumnPreferences(serializeColumnPreferences(preferences))).toEqual(preferences);
    expect(parseColumnPreferences(null)).toEqual(emptyColumnPreferences());
    expect(parseColumnPreferences("bad")).toEqual(emptyColumnPreferences());
    expect(
      parseColumnPreferences(
        JSON.stringify({
          sort: {
            bad: null,
            "col-1": { mode: "unknown", projectOrder: ["p-1", 42, "p-1"] },
          },
          colors: { "col-1": "#30a46c", bad: 42 },
        }),
      ),
    ).toEqual({
      sort: { "col-1": { mode: "default", projectOrder: ["p-1"] } },
      colors: { "col-1": "#30a46c" },
    });
  });
});
