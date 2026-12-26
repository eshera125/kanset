export const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

export const getNextTrapFocusIndex = (
  count: number,
  currentIndex: number,
  shiftKey: boolean,
): number | null => {
  if (count <= 0) {
    return null;
  }
  if (currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  if (shiftKey && currentIndex === 0) {
    return count - 1;
  }
  if (!shiftKey && currentIndex === count - 1) {
    return 0;
  }
  return null;
};

export interface TrapElementLike {
  readonly isConnected?: boolean;
  getClientRects(): { readonly length: number };
  matches?(selector: string): boolean;
  focus?(): void;
}

export const canRestoreFocus = <T extends TrapElementLike>(
  element: T | null | undefined,
): element is T => {
  if (!element || !element.isConnected || element.getClientRects().length === 0) {
    return false;
  }
  if (typeof element.matches === "function" && element.matches(":disabled")) {
    return false;
  }
  return true;
};

export interface FocusTrapLayer<TElement = Element> {
  readonly priority: number;
  readonly focus: () => void;
  readonly contains: (element: TElement | null) => boolean;
}

export interface FocusTrapUnregisterResult<TElement = Element> {
  readonly wasTop: boolean;
  readonly nextTop: FocusTrapLayer<TElement> | null;
}

export interface FocusTrapRegistration<TElement = Element> {
  readonly isTop: () => boolean;
  readonly unregister: () => FocusTrapUnregisterResult<TElement>;
}

export class FocusTrapStack<TElement = Element> {
  private readonly layers: FocusTrapLayer<TElement>[] = [];

  register(layer: FocusTrapLayer<TElement>): FocusTrapRegistration<TElement> {
    this.layers.push(layer);
    return {
      isTop: () => this.getTop() === layer,
      unregister: () => {
        const index = this.layers.indexOf(layer);
        if (index === -1) {
          return { wasTop: false, nextTop: this.getTop() };
        }
        const wasTop = this.getTop() === layer;
        this.layers.splice(index, 1);
        return { wasTop, nextTop: this.getTop() };
      },
    };
  }

  getTop(): FocusTrapLayer<TElement> | null {
    let top: FocusTrapLayer<TElement> | null = null;
    for (const layer of this.layers) {
      if (!top || layer.priority >= top.priority) {
        top = layer;
      }
    }
    return top;
  }

  get size(): number {
    return this.layers.length;
  }
}

export const canRestoreFocusToLayer = <T extends TrapElementLike>(
  previousFocus: T | null | undefined,
  nextTop: { readonly contains: (element: T | null) => boolean } | null,
): previousFocus is T => {
  if (!canRestoreFocus(previousFocus)) {
    return false;
  }
  if (!nextTop) {
    return true;
  }
  return nextTop.contains(previousFocus);
};

export interface AttachFocusTrapOptions {
  readonly container: HTMLElement;
  readonly priority?: number;
  readonly initialFocusSelector?: string;
  readonly restoreFocusElement?: HTMLElement | null;
  readonly shouldIgnoreFocusIn?: (target: EventTarget | null) => boolean;
}

const defaultFocusTrapStack = new FocusTrapStack<Element>();

export const attachFocusTrap = ({
  container,
  priority = 0,
  initialFocusSelector,
  restoreFocusElement,
  shouldIgnoreFocusIn,
}: AttachFocusTrapOptions): (() => void) => {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const isVisibleFocusable = (element: HTMLElement): boolean => {
    if (element.getClientRects().length === 0) {
      return false;
    }
    if (element.matches(":disabled")) {
      return false;
    }
    return window.getComputedStyle(element).visibility !== "hidden";
  };

  const getFocusable = (): HTMLElement[] =>
    [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(isVisibleFocusable);

  const focusInitial = () => {
    if (initialFocusSelector) {
      const preferred = container.querySelector<HTMLElement>(initialFocusSelector);
      if (preferred && isVisibleFocusable(preferred)) {
        preferred.focus();
        return;
      }
    }
    const first = getFocusable()[0];
    if (first) {
      first.focus();
      return;
    }
    container.focus();
  };

  const registration = defaultFocusTrapStack.register({
    priority,
    focus: focusInitial,
    contains: (element) => element !== null && container.contains(element),
  });

  if (registration.isTop()) {
    focusInitial();
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || event.defaultPrevented || !registration.isTop()) {
      return;
    }
    const focusable = getFocusable();
    if (focusable.length === 0) {
      event.preventDefault();
      container.focus();
      return;
    }
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const currentIndex = active ? focusable.indexOf(active) : -1;
    const nextIndex = getNextTrapFocusIndex(focusable.length, currentIndex, event.shiftKey);
    if (nextIndex !== null) {
      event.preventDefault();
      focusable[nextIndex]?.focus();
    }
  };

  const onFocusIn = (event: FocusEvent) => {
    if (!registration.isTop()) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Node) || container.contains(target)) {
      return;
    }
    if (shouldIgnoreFocusIn?.(target)) {
      return;
    }
    focusInitial();
  };

  window.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("focusin", onFocusIn);
    const { wasTop, nextTop } = registration.unregister();
    if (!wasTop) {
      return;
    }
    const restoreTarget = restoreFocusElement ?? previousFocus;
    if (
      canRestoreFocusToLayer(restoreTarget, nextTop) &&
      window.getComputedStyle(restoreTarget).visibility !== "hidden"
    ) {
      restoreTarget.focus();
      return;
    }
    nextTop?.focus();
  };
};
