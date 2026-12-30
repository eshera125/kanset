import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ARCHIVED_FILTERS,
  TASK_PRIORITIES,
  TASK_SORT_FIELDS,
  type ArchivedFilter,
  type ProjectDto,
  type SortDirection,
  type TaskDto,
  type TaskListResponse,
  type TaskPriority,
  type TaskSortField,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { api } from "../api";
import { buildMyTasksParams } from "../lib/query";
import { errorMessage } from "../lib/errors";
import { formatDateTime, formatDueDate, isDueDateOverdue, TASK_SORT_LABELS } from "../lib/format";
import { ARCHIVED_LABELS, PRIORITY_LABELS } from "../lib/view-utils";

interface MyTasksViewProps {
  workspace: WorkspaceDto;
  projects: ProjectDto[];
  refreshToken: number;
  archivedFilter?: ArchivedFilter;
  onArchivedFilterChange?: (archived: ArchivedFilter) => void;
  resetFiltersNonce?: number;
  banners?: ReactNode;
  onOpenTask: (taskId: string) => void;
}

const DEFAULT_SORT: ViewSortDto = { field: "updatedAt", direction: "desc" };

export function MyTasksView({
  workspace,
  projects,
  refreshToken,
  archivedFilter,
  onArchivedFilterChange,
  resetFiltersNonce = 0,
  banners,
  onOpenTask,
}: MyTasksViewProps) {
  const [filters, setFilters] = useState<ViewFiltersDto>({
    archived: archivedFilter ?? "active",
  });
  const handledResetNonceRef = useRef(resetFiltersNonce);
  const [sort, setSort] = useState<ViewSortDto[]>([DEFAULT_SORT]);
  const [searchDraft, setSearchDraft] = useState("");
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<TaskListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [members, setMembers] = useState<WorkspaceMemberDto[]>([]);
  const [retryToken, setRetryToken] = useState(0);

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
  }, [workspace.id]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const params = buildMyTasksParams(workspace.id, filters, sort, limit, offset);
    api
      .myTasks(params)
      .then((data) => {
        if (!cancelled) {
          setResult(data);
        }
      })
      .catch((caught) => {
        if (!cancelled) {
          setResult(null);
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
  }, [workspace.id, filters, sort, limit, offset, refreshToken, retryToken]);

  useEffect(() => {
    if (!archivedFilter) {
      return;
    }
    setFilters((current) =>
      current.archived === archivedFilter ? current : { ...current, archived: archivedFilter },
    );
    setOffset(0);
  }, [archivedFilter]);

  useEffect(() => {
    if (!resetFiltersNonce || handledResetNonceRef.current === resetFiltersNonce) {
      return;
    }
    handledResetNonceRef.current = resetFiltersNonce;
    setSearchDraft("");
    setFilters({ archived: "active" });
    setOffset(0);
    onArchivedFilterChange?.("active");
  }, [resetFiltersNonce, onArchivedFilterChange]);

  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const activeSort: ViewSortDto = sort[0] ?? DEFAULT_SORT;
  const total = result?.total ?? 0;
  const page = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));

  const updateFilters = (patch: Partial<ViewFiltersDto>) => {
    setFilters((current) => ({ ...current, ...patch }));
    if (patch.archived) {
      onArchivedFilterChange?.(patch.archived);
    }
    setOffset(0);
  };

  const renderTags = (task: TaskDto) => {
    if (task.tags.length === 0) {
      return "—";
    }
    return (
      <span className="chip-row">
        {task.tags.map((tag) => (
          <span key={tag.id} className="chip tag" style={{ borderColor: tag.color ?? undefined }}>
            {tag.name}
          </span>
        ))}
      </span>
    );
  };

  return (
    <section className="my-tasks-view">
      <header className="topbar">
        <div>
          <h1 className="project-title">Мои задачи</h1>
        </div>
      </header>
      {banners}
      <div className="table-toolbar">
        <form
          className="search-form"
          onSubmit={(event) => {
            event.preventDefault();
            updateFilters({ search: searchDraft.trim() || undefined });
          }}
        >
          <input
            type="search"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder="Поиск по моим задачам"
            aria-label="Поиск по моим задачам"
          />
          <button type="submit" className="ghost small">
            Найти
          </button>
        </form>
        <label className="inline-field">
          <span>Приоритет</span>
          <select
            value={filters.priorities?.[0] ?? ""}
            onChange={(event) =>
              updateFilters({
                priorities: event.target.value ? [event.target.value as TaskPriority] : undefined,
              })
            }
          >
            <option value="">Все</option>
            {TASK_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABELS[priority]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Архив</span>
          <select
            value={filters.archived ?? "active"}
            onChange={(event) => updateFilters({ archived: event.target.value as ArchivedFilter })}
          >
            {ARCHIVED_FILTERS.map((value) => (
              <option key={value} value={value}>
                {ARCHIVED_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Сортировка</span>
          <select
            value={activeSort.field}
            onChange={(event) =>
              setSort([
                { field: event.target.value as TaskSortField, direction: activeSort.direction },
              ])
            }
          >
            {TASK_SORT_FIELDS.map((field) => (
              <option key={field} value={field}>
                {TASK_SORT_LABELS[field]}
              </option>
            ))}
          </select>
        </label>
        <select
          aria-label="Направление сортировки"
          value={activeSort.direction}
          onChange={(event) =>
            setSort([{ field: activeSort.field, direction: event.target.value as SortDirection }])
          }
        >
          <option value="asc">По возрастанию</option>
          <option value="desc">По убыванию</option>
        </select>
        <button
          type="button"
          className="ghost small"
          onClick={() => {
            setSearchDraft("");
            setFilters({ archived: filters.archived ?? "active" });
            setOffset(0);
          }}
        >
          Сбросить фильтры
        </button>
      </div>

      {error ? (
        <div className="banner error">
          <span>{error}</span>
          <button
            type="button"
            className="ghost small"
            onClick={() => setRetryToken((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      ) : null}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Проект</th>
              <th>ID</th>
              <th>Задача</th>
              <th>Приоритет</th>
              <th>Срок</th>
              <th>Назначенные</th>
              <th>Ответственный</th>
              <th>Теги</th>
              <th>Обновлено</th>
            </tr>
          </thead>
          <tbody>
            {result?.tasks.map((task) => (
              <tr
                key={task.id}
                className="task-row"
                tabIndex={0}
                onClick={() => onOpenTask(task.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpenTask(task.id);
                  }
                }}
              >
                <td>{projectNames.get(task.projectId) ?? "Проект недоступен"}</td>
                <td>
                  <span className="human-id">{task.humanId}</span>
                </td>
                <td>
                  <span className="table-title">{task.title}</span>
                </td>
                <td>
                  {task.priority === "none" ? (
                    <span className="muted">—</span>
                  ) : (
                    <span className={`chip priority-${task.priority}`}>
                      {PRIORITY_LABELS[task.priority]}
                    </span>
                  )}
                </td>
                <td>
                  {task.dueDate ? (
                    <span
                      className={
                        !task.completedAt && isDueDateOverdue(task.dueDate, task.dueTime)
                          ? "due-overdue"
                          : undefined
                      }
                    >
                      {formatDueDate(task.dueDate, task.dueTime)}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td>
                  {task.assignees.length > 0
                    ? task.assignees
                        .map((id) => memberNames.get(id) ?? "Неизвестный участник")
                        .join(", ")
                    : "—"}
                </td>
                <td>
                  {task.responsible
                    ? (memberNames.get(task.responsible) ?? "Неизвестный участник")
                    : "—"}
                </td>
                <td>{renderTags(task)}</td>
                <td>{formatDateTime(task.updatedAt)}</td>
              </tr>
            ))}
            {!loading && !error && (result?.tasks.length ?? 0) === 0 ? (
              <tr>
                <td className="table-empty" colSpan={9}>
                  Назначенных задач не найдено.
                </td>
              </tr>
            ) : null}
            {loading && result === null ? (
              <tr>
                <td className="table-empty" colSpan={9}>
                  Загрузка задач…
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <footer className="pagination">
        <span className="muted small">
          Всего: {total} · страница {page} из {pageCount}
        </span>
        <div className="pagination-controls">
          <label className="inline-field">
            <span>На странице</span>
            <select
              value={limit}
              onChange={(event) => {
                setLimit(Number(event.target.value));
                setOffset(0);
              }}
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
          <button
            type="button"
            className="ghost small"
            disabled={offset <= 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - limit))}
          >
            Назад
          </button>
          <button
            type="button"
            className="ghost small"
            disabled={offset + limit >= total || loading}
            onClick={() => setOffset(offset + limit)}
          >
            Вперёд
          </button>
        </div>
      </footer>
    </section>
  );
}
