import {
  validateBoardGroupField,
  type ArchivedFilter,
  type BoardGroupingField,
  type TaskDto,
  type ViewFiltersDto,
  type ViewSortDto,
} from "@kanset/shared";

export const TASK_PAGE_LIMIT = 500;

export interface PaginatedTasksResult {
  tasks: TaskDto[];
  total: number;
}

export const buildPaginationParams = (limit: number, offset: number): URLSearchParams => {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return params;
};

export const fetchAllPaginatedTasks = async (
  fetchPage: (limit: number, offset: number) => Promise<PaginatedTasksResult>,
  pageSize = TASK_PAGE_LIMIT,
): Promise<TaskDto[]> => {
  const all: TaskDto[] = [];
  const seen = new Set<string>();
  let offset = 0;
  while (true) {
    const page = await fetchPage(pageSize, offset);
    if (page.tasks.length === 0) {
      break;
    }
    for (const task of page.tasks) {
      if (!seen.has(task.id)) {
        seen.add(task.id);
        all.push(task);
      }
    }
    offset += page.tasks.length;
    if (offset >= page.total) {
      break;
    }
  }
  return all;
};

const setListParam = (params: URLSearchParams, key: string, values?: readonly string[]): void => {
  if (values && values.length > 0) {
    params.set(key, values.join(","));
  }
};

export const buildTaskListParams = (
  filters: ViewFiltersDto,
  sort: readonly ViewSortDto[],
  limit: number,
  offset: number,
): URLSearchParams => {
  const params = new URLSearchParams();
  if (filters.search) {
    params.set("search", filters.search);
  }
  setListParam(params, "status", filters.statusIds);
  setListParam(params, "priority", filters.priorities);
  setListParam(params, "assignee", filters.assigneeIds);
  setListParam(params, "responsible", filters.responsibleIds);
  setListParam(params, "tag", filters.tagIds);
  setListParam(params, "projectIds", filters.projectIds);
  if (filters.fieldFilters && Object.keys(filters.fieldFilters).length > 0) {
    params.set("fieldFilters", JSON.stringify(filters.fieldFilters));
  }
  if (filters.archived) {
    params.set("archived", filters.archived);
  }
  if (filters.dueFrom) {
    params.set("dueFrom", filters.dueFrom);
  }
  if (filters.dueTo) {
    params.set("dueTo", filters.dueTo);
  }
  if (filters.parentId) {
    params.set("parentId", filters.parentId);
  } else if (filters.rootOnly === true) {
    params.set("parent", "root");
  }
  if (sort.length > 0) {
    params.set("sort", sort.map((spec) => `${spec.field}:${spec.direction}`).join(","));
  }
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return params;
};

export const buildMyTasksParams = (
  workspaceId: string | undefined,
  filters: ViewFiltersDto,
  sort: readonly ViewSortDto[],
  limit: number,
  offset: number,
): URLSearchParams => {
  const params = buildTaskListParams(filters, sort, limit, offset);
  if (workspaceId) {
    params.set("workspaceId", workspaceId);
  }
  return params;
};

export const buildBoardParams = (
  groupBy: BoardGroupingField,
  archived?: ArchivedFilter,
): URLSearchParams => {
  const params = new URLSearchParams();
  params.set("groupBy", groupBy);
  if (archived) {
    params.set("archived", archived);
  }
  return params;
};

export const buildSummaryBoardParams = (archived?: ArchivedFilter): URLSearchParams => {
  const params = new URLSearchParams();
  if (archived) {
    params.set("archived", archived);
  }
  return params;
};

export const defaultBoardGroupField = (configured: string): BoardGroupingField => {
  const parsed = validateBoardGroupField(configured);
  return parsed.ok ? parsed.value : "status";
};
