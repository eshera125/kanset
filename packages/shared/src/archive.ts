export interface TaskParentLink {
  readonly id: string;
  readonly parentId: string | null;
}

export interface ArchiveCandidate {
  readonly archivedAt: string | null;
  readonly parentId: string | null;
  readonly columnId?: string;
}

export interface ArchiveBatch<T extends { readonly archivedAt: string | null }> {
  readonly key: string;
  readonly archivedAt: string | null;
  readonly tasks: T[];
}

export interface ArchiveBatchFailure {
  readonly taskId: string;
  readonly code: string;
}

export interface ArchiveDoneColumnSource {
  readonly projectId: string;
  readonly columnId: string;
}

export interface ArchiveDoneColumnResult {
  readonly archivedIds: string[];
  readonly archivedCount: number;
  readonly archivedAt: string | null;
  readonly failures: ArchiveBatchFailure[];
}

export const archiveBatchKey = (archivedAt: string | null | undefined): string =>
  archivedAt ?? "unbatched";

export const filterActiveRootTasks = <T extends ArchiveCandidate>(
  tasks: readonly T[],
  columnId?: string,
): T[] =>
  tasks.filter(
    (task) =>
      task.archivedAt === null &&
      task.parentId === null &&
      (columnId === undefined || task.columnId === columnId),
  );

export const collectTaskSubtreeIds = (
  tasks: readonly TaskParentLink[],
  rootIds: readonly string[],
): string[] => {
  const known = new Set(tasks.map((task) => task.id));
  const childrenByParent = new Map<string, string[]>();
  for (const task of tasks) {
    if (task.parentId === null || task.parentId === task.id) {
      continue;
    }
    const children = childrenByParent.get(task.parentId);
    if (children) {
      children.push(task.id);
    } else {
      childrenByParent.set(task.parentId, [task.id]);
    }
  }
  const result: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const rootId of rootIds) {
    if (known.has(rootId) && !seen.has(rootId)) {
      seen.add(rootId);
      queue.push(rootId);
      result.push(rootId);
    }
  }
  let cursor = 0;
  while (cursor < queue.length) {
    const current = queue[cursor];
    cursor += 1;
    if (current === undefined) {
      continue;
    }
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!seen.has(childId)) {
        seen.add(childId);
        queue.push(childId);
        result.push(childId);
      }
    }
  }
  return result;
};

const compareArchivedAtDesc = (left: string | null, right: string | null): number => {
  if (left === right) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }
  return left < right ? 1 : -1;
};

export const groupArchivedTasksByBatch = <T extends { readonly archivedAt: string | null }>(
  tasks: readonly T[],
): ArchiveBatch<T>[] => {
  const sorted = [...tasks].sort((left, right) =>
    compareArchivedAtDesc(left.archivedAt, right.archivedAt),
  );
  const batches: ArchiveBatch<T>[] = [];
  const byKey = new Map<string, ArchiveBatch<T>>();
  for (const task of sorted) {
    const key = archiveBatchKey(task.archivedAt);
    const existing = byKey.get(key);
    if (existing) {
      existing.tasks.push(task);
      continue;
    }
    const batch: ArchiveBatch<T> = {
      key,
      archivedAt: task.archivedAt,
      tasks: [task],
    };
    byKey.set(key, batch);
    batches.push(batch);
  }
  return batches;
};
