import {
  SUMMARY_COLUMN_KEY_PREFIX,
  summaryColumnKeyForName,
  type ArchiveDoneColumnResult,
  type SummaryBoardColumnSourceDto,
  type SummaryBoardProjectDto,
  type TaskDto,
  type ViewFiltersDto,
} from "@kanset/shared";
import { describeApiError } from "./errors";
import { buildTaskListParams } from "./query";

export const ARCHIVE_PAGE_SIZE = 25;
export const ARCHIVE_SEARCH_DEBOUNCE_MS = 250;

export interface ArchiveTaskQuery {
  readonly search: string;
  readonly limit: number;
  readonly offset: number;
}

export interface ArchiveTaskPage {
  readonly tasks: readonly TaskDto[];
  readonly total: number;
}

export interface ArchiveTaskNotice {
  readonly kind: "success" | "error";
  readonly message: string;
}

export const buildArchiveTaskParams = (
  columnIds: readonly string[],
  query: ArchiveTaskQuery,
  projectIds?: readonly string[],
): URLSearchParams => {
  const filters: ViewFiltersDto = {
    statusIds: [...columnIds],
    archived: "archived",
  };
  const search = query.search.trim();
  if (search.length > 0) {
    filters.search = search;
  }
  if (projectIds && projectIds.length > 0) {
    filters.projectIds = [...projectIds];
  }
  return buildTaskListParams(
    filters,
    [{ field: "archivedAt", direction: "desc" }],
    query.limit,
    query.offset,
  );
};

const compareArchiveText = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

export const sortArchivedTasksNewestFirst = (tasks: readonly TaskDto[]): TaskDto[] =>
  [...tasks].sort((left, right) => {
    const leftAt = left.archivedAt ?? "";
    const rightAt = right.archivedAt ?? "";
    if (leftAt !== rightAt) {
      return leftAt < rightAt ? 1 : -1;
    }
    if (left.position !== right.position) {
      return left.position - right.position;
    }
    const created = compareArchiveText(left.createdAt, right.createdAt);
    if (created !== 0) {
      return created;
    }
    const project = compareArchiveText(left.projectId, right.projectId);
    if (project !== 0) {
      return project;
    }
    return compareArchiveText(left.id, right.id);
  });

export const resolveSummaryArchiveSources = (
  projects: readonly SummaryBoardProjectDto[],
  column: {
    readonly key: string;
    readonly title: string;
    readonly sourceColumns?: readonly SummaryBoardColumnSourceDto[];
  },
): SummaryBoardColumnSourceDto[] => {
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const isDoneSource = (source: SummaryBoardColumnSourceDto): boolean => {
    const project = projectById.get(source.projectId);
    return (
      project?.columns.some(
        (projectColumn) => projectColumn.id === source.columnId && projectColumn.isDoneColumn,
      ) ?? false
    );
  };
  const pushUnique = (
    sources: SummaryBoardColumnSourceDto[],
    seen: Set<string>,
    source: SummaryBoardColumnSourceDto,
  ): void => {
    const sourceKey = `${source.projectId}\u0000${source.columnId}`;
    if (seen.has(sourceKey) || !isDoneSource(source)) {
      return;
    }
    seen.add(sourceKey);
    sources.push({ projectId: source.projectId, columnId: source.columnId });
  };
  const sources: SummaryBoardColumnSourceDto[] = [];
  const seen = new Set<string>();
  if (column.sourceColumns && column.sourceColumns.length > 0) {
    for (const source of column.sourceColumns) {
      pushUnique(sources, seen, source);
    }
    return sources;
  }
  const key = column.key.startsWith(SUMMARY_COLUMN_KEY_PREFIX)
    ? column.key
    : summaryColumnKeyForName(column.title);
  for (const project of projects) {
    for (const sourceColumn of project.columns) {
      if (summaryColumnKeyForName(sourceColumn.name) === key) {
        pushUnique(sources, seen, { projectId: project.id, columnId: sourceColumn.id });
      }
    }
  }
  return sources;
};

export interface ArchiveSourceGroup {
  readonly workspaceId: string;
  readonly projectIds: readonly string[];
  readonly columnIds: readonly string[];
}

export const groupArchiveSourcesByWorkspace = (
  sources: readonly SummaryBoardColumnSourceDto[],
  projects: readonly SummaryBoardProjectDto[],
): ArchiveSourceGroup[] => {
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const groups = new Map<string, { projectIds: string[]; columnIds: string[] }>();
  for (const source of sources) {
    const workspaceId = projectById.get(source.projectId)?.permissions.workspaceId;
    if (!workspaceId) {
      continue;
    }
    let group = groups.get(workspaceId);
    if (!group) {
      group = { projectIds: [], columnIds: [] };
      groups.set(workspaceId, group);
    }
    if (!group.projectIds.includes(source.projectId)) {
      group.projectIds.push(source.projectId);
    }
    if (!group.columnIds.includes(source.columnId)) {
      group.columnIds.push(source.columnId);
    }
  }
  return [...groups.entries()].map(([workspaceId, group]) => ({
    workspaceId,
    projectIds: group.projectIds,
    columnIds: group.columnIds,
  }));
};

export type ArchiveTaskPageFetcher = (
  workspaceId: string,
  params: URLSearchParams,
  signal?: AbortSignal,
) => Promise<ArchiveTaskPage>;

export const loadSummaryArchivePage = async (
  projects: readonly SummaryBoardProjectDto[],
  sources: readonly SummaryBoardColumnSourceDto[],
  query: ArchiveTaskQuery,
  fetchPage: ArchiveTaskPageFetcher,
  signal?: AbortSignal,
): Promise<ArchiveTaskPage> => {
  const groups = groupArchiveSourcesByWorkspace(sources, projects);
  if (groups.length === 0 || query.limit <= 0) {
    return { tasks: [], total: 0 };
  }
  const fetchLimit = Math.max(query.limit, query.offset + query.limit);
  const pages = await Promise.all(
    groups.map(async (group) => {
      const collected: TaskDto[] = [];
      let fetched = 0;
      let total = 0;
      while (fetched < fetchLimit) {
        const limit = Math.min(500, fetchLimit - fetched);
        const params = buildArchiveTaskParams(
          group.columnIds,
          { search: query.search, limit, offset: fetched },
          group.projectIds,
        );
        const page = await fetchPage(group.workspaceId, params, signal);
        total = page.total;
        collected.push(...page.tasks);
        fetched += page.tasks.length;
        if (page.tasks.length === 0 || fetched >= page.total) {
          break;
        }
      }
      return { tasks: collected, total };
    }),
  );
  const total = pages.reduce((sum, page) => sum + page.total, 0);
  const merged = sortArchivedTasksNewestFirst(pages.flatMap((page) => page.tasks));
  return {
    tasks: merged.slice(query.offset, query.offset + query.limit),
    total,
  };
};

export const describeArchiveBatchResult = (
  result: ArchiveDoneColumnResult,
  requestedCount?: number,
): ArchiveTaskNotice | null => {
  const failures = result.failures.length;
  if (failures === 0) {
    if (result.archivedCount === 0) {
      return null;
    }
    return {
      kind: "success",
      message:
        result.archivedCount === 1
          ? "Задача перемещена в архив."
          : `Задач перемещено в архив: ${result.archivedCount}.`,
    };
  }
  const reason = describeApiError(400, result.failures[0]?.code ?? "invalid_input");
  const total = Math.max(
    requestedCount ?? result.archivedCount + failures,
    result.archivedCount + failures,
  );
  if (result.archivedCount > 0) {
    return {
      kind: "error",
      message: `В архив отправлено: ${result.archivedCount}, не удалось: ${failures} из ${total} (${reason}).`,
    };
  }
  return {
    kind: "error",
    message: `Не удалось архивировать выполненные задачи: ${failures} из ${total} (${reason}).`,
  };
};

export const archiveErrorMessage = (code: string): string => describeApiError(400, code);
