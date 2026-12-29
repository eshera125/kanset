import { useEffect, useRef, useState } from "react";
import {
  ARCHIVED_FILTERS,
  TASK_PRIORITIES,
  TASK_SORT_FIELDS,
  type ArchivedFilter,
  type BoardDto,
  type BoardGroupingField,
  type ColumnDto,
  type ProjectFieldSettingDto,
  type SortDirection,
  type TagDto,
  type TaskPriority,
  type TaskSortField,
  type ViewFiltersDto,
  type ViewKind,
  type ViewSortDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { buildBoardGroupingOptions, isCustomFieldGroupingDragDisabled } from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { TASK_SORT_LABELS } from "../lib/format";
import {
  ARCHIVED_LABELS,
  buildBoardHiddenColumnOptions,
  PRIORITY_LABELS,
  resolveDialogHiddenColumns,
  TABLE_COLUMNS,
  type HiddenColumnOption,
} from "../lib/view-utils";
import { NavIcon } from "./NavIcons";

export type { HiddenColumnOption };

export interface SavedViewDialogData {
  name: string;
  kind: ViewKind;
  scopeKind: "project" | "workspace";
  groupingField: BoardGroupingField | null;
  filters: ViewFiltersDto;
  sort: ViewSortDto[];
  hiddenColumns: string[];
  pinned: boolean;
}

interface SavedViewDialogProps {
  mode: "create" | "edit";
  initialName: string;
  initialKind: ViewKind;
  initialScopeKind: "project" | "workspace";
  initialGroupingField: BoardGroupingField;
  initialFiltersByKind: Record<"board" | "table", ViewFiltersDto>;
  initialSortByKind: Record<"board" | "table", ViewSortDto[]>;
  initialHiddenColumns: string[];
  initialPinned: boolean;
  activeBoard: BoardDto | null;
  columns: ColumnDto[];
  members: WorkspaceMemberDto[];
  tags: TagDto[];
  fieldSettings: readonly ProjectFieldSettingDto[];
  onSubmit: (data: SavedViewDialogData) => Promise<void>;
  onClose: () => void;
}

const TABLE_HIDDEN_OPTIONS: HiddenColumnOption[] = TABLE_COLUMNS.map((column) => ({
  key: column.key,
  label: column.label,
}));

const firstValue = (values: readonly string[] | undefined): string => values?.[0] ?? "";

export function SavedViewDialog({
  mode,
  initialName,
  initialKind,
  initialScopeKind,
  initialGroupingField,
  initialFiltersByKind,
  initialSortByKind,
  initialHiddenColumns,
  initialPinned,
  activeBoard,
  columns,
  members,
  tags,
  fieldSettings,
  onSubmit,
  onClose,
}: SavedViewDialogProps) {
  const startKind: ViewKind = initialKind;
  const startFiltersKind: "board" | "table" = startKind === "table" ? "table" : "board";
  const [name, setName] = useState(initialName);
  const [kind, setKind] = useState<ViewKind>(startKind);
  const [scopeKind, setScopeKind] = useState<"project" | "workspace">(initialScopeKind);
  const [groupingField, setGroupingField] = useState<BoardGroupingField>(initialGroupingField);
  const [filters, setFilters] = useState<ViewFiltersDto>(() => ({
    ...initialFiltersByKind[startFiltersKind],
  }));
  const [sort, setSort] = useState<ViewSortDto[]>(() => [...initialSortByKind[startFiltersKind]]);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    () => new Set(initialHiddenColumns),
  );
  const [pinned, setPinned] = useState(initialPinned);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onCloseRef = useRef(onClose);
  const dialogRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.modal);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    return attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: 'input[type="text"]',
    });
  }, []);

  const boardOptionsForGroup = (nextGroupBy: BoardGroupingField): HiddenColumnOption[] =>
    buildBoardHiddenColumnOptions({
      groupBy: nextGroupBy,
      activeBoard,
      columns,
      members,
      tags,
    });

  const options =
    kind === "board"
      ? boardOptionsForGroup(groupingField)
      : kind === "table"
        ? TABLE_HIDDEN_OPTIONS
        : [];
  const groupingOptions = buildBoardGroupingOptions(fieldSettings, groupingField);
  const dragDisabled = isCustomFieldGroupingDragDisabled(groupingField);
  const primarySort: ViewSortDto = sort[0] ?? { field: "position", direction: "asc" };

  const patchFilters = (patch: Partial<ViewFiltersDto>) => {
    setFilters((current) => ({ ...current, ...patch }));
  };

  const updatePrimarySort = (next: ViewSortDto) => {
    setSort((current) => (current.length > 1 ? [next, ...current.slice(1)] : [next]));
  };

  const toggleHidden = (key: string) => {
    setHiddenColumns((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const changeKind = (nextKind: ViewKind) => {
    setKind(nextKind);
    setHiddenColumns(new Set());
    const sourceKind: "board" | "table" = nextKind === "table" ? "table" : "board";
    setFilters({ ...initialFiltersByKind[sourceKind] });
    setSort([...initialSortByKind[sourceKind]]);
  };

  const changeGroupingField = (nextGroupingField: BoardGroupingField) => {
    const nextOptions = boardOptionsForGroup(nextGroupingField);
    setHiddenColumns((current) => {
      const next = resolveDialogHiddenColumns({
        kind: kind === "table" ? "table" : "board",
        groupingField: nextGroupingField,
        previousGroupingField: groupingField,
        hiddenColumns: [...current],
        options: nextOptions,
      });
      return new Set(next);
    });
    setGroupingField(nextGroupingField);
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError("Укажите название представления.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        name: name.trim(),
        kind,
        scopeKind,
        groupingField: kind === "calendar" ? null : groupingField,
        filters: kind === "calendar" ? {} : filters,
        sort: kind === "calendar" ? [] : sort,
        hiddenColumns: kind === "calendar" ? [] : [...hiddenColumns],
        pinned,
      });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Сохранение представления"
        tabIndex={-1}
      >
        <header className="modal-header">
          <h2>{mode === "create" ? "Сохранить представление" : "Обновить представление"}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <label className="field">
            <span>Название</span>
            <input
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Например, Срочные задачи"
            />
          </label>
          <div className="field-grid">
            <label className="field">
              <span>Тип</span>
              <select
                value={kind}
                onChange={(event) => {
                  const raw = event.target.value;
                  changeKind(raw === "table" ? "table" : raw === "calendar" ? "calendar" : "board");
                }}
              >
                <option value="board">Доска</option>
                <option value="table">Таблица</option>
                <option value="calendar">Календарь</option>
              </select>
            </label>
            {mode === "create" ? (
              <label className="field">
                <span>Область</span>
                <select
                  value={scopeKind}
                  onChange={(event) =>
                    setScopeKind(event.target.value === "workspace" ? "workspace" : "project")
                  }
                >
                  <option value="project">Текущий проект</option>
                  <option value="workspace">Всё пространство</option>
                </select>
              </label>
            ) : null}
            {kind === "board" ? (
              <label className="field">
                <span>Группировка</span>
                <select
                  value={groupingField}
                  onChange={(event) =>
                    changeGroupingField(event.target.value as BoardGroupingField)
                  }
                >
                  {groupingOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {dragDisabled ? (
                  <span className="muted small">
                    Перетаскивание карточек между колонками недоступно для этой группировки.
                  </span>
                ) : null}
              </label>
            ) : null}
          </div>
          {kind === "calendar" ? (
            <p className="muted small">
              Календарное представление сохраняет название, закрепление и область видимости без
              фильтров, сортировки, группировки и скрытых колонок.
            </p>
          ) : (
            <>
              <label className="field">
                <span>Поиск</span>
                <input
                  type="search"
                  value={filters.search ?? ""}
                  onChange={(event) => patchFilters({ search: event.target.value || undefined })}
                  placeholder="По названию и описанию"
                />
              </label>
              <div className="field-grid">
                <label className="field">
                  <span>Статус</span>
                  <select
                    value={firstValue(filters.statusIds)}
                    onChange={(event) =>
                      patchFilters({
                        statusIds: event.target.value ? [event.target.value] : undefined,
                      })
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
                <label className="field">
                  <span>Приоритет</span>
                  <select
                    value={firstValue(filters.priorities)}
                    onChange={(event) =>
                      patchFilters({
                        priorities: event.target.value
                          ? [event.target.value as TaskPriority]
                          : undefined,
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
                <label className="field">
                  <span>Назначенный</span>
                  <select
                    value={firstValue(filters.assigneeIds)}
                    onChange={(event) =>
                      patchFilters({
                        assigneeIds: event.target.value ? [event.target.value] : undefined,
                      })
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
                <label className="field">
                  <span>Ответственный</span>
                  <select
                    value={firstValue(filters.responsibleIds)}
                    onChange={(event) =>
                      patchFilters({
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
                <label className="field">
                  <span>Тег</span>
                  <select
                    value={firstValue(filters.tagIds)}
                    onChange={(event) =>
                      patchFilters({
                        tagIds: event.target.value ? [event.target.value] : undefined,
                      })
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
                <label className="field">
                  <span>Архив</span>
                  <select
                    value={filters.archived ?? "active"}
                    onChange={(event) =>
                      patchFilters({ archived: event.target.value as ArchivedFilter })
                    }
                  >
                    {ARCHIVED_FILTERS.map((value) => (
                      <option key={value} value={value}>
                        {ARCHIVED_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Сортировка</span>
                  <select
                    value={primarySort.field}
                    onChange={(event) =>
                      updatePrimarySort({
                        field: event.target.value as TaskSortField,
                        direction: primarySort.direction,
                      })
                    }
                  >
                    {TASK_SORT_FIELDS.map((field) => (
                      <option key={field} value={field}>
                        {TASK_SORT_LABELS[field]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Направление</span>
                  <select
                    value={primarySort.direction}
                    onChange={(event) =>
                      updatePrimarySort({
                        field: primarySort.field,
                        direction: event.target.value as SortDirection,
                      })
                    }
                  >
                    <option value="asc">По возрастанию</option>
                    <option value="desc">По убыванию</option>
                  </select>
                </label>
              </div>
              <fieldset className="checkbox-group">
                <legend>Скрытые колонки</legend>
                {options.length === 0 ? (
                  <p className="muted small">Нет доступных колонок для скрытия.</p>
                ) : (
                  <div className="checkbox-grid">
                    {options.map((option) => (
                      <label key={option.key} className="checkbox">
                        <input
                          type="checkbox"
                          checked={hiddenColumns.has(option.key)}
                          onChange={() => toggleHidden(option.key)}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            </>
          )}
          <label className="checkbox">
            <input
              type="checkbox"
              checked={pinned}
              onChange={(event) => setPinned(event.target.checked)}
            />
            <span>Закрепить представление</span>
          </label>
          {error ? (
            <p className="banner error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="button" className="ghost" onClick={onClose}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Сохранение…" : mode === "create" ? "Сохранить" : "Обновить"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
