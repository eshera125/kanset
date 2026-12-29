import { useEffect, useRef, useState } from "react";
import type { FieldDefinitionDto } from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { validateFieldDefinitionForm } from "../lib/fields";
import { attachFocusTrap } from "../lib/focus-trap";
import { DEFAULT_STICKER_COLOR, DEFAULT_STICKER_ICON } from "../lib/stickers";
import { attachViewportFit, lockScroll } from "./BottomSheet";
import { NavIcon } from "./NavIcons";
import { StickerDesignFields } from "./StickerDesignFields";

interface StickerQuickModalProps {
  workspaceId: string;
  projectId: string;
  onCreated: (field: FieldDefinitionDto) => void | Promise<void>;
  onClose: () => void;
}

export function StickerQuickModal({
  workspaceId,
  projectId,
  onCreated,
  onClose,
}: StickerQuickModalProps) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string>(DEFAULT_STICKER_ICON);
  const [color, setColor] = useState<string>(DEFAULT_STICKER_COLOR);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const requestClose = () => {
    if (submitting) return;
    const dirty = name.trim() || icon !== DEFAULT_STICKER_ICON || color !== DEFAULT_STICKER_COLOR;
    if (!dirty || window.confirm("Отменить создание стикера?")) onClose();
  };
  const onCloseRef = useRef(requestClose);
  onCloseRef.current = requestClose;

  useEffect(() => {
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(dialogRef.current);
    const unregister = registerBackLayer(
      () => onCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal + 1,
    );
    return () => {
      detachViewport();
      unregister();
      unlock();
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    return attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 1,
      initialFocusSelector: 'input[type="text"]',
    });
  }, []);

  const handleSubmit = async () => {
    const validated = validateFieldDefinitionForm({
      name,
      type: "checkbox",
      options: [],
      color,
      icon,
      projectId,
    });
    if (!validated.ok) {
      setError(describeApiError(400, validated.error));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const created = await api.createField(workspaceId, validated.value);
      await onCreated(created);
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
          requestClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        className="modal sticker-quick-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Новый стикер"
        tabIndex={-1}
      >
        <header className="modal-header">
          <h2>Новый стикер</h2>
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
          <StickerDesignFields
            name={name}
            icon={icon}
            color={color}
            disabled={submitting}
            onNameChange={setName}
            onIconChange={setIcon}
            onColorChange={setColor}
          />
          <p className="muted small">
            Стикер сохранится в пространстве и станет доступен в других задачах и проектах.
          </p>
          {error ? (
            <p className="banner error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end modal-actions">
            <button type="button" className="ghost" disabled={submitting} onClick={requestClose}>
              Отмена
            </button>
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Сохранение…" : "Создать стикер"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
