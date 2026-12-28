import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ARCHIVED_FILTERS,
  TASK_PRIORITIES,
  type ArchivedFilter,
  type ColumnDto,
  type TagDto,
  type TaskPriority,
  type ViewFiltersDto,
  type WorkspaceMemberDto,
} from "@kanset/shared";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { activeFilterKeys } from "../lib/filters";
import { ARCHIVED_LABELS, PRIORITY_LABELS } from "../lib/view-utils";

interface Props {
  filters: ViewFiltersDto;
  columns: ColumnDto[];
  members: WorkspaceMemberDto[];
  tags: TagDto[];
  disabled?: boolean;
  onChange: (filters: ViewFiltersDto) => void;
}

export function TaskFilterBar({ filters, columns, members, tags, disabled, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(filters);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const keys = activeFilterKeys(filters);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    dialog.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    return registerEscapeLayer(close, ESCAPE_LAYER_PRIORITY.modal);
  }, [open]);

  const trapFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const items = dialog.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
    );
    if (!items?.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const patch = (value: Partial<ViewFiltersDto>) =>
    setDraft((current) => ({ ...current, ...value }));
  const names = new Map([
    ...columns.map((item) => [item.id, item.name] as const),
    ...members.map((item) => [item.userId, item.displayName] as const),
    ...tags.map((item) => [item.id, item.name] as const),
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

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="ghost"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => {
          setDraft(filters);
          setOpen(true);
        }}
      >
        Фильтры{keys.length > 0 ? ` (${keys.length})` : ""}
      </button>
      {keys.length > 0 && !disabled ? (
        <button
          type="button"
          className="ghost small"
          onClick={() => onChange({ archived: "active" })}
        >
          Сбросить
        </button>
      ) : null}
      {keys.length > 0 ? (
        <div className="active-filter-chips" aria-label="Активные фильтры">
          {keys.map((key) => (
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
        </div>
      ) : null}
      {open
        ? createPortal(
            <div
              className="filter-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) close();
              }}
            >
              <div
                ref={dialog}
                className="filter-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Фильтры задач"
                onKeyDown={trapFocus}
              >
                <label>
                  Поиск
                  <input
                    type="search"
                    value={draft.search ?? ""}
                    onChange={(event) => patch({ search: event.target.value })}
                  />
                </label>
                <label>
                  Статус
                  <select
                    value={draft.statusIds?.[0] ?? ""}
                    onChange={(event) =>
                      patch({ statusIds: event.target.value ? [event.target.value] : undefined })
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
                      patch({ assigneeIds: event.target.value ? [event.target.value] : undefined })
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
                        responsibleIds: event.target.value ? [event.target.value] : undefined,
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
                      patch({ tagIds: event.target.value ? [event.target.value] : undefined })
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
                    onChange={(event) => patch({ archived: event.target.value as ArchivedFilter })}
                  >
                    {ARCHIVED_FILTERS.map((item) => (
                      <option key={item} value={item}>
                        {ARCHIVED_LABELS[item]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="filter-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setDraft({ archived: "active" })}
                  >
                    Сбросить
                  </button>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      onChange({ ...draft, search: draft.search?.trim() || undefined });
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
