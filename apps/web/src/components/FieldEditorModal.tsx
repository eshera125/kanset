import { useEffect, useRef, useState } from "react";
import {
  FIELD_OPTIONS_MAX_COUNT,
  FIELD_TYPES,
  type FieldDefinitionDto,
  type FieldOptionDto,
  type FieldType,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import {
  FIELD_TYPE_LABELS,
  isOptionFieldType,
  nextFieldOptionId,
  validateFieldDefinitionForm,
} from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { DEFAULT_STICKER_COLOR, DEFAULT_STICKER_ICON, stickerChipStyle } from "../lib/stickers";
import { NavIcon } from "./NavIcons";
import { StickerDesignFields } from "./StickerDesignFields";

interface FieldEditorModalProps {
  workspaceId: string;
  projectId?: string;
  mode: "create" | "edit";
  initialType?: FieldType;
  attachToProject?: boolean;
  field?: FieldDefinitionDto;
  onSaved: (field: FieldDefinitionDto) => void;
  onClose: () => void;
}

interface OptionDraft {
  id: string;
  label: string;
  color: string;
  icon: string;
}

const toOptionDrafts = (field: FieldDefinitionDto | undefined): OptionDraft[] =>
  (field?.options ?? []).map((option) => ({
    id: option.id,
    label: option.label,
    color: option.color ?? "",
    icon: option.icon ?? "",
  }));

export function FieldEditorModal({
  workspaceId,
  projectId,
  mode,
  initialType,
  attachToProject = false,
  field,
  onSaved,
  onClose,
}: FieldEditorModalProps) {
  const [name, setName] = useState(field?.name ?? "");
  const [type, setType] = useState<FieldType>(field?.type ?? initialType ?? "text");
  const [icon, setIcon] = useState(field ? (field.icon ?? "") : DEFAULT_STICKER_ICON);
  const [color, setColor] = useState(field ? (field.color ?? "") : DEFAULT_STICKER_COLOR);
  const [options, setOptions] = useState<OptionDraft[]>(() => toOptionDrafts(field));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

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

  const showOptions = isOptionFieldType(type);

  const addOption = () => {
    setOptions((current) => {
      if (current.length >= FIELD_OPTIONS_MAX_COUNT) {
        return current;
      }
      const id = nextFieldOptionId(current.map((option) => option.id));
      return [...current, { id, label: "", color: "", icon: "" }];
    });
  };

  const patchOption = (id: string, patch: Partial<OptionDraft>) => {
    setOptions((current) =>
      current.map((option) => (option.id === id ? { ...option, ...patch } : option)),
    );
  };

  const removeOption = (id: string) => {
    setOptions((current) => current.filter((option) => option.id !== id));
  };

  const handleSubmit = async () => {
    const optionDtos: FieldOptionDto[] = showOptions
      ? options.map((option) => ({
          id: option.id,
          label: option.label.trim(),
          color: option.color.trim() || null,
          icon: option.icon.trim() || null,
        }))
      : [];
    const validated = validateFieldDefinitionForm({
      name,
      type,
      options: optionDtos,
      color,
      icon,
      ...(mode === "create" && attachToProject && projectId ? { projectId } : {}),
    });
    if (!validated.ok) {
      setError(describeApiError(400, validated.error));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const saved =
        mode === "edit" && field
          ? await api.updateField(field.id, {
              name: validated.value.name,
              color: validated.value.color ?? null,
              icon: validated.value.icon ?? null,
              ...(showOptions ? { options: validated.value.options ?? [] } : {}),
            })
          : await api.createField(workspaceId, validated.value);
      onSaved(saved);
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
        className="modal field-editor-modal"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "create" ? "Новое поле" : "Редактирование поля"}
        tabIndex={-1}
      >
        <header className="modal-header">
          <h2>{mode === "create" ? "Новое поле" : "Редактирование поля"}</h2>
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
            <span>Название поля</span>
            <input
              type="text"
              value={name}
              disabled={submitting}
              onChange={(event) => setName(event.target.value)}
              placeholder="Например, Приоритет клиента"
            />
          </label>
          <label className="field">
            <span>Тип поля</span>
            <select
              value={type}
              disabled={mode === "edit" || submitting}
              onChange={(event) => setType(event.target.value as FieldType)}
            >
              {FIELD_TYPES.map((fieldType) => (
                <option key={fieldType} value={fieldType}>
                  {FIELD_TYPE_LABELS[fieldType]}
                </option>
              ))}
            </select>
            {mode === "edit" ? (
              <span className="muted small">Тип созданного поля изменить нельзя.</span>
            ) : null}
          </label>
          <fieldset className="sticker-appearance-fieldset">
            <legend>Иконка, цвет и предпросмотр</legend>
            <StickerDesignFields
              name={name}
              icon={icon}
              color={color}
              disabled={submitting}
              showName={false}
              onIconChange={setIcon}
              onColorChange={setColor}
            />
          </fieldset>
          {showOptions ? (
            <fieldset className="field-options-editor">
              <legend>Варианты списка</legend>
              {options.length === 0 ? (
                <p className="muted small">Добавьте варианты, которые можно будет выбрать.</p>
              ) : (
                <div className="field-option-list">
                  {options.map((option, index) => (
                    <div key={option.id} className="field-option-row">
                      <div className="field-option-preview">
                        <span className="chip sticker-chip" style={stickerChipStyle(option.color)}>
                          {option.icon ? (
                            <span className="sticker-chip-icon" aria-hidden="true">
                              {option.icon}
                            </span>
                          ) : null}
                          <span className="sticker-chip-text">
                            {option.label.trim() || `Вариант ${index + 1}`}
                          </span>
                        </span>
                      </div>
                      <label className="field">
                        <span>Название варианта {index + 1}</span>
                        <input
                          type="text"
                          value={option.label}
                          disabled={submitting}
                          onChange={(event) =>
                            patchOption(option.id, { label: event.target.value })
                          }
                          placeholder="Например, Высокий"
                        />
                      </label>
                      <label className="field">
                        <span>Цвет</span>
                        <input
                          type="text"
                          value={option.color}
                          disabled={submitting}
                          onChange={(event) =>
                            patchOption(option.id, { color: event.target.value })
                          }
                          placeholder="#60a5fa"
                        />
                      </label>
                      <label className="field">
                        <span>Иконка</span>
                        <input
                          type="text"
                          value={option.icon}
                          disabled={submitting}
                          onChange={(event) => patchOption(option.id, { icon: event.target.value })}
                          placeholder="★"
                        />
                      </label>
                      <button
                        type="button"
                        className="ghost small"
                        disabled={submitting}
                        aria-label={`Удалить вариант ${index + 1}`}
                        onClick={() => removeOption(option.id)}
                      >
                        Удалить
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="button-row">
                <button
                  type="button"
                  className="ghost small"
                  disabled={submitting || options.length >= FIELD_OPTIONS_MAX_COUNT}
                  onClick={addOption}
                >
                  Добавить вариант
                </button>
              </div>
            </fieldset>
          ) : null}
          {error ? (
            <p className="banner error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="button" className="ghost" disabled={submitting} onClick={onClose}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Сохранение…" : mode === "create" ? "Создать" : "Сохранить"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
