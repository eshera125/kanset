import { useEffect, useRef, useState } from "react";
import type {
  CalendarEventDto,
  CalendarSubscriptionDto,
  CalendarSubscriptionWarningDto,
  WorkspaceDto,
} from "@kanset/shared";
import { api } from "../api";
import {
  addMonths,
  buildCalendarEventsQuery,
  buildMonthGrid,
  calendarAgendaGroups,
  calendarEventKindLabel,
  calendarWarningMessage,
  countEventsInMonth,
  formatCalendarEventShortTime,
  formatCalendarEventTime,
  formatMonthLabel,
  groupCalendarEventsByDay,
  isCalendarTaskOverdue,
  monthGridRange,
  monthOfDate,
  safeCalendarColor,
  safeCalendarEventUrl,
  todayIsoDate,
  WEEKDAY_LABELS_MONDAY,
  type CalendarMonth,
} from "../lib/calendar";
import { errorMessage } from "../lib/errors";
import { formatDueDate } from "../lib/format";
import { CalendarSettingsDialog } from "./CalendarSettingsDialog";
import { NavIcon } from "./NavIcons";

interface WorkspaceCalendarProps {
  workspace: WorkspaceDto;
  refreshToken?: number;
  onOpenTask: (taskId: string) => void;
  onOpenSettings?: () => void;
}

export function WorkspaceCalendar({
  workspace,
  refreshToken = 0,
  onOpenTask,
  onOpenSettings,
}: WorkspaceCalendarProps) {
  const [month, setMonth] = useState<CalendarMonth>(() => monthOfDate(null));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [events, setEvents] = useState<CalendarEventDto[]>([]);
  const [warnings, setWarnings] = useState<CalendarSubscriptionWarningDto[]>([]);
  const [eventsKey, setEventsKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<CalendarSubscriptionDto[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const pendingRefreshRef = useRef(false);

  const today = todayIsoDate();
  const grid = buildMonthGrid(month, { todayIso: today });
  const range = monthGridRange(month, { todayIso: today });
  const rangeKey = `${workspace.id}:${range.from}:${range.to}`;

  useEffect(() => {
    if (workspace.kind !== "team") {
      setEvents([]);
      setWarnings([]);
      setEventsKey(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const refresh = pendingRefreshRef.current;
    pendingRefreshRef.current = false;
    setLoading(true);
    setError(null);
    api
      .getCalendarEvents(
        buildCalendarEventsQuery({
          from: range.from,
          to: range.to,
          workspaceId: workspace.id,
          refresh,
        }),
      )
      .then((response) => {
        if (cancelled) {
          return;
        }
        setEvents(response.events);
        setWarnings(response.warnings);
        setEventsKey(rangeKey);
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        setEvents([]);
        setWarnings([]);
        setEventsKey(rangeKey);
        setError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    workspace.id,
    workspace.kind,
    range.from,
    range.to,
    rangeKey,
    refreshNonce,
    reloadVersion,
    refreshToken,
  ]);

  useEffect(() => {
    if (workspace.kind !== "team") {
      return;
    }
    let cancelled = false;
    api
      .listSubscriptions()
      .then((list) => {
        if (!cancelled) {
          setSubscriptions(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSubscriptions([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, workspace.kind, reloadVersion, refreshToken]);

  const eventsLoaded = eventsKey === rangeKey;
  const visibleEvents = eventsLoaded ? events : [];
  const visibleWarnings = eventsLoaded ? warnings : [];
  const dayGroups = groupCalendarEventsByDay(visibleEvents, range);
  const agendaGroups = calendarAgendaGroups(dayGroups, month, selectedDate);
  const eventsByDate = new Map(dayGroups.map((group) => [group.date, group.events]));
  const monthEventCount = countEventsInMonth(dayGroups, month);
  const subscriptionNames = new Map(
    subscriptions.map((subscription) => [subscription.id, subscription.name]),
  );

  const handleRefresh = () => {
    pendingRefreshRef.current = true;
    setRefreshNonce((value) => value + 1);
  };

  if (workspace.kind !== "team") {
    return (
      <section className="state-wrap">
        <div className="state-card">
          Календарь доступен только в командном пространстве: личные данные не хранятся на сервере.
        </div>
      </section>
    );
  }

  const renderEventCard = (event: CalendarEventDto) => {
    const accent = safeCalendarColor(event.color);
    const url = event.kind === "external" ? safeCalendarEventUrl(event.url) : null;
    const time = formatCalendarEventTime(event);
    const tooltip = [time, event.title, event.description?.trim(), event.location?.trim()]
      .filter((part): part is string => Boolean(part))
      .join(" · ");
    const className = [
      "calendar-task",
      "calendar-event",
      `kind-${event.kind}`,
      event.allDay ? "all-day" : "",
      accent ? "has-color" : "",
      isCalendarTaskOverdue(event) ? "calendar-task-overdue" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const style = accent ? { borderLeftColor: accent } : undefined;
    const content = (
      <>
        {time ? <span className="calendar-event-time">{time}</span> : null}
        <span className="calendar-event-title">{event.title}</span>
        <span className={`calendar-event-badge kind-${event.kind}`}>
          {calendarEventKindLabel(event.kind)}
        </span>
      </>
    );
    if (event.kind === "task" && event.taskId) {
      const taskId = event.taskId;
      return (
        <button
          key={event.id}
          type="button"
          className={className}
          style={style}
          title={tooltip}
          onClick={() => onOpenTask(taskId)}
        >
          {content}
        </button>
      );
    }
    if (url) {
      return (
        <a
          key={event.id}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={className}
          style={style}
          title={tooltip}
        >
          {content}
        </a>
      );
    }
    return (
      <div key={event.id} className={className} style={style} title={tooltip}>
        {content}
      </div>
    );
  };

  const renderAgendaRow = (event: CalendarEventDto) => {
    const accent = safeCalendarColor(event.color);
    const url = event.kind === "external" ? safeCalendarEventUrl(event.url) : null;
    const time = formatCalendarEventTime(event);
    const shortTime = formatCalendarEventShortTime(event);
    const details = [event.location?.trim(), event.description?.trim()].filter(
      (part): part is string => Boolean(part),
    );
    const titleContent = (
      <>
        {time ? <span className="calendar-event-time calendar-full-time">{time}</span> : null}
        {shortTime ? (
          <span className="calendar-event-time calendar-short-time">{shortTime}</span>
        ) : null}
        <span className="calendar-event-title">{event.title}</span>
      </>
    );
    return (
      <li
        key={event.id}
        className={`calendar-event-row kind-${event.kind}${isCalendarTaskOverdue(event) ? " calendar-task-overdue" : ""}`}
      >
        <span
          className="calendar-color-dot"
          style={accent ? { backgroundColor: accent } : undefined}
          aria-hidden="true"
        />
        <div className="calendar-event-row-body">
          <div className="calendar-event-row-head">
            <span className={`calendar-event-badge kind-${event.kind}`}>
              {calendarEventKindLabel(event.kind)}
            </span>
            {event.kind === "task" && event.taskId ? (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  if (event.taskId) {
                    onOpenTask(event.taskId);
                  }
                }}
              >
                {titleContent}
              </button>
            ) : url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="calendar-event-link"
              >
                {titleContent}
              </a>
            ) : (
              <span className="calendar-event-link">{titleContent}</span>
            )}
          </div>
          {details.length > 0 ? (
            <div className="calendar-event-details">
              {details.map((detail, detailIndex) => (
                <span
                  key={`${event.id}:detail:${detailIndex}`}
                  className="muted small calendar-event-description"
                >
                  {detail}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <section className="calendar-view workspace-calendar" aria-label="Общий календарь">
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
          <button
            type="button"
            className="ghost small"
            onClick={() => {
              setSelectedDate(null);
              setMonth(monthOfDate(today));
            }}
          >
            Сегодня
          </button>
        </div>
        <div className="calendar-toolbar-actions">
          <span className="muted small">
            Событий в месяце: {monthEventCount}
            {loading ? " · обновление…" : ""}
          </span>
          <button type="button" className="ghost small" disabled={loading} onClick={handleRefresh}>
            Обновить
          </button>
          <button
            type="button"
            className="ghost small"
            aria-haspopup="dialog"
            onClick={() => {
              if (onOpenSettings) {
                onOpenSettings();
                return;
              }
              setSettingsOpen(true);
            }}
          >
            Настройки календаря
          </button>
        </div>
      </div>

      {error ? (
        <div className="banner error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost small" onClick={handleRefresh}>
            Повторить
          </button>
        </div>
      ) : null}

      {visibleWarnings.length > 0 ? (
        <div className="banner warning calendar-warnings" role="status">
          <ul>
            {visibleWarnings.map((warning, index) => (
              <li key={`${warning.subscriptionId}:${warning.code}:${index}`}>
                {calendarWarningMessage(warning, subscriptionNames.get(warning.subscriptionId))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {loading && visibleEvents.length === 0 && !error ? (
        <div className="state-wrap">
          <div className="state-card">Загрузка календаря…</div>
        </div>
      ) : (
        <>
          <div className="calendar-weekdays" aria-hidden="true">
            {WEEKDAY_LABELS_MONDAY.map((label) => (
              <span key={label} className="calendar-weekday">
                {label}
              </span>
            ))}
          </div>

          <div className="calendar-grid" role="list" aria-label={formatMonthLabel(month)}>
            {grid.map((cell) => {
              const dayEvents = eventsByDate.get(cell.date) ?? [];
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
                    aria-label={`${cell.date}, событий: ${dayEvents.length}`}
                    aria-pressed={selectedDate === cell.date}
                    onClick={() => {
                      setSelectedDate((current) => (current === cell.date ? null : cell.date));
                      if (!cell.inMonth) {
                        setMonth({ year: cell.year, month: cell.month });
                      }
                    }}
                  >
                    <span>{cell.day}</span>
                    {dayEvents.length > 0 ? (
                      <span className="calendar-day-count">{dayEvents.length}</span>
                    ) : null}
                  </button>
                  <div className="calendar-day-tasks">
                    {dayEvents.map((event) => renderEventCard(event))}
                  </div>
                </div>
              );
            })}
          </div>

          <section
            className="calendar-agenda calendar-mobile-agenda"
            aria-label="События календаря"
          >
            <h3>{selectedDate ? formatDueDate(selectedDate, null) : "События месяца"}</h3>
            {agendaGroups.length === 0 ? (
              <p className="muted small">Событий за этот период нет.</p>
            ) : (
              <ul className="calendar-event-list">
                {agendaGroups.map((group) => (
                  <li key={group.date} className="calendar-event-group">
                    <h4 className="calendar-event-group-date">{formatDueDate(group.date, null)}</h4>
                    <ul className="calendar-event-list">{group.events.map(renderAgendaRow)}</ul>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="calendar-agenda calendar-desktop-agenda" aria-label="Список событий">
            <h3>События на экране</h3>
            {dayGroups.length === 0 ? (
              <p className="muted small">В выбранном диапазоне событий нет.</p>
            ) : (
              <ul className="calendar-event-list">
                {dayGroups.map((group) => (
                  <li key={group.date} className="calendar-event-group">
                    <h4 className="calendar-event-group-date">{formatDueDate(group.date, null)}</h4>
                    <ul className="calendar-event-list">
                      {group.events.map((event) => renderAgendaRow(event))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {settingsOpen ? (
        <CalendarSettingsDialog
          workspace={workspace}
          onChanged={() => setReloadVersion((value) => value + 1)}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </section>
  );
}
