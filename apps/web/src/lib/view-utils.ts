import {
  customFieldIdFromGroupField,
  isCustomFieldGroupField,
  makeProjectPermissionFlags,
  matchesFieldFilterValue,
  PRIORITY_LABELS,
  TASK_PRIORITIES,
  TASK_SORT_FIELDS,
  type BoardDto,
  type BoardGroupDto,
  type BoardGroupingField,
  type BoardMoveRequest,
  type ColumnDto,
  type CreateSavedViewRequest,
  type CreateTaskRequest,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionFlags,
  type ProjectPermissionsDto,
  type SavedViewDto,
  type TagDto,
  type TaskDto,
  type TaskPriority,
  type TaskSortField,
  type ViewFiltersDto,
  type ViewKind,
  type ViewSortDto,
  type WorkspaceMemberDto,
  type WorkspaceRole,
} from "@kanset/shared";

import { formatFieldDate } from "./fields";

export { PRIORITY_LABELS };

export const localizeBoardGroupTitle = (
  group: BoardGroupDto,
  groupBy: BoardGroupingField,
  members: readonly Pick<WorkspaceMemberDto, "userId">[] = [],
): string => {
  if (group.key === "none") {
    if (groupBy === "assignee" || groupBy === "responsible") return "Не назначен";
    if (groupBy === "tag") return "Без тега";
    if (groupBy === "status") return "Без статуса";
    if (isCustomFieldGroupField(groupBy)) return "Без значения";
  }
  if (groupBy === "assignee" || groupBy === "responsible") {
    if (!members.some((member) => member.userId === group.key)) return "Неизвестный участник";
  }
  if (
    group.title === group.key &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(group.key)
  ) {
    if (groupBy === "status") return "Неизвестная колонка";
    if (groupBy === "tag") return "Тег недоступен";
    if (isCustomFieldGroupField(groupBy)) return "Опция недоступна";
    if (groupBy === "assignee" || groupBy === "responsible") return "Неизвестный участник";
  }
  return group.title;
};

export const ARCHIVED_LABELS: Record<"active" | "archived" | "all", string> = {
  active: "Активные",
  archived: "В архиве",
  all: "Все",
};

export interface TableColumnDefinition {
  key:
    | "humanId"
    | "title"
    | "status"
    | "priority"
    | "assignees"
    | "responsible"
    | "tags"
    | "dueDate"
    | "updatedAt";
  label: string;
}

export type TableColumnKey = TableColumnDefinition["key"];

const MOBILE_PRIORITY_COLUMNS: readonly TableColumnKey[] = [
  "title",
  "status",
  "priority",
  "dueDate",
  "assignees",
];

export const mobileTableProjectOrder = (columns: readonly TableColumnDefinition[]) =>
  columns.filter((column) => MOBILE_PRIORITY_COLUMNS.includes(column.key)).length * 2 - 1;

export const mobileTableColumns = (columns: readonly TableColumnDefinition[]) => {
  return [
    ...MOBILE_PRIORITY_COLUMNS.flatMap((key) => columns.filter((column) => column.key === key)),
    ...columns.filter((column) => !MOBILE_PRIORITY_COLUMNS.includes(column.key)),
  ];
};

export const TABLE_COLUMNS: readonly TableColumnDefinition[] = [
  { key: "humanId", label: "ID" },
  { key: "title", label: "Задача" },
  { key: "status", label: "Статус" },
  { key: "priority", label: "Приоритет" },
  { key: "assignees", label: "Назначенные" },
  { key: "responsible", label: "Ответственный" },
  { key: "tags", label: "Теги" },
  { key: "dueDate", label: "Срок" },
  { key: "updatedAt", label: "Обновлено" },
];

export const resolveTableColumns = (
  hiddenColumns: readonly string[],
  columnOrder: readonly string[],
): TableColumnDefinition[] => {
  const hidden = new Set(hiddenColumns);
  const visible = TABLE_COLUMNS.filter((column) => !hidden.has(column.key));
  if (columnOrder.length === 0) {
    return [...visible];
  }
  const rank = new Map<string, number>();
  columnOrder.forEach((key, index) => {
    rank.set(key, index);
  });
  return [...visible].sort((left, right) => {
    const leftRank = rank.get(left.key) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = rank.get(right.key) ?? Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    return TABLE_COLUMNS.indexOf(left) - TABLE_COLUMNS.indexOf(right);
  });
};

export interface TaskFilterContext {
  readonly fieldValues?: Readonly<Record<string, unknown>>;
}

export const matchesTaskFilters = (
  task: TaskDto,
  filters: ViewFiltersDto,
  context: TaskFilterContext = {},
): boolean => {
  if (
    filters.projectIds !== undefined &&
    filters.projectIds.length > 0 &&
    !filters.projectIds.includes(task.projectId)
  ) {
    return false;
  }
  if (filters.statusIds !== undefined && !filters.statusIds.includes(task.columnId)) {
    return false;
  }
  if (filters.priorities !== undefined && !filters.priorities.includes(task.priority)) {
    return false;
  }
  if (filters.assigneeIds !== undefined) {
    const matches = filters.assigneeIds.some(
      (assigneeId) => task.responsible === assigneeId || task.assignees.includes(assigneeId),
    );
    if (!matches) {
      return false;
    }
  }
  if (filters.responsibleIds !== undefined) {
    const matches = filters.responsibleIds.some((responsibleId) => {
      if (responsibleId === "none") {
        return task.responsible === null;
      }
      return task.responsible === responsibleId;
    });
    if (!matches) {
      return false;
    }
  }
  if (filters.tagIds !== undefined) {
    const matches = filters.tagIds.some((tagId) => task.tagIds.includes(tagId));
    if (!matches) {
      return false;
    }
  }
  if (filters.fieldFilters !== undefined) {
    for (const [fieldId, tokens] of Object.entries(filters.fieldFilters)) {
      if (!matchesFieldFilterValue(context.fieldValues?.[fieldId] ?? null, tokens)) {
        return false;
      }
    }
  }
  if (filters.rootOnly === true && task.parentId !== null) {
    return false;
  }
  if (filters.parentId !== undefined && task.parentId !== filters.parentId) {
    return false;
  }
  const archived = filters.archived ?? "active";
  if (archived === "active" && task.archivedAt !== null) {
    return false;
  }
  if (archived === "archived" && task.archivedAt === null) {
    return false;
  }
  if (filters.dueFrom !== undefined) {
    if (task.dueDate === null || task.dueDate.slice(0, 10) < filters.dueFrom) {
      return false;
    }
  }
  if (filters.dueTo !== undefined) {
    if (task.dueDate === null || task.dueDate.slice(0, 10) > filters.dueTo) {
      return false;
    }
  }
  if (filters.search !== undefined && filters.search.length > 0) {
    const needle = filters.search.toLowerCase();
    if (
      !task.title.toLowerCase().includes(needle) &&
      !task.description.toLowerCase().includes(needle)
    ) {
      return false;
    }
  }
  return true;
};

const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 4,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const compareTasks = (left: TaskDto, right: TaskDto, sort: readonly ViewSortDto[]): number => {
  for (const spec of sort) {
    let comparison = 0;
    switch (spec.field) {
      case "position": {
        comparison = left.position - right.position;
        break;
      }
      case "createdAt": {
        comparison = compareText(left.createdAt, right.createdAt);
        break;
      }
      case "updatedAt": {
        comparison = compareText(left.updatedAt, right.updatedAt);
        break;
      }
      case "dueDate": {
        if (left.dueDate === null && right.dueDate === null) {
          comparison = 0;
        } else if (left.dueDate === null) {
          return 1;
        } else if (right.dueDate === null) {
          return -1;
        } else {
          comparison = compareText(left.dueDate, right.dueDate);
          if (spec.direction === "desc") {
            comparison = -comparison;
          }
        }
        if (comparison !== 0) {
          return comparison;
        }
        continue;
      }
      case "archivedAt": {
        if (left.archivedAt === null && right.archivedAt === null) {
          comparison = 0;
        } else if (left.archivedAt === null) {
          return 1;
        } else if (right.archivedAt === null) {
          return -1;
        } else {
          comparison = compareText(left.archivedAt, right.archivedAt);
          if (spec.direction === "desc") {
            comparison = -comparison;
          }
        }
        if (comparison !== 0) {
          return comparison;
        }
        continue;
      }
      case "priority": {
        comparison = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
        break;
      }
      case "title": {
        comparison = compareText(left.title.toLowerCase(), right.title.toLowerCase());
        break;
      }
    }
    if (comparison !== 0) {
      return spec.direction === "desc" ? -comparison : comparison;
    }
  }
  const positionComparison = left.position - right.position;
  if (positionComparison !== 0) {
    return positionComparison;
  }
  const createdComparison = compareText(left.createdAt, right.createdAt);
  if (createdComparison !== 0) {
    return createdComparison;
  }
  const projectComparison = compareText(left.projectId, right.projectId);
  if (projectComparison !== 0) {
    return projectComparison;
  }
  return compareText(left.id, right.id);
};

export const sortTasksForView = (
  tasks: readonly TaskDto[],
  sort: readonly ViewSortDto[],
): TaskDto[] => {
  const effective: readonly ViewSortDto[] =
    sort.length > 0 ? sort : [{ field: "position", direction: "asc" }];
  return [...tasks].sort((left, right) => compareTasks(left, right, effective));
};

export const filterAndSortTasks = (
  tasks: readonly TaskDto[],
  filters: ViewFiltersDto,
  sort: readonly ViewSortDto[],
  fieldValuesByTask: Readonly<Record<string, Record<string, unknown> | undefined>> = {},
): TaskDto[] =>
  sortTasksForView(
    tasks.filter((task) =>
      matchesTaskFilters(task, filters, { fieldValues: fieldValuesByTask[task.id] }),
    ),
    sort,
  );

const orderGroups = (groups: BoardGroupDto[], columnOrder: readonly string[]): BoardGroupDto[] => {
  if (columnOrder.length === 0) {
    return groups;
  }
  const rank = new Map<string, number>();
  columnOrder.forEach((key, index) => {
    rank.set(key, index);
  });
  return [...groups].sort((left, right) => {
    const leftRank = Math.min(
      rank.get(left.key) ?? Number.MAX_SAFE_INTEGER,
      rank.get(left.id) ?? Number.MAX_SAFE_INTEGER,
    );
    const rightRank = Math.min(
      rank.get(right.key) ?? Number.MAX_SAFE_INTEGER,
      rank.get(right.id) ?? Number.MAX_SAFE_INTEGER,
    );
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    return left.position - right.position;
  });
};

export interface BoardViewOverrides {
  filters?: ViewFiltersDto;
  sort?: ViewSortDto[];
  fieldValuesByTask?: Readonly<Record<string, Record<string, unknown> | undefined>>;
}

export const applyViewToBoard = (
  board: BoardDto,
  view: SavedViewDto | null,
  showHidden: boolean,
  overrides?: BoardViewOverrides,
): BoardGroupDto[] => {
  const compatibleView =
    view !== null && (view.groupingField === null || view.groupingField === board.groupBy)
      ? view
      : null;
  const hidden = new Set(compatibleView?.hiddenColumns ?? []);
  const filters = overrides?.filters ?? view?.filters ?? {};
  const sort = overrides?.sort ?? view?.sort ?? [];
  const groups = board.columns
    .filter((group) => showHidden || (!hidden.has(group.id) && !hidden.has(group.key)))
    .map((group) => ({
      ...group,
      tasks: filterAndSortTasks(group.tasks, filters, sort, overrides?.fieldValuesByTask),
    }));
  return orderGroups(groups, compatibleView?.columnOrder ?? []);
};

export const isMultiProjectView = (view: SavedViewDto | null): view is SavedViewDto =>
  view !== null && (view.scopeKind === "workspace" || view.scopeKind === "selected_projects");

const PRIORITY_BOARD_GROUPS: readonly {
  key: TaskPriority;
  title: string;
  color: string | null;
}[] = [
  { key: "urgent", title: PRIORITY_LABELS.urgent, color: "#e5484d" },
  { key: "high", title: PRIORITY_LABELS.high, color: "#f76b15" },
  { key: "medium", title: PRIORITY_LABELS.medium, color: "#ffb224" },
  { key: "low", title: PRIORITY_LABELS.low, color: "#30a46c" },
  { key: "none", title: PRIORITY_LABELS.none, color: null },
];

export interface BuildBoardFromTasksInput {
  projectId: string;
  groupBy: BoardGroupingField;
  boardSettings: BoardDto["boardSettings"];
  columns: readonly ColumnDto[];
  columnsByProject?: Readonly<Record<string, readonly ColumnDto[] | undefined>>;
  members: readonly WorkspaceMemberDto[];
  tags: readonly TagDto[];
  projects?: readonly ProjectDto[];
  fieldSettings?: readonly ProjectFieldSettingDto[];
  fieldValuesByTask?: Readonly<Record<string, Record<string, unknown> | undefined>>;
  tasks: readonly TaskDto[];
}

const customFieldValueGroupKey = (rawKey: string): string =>
  rawKey === "none" || rawKey.startsWith("value:") ? `value:${rawKey}` : rawKey;

export const buildBoardFromTasks = (input: BuildBoardFromTasksInput): BoardDto => {
  const {
    projectId,
    groupBy,
    boardSettings,
    columns,
    columnsByProject,
    members,
    tags,
    projects,
    fieldSettings,
    fieldValuesByTask,
    tasks,
  } = input;
  const projectMap = new Map((projects ?? []).map((item) => [item.id, item]));
  const makeValueGroup = (
    key: string,
    title: string,
    color: string | null,
    position: number,
    groupTasks: TaskDto[],
  ): BoardGroupDto => ({
    id: key,
    key,
    kind: "value",
    title,
    color,
    position,
    isDone: false,
    hidden: false,
    tasks: groupTasks,
  });

  let groups: BoardGroupDto[];
  if (isCustomFieldGroupField(groupBy)) {
    const fieldId = customFieldIdFromGroupField(groupBy) ?? "";
    const setting = fieldSettings?.find(
      (item) => item.fieldId === fieldId && item.field.archivedAt === null,
    );
    const field = setting?.field;
    const fieldType = field?.type ?? "text";
    const options = field?.options ?? [];
    const valuesByTask = fieldValuesByTask ?? {};
    const valueOf = (task: TaskDto): unknown => valuesByTask[task.id]?.[fieldId];
    const noneTasks: TaskDto[] = [];
    if (fieldType === "select" || fieldType === "multi_select") {
      const byOption = new Map<string, TaskDto[]>();
      for (const option of options) {
        byOption.set(option.id, []);
      }
      for (const task of tasks) {
        const value = valueOf(task);
        if (fieldType === "select") {
          if (typeof value === "string" && byOption.has(value)) {
            byOption.get(value)?.push(task);
          } else {
            noneTasks.push(task);
          }
          continue;
        }
        const selected = Array.isArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : [];
        if (selected.length === 0) {
          noneTasks.push(task);
          continue;
        }
        let matched = false;
        for (const optionId of selected) {
          const bucket = byOption.get(optionId);
          if (bucket) {
            bucket.push(task);
            matched = true;
          }
        }
        if (!matched) {
          noneTasks.push(task);
        }
      }
      groups = options.map((option, index) =>
        makeValueGroup(
          customFieldValueGroupKey(option.id),
          option.label,
          option.color,
          index,
          byOption.get(option.id) ?? [],
        ),
      );
      groups.push(makeValueGroup("none", "Без значения", null, groups.length, noneTasks));
    } else {
      const distinct = new Map<string, TaskDto[]>();
      for (const task of tasks) {
        const value = valueOf(task);
        if (value === null || value === undefined) {
          noneTasks.push(task);
          continue;
        }
        const key = String(value);
        if (key.length === 0) {
          noneTasks.push(task);
          continue;
        }
        const bucket = distinct.get(key);
        if (bucket) {
          bucket.push(task);
        } else {
          distinct.set(key, [task]);
        }
      }
      let keys = [...distinct.keys()];
      if (fieldType === "person") {
        const memberIds = new Set(members.map((member) => member.userId));
        for (const key of keys) {
          if (!memberIds.has(key)) {
            noneTasks.push(...(distinct.get(key) ?? []));
            distinct.delete(key);
          }
        }
        keys = [...distinct.keys()];
      }
      const names = new Map(members.map((member) => [member.userId, member.displayName]));
      const titleFor = (key: string): string => {
        if (fieldType === "person") {
          return names.get(key) ?? "Неизвестный участник";
        }
        if (fieldType === "date") {
          return formatFieldDate(key);
        }
        if (fieldType === "checkbox") {
          if (key === "true") return "Да";
          if (key === "false") return "Нет";
        }
        return key;
      };
      keys.sort(
        (left, right) => compareText(titleFor(left), titleFor(right)) || compareText(left, right),
      );
      groups = keys.map((key, index) =>
        makeValueGroup(
          customFieldValueGroupKey(key),
          titleFor(key),
          null,
          index,
          distinct.get(key) ?? [],
        ),
      );
      groups.push(makeValueGroup("none", "Без значения", null, groups.length, noneTasks));
    }
  } else if (groupBy === "status") {
    const columnProjectById = new Map<string, string>();
    const addColumnGroup = (column: ColumnDto, includePrefix: boolean, position: number) => {
      if (columnProjectById.has(column.id)) {
        return;
      }
      columnProjectById.set(column.id, column.projectId);
      const proj = projectMap.get(column.projectId);
      const title = includePrefix && proj ? `${proj.prefix}: ${column.name}` : column.name;
      groups.push({
        id: column.id,
        key: column.id,
        kind: "column",
        title,
        color: column.color,
        position,
        isDone: column.isDoneColumn,
        hidden: column.hidden,
        tasks: [],
      });
    };
    groups = [];
    const primaryColumns = columns.length > 0 ? columns : (columnsByProject?.[projectId] ?? []);
    for (const column of primaryColumns) {
      addColumnGroup(column, false, column.position);
    }
    if (columnsByProject) {
      let nextPosition = groups.reduce((max, group) => Math.max(max, group.position), -1) + 1;
      const extraProjectIds = [...new Set(tasks.map((task) => task.projectId))]
        .filter((id) => id !== projectId && columnsByProject[id] !== undefined)
        .sort((left, right) => {
          const leftLabel = projectMap.get(left)?.prefix ?? left;
          const rightLabel = projectMap.get(right)?.prefix ?? right;
          return compareText(leftLabel, rightLabel) || compareText(left, right);
        });
      for (const extraProjectId of extraProjectIds) {
        const extraColumns = [...(columnsByProject[extraProjectId] ?? [])].sort(
          (left, right) => left.position - right.position || compareText(left.id, right.id),
        );
        for (const column of extraColumns) {
          addColumnGroup(column, true, nextPosition++);
        }
      }
    }
    const byId = new Map(groups.map((group) => [group.id, group]));
    const extra = new Map<string, { title: string; tasks: TaskDto[] }>();
    for (const task of tasks) {
      const existing =
        task.columnId && columnProjectById.get(task.columnId) === task.projectId
          ? byId.get(task.columnId)
          : undefined;
      if (existing) {
        existing.tasks.push(task);
        continue;
      }
      const key = task.columnId ? `${task.projectId}:${task.columnId}` : "none";
      const proj = projectMap.get(task.projectId);
      const label = "Колонка недоступна";
      const title = proj ? `${proj.prefix}: ${label}` : label;
      const bucket = extra.get(key);
      if (bucket) {
        bucket.tasks.push(task);
      } else {
        extra.set(key, { title, tasks: [task] });
      }
    }
    const sortedExtra = [...extra.entries()].sort(
      (left, right) => compareText(left[1].title, right[1].title) || compareText(left[0], right[0]),
    );
    for (const [key, bucket] of sortedExtra) {
      groups.push(makeValueGroup(key, bucket.title, null, groups.length, bucket.tasks));
    }
  } else if (groupBy === "priority") {
    const byKey = new Map<string, TaskDto[]>();
    for (const group of PRIORITY_BOARD_GROUPS) {
      byKey.set(group.key, []);
    }
    for (const task of tasks) {
      const list = byKey.get(task.priority) ?? [];
      list.push(task);
      byKey.set(task.priority, list);
    }
    groups = PRIORITY_BOARD_GROUPS.map((group, index) =>
      makeValueGroup(group.key, group.title, group.color, index, byKey.get(group.key) ?? []),
    );
  } else if (groupBy === "assignee" || groupBy === "responsible") {
    const byUser = new Map<string, TaskDto[]>();
    const unassigned: TaskDto[] = [];
    for (const task of tasks) {
      if (groupBy === "assignee") {
        if (task.assignees.length === 0) {
          unassigned.push(task);
          continue;
        }
        for (const assigneeId of task.assignees) {
          const list = byUser.get(assigneeId);
          if (list) {
            list.push(task);
          } else {
            byUser.set(assigneeId, [task]);
          }
        }
      } else if (task.responsible === null) {
        unassigned.push(task);
      } else {
        const list = byUser.get(task.responsible);
        if (list) {
          list.push(task);
        } else {
          byUser.set(task.responsible, [task]);
        }
      }
    }
    const names = new Map(members.map((member) => [member.userId, member.displayName]));
    const orderedIds = [...byUser.keys()].sort((left, right) => {
      const leftTitle = names.get(left) ?? "Неизвестный участник";
      const rightTitle = names.get(right) ?? "Неизвестный участник";
      return compareText(leftTitle, rightTitle) || compareText(left, right);
    });
    groups = orderedIds.map((userId, index) =>
      makeValueGroup(
        userId,
        names.get(userId) ?? "Неизвестный участник",
        null,
        index,
        byUser.get(userId) ?? [],
      ),
    );
    groups.push(makeValueGroup("none", "Не назначен", null, groups.length, unassigned));
  } else {
    const byTag = new Map<string, TaskDto[]>();
    const untagged: TaskDto[] = [];
    for (const task of tasks) {
      if (task.tagIds.length === 0) {
        untagged.push(task);
        continue;
      }
      for (const tagId of task.tagIds) {
        const list = byTag.get(tagId);
        if (list) {
          list.push(task);
        } else {
          byTag.set(tagId, [task]);
        }
      }
    }
    const tagMap = new Map(tags.map((tag) => [tag.id, { name: tag.name, color: tag.color }]));
    for (const task of tasks) {
      for (const tag of task.tags) {
        if (!tagMap.has(tag.id)) {
          tagMap.set(tag.id, { name: tag.name, color: tag.color });
        }
      }
    }
    const orderedTagIds = [...byTag.keys()].sort((left, right) => {
      const leftTag = tagMap.get(left);
      const rightTag = tagMap.get(right);
      return (
        compareText(leftTag?.name ?? "Тег недоступен", rightTag?.name ?? "Тег недоступен") ||
        compareText(left, right)
      );
    });
    groups = orderedTagIds.map((tagId, index) =>
      makeValueGroup(
        tagId,
        tagMap.get(tagId)?.name ?? "Тег недоступен",
        tagMap.get(tagId)?.color ?? null,
        index,
        byTag.get(tagId) ?? [],
      ),
    );
    groups.push(makeValueGroup("none", "Без тега", null, groups.length, untagged));
  }

  return { projectId, groupBy, boardSettings, columns: groups };
};

export const sanitizeViewFilters = (filters: ViewFiltersDto): ViewFiltersDto => {
  const next: ViewFiltersDto = {};
  const search = filters.search?.trim();
  if (search) {
    next.search = search;
  }
  if (filters.statusIds && filters.statusIds.length > 0) {
    next.statusIds = [...filters.statusIds];
  }
  if (filters.priorities && filters.priorities.length > 0) {
    next.priorities = [...filters.priorities];
  }
  if (filters.assigneeIds && filters.assigneeIds.length > 0) {
    next.assigneeIds = [...filters.assigneeIds];
  }
  if (filters.responsibleIds && filters.responsibleIds.length > 0) {
    next.responsibleIds = [...filters.responsibleIds];
  }
  if (filters.tagIds && filters.tagIds.length > 0) {
    next.tagIds = [...filters.tagIds];
  }
  if (filters.archived) {
    next.archived = filters.archived;
  }
  if (filters.dueFrom) {
    next.dueFrom = filters.dueFrom;
  }
  if (filters.dueTo) {
    next.dueTo = filters.dueTo;
  }
  if (filters.parentId) {
    next.parentId = filters.parentId;
  }
  if (filters.rootOnly === true) {
    next.rootOnly = true;
  }
  if (filters.projectIds && filters.projectIds.length > 0) {
    next.projectIds = [...filters.projectIds];
  }
  if (filters.fieldFilters && Object.keys(filters.fieldFilters).length > 0) {
    const fieldFilters: Record<string, string[]> = {};
    for (const [fieldId, tokens] of Object.entries(filters.fieldFilters)) {
      if (tokens.length > 0) {
        fieldFilters[fieldId] = [...tokens];
      }
    }
    if (Object.keys(fieldFilters).length > 0) {
      next.fieldFilters = fieldFilters;
    }
  }
  return next;
};

export interface SavedViewPayloadInput {
  name: string;
  kind: ViewKind;
  groupingField: BoardGroupingField | null;
  filters: ViewFiltersDto;
  sort: ViewSortDto[];
  hiddenColumns: string[];
  columnOrder: string[];
  pinned: boolean;
  previousKind?: ViewKind | null;
  previousGroupingField?: BoardGroupingField | null;
}

export const buildSavedViewPayload = (
  input: SavedViewPayloadInput,
): Omit<CreateSavedViewRequest, "scopeKind"> => {
  if (input.kind === "calendar") {
    return {
      name: input.name,
      kind: "calendar",
      groupingField: null,
      ...(input.previousKind !== "calendar" ? { filters: {}, sort: [] } : {}),
      hiddenColumns: [],
      columnOrder: [],
      pinned: input.pinned,
    };
  }
  const hasPrevious = input.previousKind !== undefined && input.previousKind !== null;
  const kindChanged = hasPrevious && input.previousKind !== input.kind;
  const groupingChanged =
    hasPrevious &&
    input.kind === "board" &&
    input.previousGroupingField !== (input.groupingField ?? null);
  const contextChanged = kindChanged || groupingChanged;
  return {
    name: input.name,
    kind: input.kind,
    groupingField: input.kind === "board" ? input.groupingField : null,
    filters: sanitizeViewFilters(input.filters),
    sort: [...input.sort],
    hiddenColumns: [...input.hiddenColumns],
    columnOrder: contextChanged ? [] : [...input.columnOrder],
    pinned: input.pinned,
  };
};

export const isTaskAssignedTo = (task: TaskDto, userId: string): boolean =>
  task.responsible === userId || task.assignees.includes(userId);

export interface HiddenColumnOption {
  key: string;
  label: string;
}

export interface BoardHiddenColumnOptionsInput {
  groupBy: BoardGroupingField;
  activeBoard: BoardDto | null;
  columns: readonly ColumnDto[];
  members: readonly WorkspaceMemberDto[];
  tags: readonly TagDto[];
}

export const buildBoardHiddenColumnOptions = (
  input: BoardHiddenColumnOptionsInput,
): HiddenColumnOption[] => {
  const { groupBy, activeBoard, columns, members, tags } = input;
  const options: HiddenColumnOption[] = [];
  const seen = new Set<string>();
  const add = (key: string, label: string) => {
    if (!seen.has(key)) {
      seen.add(key);
      options.push({ key, label });
    }
  };
  if (activeBoard && activeBoard.groupBy === groupBy) {
    for (const group of activeBoard.columns) {
      add(group.key, localizeBoardGroupTitle(group, groupBy, members));
    }
  }
  if (isCustomFieldGroupField(groupBy)) {
    return options;
  }
  if (groupBy === "status") {
    for (const column of columns) {
      add(column.id, column.name);
    }
  } else if (groupBy === "priority") {
    for (const group of PRIORITY_BOARD_GROUPS) {
      add(group.key, group.title);
    }
  } else if (groupBy === "assignee" || groupBy === "responsible") {
    const sortedMembers = [...members].sort(
      (left, right) =>
        compareText(left.displayName, right.displayName) || compareText(left.userId, right.userId),
    );
    for (const member of sortedMembers) {
      add(member.userId, member.displayName);
    }
    add("none", "Не назначен");
  } else {
    const sortedTags = [...tags].sort(
      (left, right) => compareText(left.name, right.name) || compareText(left.id, right.id),
    );
    for (const tag of sortedTags) {
      add(tag.id, tag.name);
    }
    add("none", "Без тега");
  }
  return options;
};

export const pruneHiddenColumns = (
  hiddenColumns: Iterable<string>,
  options: readonly HiddenColumnOption[],
): string[] => {
  const allowed = new Set(options.map((option) => option.key));
  const next: string[] = [];
  const seen = new Set<string>();
  for (const key of hiddenColumns) {
    if (allowed.has(key) && !seen.has(key)) {
      seen.add(key);
      next.push(key);
    }
  }
  return next;
};

export interface ResolveDialogHiddenColumnsInput {
  kind: "board" | "table";
  groupingField: BoardGroupingField;
  previousGroupingField: BoardGroupingField | null;
  hiddenColumns: readonly string[];
  options: readonly HiddenColumnOption[];
}

export const resolveDialogHiddenColumns = (input: ResolveDialogHiddenColumnsInput): string[] => {
  if (input.kind === "table") {
    return [...input.hiddenColumns];
  }
  if (input.previousGroupingField !== null && input.previousGroupingField !== input.groupingField) {
    return [];
  }
  return pruneHiddenColumns(input.hiddenColumns, input.options);
};

export const resolveTaskFlags = (
  permissions: ProjectPermissionsDto | null,
  task: TaskDto,
  userId: string,
): ProjectPermissionFlags => {
  if (!permissions || permissions.projectId !== task.projectId) {
    return makeProjectPermissionFlags(["view_project"]);
  }
  const flags = isTaskAssignedTo(task, userId)
    ? permissions.taskFlags.assigned
    : permissions.taskFlags.unassigned;
  if (permissions.workspaceRole === "guest") {
    return makeProjectPermissionFlags(flags.view_project ? ["view_project"] : []);
  }
  return flags;
};

export const resolveTaskFlagsByProject = (
  permissionsByProject: Readonly<Record<string, ProjectPermissionsDto | undefined>>,
  task: TaskDto,
  userId: string,
): ProjectPermissionFlags => {
  const taskPermissions = permissionsByProject[task.projectId] ?? null;
  return resolveTaskFlags(taskPermissions, task, taskPermissions?.userId ?? userId);
};

export const resolveMirrorTargetProjects = <T extends { readonly id: string }>(
  projects: readonly T[],
  permissionsByProject: Readonly<Record<string, ProjectPermissionsDto | undefined>>,
  task: TaskDto,
  userId: string,
): T[] => {
  const sourceWorkspaceId = permissionsByProject[task.projectId]?.workspaceId;
  if (sourceWorkspaceId === undefined) {
    return [];
  }
  return projects.filter((project) => {
    const permissions = permissionsByProject[project.id];
    if (!permissions || permissions.workspaceId !== sourceWorkspaceId) {
      return false;
    }
    return resolveTaskFlags(permissions, { ...task, projectId: project.id }, userId).edit_tasks;
  });
};

export const buildBoardMoveRequest = (
  task: TaskDto,
  groupBy: BoardGroupingField,
  sourceKey: string,
  target: BoardGroupDto,
  columnsByProject?: Readonly<Record<string, readonly Pick<ColumnDto, "id">[] | undefined>>,
): BoardMoveRequest | null => {
  if (isCustomFieldGroupField(groupBy)) {
    return null;
  }
  if (groupBy === "status") {
    if (target.kind !== "column") {
      return null;
    }
    if (columnsByProject) {
      const taskColumns = columnsByProject[task.projectId];
      if (!taskColumns || !taskColumns.some((column) => column.id === target.id)) {
        return null;
      }
    }
    return { taskId: task.id, groupBy, columnId: target.id };
  }
  if (groupBy === "priority") {
    if (!TASK_PRIORITIES.includes(target.key as TaskPriority)) {
      return null;
    }
    return { taskId: task.id, groupBy, priority: target.key as TaskPriority };
  }
  if (groupBy === "assignee") {
    return { taskId: task.id, groupBy, from: sourceKey, to: target.key, mode: "swap" };
  }
  if (groupBy === "tag") {
    return { taskId: task.id, groupBy, from: sourceKey, to: target.key, mode: "swap" };
  }
  return {
    taskId: task.id,
    groupBy,
    responsibleUserId: target.key === "none" ? null : target.key,
  };
};

export const buildBoardGroupCreatePayload = (
  title: string,
  groupBy: BoardGroupingField,
  group: Pick<BoardGroupDto, "id" | "key" | "kind">,
  fieldSettings: readonly ProjectFieldSettingDto[] = [],
): CreateTaskRequest => {
  const base: CreateTaskRequest = { title };
  if (groupBy === "status") {
    return group.kind === "column" ? { ...base, columnId: group.id } : base;
  }
  if (groupBy === "priority") {
    if (TASK_PRIORITIES.includes(group.key as TaskPriority)) {
      return { ...base, priority: group.key as TaskPriority };
    }
    return base;
  }
  if (groupBy === "assignee") {
    return { ...base, assigneeIds: group.key === "none" ? [] : [group.key] };
  }
  if (groupBy === "responsible") {
    return { ...base, responsibleUserId: group.key === "none" ? null : group.key };
  }
  if (groupBy === "tag") {
    return { ...base, tagIds: group.key === "none" ? [] : [group.key] };
  }
  if (isCustomFieldGroupField(groupBy)) {
    const fieldId = customFieldIdFromGroupField(groupBy);
    if (!fieldId || group.key === "none") {
      return base;
    }
    const raw = group.key.startsWith("value:") ? group.key.slice(6) : group.key;
    const setting = fieldSettings.find(
      (item) => item.fieldId === fieldId && item.field.archivedAt === null,
    );
    const fieldType = setting?.field.type;
    if (!fieldType) {
      return base;
    }
    if (fieldType === "multi_select") {
      return { ...base, fieldValues: { [fieldId]: [raw] } };
    }
    if (fieldType === "checkbox") {
      return { ...base, fieldValues: { [fieldId]: raw === "true" } };
    }
    if (fieldType === "number") {
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? { ...base, fieldValues: { [fieldId]: parsed } } : base;
    }
    if (
      fieldType === "select" ||
      fieldType === "text" ||
      fieldType === "date" ||
      fieldType === "link" ||
      fieldType === "person"
    ) {
      return { ...base, fieldValues: { [fieldId]: raw } };
    }
  }
  return base;
};

export const collectDescendantIds = (tasks: readonly TaskDto[], rootId: string): Set<string> => {
  const result = new Set<string>([rootId]);
  const queue: string[] = [rootId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    for (const task of tasks) {
      if (task.parentId === current && !result.has(task.id)) {
        result.add(task.id);
        queue.push(task.id);
      }
    }
  }
  return result;
};

export const canManageSavedView = (
  view: SavedViewDto,
  userId: string,
  workspaceRole: WorkspaceRole,
  canManageProjectBoard: boolean,
): boolean => {
  if (workspaceRole === "guest") {
    return false;
  }
  if (workspaceRole === "owner" || workspaceRole === "admin") {
    return true;
  }
  if (view.createdBy === userId) {
    return true;
  }
  if (view.scopeKind === "project") {
    return canManageProjectBoard;
  }
  return view.scopeKind === "selected_projects" ? canManageProjectBoard : false;
};

export const isTaskSortField = (value: string): value is TaskSortField => {
  return (TASK_SORT_FIELDS as readonly string[]).includes(value);
};
