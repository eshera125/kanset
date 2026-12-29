import {
  buildSummaryBoardColumns,
  resolveSummaryCreateColumnId,
  resolveSummaryMoveColumnId,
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

export const resolveSummaryCreateTask = (input: {
  readonly projects: readonly SummaryBoardProjectDto[];
  readonly projectId: string | undefined;
  readonly columnKey: string;
  readonly title: string;
}): { readonly projectId: string; readonly payload: CreateTaskRequest } | null => {
  const project = activeSummaryProjects(input.projects).find((item) => item.id === input.projectId);
  if (!project) {
    return null;
  }
  const columnId = resolveSummaryCreateColumnId(project.columns, input.columnKey);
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
}

export const emptySummaryColumnPrefs = (): SummaryColumnPrefs => ({
  collapsed: [],
  hidden: [],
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
    return { collapsed, hidden };
  } catch {
    return emptySummaryColumnPrefs();
  }
};

export const serializeSummaryColumnPrefs = (prefs: SummaryColumnPrefs): string =>
  JSON.stringify({ collapsed: [...prefs.collapsed], hidden: [...prefs.hidden] });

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
  return { collapsed: nextCollapsed, hidden: [...nextHidden] };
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
