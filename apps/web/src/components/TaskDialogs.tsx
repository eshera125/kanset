import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CHECKLIST_TITLE_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_TITLE_MAX_LENGTH,
  validateTaskTitle,
  type TaskDto,
} from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  addSubtaskTemplate,
  validateSubtaskTemplateInput,
  type SubtaskTemplate,
  type SubtaskTemplateInput,
} from "../lib/subtask-templates";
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

interface SubtaskTemplateDialogProps {
  readonly initialDraft?: SubtaskTemplateInput;
  readonly restoreFocusElement?: HTMLElement | null;
  readonly onSave: (template: SubtaskTemplate) => void;
  readonly onClose: () => void;
}

export function SubtaskTemplateDialog({
  initialDraft,
  restoreFocusElement,
  onSave,
  onClose,
}: SubtaskTemplateDialogProps) {
  const [title, setTitle] = useState(initialDraft?.title ?? "");
  const [description, setDescription] = useState(initialDraft?.description ?? "");
  const [checklistTitle, setChecklistTitle] = useState(initialDraft?.checklistTitle ?? "");
  const [checklistItemsText, setChecklistItemsText] = useState(() => {
    const items = initialDraft?.checklistItems;
    if (typeof items === "string") return items;
    return Array.isArray(items) ? items.join("\n") : "";
  });
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(dialog);
    const unregister = registerBackLayer(
      () => onCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal + 10,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 10,
      initialFocusSelector: 'input[type="text"]',
      restoreFocusElement,
    });
    return () => {
      detachTrap();
      unregister();
      detachViewport();
      unlock();
    };
  }, [restoreFocusElement]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const validation = validateSubtaskTemplateInput({
      title,
      description,
      checklistTitle,
      checklistItems: checklistItemsText,
    });
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    const { template } = addSubtaskTemplate(validation.value);
    onSave(template);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-popover-portal="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal column-dialog subtask-template-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="subtask-template-dialog-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="subtask-template-dialog-title">Шаблон подзадачи</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </div>
        <form className="form-stack" onSubmit={handleSubmit}>
          <label className="field">
            <span>Название подзадачи</span>
            <input
              type="text"
              value={title}
              maxLength={TASK_TITLE_MAX_LENGTH}
              onChange={(event) => {
                setTitle(event.target.value);
                setError(null);
              }}
              placeholder="Например: Проверить перед релизом"
            />
          </label>
          <label className="field">
            <span>Описание (необязательно)</span>
            <textarea
              rows={3}
              value={description}
              maxLength={TASK_DESCRIPTION_MAX_LENGTH}
              onChange={(event) => {
                setDescription(event.target.value);
                setError(null);
              }}
              placeholder="Краткое описание или инструкция"
            />
          </label>
          <label className="field">
            <span>Название чек-листа (необязательно)</span>
            <input
              type="text"
              value={checklistTitle}
              maxLength={CHECKLIST_TITLE_MAX_LENGTH}
              onChange={(event) => {
                setChecklistTitle(event.target.value);
                setError(null);
              }}
              placeholder="Например: Проверка"
            />
          </label>
          <label className="field">
            <span>Пункты чек-листа (по одному в строке)</span>
            <textarea
              rows={3}
              value={checklistItemsText}
              onChange={(event) => {
                setChecklistItemsText(event.target.value);
                setError(null);
              }}
              placeholder={"Проверить требования\nПроверить крайние случаи"}
            />
          </label>
          {error ? (
            <p className="field-error column-dialog-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="button" className="ghost" onClick={onClose}>
              Отмена
            </button>
            <button type="submit" className="primary">
              Сохранить шаблон
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface BulkDeleteTasksDialogProps {
  readonly count: number;
  readonly hard: boolean;
  readonly busy: boolean;
  readonly restoreFocusElement?: HTMLElement | null;
  readonly onConfirm: () => Promise<void>;
  readonly onClose: () => void;
}

export function BulkDeleteTasksDialog({
  count,
  hard,
  busy,
  restoreFocusElement,
  onConfirm,
  onClose,
}: BulkDeleteTasksDialogProps) {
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
      data-bulk-selection-ui="true"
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
        aria-labelledby="bulk-delete-tasks-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="bulk-delete-tasks-title">Удалить выбранные задачи</h2>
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
              ? `Удалить выбранные задачи (${count}) навсегда? Это действие нельзя отменить.`
              : `Переместить выбранные задачи (${count}) в архив?`}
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

export interface MirrorTaskProjectOption {
  readonly id: string;
  readonly name: string;
  readonly color?: string | null;
}

interface MirrorTaskDialogProps {
  readonly task: TaskDto;
  readonly projects: readonly MirrorTaskProjectOption[];
  readonly columnsByProject: Readonly<
    Record<string, readonly { readonly id: string; readonly name?: string }[] | undefined>
  >;
  readonly busy: boolean;
  readonly restoreFocusElement?: HTMLElement | null;
  readonly onSubmit: (input: { projectId: string; columnId: string }) => Promise<void>;
  readonly onClose: () => void;
}

export function MirrorTaskDialog({
  task,
  projects,
  columnsByProject,
  busy,
  restoreFocusElement,
  onSubmit,
  onClose,
}: MirrorTaskDialogProps) {
  const availableProjects = projects.filter(
    (project) => (columnsByProject[project.id] ?? []).length > 0,
  );
  const [projectId, setProjectId] = useState(() => availableProjects[0]?.id ?? "");
  const [columnId, setColumnId] = useState(
    () => columnsByProject[availableProjects[0]?.id ?? ""]?.[0]?.id ?? "",
  );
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
      initialFocusSelector: "select",
      restoreFocusElement,
    });
    return () => {
      detachTrap();
      unregister();
      detachViewport();
      unlock();
    };
  }, [restoreFocusElement]);

  const selectedProjectId = availableProjects.some((project) => project.id === projectId)
    ? projectId
    : (availableProjects[0]?.id ?? "");
  const columns = columnsByProject[selectedProjectId] ?? [];
  const selectedColumnId = columns.some((column) => column.id === columnId)
    ? columnId
    : (columns[0]?.id ?? "");

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    if (!selectedProjectId || !selectedColumnId) {
      setError("Выберите доступный проект и колонку.");
      return;
    }
    setError(null);
    try {
      await onSubmit({ projectId: selectedProjectId, columnId: selectedColumnId });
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
        className="modal column-dialog mirror-task-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mirror-task-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="mirror-task-title">Создать зеркало</h2>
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
        {availableProjects.length === 0 ? (
          <div className="form-stack">
            <p className="muted small">
              Нет доступных проектов и колонок для создания зеркала задачи «{task.title}».
            </p>
            <div className="button-row end">
              <button type="button" className="ghost" onClick={onClose}>
                Закрыть
              </button>
            </div>
          </div>
        ) : (
          <form className="form-stack" onSubmit={(event) => void handleSubmit(event)}>
            <p className="muted small">
              Зеркало «{task.title}» ({task.humanId}) будет связано с оригиналом: содержимое
              синхронизируется, а колонка и завершение остаются независимыми.
            </p>
            <label className="field">
              <span>Проект</span>
              <select
                value={selectedProjectId}
                disabled={busy}
                onChange={(event) => {
                  const nextProjectId = event.target.value;
                  setProjectId(nextProjectId);
                  setColumnId(columnsByProject[nextProjectId]?.[0]?.id ?? "");
                  setError(null);
                }}
              >
                {availableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Колонка</span>
              <select
                value={selectedColumnId}
                disabled={busy || columns.length === 0}
                onChange={(event) => {
                  setColumnId(event.target.value);
                  setError(null);
                }}
              >
                {columns.map((column, index) => (
                  <option key={column.id} value={column.id}>
                    {column.name ?? `Колонка ${index + 1}`}
                  </option>
                ))}
              </select>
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
              <button type="submit" className="primary" disabled={busy || !selectedColumnId}>
                {busy ? "Создание…" : "Создать зеркало"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
