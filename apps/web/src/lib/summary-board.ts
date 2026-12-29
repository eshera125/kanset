import {
  resolveSummaryCreateColumnId,
  resolveSummaryMoveColumnId,
  type BoardMoveRequest,
  type CreateTaskRequest,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SummaryBoardProjectDto,
  type TaskDto,
} from "@kanset/shared";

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
): SummaryProjectOption[] =>
  [...activeSummaryProjects(projects)]
    .sort(
      (left, right) =>
        Number(right.permissions.projectFlags.edit_tasks) -
          Number(left.permissions.projectFlags.edit_tasks) ||
        left.name.localeCompare(right.name, "ru") ||
        left.id.localeCompare(right.id),
    )
    .map((project) => ({ id: project.id, name: project.name, color: project.color }));

export const summaryBoardCardProjects = (
  projects: readonly SummaryBoardProjectDto[],
): SummaryProjectOption[] =>
  activeSummaryProjects(projects).map((project) => ({
    id: project.id,
    name: project.name,
    color: project.color,
  }));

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
