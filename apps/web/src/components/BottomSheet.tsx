import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ESCAPE_LAYER_PRIORITY, registerBackLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { NavIcon } from "./NavIcons";

interface BottomSheetProps {
  readonly label: string;
  readonly onClose: () => void;
  readonly priority?: number;
  readonly restoreFocusRef?: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
}

let openSheets = 0;
let previousOverflow = "";
let previousHtmlOverflow = "";
let previousOverscroll = "";

const SCROLL_LOCK_DIALOG_SELECTOR =
  '.bottom-sheet, .modal, .column-dialog, .filter-dialog, [role="dialog"][aria-modal="true"]';

const findScrollableDialogAncestor = (target: EventTarget | null): HTMLElement | null => {
  if (!(target instanceof Node)) {
    return null;
  }
  const start = target instanceof HTMLElement ? target : target.parentElement;
  if (!start) {
    return null;
  }
  const dialog = start.closest<HTMLElement>(SCROLL_LOCK_DIALOG_SELECTOR);
  if (!dialog) {
    return null;
  }
  let node: HTMLElement | null = start;
  while (node) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    const overflowX = style.overflowX;
    const canScrollY =
      (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
      node.scrollHeight > node.clientHeight;
    const canScrollX =
      (overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay") &&
      node.scrollWidth > node.clientWidth;
    if (canScrollY || canScrollX) {
      return node;
    }
    if (node === dialog) {
      break;
    }
    node = node.parentElement;
  }
  return null;
};

export const SYSTEM_EDGE_GESTURE_MARGIN_PX = 24;

export const isSystemEdgeGesture = (
  event: Event | null | undefined,
  viewportWidth = typeof window !== "undefined" ? window.innerWidth : 0,
): boolean => {
  if (!event || viewportWidth <= 0) {
    return false;
  }
  const touchEvent = event as Partial<TouchEvent>;
  const touches = touchEvent.touches ?? touchEvent.changedTouches;
  if (!touches || touches.length !== 1) {
    return false;
  }
  const clientX = touches[0]?.clientX;
  if (typeof clientX !== "number" || !Number.isFinite(clientX)) {
    return false;
  }
  return (
    clientX <= SYSTEM_EDGE_GESTURE_MARGIN_PX ||
    clientX >= viewportWidth - SYSTEM_EDGE_GESTURE_MARGIN_PX
  );
};

const blockBackgroundScroll = (event: WheelEvent | TouchEvent) => {
  if (!event.cancelable || isSystemEdgeGesture(event)) {
    return;
  }
  if (!findScrollableDialogAncestor(event.target)) {
    event.preventDefault();
  }
};

export function useMobileLayout() {
  const [mobile, setMobile] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 900,
  );
  useEffect(() => {
    const update = () => setMobile(window.innerWidth <= 900);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return mobile;
}

export function lockScroll() {
  if (openSheets++ === 0) {
    previousOverflow = document.body.style.overflow;
    previousHtmlOverflow = document.documentElement.style.overflow;
    previousOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";
    document.addEventListener("wheel", blockBackgroundScroll, { passive: false });
    document.addEventListener("touchmove", blockBackgroundScroll, { passive: false });
  }
  let unlocked = false;
  return () => {
    if (unlocked) return;
    unlocked = true;
    if (openSheets > 0 && --openSheets === 0) {
      document.removeEventListener("wheel", blockBackgroundScroll);
      document.removeEventListener("touchmove", blockBackgroundScroll);
      document.body.style.overflow = previousOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.body.style.overscrollBehavior = previousOverscroll;
    }
  };
}

export function attachViewportFit(element: HTMLElement | null): () => void {
  if (!element || typeof window === "undefined") return () => {};
  const viewport = window.visualViewport;
  const parent = element.parentElement;
  const previousPaddingBottom = parent?.style.paddingBottom ?? "";
  const fit = () => {
    if (window.innerWidth > 900 || (viewport && viewport.scale !== 1)) {
      element.style.removeProperty("max-height");
      if (parent) parent.style.paddingBottom = previousPaddingBottom;
      return;
    }
    const height = viewport?.height ?? window.innerHeight;
    const offsetTop = viewport?.offsetTop ?? 0;
    const keyboardOffset = Math.max(0, window.innerHeight - height - offsetTop);
    element.style.maxHeight = `${Math.max(140, height - 16)}px`;
    if (parent) parent.style.paddingBottom = `${keyboardOffset + 8}px`;
  };
  const onFocus = (event: FocusEvent) => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      element.contains(target) &&
      target.matches("input, textarea, select")
    ) {
      target.scrollIntoView({ block: "nearest" });
    }
  };
  const onViewportChange = () => {
    fit();
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      element.contains(active) &&
      active.matches("input, textarea, select")
    ) {
      active.scrollIntoView({ block: "nearest" });
    }
  };
  fit();
  element.addEventListener("focusin", onFocus);
  viewport?.addEventListener("resize", onViewportChange);
  viewport?.addEventListener("scroll", onViewportChange);
  window.addEventListener("resize", fit);
  return () => {
    element.removeEventListener("focusin", onFocus);
    viewport?.removeEventListener("resize", onViewportChange);
    viewport?.removeEventListener("scroll", onViewportChange);
    window.removeEventListener("resize", fit);
    element.style.removeProperty("max-height");
    if (parent) parent.style.paddingBottom = previousPaddingBottom;
  };
}

export function BottomSheet({
  label,
  onClose,
  restoreFocusRef,
  children,
  priority = ESCAPE_LAYER_PRIORITY.modal + 4,
}: BottomSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const unregister = registerBackLayer(() => onCloseRef.current(), priority);
    const detach = attachFocusTrap({
      container: panel,
      priority,
      restoreFocusElement: restoreFocusRef?.current ?? undefined,
    });
    const unlock = lockScroll();
    const detachViewport = attachViewportFit(panel);
    return () => {
      detachViewport();
      unlock();
      unregister();
      detach();
    };
  }, [priority, restoreFocusRef]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="bottom-sheet-overlay"
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
    >
      <div
        ref={panelRef}
        className="bottom-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="bottom-sheet-handle"
          aria-hidden="true"
          onTouchStart={(event) => {
            if (isSystemEdgeGesture(event.nativeEvent)) {
              touchStartRef.current = null;
              return;
            }
            if (panelRef.current?.scrollTop === 0) {
              touchStartRef.current = event.touches[0]?.clientY ?? null;
            }
          }}
          onTouchCancel={() => {
            touchStartRef.current = null;
          }}
          onTouchEnd={(event) => {
            const start = touchStartRef.current;
            const end = event.changedTouches[0]?.clientY;
            touchStartRef.current = null;
            if (start !== null && end !== undefined && end - start > 80) onCloseRef.current();
          }}
        />
        <button
          type="button"
          className="sheet-close icon-button"
          aria-label="Закрыть"
          title="Закрыть"
          onClick={onClose}
        >
          <NavIcon name="close" size={18} />
        </button>
        {children}
      </div>
    </div>,
    document.body,
  );
}
