import {
  COLUMN_NAME_MAX_LENGTH,
  TASK_LABEL_COLOR_MAX_LENGTH,
  type ColumnDto,
} from "@kanset/shared";
import { describe, expect, it } from "vitest";
import { SURFACE_DARK_TOKEN, SURFACE_LIGHT_TOKEN } from "./appearance";
import {
  COLUMN_COLOR_PRESETS,
  canDeleteColumn,
  canMoveColumn,
  removeDeletedColumnFromFilters,
  reorderColumnIds,
  reorderColumnIdsByTarget,
  resolveColorPresetSwatch,
  resolveColumnForTaskDraft,
  resolveDeleteColumnOptions,
  validateColumnNameDraft,
} from "./columns";

const makeColumn = (overrides: Partial<ColumnDto> = {}): ColumnDto => ({
  id: "col-1",
  workspaceId: "w-1",
  projectId: "p-1",
  name: "К выполнению",
  color: null,
  position: 0,
  isDoneColumn: false,
  hidden: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("columns helpers", () => {
  const columns = [
    makeColumn({ id: "c-2", name: "В работе", position: 1 }),
    makeColumn({ id: "c-1", name: "К выполнению", position: 0 }),
    makeColumn({ id: "c-3", name: "Готово", position: 2, isDoneColumn: true }),
  ];

  it("validates column names with Russian error messages", () => {
    expect(validateColumnNameDraft("   ")).toEqual({
      ok: false,
      error: "Укажите название колонки.",
    });
    expect(validateColumnNameDraft("a".repeat(COLUMN_NAME_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "Название колонки слишком длинное.",
    });
    expect(validateColumnNameDraft("  Проверка  ")).toEqual({
      ok: true,
      value: "Проверка",
    });
  });

  it("detects when a column can move left or right", () => {
    expect(canMoveColumn(columns, "c-1", "left")).toBe(false);
    expect(canMoveColumn(columns, "c-1", "right")).toBe(true);
    expect(canMoveColumn(columns, "c-2", "left")).toBe(true);
    expect(canMoveColumn(columns, "c-2", "right")).toBe(true);
    expect(canMoveColumn(columns, "c-3", "left")).toBe(true);
    expect(canMoveColumn(columns, "c-3", "right")).toBe(false);
    expect(canMoveColumn(columns, "missing", "left")).toBe(false);
  });

  it("reorders column ids left and right using position order", () => {
    expect(reorderColumnIds(columns, "c-1", "left")).toBeNull();
    expect(reorderColumnIds(columns, "c-3", "right")).toBeNull();
    expect(reorderColumnIds(columns, "missing", "right")).toBeNull();
    expect(reorderColumnIds(columns, "c-1", "right")).toEqual(["c-2", "c-1", "c-3"]);
    expect(reorderColumnIds(columns, "c-3", "left")).toEqual(["c-1", "c-3", "c-2"]);
  });

  it("reorders column ids by drag target", () => {
    expect(reorderColumnIdsByTarget(columns, "c-1", "c-1")).toBeNull();
    expect(reorderColumnIdsByTarget(columns, "missing", "c-2")).toBeNull();
    expect(reorderColumnIdsByTarget(columns, "c-1", "missing")).toBeNull();
    expect(reorderColumnIdsByTarget(columns, "c-1", "c-3")).toEqual(["c-2", "c-3", "c-1"]);
    expect(reorderColumnIdsByTarget(columns, "c-3", "c-1")).toEqual(["c-3", "c-1", "c-2"]);
  });

  it("resolves delete target options and deletion guard", () => {
    expect(resolveDeleteColumnOptions(columns, "c-2").map((column) => column.id)).toEqual([
      "c-1",
      "c-3",
    ]);
    expect(canDeleteColumn(columns, "c-2", 5)).toBe(true);
    expect(canDeleteColumn([makeColumn({ id: "only" })], "only", 0)).toBe(true);
    expect(canDeleteColumn([makeColumn({ id: "only" })], "only", 2)).toBe(false);
  });

  it("resolves task draft column id after column updates or deletion", () => {
    const remaining = [
      makeColumn({ id: "c-1", position: 0 }),
      makeColumn({ id: "c-3", position: 1 }),
    ];
    expect(resolveColumnForTaskDraft("c-3", remaining, "c-1")).toBe("c-3");
    expect(resolveColumnForTaskDraft("deleted", remaining, "c-3")).toBe("c-3");
    expect(resolveColumnForTaskDraft("deleted", remaining, "also-deleted")).toBe("c-1");
    expect(resolveColumnForTaskDraft("deleted", [], "also-deleted")).toBe("deleted");
  });

  it("removes deleted column id from status filters without mutating unrelated fields", () => {
    const filters = { statusIds: ["c-2"], priorities: ["high" as const], search: "api" };
    expect(removeDeletedColumnFromFilters(filters, "c-2")).toEqual({
      priorities: ["high"],
      search: "api",
    });
    expect(removeDeletedColumnFromFilters({ statusIds: ["c-1", "c-2"] }, "c-2")).toEqual({
      statusIds: ["c-1"],
    });
    expect(removeDeletedColumnFromFilters(filters, "c-3")).toBe(filters);
  });

  it("includes surface tone presets within label length limit and resolves swatch colors", () => {
    const light = COLUMN_COLOR_PRESETS.find((preset) => preset.value === SURFACE_LIGHT_TOKEN);
    const dark = COLUMN_COLOR_PRESETS.find((preset) => preset.value === SURFACE_DARK_TOKEN);
    expect(light?.label).toBe("Светлая");
    expect(dark?.label).toBe("Тёмная");
    for (const preset of COLUMN_COLOR_PRESETS) {
      expect(preset.value.length).toBeLessThanOrEqual(TASK_LABEL_COLOR_MAX_LENGTH);
      const swatch = resolveColorPresetSwatch(preset);
      expect(swatch.startsWith("#")).toBe(true);
      expect(swatch).not.toContain("surface-");
    }
  });
});
