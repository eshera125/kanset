import { useEffect, useRef, useState, type FormEvent } from "react";
import { COLUMN_NAME_MAX_LENGTH, type ColumnDto } from "@kanset/shared";
import { resolveDeleteColumnOptions, validateColumnNameDraft } from "../lib/columns";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";

interface RenameColumnDialogProps {
  column: ColumnDto;
  busy: boolean;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}

export function RenameColumnDialog({ column, busy, onSubmit, onClose }: RenameColumnDialogProps) {
  const [name, setName] = useState(column.name);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(() => {
      if (!busyRef.current) {
        onCloseRef.current();
      }
    }, ESCAPE_LAYER_PRIORITY.modal + 10);
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 10,
      initialFocusSelector: 'input[type="text"]',
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const validation = validateColumnNameDraft(name);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    if (validation.value === column.name) {
      onClose();
      return;
    }
    setError(null);
    try {
      await onSubmit(validation.value);
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal column-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-column-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="rename-column-title">Переименовать колонку</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)}>
          <label className="field">
            <span>Название</span>
            <input
              type="text"
              value={name}
              maxLength={COLUMN_NAME_MAX_LENGTH}
              disabled={busy}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
              placeholder="Название колонки"
            />
          </label>
          {error ? (
            <p className="field-error column-dialog-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="button" className="ghost" disabled={busy} onClick={onClose}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? "Сохранение…" : "Сохранить"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface DeleteColumnDialogProps {
  column: ColumnDto;
  allColumns: readonly ColumnDto[];
  visibleTaskCount: number;
  busy: boolean;
  onConfirm: (moveTo?: string) => Promise<void>;
  onClose: () => void;
}

export function DeleteColumnDialog({
  column,
  allColumns,
  visibleTaskCount,
  busy,
  onConfirm,
  onClose,
}: DeleteColumnDialogProps) {
  const targetOptions = resolveDeleteColumnOptions(allColumns, column.id);
  const [moveTo, setMoveTo] = useState(targetOptions[0]?.id ?? "");
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;
  const blockedLastWithTasks = targetOptions.length === 0 && visibleTaskCount > 0;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(() => {
      if (!busyRef.current) {
        onCloseRef.current();
      }
    }, ESCAPE_LAYER_PRIORITY.modal + 10);
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 10,
      initialFocusSelector: "select, button.ghost",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  const handleConfirm = async () => {
    if (blockedLastWithTasks) {
      return;
    }
    setError(null);
    try {
      await onConfirm(targetOptions.length > 0 && moveTo ? moveTo : undefined);
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal column-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-column-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="delete-column-title">Удалить колонку «{column.name}»?</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="form-stack">
          {blockedLastWithTasks ? (
            <p className="field-error column-dialog-error" role="alert">
              Нельзя удалить единственную колонку, пока в ней есть задачи ({visibleTaskCount}).
              Сначала создайте другую колонку.
            </p>
          ) : targetOptions.length > 0 ? (
            <label className="field">
              <span>
                {visibleTaskCount > 0
                  ? `В колонке задач: ${visibleTaskCount}. Перенести задачи в:`
                  : "Если в колонке есть скрытые или архивные задачи, перенести их в:"}
              </span>
              <select
                value={moveTo}
                disabled={busy}
                onChange={(event) => setMoveTo(event.target.value)}
              >
                {targetOptions.map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted small">
              Это единственная колонка. Она будет удалена, если в ней нет задач.
            </p>
          )}
          {error ? (
            <p className="field-error column-dialog-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="button" className="ghost" disabled={busy} onClick={onClose}>
              Отмена
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy || blockedLastWithTasks}
              onClick={() => void handleConfirm()}
            >
              {busy ? "Удаление…" : "Удалить колонку"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
