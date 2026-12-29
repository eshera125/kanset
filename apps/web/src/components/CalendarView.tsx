import { useState } from "react";
import type { ProjectDto, TaskDto } from "@kanset/shared";
import {
  addMonths,
  buildMonthGrid,
  calendarAgendaGroups,
  formatMonthLabel,
  monthOfDate,
  splitCalendarTasks,
  todayIsoDate,
  WEEKDAY_LABELS_MONDAY,
  type CalendarMonth,
} from "../lib/calendar";
import { formatDueDate, formatDueTime, isDueDateOverdue } from "../lib/format";
import { NavIcon } from "./NavIcons";

interface CalendarViewProps {
  tasks: TaskDto[];
  loading: boolean;
  error: string | null;
  projects: ProjectDto[];
  multiProject: boolean;
  savedViewName?: string | null;
  onOpenTask: (taskId: string) => void;
  onRetry: () => void;
}

export function CalendarView({
  tasks,
  loading,
  error,
  projects,
  multiProject,
  savedViewName,
  onOpenTask,
  onRetry,
}: CalendarViewProps) {
  const [month, setMonth] = useState<CalendarMonth>(() => monthOfDate(null));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const today = todayIsoDate();
  const grid = buildMonthGrid(month, { todayIso: today });
  const { scheduled, unscheduled } = splitCalendarTasks(tasks);
  const tasksByDate = new Map(scheduled.map((group) => [group.date, group.tasks]));
  const agendaGroups = calendarAgendaGroups(scheduled, month, selectedDate);
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const monthTaskCount = scheduled
    .filter((group) =>
      group.date.startsWith(`${month.year}-${String(month.month).padStart(2, "0")}-`),
    )
    .reduce((total, group) => total + group.tasks.length, 0);

  const goToToday = () => {
    setSelectedDate(null);
    setMonth(monthOfDate(today));
  };

  if (loading && tasks.length === 0) {
    return (
      <div className="state-wrap">
        <div className="state-card">Загрузка календаря…</div>
      </div>
    );
  }

  if (error && tasks.length === 0) {
    return (
      <div className="banner error">
        <span>{error}</span>
        <button type="button" className="ghost small" onClick={onRetry}>
          Повторить
        </button>
      </div>
    );
  }

  if (!loading && !error && tasks.length === 0) {
    return (
      <div className="calendar-view">
        {savedViewName ? (
          <div className="banner muted-banner">
            <span>Представление: {savedViewName}</span>
          </div>
        ) : null}
        <div className="state-wrap">
          <div className="state-card">
            Задач пока нет. Создайте задачу со сроком, чтобы увидеть её в календаре.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="calendar-view">
      {savedViewName ? (
        <div className="banner muted-banner">
          <span>Представление: {savedViewName}</span>
        </div>
      ) : null}
      {error ? (
        <div className="banner error">
          <span>{error}</span>
          <button type="button" className="ghost small" onClick={onRetry}>
            Повторить
          </button>
        </div>
      ) : null}
      <div className="calendar-toolbar">
        <div className="calendar-nav">
          <button
            type="button"
            className="icon-button"
            aria-label="Предыдущий месяц"
            title="Предыдущий месяц"
            onClick={() => {
              setSelectedDate(null);
              setMonth((current) => addMonths(current, -1));
            }}
          >
            <NavIcon name="chevron-left" size={16} />
          </button>
          <h2 className="calendar-month-label" aria-live="polite">
            {formatMonthLabel(month)}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Следующий месяц"
            title="Следующий месяц"
            onClick={() => {
              setSelectedDate(null);
              setMonth((current) => addMonths(current, 1));
            }}
          >
            <NavIcon name="chevron-right" size={16} />
          </button>
          <button type="button" className="ghost small" onClick={goToToday}>
            Сегодня
          </button>
        </div>
        <span className="muted small">
          Задач со сроком в месяце: {monthTaskCount}
          {loading ? " · обновление…" : ""}
        </span>
      </div>

      {scheduled.length === 0 ? (
        <div className="banner muted-banner">
          <span>У задач пока нет сроков для отображения в календаре.</span>
        </div>
      ) : null}

      <div className="calendar-weekdays" aria-hidden="true">
        {WEEKDAY_LABELS_MONDAY.map((label) => (
          <span key={label} className="calendar-weekday">
            {label}
          </span>
        ))}
      </div>

      <div className="calendar-grid" role="list" aria-label={formatMonthLabel(month)}>
        {grid.map((cell) => {
          const dayTasks = tasksByDate.get(cell.date) ?? [];
          const cellClass = [
            "calendar-day",
            cell.inMonth ? "" : "outside",
            cell.isToday ? "today" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <div key={cell.date} className={cellClass} role="listitem">
              <span className="calendar-day-number" aria-label={cell.date}>
                {cell.day}
              </span>
              <button
                type="button"
                className="calendar-day-select"
                aria-label={`${cell.date}, задач: ${dayTasks.length}`}
                aria-pressed={selectedDate === cell.date}
                onClick={() => {
                  setSelectedDate((current) => (current === cell.date ? null : cell.date));
                  if (!cell.inMonth) {
                    setMonth({ year: cell.year, month: cell.month });
                  }
                }}
              >
                <span>{cell.day}</span>
                {dayTasks.length > 0 ? (
                  <span className="calendar-day-count">{dayTasks.length}</span>
                ) : null}
              </button>
              <div className="calendar-day-tasks">
                {dayTasks.map((task) => {
                  const time = formatDueTime(task.dueTime);
                  const projectName = multiProject
                    ? (projectNames.get(task.projectId) ?? "Проект недоступен")
                    : "";
                  return (
                    <button
                      key={task.id}
                      type="button"
                      className={`calendar-task priority-${task.priority}${
                        !task.completedAt && isDueDateOverdue(task.dueDate, task.dueTime)
                          ? " calendar-task-overdue"
                          : ""
                      }`}
                      title={`${task.humanId} ${task.title} · ${formatDueDate(task.dueDate, task.dueTime)}`}
                      onClick={() => onOpenTask(task.id)}
                    >
                      {time ? <span className="calendar-task-time">{time}</span> : null}
                      {projectName ? (
                        <span className="calendar-task-project">{projectName}</span>
                      ) : null}
                      <span className="calendar-task-title">{task.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <section className="calendar-agenda calendar-mobile-agenda" aria-label="Задачи календаря">
        <h3>{selectedDate ? formatDueDate(selectedDate, null) : "Задачи месяца"}</h3>
        {agendaGroups.length === 0 ? (
          <p className="muted small">Задач за этот период нет.</p>
        ) : (
          <ul className="calendar-event-list">
            {agendaGroups.map((group) => (
              <li key={group.date} className="calendar-event-group">
                <h4 className="calendar-event-group-date">{formatDueDate(group.date, null)}</h4>
                {group.tasks.map((task) => (
                  <button
                    key={task.id}
                    type="button"
                    className={`calendar-task calendar-agenda-task${
                      !task.completedAt && isDueDateOverdue(task.dueDate, task.dueTime)
                        ? " calendar-task-overdue"
                        : ""
                    }`}
                    onClick={() => onOpenTask(task.id)}
                  >
                    <span className="calendar-task-time">
                      {formatDueTime(task.dueTime) || "Весь день"}
                    </span>
                    <span className="calendar-task-title">{task.title}</span>
                  </button>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="calendar-agenda">
        <h3>Задачи без срока</h3>
        {unscheduled.length === 0 ? (
          <p className="muted small">Все задачи имеют срок.</p>
        ) : (
          <ul className="calendar-undated-list">
            {unscheduled.map((task) => (
              <li key={task.id}>
                <button type="button" className="link-button" onClick={() => onOpenTask(task.id)}>
                  {task.humanId} — {task.title}
                  {multiProject
                    ? ` · ${projectNames.get(task.projectId) ?? "Проект недоступен"}`
                    : ""}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
