import type { SavedViewDto, TaskDto } from "@kanset/shared";

export type CalendarViewScope = Pick<
  SavedViewDto,
  "id" | "scopeKind" | "scopeProjectIds" | "updatedAt"
>;

export const calendarScopeKey = (projectId: string, view: CalendarViewScope | null): string => {
  if (!view) {
    return `project:${projectId}`;
  }
  const scopeProjects = [...view.scopeProjectIds].sort().join(",");
  return `view:${view.id}:${view.scopeKind}:${scopeProjects}:${view.updatedAt}`;
};

export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

export interface CalendarMonth {
  year: number;
  month: number;
}

export interface CalendarDayCell {
  date: string;
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

export interface CalendarDayGroup {
  date: string;
  tasks: TaskDto[];
}

export interface CalendarTaskGroups {
  scheduled: CalendarDayGroup[];
  unscheduled: TaskDto[];
}

export const MONTH_LABELS_RU: readonly string[] = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
];

export const WEEKDAY_LABELS_MONDAY: readonly string[] = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

const pad2 = (value: number): string => String(value).padStart(2, "0");

export const toIsoDate = (year: number, month: number, day: number): string =>
  `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;

export const parseIsoDate = (value: string | null | undefined): CalendarDateParts | null => {
  if (!value) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
};

export const todayIsoDate = (now: Date = new Date()): string =>
  toIsoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());

export const monthOfDate = (
  iso: string | null | undefined,
  fallback: Date = new Date(),
): CalendarMonth => {
  const parts = parseIsoDate(iso);
  if (parts) {
    return { year: parts.year, month: parts.month };
  }
  return { year: fallback.getFullYear(), month: fallback.getMonth() + 1 };
};

export const addMonths = (month: CalendarMonth, delta: number): CalendarMonth => {
  const total = month.year * 12 + (month.month - 1) + delta;
  const year = Math.floor(total / 12);
  const monthIndex = ((total % 12) + 12) % 12;
  return { year, month: monthIndex + 1 };
};

export const daysInMonth = (year: number, month: number): number =>
  new Date(year, month, 0).getDate();

export const formatMonthLabel = (month: CalendarMonth): string =>
  `${MONTH_LABELS_RU[month.month - 1] ?? ""} ${month.year}`.trim();

export const buildMonthGrid = (
  anchor: CalendarMonth,
  options: { todayIso?: string; weekStartsOn?: number } = {},
): CalendarDayCell[] => {
  const weekStartsOn = options.weekStartsOn ?? 1;
  const first = new Date(anchor.year, anchor.month - 1, 1);
  const offset = (first.getDay() - weekStartsOn + 7) % 7;
  const cells: CalendarDayCell[] = [];
  for (let index = 0; index < 42; index += 1) {
    const current = new Date(anchor.year, anchor.month - 1, 1 - offset + index);
    const date = toIsoDate(current.getFullYear(), current.getMonth() + 1, current.getDate());
    cells.push({
      date,
      year: current.getFullYear(),
      month: current.getMonth() + 1,
      day: current.getDate(),
      inMonth: current.getFullYear() === anchor.year && current.getMonth() === anchor.month - 1,
      isToday: options.todayIso === date,
    });
  }
  return cells;
};

const compareCalendarTasks = (left: TaskDto, right: TaskDto): number => {
  const leftTime = left.dueTime ? left.dueTime.slice(0, 5) : "";
  const rightTime = right.dueTime ? right.dueTime.slice(0, 5) : "";
  if (leftTime !== rightTime) {
    if (!leftTime) {
      return 1;
    }
    if (!rightTime) {
      return -1;
    }
    return leftTime < rightTime ? -1 : 1;
  }
  const positionComparison = left.position - right.position;
  if (positionComparison !== 0) {
    return positionComparison;
  }
  const humanComparison = left.humanId.localeCompare(right.humanId);
  if (humanComparison !== 0) {
    return humanComparison;
  }
  return left.id.localeCompare(right.id);
};

export const groupTasksByDueDate = (tasks: readonly TaskDto[]): CalendarDayGroup[] => {
  const buckets = new Map<string, TaskDto[]>();
  for (const task of tasks) {
    const parts = parseIsoDate(task.dueDate);
    if (!parts) {
      continue;
    }
    const key = toIsoDate(parts.year, parts.month, parts.day);
    const list = buckets.get(key);
    if (list) {
      list.push(task);
    } else {
      buckets.set(key, [task]);
    }
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([date, list]) => ({ date, tasks: [...list].sort(compareCalendarTasks) }));
};

export const splitCalendarTasks = (tasks: readonly TaskDto[]): CalendarTaskGroups => {
  const scheduled = groupTasksByDueDate(tasks);
  if (scheduled.length === 0) {
    return { scheduled, unscheduled: [...tasks] };
  }
  const scheduledIds = new Set<string>();
  for (const group of scheduled) {
    for (const task of group.tasks) {
      scheduledIds.add(task.id);
    }
  }
  const unscheduled = tasks.filter((task) => !scheduledIds.has(task.id));
  return { scheduled, unscheduled };
};

export const tasksForMonth = (
  tasks: readonly TaskDto[],
  month: CalendarMonth,
): CalendarDayGroup[] =>
  groupTasksByDueDate(tasks).filter((group) => {
    const parts = parseIsoDate(group.date);
    return parts !== null && parts.year === month.year && parts.month === month.month;
  });
