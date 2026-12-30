export const ESCAPE_LAYER_PRIORITY = {
  panel: 10,
  modal: 40,
  drawer: 60,
} as const;

export interface EscapeLayer {
  readonly priority: number;
  readonly onClose: () => void;
}

export interface EscapeKeyEvent {
  readonly key: string;
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  preventDefault?(): void;
}

export interface EscapeEventTarget {
  addEventListener(type: "keydown", listener: (event: EscapeKeyEvent) => void): void;
  removeEventListener(type: "keydown", listener: (event: EscapeKeyEvent) => void): void;
}

export class EscapeStack {
  private readonly layers: EscapeLayer[] = [];
  private listening = false;
  private readonly handleKeyDown = (event: EscapeKeyEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) {
      return;
    }
    if (this.handleEscape()) {
      event.preventDefault?.();
    }
  };

  constructor(private readonly target: EscapeEventTarget | null = null) {}

  register(onClose: () => void, priority = 0): () => void {
    const layer: EscapeLayer = { priority, onClose };
    this.layers.push(layer);
    if (!this.listening && this.target) {
      this.target.addEventListener("keydown", this.handleKeyDown);
      this.listening = true;
    }
    return () => {
      const index = this.layers.indexOf(layer);
      if (index === -1) {
        return;
      }
      this.layers.splice(index, 1);
      if (this.layers.length === 0 && this.listening && this.target) {
        this.target.removeEventListener("keydown", this.handleKeyDown);
        this.listening = false;
      }
    };
  }

  getTop(): EscapeLayer | null {
    let top: EscapeLayer | null = null;
    for (const layer of this.layers) {
      if (!top || layer.priority >= top.priority) {
        top = layer;
      }
    }
    return top;
  }

  handleEscape(): boolean {
    const top = this.getTop();
    if (!top) {
      return false;
    }
    top.onClose();
    return true;
  }

  get size(): number {
    return this.layers.length;
  }
}

const getBrowserTarget = (): EscapeEventTarget | null => {
  if (typeof window === "undefined") {
    return null;
  }
  return window as unknown as EscapeEventTarget;
};

const defaultEscapeStack = new EscapeStack(getBrowserTarget());

export const registerEscapeLayer = (onClose: () => void, priority = 0): (() => void) =>
  defaultEscapeStack.register(onClose, priority);

// One same-URL entry protects the whole stack, including cancelled draft exits.
let backLayers = 0;
let armed = false;
let unwinding = false;
let lastOverlayPopStateEvent: Event | null = null;
const idleListeners = new Set<() => void>();

const notifyIdleIfReady = () => {
  if (!backLayers && !armed && !unwinding) {
    for (const listener of [...idleListeners]) {
      listener();
    }
  }
};

const syncBackEntry = () => {
  if (typeof window === "undefined" || unwinding) return;
  if (backLayers && !armed) {
    window.history.pushState({ ...window.history.state, kanSetOverlay: true }, "");
    armed = true;
    window.addEventListener("popstate", handleBack);
  } else if (!backLayers && armed) {
    unwinding = true;
    window.history.back();
  } else {
    notifyIdleIfReady();
  }
};

function handleBack(event: PopStateEvent) {
  window.removeEventListener("popstate", handleBack);
  lastOverlayPopStateEvent = event;
  queueMicrotask(() => {
    if (lastOverlayPopStateEvent === event) {
      lastOverlayPopStateEvent = null;
    }
  });
  armed = false;
  if (!unwinding) defaultEscapeStack.handleEscape();
  unwinding = false;
  queueMicrotask(syncBackEntry);
}

export const isOverlayPopState = (event: Event): boolean =>
  armed || event === lastOverlayPopStateEvent;

export const isOverlayHistoryBusy = (): boolean => backLayers > 0 || armed || unwinding;

export const onBackOverlayIdle = (listener: () => void): (() => void) => {
  idleListeners.add(listener);
  return () => {
    idleListeners.delete(listener);
  };
};

export const registerBackLayer = (onClose: () => void, priority = 0): (() => void) => {
  const remove = registerEscapeLayer(onClose, priority);
  backLayers += 1;
  queueMicrotask(syncBackEntry);
  return () => {
    remove();
    backLayers -= 1;
    queueMicrotask(syncBackEntry);
  };
};
