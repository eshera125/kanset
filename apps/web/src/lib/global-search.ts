import {
  NOTE_LIST_MAX_LIMIT,
  NOTE_SEARCH_MAX_LENGTH,
  type NoteListResponse,
  type ProjectDto,
  type TaskListResponse,
  type WorkspaceDto,
} from "@kanset/shared";
import { errorMessage } from "./errors";
import type { NotificationNavigationTargetMode } from "./notifications";

export const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
export const GLOBAL_SEARCH_MAX_QUERY_LENGTH = NOTE_SEARCH_MAX_LENGTH;
export const GLOBAL_SEARCH_PER_KIND_LIMIT = 20;

export type GlobalSearchScope = "current" | "all";
export type GlobalSearchResultKind = "task" | "note" | "project";

export interface GlobalSearchWorkspaceTarget {
  readonly id: string;
  readonly name: string;
  readonly kind: WorkspaceDto["kind"];
}

export interface GlobalSearchTaskResult {
  readonly kind: "task";
  readonly id: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly projectId: string;
  readonly humanId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly snippet: string | null;
}

export interface GlobalSearchNoteResult {
  readonly kind: "note";
  readonly id: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly subtitle: string;
  readonly snippet: string | null;
}

export interface GlobalSearchProjectResult {
  readonly kind: "project";
  readonly id: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly prefix: string;
  readonly title: string;
  readonly subtitle: string;
  readonly snippet: string | null;
  readonly color: string | null;
  readonly archived: boolean;
}

export type GlobalSearchResult =
  GlobalSearchTaskResult | GlobalSearchNoteResult | GlobalSearchProjectResult;

export interface GlobalSearchResponse {
  readonly tasks: GlobalSearchTaskResult[];
  readonly notes: GlobalSearchNoteResult[];
  readonly projects: GlobalSearchProjectResult[];
  readonly partialError: string | null;
  readonly failedCount: number;
  readonly succeededCount: number;
}

export interface GlobalSearchRequestOptions {
  readonly signal?: AbortSignal;
}

export interface GlobalSearchApi {
  listProjects(workspaceId: string, options?: GlobalSearchRequestOptions): Promise<ProjectDto[]>;
  listWorkspaceTasks(
    workspaceId: string,
    query: URLSearchParams,
    options?: GlobalSearchRequestOptions,
  ): Promise<TaskListResponse>;
  listWorkspaceNotes(
    workspaceId: string,
    query?: URLSearchParams,
    options?: GlobalSearchRequestOptions,
  ): Promise<NoteListResponse>;
}

export const EMPTY_GLOBAL_SEARCH_RESPONSE: GlobalSearchResponse = {
  tasks: [],
  notes: [],
  projects: [],
  partialError: null,
  failedCount: 0,
  succeededCount: 0,
};

export const normalizeGlobalSearchQuery = (raw: string): string => raw.trim();

export const isAbortError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return false;
  }
  return (error as { readonly name?: unknown }).name === "AbortError";
};

export const resolveSearchTargetWorkspaces = (
  workspaces: readonly GlobalSearchWorkspaceTarget[],
  selectedWorkspaceId: string | null,
  scope: GlobalSearchScope,
): GlobalSearchWorkspaceTarget[] => {
  const teamWorkspaces = workspaces.filter((workspace) => workspace.kind === "team");
  if (scope === "all") {
    return teamWorkspaces;
  }
  if (!selectedWorkspaceId) {
    return [];
  }
  return teamWorkspaces.filter((workspace) => workspace.id === selectedWorkspaceId);
};

export const defaultGlobalSearchScope = (
  selectedWorkspace: Pick<WorkspaceDto, "kind"> | null,
  teamWorkspaceCount: number,
): GlobalSearchScope => {
  if (selectedWorkspace?.kind !== "team" && teamWorkspaceCount > 0) {
    return "all";
  }
  return "current";
};

const clampLimit = (limit: number, max: number): number => {
  if (!Number.isFinite(limit) || limit < 1) {
    return GLOBAL_SEARCH_PER_KIND_LIMIT;
  }
  return Math.min(Math.floor(limit), max);
};

export const buildGlobalSearchTaskQuery = (
  query: string,
  limit = GLOBAL_SEARCH_PER_KIND_LIMIT,
): URLSearchParams => {
  const params = new URLSearchParams();
  params.set("search", query);
  params.set("limit", String(clampLimit(limit, 100)));
  return params;
};

export const buildGlobalSearchNoteQuery = (
  query: string,
  limit = GLOBAL_SEARCH_PER_KIND_LIMIT,
): URLSearchParams => {
  const params = new URLSearchParams();
  params.set("q", query);
  params.set("limit", String(clampLimit(limit, NOTE_LIST_MAX_LIMIT)));
  return params;
};

export const filterProjectsForSearch = (
  projects: readonly ProjectDto[],
  query: string,
  limit = GLOBAL_SEARCH_PER_KIND_LIMIT,
): ProjectDto[] => {
  const needle = normalizeGlobalSearchQuery(query).toLowerCase();
  if (needle.length === 0) {
    return [];
  }
  const scored: { readonly project: ProjectDto; readonly rank: number; readonly index: number }[] =
    [];
  projects.forEach((project, index) => {
    const name = project.name.toLowerCase();
    const prefix = project.prefix.toLowerCase();
    const description = (project.description ?? "").toLowerCase();
    const nameMatch = name.includes(needle);
    const prefixMatch = prefix.includes(needle);
    const descriptionMatch = description.includes(needle);
    if (!nameMatch && !prefixMatch && !descriptionMatch) {
      return;
    }
    const archivedPenalty = project.archivedAt ? 10 : 0;
    const matchRank = prefix === needle || name === needle ? 0 : prefixMatch || nameMatch ? 1 : 2;
    scored.push({ project, rank: archivedPenalty + matchRank, index });
  });
  scored.sort((left, right) => left.rank - right.rank || left.index - right.index);
  return scored.slice(0, clampLimit(limit, NOTE_LIST_MAX_LIMIT)).map((entry) => entry.project);
};

export const extractSearchSnippet = (
  text: string | null | undefined,
  query: string,
  maxLength = 120,
): string | null => {
  if (!text) {
    return null;
  }
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return null;
  }
  const needle = normalizeGlobalSearchQuery(query).toLowerCase();
  if (needle.length === 0) {
    return null;
  }
  const lower = collapsed.toLowerCase();
  const matchIndex = lower.indexOf(needle);
  if (matchIndex === -1) {
    return null;
  }
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  const halfWindow = Math.max(0, Math.floor((maxLength - needle.length) / 2));
  const start = Math.max(0, matchIndex - halfWindow);
  const end = Math.min(collapsed.length, start + maxLength);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < collapsed.length ? "…" : "";
  return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`;
};

const createAbortError = (): Error => {
  if (typeof DOMException === "function") {
    return new DOMException("Aborted", "AbortError");
  }
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
};

export interface ExecuteGlobalSearchParams {
  readonly client: GlobalSearchApi;
  readonly workspaces: readonly GlobalSearchWorkspaceTarget[];
  readonly selectedWorkspaceId: string | null;
  readonly scope: GlobalSearchScope;
  readonly query: string;
  readonly signal?: AbortSignal;
  readonly limit?: number;
  readonly currentProjects?: readonly ProjectDto[];
}

export const executeGlobalSearch = async ({
  client,
  workspaces,
  selectedWorkspaceId,
  scope,
  query,
  signal,
  limit = GLOBAL_SEARCH_PER_KIND_LIMIT,
  currentProjects,
}: ExecuteGlobalSearchParams): Promise<GlobalSearchResponse> => {
  const normalized = normalizeGlobalSearchQuery(query);
  if (normalized.length === 0) {
    return EMPTY_GLOBAL_SEARCH_RESPONSE;
  }
  if (normalized.length > GLOBAL_SEARCH_MAX_QUERY_LENGTH) {
    throw new Error(
      `Запрос слишком длинный (максимум ${GLOBAL_SEARCH_MAX_QUERY_LENGTH} символов).`,
    );
  }
  if (signal?.aborted) {
    throw createAbortError();
  }
  const targets = resolveSearchTargetWorkspaces(workspaces, selectedWorkspaceId, scope);
  if (targets.length === 0) {
    return EMPTY_GLOBAL_SEARCH_RESPONSE;
  }
  const requestOptions: GlobalSearchRequestOptions | undefined = signal ? { signal } : undefined;
  const taskQuery = buildGlobalSearchTaskQuery(normalized, limit);
  const noteQuery = buildGlobalSearchNoteQuery(normalized, limit);

  const perWorkspace = await Promise.all(
    targets.map(async (workspace) => {
      const useCurrentProjects =
        workspace.id === selectedWorkspaceId && currentProjects !== undefined;
      const projectsPromise = useCurrentProjects
        ? Promise.resolve([...currentProjects])
        : client.listProjects(workspace.id, requestOptions);
      const [projectsResult, tasksResult, notesResult] = await Promise.allSettled([
        projectsPromise,
        client.listWorkspaceTasks(workspace.id, taskQuery, requestOptions),
        client.listWorkspaceNotes(workspace.id, noteQuery, requestOptions),
      ]);
      return { workspace, projectsResult, tasksResult, notesResult };
    }),
  );

  if (signal?.aborted) {
    throw createAbortError();
  }

  let succeededCount = 0;
  let failedCount = 0;
  const failureState: { firstError: unknown; hasError: boolean } = {
    firstError: null,
    hasError: false,
  };

  const trackFailure = (reason: unknown) => {
    if (isAbortError(reason)) {
      throw reason;
    }
    failedCount += 1;
    if (!failureState.hasError) {
      failureState.firstError = reason;
      failureState.hasError = true;
    }
  };

  const projects: GlobalSearchProjectResult[] = [];
  const tasks: GlobalSearchTaskResult[] = [];
  const notes: GlobalSearchNoteResult[] = [];
  const includeWorkspaceInSubtitle = targets.length > 1;

  for (const entry of perWorkspace) {
    const projectNames = new Map<string, string>();
    if (entry.projectsResult.status === "fulfilled") {
      succeededCount += 1;
      for (const project of entry.projectsResult.value) {
        projectNames.set(project.id, project.name);
      }
      const matchedProjects = filterProjectsForSearch(
        entry.projectsResult.value,
        normalized,
        limit,
      );
      for (const project of matchedProjects) {
        const parts = [project.prefix];
        if (includeWorkspaceInSubtitle) {
          parts.push(entry.workspace.name);
        }
        if (project.archivedAt) {
          parts.push("в архиве");
        }
        projects.push({
          kind: "project",
          id: project.id,
          workspaceId: entry.workspace.id,
          workspaceName: entry.workspace.name,
          prefix: project.prefix,
          title: project.name,
          subtitle: parts.join(" · "),
          snippet: extractSearchSnippet(project.description, normalized),
          color: project.color,
          archived: project.archivedAt !== null,
        });
      }
    } else {
      trackFailure(entry.projectsResult.reason);
    }

    if (entry.tasksResult.status === "fulfilled") {
      succeededCount += 1;
      for (const task of entry.tasksResult.value.tasks) {
        const projectName = projectNames.get(task.projectId);
        const parts: string[] = [];
        if (includeWorkspaceInSubtitle) {
          parts.push(entry.workspace.name);
        }
        if (projectName) {
          parts.push(projectName);
        }
        tasks.push({
          kind: "task",
          id: task.id,
          workspaceId: entry.workspace.id,
          workspaceName: entry.workspace.name,
          projectId: task.projectId,
          humanId: task.humanId,
          title: task.title,
          subtitle: parts.join(" · ") || entry.workspace.name,
          snippet: extractSearchSnippet(task.description, normalized),
        });
      }
    } else {
      trackFailure(entry.tasksResult.reason);
    }

    if (entry.notesResult.status === "fulfilled") {
      succeededCount += 1;
      for (const note of entry.notesResult.value.notes) {
        const projectName = note.projectId ? projectNames.get(note.projectId) : undefined;
        const parts: string[] = [];
        if (includeWorkspaceInSubtitle) {
          parts.push(entry.workspace.name);
        }
        if (projectName) {
          parts.push(projectName);
        }
        notes.push({
          kind: "note",
          id: note.id,
          workspaceId: entry.workspace.id,
          workspaceName: entry.workspace.name,
          projectId: note.projectId,
          title: note.title,
          subtitle: parts.join(" · ") || entry.workspace.name,
          snippet: extractSearchSnippet(note.body, normalized),
        });
      }
    } else {
      trackFailure(entry.notesResult.reason);
    }
  }

  if (succeededCount === 0 && failedCount > 0) {
    throw failureState.hasError
      ? failureState.firstError
      : new Error("Не удалось выполнить поиск.");
  }

  const maxTotal = clampLimit(limit, NOTE_LIST_MAX_LIMIT);
  const partialError =
    failedCount > 0 && failureState.hasError
      ? `Часть результатов недоступна: ${errorMessage(failureState.firstError)}`
      : null;

  return {
    tasks: tasks.slice(0, maxTotal),
    notes: notes.slice(0, maxTotal),
    projects: projects.slice(0, maxTotal),
    partialError,
    failedCount,
    succeededCount,
  };
};

export type GlobalSearchNavigationAction =
  | { readonly kind: "ignore" }
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "navigate";
      readonly switchesHost: boolean;
      readonly confirmMessage: string;
      readonly nextWorkspaceId: string | null;
      readonly pendingProjectId: string | null;
      readonly nextProjectId: string | null;
      readonly nextNavMode: "project" | "notes" | null;
      readonly taskId: string | null;
      readonly noteId: string | null;
    };

export const resolveGlobalSearchNavigationAction = (options: {
  readonly result: GlobalSearchResult;
  readonly workspaces: readonly { readonly id: string }[];
  readonly selectedWorkspaceId: string | null;
  readonly projects: readonly { readonly id: string }[];
  readonly selectedProjectId: string | null;
  readonly navMode: NotificationNavigationTargetMode;
}): GlobalSearchNavigationAction => {
  const { result, workspaces, selectedWorkspaceId, projects, selectedProjectId, navMode } = options;
  const targetWorkspace =
    workspaces.find((workspace) => workspace.id === result.workspaceId) ?? null;
  if (!targetWorkspace) {
    const label =
      result.kind === "project"
        ? "Проект недоступен."
        : result.kind === "note"
          ? "Заметка недоступна."
          : "Задача недоступна.";
    return { kind: "unavailable", message: label };
  }

  const workspaceChanges = targetWorkspace.id !== selectedWorkspaceId;

  if (result.kind === "project") {
    if (workspaceChanges) {
      return {
        kind: "navigate",
        switchesHost: true,
        confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
        nextWorkspaceId: targetWorkspace.id,
        pendingProjectId: result.id,
        nextProjectId: null,
        nextNavMode: "project",
        taskId: null,
        noteId: null,
      };
    }
    if (!projects.some((project) => project.id === result.id)) {
      return { kind: "unavailable", message: "Проект недоступен." };
    }
    const projectChanges = result.id !== selectedProjectId;
    const modeChanges = navMode !== "project";
    return {
      kind: "navigate",
      switchesHost: projectChanges || modeChanges,
      confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
      nextWorkspaceId: null,
      pendingProjectId: null,
      nextProjectId: projectChanges ? result.id : null,
      nextNavMode: projectChanges || modeChanges ? "project" : null,
      taskId: null,
      noteId: null,
    };
  }

  if (result.kind === "note") {
    const switchesHost = workspaceChanges || navMode !== "notes";
    return {
      kind: "navigate",
      switchesHost,
      confirmMessage: "Есть несохранённые изменения. Перейти к заметке?",
      nextWorkspaceId: workspaceChanges ? targetWorkspace.id : null,
      pendingProjectId: null,
      nextProjectId: null,
      nextNavMode: "notes",
      taskId: null,
      noteId: result.id,
    };
  }

  if (workspaceChanges) {
    return {
      kind: "navigate",
      switchesHost: true,
      confirmMessage: "Есть несохранённые изменения. Перейти к задаче?",
      nextWorkspaceId: targetWorkspace.id,
      pendingProjectId: result.projectId,
      nextProjectId: null,
      nextNavMode: "project",
      taskId: result.id,
      noteId: null,
    };
  }

  const projectAvailable = projects.some((project) => project.id === result.projectId);
  const projectChanges = projectAvailable && result.projectId !== selectedProjectId;
  return {
    kind: "navigate",
    switchesHost: projectChanges,
    confirmMessage: "Есть несохранённые изменения. Перейти к задаче?",
    nextWorkspaceId: null,
    pendingProjectId: null,
    nextProjectId: projectChanges ? result.projectId : null,
    nextNavMode: projectChanges ? "project" : null,
    taskId: result.id,
    noteId: null,
  };
};
