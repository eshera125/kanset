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
import { attachViewportFit, lockScroll } from "./BottomSheet";
import { attachFocusTrap } from "../lib/focus-trap";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import {
  formatFieldFilterToken,
  resolveFieldLabel,
  setFieldFilterValues,
  toggleFieldFilterValue,
} from "../lib/fields";
import { activeFilterCount, activeFilterKeys } from "../lib/filters";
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
  anchorRef?: RefObject<HTMLButtonElement | null>;
}

const DEFAULT_SORT: ViewSortDto = { field: "position", direction: "asc" };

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
  anchorRef,
}: Props) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = open !== undefined;
  const isOpen = open ?? uncontrolledOpen;
  const [page, setPage] = useState<string | null>(null);
  const [draft, setDraft] = useState(filters);
  const [draftSort, setDraftSort] = useState<ViewSortDto>(sort ?? DEFAULT_SORT);
  const [draftGroupBy, setDraftGroupBy] = useState<BoardGroupingField>(groupBy ?? defaultGroupBy);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);
  const returnPage = useRef<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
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
  const hasSortControl = Boolean(sortOptions && sortOptions.length > 0 && onSortChange);
  const hasGroupControl = Boolean(groupOptions && groupOptions.length > 0 && onGroupByChange);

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
    setDraftSort(sort ?? DEFAULT_SORT);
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
  const display = (key: keyof ViewFiltersDto) => {
    const value = filters[key];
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
    values: readonly string[];
    options: readonly { id: string; label: string; color?: string | null }[];
    choose: (id?: string) => void;
  };
  const pages: FilterPage[] = [
    {
      id: "priority",
      title: "Приоритет",
      values: draft.priorities ?? [],
      options: TASK_PRIORITIES.map((id) => ({ id, label: PRIORITY_LABELS[id] })),
      choose: (id) => patch({ priorities: id ? [id as TaskPriority] : undefined }),
    },
    ...(["assigneeIds", "responsibleIds"] as const).map((key) => ({
      id: key,
      title: key === "assigneeIds" ? "Назначенный" : "Ответственный",
      values: draft[key] ?? [],
      options: [
        ...(key === "responsibleIds" ? [{ id: "none", label: "Не назначен" }] : []),
        ...members.map((m) => ({ id: m.userId, label: m.displayName })),
      ],
      choose: (id?: string) => patch({ [key]: id ? [id] : undefined }),
    })),
    {
      id: "tags",
      title: "Тег",
      values: draft.tagIds ?? [],
      options: tags.map((t) => ({ id: t.id, label: t.name, color: t.color })),
      choose: (id) => patch({ tagIds: id ? [id] : undefined }),
    },
    ...filterableFields.map((setting) => ({
      id: "field-" + setting.fieldId,
      title: resolveFieldLabel(setting),
      values: draft.fieldFilters?.[setting.fieldId] ?? [],
      options:
        setting.field.type === "checkbox"
          ? [
              { id: "true", label: "Отмечено" },
              { id: "false", label: "Не отмечено" },
            ]
          : setting.field.options.map((o) => ({
              id: o.id,
              label: [o.icon, o.label].filter(Boolean).join(" "),
              color: o.color,
            })),
      choose: (id?: string) =>
        setDraft((current) =>
          id
            ? toggleFieldFilterValue(current, setting.fieldId, id)
            : setFieldFilterValues(current, setting.fieldId, undefined),
        ),
    })),
  ];
  const mobile = popoverStyle === null;
  const currentPage = mobile ? pages.find((item) => item.id === page) : undefined;

  const triggerLabel = activeCount > 0 ? `Фильтры (${activeCount})` : "Фильтры";
  const triggerTooltip =
    hasSortControl || hasGroupControl ? "Фильтры, сортировка и группировка" : "Фильтры";

  const triggerClass =
    `icon-button toolbar-icon-btn filter-trigger-btn ${activeCount > 0 ? "has-active" : ""}`.trim();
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
            setDraftSort(sort ?? DEFAULT_SORT);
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
          ) : null}
        </button>
      ) : null}
      {!hideTrigger && activeCount > 0 ? (
        <div className="active-filter-chips" aria-label="Активные фильтры">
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
              {labels[key]}: {display(key)} ×
            </button>
          ))}
          {fieldFilterEntries.map(([fieldId, tokens]) => {
            const setting = fieldSettings.find((item) => item.fieldId === fieldId);
            const label = setting ? resolveFieldLabel(setting) : "Поле";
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
          {!disabled ? (
            <button
              type="button"
              className="chip chip-reset"
              onClick={() => onChange({ archived: "active" })}
            >
              Сбросить
            </button>
          ) : null}
        </div>
      ) : null}
      {isOpen
        ? createPortal(
            <div
              className={`filter-overlay ${popoverStyle ? "is-popover" : ""}`.trim()}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) close();
              }}
            >
              <div
                ref={dialog}
                className={`filter-dialog ${popoverStyle ? "is-popover" : ""}`.trim()}
                style={popoverStyle ?? undefined}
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
                      onClick={() =>
                        currentPage ? currentPage.choose() : setDraft({ archived: "active" })
                      }
                    >
                      {currentPage ? "Сбросить" : "Сбросить всё"}
                    </button>
                  )}
                </div>
                {currentPage ? (
                  <div className="filter-options" key={currentPage.id}>
                    {currentPage.options.length === 0 && <p>Нет доступных значений</p>}
                    {currentPage.options.map((option) => (
                      <button
                        type="button"
                        className="filter-row"
                        key={option.id}
                        aria-pressed={currentPage.values.includes(option.id)}
                        onClick={() => currentPage.choose(option.id)}
                      >
                        {option.color && (
                          <span className="project-dot" style={{ backgroundColor: option.color }} />
                        )}
                        <span>{option.label}</span>
                        <b aria-hidden="true">
                          {currentPage.values.includes(option.id) ? "✓" : "○"}
                        </b>
                      </button>
                    ))}
                  </div>
                ) : (
                  <>
                    <label>
                      Поиск
                      <input
                        type="search"
                        value={draft.search ?? ""}
                        onChange={(event) => patch({ search: event.target.value })}
                      />
                    </label>
                    {showStatusFilter ? (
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
                    {projects && projects.length > 0 ? (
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
                        {pages.map((item) => (
                          <button
                            className="filter-row"
                            type="button"
                            key={item.id}
                            data-filter-page={item.id}
                            onClick={() => setPage(item.id)}
                          >
                            <span>{item.title}</span>
                            <small>
                              {item.options
                                .filter((o) => item.values.includes(o.id))
                                .map((o) => o.label)
                                .join(", ")}
                            </small>
                            <b aria-hidden="true">›</b>
                          </button>
                        ))}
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
                      </>
                    )}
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
                    {!mobile && filterableFields.length > 0 ? (
                      <div className="filter-section-group">
                        <strong>Поля и стикеры</strong>
                        {filterableFields.map((setting) => {
                          const selectedValues = draft.fieldFilters?.[setting.fieldId] ?? [];
                          const label = resolveFieldLabel(setting);
                          const choices =
                            setting.field.type === "checkbox"
                              ? [
                                  { id: "true", label: "Отмечено" },
                                  { id: "false", label: "Не отмечено" },
                                ]
                              : setting.field.options.map((option) => ({
                                  id: option.id,
                                  label: `${option.icon ? `${option.icon} ` : ""}${option.label}`,
                                }));
                          return (
                            <fieldset key={setting.fieldId} className="filter-field-multi">
                              <legend>{label}</legend>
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
                                  <span>{choice.label}</span>
                                </label>
                              ))}
                            </fieldset>
                          );
                        })}
                      </div>
                    ) : null}
                    {hasSortControl && sortOptions ? (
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
                    onClick={() => {
                      setDraft({ archived: "active" });
                      setDraftSort(DEFAULT_SORT);
                      setDraftGroupBy(defaultGroupBy);
                    }}
                  >
                    Сбросить
                  </button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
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
                    }}
                  >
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
