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
  buildSummaryBoardColumns,
  summaryColumnKeyForName,
  resolveSummaryCreateColumnId,
  resolveSummaryMoveColumnId,
  type BoardDto,
  type BoardGroupingField,
  type SummaryBoardProjectDto,
} from "./views";
import type { ProjectPermissionsDto } from "./projects";
import type { TaskDto } from "./tasks";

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
    expect(validateTaskSortField("archived_at")).toEqual({ ok: true, value: "archivedAt" });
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
    expect(
      validateViewFilters({
        fieldFilters: { "field-1": ["option-a", 2, true], "field-2": "option-b, option-c" },
      }),
    ).toEqual({
      ok: true,
      value: {
        fieldFilters: {
          "field-1": ["option-a", "2", "true"],
          "field-2": ["option-b", "option-c"],
        },
      },
    });
    expect(validateViewFilters({ fieldFilters: { "": ["x"] } }).ok).toBe(false);
    expect(validateViewFilters({ fieldFilters: { "field-1": { nested: true } } }).ok).toBe(false);
    expect(validateViewFilters({ fieldFilters: { "field-1": [] } })).toEqual({
      ok: true,
      value: {},
    });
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
    expect(validateViewSort("archivedAt:desc")).toEqual({
      ok: true,
      value: [{ field: "archivedAt", direction: "desc" }],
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

const summaryPermissions = (projectId: string): ProjectPermissionsDto => ({
  projectId,
  workspaceId: "workspace-1",
  userId: "user-1",
  workspaceRole: "member",
  workspaceAdmin: false,
  ownOnly: false,
  projectFlags: {
    view_project: true,
    edit_tasks: true,
    manage_board: false,
    manage_fields: false,
    manage_automations: false,
    manage_members: false,
    comment: true,
  },
  taskFlags: {
    assigned: {
      view_project: true,
      edit_tasks: true,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: true,
    },
    unassigned: {
      view_project: true,
      edit_tasks: true,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: true,
    },
  },
  roles: [],
});

const summaryTask = (id: string, projectId: string, columnId: string | null): TaskDto => ({
  id,
  projectId,
  humanId: `ID-${id}`,
  title: `Task ${id}`,
  description: "",
  status: columnId ?? "",
  columnId: columnId ?? "",
  priority: "none",
  color: null,
  pinned: false,
  coverVersion: null,
  coverUrl: null,
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "user-1",
  assignees: [],
  responsible: null,
  parentId: null,
  mirrorOfTaskId: null,
  position: 0,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  tags: [],
  tagIds: [],
  checklists: [],
});

describe("workspace summary board helpers", () => {
  it("normalizes names and resolves create/move columns inside a project", () => {
    expect(summaryColumnKeyForName("  В работе  ")).toBe("name:в работе");
    const columns = [
      {
        id: "col-done",
        name: "Готово",
        color: null,
        position: 2,
        isDoneColumn: true,
        hidden: false,
      },
      {
        id: "col-todo",
        name: " В работе ",
        color: "#3e63dd",
        position: 0,
        isDoneColumn: false,
        hidden: false,
      },
    ];
    const workKey = summaryColumnKeyForName("в работе");
    expect(resolveSummaryCreateColumnId(columns, workKey)).toBe("col-todo");
    expect(resolveSummaryCreateColumnId(columns, summaryColumnKeyForName("Нет такой"))).toBe(
      "col-todo",
    );
    expect(resolveSummaryCreateColumnId(columns, "none")).toBe("col-todo");
    expect(resolveSummaryMoveColumnId(columns, summaryColumnKeyForName("ГОТОВО"))).toBe("col-done");
    expect(resolveSummaryMoveColumnId(columns, summaryColumnKeyForName("Нет такой"))).toBeNull();
    expect(resolveSummaryMoveColumnId(columns, "none")).toBeNull();
    expect(resolveSummaryCreateColumnId([], workKey)).toBeNull();
  });

  it("merges project columns by normalized name, uses min position and puts done/none last", () => {
    const projects: SummaryBoardProjectDto[] = [
      {
        id: "p1",
        name: "Alpha",
        color: "#111111",
        icon: null,
        prefix: "ALP",
        archivedAt: null,
        permissions: summaryPermissions("p1"),
        columns: [
          {
            id: "p1-todo",
            name: "To Do",
            color: null,
            position: 3,
            isDoneColumn: false,
            hidden: false,
          },
          {
            id: "p1-done",
            name: "Done",
            color: null,
            position: 1,
            isDoneColumn: true,
            hidden: false,
          },
        ],
      },
      {
        id: "p2",
        name: "Beta",
        color: "#222222",
        icon: null,
        prefix: "BET",
        archivedAt: null,
        permissions: summaryPermissions("p2"),
        columns: [
          {
            id: "p2-todo",
            name: "  to do ",
            color: "#30a46c",
            position: 1,
            isDoneColumn: false,
            hidden: false,
          },
          {
            id: "p2-done",
            name: "DONE",
            color: "#e5484d",
            position: 2,
            isDoneColumn: true,
            hidden: true,
          },
        ],
      },
    ];
    const columns = buildSummaryBoardColumns({
      projects,
      tasks: [
        summaryTask("t1", "p1", "p1-todo"),
        summaryTask("t2", "p2", "p2-todo"),
        summaryTask("t3", "p1", "p1-done"),
        summaryTask("t4", "p1", null),
        summaryTask("t5", "p2", "missing-column"),
      ],
    });
    expect(columns.map((column) => column.key)).toEqual(["name:to do", "name:done", "none"]);
    expect(columns[0]).toMatchObject({
      title: "To Do",
      color: "#30a46c",
      position: 1,
      isDone: false,
      hidden: false,
      sourceProjectIds: ["p1", "p2"],
    });
    expect(columns[0]?.sourceColumns).toEqual([
      { projectId: "p1", columnId: "p1-todo" },
      { projectId: "p2", columnId: "p2-todo" },
    ]);
    expect(columns[0]?.tasks.map((task) => task.id)).toEqual(["t1", "t2"]);
    expect(columns[1]).toMatchObject({
      title: "Done",
      color: "#e5484d",
      position: 1,
      isDone: true,
      hidden: false,
    });
    expect(columns[1]?.sourceColumns).toEqual([
      { projectId: "p1", columnId: "p1-done" },
      { projectId: "p2", columnId: "p2-done" },
    ]);
    expect(columns[1]?.tasks.map((task) => task.id)).toEqual(["t3"]);
    expect(columns[2]).toMatchObject({ title: "Без статуса", isDone: false });
    expect(columns[2]?.tasks.map((task) => task.id)).toEqual(["t4", "t5"]);
  });
});
