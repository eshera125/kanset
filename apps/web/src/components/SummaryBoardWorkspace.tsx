import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  TASK_SORT_FIELDS,
  type BoardDto,
  type BoardGroupDto,
  type BoardMoveRequest,
  type ColumnDto,
  type ProjectDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
  type WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { activeFilterCount } from "../lib/filters";
import { displayWorkspaceName, TASK_SORT_LABELS } from "../lib/format";
import { buildSummaryBoardParams } from "../lib/query";
import {
  emptySummaryColumnPrefs,
  mergeSummaryBoards,
  normalizeSummarySelection,
  parseSummaryColumnPrefs,
  parseSummarySelection,
  resolveSummaryCreateTask,
  resolveSummaryMoveRequest,
  resolveSummaryProjectIds,
  selectAllSummaryProjects,
  serializeSummaryColumnPrefs,
  serializeSummarySelection,
  setSummaryColumnCollapsed,
  setSummaryColumnHidden,
  summaryBoardCanCreateTasks,
  summaryBoardCardProjects,
  summaryBoardFieldSettings,
  summaryBoardPermissionsByProject,
  summaryBoardProjectName,
  summaryBoardProjectOptions,
  summaryColumnsStorageKey,
  summarySelectionStorageKey,
  toggleSummaryProject,
  toggleSummaryWorkspace,
  type SummaryColumnPrefs,
  type SummarySelection,
} from "../lib/summary-board";
import { applyViewToBoard, resolveTaskFlagsByProject } from "../lib/view-utils";
import { BoardView } from "./BoardView";
import { NavIcon } from "./NavIcons";
import { PopoverMenu } from "./PopoverMenu";
import { TaskFilterBar } from "./TaskFilterBar";

interface SummaryBoardWorkspaceProps {
  readonly workspace: WorkspaceDto;
  readonly workspaces: readonly WorkspaceDto[];
  readonly userId: string;
  readonly refreshToken: number;
  readonly onOpenTask: (taskId: string) => void;
  readonly onCreateProject: (name: string, prefix: string | undefined) => Promise<void>;
  readonly filtersOpen: boolean;
  readonly onFiltersOpenChange: (open: boolean) => void;
  readonly onActiveFilterCountChange?: (count: number) => void;
}

const DEFAULT_SORT: ViewSortDto = { field: "position", direction: "asc" };
const SORT_OPTIONS = TASK_SORT_FIELDS.map((field) => ({
  value: field,
  label: TASK_SORT_LABELS[field],
}));

const readLocal = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeLocal = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage may be unavailable
  }
};

export function SummaryBoardWorkspace({
  workspace,
  workspaces,
  userId,
  refreshToken,
  onOpenTask,
  onCreateProject,
  filtersOpen,
  onFiltersOpenChange,
  onActiveFilterCountChange,
}: SummaryBoardWorkspaceProps) {
  const [board, setBoard] = useState<WorkspaceSummaryBoardDto | null>(null);
  const [catalog, setCatalog] = useState<Record<string, readonly ProjectDto[]>>({});
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [selection, setSelection] = useState<SummarySelection | null>(null);
  const [columnPrefs, setColumnPrefs] = useState<SummaryColumnPrefs>(emptySummaryColumnPrefs);
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ViewFiltersDto>({ archived: "active" });
  const [sort, setSort] = useState<ViewSortDto[]>([DEFAULT_SORT]);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);
  const filterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectPrefix, setProjectPrefix] = useState("");
  const [projectSubmitting, setProjectSubmitting] = useState(false);
  const [projectFormError, setProjectFormError] = useState<string | null>(null);
  const storedSelectionRef = useRef<SummarySelection | null | undefined>(undefined);
  const columnStorageKeyRef = useRef<string | null>(null);

  const workspacesKey = workspaces.map((item) => `${item.id}:${item.kind}`).join("|");

  useEffect(() => {
    storedSelectionRef.current = parseSummarySelection(
      readLocal(summarySelectionStorageKey(userId)),
    );
    setSelection(null);
    setCatalogLoaded(false);
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    const availableWorkspaces = workspaces;
    Promise.all(
      availableWorkspaces.map(async (item) => {
        try {
          const list = await api.listProjects(item.id);
          return [item.id, list.filter((project) => project.archivedAt === null)] as const;
        } catch {
          return [item.id, [] as ProjectDto[]] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) {
        return;
      }
      setCatalog(Object.fromEntries(entries));
      setCatalogLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [workspacesKey, refreshToken, localRefresh]);

  const activeProjectIdsByWorkspace = useMemo<Record<string, string[]>>(() => {
    const map: Record<string, string[]> = {};
    for (const item of workspaces) {
      map[item.id] = (catalog[item.id] ?? [])
        .filter((project) => project.archivedAt === null)
        .map((project) => project.id);
    }
    return map;
  }, [workspaces, catalog]);

  useEffect(() => {
    if (!catalogLoaded || selection !== null) {
      return;
    }
    const stored = storedSelectionRef.current ?? null;
    setSelection(
      normalizeSummarySelection({
        stored,
        currentWorkspaceId: workspace.id,
        workspaces,
        activeProjectIdsByWorkspace,
      }),
    );
  }, [catalogLoaded, selection, workspace.id, workspaces, activeProjectIdsByWorkspace]);

  const applySelection = (next: SummarySelection) => {
    setSelection(next);
    writeLocal(summarySelectionStorageKey(userId), serializeSummarySelection(next));
  };

  const selectedWorkspaceIds = useMemo(() => {
    if (!selection) {
      return [];
    }
    const allowed = new Set(workspaces.map((item) => item.id));
    return selection.workspaceIds.filter((id) => allowed.has(id));
  }, [selection, workspaces]);
  const selectedWorkspaceIdsKey = selectedWorkspaceIds.join(",");
  const selectedTeamWorkspaceIds = useMemo(() => {
    const teamIds = new Set(
      workspaces.filter((item) => item.kind === "team").map((item) => item.id),
    );
    return selectedWorkspaceIds.filter((id) => teamIds.has(id));
  }, [selectedWorkspaceIds, workspaces]);
  const selectedTeamWorkspaceIdsKey = selectedTeamWorkspaceIds.join(",");
  const selectedProjectIds = useMemo(
    () => (selection ? resolveSummaryProjectIds(selection, activeProjectIdsByWorkspace) : []),
    [selection, activeProjectIdsByWorkspace],
  );
  const selectedProjectIdsKey = selectedProjectIds.join(",");
  const selectionKey = selection
    ? `${selectedWorkspaceIdsKey}|${
        selection.projectSelection === "all" ? "all" : selection.projectSelection.join(",")
      }`
    : "";

  const columnStorageKey = useMemo(
    () => (selection ? summaryColumnsStorageKey(userId, selection.workspaceIds) : null),
    [userId, selection],
  );

  useEffect(() => {
    if (!columnStorageKey) {
      columnStorageKeyRef.current = null;
      setColumnPrefs(emptySummaryColumnPrefs());
      return;
    }
    if (columnStorageKeyRef.current === columnStorageKey) {
      return;
    }
    columnStorageKeyRef.current = columnStorageKey;
    setColumnPrefs(parseSummaryColumnPrefs(readLocal(columnStorageKey)));
  }, [columnStorageKey]);

  const updateColumnPrefs = (next: SummaryColumnPrefs) => {
    setColumnPrefs(next);
    if (columnStorageKey) {
      writeLocal(columnStorageKey, serializeSummaryColumnPrefs(next));
    }
  };

  const filterCount = activeFilterCount(filters);
  useEffect(() => {
    onActiveFilterCountChange?.(filterCount);
  }, [filterCount, onActiveFilterCountChange]);
  useEffect(() => {
    return () => {
      onActiveFilterCountChange?.(0);
    };
  }, [onActiveFilterCountChange]);

  useEffect(() => {
    if (board && board.projects.length === 0 && filtersOpen) {
      onFiltersOpenChange(false);
    }
  }, [board, filtersOpen, onFiltersOpenChange]);

  useEffect(() => {
    if (!selection) {
      return;
    }
    const explicitEmpty = selection.projectSelection !== "all" && selectedProjectIds.length === 0;
    if (selectedTeamWorkspaceIds.length === 0 || explicitEmpty) {
      setBoard(mergeSummaryBoards([]));
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = buildSummaryBoardParams(filters.archived);
    Promise.all(
      selectedTeamWorkspaceIds.map((workspaceId) => api.getSummaryBoard(workspaceId, params)),
    )
      .then((boards) => {
        if (cancelled) {
          return;
        }
        const allowed = selection.projectSelection === "all" ? null : new Set(selectedProjectIds);
        setBoard(mergeSummaryBoards(boards, { selectedProjectIds: allowed }));
      })
      .catch((caught) => {
        if (!cancelled) {
          setBoard(null);
          setError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // selectionKey and selectedProjectIdsKey capture all selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey, selectedTeamWorkspaceIdsKey, filters.archived, refreshToken, localRefresh]);

  useEffect(() => {
    if (selectedTeamWorkspaceIds.length === 0) {
      setMembers([]);
      return;
    }
    let cancelled = false;
    Promise.all(
      selectedTeamWorkspaceIds.map((workspaceId) =>
        api.listWorkspaceMembers(workspaceId).catch(() => [] as WorkspaceMemberDto[]),
      ),
    ).then((lists) => {
      if (cancelled) {
        return;
      }
      const byUserId = new Map<string, WorkspaceMemberDto>();
      for (const list of lists) {
        for (const member of list) {
          if (!byUserId.has(member.userId)) {
            byUserId.set(member.userId, member);
          }
        }
      }
      setMembers([...byUserId.values()]);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedTeamWorkspaceIdsKey, refreshToken, localRefresh]);

  const projects = board?.projects ?? [];
  const currentUserId = userId || projects[0]?.permissions.userId || "";
  const permissionsByProject = useMemo<Record<string, ProjectPermissionsDto>>(
    () => summaryBoardPermissionsByProject(projects),
    [projects],
  );
  const columnsByProject = useMemo<Record<string, readonly Pick<ColumnDto, "id">[]>>(
    () =>
      Object.fromEntries(
        projects.map((project) => [
          project.id,
          project.columns.map((column) => ({ id: column.id })),
        ]),
      ),
    [projects],
  );
  const projectOptions = useMemo(() => summaryBoardProjectOptions(projects), [projects]);
  const cardProjects = useMemo(() => summaryBoardCardProjects(projects), [projects]);
  const cardProjectIdsKey = cardProjects.map((project) => project.id).join(",");
  useEffect(() => {
    if (!board) {
      return;
    }
    setFilters((current) => {
      if (!current.projectIds || current.projectIds.length === 0) {
        return current;
      }
      const allowed = new Set(cardProjectIdsKey.split(",").filter(Boolean));
      const next = current.projectIds.filter((id) => allowed.has(id));
      if (next.length === current.projectIds.length) {
        return current;
      }
      if (next.length === 0) {
        const copy = { ...current };
        delete copy.projectIds;
        return copy;
      }
      return { ...current, projectIds: next };
    });
  }, [board, cardProjectIdsKey]);

  const tags = useMemo(() => board?.tags ?? [], [board?.tags]);
  const fieldSettingsByProject = useMemo(
    () => board?.fieldSettingsByProject ?? {},
    [board?.fieldSettingsByProject],
  );
  const fieldValuesByTask = useMemo(
    () => board?.fieldValuesByTask ?? {},
    [board?.fieldValuesByTask],
  );
  const filterFieldSettings = useMemo(
    () => summaryBoardFieldSettings(fieldSettingsByProject),
    [fieldSettingsByProject],
  );
  const canCreateTasks = useMemo(() => summaryBoardCanCreateTasks(projects), [projects]);
  const collapsedKeys = useMemo(() => new Set(columnPrefs.collapsed), [columnPrefs.collapsed]);
  const hiddenKeys = useMemo(() => new Set(columnPrefs.hidden), [columnPrefs.hidden]);
  const pseudoBoard = useMemo<BoardDto | null>(() => {
    if (!board) {
      return null;
    }
    return {
      projectId: `summary:${selectedWorkspaceIdsKey || workspace.id}`,
      groupBy: "status",
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      columns: board.columns.map((column) => ({
        id: column.id,
        key: column.key,
        kind: "column",
        title: column.title,
        color: column.color,
        position: column.position,
        isDone: column.isDone,
        hidden: collapsedKeys.has(column.key),
        tasks: column.tasks,
      })),
    };
  }, [board, collapsedKeys, selectedWorkspaceIdsKey, workspace.id]);
  const displayedGroups = useMemo(() => {
    if (!pseudoBoard) {
      return [];
    }
    return applyViewToBoard(pseudoBoard, null, false, {
      filters,
      sort,
      fieldValuesByTask,
    }).filter((group) => !hiddenKeys.has(group.key));
  }, [pseudoBoard, filters, sort, fieldValuesByTask, hiddenKeys]);

  const handleInlineCreateTask = async (
    group: BoardGroupDto,
    title: string,
    projectId?: string,
  ): Promise<void> => {
    const catalogProjects = board?.projects ?? [];
    const targetProjectId =
      projectId ??
      catalogProjects.find((project) => project.permissions.projectFlags.edit_tasks)?.id;
    const project = catalogProjects.find((item) => item.id === targetProjectId);
    if (!project) {
      const message = "Проект недоступен для создания задачи.";
      setActionError(message);
      throw new Error(message);
    }
    if (!project.permissions.projectFlags.edit_tasks) {
      const message = `Недостаточно прав для создания задачи в проекте «${project.name}».`;
      setActionError(message);
      throw new Error(message);
    }
    const created = resolveSummaryCreateTask({
      projects: catalogProjects,
      projectId: project.id,
      columnKey: group.key,
      title,
    });
    if (!created) {
      const message = "Не удалось определить колонку для новой задачи.";
      setActionError(message);
      throw new Error(message);
    }
    setActionError(null);
    try {
      await api.createTask(created.projectId, created.payload);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      const message = errorMessage(caught);
      setActionError(message);
      throw caught;
    }
  };

  const handleMoveTask = async (
    task: TaskDto,
    source: BoardGroupDto,
    target: BoardGroupDto,
  ): Promise<void> => {
    if (!board || source.key === target.key) {
      return;
    }
    if (!resolveTaskFlagsByProject(permissionsByProject, task, currentUserId).edit_tasks) {
      setActionError("Недостаточно прав для перемещения этой задачи.");
      return;
    }
    const request = resolveSummaryMoveRequest(board.projects, task, target.key);
    if (!request || !request.columnId) {
      const projectName = summaryBoardProjectName(board.projects, task.projectId);
      setActionError(
        `Нельзя переместить задачу в колонку «${target.title}»: в проекте «${projectName}» нет такой колонки.`,
      );
      return;
    }
    const targetColumnId = request.columnId ?? task.columnId;
    setActionError(null);
    setMovingTaskId(task.id);
    const previousBoard = board;
    setBoard({
      ...board,
      columns: board.columns.map((column) => {
        if (column.key === source.key) {
          return {
            ...column,
            tasks: column.tasks.filter((item) => item.id !== task.id),
          };
        }
        if (column.key === target.key) {
          return {
            ...column,
            tasks: [
              ...column.tasks.filter((item) => item.id !== task.id),
              { ...task, columnId: targetColumnId },
            ],
          };
        }
        return column;
      }),
    });
    try {
      await api.moveBoardTask(task.projectId, request);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setBoard(previousBoard);
      setActionError(errorMessage(caught));
      setLocalRefresh((value) => value + 1);
    } finally {
      setMovingTaskId(null);
    }
  };

  const handleMoveBlocked = (task: TaskDto, target: BoardGroupDto): void => {
    const projectName = summaryBoardProjectName(board?.projects ?? [], task.projectId);
    setActionError(
      `Нельзя переместить задачу в колонку «${target.title}»: в проекте «${projectName}» нет такой колонки.`,
    );
  };

  const handleResolveMove = (
    task: TaskDto,
    _source: BoardGroupDto,
    target: BoardGroupDto,
  ): BoardMoveRequest | null => {
    return resolveSummaryMoveRequest(board?.projects ?? [], task, target.key);
  };

  const handleCreateProjectSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const name = projectName.trim();
    if (!name) {
      setProjectFormError("Укажите название проекта.");
      return;
    }
    setProjectSubmitting(true);
    setProjectFormError(null);
    try {
      await onCreateProject(name, projectPrefix.trim() || undefined);
      setProjectName("");
      setProjectPrefix("");
      setProjectFormOpen(false);
      setLocalRefresh((value) => value + 1);
    } catch (caught) {
      setProjectFormError(errorMessage(caught));
    } finally {
      setProjectSubmitting(false);
    }
  };

  const updateSort = (next: ViewSortDto) => {
    setSort([next]);
  };

  const filterLabel =
    filterCount > 0 ? `Фильтры и сортировка (${filterCount})` : "Фильтры и сортировка";
  const allWorkspacesEmpty = workspaces.every(
    (item) =>
      (catalog[item.id] ?? []).filter((project) => project.archivedAt === null).length === 0,
  );
  const selectedProjectsEmpty =
    selection !== null &&
    (selection.projectSelection !== "all" ? selectedProjectIds.length === 0 : false);
  const hasActiveProjectSelection = (board?.projects.length ?? 0) > 0;

  return (
    <section className="project-workspace summary-board-workspace">
      {error ? (
        <div className="banner error">
          <span>{error}</span>
          <button
            type="button"
            className="ghost small"
            onClick={() => setLocalRefresh((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      ) : null}
      {actionError ? (
        <div className="banner warning" role="alert">
          <span>{actionError}</span>
          <button type="button" className="ghost small" onClick={() => setActionError(null)}>
            Закрыть
          </button>
        </div>
      ) : null}
      {!selection || (loading && !board) ? (
        <div className="state-wrap">
          <div className="state-card">Загрузка сводной доски…</div>
        </div>
      ) : (
        <>
          <header className="summary-compact-header">
            <h1 className="summary-compact-title">Сводная</h1>
            <div className="summary-compact-actions">
              <SummaryScopePicker
                workspaces={workspaces}
                catalog={catalog}
                catalogLoaded={catalogLoaded}
                selection={selection}
                activeProjectIdsByWorkspace={activeProjectIdsByWorkspace}
                selectedProjectCount={selectedProjectIds.length}
                onToggleWorkspace={(workspaceId) =>
                  applySelection(
                    toggleSummaryWorkspace(selection, workspaceId, activeProjectIdsByWorkspace),
                  )
                }
                onToggleProject={(projectId) =>
                  applySelection(
                    toggleSummaryProject(selection, projectId, activeProjectIdsByWorkspace),
                  )
                }
                onSelectAllProjects={() => applySelection(selectAllSummaryProjects(selection))}
                onClearAllToExplicit={() =>
                  applySelection({
                    ...selection,
                    projectSelection: resolveSummaryProjectIds(
                      selection,
                      activeProjectIdsByWorkspace,
                    ),
                  })
                }
              />
              {board && board.columns.length > 0 ? (
                <SummaryColumnsMenu
                  columns={board.columns}
                  prefs={columnPrefs}
                  onSetCollapsed={(key, collapsed) =>
                    updateColumnPrefs(setSummaryColumnCollapsed(columnPrefs, key, collapsed))
                  }
                  onSetHidden={(key, hidden) =>
                    updateColumnPrefs(setSummaryColumnHidden(columnPrefs, key, hidden))
                  }
                  onShowAll={() => updateColumnPrefs({ ...columnPrefs, hidden: [] })}
                />
              ) : null}
              <button
                ref={filterTriggerRef}
                type="button"
                className={`icon-button toolbar-icon-btn filter-trigger-btn ${
                  filterCount > 0 ? "has-active" : ""
                }`.trim()}
                aria-label={filterLabel}
                aria-expanded={filtersOpen}
                aria-haspopup="dialog"
                title="Фильтры и сортировка"
                data-tooltip="Фильтры и сортировка"
                onClick={() => onFiltersOpenChange(!filtersOpen)}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z" fill="currentColor" />
                </svg>
                {filterCount > 0 ? (
                  <span className="filter-badge" aria-hidden="true">
                    {filterCount}
                  </span>
                ) : null}
              </button>
            </div>
          </header>
          <TaskFilterBar
            filters={filters}
            columns={[]}
            members={members}
            tags={tags}
            fieldSettings={filterFieldSettings}
            projects={cardProjects}
            showStatusFilter={false}
            onChange={(next) => {
              setFilters(next);
            }}
            sort={sort[0] ?? DEFAULT_SORT}
            sortOptions={SORT_OPTIONS}
            onSortChange={updateSort}
            open={filtersOpen}
            onOpenChange={onFiltersOpenChange}
            hideTrigger
            anchorRef={filterTriggerRef}
          />
          {loading ? <p className="muted small">Обновление сводной доски…</p> : null}
          {!hasActiveProjectSelection && selectedProjectsEmpty && board ? (
            <div className="state-wrap">
              <div className="state-card">
                <h2>Проекты не выбраны</h2>
                <p className="muted small">
                  Откройте «Пространства и проекты» вверху и отметьте нужные проекты или включите
                  «Все проекты».
                </p>
                <div className="button-row">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => applySelection(selectAllSummaryProjects(selection))}
                  >
                    Выбрать все проекты
                  </button>
                </div>
              </div>
            </div>
          ) : null}
          {!hasActiveProjectSelection &&
          !selectedProjectsEmpty &&
          board &&
          allWorkspacesEmpty &&
          workspace.kind === "team" ? (
            <div className="state-wrap">
              <div className="state-card onboarding-card">
                <p className="eyebrow">{workspace.name}</p>
                <h1>Сводная доска пуста</h1>
                <p>
                  Пока нет доступных проектов. Создайте проект, чтобы видеть задачи всех проектов
                  workspace на одной доске.
                </p>
                {projectFormOpen ? (
                  <form
                    className="form-stack onboarding-form"
                    onSubmit={(event) => void handleCreateProjectSubmit(event)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setProjectFormOpen(false);
                        setProjectFormError(null);
                      }
                    }}
                  >
                    <label className="field">
                      <span>Название проекта</span>
                      <input
                        type="text"
                        autoFocus
                        value={projectName}
                        disabled={projectSubmitting}
                        onChange={(event) => setProjectName(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>Префикс (необязательно)</span>
                      <input
                        type="text"
                        value={projectPrefix}
                        disabled={projectSubmitting}
                        onChange={(event) => setProjectPrefix(event.target.value)}
                      />
                    </label>
                    {projectFormError ? (
                      <p className="form-error" role="alert">
                        {projectFormError}
                      </p>
                    ) : null}
                    <div className="form-row">
                      <button type="submit" className="primary" disabled={projectSubmitting}>
                        {projectSubmitting ? "Создание…" : "Создать проект"}
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={projectSubmitting}
                        onClick={() => {
                          setProjectFormOpen(false);
                          setProjectFormError(null);
                        }}
                      >
                        Отмена
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="button-row">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        setProjectFormError(null);
                        setProjectFormOpen(true);
                      }}
                    >
                      Создать проект
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : null}
          {!hasActiveProjectSelection &&
          !selectedProjectsEmpty &&
          board &&
          allWorkspacesEmpty &&
          workspace.kind !== "team" ? (
            <div className="state-wrap">
              <div className="state-card">
                <p className="muted small">
                  Пока нет доступных проектов. Создайте проект в командном пространстве или выберите
                  пространство в «Пространства и проекты».
                </p>
              </div>
            </div>
          ) : null}
          {!hasActiveProjectSelection && !selectedProjectsEmpty && board && !allWorkspacesEmpty ? (
            <div className="state-wrap">
              <div className="state-card">
                <p className="muted small">
                  В выбранных пространствах нет доступных активных проектов. Выберите другое
                  пространство или проект в «Пространства и проекты».
                </p>
              </div>
            </div>
          ) : null}
          {hasActiveProjectSelection && board && board.columns.length === 0 ? (
            <div className="state-wrap">
              <div className="state-card">В доступных проектах нет колонок.</div>
            </div>
          ) : null}
          {hasActiveProjectSelection && board && board.columns.length > 0 ? (
            <BoardView
              groups={displayedGroups}
              groupBy="status"
              members={members}
              permissionsByProject={permissionsByProject}
              columnsByProject={columnsByProject}
              userId={currentUserId}
              movingTaskId={movingTaskId}
              fieldSettings={filterFieldSettings}
              fieldSettingsByProject={fieldSettingsByProject}
              fieldValuesByTask={fieldValuesByTask}
              columns={[]}
              canManageColumns={false}
              canCreateTasks={canCreateTasks}
              projectOptions={projectOptions}
              cardProjects={cardProjects}
              resolveMoveRequest={handleResolveMove}
              onMoveBlocked={handleMoveBlocked}
              onCreateTask={handleInlineCreateTask}
              onOpenTask={onOpenTask}
              onSetGroupCollapsed={(group, collapsed) =>
                updateColumnPrefs(setSummaryColumnCollapsed(columnPrefs, group.key, collapsed))
              }
              onHideGroup={(group) =>
                updateColumnPrefs(setSummaryColumnHidden(columnPrefs, group.key, true))
              }
              onMove={(task, source, target) => {
                void handleMoveTask(task, source, target);
              }}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

interface SummaryScopePickerProps {
  readonly workspaces: readonly WorkspaceDto[];
  readonly catalog: Readonly<Record<string, readonly ProjectDto[]>>;
  readonly catalogLoaded: boolean;
  readonly selection: SummarySelection;
  readonly activeProjectIdsByWorkspace: Readonly<Record<string, readonly string[]>>;
  readonly selectedProjectCount: number;
  readonly onToggleWorkspace: (workspaceId: string) => void;
  readonly onToggleProject: (projectId: string) => void;
  readonly onSelectAllProjects: () => void;
  readonly onClearAllToExplicit: () => void;
}

function SummaryScopePicker({
  workspaces,
  catalog,
  catalogLoaded,
  selection,
  activeProjectIdsByWorkspace,
  selectedProjectCount,
  onToggleWorkspace,
  onToggleProject,
  onSelectAllProjects,
  onClearAllToExplicit,
}: SummaryScopePickerProps) {
  const allActiveIds = selection.workspaceIds.flatMap(
    (workspaceId) => activeProjectIdsByWorkspace[workspaceId] ?? [],
  );
  return (
    <PopoverMenu
      label="Пространства и проекты"
      title="Пространства и проекты"
      triggerClassName="ghost small summary-scope-trigger"
      triggerContent={
        <>
          <NavIcon name="summary" size={16} />
          <span className="summary-scope-trigger-label">Пространства и проекты</span>
          <span className="badge" aria-hidden="true">
            {selectedProjectCount}
          </span>
        </>
      }
      panelClassName="compact-popover-panel summary-scope-panel"
      panelLabel="Выбор пространств и проектов для сводной"
    >
      {() => (
        <div className="summary-scope">
          <div className="summary-scope-head">
            <strong>Пространства и проекты</strong>
            <span className="muted small">
              {selectedProjectCount} из {allActiveIds.length}
            </span>
          </div>
          {!catalogLoaded ? <p className="muted small">Загрузка проектов…</p> : null}
          <label className="checkbox summary-scope-all">
            <input
              type="checkbox"
              checked={selection.projectSelection === "all"}
              onChange={(event) => {
                if (event.target.checked) {
                  onSelectAllProjects();
                } else {
                  onClearAllToExplicit();
                }
              }}
            />
            <span>Все проекты в выбранных пространствах</span>
          </label>
          <div className="summary-scope-list">
            {workspaces.map((item) => {
              const projects = (catalog[item.id] ?? []).filter(
                (project) => project.archivedAt === null,
              );
              const workspaceSelected = selection.workspaceIds.includes(item.id);
              const workspaceLocked = workspaceSelected && selection.workspaceIds.length <= 1;
              return (
                <div className="summary-scope-workspace" key={item.id}>
                  <label className="checkbox summary-scope-workspace-toggle">
                    <input
                      type="checkbox"
                      checked={workspaceSelected}
                      disabled={workspaceLocked}
                      onChange={() => onToggleWorkspace(item.id)}
                    />
                    <span className="summary-scope-workspace-name">
                      {displayWorkspaceName(item)}
                    </span>
                    <span className={`badge kind-${item.kind}`}>
                      {item.kind === "team" ? "команда" : "личное"}
                    </span>
                    <span className="item-prefix">{projects.length}</span>
                  </label>
                  {workspaceSelected && projects.length > 0 ? (
                    <div className="summary-scope-projects">
                      {projects.map((project) => {
                        const checked =
                          selection.projectSelection === "all" ||
                          selection.projectSelection.includes(project.id);
                        return (
                          <label className="checkbox summary-scope-project" key={project.id}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => onToggleProject(project.id)}
                            />
                            <span
                              className="project-dot"
                              style={{ background: project.color ?? undefined }}
                              aria-hidden="true"
                            />
                            <span className="summary-scope-project-name">{project.name}</span>
                            <span className="item-prefix">{project.prefix}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : null}
                  {workspaceSelected && projects.length === 0 && catalogLoaded ? (
                    <p className="muted small summary-scope-empty">
                      Нет доступных активных проектов.
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </PopoverMenu>
  );
}

interface SummaryColumnsMenuProps {
  readonly columns: WorkspaceSummaryBoardDto["columns"];
  readonly prefs: SummaryColumnPrefs;
  readonly onSetCollapsed: (columnKey: string, collapsed: boolean) => void;
  readonly onSetHidden: (columnKey: string, hidden: boolean) => void;
  readonly onShowAll: () => void;
}

function SummaryColumnsMenu({
  columns,
  prefs,
  onSetCollapsed,
  onSetHidden,
  onShowAll,
}: SummaryColumnsMenuProps) {
  const visibleCount = columns.filter((column) => !prefs.hidden.includes(column.key)).length;
  return (
    <PopoverMenu
      label="Колонки сводной"
      title="Колонки сводной"
      triggerClassName="ghost small summary-columns-trigger"
      triggerContent={
        <>
          <NavIcon name="columns" size={16} />
          <span className="summary-columns-trigger-label">Колонки</span>
          {prefs.hidden.length > 0 ? (
            <span className="badge" aria-hidden="true">
              {prefs.hidden.length}
            </span>
          ) : null}
        </>
      }
      panelClassName="compact-popover-panel summary-columns-panel"
      panelLabel="Настройка колонок сводной"
    >
      {() => (
        <div className="summary-columns">
          <div className="summary-scope-head">
            <strong>Колонки сводной</strong>
            <span className="muted small">
              {visibleCount} из {columns.length}
            </span>
          </div>
          {prefs.hidden.length > 0 ? (
            <button type="button" className="ghost small" onClick={onShowAll}>
              Показать все колонки
            </button>
          ) : null}
          {columns.length === 0 ? (
            <p className="muted small">Колонок пока нет.</p>
          ) : (
            <div className="summary-columns-list">
              {columns.map((column) => {
                const hidden = prefs.hidden.includes(column.key);
                const collapsed = prefs.collapsed.includes(column.key);
                return (
                  <div className="summary-columns-row" key={column.key}>
                    <span
                      className="column-color"
                      style={{ background: column.color ?? undefined }}
                      aria-hidden="true"
                    />
                    <span className="summary-columns-name" title={column.title}>
                      {column.title}
                    </span>
                    <span className="count">{column.tasks.length}</span>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={hidden}
                      aria-label={
                        collapsed
                          ? `Развернуть колонку «${column.title}»`
                          : `Свернуть колонку «${column.title}»`
                      }
                      onClick={() => onSetCollapsed(column.key, !collapsed)}
                    >
                      {collapsed ? "Развернуть" : "Свернуть"}
                    </button>
                    <button
                      type="button"
                      className="ghost small"
                      aria-label={
                        hidden
                          ? `Показать колонку «${column.title}»`
                          : `Скрыть колонку «${column.title}»`
                      }
                      onClick={() => onSetHidden(column.key, !hidden)}
                    >
                      {hidden ? "Показать" : "Скрыть"}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </PopoverMenu>
  );
}
