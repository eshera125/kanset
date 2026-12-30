import {
  isCustomFieldGroupField,
  type BoardGroupDto,
  type BoardGroupingField,
  type BoardMoveRequest,
  type ColumnDto,
  type ProjectPermissionsDto,
  type TaskDto,
} from "@kanset/shared";
import { buildQuickMoveTargets, type QuickMoveTarget } from "./quick-move";
import { buildBoardMoveRequest, resolveTaskFlagsByProject } from "./view-utils";

export interface SelectedTaskEntry {
  readonly task: TaskDto;
  readonly sourceGroup: BoardGroupDto;
}

export interface BulkSelectionCapabilities {
  readonly selectedEntries: readonly SelectedTaskEntry[];
  readonly selectedCount: number;
  readonly allEditable: boolean;
  readonly allManageBoard: boolean;
  readonly canComplete: boolean;
  readonly canArchive: boolean;
  readonly canColor: boolean;
  readonly canDelete: boolean;
  readonly moveTargets: readonly QuickMoveTarget<BoardGroupDto>[];
  readonly editDisabledReason: string | null;
  readonly moveDisabledReason: string | null;
}

export interface BulkBatchResult<T> {
  readonly succeeded: T[];
  readonly failed: readonly { readonly item: T; readonly error: unknown }[];
}

export const collectSelectedTaskEntries = (
  groups: readonly BoardGroupDto[],
  selectedTaskIds: ReadonlySet<string>,
): SelectedTaskEntry[] => {
  if (selectedTaskIds.size === 0) {
    return [];
  }
  const seen = new Set<string>();
  const entries: SelectedTaskEntry[] = [];
  for (const group of groups) {
    for (const task of group.tasks) {
      if (selectedTaskIds.has(task.id) && !seen.has(task.id)) {
        seen.add(task.id);
        entries.push({ task, sourceGroup: group });
      }
    }
  }
  return entries;
};

export const resolveBulkSelectionCapabilities = ({
  groups,
  selectedTaskIds,
  groupBy,
  permissionsByProject,
  columnsByProject,
  userId,
  labelFor,
  resolveMoveRequest,
}: {
  readonly groups: readonly BoardGroupDto[];
  readonly selectedTaskIds: ReadonlySet<string>;
  readonly groupBy: BoardGroupingField;
  readonly permissionsByProject: Readonly<Record<string, ProjectPermissionsDto | undefined>>;
  readonly columnsByProject: Readonly<Record<string, readonly Pick<ColumnDto, "id">[] | undefined>>;
  readonly userId: string;
  readonly labelFor: (group: BoardGroupDto) => string;
  readonly resolveMoveRequest?: (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
  ) => BoardMoveRequest | null;
}): BulkSelectionCapabilities => {
  const selectedEntries = collectSelectedTaskEntries(groups, selectedTaskIds);
  const selectedCount = selectedEntries.length;
  if (selectedCount === 0) {
    return {
      selectedEntries,
      selectedCount: 0,
      allEditable: false,
      allManageBoard: false,
      canComplete: false,
      canArchive: false,
      canColor: false,
      canDelete: false,
      moveTargets: [],
      editDisabledReason: "Выберите хотя бы одну задачу.",
      moveDisabledReason: "Выберите хотя бы одну задачу.",
    };
  }

  const fieldGrouping = isCustomFieldGroupField(groupBy);
  const flags = selectedEntries.map(({ task }) =>
    resolveTaskFlagsByProject(permissionsByProject, task, userId),
  );
  const allEditable = flags.every((item) => item.edit_tasks);
  const allManageBoard = flags.every((item) => item.manage_board);
  const editDisabledReason = allEditable
    ? null
    : "В выборке есть задачи без прав на редактирование.";

  const canComplete = allEditable && selectedEntries.some(({ task }) => task.completedAt === null);
  const canArchive = allEditable && selectedEntries.some(({ task }) => task.archivedAt === null);
  const canColor = allEditable;
  const canDelete = allEditable;

  const canMoveTaskTo = (task: TaskDto, source: BoardGroupDto, target: BoardGroupDto): boolean => {
    if (source.key === target.key) {
      return true;
    }
    const request = resolveMoveRequest
      ? resolveMoveRequest(task, source, target)
      : buildBoardMoveRequest(task, groupBy, source.key, target, columnsByProject);
    return request !== null;
  };

  const visibleGroups = groups.filter((group) => !(group.kind === "column" && group.hidden));
  const moveTargets =
    allEditable && !fieldGrouping
      ? buildQuickMoveTargets({
          groups: visibleGroups,
          sourceKey: "",
          labelFor,
          canMove: (target) =>
            selectedEntries.some(({ sourceGroup }) => sourceGroup.key !== target.key) &&
            selectedEntries.every(({ task, sourceGroup }) =>
              canMoveTaskTo(task, sourceGroup, target),
            ),
        })
      : [];

  const moveDisabledReason = !allEditable
    ? editDisabledReason
    : fieldGrouping
      ? "Массовое перемещение недоступно при группировке по полю."
      : moveTargets.length === 0
        ? "Нет общей доступной колонки для выбранных задач."
        : null;

  return {
    selectedEntries,
    selectedCount,
    allEditable,
    allManageBoard,
    canComplete,
    canArchive,
    canColor,
    canDelete,
    moveTargets,
    editDisabledReason,
    moveDisabledReason,
  };
};

export const runBulkTaskBatch = async <T>(
  items: readonly T[],
  operation: (item: T) => Promise<unknown>,
): Promise<BulkBatchResult<T>> => {
  const results = await Promise.allSettled(items.map((item) => operation(item)));
  const succeeded: T[] = [];
  const failed: { item: T; error: unknown }[] = [];
  results.forEach((result, index) => {
    const item = items[index]!;
    if (result.status === "fulfilled") {
      succeeded.push(item);
    } else {
      failed.push({ item, error: result.reason });
    }
  });
  return { succeeded, failed };
};
