import { useEffect, useRef, useState, type ReactNode } from "react";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { BottomSheet, useMobileLayout } from "./BottomSheet";

interface PopoverMenuProps {
  readonly beforeClose?: () => boolean;
  readonly priority?: number;
  readonly label: string;
  readonly title?: string;
  readonly tooltip?: string;
  readonly triggerClassName?: string;
  readonly triggerContent: ReactNode;
  readonly panelClassName?: string;
  readonly panelRole?: string;
  readonly panelLabel?: string;
  readonly children: (close: () => void) => ReactNode;
}

export function PopoverMenu({
  priority,
  beforeClose,
  label,
  title,
  tooltip,
  triggerClassName = "ghost small",
  triggerContent,
  panelClassName = "compact-popover-panel",
  panelRole = "dialog",
  panelLabel,
  children,
}: PopoverMenuProps) {
  const mobile = useMobileLayout();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const close = (): boolean => {
    if (beforeClose?.() === false) return false;
    setOpen(false);
    if (!mobile) {
      triggerRef.current?.focus();
    }
    return true;
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open || mobile) {
      return;
    }
    let blockedClick = false;
    const isInsidePopover = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      if (containerRef.current?.contains(target)) return true;
      return target instanceof Element && Boolean(target.closest("[data-popover-portal]"));
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (isInsidePopover(event.target)) {
        blockedClick = false;
        return;
      }
      if (!closeRef.current()) {
        blockedClick = true;
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const handleClick = (event: MouseEvent) => {
      if (isInsidePopover(event.target)) {
        blockedClick = false;
        return;
      }
      if (blockedClick) {
        blockedClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!closeRef.current()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const unregisterEscape = registerBackLayer(
      () => {
        closeRef.current();
      },
      priority ?? ESCAPE_LAYER_PRIORITY.modal + 4,
    );
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("click", handleClick, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("click", handleClick, true);
      unregisterEscape();
    };
  }, [open, mobile, priority]);

  return (
    <div className="compact-popover" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-label={label}
        aria-haspopup={panelRole === "dialog" ? "dialog" : "menu"}
        aria-expanded={open}
        title={title ?? label}
        data-tooltip={tooltip}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {triggerContent}
      </button>
      {open && mobile ? (
        <BottomSheet
          label={panelLabel ?? label}
          onClose={close}
          priority={priority}
          restoreFocusRef={triggerRef}
        >
          <div className={panelClassName}>{children(close)}</div>
        </BottomSheet>
      ) : open ? (
        <div className={panelClassName} role={panelRole} aria-label={panelLabel ?? label}>
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
