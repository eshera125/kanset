import { describe, expect, it } from "vitest";
import {
  isBoardNoneKey,
  parseArchivedFilterValues,
  validateBoardGroupField,
  validateColumnOrder,
  validateDateOnly,
  validateHiddenColumns,
  validatePinned,
  validateSavedViewName,
  validateScopeProjectIds,
  validateTaskSortField,
  validateViewFilters,
  validateViewKind,
  validateViewScopeKind,
  validateViewSort,
  type BoardDto,
  type BoardGroupingField,
} from "./views";

describe("view validators", () => {
  it("validates names, kinds, scopes, grouping fields and sort fields", () => {
    expect(validateSavedViewName("  My view  ")).toEqual({ ok: true, value: "My view" });
    expect(validateSavedViewName("   ").ok).toBe(false);
    expect(validateSavedViewName("a".repeat(101)).ok).toBe(false);
    expect(validateViewKind("board")).toEqual({ ok: true, value: "board" });
    expect(validateViewKind("gantt").ok).toBe(false);
    expect(validateViewScopeKind("selected_projects")).toEqual({
      ok: true,
      value: "selected_projects",
    });
    expect(validateViewScopeKind("all").ok).toBe(false);
    expect(validateBoardGroupField("columnId")).toEqual({ ok: true, value: "status" });
    expect(validateBoardGroupField("assignees")).toEqual({ ok: true, value: "assignee" });
    expect(validateBoardGroupField("tags")).toEqual({ ok: true, value: "tag" });
    expect(validateBoardGroupField("responsibleUserId")).toEqual({
      ok: true,
      value: "responsible",
    });
    expect(validateBoardGroupField("priority")).toEqual({ ok: true, value: "priority" });
    expect(validateBoardGroupField("field:custom-1")).toEqual({
      ok: true,
      value: "field:custom-1",
    });
    expect(validateBoardGroupField("field:").ok).toBe(false);
    expect(validateBoardGroupField("custom").ok).toBe(false);
    for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(validateBoardGroupField(key).ok).toBe(false);
      expect(validateTaskSortField(key).ok).toBe(false);
      expect(validateViewSort(key).ok).toBe(false);
      expect(validateViewSort([{ field: key }]).ok).toBe(false);
    }
    expect(validateTaskSortField("created_at")).toEqual({ ok: true, value: "createdAt" });
    expect(validateTaskSortField("due_date")).toEqual({ ok: true, value: "dueDate" });
    expect(validateTaskSortField("bogus").ok).toBe(false);
    expect(validatePinned(true)).toEqual({ ok: true, value: true });
    expect(validatePinned("yes").ok).toBe(false);
  });

  it("normalizes filter aliases and rejects conflicts or invalid values", () => {
    const parsed = validateViewFilters({
      status: "col-1,col-2",
      priority: "high,urgent",
      assigneeId: "u1",
      responsible: null,
      tag: "tag-1",
      parent: "root",
      archived: true,
      dueFrom: "2026-02-01",
      dueTo: "2026-02-28",
      q: "  login  ",
      projectIds: "p1,p2",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        statusIds: ["col-1", "col-2"],
        priorities: ["high", "urgent"],
        assigneeIds: ["u1"],
        responsibleIds: ["none"],
        tagIds: ["tag-1"],
        rootOnly: true,
        archived: "archived",
        dueFrom: "2026-02-01",
        dueTo: "2026-02-28",
        search: "login",
        projectIds: ["p1", "p2"],
      },
    });
    expect(validateViewFilters({ priority: "nope" }).ok).toBe(false);
    expect(validateViewFilters({ dueFrom: "2026-13-01" }).ok).toBe(false);
    expect(validateViewFilters({ dueFrom: "2026-02-01", dueDateFrom: "2026-02-02" }).ok).toBe(
      false,
    );
    expect(validateViewFilters({ dueDateFrom: "2026-02-01", dueDateTo: "2026-02-28" })).toEqual({
      ok: true,
      value: { dueFrom: "2026-02-01", dueTo: "2026-02-28" },
    });
    expect(validateViewFilters({ search: "a".repeat(201) }).ok).toBe(false);
    expect(validateViewFilters({ search: "invalid" })).toEqual({
      ok: true,
      value: { search: "invalid" },
    });
    expect(validateViewFilters({ responsible: ["NULL", "u1"] })).toEqual({
      ok: true,
      value: { responsibleIds: ["none", "u1"] },
    });
    expect(validateViewFilters({ archived: "bogus" }).ok).toBe(false);
    expect(validateViewFilters({ unknown: true }).ok).toBe(false);
    expect(validateViewFilters({ status: "a", columnId: "b" }).ok).toBe(false);
    expect(validateViewFilters({ status: "a", columnId: "a" }).ok).toBe(true);
    expect(validateViewFilters({ includeArchived: "true" })).toEqual({
      ok: true,
      value: { archived: "all" },
    });
    expect(parseArchivedFilterValues(undefined, "false")).toEqual({ ok: true, value: "active" });
    expect(validateViewFilters({ dueFrom: "2026-03-01", dueTo: "2026-02-01" }).ok).toBe(false);
    expect(validateViewFilters({ dueDateFrom: "2026-03-01", dueDateTo: "2026-02-01" }).ok).toBe(
      false,
    );
    expect(validateViewFilters({ dueFrom: "2026-03-01", dueDateTo: "2026-02-01" }).ok).toBe(false);
    expect(validateViewFilters({ dueFrom: "2026-02-01", dueTo: "2026-02-01" }).ok).toBe(true);
    expect(validateViewFilters({ parentId: "parent-1", rootOnly: true }).ok).toBe(false);
    expect(validateViewFilters({ parent: "parent-1", rootOnly: true }).ok).toBe(false);
    expect(validateViewFilters({ rootOnly: true })).toEqual({
      ok: true,
      value: { rootOnly: true },
    });
    expect(validateViewFilters({ parent: null })).toEqual({
      ok: true,
      value: { rootOnly: true },
    });
  });

  it("validates sort definitions, string lists and helper predicates", () => {
    expect(validateViewSort(undefined)).toEqual({ ok: true, value: [] });
    expect(validateViewSort("")).toEqual({ ok: true, value: [] });
    expect(validateViewSort("-dueDate")).toEqual({
      ok: true,
      value: [{ field: "dueDate", direction: "desc" }],
    });
    expect(validateViewSort("priority:desc,title")).toEqual({
      ok: true,
      value: [
        { field: "priority", direction: "desc" },
        { field: "title", direction: "asc" },
      ],
    });
    expect(
      validateViewSort([
        { field: "dueDate", direction: "desc" },
        { sortField: "created_at", order: "asc" },
      ]),
    ).toEqual({
      ok: true,
      value: [
        { field: "dueDate", direction: "desc" },
        { field: "createdAt", direction: "asc" },
      ],
    });
    expect(validateViewSort({ field: "position", direction: "desc" })).toEqual({
      ok: true,
      value: [{ field: "position", direction: "desc" }],
    });
    expect(validateViewSort([{ field: "bogus" }]).ok).toBe(false);
    expect(validateViewSort([{ field: "title", extra: true }]).ok).toBe(false);
    expect(validateViewSort([{ field: "title", by: "title" }]).ok).toBe(false);
    expect(validateViewSort("position,createdAt,updatedAt,dueDate,priority,title").ok).toBe(false);
    expect(validateViewSort("title:sideways").ok).toBe(false);
    expect(validateViewSort("title:asc:invalid").ok).toBe(false);
    expect(validateViewSort("title:asc:").ok).toBe(false);
    expect(validateViewSort("title:").ok).toBe(false);
    expect(validateViewSort(":asc").ok).toBe(false);
    expect(validateHiddenColumns(["tags", "tags", "description"])).toEqual({
      ok: true,
      value: ["tags", "description"],
    });
    expect(validateHiddenColumns([123]).ok).toBe(false);
    expect(validateColumnOrder(["title", "title", "priority"])).toEqual({
      ok: true,
      value: ["title", "priority"],
    });
    expect(validateColumnOrder("not-array").ok).toBe(false);
    expect(validateScopeProjectIds(["p1", "", "p2"]).ok).toBe(false);
    expect(validateScopeProjectIds("p1").ok).toBe(false);
    expect(validateDateOnly("2026-02-01")).toEqual({ ok: true, value: "2026-02-01" });
    expect(validateDateOnly("not-a-date").ok).toBe(false);
    expect(isBoardNoneKey(null)).toBe(true);
    expect(isBoardNoneKey("none")).toBe(true);
    expect(isBoardNoneKey("user-1")).toBe(false);

    const customGroup: BoardGroupingField = "field:custom-1";
    const board: BoardDto = {
      projectId: "proj-1",
      groupBy: customGroup,
      boardSettings: { defaultGroupField: customGroup, doneColumnId: null },
      columns: [],
    };
    expect(board.groupBy).toBe("field:custom-1");
  });
});
