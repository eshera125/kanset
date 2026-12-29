import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  ARCHIVED_FILTERS,
  TASK_PRIORITIES,
  type ArchivedFilter,
  type BoardGroupingField,
  type ColumnDto,
  type ProjectFieldSettingDto,
  type SortDirection,
  type TagDto,
  type TaskPriority,
  type TaskSortField,
  type ViewFiltersDto,
  type ViewSortDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { attachViewportFit, lockScroll, useMobileLayout } from "./BottomSheet";
import { attachFocusTrap } from "../lib/focus-trap";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import {
  formatFieldFilterToken,
  resolveFieldLabel,
  resolveFieldPresentation,
  setFieldFilterValues,
  toggleFieldFilterValue,
} from "../lib/fields";
import {
  DEFAULT_TASK_SORT,
  activeFilterCount,
  activeFilterKeys,
  isCustomSort,
  resetTaskFilters,
  toggleFilterOption,
} from "../lib/filters";
import { TASK_SORT_LABELS } from "../lib/format";
import { stickerChipStyle } from "../lib/stickers";
import { ARCHIVED_LABELS, PRIORITY_LABELS } from "../lib/view-utils";

export interface TaskSortOption {
  readonly value: TaskSortField;
  readonly label: string;
}

export interface TaskGroupOption {
  readonly value: BoardGroupingField;
  readonly label: string;
}

export interface TaskFilterProjectOption {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
}

interface Props {
  filters: ViewFiltersDto;
  columns: ColumnDto[];
  members: WorkspaceMemberDto[];
  tags: TagDto[];
  projects?: readonly TaskFilterProjectOption[];
  fieldSettings?: readonly ProjectFieldSettingDto[];
  workspaceNames?: Readonly<Record<string, string>>;
  showStatusFilter?: boolean;
  disabled?: boolean;
  onChange: (filters: ViewFiltersDto) => void;
  sort?: ViewSortDto;
  sortOptions?: readonly TaskSortOption[];
  onSortChange?: (sort: ViewSortDto) => void;
  groupBy?: BoardGroupingField;
  groupOptions?: readonly TaskGroupOption[];
  defaultGroupBy?: BoardGroupingField;
  onGroupByChange?: (groupBy: BoardGroupingField) => boolean | void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
  showActiveChips?: boolean;
  resetHint?: string;
  anchorRef?: RefObject<HTMLButtonElement | null>;
}

const PRIORITY_COLORS: Record<TaskPriority, string | null> = {
  urgent: "#e5484d",
  high: "#f76b15",
  medium: "#ffb224",
  low: "#30a46c",
  none: null,
};

const renderFilterIcon = (pageId: string, customIcon?: string | null) => {
  if (customIcon) {
    return (
      <span className="filter-row-icon" aria-hidden="true">
        {customIcon}
      </span>
    );
  }
  switch (pageId) {
    case "status":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path d="M4 5h4v14H4V5Zm6 0h4v10h-4V5Zm6 0h4v12h-4V5Z" fill="currentColor" />
        </svg>
      );
    case "project":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path
            d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"
            fill="currentColor"
          />
        </svg>
      );
    case "priority":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path d="M5 3h2v18H5V3Zm3 1h9l-2 4 2 4H8V4Z" fill="currentColor" />
        </svg>
      );
    case "assigneeIds":
    case "responsibleIds":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path
            d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0H5Z"
            fill="currentColor"
          />
        </svg>
      );
    case "tags":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path
            d="M3 12V4h8l9 9-8 8-9-9Zm4.5-4.5A1.5 1.5 0 1 0 7.5 10.5 1.5 1.5 0 0 0 7.5 7.5Z"
            fill="currentColor"
          />
        </svg>
      );
    case "archived":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path d="M4 4h16v4H4V4Zm1 6h14v10H5V10Zm4 2v2h6v-2H9Z" fill="currentColor" />
        </svg>
      );
    case "sort":
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path
            d="M7 4v14l-3-3-1.4 1.4L8 21.8l5.4-5.4L12 15l-3 3V4H7Zm10 16V6l3 3 1.4-1.4L16 2.2l-5.4 5.4L12 9l3-3v14h2Z"
            fill="currentColor"
          />
        </svg>
      );
    default:
      return (
        <svg
          className="filter-row-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <path
            d="M12 2 14.9 8.6 22 9.3l-5.4 4.7 1.6 7-6.2-3.7L5.8 21l1.6-7L2 9.3l7.1-.7L12 2Z"
            fill="currentColor"
          />
        </svg>
      );
  }
};

const computePopoverStyle = (trigger: HTMLButtonElement | null): CSSProperties | null => {
  if (!trigger || typeof window === "undefined" || window.innerWidth <= 900) {
    return null;
  }
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(400, window.innerWidth - 24);
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
  const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 240));
  const maxHeight = Math.max(180, window.innerHeight - top - 16);
  return { position: "fixed", top, left, width, maxHeight };
};

export function TaskFilterBar({
  filters,
  columns,
  members,
  tags,
  projects,
  fieldSettings = [],
  workspaceNames,
  showStatusFilter = true,
  disabled,
  onChange,
  sort,
  sortOptions,
  onSortChange,
  groupBy,
  groupOptions,
  defaultGroupBy = "status",
  onGroupByChange,
  open,
  onOpenChange,
  hideTrigger = false,
  showActiveChips,
  resetHint,
  anchorRef,
}: Props) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = open !== undefined;
  const isOpen = open ?? uncontrolledOpen;
  const [page, setPage] = useState<string | null>(null);
  const [draft, setDraft] = useState(filters);
  const [draftSort, setDraftSort] = useState<ViewSortDto>(sort ?? DEFAULT_TASK_SORT);
  const [draftGroupBy, setDraftGroupBy] = useState<BoardGroupingField>(groupBy ?? defaultGroupBy);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);
  const returnPage = useRef<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const mobileViewport = useMobileLayout();
  const keys = activeFilterKeys(filters);
  const fieldFilterEntries = Object.entries(filters.fieldFilters ?? {});
  const activeKeys = keys.filter((key) => key !== "fieldFilters");
  const activeCount = activeFilterCount(filters);
  const filterableFields = fieldSettings.filter(
    (setting) =>
      setting.visible &&
      setting.field.archivedAt === null &&
      (setting.field.type === "select" ||
        setting.field.type === "multi_select" ||
        setting.field.type === "checkbox"),
  );
  const labelCounts = new Map<string, number>();
  for (const setting of filterableFields) {
    const base = resolveFieldLabel(setting);
    labelCounts.set(base, (labelCounts.get(base) ?? 0) + 1);
  }
  const fieldDisplayLabel = (setting: ProjectFieldSettingDto): string => {
    const base = resolveFieldLabel(setting);
    if ((labelCounts.get(base) ?? 0) <= 1) return base;
    const workspaceName = workspaceNames?.[setting.workspaceId];
    return workspaceName ? `${base} (${workspaceName})` : base;
  };
  const hasSortControl = Boolean(sortOptions && sortOptions.length > 0 && onSortChange);
  const hasGroupControl = Boolean(groupOptions && groupOptions.length > 0 && onGroupByChange);
  const customSortActive = hasSortControl && isCustomSort(sort);
  const shouldShowActiveChips = showActiveChips ?? !hideTrigger;

  const setOpenState = (next: boolean) => {
    if (isControlled) {
      onOpenChange?.(next);
    } else {
      setUncontrolledOpen(next);
    }
  };

  const resolveAnchor = () => anchorRef?.current ?? trigger.current;

  const close = () => {
    setOpenState(false);
    resolveAnchor()?.focus();
  };

  useEffect(() => {
    if (!isOpen) return;
    setPage(null);
    setDraft(filters);
    setDraftSort(sort ?? DEFAULT_TASK_SORT);
    setDraftGroupBy(groupBy ?? defaultGroupBy);
    const updatePosition = () => setPopoverStyle(computePopoverStyle(resolveAnchor()));
    updatePosition();
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(dialog.current);
    const detach = dialog.current
      ? attachFocusTrap({
          container: dialog.current,
          priority: ESCAPE_LAYER_PRIORITY.modal,
          restoreFocusElement: resolveAnchor()?.getClientRects().length ? resolveAnchor() : null,
        })
      : undefined;
    window.addEventListener("resize", updatePosition);
    const unregisterEscape = registerBackLayer(close, ESCAPE_LAYER_PRIORITY.modal);
    return () => {
      window.removeEventListener("resize", updatePosition);
      unregisterEscape();
      unlock();
      detachViewport();
      detach?.();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (!page) {
      const previous = returnPage.current;
      if (previous) {
        const rows = dialog.current?.querySelectorAll<HTMLButtonElement>("[data-filter-page]");
        const triggerRow = Array.from(rows ?? []).find(
          (row) => row.dataset.filterPage === previous,
        );
        triggerRow?.focus();
        returnPage.current = null;
      }
      return;
    }
    returnPage.current = page;
    const back = () => setPage(null);
    dialog.current?.querySelector("button")?.focus();
    return registerBackLayer(back, ESCAPE_LAYER_PRIORITY.modal + 1);
  }, [page, isOpen]);

  const patch = (value: Partial<ViewFiltersDto>) =>
    setDraft((current) => ({ ...current, ...value }));
  const names = new Map([
    ...columns.map((item) => [item.id, item.name] as const),
    ...members.map((item) => [item.userId, item.displayName] as const),
    ...tags.map((item) => [item.id, item.name] as const),
    ...(projects ?? []).map((item) => [item.id, item.name] as const),
  ]);
  const labels: Record<keyof ViewFiltersDto, string> = {
    search: "Поиск",
    statusIds: "Статус",
    priorities: "Приоритет",
    assigneeIds: "Назначенный",
    responsibleIds: "Ответственный",
    tagIds: "Тег",
    archived: "Архив",
    parentId: "Родитель",
    placeId: "Место",
    rootOnly: "Только корневые",
    dueFrom: "Срок от",
    dueTo: "Срок до",
    projectIds: "Проект",
    fieldFilters: "Поле",
  };
  const displayFrom = (source: ViewFiltersDto, key: keyof ViewFiltersDto) => {
    const value = source[key];
    const format = (item: string) => {
      if (key === "search") return item;
      if (key === "priorities") return PRIORITY_LABELS[item as TaskPriority] ?? item;
      if (key === "archived") return ARCHIVED_LABELS[item as ArchivedFilter] ?? item;
      return item === "none" ? "Не назначен" : (names.get(item) ?? item);
    };
    return Array.isArray(value)
      ? value.map(format).join(", ")
      : typeof value === "string"
        ? format(value)
        : "Да";
  };

  type FilterPage = {
    id: string;
    title: string;
    icon?: string | null;
    summary?: string;
    values: readonly string[];
    options: readonly { id: string; label: string; color?: string | null; icon?: string | null }[];
    choose: (id?: string) => void;
    reset?: () => void;
  };
  const pages: FilterPage[] = [
    ...(showStatusFilter && columns.length > 0
      ? [
          {
            id: "status",
            title: "Статус",
            values: draft.statusIds ?? [],
            options: columns.map((item) => ({
              id: item.id,
              label: item.name,
              color: item.color,
            })),
            choose: (id?: string) =>
              patch({ statusIds: id ? toggleFilterOption(draft.statusIds, id) : undefined }),
          } satisfies FilterPage,
        ]
      : []),
    ...(projects && projects.length > 0
      ? [
          {
            id: "project",
            title: "Проект",
            values: draft.projectIds ?? [],
            options: projects.map((item) => ({
              id: item.id,
              label: item.name,
              color: item.color,
            })),
            choose: (id?: string) =>
              patch({ projectIds: id ? toggleFilterOption(draft.projectIds, id) : undefined }),
          } satisfies FilterPage,
        ]
      : []),
    {
      id: "priority",
      title: "Приоритет",
      values: draft.priorities ?? [],
      options: TASK_PRIORITIES.map((id) => ({
        id,
        label: PRIORITY_LABELS[id],
        color: PRIORITY_COLORS[id],
      })),
      choose: (id) =>
        patch({
          priorities: id ? toggleFilterOption(draft.priorities, id as TaskPriority) : undefined,
        }),
    },
    ...(["assigneeIds", "responsibleIds"] as const).map((key) => ({
      id: key,
      title: key === "assigneeIds" ? "Назначенный" : "Ответственный",
      values: draft[key] ?? [],
      options: [
        ...(key === "responsibleIds" ? [{ id: "none", label: "Не назначен" }] : []),
        ...members.map((m) => ({ id: m.userId, label: m.displayName })),
      ],
      choose: (id?: string) =>
        patch({ [key]: id ? toggleFilterOption(draft[key], id) : undefined }),
    })),
    {
      id: "tags",
      title: "Тег",
      values: draft.tagIds ?? [],
      options: tags.map((t) => ({ id: t.id, label: t.name, color: t.color })),
      choose: (id) => patch({ tagIds: id ? toggleFilterOption(draft.tagIds, id) : undefined }),
    },
    {
      id: "archived",
      title: "Архив",
      values: [draft.archived ?? "active"],
      options: ARCHIVED_FILTERS.map((id) => ({ id, label: ARCHIVED_LABELS[id] })),
      choose: (id) => patch({ archived: (id as ArchivedFilter | undefined) ?? "active" }),
      reset: () => patch({ archived: "active" }),
    },
    ...filterableFields.map((setting) => {
      const presentation = resolveFieldPresentation(setting);
      return {
        id: "field-" + setting.fieldId,
        title: fieldDisplayLabel(setting),
        icon: presentation.icon,
        values: draft.fieldFilters?.[setting.fieldId] ?? [],
        options:
          setting.field.type === "checkbox"
            ? [
                {
                  id: "true",
                  label: "Отмечено",
                  color: presentation.color,
                  icon: presentation.icon,
                },
                { id: "false", label: "Не отмечено" },
              ]
            : setting.field.options.map((o) => {
                const optPres = resolveFieldPresentation(setting, o);
                return {
                  id: o.id,
                  label: o.label,
                  color: optPres.color,
                  icon: optPres.icon,
                };
              }),
        choose: (id?: string) =>
          setDraft((current) =>
            id
              ? toggleFieldFilterValue(current, setting.fieldId, id)
              : setFieldFilterValues(current, setting.fieldId, undefined),
          ),
      };
    }),
    ...(hasSortControl && sortOptions
      ? [
          {
            id: "sort",
            title: "Сортировка",
            summary: `${TASK_SORT_LABELS[draftSort.field]} (${
              draftSort.direction === "asc" ? "↑" : "↓"
            })`,
            values: [draftSort.field],
            options: sortOptions.map((option) => ({ id: option.value, label: option.label })),
            choose: (id?: string) => {
              if (!id) {
                setDraftSort(DEFAULT_TASK_SORT);
                return;
              }
              setDraftSort((current) => ({ ...current, field: id as TaskSortField }));
            },
            reset: () => setDraftSort(DEFAULT_TASK_SORT),
          } satisfies FilterPage,
        ]
      : []),
  ];
  const mobile = mobileViewport || popoverStyle === null;
  const currentPage = mobile ? pages.find((item) => item.id === page) : undefined;

  const triggerLabel =
    activeCount > 0 && customSortActive
      ? `Фильтры (${activeCount}), нестандартная сортировка`
      : activeCount > 0
        ? `Фильтры (${activeCount})`
        : customSortActive
          ? "Фильтры, нестандартная сортировка"
          : "Фильтры";
  const triggerTooltip =
    hasSortControl || hasGroupControl ? "Фильтры, сортировка и группировка" : "Фильтры";

  const triggerClass = [
    "icon-button toolbar-icon-btn filter-trigger-btn",
    activeCount > 0 ? "has-active" : "",
    customSortActive ? "has-custom-sort" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const draftKeys = activeFilterKeys(draft);
  const draftActiveKeys = draftKeys.filter((key) => key !== "fieldFilters");
  const draftFieldEntries = Object.entries(draft.fieldFilters ?? {});
  const draftActiveCount = activeFilterCount(draft);
  const draftCustomSort = hasSortControl && isCustomSort(draftSort);

  const applyDraft = () => {
    const groupChanged = hasGroupControl && draftGroupBy !== groupBy;
    if (groupChanged && onGroupByChange) {
      if (onGroupByChange(draftGroupBy) === false) return;
    }
    onChange({ ...draft, search: draft.search?.trim() || undefined });
    if (
      hasSortControl &&
      onSortChange &&
      (draftSort.field !== sort?.field || draftSort.direction !== sort?.direction)
    ) {
      onSortChange(draftSort);
    }
    close();
  };

  return (
    <>
      {!hideTrigger ? (
        <button
          ref={trigger}
          type="button"
          className={triggerClass}
          disabled={disabled}
          aria-label={triggerLabel}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          title={triggerTooltip}
          data-tooltip={triggerTooltip}
          onClick={() => {
            setDraft(filters);
            setDraftSort(sort ?? DEFAULT_TASK_SORT);
            setDraftGroupBy(groupBy ?? defaultGroupBy);
            setPopoverStyle(computePopoverStyle(trigger.current));
            setOpenState(true);
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
            <path d="M3 5h18l-7 8v5l-4 2v-7L3 5Z" fill="currentColor" />
          </svg>
          {activeCount > 0 ? (
            <span className="filter-badge" aria-hidden="true">
              {activeCount}
            </span>
          ) : customSortActive ? (
            <span className="toolbar-active-dot" aria-hidden="true" />
          ) : null}
        </button>
      ) : null}
      {shouldShowActiveChips && (activeCount > 0 || customSortActive) ? (
        <div className="active-filter-chips" aria-label="Активные условия и сортировка">
          {activeKeys.map((key) => (
            <button
              key={key}
              type="button"
              className="chip"
              disabled={disabled}
              onClick={() =>
                onChange({ ...filters, [key]: key === "archived" ? "active" : undefined })
              }
              aria-label={`Убрать фильтр ${labels[key]}`}
            >
              {labels[key]}: {displayFrom(filters, key)} ×
            </button>
          ))}
          {fieldFilterEntries.map(([fieldId, tokens]) => {
            const setting = fieldSettings.find((item) => item.fieldId === fieldId);
            const label = setting ? fieldDisplayLabel(setting) : "Поле";
            const value = tokens
              .map((token) => (setting ? formatFieldFilterToken(setting, token) : token))
              .join(", ");
            return (
              <button
                key={`field:${fieldId}`}
                type="button"
                className="chip"
                disabled={disabled}
                onClick={() => onChange(setFieldFilterValues(filters, fieldId, undefined))}
                aria-label={`Убрать фильтр ${label}`}
              >
                {label}: {value} ×
              </button>
            );
          })}
          {customSortActive && sort ? (
            <button
              type="button"
              className="chip chip-sort"
              disabled={disabled}
              onClick={() => onSortChange?.(DEFAULT_TASK_SORT)}
              aria-label="Сбросить сортировку"
            >
              Сортировка: {TASK_SORT_LABELS[sort.field]} ({sort.direction === "asc" ? "↑" : "↓"}) ×
            </button>
          ) : null}
          {!disabled && activeCount > 0 ? (
            <button
              type="button"
              className="chip chip-reset"
              onClick={() => onChange(resetTaskFilters())}
            >
              Сбросить условия
            </button>
          ) : null}
        </div>
      ) : null}
      {isOpen
        ? createPortal(
            <div
              className={`filter-overlay ${!mobile && popoverStyle ? "is-popover" : ""}`.trim()}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) close();
              }}
            >
              <div
                ref={dialog}
                className={`filter-dialog ${!mobile && popoverStyle ? "is-popover" : ""}`.trim()}
                style={!mobile ? (popoverStyle ?? undefined) : undefined}
                role="dialog"
                aria-modal="true"
                aria-label="Фильтры задач"
              >
                <div className="filter-dialog-header">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={currentPage ? "Назад" : "Закрыть фильтры"}
                    onClick={currentPage ? () => setPage(null) : close}
                  >
                    {currentPage ? "←" : "×"}
                  </button>
                  <strong>{currentPage?.title ?? triggerTooltip}</strong>
                  {mobile && (
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        if (currentPage) {
                          if (currentPage.reset) {
                            currentPage.reset();
                          } else {
                            currentPage.choose();
                          }
                        } else {
                          setDraft(resetTaskFilters());
                        }
                      }}
                    >
                      {currentPage ? "Сбросить" : "Сбросить условия"}
                    </button>
                  )}
                </div>
                {currentPage ? (
                  <div className="filter-options" key={currentPage.id}>
                    {currentPage.id === "sort" ? (
                      <div
                        className="filter-sort-direction"
                        role="group"
                        aria-label="Направление сортировки"
                      >
                        <button
                          type="button"
                          className={`ghost ${
                            draftSort.direction === "asc" ? "active" : ""
                          }`.trim()}
                          aria-pressed={draftSort.direction === "asc"}
                          onClick={() =>
                            setDraftSort((current) => ({ ...current, direction: "asc" }))
                          }
                        >
                          По возрастанию (↑)
                        </button>
                        <button
                          type="button"
                          className={`ghost ${
                            draftSort.direction === "desc" ? "active" : ""
                          }`.trim()}
                          aria-pressed={draftSort.direction === "desc"}
                          onClick={() =>
                            setDraftSort((current) => ({ ...current, direction: "desc" }))
                          }
                        >
                          По убыванию (↓)
                        </button>
                      </div>
                    ) : null}
                    {currentPage.options.length === 0 && <p>Нет доступных значений</p>}
                    {currentPage.options.map((option) => (
                      <button
                        type="button"
                        className="filter-row"
                        key={option.id}
                        aria-pressed={currentPage.values.includes(option.id)}
                        onClick={() => currentPage.choose(option.id)}
                      >
                        {option.color ? (
                          <span
                            className="project-dot"
                            style={{ backgroundColor: option.color }}
                            aria-hidden="true"
                          />
                        ) : null}
                        {option.icon ? (
                          <span className="filter-row-icon" aria-hidden="true">
                            {option.icon}
                          </span>
                        ) : null}
                        <span>{option.label}</span>
                        <b aria-hidden="true">
                          {currentPage.values.includes(option.id) ? "✓" : "○"}
                        </b>
                      </button>
                    ))}
                  </div>
                ) : (
                  <>
                    <div className="filter-active-summary" aria-label="Текущие условия фильтра">
                      {draftActiveCount > 0 || draftCustomSort ? (
                        <div className="filter-active-summary-chips">
                          {draftActiveKeys.map((key) => (
                            <button
                              key={`draft:${key}`}
                              type="button"
                              className="chip"
                              onClick={() =>
                                setDraft((current) => ({
                                  ...current,
                                  [key]: key === "archived" ? "active" : undefined,
                                }))
                              }
                            >
                              {labels[key]}: {displayFrom(draft, key)} ×
                            </button>
                          ))}
                          {draftFieldEntries.map(([fieldId, tokens]) => {
                            const setting = fieldSettings.find((item) => item.fieldId === fieldId);
                            const label = setting ? fieldDisplayLabel(setting) : "Поле";
                            const value = tokens
                              .map((token) =>
                                setting ? formatFieldFilterToken(setting, token) : token,
                              )
                              .join(", ");
                            return (
                              <button
                                key={`draft-field:${fieldId}`}
                                type="button"
                                className="chip"
                                onClick={() =>
                                  setDraft((current) =>
                                    setFieldFilterValues(current, fieldId, undefined),
                                  )
                                }
                              >
                                {label}: {value} ×
                              </button>
                            );
                          })}
                          {draftCustomSort ? (
                            <button
                              type="button"
                              className="chip chip-sort"
                              onClick={() => setDraftSort(DEFAULT_TASK_SORT)}
                            >
                              Сортировка: {TASK_SORT_LABELS[draftSort.field]} (
                              {draftSort.direction === "asc" ? "↑" : "↓"}) ×
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <span className="muted small">Условия фильтра не заданы.</span>
                      )}
                      <p className="muted small filter-reset-hint">
                        {resetHint ??
                          "Сброс условий очищает только фильтры; сортировка и скрытые колонки не меняются."}
                      </p>
                    </div>
                    <label>
                      Поиск
                      <input
                        type="search"
                        value={draft.search ?? ""}
                        onChange={(event) => patch({ search: event.target.value })}
                      />
                    </label>
                    {!mobile && showStatusFilter ? (
                      <label>
                        Статус
                        <select
                          value={draft.statusIds?.[0] ?? ""}
                          onChange={(event) =>
                            patch({
                              statusIds: event.target.value ? [event.target.value] : undefined,
                            })
                          }
                        >
                          <option value="">Все</option>
                          {columns.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    {!mobile && projects && projects.length > 0 ? (
                      <label>
                        Проект
                        <select
                          value={draft.projectIds?.[0] ?? ""}
                          onChange={(event) =>
                            patch({
                              projectIds: event.target.value ? [event.target.value] : undefined,
                            })
                          }
                        >
                          <option value="">Все проекты</option>
                          {projects.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    {mobile ? (
                      <div className="filter-options">
                        {pages.map((item) => {
                          const summaryText =
                            item.summary ??
                            item.options
                              .filter((o) => item.values.includes(o.id))
                              .map((o) => o.label)
                              .join(", ");
                          return (
                            <button
                              className="filter-row"
                              type="button"
                              key={item.id}
                              data-filter-page={item.id}
                              onClick={() => setPage(item.id)}
                            >
                              {renderFilterIcon(item.id, item.icon)}
                              <span>{item.title}</span>
                              <small>{summaryText}</small>
                              <b aria-hidden="true">›</b>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <>
                        <label>
                          Приоритет
                          <select
                            value={draft.priorities?.[0] ?? ""}
                            onChange={(event) =>
                              patch({
                                priorities: event.target.value
                                  ? [event.target.value as TaskPriority]
                                  : undefined,
                              })
                            }
                          >
                            <option value="">Все</option>
                            {TASK_PRIORITIES.map((item) => (
                              <option key={item} value={item}>
                                {PRIORITY_LABELS[item]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Назначенный
                          <select
                            value={draft.assigneeIds?.[0] ?? ""}
                            onChange={(event) =>
                              patch({
                                assigneeIds: event.target.value ? [event.target.value] : undefined,
                              })
                            }
                          >
                            <option value="">Все</option>
                            {members.map((item) => (
                              <option key={item.userId} value={item.userId}>
                                {item.displayName}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Ответственный
                          <select
                            value={draft.responsibleIds?.[0] ?? ""}
                            onChange={(event) =>
                              patch({
                                responsibleIds: event.target.value
                                  ? [event.target.value]
                                  : undefined,
                              })
                            }
                          >
                            <option value="">Все</option>
                            <option value="none">Не назначен</option>
                            {members.map((item) => (
                              <option key={item.userId} value={item.userId}>
                                {item.displayName}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Тег
                          <select
                            value={draft.tagIds?.[0] ?? ""}
                            onChange={(event) =>
                              patch({
                                tagIds: event.target.value ? [event.target.value] : undefined,
                              })
                            }
                          >
                            <option value="">Все</option>
                            {tags.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Архив
                          <select
                            value={draft.archived ?? "active"}
                            onChange={(event) =>
                              patch({ archived: event.target.value as ArchivedFilter })
                            }
                          >
                            {ARCHIVED_FILTERS.map((item) => (
                              <option key={item} value={item}>
                                {ARCHIVED_LABELS[item]}
                              </option>
                            ))}
                          </select>
                        </label>
                      </>
                    )}
                    {!mobile && filterableFields.length > 0 ? (
                      <div className="filter-section-group">
                        <strong>Поля и стикеры</strong>
                        {filterableFields.map((setting) => {
                          const selectedValues = draft.fieldFilters?.[setting.fieldId] ?? [];
                          const label = fieldDisplayLabel(setting);
                          const pres = resolveFieldPresentation(setting);
                          const choices =
                            setting.field.type === "checkbox"
                              ? [
                                  {
                                    id: "true",
                                    label: "Отмечено",
                                    icon: pres.icon,
                                    color: pres.color,
                                  },
                                  { id: "false", label: "Не отмечено", icon: null, color: null },
                                ]
                              : setting.field.options.map((option) => {
                                  const optPres = resolveFieldPresentation(setting, option);
                                  return {
                                    id: option.id,
                                    label: option.label,
                                    icon: optPres.icon,
                                    color: optPres.color,
                                  };
                                });
                          return (
                            <fieldset key={setting.fieldId} className="filter-field-multi">
                              <legend>
                                {pres.icon ? `${pres.icon} ` : ""}
                                {label}
                              </legend>
                              {choices.map((choice) => (
                                <label key={choice.id} className="filter-check-option">
                                  <input
                                    type="checkbox"
                                    checked={selectedValues.includes(choice.id)}
                                    onChange={() =>
                                      setDraft((current) =>
                                        toggleFieldFilterValue(current, setting.fieldId, choice.id),
                                      )
                                    }
                                  />
                                  <span
                                    className={choice.color ? "chip sticker-chip" : undefined}
                                    style={
                                      choice.color ? stickerChipStyle(choice.color) : undefined
                                    }
                                  >
                                    {choice.icon ? `${choice.icon} ` : ""}
                                    {choice.label}
                                  </span>
                                </label>
                              ))}
                            </fieldset>
                          );
                        })}
                      </div>
                    ) : null}
                    {!mobile && hasSortControl && sortOptions ? (
                      <div className="filter-section-group">
                        <label>
                          Сортировка
                          <select
                            value={draftSort.field}
                            onChange={(event) =>
                              setDraftSort((current) => ({
                                ...current,
                                field: event.target.value as TaskSortField,
                              }))
                            }
                          >
                            {sortOptions.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Направление
                          <select
                            value={draftSort.direction}
                            onChange={(event) =>
                              setDraftSort((current) => ({
                                ...current,
                                direction: event.target.value as SortDirection,
                              }))
                            }
                          >
                            <option value="asc">По возрастанию</option>
                            <option value="desc">По убыванию</option>
                          </select>
                        </label>
                      </div>
                    ) : null}
                    {hasGroupControl && groupOptions ? (
                      <label>
                        Группировка
                        <select
                          value={draftGroupBy}
                          onChange={(event) =>
                            setDraftGroupBy(event.target.value as BoardGroupingField)
                          }
                        >
                          {groupOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </>
                )}
                <div className="filter-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setDraft(resetTaskFilters())}
                  >
                    Сбросить условия
                  </button>
                  <button type="button" className="primary" onClick={applyDraft}>
                    Применить
                  </button>
                  <button type="button" className="ghost" onClick={close}>
                    Отмена
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
