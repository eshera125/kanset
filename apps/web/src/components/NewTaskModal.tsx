import { useEffect, useRef, useState } from "react";
import { TASK_PRIORITIES, type ColumnDto, type TaskDto, type TaskPriority } from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { PRIORITY_LABELS } from "../lib/view-utils";

interface NewTaskModalProps {
  projectId: string;
  columns: ColumnDto[];
  initialTitle?: string;
  initialColumnId?: string;
  onClose: () => void;
  onCreated: (task: TaskDto) => void;
}

export function NewTaskModal({
  projectId,
  columns,
  initialTitle = "",
  initialColumnId,
  onClose,
  onCreated,
}: NewTaskModalProps) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("none");
  const [columnId, setColumnId] = useState(initialColumnId ?? columns[0]?.id ?? "");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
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

  const handleSubmit = async () => {
    if (!title.trim()) {
      setError("Укажите название задачи.");
      return;
    }
    if (dueTime && !dueDate) {
      setError("Укажите дату, чтобы задать время срока.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const task = await api.createTask(projectId, {
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        columnId: columnId || undefined,
        dueDate: dueDate || null,
        dueTime: dueTime || null,
      });
      onCreated(task);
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
        aria-label="Новая задача"
        tabIndex={-1}
      >
        <header className="modal-header">
          <h2>Новая задача</h2>
          <button type="button" className="icon-button" aria-label="Закрыть" onClick={onClose}>
            ×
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
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Что нужно сделать?"
            />
          </label>
          <label className="field">
            <span>Описание</span>
            <textarea
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Детали задачи"
            />
          </label>
          <div className="field-grid">
            <label className="field">
              <span>Приоритет</span>
              <select
                value={priority}
                onChange={(event) => setPriority(event.target.value as TaskPriority)}
              >
                {TASK_PRIORITIES.map((value) => (
                  <option key={value} value={value}>
                    {PRIORITY_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Статус</span>
              <select value={columnId} onChange={(event) => setColumnId(event.target.value)}>
                {columns.length === 0 ? <option value="">По умолчанию</option> : null}
                {columns.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Срок</span>
              <input
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Время</span>
              <input
                type="time"
                value={dueTime}
                onChange={(event) => setDueTime(event.target.value)}
              />
            </label>
          </div>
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
              {submitting ? "Создание…" : "Создать задачу"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
