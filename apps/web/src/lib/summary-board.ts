import {
  buildSummaryBoardColumns,
  resolveSummaryCreateColumnId,
  resolveSummaryMoveColumnId,
  summaryColumnKeyForName,
  type ArchivedFilter,
  type BoardMoveRequest,
  type CreateTaskRequest,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SummaryBoardProjectDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { displayWorkspaceName } from "./format";

export interface SummaryProjectOption {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
}

const activeSummaryProjects = (
  projects: readonly SummaryBoardProjectDto[],
): SummaryBoardProjectDto[] => projects.filter((project) => project.archivedAt === null);

export const summaryBoardPermissionsByProject = (
  projects: readonly SummaryBoardProjectDto[],
): Record<string, ProjectPermissionsDto> =>
  Object.fromEntries(
    activeSummaryProjects(projects).map((project) => [project.id, project.permissions]),
  );

export const summaryBoardProjectOptions = (
  projects: readonly SummaryBoardProjectDto[],
  workspaces?: readonly Pick<WorkspaceDto, "id" | "name" | "kind">[],
): SummaryProjectOption[] =>
  activeSummaryProjects(projects)
    .filter((project) => project.permissions.projectFlags.edit_tasks)
    .sort(
      (left, right) => left.name.localeCompare(right.name, "ru") || left.id.localeCompare(right.id),
    )
    .map((project) => {
      const workspace = workspaces?.find((item) => item.id === project.permissions.workspaceId);
      return {
        id: project.id,
        name: workspace ? `${project.name} — ${displayWorkspaceName(workspace)}` : project.name,
        color: project.color,
      };
    });

export const summaryBoardCardProjects = (
  projects: readonly SummaryBoardProjectDto[],
  workspaces?: readonly Pick<WorkspaceDto, "id" | "name" | "kind">[],
): SummaryProjectOption[] => {
  const active = activeSummaryProjects(projects);
  const nameCounts = new Map<string, number>();
  if (workspaces) {
    for (const project of active) {
      nameCounts.set(project.name, (nameCounts.get(project.name) ?? 0) + 1);
    }
  }
  return active.map((project) => {
    const duplicate = (nameCounts.get(project.name) ?? 0) > 1;
    const workspace = duplicate
      ? workspaces?.find((item) => item.id === project.permissions.workspaceId)
      : undefined;
    return {
      id: project.id,
      name: workspace ? `${project.name} — ${displayWorkspaceName(workspace)}` : project.name,
      color: project.color,
    };
  });
};

export const summaryBoardFieldSettings = (
  settingsByProject: Readonly<Record<string, readonly ProjectFieldSettingDto[] | undefined>>,
): ProjectFieldSettingDto[] => {
  const byFieldId = new Map<string, ProjectFieldSettingDto>();
  for (const settings of Object.values(settingsByProject)) {
    for (const setting of settings ?? []) {
      const existing = byFieldId.get(setting.fieldId);
      if (!existing) {
        byFieldId.set(setting.fieldId, setting);
        continue;
      }
      byFieldId.set(setting.fieldId, {
        ...existing,
        visible: existing.visible || setting.visible,
        showOnCard: existing.showOnCard || setting.showOnCard,
        required: existing.required || setting.required,
        label: existing.label ?? setting.label,
        color: existing.color ?? setting.color,
        icon: existing.icon ?? setting.icon,
      });
    }
  }
  return [...byFieldId.values()].sort(
    (left, right) =>
      left.position - right.position ||
      left.field.name.localeCompare(right.field.name, "ru") ||
      left.fieldId.localeCompare(right.fieldId),
  );
};

export const summaryBoardCanCreateTasks = (projects: readonly SummaryBoardProjectDto[]): boolean =>
  activeSummaryProjects(projects).some((project) => project.permissions.projectFlags.edit_tasks);

export type SummaryTargetProjectResult =
  | { readonly ok: true; readonly project: SummaryBoardProjectDto }
  | { readonly ok: false; readonly message: string };

export const resolveSummaryTargetProject = (
  projects: readonly SummaryBoardProjectDto[],
  projectId: string | undefined,
): SummaryTargetProjectResult => {
  const active = activeSummaryProjects(projects);
  const targetId =
    projectId ?? active.find((project) => project.permissions.projectFlags.edit_tasks)?.id;
  const project = active.find((item) => item.id === targetId);
  if (!project) {
    return { ok: false, message: "Проект недоступен для создания задачи." };
  }
  if (!project.permissions.projectFlags.edit_tasks) {
    return {
      ok: false,
      message: `Недостаточно прав для создания задачи в проекте «${project.name}».`,
    };
  }
  return { ok: true, project };
};

export const filterVisibleSummaryColumns = <
  T extends { readonly name: string; readonly hidden: boolean },
>(
  columns: readonly T[],
  hiddenKeys: ReadonlySet<string>,
): T[] =>
  columns.filter(
    (column) => !column.hidden && !hiddenKeys.has(summaryColumnKeyForName(column.name)),
  );

export const resolveSummaryCreateTask = (input: {
  readonly projects: readonly SummaryBoardProjectDto[];
  readonly projectId: string | undefined;
  readonly columnKey: string;
  readonly title: string;
  readonly hiddenKeys?: ReadonlySet<string>;
}): { readonly projectId: string; readonly payload: CreateTaskRequest } | null => {
  const project = activeSummaryProjects(input.projects).find((item) => item.id === input.projectId);
  if (!project) {
    return null;
  }
  const availableColumns = input.hiddenKeys
    ? filterVisibleSummaryColumns(project.columns, input.hiddenKeys)
    : project.columns;
  const columnId = resolveSummaryCreateColumnId(availableColumns, input.columnKey);
  if (input.hiddenKeys && !columnId) {
    return null;
  }
  return {
    projectId: project.id,
    payload: {
      title: input.title,
      ...(columnId ? { columnId } : {}),
    },
  };
};

export const resolveSummaryMoveRequest = (
  projects: readonly SummaryBoardProjectDto[],
  task: TaskDto,
  targetColumnKey: string,
): BoardMoveRequest | null => {
  const project = activeSummaryProjects(projects).find((item) => item.id === task.projectId);
  if (!project) {
    return null;
  }
  const columnId = resolveSummaryMoveColumnId(project.columns, targetColumnKey);
  if (!columnId) {
    return null;
  }
  return { taskId: task.id, groupBy: "status", columnId };
};

export const summaryBoardProjectName = (
  projects: readonly SummaryBoardProjectDto[],
  projectId: string,
): string => projects.find((project) => project.id === projectId)?.name ?? "Недоступный проект";

export interface SummarySelection {
  readonly workspaceIds: readonly string[];
  readonly projectSelection: "all" | readonly string[];
}

export const summarySelectionStorageKey = (userId: string): string =>
  `kanset.summarySelection.${userId}`;

export const parseSummarySelection = (raw: string | null): SummarySelection | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (
      !Array.isArray(record.workspaceIds) ||
      !record.workspaceIds.every((id) => typeof id === "string")
    ) {
      return null;
    }
    const workspaceIds = [...new Set(record.workspaceIds as string[])];
    const projectSelection = record.projectSelection;
    if (projectSelection === "all") {
      return { workspaceIds, projectSelection: "all" };
    }
    if (
      !Array.isArray(projectSelection) ||
      !projectSelection.every((id) => typeof id === "string")
    ) {
      return null;
    }
    return {
      workspaceIds,
      projectSelection: [...new Set(projectSelection as string[])],
    };
  } catch {
    return null;
  }
};

export const serializeSummarySelection = (selection: SummarySelection): string =>
  JSON.stringify({
    workspaceIds: [...selection.workspaceIds],
    projectSelection:
      selection.projectSelection === "all" ? "all" : [...selection.projectSelection],
  });

const activeProjectIdsForWorkspaces = (
  workspaceIds: readonly string[],
  activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[] | undefined>>,
): string[] => {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const workspaceId of workspaceIds) {
    for (const projectId of activeProjectIdsByWorkspace[workspaceId] ?? []) {
      if (!seen.has(projectId)) {
        seen.add(projectId);
        result.push(projectId);
      }
    }
  }
  return result;
};

export const normalizeSummarySelection = (input: {
  readonly stored: SummarySelection | null;
  readonly currentWorkspaceId: string | null;
  readonly workspaces: readonly { readonly id: string; readonly kind: "team" | "personal" }[];
  readonly activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[] | undefined>>;
}): SummarySelection => {
  const allowedWorkspaceIds = new Set(input.workspaces.map((workspace) => workspace.id));
  let workspaceIds = (input.stored?.workspaceIds ?? []).filter((id) => allowedWorkspaceIds.has(id));
  if (workspaceIds.length === 0) {
    const preferredCurrent =
      input.currentWorkspaceId && allowedWorkspaceIds.has(input.currentWorkspaceId)
        ? input.currentWorkspaceId
        : null;
    const currentHasProjects =
      preferredCurrent !== null &&
      (input.activeProjectIdsByWorkspace[preferredCurrent] ?? []).length > 0;
    const firstWithProjects = input.workspaces.find(
      (workspace) => (input.activeProjectIdsByWorkspace[workspace.id] ?? []).length > 0,
    );
    const fallback = preferredCurrent ?? input.workspaces[0]?.id ?? null;
    workspaceIds = [
      currentHasProjects ? preferredCurrent! : (firstWithProjects?.id ?? fallback ?? ""),
    ].filter((id) => id.length > 0);
  }
  const availableIds = activeProjectIdsForWorkspaces(
    workspaceIds,
    input.activeProjectIdsByWorkspace,
  );
  const availableSet = new Set(availableIds);
  const storedSelection = input.stored?.projectSelection;
  let projectSelection: "all" | string[];
  if (storedSelection === undefined || storedSelection === "all") {
    projectSelection = "all";
  } else {
    projectSelection = storedSelection.filter((id) => availableSet.has(id));
  }
  return { workspaceIds, projectSelection };
};

export const resolveSummaryProjectIds = (
  selection: SummarySelection,
  activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[] | undefined>>,
): string[] => {
  const available = activeProjectIdsForWorkspaces(
    selection.workspaceIds,
    activeProjectIdsByWorkspace,
  );
  if (selection.projectSelection === "all") {
    return available;
  }
  const availableSet = new Set(available);
  return selection.projectSelection.filter((id) => availableSet.has(id));
};

export const toggleSummaryWorkspace = (
  selection: SummarySelection,
  workspaceId: string,
  activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[] | undefined>>,
): SummarySelection => {
  const isSelected = selection.workspaceIds.includes(workspaceId);
  if (isSelected) {
    if (selection.workspaceIds.length <= 1) {
      return selection;
    }
    return {
      workspaceIds: selection.workspaceIds.filter((id) => id !== workspaceId),
      projectSelection:
        selection.projectSelection === "all"
          ? "all"
          : selection.projectSelection.filter(
              (id) => !(activeProjectIdsByWorkspace[workspaceId] ?? []).includes(id),
            ),
    };
  }
  const nextWorkspaceIds = [...selection.workspaceIds, workspaceId];
  if (selection.projectSelection === "all") {
    return { workspaceIds: nextWorkspaceIds, projectSelection: "all" };
  }
  const merged = new Set(selection.projectSelection);
  for (const projectId of activeProjectIdsByWorkspace[workspaceId] ?? []) {
    merged.add(projectId);
  }
  return {
    workspaceIds: nextWorkspaceIds,
    projectSelection: activeProjectIdsForWorkspaces(
      nextWorkspaceIds,
      activeProjectIdsByWorkspace,
    ).filter((id) => merged.has(id)),
  };
};

export const toggleSummaryProject = (
  selection: SummarySelection,
  projectId: string,
  activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[] | undefined>>,
): SummarySelection => {
  const available = activeProjectIdsForWorkspaces(
    selection.workspaceIds,
    activeProjectIdsByWorkspace,
  );
  if (!available.includes(projectId)) {
    return selection;
  }
  const current = new Set(resolveSummaryProjectIds(selection, activeProjectIdsByWorkspace));
  if (current.has(projectId)) {
    current.delete(projectId);
  } else {
    current.add(projectId);
  }
  return {
    workspaceIds: selection.workspaceIds,
    projectSelection: available.filter((id) => current.has(id)),
  };
};

export const selectAllSummaryProjects = (selection: SummarySelection): SummarySelection => ({
  workspaceIds: selection.workspaceIds,
  projectSelection: "all",
});

export interface SummaryColumnPrefs {
  readonly collapsed: readonly string[];
  readonly hidden: readonly string[];
  readonly shown: readonly string[];
  readonly order: readonly string[];
}

export const emptySummaryColumnPrefs = (): SummaryColumnPrefs => ({
  collapsed: [],
  hidden: [],
  shown: [],
  order: [],
});

export const summaryColumnsStorageKey = (userId: string, workspaceIds: readonly string[]): string =>
  `kanset.summaryColumns.${userId}.${[...workspaceIds].sort().join(",") || "none"}`;

export const parseSummaryColumnPrefs = (raw: string | null): SummaryColumnPrefs => {
  if (!raw) {
    return emptySummaryColumnPrefs();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return emptySummaryColumnPrefs();
    }
    const record = parsed as Record<string, unknown>;
    const collapsed = Array.isArray(record.collapsed)
      ? [...new Set(record.collapsed.filter((id): id is string => typeof id === "string"))]
      : [];
    const hidden = Array.isArray(record.hidden)
      ? [...new Set(record.hidden.filter((id): id is string => typeof id === "string"))]
      : [];
    const shown = Array.isArray(record.shown)
      ? [...new Set(record.shown.filter((id): id is string => typeof id === "string"))]
      : [];
    const order = Array.isArray(record.order)
      ? [...new Set(record.order.filter((id): id is string => typeof id === "string"))]
      : [];
    return { collapsed, hidden, shown, order };
  } catch {
    return emptySummaryColumnPrefs();
  }
};

export const serializeSummaryColumnPrefs = (prefs: SummaryColumnPrefs): string =>
  JSON.stringify({
    collapsed: [...prefs.collapsed],
    hidden: [...prefs.hidden],
    shown: [...prefs.shown],
    order: [...prefs.order],
  });

export const setSummaryColumnCollapsed = (
  prefs: SummaryColumnPrefs,
  columnKey: string,
  collapsed: boolean,
): SummaryColumnPrefs => {
  const nextCollapsed = new Set(prefs.collapsed);
  if (collapsed) {
    nextCollapsed.add(columnKey);
  } else {
    nextCollapsed.delete(columnKey);
  }
  const nextHidden = collapsed ? prefs.hidden.filter((id) => id !== columnKey) : [...prefs.hidden];
  return {
    collapsed: [...nextCollapsed],
    hidden: nextHidden,
    shown: [...prefs.shown],
    order: [...prefs.order],
  };
};

export const setSummaryColumnHidden = (
  prefs: SummaryColumnPrefs,
  columnKey: string,
  hidden: boolean,
): SummaryColumnPrefs => {
  const nextHidden = new Set(prefs.hidden);
  if (hidden) {
    nextHidden.add(columnKey);
  } else {
    nextHidden.delete(columnKey);
  }
  let nextCollapsed = [...prefs.collapsed];
  if (hidden) {
    nextCollapsed = nextCollapsed.filter((id) => id !== columnKey);
  } else if (!nextCollapsed.includes(columnKey)) {
    // Keep the column expanded when it becomes visible again.
    nextCollapsed = nextCollapsed.filter((id) => id !== columnKey);
  }
  const shown = new Set(prefs.shown);
  if (hidden) {
    shown.delete(columnKey);
  } else {
    shown.add(columnKey);
  }
  return {
    collapsed: nextCollapsed,
    hidden: [...nextHidden],
    shown: [...shown],
    order: [...prefs.order],
  };
};

export const showAllSummaryColumns = (
  prefs: SummaryColumnPrefs,
  keys: readonly string[] = [],
): SummaryColumnPrefs => ({
  collapsed: [...prefs.collapsed],
  hidden: [],
  shown: [...new Set([...prefs.shown, ...keys])],
  order: [...prefs.order],
});

export const pruneSummaryColumnPrefs = (
  prefs: SummaryColumnPrefs,
  activeKeys: ReadonlySet<string>,
): SummaryColumnPrefs => ({
  collapsed: prefs.collapsed.filter((key) => activeKeys.has(key)),
  hidden: prefs.hidden.filter((key) => activeKeys.has(key)),
  shown: prefs.shown.filter((key) => activeKeys.has(key)),
  order: prefs.order.filter((key) => activeKeys.has(key)),
});

export const summaryColumnPrefsEqual = (
  left: SummaryColumnPrefs,
  right: SummaryColumnPrefs,
): boolean =>
  left.collapsed.length === right.collapsed.length &&
  left.collapsed.every((key, index) => key === right.collapsed[index]) &&
  left.hidden.length === right.hidden.length &&
  left.hidden.every((key, index) => key === right.hidden[index]) &&
  left.shown.length === right.shown.length &&
  left.shown.every((key, index) => key === right.shown[index]) &&
  left.order.length === right.order.length &&
  left.order.every((key, index) => key === right.order[index]);

export const hiddenSummaryColumnKeys = (
  columns: readonly {
    readonly key: string;
    readonly sourceProjectIds: readonly string[];
    readonly tasks: readonly { readonly archivedAt: string | null }[];
  }[],
  projectCount: number,
  prefs: SummaryColumnPrefs,
  archived: ArchivedFilter = "active",
): Set<string> => {
  const activeKeys = new Set(columns.map((column) => column.key));
  const activePrefs = pruneSummaryColumnPrefs(prefs, activeKeys);
  const hidden = new Set(activePrefs.hidden);
  const shown = new Set(activePrefs.shown);
  if (projectCount > 1) {
    for (const column of columns) {
      if (
        column.sourceProjectIds.length === 1 &&
        !column.tasks.some(
          (task) =>
            archived === "all" ||
            (archived === "archived" ? Boolean(task.archivedAt) : !task.archivedAt),
        ) &&
        !shown.has(column.key)
      ) {
        hidden.add(column.key);
      }
    }
  }
  return hidden;
};

export const orderSummaryBoardColumns = <T extends { readonly key: string }>(
  columns: readonly T[],
  order: readonly string[],
): T[] => {
  if (order.length === 0) {
    return [...columns];
  }
  const rank = new Map<string, number>();
  order.forEach((key, index) => {
    if (!rank.has(key)) {
      rank.set(key, index);
    }
  });
  return columns
    .map((column, index) => ({ column, index }))
    .sort((left, right) => {
      const leftRank = rank.get(left.column.key) ?? Number.MAX_SAFE_INTEGER;
      const rightRank = rank.get(right.column.key) ?? Number.MAX_SAFE_INTEGER;
      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.column);
};

export const resolveVisibleSummaryColumnKeys = (
  columns: readonly { readonly key: string }[],
  prefs: SummaryColumnPrefs,
): string[] => {
  const hiddenSet = new Set(prefs.hidden);
  return orderSummaryBoardColumns(columns, prefs.order)
    .map((column) => column.key)
    .filter((key) => !hiddenSet.has(key));
};

export const canMoveSummaryColumn = (
  columns: readonly { readonly key: string }[],
  prefs: SummaryColumnPrefs,
  columnKey: string,
  direction: "left" | "right",
): boolean => {
  const visibleKeys = resolveVisibleSummaryColumnKeys(columns, prefs);
  const index = visibleKeys.indexOf(columnKey);
  if (index === -1) {
    return false;
  }
  return direction === "left" ? index > 0 : index < visibleKeys.length - 1;
};

const mergeVisibleSummaryOrder = (
  columns: readonly { readonly key: string }[],
  prefs: SummaryColumnPrefs,
  nextVisibleKeys: readonly string[],
): SummaryColumnPrefs => {
  const orderedKeys = orderSummaryBoardColumns(columns, prefs.order).map((column) => column.key);
  const boardKeySet = new Set(orderedKeys);
  const hiddenSet = new Set(prefs.hidden);
  let visibleCursor = 0;
  const mergedActive = orderedKeys.map((key) => {
    if (hiddenSet.has(key)) {
      return key;
    }
    const replacement = nextVisibleKeys[visibleCursor];
    visibleCursor += 1;
    return replacement ?? key;
  });
  const extraKeys = prefs.order.filter((key) => !boardKeySet.has(key));
  return {
    collapsed: [...prefs.collapsed],
    hidden: [...prefs.hidden],
    shown: [...prefs.shown],
    order: [...mergedActive, ...extraKeys],
  };
};

export const moveSummaryColumn = (
  columns: readonly { readonly key: string }[],
  prefs: SummaryColumnPrefs,
  columnKey: string,
  direction: "left" | "right",
): SummaryColumnPrefs | null => {
  const visibleKeys = resolveVisibleSummaryColumnKeys(columns, prefs);
  const index = visibleKeys.indexOf(columnKey);
  if (index === -1) {
    return null;
  }
  const targetIndex = direction === "left" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= visibleKeys.length) {
    return null;
  }
  const nextVisibleKeys = [...visibleKeys];
  const current = nextVisibleKeys[index];
  const target = nextVisibleKeys[targetIndex];
  if (current === undefined || target === undefined) {
    return null;
  }
  nextVisibleKeys[index] = target;
  nextVisibleKeys[targetIndex] = current;
  return mergeVisibleSummaryOrder(columns, prefs, nextVisibleKeys);
};

export const reorderSummaryColumnByTarget = (
  columns: readonly { readonly key: string }[],
  prefs: SummaryColumnPrefs,
  sourceKey: string,
  targetKey: string,
): SummaryColumnPrefs | null => {
  if (sourceKey === targetKey) {
    return null;
  }
  const visibleKeys = resolveVisibleSummaryColumnKeys(columns, prefs);
  const sourceIndex = visibleKeys.indexOf(sourceKey);
  const targetIndex = visibleKeys.indexOf(targetKey);
  if (sourceIndex === -1 || targetIndex === -1) {
    return null;
  }
  const nextVisibleKeys = [...visibleKeys];
  const [moved] = nextVisibleKeys.splice(sourceIndex, 1);
  if (moved === undefined) {
    return null;
  }
  nextVisibleKeys.splice(targetIndex, 0, moved);
  return mergeVisibleSummaryOrder(columns, prefs, nextVisibleKeys);
};

export const mergeSummaryBoards = (
  boards: readonly WorkspaceSummaryBoardDto[],
  options: { readonly selectedProjectIds?: ReadonlySet<string> | null } = {},
): WorkspaceSummaryBoardDto => {
  const allowed = options.selectedProjectIds ?? null;
  const projects: SummaryBoardProjectDto[] = [];
  const projectIds = new Set<string>();
  for (const board of boards) {
    for (const project of board.projects) {
      if (project.archivedAt !== null) {
        continue;
      }
      if (allowed && !allowed.has(project.id)) {
        continue;
      }
      if (projectIds.has(project.id)) {
        continue;
      }
      projects.push(project);
      projectIds.add(project.id);
    }
  }
  const tasksById = new Map<string, TaskDto>();
  for (const board of boards) {
    for (const column of board.columns) {
      for (const task of column.tasks) {
        if (projectIds.has(task.projectId)) {
          tasksById.set(task.id, task);
        }
      }
    }
  }
  const tasks = [...tasksById.values()];
  const taskIds = new Set(tasks.map((task) => task.id));
  const tagsById = new Map<string, WorkspaceSummaryBoardDto["tags"][number]>();
  for (const board of boards) {
    for (const tag of board.tags) {
      tagsById.set(tag.id, tag);
    }
  }
  const fieldSettingsByProject: WorkspaceSummaryBoardDto["fieldSettingsByProject"] = {};
  const fieldValuesByTask: WorkspaceSummaryBoardDto["fieldValuesByTask"] = {};
  for (const board of boards) {
    for (const [projectId, settings] of Object.entries(board.fieldSettingsByProject)) {
      if (projectIds.has(projectId)) {
        fieldSettingsByProject[projectId] = settings;
      }
    }
    for (const [taskId, values] of Object.entries(board.fieldValuesByTask)) {
      if (taskIds.has(taskId)) {
        fieldValuesByTask[taskId] = values;
      }
    }
  }
  return {
    workspaceId: boards[0]?.workspaceId ?? "",
    columns: buildSummaryBoardColumns({ projects, tasks }),
    projects,
    tags: [...tagsById.values()],
    fieldSettingsByProject,
    fieldValuesByTask,
  };
};
