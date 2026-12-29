import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  filterMultiSelectOptions,
  mergeSelectedFallbackOptions,
  removeMultiSelectId,
  resolveSelectedOptions,
  toggleMultiSelectId,
  type MultiSelectOption,
} from "../lib/multi-select";
import { NavIcon } from "./NavIcons";

interface MultiSelectPickerProps {
  readonly label: string;
  readonly dialogTitle: string;
  readonly addLabel?: string;
  readonly addAriaLabel: string;
  readonly searchPlaceholder: string;
  readonly searchAriaLabel: string;
  readonly emptyLabel: string;
  readonly noResultsLabel?: string;
  readonly options: readonly MultiSelectOption[];
  readonly selected: readonly string[];
  readonly disabled?: boolean;
  readonly fallbackLabel?: (id: string) => string;
  readonly onChange: (nextSelected: string[]) => void;
}

export function MultiSelectPicker({
  label,
  dialogTitle,
  addLabel = "+ Добавить",
  addAriaLabel,
  searchPlaceholder,
  searchAriaLabel,
  emptyLabel,
  noResultsLabel = "Ничего не найдено.",
  options,
  selected,
  disabled = false,
  fallbackLabel,
  onChange,
}: MultiSelectPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const labelId = useId();
  const dialogId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const closePicker = useCallback(() => {
    setOpen(false);
    setQuery("");
  }, []);

  useEffect(() => {
    if (disabled && open) {
      closePicker();
    }
  }, [disabled, open, closePicker]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(closePicker, ESCAPE_LAYER_PRIORITY.modal + 10);
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal + 10,
      initialFocusSelector: ".multi-select-search",
      restoreFocusElement: triggerRef.current,
    });
    return () => {
      unregisterEscape();
      detachTrap();
    };
  }, [open, closePicker]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selectedOptions = useMemo(
    () => resolveSelectedOptions(options, selected, fallbackLabel),
    [options, selected, fallbackLabel],
  );
  const allPickerOptions = useMemo(
    () => mergeSelectedFallbackOptions(options, selected, fallbackLabel),
    [options, selected, fallbackLabel],
  );
  const filteredOptions = useMemo(
    () => filterMultiSelectOptions(allPickerOptions, query),
    [allPickerOptions, query],
  );

  return (
    <div className="field multi-select-field" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="multi-select-label">
        {label}
      </span>
      <div className="multi-select-chips">
        {selectedOptions.map((item) => (
          <span
            key={item.id}
            className="chip multi-select-chip"
            style={{ borderColor: item.color ?? undefined }}
          >
            <span className="multi-select-chip-label">{item.label}</span>
            <button
              type="button"
              className="multi-select-chip-remove"
              aria-label={`Убрать ${item.label}`}
              title={`Убрать ${item.label}`}
              disabled={disabled}
              onClick={() => onChange(removeMultiSelectId(selected, item.id))}
            >
              <NavIcon name="close" size={16} />
            </button>
          </span>
        ))}
        <button
          ref={triggerRef}
          type="button"
          className="ghost small multi-select-add"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? dialogId : undefined}
          aria-label={addAriaLabel}
          disabled={disabled}
          onClick={() => {
            setQuery("");
            setOpen(true);
          }}
        >
          {addLabel}
        </button>
      </div>
      {open
        ? createPortal(
            <div
              className="multi-select-overlay"
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  closePicker();
                }
              }}
            >
              <div
                ref={dialogRef}
                id={dialogId}
                className="multi-select-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={dialogTitle}
                tabIndex={-1}
              >
                <header className="multi-select-header">
                  <h3>{dialogTitle}</h3>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Закрыть"
                    title="Закрыть"
                    onClick={closePicker}
                  >
                    <NavIcon name="close" size={18} />
                  </button>
                </header>
                <input
                  type="search"
                  className="multi-select-search"
                  value={query}
                  placeholder={searchPlaceholder}
                  aria-label={searchAriaLabel}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                    }
                  }}
                />
                <div className="multi-select-list">
                  {allPickerOptions.length === 0 ? (
                    <p className="muted small multi-select-empty">{emptyLabel}</p>
                  ) : filteredOptions.length === 0 ? (
                    <p className="muted small multi-select-empty">{noResultsLabel}</p>
                  ) : (
                    filteredOptions.map((option) => (
                      <label key={option.id} className="checkbox multi-select-option">
                        <input
                          type="checkbox"
                          checked={selectedSet.has(option.id)}
                          disabled={disabled}
                          onChange={() => onChange(toggleMultiSelectId(selected, option.id))}
                        />
                        {option.color ? (
                          <span
                            className="multi-select-color-dot"
                            style={{ background: option.color }}
                            aria-hidden="true"
                          />
                        ) : null}
                        <span className="multi-select-option-text">
                          <span className="multi-select-option-label">{option.label}</span>
                          {option.meta ? (
                            <span className="multi-select-option-meta">{option.meta}</span>
                          ) : null}
                        </span>
                      </label>
                    ))
                  )}
                </div>
                <footer className="multi-select-footer">
                  <span className="muted small">Выбрано: {selectedOptions.length}</span>
                  <div className="multi-select-footer-actions">
                    {selectedOptions.length > 0 ? (
                      <button
                        type="button"
                        className="ghost small"
                        disabled={disabled}
                        onClick={() => onChange([])}
                      >
                        Очистить
                      </button>
                    ) : null}
                    <button type="button" className="primary small" onClick={closePicker}>
                      Готово
                    </button>
                  </div>
                </footer>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
