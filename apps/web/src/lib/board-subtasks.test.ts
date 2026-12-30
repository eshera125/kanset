import { describe, expect, it } from "vitest";
import { makeGroup, task } from "../components/board-fixtures";
import { buildBoardTaskHierarchy } from "./board-subtasks";

describe("buildBoardTaskHierarchy", () => {
  it("nests direct children across columns and computes completion progress", () => {
    const parent = { ...task, id: "p-1", humanId: "P-1", title: "Parent" };
    const c1 = {
      ...task,
      id: "c-1",
      humanId: "P-2",
      parentId: "p-1",
      position: 1,
      completedAt: null,
    };
    const c2 = {
      ...task,
      id: "c-2",
      humanId: "P-3",
      parentId: "p-1",
      columnId: "col-done",
      status: "col-done",
      position: 0,
      completedAt: "2026-12-05T10:00:00.000Z",
    };
    const hierarchy = buildBoardTaskHierarchy([
      makeGroup({ id: "col-1", key: "col-1", tasks: [parent, c1] }),
      makeGroup({ id: "col-done", key: "col-done", isDone: true, tasks: [c2] }),
    ]);

    expect([...hierarchy.nestedTaskIds].sort()).toEqual(["c-1", "c-2"]);
    expect(hierarchy.childrenByParentId.get("p-1")?.map((item) => item.id)).toEqual(["c-2", "c-1"]);
    expect(hierarchy.progressByTaskId.get("p-1")).toEqual({ completed: 1, total: 2 });
  });

  it("keeps subtasks top-level when their parent is missing or filtered out", () => {
    const orphan = { ...task, id: "c-orphan", parentId: "missing-parent" };
    const hierarchy = buildBoardTaskHierarchy([makeGroup({ tasks: [orphan] })]);
    expect(hierarchy.nestedTaskIds.size).toBe(0);
    expect(hierarchy.childrenByParentId.size).toBe(0);
  });

  it("supports multi-level nesting and breaks parent cycles without losing tasks", () => {
    const a = { ...task, id: "a", parentId: "b" };
    const b = { ...task, id: "b", parentId: "a" };
    const c = { ...task, id: "c", parentId: "a" };
    const hierarchy = buildBoardTaskHierarchy([makeGroup({ tasks: [a, b, c] })]);

    const topLevel = ["a", "b", "c"].filter((id) => !hierarchy.nestedTaskIds.has(id));
    expect(topLevel.length).toBeGreaterThan(0);
    expect(hierarchy.nestedTaskIds.has("c")).toBe(true);
    const totalVisible =
      topLevel.length +
      [...hierarchy.childrenByParentId.values()].reduce((sum, items) => sum + items.length, 0);
    expect(totalVisible).toBe(3);
  });
});
