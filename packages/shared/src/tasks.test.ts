import { describe, expect, it } from "vitest";
import {
  TASK_TITLE_MAX_LENGTH,
  validateParent,
  validateTaskTitle,
  type Checklist,
  type ChecklistItem,
  type Task,
} from "./tasks";

describe("task domain types", () => {
  it("models a task consistent with the data model", () => {
    const task: Task = {
      id: "task-1",
      projectId: "project-1",
      humanId: "KAN-42",
      title: "Write spec",
      description: "",
      status: "column-todo",
      priority: "medium",
      dueDate: "2026-12-26",
      dueTime: null,
      completedAt: null,
      archivedAt: null,
      createdBy: "user-1",
      assignees: ["user-2"],
      responsible: "user-2",
      parentId: null,
      position: 0,
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
    };
    expect(task.humanId).toBe("KAN-42");
  });

  it("models checklists and checklist items", () => {
    const checklist: Checklist = {
      id: "checklist-1",
      taskId: "task-1",
      title: "Steps",
      position: 0,
    };
    const item: ChecklistItem = {
      id: "item-1",
      checklistId: checklist.id,
      taskId: checklist.taskId,
      title: "First step",
      done: false,
      position: 0,
    };
    expect(checklist.taskId).toBe(item.taskId);
  });
});

describe("validateTaskTitle", () => {
  it("accepts and trims a non-empty title", () => {
    expect(validateTaskTitle("  Write spec  ")).toEqual({ ok: true, value: "Write spec" });
  });

  it("rejects an empty or whitespace-only title", () => {
    expect(validateTaskTitle("")).toEqual({ ok: false, error: "title_required" });
    expect(validateTaskTitle("   ")).toEqual({ ok: false, error: "title_required" });
  });

  it("accepts a title at the maximum length", () => {
    const title = "a".repeat(TASK_TITLE_MAX_LENGTH);
    expect(validateTaskTitle(title)).toEqual({ ok: true, value: title });
  });

  it("rejects a title over the maximum length", () => {
    const title = "a".repeat(TASK_TITLE_MAX_LENGTH + 1);
    expect(validateTaskTitle(title)).toEqual({ ok: false, error: "title_too_long" });
  });
});

describe("validateParent", () => {
  const noParents = () => null;

  it("accepts a task without a parent", () => {
    const result = validateParent({ taskId: "task-1", parentId: null, getParentId: noParents });
    expect(result).toEqual({ ok: true });
  });

  it("accepts a valid parent chain", () => {
    const parents: Record<string, string | null> = {
      "task-2": "task-3",
      "task-3": null,
    };
    const result = validateParent({
      taskId: "task-1",
      parentId: "task-2",
      getParentId: (id) => parents[id],
    });
    expect(result).toEqual({ ok: true });
  });

  it("rejects a task being its own parent", () => {
    const result = validateParent({
      taskId: "task-1",
      parentId: "task-1",
      getParentId: noParents,
    });
    expect(result).toEqual({ ok: false, error: "self_parent" });
  });

  it("rejects a direct parent cycle", () => {
    const parents: Record<string, string | null> = {
      "task-2": "task-1",
    };
    const result = validateParent({
      taskId: "task-1",
      parentId: "task-2",
      getParentId: (id) => parents[id],
    });
    expect(result).toEqual({ ok: false, error: "parent_cycle" });
  });

  it("rejects an indirect parent cycle", () => {
    const parents: Record<string, string | null> = {
      "task-2": "task-3",
      "task-3": "task-4",
      "task-4": "task-1",
    };
    const result = validateParent({
      taskId: "task-1",
      parentId: "task-2",
      getParentId: (id) => parents[id],
    });
    expect(result).toEqual({ ok: false, error: "parent_cycle" });
  });

  it("terminates when existing tasks already form a cycle", () => {
    const parents: Record<string, string | null> = {
      "task-2": "task-3",
      "task-3": "task-2",
    };
    const result = validateParent({
      taskId: "task-1",
      parentId: "task-2",
      getParentId: (id) => parents[id],
    });
    expect(result).toEqual({ ok: false, error: "parent_cycle" });
  });
});
