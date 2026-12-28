import { useEffect, useRef, useState } from "react";
import {
  TASK_PRIORITIES,
  type ColumnDto,
  type ProjectFieldSettingDto,
  type TaskDto,
  type TaskPriority,
} from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { resolveFieldLabel } from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { stickerChipStyle } from "../lib/stickers";
import { PRIORITY_LABELS } from "../lib/view-utils";
import { StickerQuickModal } from "./StickerQuickModal";

interface NewTaskModalProps {
  projectId: string;
  columns: ColumnDto[];
  workspaceId?: string;
  canManageStickers?: boolean;
  initialTitle?: string;
  initialColumnId?: string;
  onClose: () => void;
  onCreated: (task: TaskDto) => void;
  onFieldsChanged?: () => void;
}

export function NewTaskModal({
  projectId,
  columns,
  workspaceId,
  canManageStickers = false,
  initialTitle = "",
  initialColumnId,
  onClose,
  onCreated,
  onFieldsChanged,
}: NewTaskModalProps) {
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("none");
  const [columnId, setColumnId] = useState(initialColumnId ?? columns[0]?.id ?? "");
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [fieldSettings, setFieldSettings] = useState<ProjectFieldSettingDto[]>([]);
  const [selectedStickers, setSelectedStickers] = useState<Record<string, boolean>>({});
  const [stickerModalOpen, setStickerModalOpen] = useState(false);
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

  const loadStickerFields = async (): Promise<ProjectFieldSettingDto[]> => {
    const settings = await api.listProjectFields(projectId);
    const stickerSettings = settings.filter(
      (setting) => setting.visible && setting.field.type === "checkbox",
    );
    setFieldSettings(stickerSettings);
    return stickerSettings;
  };

  useEffect(() => {
    let cancelled = false;
    api
      .listProjectFields(projectId)
      .then((settings) => {
        if (!cancelled) {
          setFieldSettings(
            settings.filter((setting) => setting.visible && setting.field.type === "checkbox"),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFieldSettings([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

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
      const fieldValues: Record<string, unknown> = {};
      for (const setting of fieldSettings) {
        if (selectedStickers[setting.fieldId] === true) {
          fieldValues[setting.fieldId] = true;
        }
      }
      const task = await api.createTask(projectId, {
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        columnId: columnId || undefined,
        dueDate: dueDate || null,
        dueTime: dueTime || null,
        ...(Object.keys(fieldValues).length > 0 ? { fieldValues } : {}),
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
          <div className="field sticker-picker-field">
            <span>Стикеры</span>
            {fieldSettings.length === 0 ? (
              <span className="muted small">Стикеров пока нет.</span>
            ) : (
              <div className="sticker-picker-list">
                {fieldSettings.map((setting) => {
                  const checked = selectedStickers[setting.fieldId] === true;
                  const label = resolveFieldLabel(setting);
                  const color = setting.color ?? setting.field.color ?? null;
                  const icon = setting.icon ?? setting.field.icon ?? null;
                  return (
                    <label
                      key={setting.fieldId}
                      className={`sticker-picker-option ${checked ? "active" : ""}`.trim()}
                      style={stickerChipStyle(color)}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={submitting}
                        onChange={(event) =>
                          setSelectedStickers((current) => ({
                            ...current,
                            [setting.fieldId]: event.target.checked,
                          }))
                        }
                      />
                      {icon ? <span aria-hidden="true">{icon}</span> : null}
                      <span>{label}</span>
                    </label>
                  );
                })}
              </div>
            )}
            {canManageStickers && workspaceId ? (
              <div className="button-row">
                <button
                  type="button"
                  className="ghost small"
                  disabled={submitting}
                  onClick={() => setStickerModalOpen(true)}
                >
                  + Стикер
                </button>
              </div>
            ) : null}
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
      {stickerModalOpen && workspaceId ? (
        <StickerQuickModal
          workspaceId={workspaceId}
          projectId={projectId}
          onCreated={async (created) => {
            onFieldsChanged?.();
            try {
              const settings = await loadStickerFields();
              if (settings.some((setting) => setting.fieldId === created.id)) {
                setSelectedStickers((current) => ({ ...current, [created.id]: true }));
              }
            } catch (caught) {
              setError(errorMessage(caught));
            } finally {
              setStickerModalOpen(false);
            }
          }}
          onClose={() => setStickerModalOpen(false)}
        />
      ) : null}
    </div>
  );
}
