import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { NavIcon } from "./NavIcons";

interface SidebarMoreMenuProps {
  readonly triggerLabel: string;
  readonly triggerTitle?: string;
  readonly triggerClassName?: string;
  readonly menuLabel: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: (close: () => void) => ReactNode;
}

export function SidebarMoreMenu({
  triggerLabel,
  triggerTitle,
  triggerClassName,
  menuLabel,
  open: controlledOpen,
  onOpenChange,
  children,
}: SidebarMoreMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const close = useCallback(() => {
    if (!isControlled) {
      setUncontrolledOpen(false);
    }
    onOpenChangeRef.current?.(false);
  }, [isControlled]);

  const toggle = () => {
    const next = !open;
    if (!isControlled) {
      setUncontrolledOpen(next);
    }
    onOpenChangeRef.current?.(next);
  };

  useEffect(() => {
    if (!open) return;
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      setStyle({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 222)),
        top: Math.max(12, Math.min(rect.bottom + 4, window.innerHeight - 280)),
      });
    };
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !trigger.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      ) {
        close();
      }
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("mousedown", outside);
    const priority = ESCAPE_LAYER_PRIORITY.drawer + 1;
    const unregister = registerEscapeLayer(close, priority);
    const detachTrap = menu.current
      ? attachFocusTrap({
          container: menu.current,
          priority,
          restoreFocusElement: trigger.current,
        })
      : () => {};

    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("mousedown", outside);
      unregister();
      detachTrap();
    };
  }, [open, close]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    );
    if (buttons.length === 0) return;
    event.preventDefault();
    if (event.key === "Home") {
      buttons[0]?.focus();
      return;
    }
    if (event.key === "End") {
      buttons[buttons.length - 1]?.focus();
      return;
    }
    const active =
      document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    const currentIndex = active ? buttons.indexOf(active) : -1;
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      currentIndex === -1
        ? delta === 1
          ? 0
          : buttons.length - 1
        : (currentIndex + delta + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  };

  const buttonClass = triggerClassName
    ? `icon-button sidebar-more-btn ${triggerClassName}`
    : "icon-button sidebar-more-btn";

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={buttonClass}
        aria-label={triggerLabel}
        title={triggerTitle ?? triggerLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <NavIcon name="more" size={16} />
      </button>
      {open
        ? createPortal(
            <div
              ref={menu}
              className="sidebar-project-menu"
              style={style}
              role="dialog"
              aria-label={menuLabel}
              tabIndex={-1}
              onKeyDown={handleMenuKeyDown}
            >
              {children(close)}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
