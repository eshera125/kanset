import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  TASK_SORT_FIELDS,
  type BoardDto,
  type BoardGroupDto,
  type BoardMoveRequest,
  type ColumnDto,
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
import { TASK_SORT_LABELS } from "../lib/format";
import { buildSummaryBoardParams } from "../lib/query";
import {
  resolveSummaryCreateTask,
  resolveSummaryMoveRequest,
  summaryBoardCanCreateTasks,
  summaryBoardCardProjects,
  summaryBoardFieldSettings,
  summaryBoardPermissionsByProject,
  summaryBoardProjectName,
  summaryBoardProjectOptions,
} from "../lib/summary-board";
import { applyViewToBoard, resolveTaskFlagsByProject } from "../lib/view-utils";
import { BoardView } from "./BoardView";
import { TaskFilterBar } from "./TaskFilterBar";

interface SummaryBoardWorkspaceProps {
  readonly workspace: WorkspaceDto;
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

export function SummaryBoardWorkspace({
  workspace,
  refreshToken,
  onOpenTask,
  onCreateProject,
  filtersOpen,
  onFiltersOpenChange,
  onActiveFilterCountChange,
}: SummaryBoardWorkspaceProps) {
  const [board, setBoard] = useState<WorkspaceSummaryBoardDto | null>(null);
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
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getSummaryBoard(workspace.id, buildSummaryBoardParams(filters.archived))
      .then((data) => {
        if (!cancelled) {
          setBoard(data);
        }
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
  }, [workspace.id, filters.archived, refreshToken, localRefresh]);

  useEffect(() => {
    let cancelled = false;
    api
      .listWorkspaceMembers(workspace.id)
      .then((list) => {
        if (!cancelled) {
          setMembers(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMembers([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, refreshToken]);

  const projects = board?.projects ?? [];
  const currentUserId = projects[0]?.permissions.userId ?? "";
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
  const pseudoBoard = useMemo<BoardDto | null>(() => {
    if (!board) {
      return null;
    }
    return {
      projectId: `summary:${workspace.id}`,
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
        hidden: column.hidden,
        tasks: column.tasks,
      })),
    };
  }, [board, workspace.id]);
  const displayedGroups = pseudoBoard
    ? applyViewToBoard(pseudoBoard, null, true, { filters, sort, fieldValuesByTask })
    : [];

  const handleInlineCreateTask = async (
    group: BoardGroupDto,
    title: string,
    projectId?: string,
  ): Promise<void> => {
    const catalog = board?.projects ?? [];
    const targetProjectId =
      projectId ?? catalog.find((project) => project.permissions.projectFlags.edit_tasks)?.id;
    const project = catalog.find((item) => item.id === targetProjectId);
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
      projects: catalog,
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
      {loading && !board ? (
        <div className="state-wrap">
          <div className="state-card">Загрузка сводной доски…</div>
        </div>
      ) : null}
      {!loading && board && board.projects.length === 0 ? (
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
      {board && board.projects.length > 0 ? (
        <>
          <header className="summary-compact-header">
            <h1 className="summary-compact-title">Сводная</h1>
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
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
                <path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z" fill="currentColor" />
              </svg>
              {filterCount > 0 ? (
                <span className="filter-badge" aria-hidden="true">
                  {filterCount}
                </span>
              ) : null}
            </button>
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
          {board.columns.length === 0 ? (
            <div className="state-wrap">
              <div className="state-card">В доступных проектах нет колонок.</div>
            </div>
          ) : (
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
              onMove={(task, source, target) => {
                void handleMoveTask(task, source, target);
              }}
            />
          )}
        </>
      ) : null}
    </section>
  );
}
