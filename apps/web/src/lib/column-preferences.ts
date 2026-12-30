import type { TaskDto } from "@kanset/shared";

export type ColumnSortMode = "default" | "project";

export interface ColumnSortPreference {
  readonly mode: ColumnSortMode;
  readonly projectOrder: readonly string[];
}

export interface ColumnPreferences {
  readonly sort: Readonly<Record<string, ColumnSortPreference | undefined>>;
  readonly colors: Readonly<Record<string, string | null | undefined>>;
}

export type ProjectOrderDirection = "up" | "down";

export const emptyColumnPreferences = (): ColumnPreferences => ({ sort: {}, colors: {} });

// Column view preferences (sort mode, project order, summary color overrides) are stored
// locally per user and board scope; shared sync is unchanged in Sprint 5 stage 1.

export const columnPreferencesStorageKey = (userId: string, scope: string): string =>
  `kanset.columnPreferences.${userId}.${scope}`;

export const summaryColumnPreferencesStorageKey = (
  userId: string,
  workspaceIds: readonly string[],
): string =>
  columnPreferencesStorageKey(userId, `summary:${[...workspaceIds].sort().join(",") || "none"}`);

export const normalizeProjectOrder = (
  order: readonly string[] | undefined,
  projectIds: readonly string[],
): string[] => {
  const allowed = new Set(projectIds);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of order ?? []) {
    if (allowed.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  for (const id of projectIds) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
};

export const resolveColumnSortPreference = (
  preferences: ColumnPreferences | undefined,
  columnKey: string,
  projectIds: readonly string[],
): ColumnSortPreference => {
  const stored = preferences?.sort[columnKey];
  return {
    mode: stored?.mode ?? "default",
    projectOrder: normalizeProjectOrder(stored?.projectOrder, projectIds),
  };
};

export const setColumnSortMode = (
  preferences: ColumnPreferences,
  columnKey: string,
  mode: ColumnSortMode,
  projectIds: readonly string[],
): ColumnPreferences => {
  const current = resolveColumnSortPreference(preferences, columnKey, projectIds);
  return {
    ...preferences,
    sort: {
      ...preferences.sort,
      [columnKey]: {
        mode,
        projectOrder: normalizeProjectOrder(current.projectOrder, projectIds),
      },
    },
  };
};

export const setColumnProjectOrder = (
  preferences: ColumnPreferences,
  columnKey: string,
  order: readonly string[],
  projectIds: readonly string[],
): ColumnPreferences => {
  const current = resolveColumnSortPreference(preferences, columnKey, projectIds);
  return {
    ...preferences,
    sort: {
      ...preferences.sort,
      [columnKey]: {
        mode: current.mode,
        projectOrder: normalizeProjectOrder(order, projectIds),
      },
    },
  };
};

export const moveColumnProject = (
  preferences: ColumnPreferences,
  columnKey: string,
  projectId: string,
  direction: ProjectOrderDirection,
  projectIds: readonly string[],
): ColumnPreferences => {
  const current = resolveColumnSortPreference(preferences, columnKey, projectIds);
  const order = [...current.projectOrder];
  const index = order.indexOf(projectId);
  if (index === -1) {
    return preferences;
  }
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= order.length) {
    return preferences;
  }
  const [moved] = order.splice(index, 1);
  if (moved === undefined) {
    return preferences;
  }
  order.splice(targetIndex, 0, moved);
  return setColumnProjectOrder(preferences, columnKey, order, projectIds);
};

export const setColumnColorPreference = (
  preferences: ColumnPreferences,
  columnKey: string,
  color: string | null,
): ColumnPreferences => ({
  ...preferences,
  colors: { ...preferences.colors, [columnKey]: color },
});

export const resolveColumnColor = (
  preferences: ColumnPreferences | undefined,
  columnKey: string,
  fallback: string | null,
): string | null => {
  const colors = preferences?.colors;
  if (colors && Object.prototype.hasOwnProperty.call(colors, columnKey)) {
    return colors[columnKey] ?? null;
  }
  return fallback;
};

export const sortColumnTasks = <
  T extends Pick<TaskDto, "projectId"> & { readonly pinned?: boolean },
>(
  tasks: readonly T[],
  preference: ColumnSortPreference | undefined,
): T[] => {
  const rank =
    preference?.mode === "project"
      ? (() => {
          const map = new Map<string, number>();
          preference.projectOrder.forEach((projectId, index) => {
            if (!map.has(projectId)) {
              map.set(projectId, index);
            }
          });
          return map;
        })()
      : null;
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((left, right) => {
      const leftPinned = Boolean(left.task.pinned);
      const rightPinned = Boolean(right.task.pinned);
      if (leftPinned !== rightPinned) {
        return leftPinned ? -1 : 1;
      }
      if (rank) {
        const leftRank = rank.get(left.task.projectId) ?? Number.MAX_SAFE_INTEGER;
        const rightRank = rank.get(right.task.projectId) ?? Number.MAX_SAFE_INTEGER;
        if (leftRank !== rightRank) {
          return leftRank - rightRank;
        }
      }
      return left.index - right.index;
    })
    .map((entry) => entry.task);
};

export const parseColumnPreferences = (raw: string | null): ColumnPreferences => {
  if (!raw) {
    return emptyColumnPreferences();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptyColumnPreferences();
    }
    const record = parsed as Record<string, unknown>;
    const sort: Record<string, ColumnSortPreference> = {};
    if (record.sort && typeof record.sort === "object" && !Array.isArray(record.sort)) {
      for (const [columnKey, value] of Object.entries(record.sort as Record<string, unknown>)) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          continue;
        }
        const entry = value as Record<string, unknown>;
        const mode = entry.mode === "project" ? "project" : "default";
        const projectOrder = Array.isArray(entry.projectOrder)
          ? [...new Set(entry.projectOrder.filter((id): id is string => typeof id === "string"))]
          : [];
        sort[columnKey] = { mode, projectOrder };
      }
    }
    const colors: Record<string, string | null> = {};
    if (record.colors && typeof record.colors === "object" && !Array.isArray(record.colors)) {
      for (const [columnKey, value] of Object.entries(record.colors as Record<string, unknown>)) {
        if (typeof value === "string" || value === null) {
          colors[columnKey] = value;
        }
      }
    }
    return { sort, colors };
  } catch {
    return emptyColumnPreferences();
  }
};

export const serializeColumnPreferences = (preferences: ColumnPreferences): string => {
  const sort: Record<string, ColumnSortPreference> = {};
  for (const [columnKey, value] of Object.entries(preferences.sort)) {
    if (value) {
      sort[columnKey] = { mode: value.mode, projectOrder: [...value.projectOrder] };
    }
  }
  const colors: Record<string, string | null> = {};
  for (const [columnKey, value] of Object.entries(preferences.colors)) {
    if (value !== undefined) {
      colors[columnKey] = value;
    }
  }
  return JSON.stringify({ sort, colors });
};

export const readStoredColumnPreferences = (key: string): ColumnPreferences => {
  if (typeof window === "undefined") {
    return emptyColumnPreferences();
  }
  try {
    return parseColumnPreferences(window.localStorage.getItem(key));
  } catch {
    return emptyColumnPreferences();
  }
};

export const writeStoredColumnPreferences = (key: string, preferences: ColumnPreferences): void => {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(key, serializeColumnPreferences(preferences));
  } catch {
    // storage may be unavailable
  }
};
