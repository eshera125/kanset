import { describe, expect, it, vi } from "vitest";
import type { NoteDto, ProjectDto, TaskDto } from "@kanset/shared";
import { ApiError } from "./errors";
import {
  buildGlobalSearchNoteQuery,
  buildGlobalSearchTaskQuery,
  defaultGlobalSearchScope,
  EMPTY_GLOBAL_SEARCH_RESPONSE,
  executeGlobalSearch,
  extractSearchSnippet,
  filterProjectsForSearch,
  GLOBAL_SEARCH_MAX_QUERY_LENGTH,
  isAbortError,
  resolveGlobalSearchNavigationAction,
  resolveSearchTargetWorkspaces,
  type GlobalSearchApi,
  type GlobalSearchWorkspaceTarget,
} from "./global-search";

const makeProject = (overrides: Partial<ProjectDto> = {}): ProjectDto => ({
  id: "proj-1",
  workspaceId: "ws-team-1",
  name: "Основной проект",
  color: "#60a5fa",
  icon: null,
  prefix: "MAIN",
  description: "Командный канбан",
  background: null,
  archivedAt: null,
  boardSettings: { defaultGroupField: "status", doneColumnId: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const makeTask = (overrides: Partial<TaskDto> = {}): TaskDto => ({
  id: "task-1",
  projectId: "proj-1",
  humanId: "MAIN-1",
  title: "Добавить поиск",
  description: "Глобальный поиск по задачам и заметкам",
  status: "К выполнению",
  columnId: "col-1",
  priority: "medium",
  color: null,
  pinned: false,
  coverVersion: null,
  coverUrl: null,
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "user-1",
  assignees: [],
  responsible: null,
  parentId: null,
  mirrorOfTaskId: null,
  position: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  tags: [],
  tagIds: [],
  checklists: [],
  ...overrides,
});

const makeNote = (overrides: Partial<NoteDto> = {}): NoteDto => ({
  id: "note-1",
  workspaceId: "ws-team-1",
  projectId: "proj-1",
  title: "План релиза",
  body: "Проверить глобальный поиск на мобильном",
  pinned: false,
  createdBy: "user-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

const workspaces: GlobalSearchWorkspaceTarget[] = [
  { id: "ws-personal", name: "Личное", kind: "personal" },
  { id: "ws-team-1", name: "Продукт", kind: "team" },
  { id: "ws-team-2", name: "Маркетинг", kind: "team" },
];

describe("global search target and query helpers", () => {
  it("resolves target workspaces including personal", () => {
    expect(
      resolveSearchTargetWorkspaces(workspaces, "ws-personal", "current").map((ws) => ws.id),
    ).toEqual(["ws-personal"]);
    expect(
      resolveSearchTargetWorkspaces(workspaces, "ws-personal", "all").map((ws) => ws.id),
    ).toEqual(["ws-personal", "ws-team-1", "ws-team-2"]);
    expect(
      resolveSearchTargetWorkspaces(workspaces, "ws-team-1", "current").map((ws) => ws.id),
    ).toEqual(["ws-team-1"]);
  });

  it("defaults scope to current when a workspace is selected and all when none is selected", () => {
    expect(defaultGlobalSearchScope({ kind: "personal" }, 2)).toBe("current");
    expect(defaultGlobalSearchScope({ kind: "personal" }, 1)).toBe("current");
    expect(defaultGlobalSearchScope({ kind: "team" }, 2)).toBe("current");
    expect(defaultGlobalSearchScope(null, 2)).toBe("all");
  });

  it("builds task and note queries with clamped limits", () => {
    const taskQuery = buildGlobalSearchTaskQuery("релиз", 20);
    expect(taskQuery.get("search")).toBe("релиз");
    expect(taskQuery.get("limit")).toBe("20");

    const noteQuery = buildGlobalSearchNoteQuery("релиз", 999);
    expect(noteQuery.get("q")).toBe("релиз");
    expect(noteQuery.get("limit")).toBe("100");
  });

  it("filters and ranks projects by exact, name/prefix, description and archived state", () => {
    const projects = [
      makeProject({
        id: "p-archived",
        name: "Поиск архив",
        prefix: "ARC",
        archivedAt: "2026-02-01T00:00:00.000Z",
      }),
      makeProject({
        id: "p-desc",
        name: "Платформа",
        prefix: "PLT",
        description: "Индекс для поиск",
      }),
      makeProject({ id: "p-exact", name: "Поиск", prefix: "SRC", description: null }),
    ];
    expect(filterProjectsForSearch(projects, "поиск").map((project) => project.id)).toEqual([
      "p-exact",
      "p-desc",
      "p-archived",
    ]);
  });

  it("extracts readable snippets around match", () => {
    expect(extractSearchSnippet("Короткий текст про поиск задач", "поиск")).toBe(
      "Короткий текст про поиск задач",
    );
    expect(extractSearchSnippet("Нет совпадений", "релиз")).toBeNull();
    const longText = `${"а".repeat(80)} поиск ${"б".repeat(80)}`;
    const snippet = extractSearchSnippet(longText, "поиск", 40);
    expect(snippet).not.toBeNull();
    expect(snippet).toContain("поиск");
    expect(snippet?.startsWith("…")).toBe(true);
    expect(snippet?.endsWith("…")).toBe(true);
  });

  it("detects AbortError objects", () => {
    const error = new Error("Aborted");
    error.name = "AbortError";
    expect(isAbortError(error)).toBe(true);
    expect(isAbortError(new ApiError(500, "internal"))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});

describe("executeGlobalSearch", () => {
  it("returns empty response for blank query or missing selected workspace", async () => {
    const client: GlobalSearchApi = {
      listProjects: vi.fn(),
      listWorkspaceTasks: vi.fn(),
      listWorkspaceNotes: vi.fn(),
    };
    await expect(
      executeGlobalSearch({
        client,
        workspaces,
        selectedWorkspaceId: "ws-team-1",
        scope: "current",
        query: "   ",
      }),
    ).resolves.toEqual(EMPTY_GLOBAL_SEARCH_RESPONSE);
    await expect(
      executeGlobalSearch({
        client,
        workspaces,
        selectedWorkspaceId: null,
        scope: "current",
        query: "поиск",
      }),
    ).resolves.toEqual(EMPTY_GLOBAL_SEARCH_RESPONSE);
    expect(client.listProjects).not.toHaveBeenCalled();
    expect(client.listWorkspaceTasks).not.toHaveBeenCalled();
    expect(client.listWorkspaceNotes).not.toHaveBeenCalled();
  });

  it("rejects queries longer than NOTE_SEARCH_MAX_LENGTH", async () => {
    const client: GlobalSearchApi = {
      listProjects: vi.fn(),
      listWorkspaceTasks: vi.fn(),
      listWorkspaceNotes: vi.fn(),
    };
    await expect(
      executeGlobalSearch({
        client,
        workspaces,
        selectedWorkspaceId: "ws-team-1",
        scope: "current",
        query: "a".repeat(GLOBAL_SEARCH_MAX_QUERY_LENGTH + 1),
      }),
    ).rejects.toThrow(/максимум/i);
    expect(client.listWorkspaceTasks).not.toHaveBeenCalled();
  });

  it("aggregates all accessible workspaces including personal", async () => {
    const controller = new AbortController();
    const client: GlobalSearchApi = {
      listProjects: vi.fn(async (wsId: string) =>
        wsId === "ws-personal"
          ? [
              makeProject({
                id: "proj-personal",
                workspaceId: "ws-personal",
                name: "Личный проект",
                prefix: "PRS",
              }),
            ]
          : wsId === "ws-team-1"
            ? [makeProject({ id: "proj-1", name: "Поиск UI", prefix: "UI" })]
            : [
                makeProject({
                  id: "proj-2",
                  workspaceId: "ws-team-2",
                  name: "Сайт",
                  prefix: "WEB",
                }),
              ],
      ),
      listWorkspaceTasks: vi.fn(async (wsId: string) => ({
        tasks:
          wsId === "ws-personal"
            ? [
                makeTask({
                  id: "t-personal",
                  projectId: "proj-personal",
                  humanId: "PRS-1",
                  title: "Поиск личный",
                }),
              ]
            : wsId === "ws-team-1"
              ? [makeTask({ id: "t-1", projectId: "proj-1", humanId: "UI-1" })]
              : [
                  makeTask({
                    id: "t-2",
                    projectId: "proj-2",
                    humanId: "WEB-7",
                    title: "Поиск SEO",
                  }),
                ],
        total: 1,
        limit: 20,
        offset: 0,
      })),
      listWorkspaceNotes: vi.fn(async (wsId: string) => ({
        notes:
          wsId === "ws-personal"
            ? []
            : wsId === "ws-team-1"
              ? [makeNote({ id: "n-1", projectId: "proj-1" })]
              : [
                  makeNote({
                    id: "n-2",
                    workspaceId: "ws-team-2",
                    projectId: null,
                    title: "Поиск",
                  }),
                ],
        total: wsId === "ws-personal" ? 0 : 1,
        limit: 20,
        offset: 0,
      })),
    };

    const result = await executeGlobalSearch({
      client,
      workspaces,
      selectedWorkspaceId: "ws-team-1",
      scope: "all",
      query: "поиск",
      signal: controller.signal,
    });

    expect(client.listProjects).toHaveBeenCalledWith("ws-personal", { signal: controller.signal });
    expect(client.listProjects).toHaveBeenCalledWith("ws-team-1", { signal: controller.signal });
    expect(client.listProjects).toHaveBeenCalledWith("ws-team-2", { signal: controller.signal });
    expect(result.projects.map((item) => item.id)).toEqual(["proj-1"]);
    expect(result.tasks.map((item) => item.id)).toEqual(["t-personal", "t-1", "t-2"]);
    expect(result.tasks[1]?.subtitle).toBe("Продукт · Поиск UI");
    expect(result.notes.map((item) => item.id)).toEqual(["n-1", "n-2"]);
    expect(result.notes[1]?.subtitle).toBe("Маркетинг");
    expect(result.partialError).toBeNull();
  });

  it("loads accessible projects for the selected workspace and keeps partial results", async () => {
    const client: GlobalSearchApi = {
      listProjects: vi.fn(async () => [makeProject({ id: "proj-allowed", name: "Поиск ядра" })]),
      listWorkspaceTasks: vi.fn(async () => ({
        tasks: [makeTask({ id: "task-allowed", projectId: "proj-allowed" })],
        total: 1,
        limit: 20,
        offset: 0,
      })),
      listWorkspaceNotes: vi.fn(async () => {
        throw new ApiError(500, "internal");
      }),
    };

    const result = await executeGlobalSearch({
      client,
      workspaces,
      selectedWorkspaceId: "ws-team-1",
      scope: "current",
      query: "поиск",
    });

    expect(client.listProjects).toHaveBeenCalledWith("ws-team-1", undefined);
    expect(client.listProjects).toHaveBeenCalledTimes(1);
    expect(result.projects.map((item) => item.id)).toEqual(["proj-allowed"]);
    expect(result.tasks.map((item) => item.id)).toEqual(["task-allowed"]);
    expect(result.tasks[0]?.subtitle).toBe("Поиск ядра");
    expect(result.notes).toHaveLength(0);
    expect(result.failedCount).toBe(1);
    expect(result.partialError).toContain("Часть результатов недоступна");
  });

  it("throws when all fanned-out requests fail", async () => {
    const client: GlobalSearchApi = {
      listProjects: vi.fn(async () => {
        throw new ApiError(503, "service_unavailable");
      }),
      listWorkspaceTasks: vi.fn(async () => {
        throw new ApiError(503, "service_unavailable");
      }),
      listWorkspaceNotes: vi.fn(async () => {
        throw new ApiError(503, "service_unavailable");
      }),
    };

    await expect(
      executeGlobalSearch({
        client,
        workspaces,
        selectedWorkspaceId: "ws-team-1",
        scope: "current",
        query: "поиск",
      }),
    ).rejects.toThrow(ApiError);
  });

  it("rethrows abort error when signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const client: GlobalSearchApi = {
      listProjects: vi.fn(),
      listWorkspaceTasks: vi.fn(),
      listWorkspaceNotes: vi.fn(),
    };
    await expect(
      executeGlobalSearch({
        client,
        workspaces,
        selectedWorkspaceId: "ws-team-1",
        scope: "current",
        query: "поиск",
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("resolveGlobalSearchNavigationAction", () => {
  const baseOptions = {
    workspaces: [{ id: "ws-team-1" }, { id: "ws-team-2" }],
    selectedWorkspaceId: "ws-team-1",
    projects: [{ id: "proj-1" }, { id: "proj-2" }],
    selectedProjectId: "proj-1",
    navMode: "project" as const,
  };

  it("navigates to project in same or different workspace", () => {
    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        result: {
          kind: "project",
          id: "proj-2",
          workspaceId: "ws-team-1",
          workspaceName: "Продукт",
          prefix: "TWO",
          title: "Второй",
          subtitle: "TWO",
          snippet: null,
          color: null,
          archived: false,
        },
      }),
    ).toEqual({
      kind: "navigate",
      switchesHost: true,
      confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
      nextWorkspaceId: null,
      pendingProjectId: null,
      nextProjectId: "proj-2",
      nextNavMode: "project",
      taskId: null,
      noteId: null,
    });

    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        result: {
          kind: "project",
          id: "proj-9",
          workspaceId: "ws-team-2",
          workspaceName: "Маркетинг",
          prefix: "MKT",
          title: "Сайт",
          subtitle: "MKT",
          snippet: null,
          color: null,
          archived: false,
        },
      }),
    ).toMatchObject({
      kind: "navigate",
      switchesHost: true,
      nextWorkspaceId: "ws-team-2",
      pendingProjectId: "proj-9",
      nextNavMode: "project",
    });
  });

  it("navigates to task and switches host only when project or workspace changes", () => {
    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        result: {
          kind: "task",
          id: "task-1",
          workspaceId: "ws-team-1",
          workspaceName: "Продукт",
          projectId: "proj-1",
          humanId: "MAIN-1",
          title: "Задача",
          subtitle: "Основной",
          snippet: null,
        },
      }),
    ).toMatchObject({
      kind: "navigate",
      switchesHost: false,
      taskId: "task-1",
      nextWorkspaceId: null,
      nextProjectId: null,
    });

    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        result: {
          kind: "task",
          id: "task-2",
          workspaceId: "ws-team-2",
          workspaceName: "Маркетинг",
          projectId: "proj-9",
          humanId: "MKT-2",
          title: "Баннер",
          subtitle: "Маркетинг",
          snippet: null,
        },
      }),
    ).toMatchObject({
      kind: "navigate",
      switchesHost: true,
      nextWorkspaceId: "ws-team-2",
      pendingProjectId: "proj-9",
      nextNavMode: "project",
      taskId: "task-2",
    });
  });

  it("navigates to note and skips host switch when already on notes in same workspace", () => {
    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        navMode: "notes",
        result: {
          kind: "note",
          id: "note-1",
          workspaceId: "ws-team-1",
          workspaceName: "Продукт",
          projectId: null,
          title: "План",
          subtitle: "Продукт",
          snippet: null,
        },
      }),
    ).toMatchObject({
      kind: "navigate",
      switchesHost: false,
      nextWorkspaceId: null,
      nextNavMode: "notes",
      noteId: "note-1",
    });

    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        navMode: "project",
        result: {
          kind: "note",
          id: "note-2",
          workspaceId: "ws-team-2",
          workspaceName: "Маркетинг",
          projectId: null,
          title: "Бриф",
          subtitle: "Маркетинг",
          snippet: null,
        },
      }),
    ).toMatchObject({
      kind: "navigate",
      switchesHost: true,
      nextWorkspaceId: "ws-team-2",
      nextNavMode: "notes",
      noteId: "note-2",
    });
  });

  it("returns unavailable when target workspace or current-workspace project is missing", () => {
    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        result: {
          kind: "note",
          id: "note-x",
          workspaceId: "ws-missing",
          workspaceName: "Нет",
          projectId: null,
          title: "Заметка",
          subtitle: "Нет",
          snippet: null,
        },
      }),
    ).toEqual({ kind: "unavailable", message: "Заметка недоступна." });

    expect(
      resolveGlobalSearchNavigationAction({
        ...baseOptions,
        result: {
          kind: "project",
          id: "proj-missing",
          workspaceId: "ws-team-1",
          workspaceName: "Продукт",
          prefix: "X",
          title: "Нет",
          subtitle: "X",
          snippet: null,
          color: null,
          archived: false,
        },
      }),
    ).toEqual({ kind: "unavailable", message: "Проект недоступен." });
  });
});
