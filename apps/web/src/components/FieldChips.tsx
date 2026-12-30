import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FieldChip } from "../lib/fields";
import { fitChipsByWidth } from "../lib/filters";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { stickerChipStyle, type StickerChipStyle } from "../lib/stickers";
import { BottomSheet, useMobileLayout } from "./BottomSheet";
import { NavIcon } from "./NavIcons";

interface FieldChipsProps {
  chips: readonly FieldChip[];
  overflowChips?: readonly FieldChip[];
  allChips?: readonly FieldChip[];
  overflowLabel?: string;
  className?: string;
}

const chipStyle = (chip: FieldChip): StickerChipStyle => stickerChipStyle(chip.color);

const formatChipTitle = (chip: FieldChip): string =>
  chip.hideFieldLabel ? chip.text : `${chip.fieldLabel}: ${chip.text}`;

function FieldChipItems({ chips }: { readonly chips: readonly FieldChip[] }) {
  return (
    <>
      {chips.map((chip) => {
        const label = formatChipTitle(chip);
        const content = (
          <>
            {chip.icon ? (
              <span className="sticker-chip-icon" aria-hidden="true">
                {chip.icon}
              </span>
            ) : null}
            {chip.hideFieldLabel ? null : (
              <span className="sticker-chip-label">{chip.fieldLabel}</span>
            )}
            <span className="sticker-chip-text">{chip.text}</span>
          </>
        );
        if (chip.href) {
          return (
            <a
              key={chip.key}
              className="chip sticker-chip sticker-link"
              style={chipStyle(chip)}
              href={chip.href}
              target="_blank"
              rel="noreferrer noopener"
              draggable={false}
              title={label}
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {content}
            </a>
          );
        }
        return (
          <span
            key={chip.key}
            className="chip sticker-chip"
            style={chipStyle(chip)}
            title={label}
            aria-label={label}
          >
            {content}
          </span>
        );
      })}
    </>
  );
}

export function CardFieldChips({
  chips,
  maxCount,
}: {
  readonly chips: readonly FieldChip[];
  readonly maxCount: number;
}) {
  const [ready, setReady] = useState(false);
  const [visibleCount, setVisibleCount] = useState(maxCount);
  const rowRef = useRef<HTMLSpanElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const signature = JSON.stringify(chips);

  useEffect(() => setReady(true), []);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const measureRow = measureRef.current;
    if (!row || !measureRow) return;
    let active = true;
    const measure = () => {
      if (!active) return;
      const items = Array.from(measureRow.querySelectorAll<HTMLElement>("[data-chip-measure]"));
      const overflows = Array.from(
        measureRow.querySelectorAll<HTMLElement>("[data-overflow-measure]"),
      );
      const firstWidth = items[0]?.getBoundingClientRect().width ?? 0;
      const overflowWidth =
        chips.length > 1
          ? (overflows[chips.length - 2]?.getBoundingClientRect().width ?? 0) + 4
          : 0;
      const allWidth =
        items.reduce((sum, item) => sum + item.getBoundingClientRect().width, 0) +
        Math.max(0, items.length - 1) * 4;
      const minWidth =
        maxCount === 0
          ? (overflows[chips.length - 1]?.getBoundingClientRect().width ?? 0)
          : chips.length <= maxCount
            ? Math.min(allWidth, firstWidth + overflowWidth)
            : firstWidth + overflowWidth;
      row.style.setProperty("--card-field-min-width", `${minWidth}px`);
      const width = row.getBoundingClientRect().width;
      if (width <= 0) return;
      const indices = items.map((_, index) => index);
      const fitted = fitChipsByWidth(indices, {
        maxWidth: width,
        maxRows: 1,
        maxCount,
        gap: 4,
        measureItem: (index) => items[index]?.getBoundingClientRect().width ?? 0,
        overflowWidth: (count) => overflows[count - 1]?.getBoundingClientRect().width ?? 0,
      });
      setVisibleCount(fitted.visible.length);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(row);
    const measuredItems = measureRow.querySelectorAll<HTMLElement>(
      "[data-chip-measure], [data-overflow-measure]",
    );
    measuredItems.forEach((item) => observer?.observe(item));
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      active = false;
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [ready, signature, maxCount, chips.length]);

  if (chips.length === 0) return null;
  const count = Math.min(visibleCount, maxCount, chips.length);
  return (
    <span className="card-field-chips" ref={rowRef}>
      <FieldChips
        chips={chips.slice(0, count)}
        overflowChips={chips.slice(count)}
        allChips={chips}
      />
      {ready ? (
        <span className="card-chip-measure" ref={measureRef} aria-hidden="true">
          {chips.map((chip) => (
            <span data-chip-measure="" key={chip.key}>
              <FieldChipItems chips={[chip]} />
            </span>
          ))}
          {chips.map((chip, index) => (
            <span
              className="chip sticker-chip sticker-overflow-chip"
              data-overflow-measure=""
              key={chip.key}
            >
              +{index + 1}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

export function FieldChips({
  chips,
  overflowChips = [],
  allChips,
  overflowLabel = "Стикеры задачи",
  className,
}: FieldChipsProps) {
  const [listOpen, setListOpen] = useState(false);
  const mobile = useMobileLayout();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const hasOverflow = overflowChips.length > 0;
  const fullList = allChips ?? [...chips, ...overflowChips];

  useEffect(() => {
    if (!hasOverflow && listOpen) {
      setListOpen(false);
    }
  }, [hasOverflow, listOpen]);

  useLayoutEffect(() => {
    if (!listOpen || mobile) return;
    const menu = popoverRef.current;
    const trigger = triggerRef.current;
    if (!menu || !trigger) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = rect.top;
      const flip = below < menu.scrollHeight + 14 && above > below;
      menu.style.maxHeight = `${Math.min(260, Math.max(0, (flip ? above : below) - 14))}px`;
      menu.style.top = flip ? "auto" : `${rect.bottom + 6}px`;
      menu.style.bottom = flip ? `${window.innerHeight - rect.top + 6}px` : "auto";
      const right = Math.min(rect.right, window.innerWidth - 8);
      menu.style.left = `${Math.max(8, Math.min(rect.left, right - menu.offsetWidth))}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [listOpen, mobile]);

  useEffect(() => {
    if (!listOpen || mobile) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      setListOpen(false);
    };
    const unregisterEscape = registerBackLayer(() => {
      setListOpen(false);
      triggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 6);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [listOpen, mobile]);

  if (chips.length === 0 && !hasOverflow) {
    return null;
  }

  const containerClass = className ? `field-chips ${className}` : "field-chips";
  const overflowTitle = `Ещё стикеры: ${overflowChips.map(formatChipTitle).join(", ")}`;

  return (
    <span className={containerClass}>
      <FieldChipItems chips={chips} />
      {hasOverflow ? (
        <>
          <button
            ref={triggerRef}
            type="button"
            className="chip sticker-chip sticker-overflow-chip"
            title={overflowTitle}
            aria-label={`${overflowLabel}: показать ещё ${overflowChips.length}`}
            aria-haspopup="dialog"
            aria-expanded={listOpen}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setListOpen((current) => !current);
            }}
          >
            +{overflowChips.length}
          </button>
          {listOpen && mobile ? (
            <BottomSheet
              label={overflowLabel}
              onClose={() => setListOpen(false)}
              restoreFocusRef={triggerRef}
            >
              <div className="sticker-overflow-sheet">
                <header className="sticker-overflow-header">
                  <strong>{overflowLabel}</strong>
                </header>
                <div className="field-chips sticker-overflow-list">
                  <FieldChipItems chips={fullList} />
                </div>
              </div>
            </BottomSheet>
          ) : listOpen && typeof document !== "undefined" ? (
            createPortal(
              <div
                ref={popoverRef}
                className="sticker-overflow-popover"
                role="dialog"
                aria-label={overflowLabel}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="sticker-overflow-header">
                  <strong>{overflowLabel}</strong>
                  <button
                    type="button"
                    className="icon-button small"
                    aria-label="Закрыть список стикеров"
                    title="Закрыть список стикеров"
                    onClick={() => {
                      setListOpen(false);
                      triggerRef.current?.focus();
                    }}
                  >
                    <NavIcon name="close" size={16} />
                  </button>
                </div>
                <div className="field-chips sticker-overflow-list">
                  <FieldChipItems chips={fullList} />
                </div>
              </div>,
              document.body,
            )
          ) : null}
        </>
      ) : null}
    </span>
  );
}
