import { describe, expect, it } from "vitest";
import {
  TASK_COVER_MAX_SIZE_BYTES,
  TASK_LABEL_COLOR_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  taskCoverUrl,
  validateDueDate,
  validateMirrorOf,
  validateParent,
  validateTaskColor,
  validateTaskPinned,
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
      color: null,
      pinned: false,
      coverVersion: null,
      coverUrl: null,
      dueDate: "2026-12-26",
      dueTime: null,
      completedAt: null,
      archivedAt: null,
      createdBy: "user-1",
      assignees: ["user-2"],
      responsible: "user-2",
      parentId: null,
      mirrorOfTaskId: null,
      position: 0,
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
    };
    expect(task.humanId).toBe("KAN-42");
    expect(TASK_COVER_MAX_SIZE_BYTES).toBe(5 * 1024 * 1024);
    expect(taskCoverUrl("t 1")).toBe("/api/tasks/t%201/cover");
    expect(taskCoverUrl("t1", "abc")).toBe("/api/tasks/t1/cover?v=abc");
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

describe("validateDueDate", () => {
  it("accepts empty values, valid calendar dates, and valid ISO datetimes", () => {
    expect(validateDueDate(undefined)).toEqual({ ok: true, value: null });
    expect(validateDueDate(null)).toEqual({ ok: true, value: null });
    expect(validateDueDate("   ")).toEqual({ ok: true, value: null });
    expect(validateDueDate("2026-05-02")).toEqual({ ok: true, value: "2026-05-02" });
    expect(validateDueDate("2024-02-29")).toEqual({ ok: true, value: "2024-02-29" });
    expect(validateDueDate("2026-05-02T10:00:00Z")).toEqual({
      ok: true,
      value: "2026-05-02T10:00:00Z",
    });
    expect(validateDueDate("2024-02-29T23:59:59.123+02:00")).toEqual({
      ok: true,
      value: "2024-02-29T23:59:59.123+02:00",
    });
    expect(validateDueDate("2026-05-02T10:00Z")).toEqual({
      ok: true,
      value: "2026-05-02T10:00Z",
    });
  });

  it("rejects nonexistent calendar dates and out-of-range times or offsets", () => {
    for (const invalid of [
      "2026-02-30",
      "2025-02-29",
      "2026-04-31",
      "2026-02-30T10:00:00Z",
      "2025-02-29T10:00:00Z",
      "2026-04-31T10:00:00+02:00",
      "2026-05-02T24:00:00Z",
      "2026-05-02T10:60:00Z",
      "2026-05-02T10:00:60Z",
      "2026-05-02T10:00:00+24:00",
      "2026-05-02T10:00:00+02:60",
    ]) {
      expect(validateDueDate(invalid)).toEqual({ ok: false, error: "due_date_invalid" });
    }
  });
});

describe("validateTaskColor", () => {
  it("accepts nullish, empty, and trimmed color strings up to max length", () => {
    expect(validateTaskColor(undefined)).toEqual({ ok: true, value: null });
    expect(validateTaskColor(null)).toEqual({ ok: true, value: null });
    expect(validateTaskColor("   ")).toEqual({ ok: true, value: null });
    expect(validateTaskColor("  #3e63dd  ")).toEqual({ ok: true, value: "#3e63dd" });
    const max = "a".repeat(TASK_LABEL_COLOR_MAX_LENGTH);
    expect(validateTaskColor(max)).toEqual({ ok: true, value: max });
  });

  it("rejects non-strings and strings over max length", () => {
    expect(validateTaskColor(123)).toEqual({ ok: false, error: "color_invalid" });
    expect(validateTaskColor("a".repeat(TASK_LABEL_COLOR_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "color_too_long",
    });
  });
});

describe("validateTaskPinned", () => {
  it("accepts booleans and rejects non-booleans", () => {
    expect(validateTaskPinned(true)).toEqual({ ok: true, value: true });
    expect(validateTaskPinned(false)).toEqual({ ok: true, value: false });
    expect(validateTaskPinned("true")).toEqual({ ok: false, error: "pinned_invalid" });
    expect(validateTaskPinned(1)).toEqual({ ok: false, error: "pinned_invalid" });
    expect(validateTaskPinned(null)).toEqual({ ok: false, error: "pinned_invalid" });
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

describe("validateMirrorOf", () => {
  it("accepts null and a root original reference", () => {
    expect(
      validateMirrorOf({ taskId: "m1", mirrorOfTaskId: null, getMirrorOfTaskId: () => null }),
    ).toEqual({ ok: true });
    expect(
      validateMirrorOf({ taskId: "m1", mirrorOfTaskId: "root", getMirrorOfTaskId: () => null }),
    ).toEqual({ ok: true });
  });

  it("rejects self, cycles and chains of mirrors", () => {
    expect(
      validateMirrorOf({
        taskId: "root",
        mirrorOfTaskId: "other",
        getMirrorOfTaskId: () => null,
        hasMirrors: (id) => id === "root",
      }),
    ).toEqual({ ok: false, error: "mirror_not_root" });
    expect(
      validateMirrorOf({ taskId: "m1", mirrorOfTaskId: "m1", getMirrorOfTaskId: () => null }),
    ).toEqual({ ok: false, error: "self_mirror" });
    expect(
      validateMirrorOf({
        taskId: "m1",
        mirrorOfTaskId: "m2",
        getMirrorOfTaskId: (id) => (id === "m2" ? "m1" : null),
      }),
    ).toEqual({ ok: false, error: "mirror_cycle" });
    expect(
      validateMirrorOf({
        taskId: "m1",
        mirrorOfTaskId: "m2",
        getMirrorOfTaskId: (id) => (id === "m2" ? "root" : null),
      }),
    ).toEqual({ ok: false, error: "mirror_not_root" });
  });
});
