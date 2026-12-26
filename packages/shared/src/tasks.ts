import type { TaskPriority } from "./index";

export interface Task {
  id: string;
  projectId: string;
  humanId: string;
  title: string;
  description: string;
  status: string;
  priority: TaskPriority;
  dueDate: string | null;
  dueTime: string | null;
  completedAt: string | null;
  archivedAt: string | null;
  createdBy: string;
  assignees: string[];
  responsible: string | null;
  parentId: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Checklist {
  id: string;
  taskId: string;
  title: string;
  position: number;
}

export interface ChecklistItem {
  id: string;
  checklistId: string;
  taskId: string;
  title: string;
  done: boolean;
  position: number;
}

export const TASK_TITLE_MAX_LENGTH = 200;

export type TaskTitleError = "title_required" | "title_too_long";

export type TaskTitleValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: TaskTitleError };

export function validateTaskTitle(title: string): TaskTitleValidationResult {
  const value = title.trim();
  if (value.length === 0) {
    return { ok: false, error: "title_required" };
  }
  if (value.length > TASK_TITLE_MAX_LENGTH) {
    return { ok: false, error: "title_too_long" };
  }
  return { ok: true, value };
}

export interface ParentValidationInput {
  taskId: string;
  parentId: string | null;
  getParentId: (taskId: string) => string | null | undefined;
}

export type ParentValidationError = "self_parent" | "parent_cycle";

export type ParentValidationResult = { ok: true } | { ok: false; error: ParentValidationError };

export function validateParent({
  taskId,
  parentId,
  getParentId,
}: ParentValidationInput): ParentValidationResult {
  if (parentId === null) {
    return { ok: true };
  }
  if (parentId === taskId) {
    return { ok: false, error: "self_parent" };
  }

  const visited = new Set<string>();
  let current: string | null | undefined = parentId;
  while (current !== null && current !== undefined) {
    if (current === taskId) {
      return { ok: false, error: "parent_cycle" };
    }
    if (visited.has(current)) {
      return { ok: false, error: "parent_cycle" };
    }
    visited.add(current);
    current = getParentId(current);
  }

  return { ok: true };
}
