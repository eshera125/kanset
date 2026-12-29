export type StartupView = "my-tasks" | "calendar" | "notes" | "places" | "project";

export const STARTUP_VIEWS: readonly StartupView[] = [
  "my-tasks",
  "calendar",
  "notes",
  "places",
  "project",
];

export const parseStartupView = (search: string | null | undefined): StartupView | null => {
  if (!search) {
    return null;
  }
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (!query) {
    return null;
  }
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(query);
  } catch {
    return null;
  }
  const view = params.get("view");
  if (!view) {
    return null;
  }
  return (STARTUP_VIEWS as readonly string[]).includes(view) ? (view as StartupView) : null;
};

export interface WorkspaceSelectNavInput {
  readonly currentNavMode: StartupView;
  readonly pendingStartupView: StartupView | null;
  readonly targetWorkspaceKind: "team" | "personal" | null;
}

export interface WorkspaceSelectNavResult {
  readonly nextNavMode: StartupView;
  readonly nextPendingStartupView: StartupView | null;
}

export const resolveWorkspaceSelectNav = ({
  currentNavMode,
  pendingStartupView,
  targetWorkspaceKind,
}: WorkspaceSelectNavInput): WorkspaceSelectNavResult => {
  if (pendingStartupView !== null && pendingStartupView !== "project") {
    if (targetWorkspaceKind === "team") {
      return {
        nextNavMode: pendingStartupView,
        nextPendingStartupView: null,
      };
    }
    return {
      nextNavMode: currentNavMode,
      nextPendingStartupView: pendingStartupView,
    };
  }
  return {
    nextNavMode: "project",
    nextPendingStartupView: null,
  };
};

export interface ManifestShortcutIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: string;
}

export interface ManifestShortcut {
  readonly name: string;
  readonly short_name?: string;
  readonly description?: string;
  readonly url: string;
  readonly icons: readonly ManifestShortcutIcon[];
}

const SHORTCUT_ICON: ManifestShortcutIcon = {
  src: "/icons/cat-white-192.png",
  sizes: "192x192",
  type: "image/png",
};

export const MANIFEST_SHORTCUTS: readonly ManifestShortcut[] = [
  {
    name: "Мои задачи",
    short_name: "Мои задачи",
    description: "Открыть представление «Мои задачи»",
    url: "/?view=my-tasks",
    icons: [SHORTCUT_ICON],
  },
  {
    name: "Календарь",
    short_name: "Календарь",
    description: "Открыть календарь команды",
    url: "/?view=calendar",
    icons: [SHORTCUT_ICON],
  },
  {
    name: "Заметки",
    short_name: "Заметки",
    description: "Открыть заметки пространства",
    url: "/?view=notes",
    icons: [SHORTCUT_ICON],
  },
];

const shortcutSearch = (url: string): string => {
  try {
    return new URL(url, "https://kanset.local").search;
  } catch {
    return "";
  }
};

export const isManifestShortcut = (value: unknown): value is ManifestShortcut => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.name !== "string" || candidate.name.trim().length === 0) {
    return false;
  }
  if (typeof candidate.url !== "string") {
    return false;
  }
  if (parseStartupView(shortcutSearch(candidate.url)) === null) {
    return false;
  }
  if (!Array.isArray(candidate.icons) || candidate.icons.length === 0) {
    return false;
  }
  return candidate.icons.every((icon) => {
    if (typeof icon !== "object" || icon === null) {
      return false;
    }
    const entry = icon as Record<string, unknown>;
    return (
      typeof entry.src === "string" &&
      typeof entry.sizes === "string" &&
      typeof entry.type === "string"
    );
  });
};

export const validateManifestShortcuts = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0 && value.every(isManifestShortcut);

export interface InstallPromptChoice {
  readonly outcome: "accepted" | "dismissed";
  readonly platform: string;
}

export interface DeferredInstallPrompt {
  preventDefault?: () => void;
  prompt: () => Promise<void>;
  readonly userChoice: Promise<InstallPromptChoice>;
}

export type InstallState = "unavailable" | "available" | "installed";
export type InstallOutcome = "accepted" | "dismissed" | "unavailable";
export type InstallAffordance = "prompt" | "ios-hint" | null;

export interface PwaNavigatorLike {
  readonly standalone?: boolean;
  readonly userAgent?: string;
  readonly platform?: string;
  readonly maxTouchPoints?: number;
}

export interface MediaQueryListLike {
  readonly matches: boolean;
}

export interface PwaEnvironment {
  readonly matchMedia?: (query: string) => MediaQueryListLike | null;
  readonly navigator?: PwaNavigatorLike | null;
}

const browserEnvironment = (): PwaEnvironment => globalThis as unknown as PwaEnvironment;

export const STANDALONE_DISPLAY_MODES = ["standalone", "fullscreen", "minimal-ui"] as const;

export const isStandalone = (env: PwaEnvironment = browserEnvironment()): boolean => {
  const nav = env.navigator;
  if (nav?.standalone === true) {
    return true;
  }
  const matchMedia = env.matchMedia;
  if (typeof matchMedia === "function") {
    for (const mode of STANDALONE_DISPLAY_MODES) {
      try {
        if (matchMedia.call(env, `(display-mode: ${mode})`)?.matches === true) {
          return true;
        }
      } catch {
        // ignore unsupported media queries
      }
    }
  }
  return false;
};

export const isIosDevice = (
  nav: PwaNavigatorLike | null | undefined = browserEnvironment().navigator,
): boolean => {
  if (!nav) {
    return false;
  }
  const userAgent = nav.userAgent ?? "";
  const platform = nav.platform ?? "";
  const appleMobile = /iPad|iPhone|iPod/.test(userAgent) || /^(iPad|iPhone|iPod)$/.test(platform);
  const iPadOsDesktop = platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
  return appleMobile || iPadOsDesktop;
};

export const canInstall = (
  state: InstallState,
  env: PwaEnvironment = browserEnvironment(),
): boolean => state === "available" && !isStandalone(env);

export const resolveInstallAffordance = (
  state: InstallState,
  env: PwaEnvironment = browserEnvironment(),
): InstallAffordance => {
  if (state === "installed" || isStandalone(env)) {
    return null;
  }
  if (state === "available") {
    return "prompt";
  }
  return isIosDevice(env.navigator) ? "ios-hint" : null;
};

export interface InstallPromptControllerOptions {
  readonly standalone?: () => boolean;
}

export class InstallPromptController {
  private deferredPrompt: DeferredInstallPrompt | null = null;
  private currentState: InstallState;
  private readonly listeners = new Set<() => void>();
  private readonly checkStandalone: () => boolean;

  constructor(options: InstallPromptControllerOptions = {}) {
    this.checkStandalone = options.standalone ?? (() => false);
    this.currentState = this.checkStandalone() ? "installed" : "unavailable";
  }

  get state(): InstallState {
    return this.currentState;
  }

  get canPrompt(): boolean {
    return this.deferredPrompt !== null && this.currentState === "available";
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  handleBeforeInstallPrompt(event: DeferredInstallPrompt): void {
    event.preventDefault?.();
    if (this.currentState === "installed" || this.checkStandalone()) {
      this.deferredPrompt = null;
      this.setState("installed");
      return;
    }
    this.deferredPrompt = event;
    this.setState("available");
  }

  handleAppInstalled(): void {
    this.deferredPrompt = null;
    this.setState("installed");
  }

  async promptInstall(): Promise<InstallOutcome> {
    const deferred = this.deferredPrompt;
    if (!deferred || this.currentState !== "available") {
      return "unavailable";
    }
    this.deferredPrompt = null;
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === "accepted" || this.state === "installed") {
        this.setState("installed");
        return "accepted";
      }
      this.setState("unavailable");
      return "dismissed";
    } catch {
      this.setState("unavailable");
      return "unavailable";
    }
  }

  private setState(next: InstallState): void {
    if (next === this.currentState) {
      return;
    }
    this.currentState = next;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

export type UpdateStatus = "idle" | "available" | "activating";
export type UpdateActivationOutcome = "activated" | "no-update";

export const shouldShowUpdateBanner = (
  status: UpdateStatus,
  updateId: string | null,
  dismissedUpdateId: string | null,
): boolean => {
  if (status !== "available" && status !== "activating") {
    return false;
  }
  return updateId === null || dismissedUpdateId !== updateId;
};

export type UpdateActionDecision = "proceed" | "defer";

export interface UpdateActionGuardInput {
  readonly isDirty: boolean;
  readonly confirmedDiscard?: boolean;
}

export const decideAppUpdateAction = ({
  isDirty,
  confirmedDiscard,
}: UpdateActionGuardInput): UpdateActionDecision =>
  !isDirty || confirmedDiscard === true ? "proceed" : "defer";

export type UpdateReloadDecision = "reload" | "defer";
export type UpdateReloadOutcome = "reloaded" | "deferred";

export interface ResolveUpdateReloadInput {
  readonly isDirty: boolean;
  readonly confirmedDiscard: boolean;
  readonly currentDraftVersion?: number;
  readonly confirmedDraftVersion?: number;
}

export const resolveUpdateReloadDecision = ({
  isDirty,
  confirmedDiscard,
  currentDraftVersion,
  confirmedDraftVersion,
}: ResolveUpdateReloadInput): UpdateReloadDecision => {
  if (!isDirty) {
    return "reload";
  }
  if (!confirmedDiscard) {
    return "defer";
  }
  const versionTracked = currentDraftVersion !== undefined && confirmedDraftVersion !== undefined;
  if (versionTracked && currentDraftVersion !== confirmedDraftVersion) {
    return "defer";
  }
  return "reload";
};

export interface UpdateReloadGuardOptions {
  readonly isDirty: () => boolean;
  readonly getDraftVersion?: () => number;
  readonly reload: () => void;
}

export class UpdateReloadGuard {
  private readonly isDirty: () => boolean;
  private readonly getDraftVersion?: () => number;
  private readonly reload: () => void;
  private pending = false;
  private confirmedDiscard = false;
  private confirmedDraftVersion: number | undefined = undefined;

  constructor(options: UpdateReloadGuardOptions) {
    this.isDirty = options.isDirty;
    this.getDraftVersion = options.getDraftVersion;
    this.reload = options.reload;
  }

  get isPending(): boolean {
    return this.pending;
  }

  allowDirtyReloadOnce(): void {
    this.confirmedDiscard = true;
    this.confirmedDraftVersion = this.getDraftVersion?.();
  }

  clearConfirmedDiscard(): void {
    this.confirmedDiscard = false;
    this.confirmedDraftVersion = undefined;
  }

  requestReload(): UpdateReloadOutcome {
    const currentDraftVersion = this.getDraftVersion?.();
    const decision = resolveUpdateReloadDecision({
      isDirty: this.isDirty(),
      confirmedDiscard: this.confirmedDiscard,
      currentDraftVersion,
      confirmedDraftVersion: this.confirmedDraftVersion,
    });
    if (decision === "defer") {
      this.pending = true;
      if (
        this.confirmedDiscard &&
        currentDraftVersion !== undefined &&
        this.confirmedDraftVersion !== undefined &&
        currentDraftVersion !== this.confirmedDraftVersion
      ) {
        this.clearConfirmedDiscard();
      }
      return "deferred";
    }
    this.clearConfirmedDiscard();
    this.pending = false;
    this.reload();
    return "reloaded";
  }

  flushPending(): UpdateReloadOutcome | null {
    if (!this.pending) {
      return null;
    }
    return this.requestReload();
  }

  handleDirtyChange(dirty: boolean): UpdateReloadOutcome | null {
    if (dirty || !this.pending) {
      return null;
    }
    this.pending = false;
    this.clearConfirmedDiscard();
    this.reload();
    return "reloaded";
  }
}

export interface ServiceWorkerLike {
  readonly state?: string;
  postMessage(message: unknown): void;
  addEventListener?(type: "statechange", listener: () => void): void;
  removeEventListener?(type: "statechange", listener: () => void): void;
}

export interface ServiceWorkerRegistrationLike {
  readonly waiting: ServiceWorkerLike | null;
  readonly installing: ServiceWorkerLike | null;
  addEventListener(type: "updatefound", listener: () => void): void;
  removeEventListener(type: "updatefound", listener: () => void): void;
  update(): Promise<void>;
}

export interface ServiceWorkerContainerLike {
  readonly controller?: ServiceWorkerLike | null;
  addEventListener(type: "controllerchange", listener: () => void): void;
  removeEventListener(type: "controllerchange", listener: () => void): void;
}

export interface VisibilityDocumentLike {
  readonly visibilityState?: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export const SKIP_WAITING_MESSAGE = { type: "SKIP_WAITING" } as const;
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const CONTROLLER_CHANGE_TIMEOUT_MS = 5000;

type IntervalHandle = ReturnType<typeof setInterval>;
type TimeoutHandle = ReturnType<typeof setTimeout>;
type ActivationFinisher = (
  outcome: UpdateActivationOutcome,
  shouldReload: boolean,
  keepAwaitingControllerChange?: boolean,
) => void;

export interface UpdateControllerOptions {
  readonly registration: ServiceWorkerRegistrationLike | null | undefined;
  readonly container?: ServiceWorkerContainerLike | null;
  readonly visibilityDocument?: VisibilityDocumentLike | null;
  readonly reload?: () => void;
  readonly updateCheckIntervalMs?: number;
  readonly controllerChangeTimeoutMs?: number;
  readonly setIntervalFn?: (handler: () => void, timeout: number) => IntervalHandle;
  readonly clearIntervalFn?: (handle: IntervalHandle) => void;
  readonly setTimeoutFn?: (handler: () => void, timeout: number) => TimeoutHandle;
  readonly clearTimeoutFn?: (handle: TimeoutHandle) => void;
}

export class UpdateController {
  private readonly registration: ServiceWorkerRegistrationLike | null;
  private readonly container: ServiceWorkerContainerLike | null;
  private readonly visibilityDocument: VisibilityDocumentLike | null;
  private readonly reload: () => void;
  private readonly updateCheckIntervalMs: number;
  private readonly controllerChangeTimeoutMs: number;
  private readonly setIntervalFn: (handler: () => void, timeout: number) => IntervalHandle;
  private readonly clearIntervalFn: (handle: IntervalHandle) => void;
  private readonly setTimeoutFn: (handler: () => void, timeout: number) => TimeoutHandle;
  private readonly clearTimeoutFn: (handle: TimeoutHandle) => void;
  private readonly listeners = new Set<() => void>();
  private readonly workerIds = new WeakMap<ServiceWorkerLike, string>();
  private nextWorkerId = 1;
  private statusValue: UpdateStatus = "idle";
  private availableWorker: ServiceWorkerLike | null = null;
  private currentUpdateId: string | null = null;
  private watchedWorker: ServiceWorkerLike | null = null;
  private watchedWorkerHandler: (() => void) | null = null;
  private intervalHandle: IntervalHandle | null = null;
  private activationPromise: Promise<UpdateActivationOutcome> | null = null;
  private awaitingControllerChange = false;
  private pendingActivationFinish: ActivationFinisher | null = null;
  private cancelActivation: (() => void) | null = null;
  private destroyed = false;

  constructor(options: UpdateControllerOptions) {
    this.registration = options.registration ?? null;
    this.container = options.container ?? null;
    this.visibilityDocument = options.visibilityDocument ?? null;
    this.reload = options.reload ?? (() => undefined);
    this.updateCheckIntervalMs = options.updateCheckIntervalMs ?? UPDATE_CHECK_INTERVAL_MS;
    this.controllerChangeTimeoutMs =
      options.controllerChangeTimeoutMs ?? CONTROLLER_CHANGE_TIMEOUT_MS;
    this.setIntervalFn =
      options.setIntervalFn ?? ((handler, timeout) => globalThis.setInterval(handler, timeout));
    this.clearIntervalFn =
      options.clearIntervalFn ?? ((handle) => globalThis.clearInterval(handle));
    this.setTimeoutFn =
      options.setTimeoutFn ?? ((handler, timeout) => globalThis.setTimeout(handler, timeout));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((handle) => globalThis.clearTimeout(handle));

    if (!this.registration) {
      return;
    }
    this.registration.addEventListener("updatefound", this.handleUpdateFound);
    this.container?.addEventListener("controllerchange", this.handleControllerChange);
    if (this.registration.waiting) {
      this.syncWaitingState();
    }
    if (this.registration.installing) {
      this.trackWorker(this.registration.installing);
    }
    if (this.visibilityDocument) {
      this.visibilityDocument.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
    if (this.updateCheckIntervalMs > 0) {
      this.intervalHandle = this.setIntervalFn(() => {
        void this.checkForUpdate();
      }, this.updateCheckIntervalMs);
    }
  }

  get status(): UpdateStatus {
    return this.statusValue;
  }

  get updateId(): string | null {
    return this.currentUpdateId;
  }

  get supported(): boolean {
    return this.registration !== null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async checkForUpdate(): Promise<void> {
    if (!this.registration || this.destroyed) {
      return;
    }
    try {
      await this.registration.update();
      if (this.destroyed) {
        return;
      }
      this.syncWaitingState();
      if (this.registration.installing) {
        this.trackWorker(this.registration.installing);
      }
    } catch {
      // update checks are best-effort; the next check will retry
    }
  }

  activateUpdate(): Promise<UpdateActivationOutcome> {
    if (this.destroyed) {
      return Promise.resolve("no-update");
    }
    if (this.activationPromise) {
      return this.activationPromise;
    }
    const waiting = this.getAvailableWorker();
    if (!waiting) {
      this.syncWaitingState();
      return Promise.resolve("no-update");
    }
    const hadAwaitingControllerChange = this.awaitingControllerChange;
    this.updateWorker(waiting);
    this.setStatus("activating");
    this.awaitingControllerChange = true;
    let settled = false;
    let timeoutHandle: TimeoutHandle | null = null;
    let resolveActivation: (outcome: UpdateActivationOutcome) => void = () => undefined;
    const promise = new Promise<UpdateActivationOutcome>((resolve) => {
      resolveActivation = resolve;
    });
    this.activationPromise = promise;
    const cleanup = () => {
      if (timeoutHandle !== null) {
        this.clearTimeoutFn(timeoutHandle);
        timeoutHandle = null;
      }
      this.pendingActivationFinish = null;
      this.cancelActivation = null;
    };
    const finish = (
      outcome: UpdateActivationOutcome,
      shouldReload: boolean,
      keepAwaitingControllerChange = false,
    ) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      this.awaitingControllerChange = keepAwaitingControllerChange;
      if (this.activationPromise === promise) {
        this.activationPromise = null;
      }
      if (outcome === "no-update" && !this.destroyed) {
        this.syncWaitingState(true);
      }
      if (shouldReload) {
        this.reload();
      }
      resolveActivation(outcome);
    };
    this.pendingActivationFinish = finish;
    this.cancelActivation = () => finish("no-update", false, false);
    timeoutHandle = this.setTimeoutFn(
      () => finish("no-update", false, true),
      this.controllerChangeTimeoutMs,
    );
    try {
      waiting.postMessage(SKIP_WAITING_MESSAGE);
    } catch {
      finish("no-update", false, hadAwaitingControllerChange);
    }
    return promise;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.awaitingControllerChange = false;
    this.registration?.removeEventListener("updatefound", this.handleUpdateFound);
    this.container?.removeEventListener("controllerchange", this.handleControllerChange);
    this.visibilityDocument?.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.untrackWorker();
    if (this.intervalHandle !== null) {
      this.clearIntervalFn(this.intervalHandle);
      this.intervalHandle = null;
    }
    this.cancelActivation?.();
    this.listeners.clear();
  }

  private readonly handleUpdateFound = (): void => {
    if (this.destroyed) {
      return;
    }
    this.syncWaitingState();
    const installing = this.registration?.installing ?? null;
    if (installing) {
      this.trackWorker(installing);
    }
  };

  private readonly handleControllerChange = (): void => {
    if (this.destroyed) {
      return;
    }
    if (this.pendingActivationFinish) {
      this.pendingActivationFinish("activated", true);
      return;
    }
    if (this.awaitingControllerChange) {
      this.awaitingControllerChange = false;
      this.syncWaitingState();
      this.reload();
      return;
    }
    this.syncWaitingState();
  };

  private readonly handleVisibilityChange = (): void => {
    if (this.destroyed) {
      return;
    }
    if (this.visibilityDocument?.visibilityState === "visible") {
      void this.checkForUpdate();
    }
  };

  private untrackWorker(): void {
    if (this.watchedWorker && this.watchedWorkerHandler) {
      this.watchedWorker.removeEventListener?.("statechange", this.watchedWorkerHandler);
    }
    this.watchedWorker = null;
    this.watchedWorkerHandler = null;
  }

  private trackWorker(worker: ServiceWorkerLike): void {
    if (this.watchedWorker === worker) {
      return;
    }
    this.untrackWorker();
    this.watchedWorker = worker;
    if (worker.state === "installed") {
      this.syncWaitingState();
      return;
    }
    const handler = () => {
      if (this.destroyed) {
        return;
      }
      if (worker.state === "installed") {
        this.syncWaitingState();
      } else if (worker.state === "redundant") {
        this.untrackWorker();
        this.syncWaitingState();
      }
    };
    this.watchedWorkerHandler = handler;
    worker.addEventListener?.("statechange", handler);
  }

  private getAvailableWorker(): ServiceWorkerLike | null {
    const waiting = this.registration?.waiting ?? null;
    if (!waiting || !this.container?.controller) {
      return null;
    }
    return waiting;
  }

  private updateWorker(worker: ServiceWorkerLike | null): boolean {
    if (worker === this.availableWorker) {
      return false;
    }
    this.availableWorker = worker;
    if (!worker) {
      this.currentUpdateId = null;
      return true;
    }
    let id = this.workerIds.get(worker);
    if (!id) {
      id = `sw-${this.nextWorkerId++}`;
      this.workerIds.set(worker, id);
    }
    this.currentUpdateId = id;
    return true;
  }

  private syncWaitingState(allowFromActivating = false): void {
    if (this.destroyed || this.activationPromise) {
      return;
    }
    if (this.statusValue === "activating" && !allowFromActivating) {
      return;
    }
    const nextWaiting = this.getAvailableWorker();
    if (!nextWaiting) {
      const workerChanged = this.updateWorker(null);
      if (!this.setStatus("idle") && workerChanged) {
        this.notify();
      }
      return;
    }
    const workerChanged = this.updateWorker(nextWaiting);
    if (!this.setStatus("available") && workerChanged) {
      this.notify();
    }
  }

  private setStatus(next: UpdateStatus): boolean {
    if (next === this.statusValue) {
      return false;
    }
    this.statusValue = next;
    this.notify();
    return true;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}
