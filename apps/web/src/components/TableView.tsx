import type { CSSProperties } from "react";
import {
  TASK_SORT_FIELDS,
  type ColumnDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type SortDirection,
  type TagDto,
  type TaskDto,
  type TaskListResponse,
  type TaskSortField,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { activeFilterCount, resetTaskFilters } from "../lib/filters";
import { formatDateTime, formatDueDate, isDueDateOverdue, TASK_SORT_LABELS } from "../lib/format";
import {
  mobileTableColumns,
  mobileTableProjectOrder,
  PRIORITY_LABELS,
  resolveTableColumns,
  type TableColumnKey,
} from "../lib/view-utils";
import { DetailsMenu } from "./DetailsMenu";
import { TaskFilterBar } from "./TaskFilterBar";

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
  fieldSettings?: readonly ProjectFieldSettingDto[];
  multiProject?: boolean;
  members: WorkspaceMemberDto[];
  tags: TagDto[];
  onFiltersChange: (filters: ViewFiltersDto) => void;
  onSortChange: (sort: ViewSortDto[]) => void;
  onPageChange: (offset: number, limit: number) => void;
  onOpenTask: (taskId: string) => void;
  onRetry: () => void;
}

const TABLE_SORT_OPTIONS = TASK_SORT_FIELDS.map((field) => ({
  value: field,
  label: TASK_SORT_LABELS[field],
}));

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
  fieldSettings = [],
  multiProject = false,
  members,
  tags,
  onFiltersChange,
  onSortChange,
  onPageChange,
  onOpenTask,
  onRetry,
}: TableViewProps) {
  const memberNames = new Map(members.map((member) => [member.userId, member.displayName]));
  const columnNames = new Map(columns.map((column) => [column.id, column.name]));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const visibleColumns = resolveTableColumns(hiddenColumns, columnOrder);
  const mobileColumns = mobileTableColumns(visibleColumns);
  const projectOrder = {
    "--mobile-order": mobileTableProjectOrder(visibleColumns),
  } as CSSProperties;
  const mobileOrder = (key: TableColumnKey): CSSProperties =>
    ({
      "--mobile-order": mobileColumns.findIndex((column) => column.key === key) * 2,
    }) as CSSProperties;
  const colSpan = Math.max(visibleColumns.length + (multiProject ? 1 : 0), 1);
  const activeSort: ViewSortDto = sort[0] ?? { field: "position", direction: "asc" };
  const total = result?.total ?? 0;
  const page = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));

  const renderCell = (key: TableColumnKey, task: TaskDto) => {
    switch (key) {
      case "humanId":
        return <span className="human-id">{task.humanId}</span>;
      case "title":
        return <span className="table-title">{task.title}</span>;
      case "status":
        return columnNames.get(task.columnId) ?? "Колонка недоступна";
      case "priority":
        return task.priority === "none" ? (
          <span className="muted">—</span>
        ) : (
          <span className={`chip priority-${task.priority}`}>{PRIORITY_LABELS[task.priority]}</span>
        );
      case "assignees":
        return task.assignees.length > 0
          ? task.assignees.map((id) => memberNames.get(id) ?? "Неизвестный участник").join(", ")
          : "—";
      case "responsible":
        return task.responsible
          ? (memberNames.get(task.responsible) ?? "Неизвестный участник")
          : "Не назначен";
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
        if (!task.dueDate) {
          return "—";
        }
        return (
          <span
            className={
              !task.completedAt && isDueDateOverdue(task.dueDate, task.dueTime)
                ? "due-overdue"
                : undefined
            }
          >
            {formatDueDate(task.dueDate, task.dueTime)}
          </span>
        );
      case "updatedAt":
        return formatDateTime(task.updatedAt);
      default:
        return "—";
    }
  };

  return (
    <div className="table-view">
      <div className="table-toolbar">
        <TaskFilterBar
          filters={filters}
          columns={columns}
          members={members}
          tags={tags}
          fieldSettings={fieldSettings}
          disabled={multiProject}
          onChange={onFiltersChange}
          sort={activeSort}
          sortOptions={TABLE_SORT_OPTIONS}
          onSortChange={(next) => onSortChange([next])}
        />
        <DetailsMenu className="toolbar-menu">
          <summary
            className="icon-button toolbar-icon-btn"
            aria-label="Сортировка"
            title="Сортировка"
            data-tooltip="Сортировка"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
              <path
                d="M7 4v14l-3-3-1.4 1.4L8 21.8l5.4-5.4L12 15l-3 3V4H7Zm10 16V6l3 3 1.4-1.4L16 2.2l-5.4 5.4L12 9l3-3v14h2Z"
                fill="currentColor"
              />
            </svg>
          </summary>
          <div className="toolbar-menu-content">
            <label className="inline-field">
              <span>Поле</span>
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
        </DetailsMenu>
      </div>

      {error ? (
        <div className="banner error">
          <span>{error}</span>
          <button type="button" className="ghost small" onClick={onRetry}>
            Повторить
          </button>
        </div>
      ) : null}

      <p className="table-scroll-hint muted small">Прокрутите таблицу по горизонтали →</p>
      <div className="table-scroll-container">
        <div
          className="table-wrap"
          tabIndex={0}
          aria-label="Таблица задач: горизонтальная прокрутка"
        >
          <table>
            <thead>
              <tr>
                {multiProject ? (
                  <th className="table-project" style={projectOrder}>
                    Проект
                  </th>
                ) : null}
                {visibleColumns.map((column) => (
                  <th key={column.key} style={mobileOrder(column.key)}>
                    {column.label}
                  </th>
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
                    <td className="table-project" style={projectOrder}>
                      {projectNames.get(task.projectId) ?? "Проект недоступен"}
                    </td>
                  ) : null}
                  {visibleColumns.map((column) => (
                    <td key={column.key} style={mobileOrder(column.key)}>
                      {renderCell(column.key, task)}
                    </td>
                  ))}
                </tr>
              ))}
              {!loading && !error && (result?.tasks.length ?? 0) === 0 ? (
                <tr>
                  <td className="table-empty" colSpan={colSpan}>
                    <span>Задач не найдено.</span>
                    {!multiProject && activeFilterCount(filters) > 0 ? (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="ghost small"
                          onClick={() => onFiltersChange(resetTaskFilters())}
                        >
                          Сбросить фильтры
                        </button>
                      </>
                    ) : null}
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
