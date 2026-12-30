import { describe, expect, it } from "vitest";
import {
  makeProjectPermissionFlags,
  type ProjectPermissionsDto,
  type TaskDto,
} from "@kanset/shared";
import { makeGroup, task } from "../components/board-fixtures";
import { resolveBulkSelectionCapabilities, runBulkTaskBatch } from "./board-selection";

const memberFlags = makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]);
const readerFlags = makeProjectPermissionFlags(["view_project"]);
const managerFlags = makeProjectPermissionFlags([
  "view_project",
  "edit_tasks",
  "manage_board",
  "comment",
]);

const makePermissions = (
  projectId: string,
  flags: ReturnType<typeof makeProjectPermissionFlags>,
): ProjectPermissionsDto => ({
  workspaceId: "ws-1",
  projectId,
  userId: "u-1",
  workspaceRole: "member",
  workspaceAdmin: false,
  ownOnly: false,
  projectFlags: flags,
  taskFlags: { assigned: flags, unassigned: flags },
  roles: [],
});

describe("board multi-selection helpers", () => {
  it("disables edit actions when selection includes a read-only project task", () => {
    const editable: TaskDto = { ...task, id: "t-1", projectId: "p-1", columnId: "col-1" };
    const readonlyTask: TaskDto = { ...task, id: "t-2", projectId: "p-2", columnId: "col-1" };
    const g1 = makeGroup({
      id: "col-1",
      key: "col-1",
      title: "В работе",
      tasks: [editable, readonlyTask],
    });
    const g2 = makeGroup({ id: "col-2", key: "col-2", title: "Готово", isDone: true, tasks: [] });

    const capabilities = resolveBulkSelectionCapabilities({
      groups: [g1, g2],
      selectedTaskIds: new Set(["t-1", "t-2"]),
      groupBy: "status",
      permissionsByProject: {
        "p-1": makePermissions("p-1", memberFlags),
        "p-2": makePermissions("p-2", readerFlags),
      },
      columnsByProject: {
        "p-1": [{ id: "col-1" }, { id: "col-2" }],
        "p-2": [{ id: "col-1" }, { id: "col-2" }],
      },
      userId: "u-1",
      labelFor: (group) => group.title,
    });

    expect(capabilities.selectedCount).toBe(2);
    expect(capabilities.allEditable).toBe(false);
    expect(capabilities.canComplete).toBe(false);
    expect(capabilities.canArchive).toBe(false);
    expect(capabilities.canColor).toBe(false);
    expect(capabilities.canDelete).toBe(false);
    expect(capabilities.moveTargets).toEqual([]);
    expect(capabilities.editDisabledReason).toContain("без прав");
  });

  it("restricts summary bulk move targets to columns supported by all selected projects", () => {
    const t1: TaskDto = {
      ...task,
      id: "t-1",
      projectId: "p-1",
      columnId: "p1-todo",
      status: "p1-todo",
    };
    const t2: TaskDto = {
      ...task,
      id: "t-2",
      projectId: "p-2",
      columnId: "p2-todo",
      status: "p2-todo",
    };
    const gTodo = makeGroup({ id: "name:todo", key: "name:todo", title: "Todo", tasks: [t1, t2] });
    const gReview = makeGroup({
      id: "name:review",
      key: "name:review",
      title: "Review",
      tasks: [],
    });
    const gDone = makeGroup({
      id: "name:done",
      key: "name:done",
      title: "Done",
      isDone: true,
      tasks: [],
    });

    const capabilities = resolveBulkSelectionCapabilities({
      groups: [gTodo, gReview, gDone],
      selectedTaskIds: new Set(["t-1", "t-2"]),
      groupBy: "status",
      permissionsByProject: {
        "p-1": makePermissions("p-1", managerFlags),
        "p-2": makePermissions("p-2", managerFlags),
      },
      columnsByProject: {},
      userId: "u-1",
      labelFor: (group) => group.title,
      resolveMoveRequest: (item, _src, target) => {
        if (item.projectId === "p-1" && target.key === "name:review") {
          return null;
        }
        return { taskId: item.id, groupBy: "status", columnId: target.key };
      },
    });

    expect(capabilities.allEditable).toBe(true);
    expect(capabilities.allManageBoard).toBe(true);
    expect(capabilities.moveTargets.map((item) => item.key)).toEqual(["name:done"]);
  });

  it("collects succeeded and failed items with Promise.allSettled batching", async () => {
    const result = await runBulkTaskBatch(["a", "b", "c"], async (item) => {
      if (item === "b") {
        throw new Error("boom");
      }
      return item;
    });
    expect(result.succeeded).toEqual(["a", "c"]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.item).toBe("b");
  });

  it("handles empty selection, completed/archived states, and field-grouping move lock", () => {
    const doneArchived: TaskDto = {
      ...task,
      id: "t-done",
      completedAt: "2026-12-30T10:00:00.000Z",
      archivedAt: "2026-12-30T11:00:00.000Z",
    };
    const group = makeGroup({
      id: "val-1",
      key: "val-1",
      title: "Значение",
      tasks: [doneArchived],
    });
    const empty = resolveBulkSelectionCapabilities({
      groups: [group],
      selectedTaskIds: new Set(),
      groupBy: "status",
      permissionsByProject: { [task.projectId]: makePermissions(task.projectId, managerFlags) },
      columnsByProject: { [task.projectId]: [{ id: "col-1" }] },
      userId: "u-1",
      labelFor: (item) => item.title,
    });
    expect(empty.selectedCount).toBe(0);
    expect(empty.canDelete).toBe(false);

    const fieldCapabilities = resolveBulkSelectionCapabilities({
      groups: [group],
      selectedTaskIds: new Set(["t-done"]),
      groupBy: "field:stage",
      permissionsByProject: { [task.projectId]: makePermissions(task.projectId, managerFlags) },
      columnsByProject: { [task.projectId]: [{ id: "col-1" }] },
      userId: "u-1",
      labelFor: (item) => item.title,
    });
    expect(fieldCapabilities.allEditable).toBe(true);
    expect(fieldCapabilities.canComplete).toBe(false);
    expect(fieldCapabilities.canArchive).toBe(false);
    expect(fieldCapabilities.canColor).toBe(true);
    expect(fieldCapabilities.canDelete).toBe(true);
    expect(fieldCapabilities.moveTargets).toEqual([]);
    expect(fieldCapabilities.moveDisabledReason).toContain("группировке по полю");
  });
});
