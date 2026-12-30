import { useEffect, useRef, useState, type FormEvent } from "react";
import { TASK_TITLE_MAX_LENGTH, validateTaskTitle, type TaskDto } from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { attachViewportFit, lockScroll } from "./BottomSheet";
import { NavIcon } from "./NavIcons";

interface RenameTaskDialogProps {
  readonly task: TaskDto;
  readonly busy: boolean;
  readonly restoreFocusElement?: HTMLElement | null;
  readonly onSubmit: (title: string) => Promise<void>;
  readonly onClose: () => void;
}

export function RenameTaskDialog({
  task,
  busy,
  restoreFocusElement,
  onSubmit,
  onClose,
}: RenameTaskDialogProps) {
  const [title, setTitle] = useState(task.title);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(dialog);
    const unregister = registerBackLayer(() => {
      if (!busyRef.current) {
        onCloseRef.current();
      }
    }, ESCAPE_LAYER_PRIORITY.modal + 10);
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 10,
      initialFocusSelector: 'input[type="text"]',
      restoreFocusElement,
    });
    inputRef.current?.select();
    return () => {
      detachTrap();
      unregister();
      detachViewport();
      unlock();
    };
  }, [restoreFocusElement]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const validation = validateTaskTitle(title);
    if (!validation.ok) {
      setError(
        validation.error === "title_too_long"
          ? `Название не длиннее ${TASK_TITLE_MAX_LENGTH} символов.`
          : "Укажите название задачи.",
      );
      return;
    }
    if (validation.value === task.title) {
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
      data-popover-portal="true"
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
        aria-labelledby="rename-task-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="rename-task-title">Переименовать задачу</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            disabled={busy}
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </div>
        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)}>
          <label className="field">
            <span>Название</span>
            <input
              ref={inputRef}
              type="text"
              value={title}
              maxLength={TASK_TITLE_MAX_LENGTH}
              disabled={busy}
              onChange={(event) => {
                setTitle(event.target.value);
                setError(null);
              }}
              placeholder="Название задачи"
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

interface DeleteTaskDialogProps {
  readonly task: TaskDto;
  readonly hard: boolean;
  readonly busy: boolean;
  readonly restoreFocusElement?: HTMLElement | null;
  readonly onConfirm: () => Promise<void>;
  readonly onClose: () => void;
}

export function DeleteTaskDialog({
  task,
  hard,
  busy,
  restoreFocusElement,
  onConfirm,
  onClose,
}: DeleteTaskDialogProps) {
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
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(dialog);
    const unregister = registerBackLayer(() => {
      if (!busyRef.current) {
        onCloseRef.current();
      }
    }, ESCAPE_LAYER_PRIORITY.modal + 10);
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 10,
      initialFocusSelector: "button.ghost",
      restoreFocusElement,
    });
    return () => {
      detachTrap();
      unregister();
      detachViewport();
      unlock();
    };
  }, [restoreFocusElement]);

  const handleConfirm = async () => {
    if (busy) {
      return;
    }
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-popover-portal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal column-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-task-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="delete-task-title">Удалить задачу</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            disabled={busy}
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </div>
        <div className="form-stack">
          <p className="muted small">
            {hard
              ? `Удалить задачу «${task.title}» (${task.humanId}) навсегда? ` +
                "Это действие нельзя отменить."
              : `Удалить задачу «${task.title}» (${task.humanId})? ` +
                "Задача будет перемещена в архив."}
          </p>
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
              disabled={busy}
              onClick={() => void handleConfirm()}
            >
              {busy ? "Удаление…" : "Удалить"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
