import { useEffect, useState } from "react";
import {
  ARCHIVED_FILTERS,
  TASK_PRIORITIES,
  TASK_SORT_FIELDS,
  type ArchivedFilter,
  type ColumnDto,
  type ProjectDto,
  type SortDirection,
  type TagDto,
  type TaskDto,
  type TaskListResponse,
  type TaskPriority,
  type TaskSortField,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { formatDateTime, formatDueDate, TASK_SORT_LABELS } from "../lib/format";
import {
  ARCHIVED_LABELS,
  PRIORITY_LABELS,
  resolveTableColumns,
  type TableColumnKey,
} from "../lib/view-utils";

interface TableViewProps {
  result: TaskListResponse | null;
  loading: boolean;
  error: string | null;
  filters: ViewFiltersDto;
  sort: ViewSortDto[];
  limit: number;
  offset: number;
  hiddenColumns: string[];
  columnOrder: string[];
  columns: ColumnDto[];
  projects?: ProjectDto[];
  multiProject?: boolean;
  members: WorkspaceMemberDto[];
  tags: TagDto[];
  onFiltersChange: (filters: ViewFiltersDto) => void;
  onSortChange: (sort: ViewSortDto[]) => void;
  onPageChange: (offset: number, limit: number) => void;
  onOpenTask: (taskId: string) => void;
  onRetry: () => void;
}

const firstValue = (values: readonly string[] | undefined): string => {
  const first = values?.[0];
  return first ?? "";
};

export function TableView({
  result,
  loading,
  error,
  filters,
  sort,
  limit,
  offset,
  hiddenColumns,
  columnOrder,
  columns,
  projects = [],
  multiProject = false,
  members,
  tags,
  onFiltersChange,
  onSortChange,
  onPageChange,
  onOpenTask,
  onRetry,
}: TableViewProps) {
  const [searchDraft, setSearchDraft] = useState(filters.search ?? "");
  useEffect(() => {
    setSearchDraft(filters.search ?? "");
  }, [filters.search]);

  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const columnNames = new Map(columns.map((column) => [column.id, column.name]));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const visibleColumns = resolveTableColumns(hiddenColumns, columnOrder);
  const colSpan = Math.max(visibleColumns.length + (multiProject ? 1 : 0), 1);
  const activeSort: ViewSortDto = sort[0] ?? { field: "position", direction: "asc" };
  const total = result?.total ?? 0;
  const page = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));

  const updateFilters = (patch: Partial<ViewFiltersDto>) => {
    onFiltersChange({ ...filters, ...patch });
  };

  const renderCell = (key: TableColumnKey, task: TaskDto) => {
    switch (key) {
      case "humanId":
        return <span className="human-id">{task.humanId}</span>;
      case "title":
        return <span className="table-title">{task.title}</span>;
      case "status":
        return columnNames.get(task.columnId) ?? (task.status || "—");
      case "priority":
        return task.priority === "none" ? (
          <span className="muted">—</span>
        ) : (
          <span className={`chip priority-${task.priority}`}>{PRIORITY_LABELS[task.priority]}</span>
        );
      case "assignees":
        return task.assignees.length > 0
          ? task.assignees.map((id) => memberNames.get(id) ?? id).join(", ")
          : "—";
      case "responsible":
        return task.responsible ? (memberNames.get(task.responsible) ?? task.responsible) : "—";
      case "tags":
        return task.tags.length > 0 ? (
          <span className="chip-row">
            {task.tags.map((tag) => (
              <span
                key={tag.id}
                className="chip tag"
                style={{ borderColor: tag.color ?? undefined }}
              >
                {tag.name}
              </span>
            ))}
          </span>
        ) : (
          "—"
        );
      case "dueDate":
        return formatDueDate(task.dueDate, task.dueTime);
      case "updatedAt":
        return formatDateTime(task.updatedAt);
      default:
        return "—";
    }
  };

  return (
    <div className="table-view">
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
            disabled={multiProject}
            onChange={(event) => setSearchDraft(event.target.value)}
            placeholder="Поиск по названию и описанию"
            aria-label="Поиск задач"
          />
          <button type="submit" className="ghost small" disabled={multiProject}>
            Найти
          </button>
        </form>
        <label className="inline-field">
          <span>Статус</span>
          <select
            value={firstValue(filters.statusIds)}
            disabled={multiProject}
            onChange={(event) =>
              updateFilters({ statusIds: event.target.value ? [event.target.value] : undefined })
            }
          >
            <option value="">Все</option>
            {columns.map((column) => (
              <option key={column.id} value={column.id}>
                {column.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Приоритет</span>
          <select
            value={firstValue(filters.priorities)}
            disabled={multiProject}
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
          <span>Назначенный</span>
          <select
            value={firstValue(filters.assigneeIds)}
            disabled={multiProject}
            onChange={(event) =>
              updateFilters({ assigneeIds: event.target.value ? [event.target.value] : undefined })
            }
          >
            <option value="">Все</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Ответственный</span>
          <select
            value={firstValue(filters.responsibleIds)}
            disabled={multiProject}
            onChange={(event) =>
              updateFilters({
                responsibleIds: event.target.value ? [event.target.value] : undefined,
              })
            }
          >
            <option value="">Все</option>
            <option value="none">Не назначен</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Тег</span>
          <select
            value={firstValue(filters.tagIds)}
            disabled={multiProject}
            onChange={(event) =>
              updateFilters({ tagIds: event.target.value ? [event.target.value] : undefined })
            }
          >
            <option value="">Все</option>
            {tags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Архив</span>
          <select
            value={filters.archived ?? "active"}
            disabled={multiProject}
            onChange={(event) => updateFilters({ archived: event.target.value as ArchivedFilter })}
          >
            {ARCHIVED_FILTERS.map((value) => (
              <option key={value} value={value}>
                {ARCHIVED_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="ghost small"
          disabled={multiProject}
          onClick={() => {
            setSearchDraft("");
            onFiltersChange({ archived: filters.archived ?? "active" });
          }}
        >
          Сбросить фильтры
        </button>
        <label className="inline-field">
          <span>Сортировка</span>
          <select
            value={activeSort.field}
            disabled={multiProject}
            onChange={(event) =>
              onSortChange([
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
          disabled={multiProject}
          onChange={(event) =>
            onSortChange([
              { field: activeSort.field, direction: event.target.value as SortDirection },
            ])
          }
        >
          <option value="asc">По возрастанию</option>
          <option value="desc">По убыванию</option>
        </select>
      </div>

      {error ? (
        <div className="banner error">
          <span>{error}</span>
          <button type="button" className="ghost small" onClick={onRetry}>
            Повторить
          </button>
        </div>
      ) : null}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {multiProject ? <th>Проект</th> : null}
              {visibleColumns.map((column) => (
                <th key={column.key}>{column.label}</th>
              ))}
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
                {multiProject ? (
                  <td>{projectNames.get(task.projectId) ?? task.projectId}</td>
                ) : null}
                {visibleColumns.map((column) => (
                  <td key={column.key}>{renderCell(column.key, task)}</td>
                ))}
              </tr>
            ))}
            {!loading && !error && (result?.tasks.length ?? 0) === 0 ? (
              <tr>
                <td className="table-empty" colSpan={colSpan}>
                  Задач не найдено.
                </td>
              </tr>
            ) : null}
            {loading && result === null ? (
              <tr>
                <td className="table-empty" colSpan={colSpan}>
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
            <select value={limit} onChange={(event) => onPageChange(0, Number(event.target.value))}>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
          <button
            type="button"
            className="ghost small"
            disabled={offset <= 0 || loading}
            onClick={() => onPageChange(Math.max(0, offset - limit), limit)}
          >
            Назад
          </button>
          <button
            type="button"
            className="ghost small"
            disabled={offset + limit >= total || loading}
            onClick={() => onPageChange(offset + limit, limit)}
          >
            Вперёд
          </button>
        </div>
      </footer>
    </div>
  );
}
