import { describe, expect, it } from "vitest";
import type {
  ProjectFieldSettingDto,
  ProjectPermissionsDto,
  SummaryBoardProjectDto,
  TaskDto,
  WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { buildSummaryBoardColumns } from "@kanset/shared";
import {
  canMoveSummaryColumn,
  emptySummaryColumnPrefs,
  filterVisibleSummaryColumns,
  hiddenSummaryColumnKeys,
  mergeSummaryBoards,
  moveSummaryColumn,
  normalizeSummarySelection,
  orderSummaryBoardColumns,
  parseSummaryColumnPrefs,
  parseSummarySelection,
  pruneSummaryColumnPrefs,
  reorderSummaryColumnByTarget,
  resolveSummaryCreateTask,
  resolveSummaryMoveRequest,
  resolveSummaryProjectIds,
  resolveSummaryTargetProject,
  selectAllSummaryProjects,
  serializeSummaryColumnPrefs,
  serializeSummarySelection,
  setSummaryColumnCollapsed,
  setSummaryColumnHidden,
  showAllSummaryColumns,
  summaryBoardCanCreateTasks,
  summaryBoardCardProjects,
  summaryBoardFieldSettings,
  summaryBoardPermissionsByProject,
  summaryBoardProjectName,
  summaryBoardProjectOptions,
  summaryColumnsStorageKey,
  summarySelectionStorageKey,
  toggleSummaryProject,
  toggleSummaryWorkspace,
} from "./summary-board";

const permissions = (projectId: string, editTasks: boolean): ProjectPermissionsDto => {
  const flags = {
    view_project: true,
    edit_tasks: editTasks,
    manage_board: false,
    manage_fields: false,
    manage_automations: false,
    manage_members: false,
    comment: true,
  };
  return {
    projectId,
    workspaceId: "ws-1",
    userId: "user-1",
    workspaceRole: "member",
    workspaceAdmin: false,
    ownOnly: false,
    projectFlags: { ...flags },
    taskFlags: { assigned: { ...flags }, unassigned: { ...flags } },
    roles: [],
  };
};

const project = (
  id: string,
  name: string,
  editTasks: boolean,
  columns: SummaryBoardProjectDto["columns"],
): SummaryBoardProjectDto => ({
  id,
  name,
  color: id === "p1" ? "#111111" : null,
  icon: null,
  prefix: id.toUpperCase(),
  archivedAt: null,
  permissions: permissions(id, editTasks),
  columns,
});

const projects: SummaryBoardProjectDto[] = [
  project("p1", "Alpha", true, [
    {
      id: "p1-todo",
      name: "To Do",
      color: null,
      position: 0,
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
  ]),
  project("p2", "Beta", false, [
    {
      id: "p2-todo",
      name: "In Progress",
      color: null,
      position: 0,
      isDoneColumn: false,
      hidden: false,
    },
  ]),
];

const task: TaskDto = {
  id: "t1",
  projectId: "p1",
  humanId: "A-1",
  title: "Task",
  description: "",
  status: "p1-todo",
  columnId: "p1-todo",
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
};

describe("summary board helpers", () => {
  it("resolves create payload with matching column and fallback", () => {
    expect(
      resolveSummaryCreateTask({
        projects,
        projectId: "p1",
        columnKey: "name:done",
        title: "Ship",
      }),
    ).toEqual({
      projectId: "p1",
      payload: { title: "Ship", columnId: "p1-done" },
    });
    expect(
      resolveSummaryCreateTask({
        projects,
        projectId: "p2",
        columnKey: "name:done",
        title: "Fallback",
      }),
    ).toEqual({
      projectId: "p2",
      payload: { title: "Fallback", columnId: "p2-todo" },
    });
    expect(
      resolveSummaryCreateTask({
        projects,
        projectId: "missing",
        columnKey: "name:done",
        title: "Nope",
      }),
    ).toBeNull();
  });

  it("filters hidden columns and rejects creation when no visible target columns remain", () => {
    const projectWithHidden: SummaryBoardProjectDto = project("p-hid", "HiddenMix", true, [
      {
        id: "col-hidden-flag",
        name: "Secret",
        color: null,
        position: 0,
        isDoneColumn: false,
        hidden: true,
      },
      {
        id: "col-hidden-summary",
        name: "Review",
        color: null,
        position: 1,
        isDoneColumn: false,
        hidden: false,
      },
      {
        id: "col-visible",
        name: "To Do",
        color: null,
        position: 2,
        isDoneColumn: false,
        hidden: false,
      },
    ]);
    const hidden = new Set(["name:review"]);
    const visibleIds = filterVisibleSummaryColumns(projectWithHidden.columns, hidden).map(
      (column) => column.id,
    );
    expect(visibleIds).toEqual(["col-visible"]);
    expect(
      resolveSummaryCreateTask({
        projects: [projectWithHidden],
        projectId: "p-hid",
        columnKey: "name:review",
        title: "Fallback visible",
        hiddenKeys: hidden,
      }),
    ).toEqual({
      projectId: "p-hid",
      payload: { title: "Fallback visible", columnId: "col-visible" },
    });
    expect(
      resolveSummaryCreateTask({
        projects: [projectWithHidden],
        projectId: "p-hid",
        columnKey: "name:to do",
        title: "Blocked",
        hiddenKeys: new Set(["name:review", "name:to do"]),
      }),
    ).toBeNull();
  });

  it("resolves move requests only when the target column exists in the task project", () => {
    expect(resolveSummaryMoveRequest(projects, task, "name:done")).toEqual({
      taskId: "t1",
      groupBy: "status",
      columnId: "p1-done",
    });
    expect(resolveSummaryMoveRequest(projects, task, "name:in progress")).toBeNull();
    expect(resolveSummaryMoveRequest(projects, task, "none")).toBeNull();
    expect(
      resolveSummaryMoveRequest(projects, { ...task, projectId: "missing" }, "name:done"),
    ).toBeNull();
  });

  it("builds permission maps and project option/card metadata", () => {
    expect(Object.keys(summaryBoardPermissionsByProject(projects))).toEqual(["p1", "p2"]);
    expect(summaryBoardProjectOptions(projects)).toEqual([
      { id: "p1", name: "Alpha", color: "#111111" },
    ]);
    expect(summaryBoardProjectOptions([projects[1]!])).toEqual([]);
    expect(
      summaryBoardProjectOptions([
        project("p4", "Янтарь", true, []),
        project("p3", "Астра", true, []),
        projects[1]!,
      ]).map((item) => item.id),
    ).toEqual(["p3", "p4"]);
    expect(summaryBoardCardProjects(projects)).toEqual([
      { id: "p1", name: "Alpha", color: "#111111" },
      { id: "p2", name: "Beta", color: null },
    ]);
    expect(
      summaryBoardCardProjects(
        [
          project("p1", "Shared", true, []),
          {
            ...project("p3", "Shared", true, []),
            permissions: { ...permissions("p3", true), workspaceId: "ws-2" },
          },
          project("p2", "Unique", true, []),
        ],
        [
          { id: "ws-1", name: "First", kind: "team" },
          { id: "ws-2", name: "Second", kind: "team" },
        ],
      ).map(({ id, name }) => ({ id, name })),
    ).toEqual([
      { id: "p1", name: "Shared — First" },
      { id: "p3", name: "Shared — Second" },
      { id: "p2", name: "Unique" },
    ]);
    expect(summaryBoardProjectName(projects, "p2")).toBe("Beta");
    expect(summaryBoardProjectName(projects, "missing")).toBe("Недоступный проект");
  });

  it("derives create permission from edit_tasks rather than project count", () => {
    expect(summaryBoardCanCreateTasks(projects)).toBe(true);
    expect(summaryBoardCanCreateTasks([projects[1]!])).toBe(false);
    expect(summaryBoardCanCreateTasks([])).toBe(false);
  });

  it("distinguishes and resolves same-named projects in different workspaces", () => {
    const sameNamedProjects = [
      project("p1", "Shared", true, []),
      {
        ...project("p3", "Shared", true, []),
        permissions: { ...permissions("p3", true), workspaceId: "ws-2" },
      },
    ];
    const options = summaryBoardProjectOptions(sameNamedProjects, [
      { id: "ws-1", name: "First", kind: "team" },
      { id: "ws-2", name: "Second", kind: "team" },
    ]);
    expect(options.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "p1", name: "Shared — First" },
      { id: "p3", name: "Shared — Second" },
    ]);
    expect(resolveSummaryTargetProject(sameNamedProjects, options[1]!.id)).toEqual({
      ok: true,
      project: sameNamedProjects[1],
    });
  });

  it("ignores archived projects in summary selectors and create/move resolution", () => {
    const archived: SummaryBoardProjectDto = {
      ...project("p3", "Archive", true, [
        {
          id: "p3-todo",
          name: "To do",
          color: null,
          position: 0,
          isDoneColumn: false,
          hidden: false,
        },
      ]),
      archivedAt: "2026-12-02T00:00:00.000Z",
    };
    const all = [...projects, archived];
    expect(Object.keys(summaryBoardPermissionsByProject(all))).toEqual(["p1", "p2"]);
    expect(summaryBoardProjectOptions(all).map((item) => item.id)).toEqual(["p1"]);
    expect(summaryBoardCardProjects(all).map((item) => item.id)).toEqual(["p1", "p2"]);
    expect(
      resolveSummaryCreateTask({
        projects: all,
        projectId: "p3",
        columnKey: "name:todo",
        title: "Blocked",
      }),
    ).toBeNull();
    expect(
      resolveSummaryMoveRequest(
        all,
        { ...task, projectId: "p3", columnId: "p3-todo" },
        "name:todo",
      ),
    ).toBeNull();
  });

  it("merges project field settings for the summary filter menu", () => {
    const makeSetting = (
      projectId: string,
      fieldId: string,
      overrides: Partial<ProjectFieldSettingDto> = {},
    ): ProjectFieldSettingDto => ({
      projectId,
      workspaceId: "ws-1",
      fieldId,
      field: {
        id: fieldId,
        workspaceId: "ws-1",
        name: fieldId === "f1" ? "Срочно" : "Идея",
        type: "checkbox",
        options: [],
        color: null,
        icon: null,
        createdBy: "user-1",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
        archivedAt: null,
      },
      position: fieldId === "f1" ? 0 : 1,
      visible: true,
      label: null,
      color: null,
      icon: null,
      required: false,
      showOnCard: true,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      ...overrides,
    });
    const merged = summaryBoardFieldSettings({
      p1: [makeSetting("p1", "f1", { label: "Срочно", showOnCard: false })],
      p2: [
        makeSetting("p2", "f1", { visible: false, color: "#ef4444" }),
        makeSetting("p2", "f2", { icon: "💡" }),
      ],
    });
    expect(merged.map((setting) => setting.fieldId)).toEqual(["f1", "f2"]);
    expect(merged[0]).toMatchObject({
      visible: true,
      showOnCard: true,
      label: "Срочно",
      color: "#ef4444",
    });
    expect(merged[1]).toMatchObject({ icon: "💡" });
    expect(summaryBoardFieldSettings({ p1: undefined })).toEqual([]);
  });
});

describe("summary selection helpers", () => {
  const workspaces = [
    { id: "w1", kind: "team" as const },
    { id: "w2", kind: "team" as const },
    { id: "personal", kind: "personal" as const },
  ];
  const activeByWorkspace = {
    w1: ["p1", "p2"],
    w2: ["p3"],
    personal: [],
  };

  it("parses and serializes selection stored per user", () => {
    expect(summarySelectionStorageKey("u1")).toBe("kanset.summarySelection.u1");
    const selection = { workspaceIds: ["w1", "w2"], projectSelection: ["p1"] as string[] };
    expect(parseSummarySelection(serializeSummarySelection(selection))).toEqual(selection);
    expect(
      parseSummarySelection(JSON.stringify({ workspaceIds: ["w1"], projectSelection: "all" })),
    ).toEqual({
      workspaceIds: ["w1"],
      projectSelection: "all",
    });
    expect(parseSummarySelection("broken")).toBeNull();
    expect(parseSummarySelection(JSON.stringify({ workspaceIds: "w1" }))).toBeNull();
  });

  it("defaults to the current workspace with all active projects and drops unavailable entries", () => {
    expect(
      normalizeSummarySelection({
        stored: null,
        currentWorkspaceId: "w1",
        workspaces,
        activeProjectIdsByWorkspace: activeByWorkspace,
      }),
    ).toEqual({ workspaceIds: ["w1"], projectSelection: "all" });

    expect(
      normalizeSummarySelection({
        stored: null,
        currentWorkspaceId: "personal",
        workspaces,
        activeProjectIdsByWorkspace: activeByWorkspace,
      }),
    ).toEqual({ workspaceIds: ["w1"], projectSelection: "all" });

    expect(
      normalizeSummarySelection({
        stored: null,
        currentWorkspaceId: "personal",
        workspaces,
        activeProjectIdsByWorkspace: { ...activeByWorkspace, personal: ["pp-1"] },
      }),
    ).toEqual({ workspaceIds: ["personal"], projectSelection: "all" });

    expect(
      normalizeSummarySelection({
        stored: {
          workspaceIds: ["gone", "w2"],
          projectSelection: ["p1", "p2", "p3", "gone"],
        },
        currentWorkspaceId: "w1",
        workspaces,
        activeProjectIdsByWorkspace: activeByWorkspace,
      }),
    ).toEqual({ workspaceIds: ["w2"], projectSelection: ["p3"] });

    expect(
      normalizeSummarySelection({
        stored: { workspaceIds: ["w1"], projectSelection: ["p1"] },
        currentWorkspaceId: "w1",
        workspaces: [{ id: "w2", kind: "team" }],
        activeProjectIdsByWorkspace: { w2: ["p3"] },
      }),
    ).toEqual({ workspaceIds: ["w2"], projectSelection: [] });

    expect(
      normalizeSummarySelection({
        stored: { workspaceIds: ["w1"], projectSelection: "all" },
        currentWorkspaceId: "w1",
        workspaces: [{ id: "w2", kind: "team" }],
        activeProjectIdsByWorkspace: { w2: ["p3"] },
      }),
    ).toEqual({ workspaceIds: ["w2"], projectSelection: "all" });

    expect(
      normalizeSummarySelection({
        stored: { workspaceIds: ["w1"], projectSelection: ["p1"] },
        currentWorkspaceId: null,
        workspaces: [],
        activeProjectIdsByWorkspace: {},
      }),
    ).toEqual({ workspaceIds: [], projectSelection: [] });
  });

  it("resolves project ids, toggles workspace and project selection and keeps last workspace", () => {
    const selection = { workspaceIds: ["w1"], projectSelection: "all" as const };
    expect(resolveSummaryProjectIds(selection, activeByWorkspace)).toEqual(["p1", "p2"]);

    const withSecond = toggleSummaryWorkspace(selection, "w2", activeByWorkspace);
    expect(withSecond).toEqual({ workspaceIds: ["w1", "w2"], projectSelection: "all" });
    expect(resolveSummaryProjectIds(withSecond, activeByWorkspace)).toEqual(["p1", "p2", "p3"]);

    expect(
      toggleSummaryWorkspace(
        { workspaceIds: ["w1"], projectSelection: "all" },
        "w1",
        activeByWorkspace,
      ),
    ).toEqual({
      workspaceIds: ["w1"],
      projectSelection: "all",
    });

    const withoutP2 = toggleSummaryProject(withSecond, "p2", activeByWorkspace);
    expect(withoutP2).toEqual({
      workspaceIds: ["w1", "w2"],
      projectSelection: ["p1", "p3"],
    });
    expect(toggleSummaryProject(withoutP2, "p2", activeByWorkspace)).toEqual({
      workspaceIds: ["w1", "w2"],
      projectSelection: ["p1", "p2", "p3"],
    });

    const explicit = toggleSummaryWorkspace(
      { workspaceIds: ["w1"], projectSelection: ["p1"] },
      "w2",
      activeByWorkspace,
    );
    expect(explicit).toEqual({
      workspaceIds: ["w1", "w2"],
      projectSelection: ["p1", "p3"],
    });
    expect(selectAllSummaryProjects(explicit).projectSelection).toBe("all");
  });

  it("merges boards from several workspaces and filters selected projects", () => {
    const makeBoard = (
      workspaceId: string,
      projectList: SummaryBoardProjectDto[],
      taskList: TaskDto[],
    ): WorkspaceSummaryBoardDto => ({
      workspaceId,
      columns: buildSummaryBoardColumns({ projects: projectList, tasks: taskList }),
      projects: projectList,
      tags: [
        {
          id: `${workspaceId}-tag`,
          workspaceId,
          name: `Tag ${workspaceId}`,
          color: null,
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      fieldSettingsByProject: {},
      fieldValuesByTask: {},
    });
    const p1 = project("p1", "Alpha", true, [
      {
        id: "p1-todo",
        name: "To Do",
        color: null,
        position: 0,
        isDoneColumn: false,
        hidden: false,
      },
    ]);
    const p2 = project("p2", "Beta", true, [
      { id: "p2-done", name: "Done", color: null, position: 0, isDoneColumn: true, hidden: false },
    ]);
    const p3 = project("p3", "Gamma", false, [
      {
        id: "p3-todo",
        name: "To Do",
        color: null,
        position: 0,
        isDoneColumn: false,
        hidden: false,
      },
    ]);
    const boards = [
      makeBoard(
        "w1",
        [p1, p2],
        [
          { ...task, id: "t1", projectId: "p1", columnId: "p1-todo" },
          { ...task, id: "t2", projectId: "p2", columnId: "p2-done" },
        ],
      ),
      makeBoard("w2", [p3], [{ ...task, id: "t3", projectId: "p3", columnId: "p3-todo" }]),
    ];

    const merged = mergeSummaryBoards(boards);
    expect(merged.projects.map((item) => item.id)).toEqual(["p1", "p2", "p3"]);
    expect(merged.columns.map((column) => column.title)).toEqual(["To Do", "Done"]);
    expect(merged.columns.map((column) => column.tasks.map((item) => item.id))).toEqual([
      ["t1", "t3"],
      ["t2"],
    ]);
    expect(merged.tags.map((tag) => tag.id)).toEqual(["w1-tag", "w2-tag"]);

    const filtered = mergeSummaryBoards(boards, { selectedProjectIds: new Set(["p1"]) });
    expect(filtered.projects.map((item) => item.id)).toEqual(["p1"]);
    expect(filtered.columns.flatMap((column) => column.tasks).map((item) => item.id)).toEqual([
      "t1",
    ]);
    expect(filtered.columns.map((column) => column.title)).toEqual(["To Do"]);
  });

  it("persists summary column collapse, hide, and order state", () => {
    expect(summaryColumnsStorageKey("u1", ["w2", "w1"])).toBe("kanset.summaryColumns.u1.w1,w2");
    const collapsed = setSummaryColumnCollapsed(emptySummaryColumnPrefs(), "name:todo", true);
    expect(collapsed.collapsed).toEqual(["name:todo"]);
    const hidden = setSummaryColumnHidden(collapsed, "name:todo", true);
    expect(hidden).toEqual({ collapsed: [], hidden: ["name:todo"], shown: [], order: [] });
    expect(setSummaryColumnCollapsed(hidden, "name:done", true)).toEqual({
      collapsed: ["name:done"],
      hidden: ["name:todo"],
      shown: [],
      order: [],
    });
    expect(showAllSummaryColumns(hidden)).toEqual({
      collapsed: [],
      hidden: [],
      shown: [],
      order: [],
    });
    expect(parseSummaryColumnPrefs(serializeSummaryColumnPrefs(hidden))).toEqual(hidden);
    expect(parseSummaryColumnPrefs('{"collapsed":["a"],"hidden":["b"]}')).toEqual({
      collapsed: ["a"],
      hidden: ["b"],
      shown: [],
      order: [],
    });
    expect(parseSummaryColumnPrefs("bad")).toEqual({
      collapsed: [],
      hidden: [],
      shown: [],
      order: [],
    });
    const shown = setSummaryColumnHidden(hidden, "name:todo", false);
    expect(shown.shown).toEqual(["name:todo"]);
    expect(parseSummaryColumnPrefs(serializeSummaryColumnPrefs(shown))).toEqual(shown);
  });

  it("automatically hides only empty unique columns and respects manual choices", () => {
    const columns = [
      { key: "unique", sourceProjectIds: ["p1"], tasks: [] },
      { key: "active", sourceProjectIds: ["p1"], tasks: [{ archivedAt: null }] },
      { key: "shared", sourceProjectIds: ["p1", "p2"], tasks: [] },
      { key: "archived", sourceProjectIds: ["p2"], tasks: [{ archivedAt: "2026-01-01" }] },
    ];
    const prefs = emptySummaryColumnPrefs();
    expect([...hiddenSummaryColumnKeys(columns, 2, prefs)]).toEqual(["unique", "archived"]);
    expect([...hiddenSummaryColumnKeys(columns, 2, prefs, "archived")]).toEqual([
      "unique",
      "active",
    ]);
    expect([...hiddenSummaryColumnKeys(columns, 2, prefs, "all")]).toEqual(["unique"]);
    const manuallyHidden = setSummaryColumnHidden(prefs, "archived", true);
    expect([...hiddenSummaryColumnKeys(columns, 2, manuallyHidden, "all")]).toEqual([
      "archived",
      "unique",
    ]);
    expect([...hiddenSummaryColumnKeys(columns, 1, prefs)]).toEqual([]);
    const shown = setSummaryColumnHidden(prefs, "unique", false);
    const hidden = setSummaryColumnHidden(shown, "shared", true);
    expect([...hiddenSummaryColumnKeys(columns, 2, hidden)]).toEqual(["shared", "archived"]);
    const stale = setSummaryColumnHidden(prefs, "old-name", true);
    expect([...hiddenSummaryColumnKeys(columns, 1, stale)]).toEqual([]);
    const staleShown = {
      collapsed: ["old-name"],
      hidden: ["old-name"],
      shown: ["old-name"],
      order: ["old-name", "shared"],
    };
    const activeKeys = new Set(columns.map((column) => column.key));
    expect(pruneSummaryColumnPrefs(staleShown, activeKeys)).toEqual({
      collapsed: [],
      hidden: [],
      shown: [],
      order: ["shared"],
    });
    expect([...hiddenSummaryColumnKeys(columns, 2, staleShown)]).toEqual(["unique", "archived"]);
  });

  it("orders, steps, and drag-reorders summary columns without mutating source projects", () => {
    const columns = [
      { key: "name:todo", title: "To Do" },
      { key: "name:review", title: "Review" },
      { key: "name:progress", title: "In Progress" },
      { key: "name:done", title: "Done" },
    ];
    const withHidden = setSummaryColumnHidden(emptySummaryColumnPrefs(), "name:review", true);

    expect(canMoveSummaryColumn(columns, withHidden, "name:todo", "left")).toBe(false);
    expect(canMoveSummaryColumn(columns, withHidden, "name:todo", "right")).toBe(true);
    expect(canMoveSummaryColumn(columns, withHidden, "name:done", "right")).toBe(false);
    expect(canMoveSummaryColumn(columns, withHidden, "name:review", "left")).toBe(false);

    const moved = moveSummaryColumn(columns, withHidden, "name:todo", "right");
    expect(moved).not.toBeNull();
    expect(moved?.order).toEqual(["name:progress", "name:review", "name:todo", "name:done"]);
    const orderedKeys = orderSummaryBoardColumns(columns, moved!.order).map((col) => col.key);
    expect(orderedKeys).toEqual(["name:progress", "name:review", "name:todo", "name:done"]);

    const dragged = reorderSummaryColumnByTarget(columns, moved!, "name:done", "name:progress");
    expect(dragged?.order).toEqual(["name:done", "name:review", "name:progress", "name:todo"]);
    expect(reorderSummaryColumnByTarget(columns, dragged!, "name:done", "name:done")).toBeNull();
    const roundTripped = parseSummaryColumnPrefs(serializeSummaryColumnPrefs(dragged!));
    expect(roundTripped.order).toEqual(["name:done", "name:review", "name:progress", "name:todo"]);
  });

  it("resolves target summary project with fallback to first editable project", () => {
    expect(resolveSummaryTargetProject(projects, "p1")).toEqual({
      ok: true,
      project: projects[0],
    });
    expect(resolveSummaryTargetProject(projects, undefined)).toEqual({
      ok: true,
      project: projects[0],
    });
    expect(resolveSummaryTargetProject([projects[1]!], undefined)).toEqual({
      ok: false,
      message: "Проект недоступен для создания задачи.",
    });
    expect(resolveSummaryTargetProject(projects, "p2")).toEqual({
      ok: false,
      message: "Недостаточно прав для создания задачи в проекте «Beta».",
    });
  });
});
