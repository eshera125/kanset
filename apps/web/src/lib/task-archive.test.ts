import { describe, expect, it } from "vitest";
import type { SummaryBoardProjectDto, TaskDto } from "@kanset/shared";
import {
  buildArchiveTaskParams,
  describeArchiveBatchResult,
  loadSummaryArchivePage,
  resolveSummaryArchiveSources,
  sortArchivedTasksNewestFirst,
} from "./task-archive";

const makeTask = (
  id: string,
  archivedAt: string | null,
  overrides: Partial<TaskDto> = {},
): TaskDto => ({
  id,
  projectId: "p-1",
  humanId: `P-${id}`,
  title: `Task ${id}`,
  description: "",
  status: "done",
  columnId: "col-done",
  priority: "none",
  color: null,
  pinned: false,
  coverVersion: null,
  coverUrl: null,
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt,
  createdBy: "u-1",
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
  ...overrides,
});

const permissions = (projectId: string, workspaceId = "ws-1") => {
  const flags = {
    view_project: true,
    edit_tasks: true,
    manage_board: false,
    manage_fields: false,
    manage_automations: false,
    manage_members: false,
    comment: true,
  };
  return {
    projectId,
    workspaceId,
    userId: "u-1",
    workspaceRole: "member" as const,
    workspaceAdmin: false,
    ownOnly: false,
    projectFlags: flags,
    taskFlags: { assigned: flags, unassigned: flags },
    roles: [],
  };
};

const makeProject = (
  id: string,
  columns: SummaryBoardProjectDto["columns"],
  workspaceId = "ws-1",
) =>
  ({
    id,
    name: id,
    color: null,
    icon: null,
    prefix: id.toUpperCase(),
    archivedAt: null,
    columns,
    permissions: permissions(id, workspaceId),
  }) satisfies SummaryBoardProjectDto;

describe("task archive helpers", () => {
  it("builds archived task list params with server search, sorting and pagination", () => {
    const params = buildArchiveTaskParams(
      ["col-a", "col-b"],
      { search: "  отчёт  ", limit: 25, offset: 50 },
      ["p-1", "p-2"],
    );
    expect(params.get("archived")).toBe("archived");
    expect(params.get("status")).toBe("col-a,col-b");
    expect(params.get("projectIds")).toBe("p-1,p-2");
    expect(params.get("search")).toBe("отчёт");
    expect(params.get("sort")).toBe("archivedAt:desc");
    expect(params.get("limit")).toBe("25");
    expect(params.get("offset")).toBe("50");

    const countParams = buildArchiveTaskParams(["col-a"], { search: " ", limit: 1, offset: 0 });
    expect(countParams.get("search")).toBeNull();
    expect(countParams.get("limit")).toBe("1");
  });

  it("sorts archived tasks newest first with deterministic tie-breaking", () => {
    const sorted = sortArchivedTasksNewestFirst([
      makeTask("old", "2026-12-01T10:00:00.000Z"),
      makeTask("new", "2026-12-03T10:00:00.000Z"),
      makeTask("same-b", "2026-12-01T10:00:00.000Z"),
    ]);
    expect(sorted.map((task) => task.id)).toEqual(["new", "old", "same-b"]);

    const ties = sortArchivedTasksNewestFirst([
      makeTask("pos-2", "2026-12-02T10:00:00.000Z", { position: 2 }),
      makeTask("pos-1", "2026-12-02T10:00:00.000Z", { position: 1 }),
      makeTask("created-new", "2026-12-01T10:00:00.000Z", {
        createdAt: "2026-12-01T11:00:00.000Z",
      }),
      makeTask("created-old", "2026-12-01T10:00:00.000Z", {
        createdAt: "2026-12-01T09:00:00.000Z",
      }),
    ]);
    expect(ties.map((task) => task.id)).toEqual(["pos-1", "pos-2", "created-old", "created-new"]);
  });

  it("resolves summary archive sources from server metadata or column name fallback", () => {
    const projects = [
      makeProject("p1", [
        {
          id: "p1-done",
          name: "Done",
          color: null,
          position: 0,
          isDoneColumn: true,
          hidden: false,
        },
      ]),
      makeProject("p2", [
        {
          id: "p2-done",
          name: " done ",
          color: null,
          position: 0,
          isDoneColumn: true,
          hidden: false,
        },
      ]),
    ];
    expect(
      resolveSummaryArchiveSources(projects, {
        key: "name:done",
        title: "Done",
        sourceColumns: [{ projectId: "p1", columnId: "p1-done" }],
      }),
    ).toEqual([{ projectId: "p1", columnId: "p1-done" }]);
    expect(resolveSummaryArchiveSources(projects, { key: "name:done", title: "Done" })).toEqual([
      { projectId: "p1", columnId: "p1-done" },
      { projectId: "p2", columnId: "p2-done" },
    ]);
  });

  it("keeps only done project columns as merged archive sources", () => {
    const projects = [
      makeProject("p1", [
        {
          id: "p1-todo",
          name: "Done",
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
      makeProject("p2", [
        {
          id: "p2-done",
          name: " done ",
          color: null,
          position: 0,
          isDoneColumn: true,
          hidden: false,
        },
      ]),
    ];
    expect(
      resolveSummaryArchiveSources(projects, {
        key: "name:done",
        title: "Done",
        sourceColumns: [
          { projectId: "p1", columnId: "p1-todo" },
          { projectId: "p1", columnId: "p1-done" },
          { projectId: "p1", columnId: "p1-done" },
          { projectId: "p2", columnId: "p2-missing" },
          { projectId: "p3", columnId: "p3-done" },
        ],
      }),
    ).toEqual([{ projectId: "p1", columnId: "p1-done" }]);
    expect(resolveSummaryArchiveSources(projects, { key: "name:done", title: "Done" })).toEqual([
      { projectId: "p1", columnId: "p1-done" },
      { projectId: "p2", columnId: "p2-done" },
    ]);
  });

  it("loads merged summary archive pages across projects and workspaces", async () => {
    const doneColumn = (id: string) => ({
      id,
      name: "Done",
      color: null,
      position: 0,
      isDoneColumn: true,
      hidden: false,
    });
    const projects = [
      makeProject("p1", [doneColumn("p1-done")]),
      makeProject("p2", [doneColumn("p2-done")]),
      makeProject("p3", [doneColumn("p3-done")], "ws-2"),
    ];
    const sources = [
      { projectId: "p1", columnId: "p1-done" },
      { projectId: "p2", columnId: "p2-done" },
      { projectId: "p3", columnId: "p3-done" },
    ];
    const allTasks = [
      makeTask("p1-new", "2026-12-04T10:00:00.000Z", {
        projectId: "p1",
        columnId: "p1-done",
        title: "Отчёт",
      }),
      makeTask("p2-old", "2026-12-01T10:00:00.000Z", { projectId: "p2", columnId: "p2-done" }),
      makeTask("p3-new", "2026-12-05T10:00:00.000Z", { projectId: "p3", columnId: "p3-done" }),
      makeTask("p1-old", "2026-12-02T10:00:00.000Z", { projectId: "p1", columnId: "p1-done" }),
    ];
    const calls: { workspaceId: string; params: URLSearchParams }[] = [];
    const fetchPage = async (workspaceId: string, params: URLSearchParams) => {
      calls.push({ workspaceId, params });
      const requestedProjects = (params.get("projectIds") ?? "").split(",");
      const requestedColumns = (params.get("status") ?? "").split(",");
      const needle = (params.get("search") ?? "").toLowerCase();
      const limit = Number(params.get("limit"));
      const offset = Number(params.get("offset"));
      const matches = sortArchivedTasksNewestFirst(
        allTasks.filter(
          (task) =>
            requestedProjects.includes(task.projectId) &&
            requestedColumns.includes(task.columnId) &&
            (needle.length === 0 || task.title.toLowerCase().includes(needle)),
        ),
      );
      return { tasks: matches.slice(offset, offset + limit), total: matches.length };
    };

    const first = await loadSummaryArchivePage(
      projects,
      sources,
      { search: "", limit: 2, offset: 0 },
      fetchPage,
    );
    expect(first.total).toBe(4);
    expect(first.tasks.map((task) => task.id)).toEqual(["p3-new", "p1-new"]);
    const firstWorkspaceCall = calls.find((call) => call.workspaceId === "ws-1");
    const secondWorkspaceCall = calls.find((call) => call.workspaceId === "ws-2");
    expect(firstWorkspaceCall?.params.get("status")).toBe("p1-done,p2-done");
    expect(firstWorkspaceCall?.params.get("projectIds")).toBe("p1,p2");
    expect(secondWorkspaceCall?.params.get("status")).toBe("p3-done");
    expect(secondWorkspaceCall?.params.get("projectIds")).toBe("p3");

    const second = await loadSummaryArchivePage(
      projects,
      sources,
      { search: "", limit: 2, offset: 2 },
      fetchPage,
    );
    expect(second.tasks.map((task) => task.id)).toEqual(["p1-old", "p2-old"]);

    const searched = await loadSummaryArchivePage(
      projects,
      sources,
      { search: "отчёт", limit: 25, offset: 0 },
      fetchPage,
    );
    expect(searched.total).toBe(1);
    expect(searched.tasks.map((task) => task.id)).toEqual(["p1-new"]);
  });

  it("describes full and partial archive batch results", () => {
    expect(
      describeArchiveBatchResult({
        archivedIds: ["a", "b"],
        archivedCount: 2,
        archivedAt: "2026-12-30T10:00:00.000Z",
        failures: [],
      }),
    ).toEqual({ kind: "success", message: "Задач перемещено в архив: 2." });

    const partial = describeArchiveBatchResult(
      {
        archivedIds: ["a"],
        archivedCount: 1,
        archivedAt: "2026-12-30T10:00:00.000Z",
        failures: [{ taskId: "b", code: "forbidden" }],
      },
      2,
    );
    expect(partial?.kind).toBe("error");
    expect(partial?.message).toContain("В архив отправлено: 1");
    expect(partial?.message).toContain("не удалось: 1 из 2");
    expect(partial?.message).toContain("Недостаточно прав");

    const failed = describeArchiveBatchResult(
      {
        archivedIds: [],
        archivedCount: 0,
        archivedAt: null,
        failures: [{ taskId: "b", code: "forbidden" }],
      },
      1,
    );
    expect(failed?.kind).toBe("error");
    expect(failed?.message).toContain("Не удалось архивировать выполненные задачи");
  });
});
