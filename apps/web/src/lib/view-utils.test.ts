import { describe, expect, it } from "vitest";
import {
  makeProjectPermissionFlags,
  type BoardDto,
  type BoardGroupDto,
  type FieldDefinitionDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SavedViewDto,
  type TaskDto,
} from "@kanset/shared";
import {
  applyViewToBoard,
  buildBoardFromTasks,
  buildBoardGroupCreatePayload,
  buildBoardHiddenColumnOptions,
  buildBoardMoveRequest,
  buildSavedViewPayload,
  canManageSavedView,
  collectDescendantIds,
  filterAndSortTasks,
  isMultiProjectView,
  isTaskAssignedTo,
  isTaskSortField,
  localizeBoardGroupTitle,
  mobileTableColumns,
  mobileTableProjectOrder,
  matchesTaskFilters,
  pruneHiddenColumns,
  resolveTableColumns,
  resolveDialogHiddenColumns,
  resolveMirrorTargetProjects,
  resolveTaskFlags,
  resolveTaskFlagsByProject,
  sanitizeViewFilters,
  sortTasksForView,
} from "./view-utils";

const makeTask = (overrides: Partial<TaskDto> = {}): TaskDto => ({
  id: "t-1",
  projectId: "p-1",
  humanId: "PRJ-1",
  title: "Write UI",
  description: "Implement board and table",
  status: "todo",
  columnId: "col-todo",
  priority: "medium",
  color: null,
  pinned: false,
  coverVersion: null,
  coverUrl: null,
  dueDate: "2026-12-20",
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "u-1",
  assignees: ["u-1"],
  responsible: "u-2",
  parentId: null,
  mirrorOfTaskId: null,
  position: 1,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
  tags: [],
  tagIds: ["tag-1"],
  checklists: [],
  ...overrides,
});

const makeGroup = (overrides: Partial<BoardGroupDto> = {}): BoardGroupDto => ({
  id: "col-todo",
  key: "col-todo",
  kind: "column",
  title: "To Do",
  color: null,
  position: 0,
  isDone: false,
  hidden: false,
  tasks: [],
  ...overrides,
});

const makeView = (overrides: Partial<SavedViewDto> = {}): SavedViewDto => ({
  id: "v-1",
  workspaceId: "ws-1",
  scopeKind: "project",
  scopeProjectIds: ["p-1"],
  kind: "board",
  name: "My View",
  groupingField: "status",
  filters: {},
  sort: [],
  hiddenColumns: [],
  columnOrder: [],
  pinned: false,
  createdBy: "u-1",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...overrides,
});

describe("view utils", () => {
  it("localizes ordinary board groups and hides unavailable identifiers", () => {
    const none = (title: string) => makeGroup({ key: "none", kind: "value", title });
    expect(localizeBoardGroupTitle(none("Unassigned"), "assignee")).toBe("Не назначен");
    expect(localizeBoardGroupTitle(none("Unassigned"), "responsible")).toBe("Не назначен");
    expect(localizeBoardGroupTitle(none("No tag"), "tag")).toBe("Без тега");
    expect(localizeBoardGroupTitle(none("No status"), "status")).toBe("Без статуса");
    expect(localizeBoardGroupTitle(none("No value"), "field:stage")).toBe("Без значения");
    const id = "11111111-1111-4111-8111-111111111111";
    const missing = makeGroup({ key: id, title: id });
    expect(localizeBoardGroupTitle(missing, "status")).toBe("Неизвестная колонка");
    expect(localizeBoardGroupTitle(missing, "tag")).toBe("Тег недоступен");
    expect(localizeBoardGroupTitle(missing, "field:stage")).toBe("Опция недоступна");
    expect(localizeBoardGroupTitle(missing, "assignee", [{ userId: id }])).toBe(
      "Неизвестный участник",
    );
    expect(
      localizeBoardGroupTitle(makeGroup({ key: "missing", title: "Имя" }), "responsible"),
    ).toBe("Неизвестный участник");
    expect(
      localizeBoardGroupTitle(makeGroup({ key: "u-1", title: "Анна" }), "assignee", [
        { userId: "u-1" },
      ]),
    ).toBe("Анна");
  });

  it("resolves visible and ordered table columns", () => {
    const columns = resolveTableColumns(["updatedAt", "tags"], ["title", "humanId"]);
    expect(columns.map((column) => column.key)).toEqual([
      "title",
      "humanId",
      "status",
      "priority",
      "assignees",
      "responsible",
      "dueDate",
    ]);
  });

  it("prioritizes mobile columns without restoring hidden columns or losing order", () => {
    const columns = resolveTableColumns(["status"], ["tags", "humanId", "title"]);
    expect(mobileTableColumns(columns).map((column) => column.key)).toEqual([
      "title",
      "priority",
      "dueDate",
      "assignees",
      "tags",
      "humanId",
      "responsible",
      "updatedAt",
    ]);
    expect(columns[0]?.key).toBe("tags");
    const topFive = mobileTableColumns(resolveTableColumns([], [])).slice(0, 5);
    const topFiveKeys = topFive.map((column) => column.key);
    expect(topFiveKeys).toEqual(["title", "status", "priority", "dueDate", "assignees"]);
  });

  it("places the project after visible priority columns on mobile", () => {
    expect(mobileTableProjectOrder(resolveTableColumns([], []))).toBe(9);
    expect(mobileTableProjectOrder(resolveTableColumns(["status", "title"], []))).toBe(5);
    expect(mobileTableProjectOrder([])).toBe(-1);
  });

  it("filters tasks consistently with server semantics", () => {
    const task = makeTask();
    expect(matchesTaskFilters(task, {})).toBe(true);
    expect(matchesTaskFilters(task, { archived: "archived" })).toBe(false);
    expect(matchesTaskFilters(task, { statusIds: ["col-todo"] })).toBe(true);
    expect(matchesTaskFilters(task, { statusIds: ["col-done"] })).toBe(false);
    expect(matchesTaskFilters(task, { priorities: ["medium", "high"] })).toBe(true);
    expect(matchesTaskFilters(task, { assigneeIds: ["u-2"] })).toBe(true);
    expect(matchesTaskFilters(task, { responsibleIds: ["u-2"] })).toBe(true);
    expect(matchesTaskFilters(task, { responsibleIds: ["none"] })).toBe(false);
    expect(matchesTaskFilters(task, { tagIds: ["tag-1"] })).toBe(true);
    expect(matchesTaskFilters(task, { projectIds: ["p-1"] })).toBe(true);
    expect(matchesTaskFilters(task, { projectIds: ["p-2"] })).toBe(false);
    expect(matchesTaskFilters(task, { parentId: "t-0" })).toBe(false);
    expect(matchesTaskFilters(makeTask({ parentId: "t-0" }), { parentId: "t-0" })).toBe(true);
    const archived = makeTask({ archivedAt: "2026-12-03T00:00:00.000Z" });
    expect(matchesTaskFilters(archived, {})).toBe(false);
    expect(matchesTaskFilters(task, { search: "write" })).toBe(true);
    expect(matchesTaskFilters(task, { search: "board" })).toBe(true);
    expect(matchesTaskFilters(task, { search: "missing" })).toBe(false);
    expect(matchesTaskFilters(task, { dueFrom: "2026-12-20", dueTo: "2026-12-21" })).toBe(true);
    expect(matchesTaskFilters(task, { dueTo: "2026-12-19" })).toBe(false);
    expect(
      matchesTaskFilters(
        task,
        { fieldFilters: { "f-1": ["true"] } },
        { fieldValues: { "f-1": true } },
      ),
    ).toBe(true);
    expect(
      matchesTaskFilters(
        task,
        { fieldFilters: { "f-1": ["low"] } },
        { fieldValues: { "f-1": "high" } },
      ),
    ).toBe(false);
    expect(matchesTaskFilters(task, { fieldFilters: { "f-1": ["__empty__"] } })).toBe(true);
    expect(matchesTaskFilters(task, { dueFrom: "2026-12-25" })).toBe(false);
    expect(matchesTaskFilters(makeTask({ parentId: "t-0" }), { rootOnly: true })).toBe(false);
    expect(matchesTaskFilters(makeTask({ responsible: null }), { responsibleIds: ["none"] })).toBe(
      true,
    );
  });

  it("sorts tasks with nulls last for dueDate and priority ranking", () => {
    const a = makeTask({
      id: "a",
      title: "Beta",
      priority: "low",
      dueDate: "2026-12-10",
      position: 2,
      updatedAt: "2026-12-02T10:00:00.000Z",
    });
    const b = makeTask({
      id: "b",
      title: "alpha",
      priority: "urgent",
      dueDate: null,
      position: 1,
      updatedAt: "2026-12-04T10:00:00.000Z",
    });
    const c = makeTask({
      id: "c",
      title: "Gamma",
      priority: "high",
      dueDate: "2026-12-05",
      position: 0,
      updatedAt: "2026-12-03T10:00:00.000Z",
    });

    const byPriority = sortTasksForView([a, b, c], [{ field: "priority", direction: "desc" }]);
    expect(byPriority.map((t) => t.id)).toEqual(["b", "c", "a"]);

    const byDueAsc = sortTasksForView([a, b, c], [{ field: "dueDate", direction: "asc" }]);
    expect(byDueAsc.map((t) => t.id)).toEqual(["c", "a", "b"]);

    const byDueDesc = sortTasksForView([a, b, c], [{ field: "dueDate", direction: "desc" }]);
    expect(byDueDesc.map((t) => t.id)).toEqual(["a", "c", "b"]);

    const byDefault = sortTasksForView([a, b, c], []);
    expect(byDefault.map((t) => t.id)).toEqual(["c", "b", "a"]);

    const byTitle = sortTasksForView([a, b, c], [{ field: "title", direction: "asc" }]);
    expect(byTitle.map((t) => t.id)).toEqual(["b", "a", "c"]);

    const byUpdated = sortTasksForView([a, b, c], [{ field: "updatedAt", direction: "desc" }]);
    expect(byUpdated.map((t) => t.id)).toEqual(["b", "c", "a"]);

    const activeTask = makeTask({ id: "ar-active", archivedAt: null, position: 0 });
    const olderArchive = makeTask({
      id: "ar-older",
      archivedAt: "2026-12-01T10:00:00.000Z",
      position: 1,
    });
    const newerArchive = makeTask({
      id: "ar-newer",
      archivedAt: "2026-12-02T10:00:00.000Z",
      position: 2,
    });
    const archivedDesc = sortTasksForView(
      [activeTask, olderArchive, newerArchive],
      [{ field: "archivedAt", direction: "desc" }],
    );
    expect(archivedDesc.map((t) => t.id)).toEqual(["ar-newer", "ar-older", "ar-active"]);
    const archivedAsc = sortTasksForView(
      [activeTask, newerArchive, olderArchive],
      [{ field: "archivedAt", direction: "asc" }],
    );
    expect(archivedAsc.map((t) => t.id)).toEqual(["ar-older", "ar-newer", "ar-active"]);

    const tied1 = makeTask({ id: "t-2", projectId: "p-1", position: 1, dueDate: null });
    const tied2 = makeTask({ id: "t-1", projectId: "p-1", position: 1, dueDate: null });
    const tiedSorted = sortTasksForView([tied1, tied2], [{ field: "dueDate", direction: "asc" }]);
    expect(tiedSorted.map((t) => t.id)).toEqual(["t-1", "t-2"]);

    const filtered = filterAndSortTasks([a, b, c], { priorities: ["high", "urgent"] }, [
      { field: "position", direction: "asc" },
    ]);
    expect(filtered.map((t) => t.id)).toEqual(["c", "b"]);
  });

  it("projects saved view filters, sorting, hidden columns and order onto board", () => {
    const t1 = makeTask({ id: "t-1", priority: "low", position: 2 });
    const t2 = makeTask({ id: "t-2", priority: "urgent", position: 1 });
    const board: BoardDto = {
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: "col-done" },
      columns: [
        makeGroup({ id: "col-todo", key: "col-todo", position: 0, tasks: [t1, t2] }),
        makeGroup({
          id: "col-hidden",
          key: "col-hidden",
          position: 1,
          hidden: true,
          tasks: [makeTask({ id: "t-3" })],
        }),
        makeGroup({ id: "col-done", key: "col-done", position: 2, isDone: true, tasks: [] }),
      ],
    };
    const view = makeView({
      filters: { priorities: ["urgent"] },
      sort: [{ field: "priority", direction: "desc" }],
      hiddenColumns: ["col-done"],
      columnOrder: ["col-done", "col-todo"],
    });

    const filtered = applyViewToBoard(board, view, false);
    // Hidden saved-view columns stay hidden, while hidden project columns remain as a stripe.
    expect(filtered.map((group) => group.key)).toEqual(["col-todo", "col-hidden"]);
    expect(filtered[0]?.tasks.map((task) => task.id)).toEqual(["t-2"]);
    expect(filtered[1]?.hidden).toBe(true);

    const withHidden = applyViewToBoard(board, view, true);
    expect(withHidden.map((group) => group.key)).toEqual(["col-done", "col-todo", "col-hidden"]);
  });

  it("resolves permissions for assigned vs unassigned tasks (own_only)", () => {
    const permissions: ProjectPermissionsDto = {
      projectId: "p-1",
      workspaceId: "ws-1",
      userId: "u-1",
      workspaceRole: "member",
      workspaceAdmin: false,
      ownOnly: true,
      projectFlags: makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]),
      taskFlags: {
        assigned: makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]),
        unassigned: makeProjectPermissionFlags(["view_project"]),
      },
      roles: [],
    };
    const mine = makeTask({ assignees: ["u-1"], responsible: null });
    const other = makeTask({ assignees: ["u-3"], responsible: "u-4" });
    expect(isTaskAssignedTo(mine, "u-1")).toBe(true);
    expect(isTaskAssignedTo(other, "u-1")).toBe(false);
    expect(resolveTaskFlags(permissions, mine, "u-1").edit_tasks).toBe(true);
    expect(resolveTaskFlags(permissions, other, "u-1").edit_tasks).toBe(false);
    expect(resolveTaskFlags(null, mine, "u-1").edit_tasks).toBe(false);
    expect(resolveTaskFlags(permissions, makeTask({ projectId: "p-2" }), "u-1").edit_tasks).toBe(
      false,
    );
    const guestPermissions: ProjectPermissionsDto = { ...permissions, workspaceRole: "guest" };
    const guestFlags = resolveTaskFlags(guestPermissions, mine, "u-1");
    expect(guestFlags.view_project).toBe(true);
    expect(guestFlags.edit_tasks).toBe(false);
    expect(guestFlags.comment).toBe(false);
    expect(guestFlags.manage_board).toBe(false);

    const p2Permissions: ProjectPermissionsDto = {
      ...permissions,
      projectId: "p-2",
      ownOnly: false,
      taskFlags: {
        assigned: makeProjectPermissionFlags(["view_project", "edit_tasks"]),
        unassigned: makeProjectPermissionFlags(["view_project", "edit_tasks"]),
      },
    };
    const p2Task = makeTask({ projectId: "p-2", assignees: ["u-3"], responsible: "u-4" });
    expect(resolveTaskFlagsByProject({ "p-1": permissions }, p2Task, "u-1").edit_tasks).toBe(false);
    expect(
      resolveTaskFlagsByProject({ "p-1": permissions, "p-2": p2Permissions }, p2Task, "u-1")
        .edit_tasks,
    ).toBe(true);
    expect(
      resolveTaskFlagsByProject({ "p-1": permissions, "p-2": permissions }, p2Task, "u-1")
        .edit_tasks,
    ).toBe(false);

    const mirrorOptions = resolveMirrorTargetProjects(
      [{ id: "p-1" }, { id: "p-2" }, { id: "p-3" }, { id: "p-4" }],
      {
        "p-1": permissions,
        "p-2": p2Permissions,
        "p-3": { ...permissions, projectId: "p-3", workspaceId: "ws-other" },
        "p-4": {
          ...permissions,
          projectId: "p-4",
          taskFlags: {
            assigned: makeProjectPermissionFlags(["view_project"]),
            unassigned: makeProjectPermissionFlags(["view_project"]),
          },
        },
      },
      mine,
      "u-1",
    );
    expect(mirrorOptions.map((project) => project.id)).toEqual(["p-1", "p-2"]);
  });

  it("recalculates board hidden column options per grouping and prunes incompatible keys", () => {
    const columns = [
      {
        id: "col-todo",
        workspaceId: "ws-1",
        projectId: "p-1",
        name: "To Do",
        color: null,
        position: 0,
        isDoneColumn: false,
        hidden: false,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ];
    const members = [
      {
        workspaceId: "ws-1",
        userId: "u-2",
        email: "b@example.com",
        displayName: "Bob",
        role: "member" as const,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      {
        workspaceId: "ws-1",
        userId: "u-1",
        email: "a@example.com",
        displayName: "Alice",
        role: "member" as const,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    ];
    const tags = [
      {
        id: "tag-b",
        workspaceId: "ws-1",
        name: "Feature",
        color: null,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "tag-a",
        workspaceId: "ws-1",
        name: "Bug",
        color: "#f00",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ];
    const statusBoard: BoardDto = {
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [
        makeGroup({ id: "col-todo", key: "col-todo", title: "To Do" }),
        makeGroup({ id: "p-2:col-x", key: "p-2:col-x", kind: "value", title: "BET: Review" }),
      ],
    };

    const statusOptions = buildBoardHiddenColumnOptions({
      groupBy: "status",
      activeBoard: statusBoard,
      columns,
      members,
      tags,
    });
    expect(statusOptions.map((option) => option.key)).toEqual(["col-todo", "p-2:col-x"]);

    const priorityOptions = buildBoardHiddenColumnOptions({
      groupBy: "priority",
      activeBoard: statusBoard,
      columns,
      members,
      tags,
    });
    expect(priorityOptions.map((option) => option.key)).toEqual([
      "urgent",
      "high",
      "medium",
      "low",
      "none",
    ]);
    expect(pruneHiddenColumns(["col-todo", "urgent", "none", "urgent"], priorityOptions)).toEqual([
      "urgent",
      "none",
    ]);

    const assigneeOptions = buildBoardHiddenColumnOptions({
      groupBy: "assignee",
      activeBoard: statusBoard,
      columns,
      members,
      tags,
    });
    expect(assigneeOptions.map((option) => option.key)).toEqual(["u-1", "u-2", "none"]);
    expect(assigneeOptions.find((option) => option.key === "none")?.label).toBe("Не назначен");

    const tagOptions = buildBoardHiddenColumnOptions({
      groupBy: "tag",
      activeBoard: statusBoard,
      columns,
      members,
      tags,
    });
    expect(tagOptions.map((option) => option.key)).toEqual(["tag-a", "tag-b", "none"]);
    expect(tagOptions.find((option) => option.key === "none")?.label).toBe("Без тега");

    const customBoard: BoardDto = {
      projectId: "p-1",
      groupBy: "field:stage",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [
        makeGroup({ id: "value:low", key: "value:low", kind: "value", title: "Low" }),
        makeGroup({ id: "none", key: "none", kind: "value", title: "No value" }),
      ],
    };
    const customOptions = buildBoardHiddenColumnOptions({
      groupBy: "field:stage",
      activeBoard: customBoard,
      columns,
      members,
      tags,
    });
    expect(customOptions.map((option) => option.key)).toEqual(["value:low", "none"]);
    expect(
      buildBoardHiddenColumnOptions({
        groupBy: "field:stage",
        activeBoard: statusBoard,
        columns,
        members,
        tags,
      }),
    ).toEqual([]);
  });

  it("builds board/move requests for all grouping fields", () => {
    const task = makeTask();
    expect(
      buildBoardMoveRequest(task, "status", "col-todo", makeGroup({ id: "col-done" })),
    ).toEqual({ taskId: "t-1", groupBy: "status", columnId: "col-done" });
    expect(
      buildBoardMoveRequest(
        task,
        "status",
        "col-todo",
        makeGroup({ id: "none", key: "none", kind: "value" }),
      ),
    ).toBeNull();
    expect(
      buildBoardMoveRequest(
        task,
        "priority",
        "medium",
        makeGroup({ key: "urgent", kind: "value" }),
      ),
    ).toEqual({ taskId: "t-1", groupBy: "priority", priority: "urgent" });
    expect(
      buildBoardMoveRequest(task, "priority", "medium", makeGroup({ key: "bad", kind: "value" })),
    ).toBeNull();
    expect(
      buildBoardMoveRequest(task, "assignee", "u-1", makeGroup({ key: "u-2", kind: "value" })),
    ).toEqual({ taskId: "t-1", groupBy: "assignee", from: "u-1", to: "u-2", mode: "swap" });
    expect(
      buildBoardMoveRequest(task, "assignee", "none", makeGroup({ key: "u-2", kind: "value" })),
    ).toEqual({ taskId: "t-1", groupBy: "assignee", from: "none", to: "u-2", mode: "swap" });
    expect(
      buildBoardMoveRequest(task, "tag", "tag-1", makeGroup({ key: "tag-2", kind: "value" })),
    ).toEqual({ taskId: "t-1", groupBy: "tag", from: "tag-1", to: "tag-2", mode: "swap" });
    expect(
      buildBoardMoveRequest(task, "tag", "tag-1", makeGroup({ key: "none", kind: "value" })),
    ).toEqual({ taskId: "t-1", groupBy: "tag", from: "tag-1", to: "none", mode: "swap" });
    expect(
      buildBoardMoveRequest(task, "responsible", "u-2", makeGroup({ key: "none", kind: "value" })),
    ).toEqual({ taskId: "t-1", groupBy: "responsible", responsibleUserId: null });
    expect(
      buildBoardMoveRequest(task, "responsible", "none", makeGroup({ key: "u-3", kind: "value" })),
    ).toEqual({ taskId: "t-1", groupBy: "responsible", responsibleUserId: "u-3" });
    expect(
      buildBoardMoveRequest(
        task,
        "field:stage",
        "value:low",
        makeGroup({ key: "value:high", kind: "value" }),
      ),
    ).toBeNull();
  });

  it("collects descendant ids and checks view management permissions", () => {
    const tasks = [
      makeTask({ id: "root", parentId: null }),
      makeTask({ id: "child", parentId: "root" }),
      makeTask({ id: "grandchild", parentId: "child" }),
      makeTask({ id: "other", parentId: null }),
    ];
    expect([...collectDescendantIds(tasks, "root")]).toEqual(["root", "child", "grandchild"]);

    const otherView = makeView({ createdBy: "u-9", scopeKind: "project" });
    const selectedView = makeView({
      createdBy: "u-9",
      scopeKind: "selected_projects",
      scopeProjectIds: ["p-1", "p-2"],
    });
    const workspaceView = makeView({ createdBy: "u-9", scopeKind: "workspace" });
    expect(canManageSavedView(otherView, "u-1", "admin", false)).toBe(true);
    expect(canManageSavedView(otherView, "u-9", "member", false)).toBe(true);
    expect(canManageSavedView(otherView, "u-1", "member", true)).toBe(true);
    expect(canManageSavedView(otherView, "u-1", "member", false)).toBe(false);
    expect(canManageSavedView(selectedView, "u-1", "member", true)).toBe(true);
    expect(canManageSavedView(selectedView, "u-1", "member", false)).toBe(false);
    expect(canManageSavedView(workspaceView, "u-1", "member", true)).toBe(false);
    expect(canManageSavedView(workspaceView, "u-1", "owner", false)).toBe(true);
    expect(canManageSavedView(otherView, "u-9", "guest", true)).toBe(false);

    const cycle = [makeTask({ id: "c1", parentId: "c2" }), makeTask({ id: "c2", parentId: "c1" })];
    expect([...collectDescendantIds(cycle, "c1")]).toEqual(["c1", "c2"]);

    expect(resolveTableColumns(["tags"], []).map((column) => column.key)).toEqual([
      "humanId",
      "title",
      "status",
      "priority",
      "assignees",
      "responsible",
      "dueDate",
      "updatedAt",
    ]);

    expect(isTaskSortField("dueDate")).toBe(true);
    expect(isTaskSortField("archivedAt")).toBe(true);
    expect(isTaskSortField("unknown")).toBe(false);
  });

  it("detects multi-project saved views and builds boards across projects", () => {
    const projectView = makeView({ scopeKind: "project", scopeProjectIds: ["p-1"] });
    const selectedView = makeView({
      scopeKind: "selected_projects",
      scopeProjectIds: ["p-1", "p-2"],
    });
    const workspaceView = makeView({ scopeKind: "workspace", scopeProjectIds: [] });

    expect(isMultiProjectView(null)).toBe(false);
    expect(isMultiProjectView(projectView)).toBe(false);
    expect(isMultiProjectView(selectedView)).toBe(true);
    expect(isMultiProjectView(workspaceView)).toBe(true);

    const taskP1 = makeTask({
      id: "t-p1",
      projectId: "p-1",
      columnId: "col-todo",
      status: "To Do",
      priority: "urgent",
      assignees: ["u-1"],
      responsible: "u-2",
      tagIds: ["tag-a"],
      tags: [
        {
          id: "tag-a",
          workspaceId: "ws-1",
          name: "Bug",
          color: "#f00",
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
    });
    const taskP2 = makeTask({
      id: "t-p2",
      projectId: "p-2",
      columnId: "col-other",
      status: "Review",
      priority: "low",
      assignees: [],
      responsible: null,
      tagIds: [],
      tags: [],
    });
    const columns = [
      {
        id: "col-todo",
        workspaceId: "ws-1",
        projectId: "p-1",
        name: "To Do",
        color: null,
        position: 0,
        isDoneColumn: false,
        hidden: false,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ];
    const projects = [
      {
        id: "p-1",
        workspaceId: "ws-1",
        name: "Alpha",
        color: null,
        icon: null,
        prefix: "ALP",
        description: null,
        background: null,
        archivedAt: null,
        boardSettings: { defaultGroupField: "status", doneColumnId: null },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "p-2",
        workspaceId: "ws-1",
        name: "Beta",
        color: null,
        icon: null,
        prefix: "BET",
        description: null,
        background: null,
        archivedAt: null,
        boardSettings: { defaultGroupField: "status", doneColumnId: null },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ];
    const members = [
      {
        workspaceId: "ws-1",
        userId: "u-1",
        email: "a@example.com",
        displayName: "Alice",
        role: "member" as const,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      {
        workspaceId: "ws-1",
        userId: "u-2",
        email: "b@example.com",
        displayName: "Bob",
        role: "member" as const,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    ];

    const statusBoard = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns,
      members,
      tags: [],
      projects,
      tasks: [taskP1, taskP2],
    });
    expect(statusBoard.columns).toHaveLength(2);
    expect(statusBoard.columns[0]?.kind).toBe("column");
    expect(statusBoard.columns[0]?.tasks.map((task) => task.id)).toEqual(["t-p1"]);
    expect(statusBoard.columns[1]?.title).toBe("BET: Колонка недоступна");
    expect(statusBoard.columns[1]?.kind).toBe("value");
    expect(statusBoard.columns[1]?.tasks.map((task) => task.id)).toEqual(["t-p2"]);
    expect(buildBoardMoveRequest(taskP1, "status", "col-todo", statusBoard.columns[1]!)).toBeNull();

    const priorityBoard = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "priority",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns,
      members,
      tags: [],
      projects,
      tasks: [taskP1, taskP2],
    });
    expect(priorityBoard.columns.find((g) => g.key === "urgent")?.tasks.map((t) => t.id)).toEqual([
      "t-p1",
    ]);
    expect(priorityBoard.columns.find((g) => g.key === "low")?.tasks.map((t) => t.id)).toEqual([
      "t-p2",
    ]);

    const assigneeBoard = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "assignee",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns,
      members,
      tags: [],
      tasks: [taskP1, taskP2],
    });
    expect(assigneeBoard.columns.map((group) => group.title)).toEqual(["Alice", "Не назначен"]);

    const tagBoard = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "tag",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns,
      members,
      tags: [],
      tasks: [taskP1, taskP2],
    });
    expect(tagBoard.columns.map((group) => group.title)).toEqual(["Bug", "Без тега"]);
  });

  it("hides unavailable member and tag identifiers in board group labels", () => {
    const task = makeTask({ assignees: ["missing-user"], tagIds: ["missing-tag"] });
    const common = {
      projectId: "p-1",
      boardSettings: { defaultGroupField: "status" as const, doneColumnId: null },
      columns: [],
      members: [],
      tags: [],
      tasks: [task],
    };
    const assignees = buildBoardFromTasks({ ...common, groupBy: "assignee" });
    const tags = buildBoardFromTasks({ ...common, groupBy: "tag" });
    expect(assignees.columns.map((group) => group.title)).toEqual([
      "Неизвестный участник",
      "Не назначен",
    ]);
    expect(tags.columns.map((group) => group.title)).toEqual(["Тег недоступен", "Без тега"]);
  });

  it("hides unavailable column UUIDs and localizes missing status labels", () => {
    const columnId = "11111111-1111-4111-8111-111111111111";
    const taskWithUuid = makeTask({
      id: "t-uuid",
      projectId: "p-2",
      columnId,
      status: columnId,
    });
    const taskWithoutStatus = makeTask({
      id: "t-empty",
      projectId: "p-1",
      columnId: "",
      status: "",
    });
    const board = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [],
      members: [],
      tags: [],
      projects: [
        {
          id: "p-2",
          workspaceId: "ws-1",
          name: "Beta",
          color: null,
          icon: null,
          prefix: "BET",
          description: null,
          background: null,
          archivedAt: null,
          boardSettings: { defaultGroupField: "status", doneColumnId: null },
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      tasks: [taskWithUuid, taskWithoutStatus],
    });
    expect(board.columns.map((group) => group.title)).toEqual([
      "BET: Колонка недоступна",
      "Колонка недоступна",
    ]);
    expect(board.columns.map((group) => group.title).join(" ")).not.toContain(columnId);
    expect(board.columns.map((group) => group.title).join(" ")).not.toContain("No status");
  });

  it("validates multi-project status columns against task.projectId", () => {
    const p1Todo = {
      id: "col-p1-todo",
      workspaceId: "ws-1",
      projectId: "p-1",
      name: "To Do",
      color: null,
      position: 0,
      isDoneColumn: false,
      hidden: false,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const p2Todo = {
      id: "col-p2-todo",
      workspaceId: "ws-1",
      projectId: "p-2",
      name: "Backlog",
      color: null,
      position: 0,
      isDoneColumn: false,
      hidden: false,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const p2Done = {
      id: "col-p2-done",
      workspaceId: "ws-1",
      projectId: "p-2",
      name: "Done",
      color: null,
      position: 1,
      isDoneColumn: true,
      hidden: false,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    };
    const projects = [
      {
        id: "p-1",
        workspaceId: "ws-1",
        name: "Alpha",
        color: null,
        icon: null,
        prefix: "ALP",
        description: null,
        background: null,
        archivedAt: null,
        boardSettings: { defaultGroupField: "status", doneColumnId: null },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "p-2",
        workspaceId: "ws-1",
        name: "Beta",
        color: null,
        icon: null,
        prefix: "BET",
        description: null,
        background: null,
        archivedAt: null,
        boardSettings: { defaultGroupField: "status", doneColumnId: null },
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ];
    const taskP1 = makeTask({ id: "t-p1", projectId: "p-1", columnId: "col-p1-todo" });
    const taskP2 = makeTask({ id: "t-p2", projectId: "p-2", columnId: "col-p2-todo" });
    const columnsByProject = {
      "p-1": [p1Todo],
      "p-2": [p2Todo, p2Done],
    };

    const statusBoard = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [p1Todo],
      columnsByProject,
      members: [],
      tags: [],
      projects,
      tasks: [taskP1, taskP2],
    });
    expect(statusBoard.columns.map((group) => [group.id, group.kind, group.title])).toEqual([
      ["col-p1-todo", "column", "To Do"],
      ["col-p2-todo", "column", "BET: Backlog"],
      ["col-p2-done", "column", "BET: Done"],
    ]);
    expect(statusBoard.columns[1]?.tasks.map((task) => task.id)).toEqual(["t-p2"]);

    const [p1TodoGroup, p2TodoGroup, p2DoneGroup] = statusBoard.columns;
    expect(
      buildBoardMoveRequest(taskP2, "status", "col-p2-todo", p1TodoGroup!, columnsByProject),
    ).toBeNull();
    expect(
      buildBoardMoveRequest(taskP1, "status", "col-p1-todo", p2DoneGroup!, columnsByProject),
    ).toBeNull();
    expect(
      buildBoardMoveRequest(taskP2, "status", "col-p2-todo", p2DoneGroup!, columnsByProject),
    ).toEqual({ taskId: "t-p2", groupBy: "status", columnId: "col-p2-done" });
    expect(
      buildBoardMoveRequest(taskP2, "status", "col-p2-todo", p2DoneGroup!, { "p-1": [p1Todo] }),
    ).toBeNull();

    const fallbackBoard = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [p1Todo],
      columnsByProject: { "p-1": [p1Todo] },
      members: [],
      tags: [],
      projects,
      tasks: [taskP1, taskP2],
    });
    expect(fallbackBoard.columns[1]?.kind).toBe("value");
    expect(
      buildBoardMoveRequest(taskP2, "status", "p-2:col-p2-todo", fallbackBoard.columns[0]!, {
        "p-1": [p1Todo],
      }),
    ).toBeNull();
  });

  it("clears or prunes hidden columns when editing a saved view after grouping change", () => {
    const priorityOptions = buildBoardHiddenColumnOptions({
      groupBy: "priority",
      activeBoard: null,
      columns: [],
      members: [],
      tags: [],
    });
    expect(
      resolveDialogHiddenColumns({
        kind: "board",
        groupingField: "assignee",
        previousGroupingField: "priority",
        hiddenColumns: ["urgent", "none"],
        options: [{ key: "none", label: "Unassigned" }],
      }),
    ).toEqual([]);
    expect(
      resolveDialogHiddenColumns({
        kind: "board",
        groupingField: "priority",
        previousGroupingField: "priority",
        hiddenColumns: ["col-stale", "urgent", "none"],
        options: priorityOptions,
      }),
    ).toEqual(["urgent", "none"]);
    expect(
      resolveDialogHiddenColumns({
        kind: "table",
        groupingField: "priority",
        previousGroupingField: "status",
        hiddenColumns: ["tags"],
        options: priorityOptions,
      }),
    ).toEqual(["tags"]);
    expect(
      resolveDialogHiddenColumns({
        kind: "board",
        groupingField: "responsible",
        previousGroupingField: "assignee",
        hiddenColumns: ["u-1", "none"],
        options: [
          { key: "u-1", label: "Alice" },
          { key: "none", label: "Unassigned" },
        ],
      }),
    ).toEqual([]);
  });

  it("ignores saved hiddenColumns and columnOrder when board grouping differs", () => {
    const tUrgent = makeTask({ id: "t-urgent", priority: "urgent", assignees: ["u-1"] });
    const tUnassigned = makeTask({ id: "t-none", priority: "low", assignees: [] });
    const assigneeBoard: BoardDto = {
      projectId: "p-1",
      groupBy: "assignee",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [
        makeGroup({
          id: "u-1",
          key: "u-1",
          kind: "value",
          title: "Alice",
          position: 0,
          tasks: [tUrgent],
        }),
        makeGroup({
          id: "none",
          key: "none",
          kind: "value",
          title: "Unassigned",
          position: 1,
          tasks: [tUnassigned],
        }),
      ],
    };
    const priorityView = makeView({
      groupingField: "priority",
      filters: { priorities: ["urgent", "low"] },
      sort: [{ field: "priority", direction: "desc" }],
      hiddenColumns: ["none"],
      columnOrder: ["none", "u-1"],
    });

    const groups = applyViewToBoard(assigneeBoard, priorityView, false);
    expect(groups.map((group) => group.key)).toEqual(["u-1", "none"]);
    expect(groups[1]?.tasks.map((task) => task.id)).toEqual(["t-none"]);

    const sameGroupBoard: BoardDto = {
      projectId: "p-1",
      groupBy: "priority",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [
        makeGroup({
          id: "urgent",
          key: "urgent",
          kind: "value",
          title: "Срочный",
          position: 0,
          tasks: [],
        }),
        makeGroup({
          id: "none",
          key: "none",
          kind: "value",
          title: "Без приоритета",
          position: 1,
          tasks: [],
        }),
      ],
    };
    expect(applyViewToBoard(sameGroupBoard, priorityView, false).map((g) => g.key)).toEqual([
      "urgent",
    ]);
  });

  it("uses Russian priority labels for priority board groups and hidden column options", () => {
    const board = buildBoardFromTasks({
      projectId: "p-1",
      groupBy: "priority",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [],
      members: [],
      tags: [],
      tasks: [makeTask({ id: "t-1", priority: "high" })],
    });
    expect(board.columns.map((group) => group.title)).toEqual([
      "Срочный",
      "Высокий",
      "Средний",
      "Низкий",
      "Без приоритета",
    ]);
    expect(
      buildBoardHiddenColumnOptions({
        groupBy: "priority",
        activeBoard: null,
        columns: [],
        members: [],
        tags: [],
      }).map((option) => option.label),
    ).toEqual(["Срочный", "Высокий", "Средний", "Низкий", "Без приоритета"]);
  });

  it("preserves board filters and sort when building saved view payloads", () => {
    const cleaned = sanitizeViewFilters({
      search: "  urgent bug  ",
      statusIds: [],
      priorities: ["urgent", "high"],
      archived: "all",
      dueFrom: "2026-12-01",
      rootOnly: true,
    });
    expect(cleaned).toEqual({
      search: "urgent bug",
      priorities: ["urgent", "high"],
      archived: "all",
      dueFrom: "2026-12-01",
      rootOnly: true,
    });

    const boardPayload = buildSavedViewPayload({
      name: "Urgent Board",
      kind: "board",
      groupingField: "priority",
      filters: { search: "   ", priorities: ["urgent"], archived: "active" },
      sort: [
        { field: "priority", direction: "desc" },
        { field: "dueDate", direction: "asc" },
      ],
      hiddenColumns: ["none"],
      columnOrder: ["none", "urgent"],
      pinned: true,
    });
    expect(boardPayload).toEqual({
      name: "Urgent Board",
      kind: "board",
      groupingField: "priority",
      filters: { priorities: ["urgent"], archived: "active" },
      sort: [
        { field: "priority", direction: "desc" },
        { field: "dueDate", direction: "asc" },
      ],
      hiddenColumns: ["none"],
      columnOrder: ["none", "urgent"],
      pinned: true,
    });

    const customFieldPayload = buildSavedViewPayload({
      name: "Stage Board",
      kind: "board",
      groupingField: "field:f-1",
      filters: { archived: "active" },
      sort: [],
      hiddenColumns: [],
      columnOrder: [],
      pinned: false,
      previousKind: "board",
      previousGroupingField: "status",
    });
    expect(customFieldPayload.groupingField).toBe("field:f-1");
    expect(customFieldPayload.columnOrder).toEqual([]);

    const tablePayload = buildSavedViewPayload({
      name: "Table",
      kind: "table",
      groupingField: "status",
      filters: { archived: "archived" },
      sort: [{ field: "updatedAt", direction: "desc" }],
      hiddenColumns: ["tags"],
      columnOrder: ["title", "status"],
      pinned: false,
    });
    expect(tablePayload.groupingField).toBeNull();
    expect(tablePayload.sort).toEqual([{ field: "updatedAt", direction: "desc" }]);
    expect(tablePayload.filters).toEqual({ archived: "archived" });
    expect(tablePayload.columnOrder).toEqual(["title", "status"]);
    expect(tablePayload.hiddenColumns).toEqual(["tags"]);

    const board: BoardDto = {
      projectId: "p-1",
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [
        makeGroup({
          id: "col-todo",
          key: "col-todo",
          tasks: [
            makeTask({ id: "t-low", priority: "low", position: 1 }),
            makeTask({ id: "t-urgent", priority: "urgent", position: 2 }),
          ],
        }),
      ],
    };
    const overridden = applyViewToBoard(board, makeView({ filters: {}, sort: [] }), false, {
      filters: { priorities: ["urgent"] },
      sort: [{ field: "priority", direction: "desc" }],
    });
    expect(overridden[0]?.tasks.map((task) => task.id)).toEqual(["t-urgent"]);
  });

  it("resets columnOrder on grouping or kind change and keeps selected hiddenColumns", () => {
    const base = {
      name: "Saved",
      kind: "board" as const,
      groupingField: "priority" as const,
      filters: {},
      sort: [],
      hiddenColumns: ["none"],
      columnOrder: ["none", "urgent"],
      pinned: false,
    };

    const unchanged = buildSavedViewPayload({
      ...base,
      previousKind: "board",
      previousGroupingField: "priority",
    });
    expect(unchanged.columnOrder).toEqual(["none", "urgent"]);
    expect(unchanged.hiddenColumns).toEqual(["none"]);

    const changedGrouping = buildSavedViewPayload({
      ...base,
      groupingField: "assignee",
      hiddenColumns: ["none"],
      previousKind: "board",
      previousGroupingField: "priority",
    });
    expect(changedGrouping.groupingField).toBe("assignee");
    expect(changedGrouping.columnOrder).toEqual([]);
    expect(changedGrouping.hiddenColumns).toEqual(["none"]);

    const boardToTable = buildSavedViewPayload({
      ...base,
      kind: "table",
      hiddenColumns: ["tags"],
      previousKind: "board",
      previousGroupingField: "priority",
    });
    expect(boardToTable.groupingField).toBeNull();
    expect(boardToTable.columnOrder).toEqual([]);
    expect(boardToTable.hiddenColumns).toEqual(["tags"]);

    const tableToBoard = buildSavedViewPayload({
      ...base,
      kind: "board",
      groupingField: "status",
      columnOrder: ["title", "status"],
      hiddenColumns: ["tags"],
      previousKind: "table",
      previousGroupingField: null,
    });
    expect(tableToBoard.groupingField).toBe("status");
    expect(tableToBoard.columnOrder).toEqual([]);
    expect(tableToBoard.hiddenColumns).toEqual(["tags"]);

    const tableUnchanged = buildSavedViewPayload({
      ...base,
      kind: "table",
      groupingField: "status",
      columnOrder: ["title", "status"],
      hiddenColumns: ["tags"],
      previousKind: "table",
      previousGroupingField: null,
    });
    expect(tableUnchanged.groupingField).toBeNull();
    expect(tableUnchanged.columnOrder).toEqual(["title", "status"]);
    expect(tableUnchanged.hiddenColumns).toEqual(["tags"]);

    const created = buildSavedViewPayload({ ...base, previousKind: null });
    expect(created.columnOrder).toEqual(["none", "urgent"]);
    expect(created.hiddenColumns).toEqual(["none"]);
  });

  it("builds minimal calendar saved view payloads without grouping or hidden columns", () => {
    const payload = buildSavedViewPayload({
      name: "Month",
      kind: "calendar",
      groupingField: "priority",
      filters: { search: "urgent", archived: "active" },
      sort: [{ field: "dueDate", direction: "asc" }],
      hiddenColumns: ["none"],
      columnOrder: ["none"],
      pinned: true,
      previousKind: "board",
      previousGroupingField: "priority",
    });
    expect(payload).toEqual({
      name: "Month",
      kind: "calendar",
      groupingField: null,
      filters: {},
      sort: [],
      hiddenColumns: [],
      columnOrder: [],
      pinned: true,
    });
  });

  it("omits filters and sort when updating an existing calendar saved view", () => {
    const payload = buildSavedViewPayload({
      name: "Renamed Month",
      kind: "calendar",
      groupingField: null,
      filters: { projectIds: ["p-2"], archived: "active" },
      sort: [{ field: "dueDate", direction: "asc" }],
      hiddenColumns: [],
      columnOrder: [],
      pinned: true,
      previousKind: "calendar",
      previousGroupingField: null,
    });
    expect(payload).toEqual({
      name: "Renamed Month",
      kind: "calendar",
      groupingField: null,
      hiddenColumns: [],
      columnOrder: [],
      pinned: true,
    });
    expect("filters" in payload).toBe(false);
    expect("sort" in payload).toBe(false);
  });

  it("groups multi-project boards by a custom field", () => {
    const makeField = (
      id: string,
      type: FieldDefinitionDto["type"],
      options: FieldDefinitionDto["options"] = [],
    ): FieldDefinitionDto => ({
      id,
      workspaceId: "ws-1",
      name: id,
      type,
      options,
      createdBy: "u-1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      archivedAt: null,
    });
    const makeSetting = (field: FieldDefinitionDto, position: number): ProjectFieldSettingDto => ({
      projectId: "p-1",
      workspaceId: "ws-1",
      fieldId: field.id,
      field,
      position,
      visible: true,
      label: null,
      color: null,
      icon: null,
      required: false,
      showOnCard: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const selectSetting = makeSetting(
      makeField("f-select", "select", [
        { id: "o-1", label: "High", color: "#f00", icon: null },
        { id: "none", label: "None option", color: null, icon: null },
      ]),
      0,
    );
    const multiSetting = makeSetting(
      makeField("f-multi", "multi_select", [
        { id: "o-1", label: "One", color: null, icon: null },
        { id: "o-2", label: "Two", color: null, icon: null },
      ]),
      1,
    );
    const personSetting = makeSetting(makeField("f-person", "person"), 2);
    const tasks = [makeTask({ id: "t-1" }), makeTask({ id: "t-2", projectId: "p-2" })];
    const members = [
      {
        workspaceId: "ws-1",
        userId: "u-1",
        displayName: "Alice",
        email: "a@example.com",
        role: "member" as const,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    const base = {
      projectId: "p-1",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: [],
      members,
      tags: [],
      tasks,
      fieldSettings: [selectSetting, multiSetting, personSetting],
      fieldValuesByTask: {
        "t-1": { "f-select": "o-1", "f-multi": ["o-1", "o-2"], "f-person": "u-1" },
        "t-2": { "f-select": "none", "f-multi": ["missing"], "f-person": "missing" },
      },
    };

    const selectBoard = buildBoardFromTasks({ ...base, groupBy: "field:f-select" });
    expect(selectBoard.groupBy).toBe("field:f-select");
    expect(selectBoard.columns.map((group) => [group.key, group.title])).toEqual([
      ["o-1", "High"],
      ["value:none", "None option"],
      ["none", "Без значения"],
    ]);
    expect(selectBoard.columns[0]?.tasks.map((task) => task.id)).toEqual(["t-1"]);
    expect(selectBoard.columns[1]?.tasks.map((task) => task.id)).toEqual(["t-2"]);

    const multiBoard = buildBoardFromTasks({ ...base, groupBy: "field:f-multi" });
    expect(multiBoard.columns[0]?.tasks.map((task) => task.id)).toEqual(["t-1"]);
    expect(multiBoard.columns[1]?.tasks.map((task) => task.id)).toEqual(["t-1"]);
    expect(multiBoard.columns[2]?.tasks.map((task) => task.id)).toEqual(["t-2"]);

    const personBoard = buildBoardFromTasks({ ...base, groupBy: "field:f-person" });
    expect(personBoard.columns.map((group) => [group.key, group.title])).toEqual([
      ["u-1", "Alice"],
      ["none", "Без значения"],
    ]);
    expect(personBoard.columns[1]?.tasks.map((task) => task.id)).toEqual(["t-2"]);
  });

  it("localizes date and checkbox custom field board group titles", () => {
    const makeField = (id: string, type: FieldDefinitionDto["type"]): FieldDefinitionDto => ({
      id,
      workspaceId: "ws-1",
      name: id,
      type,
      options: [],
      createdBy: "u-1",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      archivedAt: null,
    });
    const makeSetting = (field: FieldDefinitionDto, position: number): ProjectFieldSettingDto => ({
      projectId: "p-1",
      workspaceId: "ws-1",
      fieldId: field.id,
      field,
      position,
      visible: true,
      label: null,
      color: null,
      icon: null,
      required: false,
      showOnCard: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const dateSetting = makeSetting(makeField("f-date", "date"), 0);
    const checkSetting = makeSetting(makeField("f-check", "checkbox"), 1);
    const base = {
      projectId: "p-1",
      boardSettings: { defaultGroupField: "status" as const, doneColumnId: null },
      columns: [],
      members: [],
      tags: [],
      tasks: [makeTask({ id: "t-1" }), makeTask({ id: "t-2" }), makeTask({ id: "t-3" })],
      fieldSettings: [dateSetting, checkSetting],
    };
    const dateBoard = buildBoardFromTasks({
      ...base,
      groupBy: "field:f-date",
      fieldValuesByTask: {
        "t-1": { "f-date": "2026-12-30" },
        "t-2": { "f-date": "2026-12-30" },
        "t-3": { "f-date": "2026-01-05" },
      },
    });
    expect(dateBoard.columns.map((group) => [group.key, group.title])).toEqual([
      ["2026-01-05", "05.01.2026"],
      ["2026-12-30", "30.12.2026"],
      ["none", "Без значения"],
    ]);
    const checkBoard = buildBoardFromTasks({
      ...base,
      groupBy: "field:f-check",
      fieldValuesByTask: {
        "t-1": { "f-check": true },
        "t-2": { "f-check": false },
      },
    });
    expect(checkBoard.columns.map((group) => [group.key, group.title])).toEqual([
      ["true", "Да"],
      ["false", "Нет"],
      ["none", "Без значения"],
    ]);
  });
});

describe("buildBoardGroupCreatePayload", () => {
  it("prefills status, priority, assignee, responsible and tag groups", () => {
    expect(
      buildBoardGroupCreatePayload(
        "Task",
        "status",
        makeGroup({ id: "col-1", key: "col-1", kind: "column" }),
      ),
    ).toEqual({ title: "Task", columnId: "col-1" });
    expect(
      buildBoardGroupCreatePayload(
        "Task",
        "status",
        makeGroup({ id: "none", key: "none", kind: "value" }),
      ),
    ).toEqual({ title: "Task" });
    expect(
      buildBoardGroupCreatePayload(
        "Urgent task",
        "priority",
        makeGroup({ id: "urgent", key: "urgent", kind: "value" }),
      ),
    ).toEqual({ title: "Urgent task", priority: "urgent" });
    expect(
      buildBoardGroupCreatePayload(
        "Assigned",
        "assignee",
        makeGroup({ id: "u-2", key: "u-2", kind: "value" }),
      ),
    ).toEqual({ title: "Assigned", assigneeIds: ["u-2"] });
    expect(
      buildBoardGroupCreatePayload(
        "Unassigned",
        "assignee",
        makeGroup({ id: "none", key: "none", kind: "value" }),
      ),
    ).toEqual({ title: "Unassigned", assigneeIds: [] });
    expect(
      buildBoardGroupCreatePayload(
        "Owned",
        "responsible",
        makeGroup({ id: "u-3", key: "u-3", kind: "value" }),
      ),
    ).toEqual({ title: "Owned", responsibleUserId: "u-3" });
    expect(
      buildBoardGroupCreatePayload(
        "No owner",
        "responsible",
        makeGroup({ id: "none", key: "none", kind: "value" }),
      ),
    ).toEqual({ title: "No owner", responsibleUserId: null });
    expect(
      buildBoardGroupCreatePayload(
        "Tagged",
        "tag",
        makeGroup({ id: "tag-1", key: "tag-1", kind: "value" }),
      ),
    ).toEqual({ title: "Tagged", tagIds: ["tag-1"] });
    expect(
      buildBoardGroupCreatePayload(
        "Untagged",
        "tag",
        makeGroup({ id: "none", key: "none", kind: "value" }),
      ),
    ).toEqual({ title: "Untagged", tagIds: [] });
  });

  it("prefills custom field values and handles prefixed or empty keys", () => {
    const makeFieldSetting = (
      id: string,
      type: FieldDefinitionDto["type"],
    ): ProjectFieldSettingDto => ({
      projectId: "p-1",
      workspaceId: "ws-1",
      fieldId: id,
      visible: true,
      showOnCard: true,
      required: false,
      position: 0,
      label: null,
      color: null,
      icon: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      field: {
        id,
        workspaceId: "ws-1",
        name: id,
        type,
        options: [],
        createdBy: "u-1",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        archivedAt: null,
      },
    });
    const settings = [
      makeFieldSetting("f-select", "select"),
      makeFieldSetting("f-multi", "multi_select"),
      makeFieldSetting("f-check", "checkbox"),
      makeFieldSetting("f-num", "number"),
      makeFieldSetting("f-link", "link"),
    ];

    expect(
      buildBoardGroupCreatePayload(
        "Select",
        "field:f-select",
        makeGroup({ key: "value:none", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Select", fieldValues: { "f-select": "none" } });
    expect(
      buildBoardGroupCreatePayload(
        "Empty",
        "field:f-select",
        makeGroup({ key: "none", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Empty" });
    expect(
      buildBoardGroupCreatePayload(
        "Multi",
        "field:f-multi",
        makeGroup({ key: "opt-1", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Multi", fieldValues: { "f-multi": ["opt-1"] } });
    expect(
      buildBoardGroupCreatePayload(
        "Check",
        "field:f-check",
        makeGroup({ key: "true", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Check", fieldValues: { "f-check": true } });
    expect(
      buildBoardGroupCreatePayload(
        "Num",
        "field:f-num",
        makeGroup({ key: "42", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Num", fieldValues: { "f-num": 42 } });
    expect(
      buildBoardGroupCreatePayload(
        "Bad num",
        "field:f-num",
        makeGroup({ key: "not-a-number", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Bad num" });
    expect(
      buildBoardGroupCreatePayload(
        "Link",
        "field:f-link",
        makeGroup({ key: "https://example.com", kind: "value" }),
        settings,
      ),
    ).toEqual({ title: "Link", fieldValues: { "f-link": "https://example.com" } });
  });
});
