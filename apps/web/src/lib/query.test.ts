import { describe, expect, it, vi } from "vitest";
import type { TaskDto } from "@kanset/shared";
import {
  buildBoardParams,
  buildMyTasksParams,
  buildPaginationParams,
  buildSummaryBoardParams,
  buildTaskListParams,
  defaultBoardGroupField,
  fetchAllPaginatedTasks,
} from "./query";

const makeTask = (id: string): TaskDto => ({
  id,
  projectId: "p-1",
  humanId: `PRJ-${id}`,
  title: `Task ${id}`,
  description: "",
  status: "todo",
  columnId: "col-1",
  priority: "none",
  color: null,
  pinned: false,
  coverVersion: null,
  coverUrl: null,
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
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
});

describe("query helpers", () => {
  it("builds task list params with filters, sort and pagination", () => {
    const params = buildTaskListParams(
      {
        search: "alpha",
        statusIds: ["col-1", "col-2"],
        priorities: ["high", "urgent"],
        assigneeIds: ["u-1"],
        responsibleIds: ["none"],
        tagIds: ["t-1"],
        projectIds: ["p-1"],
        archived: "all",
        dueFrom: "2026-01-01",
        dueTo: "2026-01-31",
        parentId: "task-0",
        fieldFilters: { "f-1": ["a"] },
      },
      [
        { field: "priority", direction: "desc" },
        { field: "dueDate", direction: "asc" },
      ],
      25,
      50,
    );
    expect(params.get("search")).toBe("alpha");
    expect(params.get("status")).toBe("col-1,col-2");
    expect(params.get("priority")).toBe("high,urgent");
    expect(params.get("assignee")).toBe("u-1");
    expect(params.get("responsible")).toBe("none");
    expect(params.get("tag")).toBe("t-1");
    expect(params.get("projectIds")).toBe("p-1");
    expect(params.get("archived")).toBe("all");
    expect(params.get("dueFrom")).toBe("2026-01-01");
    expect(params.get("dueTo")).toBe("2026-01-31");
    expect(params.get("parentId")).toBe("task-0");
    expect(params.get("fieldFilters")).toBe('{"f-1":["a"]}');
    expect(params.get("parent")).toBeNull();
    expect(params.get("rootOnly")).toBeNull();
    expect(params.get("sort")).toBe("priority:desc,dueDate:asc");
    expect(params.get("limit")).toBe("25");
    expect(params.get("offset")).toBe("50");
  });

  it("maps rootOnly filter to parent=root without sending rootOnly", () => {
    const params = buildTaskListParams({ rootOnly: true }, [], 25, 0);
    expect(params.get("parent")).toBe("root");
    expect(params.get("parentId")).toBeNull();
    expect(params.get("rootOnly")).toBeNull();
  });

  it("omits empty filter lists and sets workspaceId for my tasks", () => {
    const params = buildMyTasksParams(
      "ws-1",
      { statusIds: [], search: "", fieldFilters: {} },
      [],
      50,
      0,
    );
    expect(params.get("workspaceId")).toBe("ws-1");
    expect(params.get("status")).toBeNull();
    expect(params.get("search")).toBeNull();
    expect(params.get("sort")).toBeNull();
    expect(params.get("fieldFilters")).toBeNull();
    expect(params.get("limit")).toBe("50");
    expect(params.get("offset")).toBe("0");

    const globalParams = buildMyTasksParams(undefined, {}, [], 25, 0);
    expect(globalParams.get("workspaceId")).toBeNull();
  });

  it("builds summary board params from archived filter", () => {
    expect(buildSummaryBoardParams().toString()).toBe("");
    expect(buildSummaryBoardParams("active").toString()).toBe("archived=active");
    expect(buildSummaryBoardParams("archived").toString()).toBe("archived=archived");
  });

  it("builds board params and normalizes default group field", () => {
    expect(buildBoardParams("priority").toString()).toBe("groupBy=priority");
    expect(buildBoardParams("status", "archived").toString()).toBe(
      "groupBy=status&archived=archived",
    );
    expect(defaultBoardGroupField("Priority")).toBe("priority");
    expect(defaultBoardGroupField("assignees")).toBe("assignee");
    expect(defaultBoardGroupField("tags")).toBe("tag");
    expect(defaultBoardGroupField("responsible_user")).toBe("responsible");
    expect(defaultBoardGroupField("field:Field-1")).toBe("field:Field-1");
    expect(defaultBoardGroupField("unknown")).toBe("status");
  });

  it("builds pagination params and fetches all paginated task pages", async () => {
    expect(buildPaginationParams(500, 0).toString()).toBe("limit=500&offset=0");
    expect(buildPaginationParams(25, 50).toString()).toBe("limit=25&offset=50");

    const dataset = ["1", "2", "3", "4", "5"].map(makeTask);
    const fetchPage = vi.fn(async (limit: number, offset: number) => ({
      tasks: dataset.slice(offset, offset + limit),
      total: dataset.length,
    }));

    const loaded = await fetchAllPaginatedTasks(fetchPage, 2);
    expect(loaded.map((task) => task.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(fetchPage.mock.calls).toEqual([
      [2, 0],
      [2, 2],
      [2, 4],
    ]);
  });

  it("deduplicates overlapping pages and stops on empty page", async () => {
    const pages = [
      { tasks: [makeTask("1"), makeTask("2")], total: 5 },
      { tasks: [makeTask("2"), makeTask("3")], total: 5 },
      { tasks: [], total: 5 },
    ];
    let index = 0;
    const loaded = await fetchAllPaginatedTasks(
      async () => pages[index++] ?? { tasks: [], total: 5 },
      2,
    );
    expect(loaded.map((task) => task.id)).toEqual(["1", "2", "3"]);

    const empty = await fetchAllPaginatedTasks(async () => ({ tasks: [], total: 0 }), 2);
    expect(empty).toEqual([]);
  });
});
