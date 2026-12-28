import { describe, expect, it } from "vitest";
import type { ProjectPermissionsDto, SummaryBoardProjectDto, TaskDto } from "@kanset/shared";
import {
  resolveSummaryCreateTask,
  resolveSummaryMoveRequest,
  summaryBoardCardProjects,
  summaryBoardPermissionsByProject,
  summaryBoardProjectName,
  summaryBoardProjectOptions,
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
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "user-1",
  assignees: [],
  responsible: null,
  parentId: null,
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
      { id: "p2", name: "Beta", color: null },
    ]);
    expect(summaryBoardCardProjects(projects)).toEqual([
      { id: "p1", name: "Alpha", color: "#111111" },
      { id: "p2", name: "Beta", color: null },
    ]);
    expect(summaryBoardProjectName(projects, "p2")).toBe("Beta");
    expect(summaryBoardProjectName(projects, "missing")).toBe("Недоступный проект");
  });
});
