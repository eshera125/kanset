import { useEffect, useRef, useState, type ReactNode } from "react";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";

interface PopoverMenuProps {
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
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node | null)) {
        setOpen(false);
      }
    };
    const unregisterEscape = registerEscapeLayer(() => {
      setOpen(false);
      triggerRef.current?.focus();
    }, ESCAPE_LAYER_PRIORITY.modal + 4);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      unregisterEscape();
    };
  }, [open]);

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
        onClick={() => setOpen((value) => !value)}
      >
        {triggerContent}
      </button>
      {open ? (
        <div className={panelClassName} role={panelRole} aria-label={panelLabel ?? label}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
