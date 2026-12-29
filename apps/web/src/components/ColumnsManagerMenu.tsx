import { useMemo, useState, type FormEvent } from "react";
import {
  COLUMN_NAME_MAX_LENGTH,
  type ColumnDto,
  type CreateColumnRequest,
  type UpdateColumnRequest,
} from "@kanset/shared";
import {
  COLUMN_COLOR_PRESETS,
  canMoveColumn,
  reorderColumnIds,
  sortColumnsByPosition,
  validateColumnNameDraft,
} from "../lib/columns";
import { ESCAPE_LAYER_PRIORITY } from "../lib/escape-stack";
import { errorMessage } from "../lib/errors";
import { createPortal } from "react-dom";
import { DeleteColumnDialog, RenameColumnDialog } from "./ColumnDialog";
import { NavIcon } from "./NavIcons";
import { PopoverMenu } from "./PopoverMenu";

interface ColumnsManagerMenuProps {
  readonly columns: readonly ColumnDto[];
  readonly taskCountByColumn?: Readonly<Record<string, number>>;
  readonly busy: boolean;
  readonly onCreate: (input: CreateColumnRequest) => Promise<void>;
  readonly onUpdate: (columnId: string, input: UpdateColumnRequest) => Promise<void>;
  readonly onDelete: (columnId: string, moveTo?: string) => Promise<void>;
  readonly onReorder: (columnIds: string[]) => Promise<void>;
}

export function ColumnsManagerMenu({
  columns,
  taskCountByColumn,
  busy,
  onCreate,
  onUpdate,
  onDelete,
  onReorder,
}: ColumnsManagerMenuProps) {
  const [adding, setAdding] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");
  const [newColumnError, setNewColumnError] = useState<string | null>(null);
  const [colorColumnId, setColorColumnId] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<ColumnDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ColumnDto | null>(null);
  const orderedColumns = useMemo(() => sortColumnsByPosition(columns), [columns]);

  const cancelAdd = () => {
    if (busy) return false;
    if (newColumnName.trim() && !window.confirm("Отменить создание колонки?")) return false;
    setAdding(false);
    setNewColumnName("");
    setNewColumnError(null);
    return true;
  };

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const validation = validateColumnNameDraft(newColumnName);
    if (!validation.ok) {
      setNewColumnError(validation.error);
      return;
    }
    setNewColumnError(null);
    try {
      await onCreate({ name: validation.value });
      setNewColumnName("");
      setAdding(false);
    } catch (caught) {
      setNewColumnError(errorMessage(caught));
    }
  };

  const handleReorderStep = (columnId: string, direction: "left" | "right") => {
    if (busy) {
      return;
    }
    const next = reorderColumnIds(orderedColumns, columnId, direction);
    if (!next) {
      return;
    }
    void onReorder(next).catch(() => {
      // The parent workspace shows the error banner.
    });
  };

  const handleUpdate = (columnId: string, input: UpdateColumnRequest) => {
    if (busy) {
      return;
    }
    void onUpdate(columnId, input).catch(() => {
      // The parent workspace shows the error banner.
    });
  };

  return (
    <>
      <PopoverMenu
        priority={ESCAPE_LAYER_PRIORITY.modal + 6}
        beforeClose={() => {
          if (renameTarget || deleteTarget) {
            return false;
          }
          if (colorColumnId) {
            setColorColumnId(null);
            return false;
          }
          if (adding) {
            cancelAdd();
            return false;
          }
          return true;
        }}
        label="Колонки"
        title="Колонки"
        triggerClassName="ghost small board-columns-trigger"
        triggerContent={
          <>
            <NavIcon name="columns" size={16} />
            <span className="board-columns-trigger-label">Колонки</span>
          </>
        }
        panelClassName="compact-popover-panel columns-manager-panel"
        panelLabel="Управление колонками проекта"
      >
        {() => (
          <div className="columns-manager">
            <div className="columns-manager-head">
              <strong>Колонки проекта</strong>
              <button
                type="button"
                className="ghost small"
                aria-label="Добавить колонку"
                title="Добавить колонку"
                disabled={busy}
                onClick={() => {
                  if (adding) cancelAdd();
                  else setAdding(true);
                  setNewColumnError(null);
                }}
              >
                + Колонка
              </button>
            </div>
            {adding ? (
              <form
                className="columns-manager-add-form"
                onSubmit={(event) => void handleCreateSubmit(event)}
              >
                <input
                  type="text"
                  autoFocus
                  value={newColumnName}
                  maxLength={COLUMN_NAME_MAX_LENGTH}
                  disabled={busy}
                  placeholder="Название колонки"
                  aria-label="Название новой колонки"
                  onChange={(event) => {
                    setNewColumnName(event.target.value);
                    setNewColumnError(null);
                  }}
                />
                {newColumnError ? (
                  <p className="field-error column-dialog-error" role="alert">
                    {newColumnError}
                  </p>
                ) : null}
                <div className="button-row">
                  <button type="submit" className="primary small" disabled={busy}>
                    {busy ? "Добавление…" : "Добавить"}
                  </button>
                  <button type="button" className="ghost small" disabled={busy} onClick={cancelAdd}>
                    Отмена
                  </button>
                </div>
              </form>
            ) : null}
            {orderedColumns.length === 0 ? (
              <p className="muted small">Колонок пока нет. Создайте первую колонку.</p>
            ) : (
              <div className="columns-manager-list">
                {orderedColumns.map((column) => {
                  const canLeft = canMoveColumn(orderedColumns, column.id, "left");
                  const canRight = canMoveColumn(orderedColumns, column.id, "right");
                  const colorOpen = colorColumnId === column.id;
                  return (
                    <div className="columns-manager-row" key={column.id}>
                      <div className="columns-manager-row-head">
                        <span
                          className="column-color"
                          style={{ background: column.color ?? undefined }}
                          aria-hidden="true"
                        />
                        <span className="columns-manager-name" title={column.name}>
                          {column.name}
                        </span>
                        {column.isDoneColumn ? <span className="chip done">готовая</span> : null}
                        {column.hidden ? <span className="chip muted-chip">свёрнута</span> : null}
                      </div>
                      <div className="columns-manager-actions">
                        <button
                          type="button"
                          className="ghost small columns-manager-icon"
                          aria-label={`Переместить колонку «${column.name}» влево`}
                          title="Переместить влево"
                          disabled={busy || !canLeft}
                          onClick={() => handleReorderStep(column.id, "left")}
                        >
                          <NavIcon name="chevron-left" size={16} />
                        </button>
                        <button
                          type="button"
                          className="ghost small columns-manager-icon"
                          aria-label={`Переместить колонку «${column.name}» вправо`}
                          title="Переместить вправо"
                          disabled={busy || !canRight}
                          onClick={() => handleReorderStep(column.id, "right")}
                        >
                          <NavIcon name="chevron-right" size={16} />
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          aria-label={
                            column.hidden
                              ? `Развернуть колонку «${column.name}»`
                              : `Свернуть колонку «${column.name}»`
                          }
                          disabled={busy}
                          onClick={() => handleUpdate(column.id, { hidden: !column.hidden })}
                        >
                          {column.hidden ? "Развернуть" : "Свернуть"}
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          aria-label={
                            column.isDoneColumn
                              ? `Снять признак «готовая» с колонки «${column.name}»`
                              : `Сделать колонку «${column.name}» готовой`
                          }
                          disabled={busy}
                          onClick={() =>
                            handleUpdate(column.id, {
                              isDoneColumn: !column.isDoneColumn,
                            })
                          }
                        >
                          {column.isDoneColumn ? "Не готовая" : "Готовая"}
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          aria-label={`Изменить цвет колонки «${column.name}»`}
                          aria-expanded={colorOpen}
                          disabled={busy}
                          onClick={() =>
                            setColorColumnId((current) =>
                              current === column.id ? null : column.id,
                            )
                          }
                        >
                          Цвет
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          aria-label={`Переименовать колонку «${column.name}»`}
                          disabled={busy}
                          onClick={() => {
                            setRenameTarget(column);
                          }}
                        >
                          Переименовать
                        </button>
                        <button
                          type="button"
                          className="ghost small danger"
                          aria-label={`Удалить колонку «${column.name}»`}
                          disabled={busy}
                          onClick={() => {
                            setDeleteTarget(column);
                          }}
                        >
                          Удалить
                        </button>
                      </div>
                      {colorOpen ? (
                        <div
                          className="column-color-row columns-manager-colors"
                          role="group"
                          aria-label={`Цвет колонки ${column.name}`}
                        >
                          {COLUMN_COLOR_PRESETS.map((preset) => (
                            <button
                              key={preset.value}
                              type="button"
                              className={`column-color-swatch ${
                                column.color === preset.value ? "active" : ""
                              }`.trim()}
                              style={{ background: preset.value }}
                              aria-label={preset.label}
                              title={preset.label}
                              disabled={busy}
                              onClick={() => {
                                setColorColumnId(null);
                                handleUpdate(column.id, { color: preset.value });
                              }}
                            />
                          ))}
                          <button
                            type="button"
                            className="column-color-clear"
                            disabled={busy}
                            onClick={() => {
                              setColorColumnId(null);
                              handleUpdate(column.id, { color: null });
                            }}
                          >
                            Без
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </PopoverMenu>
      {renameTarget
        ? createPortal(
            <RenameColumnDialog
              column={renameTarget}
              busy={busy}
              onSubmit={(name) => onUpdate(renameTarget.id, { name })}
              onClose={() => setRenameTarget(null)}
            />,
            document.body,
          )
        : null}
      {deleteTarget
        ? createPortal(
            <DeleteColumnDialog
              column={deleteTarget}
              allColumns={orderedColumns}
              visibleTaskCount={taskCountByColumn?.[deleteTarget.id] ?? 0}
              busy={busy}
              onConfirm={(moveTo) => onDelete(deleteTarget.id, moveTo)}
              onClose={() => setDeleteTarget(null)}
            />,
            document.body,
          )
        : null}
    </>
  );
}
