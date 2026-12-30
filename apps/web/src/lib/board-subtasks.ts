import type { BoardGroupDto, TaskDto } from "@kanset/shared";

export interface SubtaskProgress {
  readonly completed: number;
  readonly total: number;
}

export interface BoardTaskHierarchy {
  readonly nestedTaskIds: ReadonlySet<string>;
  readonly childrenByParentId: ReadonlyMap<string, readonly TaskDto[]>;
  readonly progressByTaskId: ReadonlyMap<string, SubtaskProgress>;
}

const compareSubtasks = (left: TaskDto, right: TaskDto): number => {
  if (left.pinned !== right.pinned) {
    return left.pinned ? -1 : 1;
  }
  if (left.position !== right.position) {
    return left.position - right.position;
  }
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? -1 : 1;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
};

export const buildBoardTaskHierarchy = (groups: readonly BoardGroupDto[]): BoardTaskHierarchy => {
  const taskById = new Map<string, TaskDto>();
  for (const group of groups) {
    for (const task of group.tasks) {
      if (!taskById.has(task.id)) {
        taskById.set(task.id, task);
      }
    }
  }

  const effectiveParent = new Map<string, string | null>();
  for (const [taskId, task] of taskById) {
    const parentId = task.parentId;
    if (parentId !== null && parentId !== taskId && taskById.has(parentId)) {
      effectiveParent.set(taskId, parentId);
    } else {
      effectiveParent.set(taskId, null);
    }
  }

  // Break any cycle deterministically so no task can become unreachable from a root.
  const state = new Map<string, "visiting" | "visited">();
  for (const taskId of taskById.keys()) {
    if (state.get(taskId) === "visited") {
      continue;
    }
    const path: string[] = [];
    let current: string | null = taskId;
    while (current !== null) {
      const currentState = state.get(current);
      if (currentState === "visited") {
        break;
      }
      if (currentState === "visiting") {
        const prev = path[path.length - 1];
        if (prev !== undefined) {
          effectiveParent.set(prev, null);
        }
        break;
      }
      state.set(current, "visiting");
      path.push(current);
      current = effectiveParent.get(current) ?? null;
    }
    for (const node of path) {
      state.set(node, "visited");
    }
  }

  const nestedTaskIds = new Set<string>();
  const childrenByParentId = new Map<string, TaskDto[]>();
  for (const [taskId, parentId] of effectiveParent) {
    if (parentId === null) {
      continue;
    }
    const task = taskById.get(taskId);
    if (!task) {
      continue;
    }
    nestedTaskIds.add(taskId);
    const list = childrenByParentId.get(parentId);
    if (list) {
      list.push(task);
    } else {
      childrenByParentId.set(parentId, [task]);
    }
  }

  const progressByTaskId = new Map<string, SubtaskProgress>();
  for (const [parentId, children] of childrenByParentId) {
    children.sort(compareSubtasks);
    const completed = children.filter((child) => child.completedAt !== null).length;
    progressByTaskId.set(parentId, { completed, total: children.length });
  }

  return { nestedTaskIds, childrenByParentId, progressByTaskId };
};
