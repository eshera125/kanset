import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  TASK_PRIORITIES,
  type ColumnDto,
  type CreateTaskRequest,
  type ProjectFieldSettingDto,
  type TaskDto,
  type TaskPriority,
} from "@kanset/shared";
import { api } from "../api";
import { confirmDiscardComposer, type ComposerFocusTarget } from "../lib/composer";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { resolveFieldPresentation } from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { stickerChipStyle } from "../lib/stickers";
import { PRIORITY_LABELS } from "../lib/view-utils";
import { attachViewportFit, lockScroll } from "./BottomSheet";
import { NavIcon } from "./NavIcons";
import { StickerQuickModal } from "./StickerQuickModal";

interface NewTaskModalProps {
  projectId: string;
  columns: ColumnDto[];
  workspaceId?: string;
  canManageStickers?: boolean;
  initialTitle?: string;
  initialColumnId?: string;
  initialPayload?: CreateTaskRequest;
  restoreFocus?: ComposerFocusTarget;
  onClose: () => void;
  onCreated: (task: TaskDto, submittedPayload?: CreateTaskRequest) => void;
  onFieldsChanged?: () => void;
}

const initialCheckboxStickers = (
  fieldValues: Readonly<Record<string, unknown>> | undefined,
): Record<string, boolean> => {
  if (!fieldValues) {
    return {};
  }
  const initial: Record<string, boolean> = {};
  for (const [fieldId, value] of Object.entries(fieldValues)) {
    if (value === true) {
      initial[fieldId] = true;
    }
  }
  return initial;
};

export function NewTaskModal({
  projectId,
  columns,
  workspaceId,
  canManageStickers = false,
  initialTitle = "",
  initialColumnId,
  initialPayload,
  restoreFocus,
  onClose,
  onCreated,
  onFieldsChanged,
}: NewTaskModalProps) {
  const defaultPriority: TaskPriority = initialPayload?.priority ?? "none";
  const defaultColumnId = initialColumnId ?? initialPayload?.columnId ?? columns[0]?.id ?? "";
  const initialStickersRef = useRef<Record<string, boolean>>(
    initialCheckboxStickers(initialPayload?.fieldValues),
  );
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>(defaultPriority);
  const [columnId, setColumnId] = useState(defaultColumnId);
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [fieldSettings, setFieldSettings] = useState<ProjectFieldSettingDto[]>([]);
  const [selectedStickers, setSelectedStickers] = useState<Record<string, boolean>>(
    () => initialStickersRef.current,
  );
  const [stickerModalOpen, setStickerModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onCloseRef = useRef(onClose);
  const dialogRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef<ComposerFocusTarget | undefined>(restoreFocus);
  const createdRef = useRef(false);
  const submittingRef = useRef(false);
  restoreFocusRef.current = restoreFocus;

  const stickersChanged = (): boolean => {
    const initial = initialStickersRef.current;
    const keys = new Set([...Object.keys(initial), ...Object.keys(selectedStickers)]);
    for (const key of keys) {
      if (Boolean(selectedStickers[key]) !== Boolean(initial[key])) {
        return true;
      }
    }
    return false;
  };

  const requestClose = () => {
    if (submittingRef.current) return;
    const dirty =
      title.trim() !== initialTitle.trim() ||
      Boolean(description.trim() || dueDate || dueTime) ||
      priority !== defaultPriority ||
      columnId !== defaultColumnId ||
      stickersChanged();
    if (confirmDiscardComposer(dirty)) onClose();
  };
  onCloseRef.current = requestClose;

  useEffect(() => {
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(dialogRef.current);
    return () => {
      detachViewport();
      unlock();
    };
  }, []);

  useEffect(() => {
    if (!canManageStickers) {
      setStickerModalOpen(false);
    }
  }, [canManageStickers]);

  useEffect(() => {
    return registerBackLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.modal);
  }, []);

  const loadStickerFields = async (): Promise<ProjectFieldSettingDto[]> => {
    const settings = await api.listProjectFields(projectId);
    const stickerSettings = settings.filter(
      (setting) =>
        setting.visible && setting.field.archivedAt === null && setting.field.type === "checkbox",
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
            settings.filter(
              (setting) =>
                setting.visible &&
                setting.field.archivedAt === null &&
                setting.field.type === "checkbox",
            ),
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
    const detach = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: 'input[type="text"]',
      restoreFocusElement: restoreFocusRef.current?.element ?? undefined,
    });
    return () => {
      detach();
      const target = restoreFocusRef.current;
      if (
        !createdRef.current &&
        target?.element &&
        (!target.isCurrent || target.isCurrent()) &&
        document.activeElement === target.element &&
        target.selectionStart !== null &&
        target.selectionEnd !== null
      ) {
        try {
          const max = target.element.value.length;
          const start = Math.min(Math.max(0, target.selectionStart), max);
          const end = Math.min(Math.max(start, target.selectionEnd), max);
          target.element.setSelectionRange(start, end, target.selectionDirection ?? undefined);
        } catch {
          // ignore inputs that do not support selection ranges
        }
      }
    };
  }, []);

  const handleSubmit = async () => {
    if (submittingRef.current) return;
    if (!title.trim()) {
      setError("Укажите название задачи.");
      return;
    }
    if (dueTime && !dueDate) {
      setError("Укажите дату, чтобы задать время срока.");
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const fieldValues: Record<string, unknown> = { ...(initialPayload?.fieldValues ?? {}) };
      for (const setting of fieldSettings) {
        if (selectedStickers[setting.fieldId] === true) {
          fieldValues[setting.fieldId] = true;
        } else if (fieldValues[setting.fieldId] === true) {
          delete fieldValues[setting.fieldId];
        }
      }
      const payload: CreateTaskRequest = {
        ...(initialPayload?.assigneeIds !== undefined
          ? { assigneeIds: initialPayload.assigneeIds }
          : {}),
        ...(initialPayload?.responsibleUserId !== undefined
          ? { responsibleUserId: initialPayload.responsibleUserId }
          : {}),
        ...(initialPayload?.tagIds !== undefined ? { tagIds: initialPayload.tagIds } : {}),
        title: title.trim(),
        description: description.trim() || undefined,
        priority,
        columnId: columnId || undefined,
        dueDate: dueDate || null,
        dueTime: dueTime || null,
        ...(Object.keys(fieldValues).length > 0 ? { fieldValues } : {}),
      };
      const task = await api.createTask(projectId, payload);
      createdRef.current = true;
      onCreated(task, payload);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestClose();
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
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={requestClose}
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
                  const { label, color, icon } = resolveFieldPresentation(setting);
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
          <div className="button-row end modal-actions">
            <button type="button" className="ghost" onClick={requestClose}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Создание…" : "Создать задачу"}
            </button>
          </div>
        </form>
      </section>
      {stickerModalOpen && canManageStickers && workspaceId && typeof document !== "undefined"
        ? createPortal(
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
            />,
            document.body,
          )
        : null}
    </div>
  );
}
