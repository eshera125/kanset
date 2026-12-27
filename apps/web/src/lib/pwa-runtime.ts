import {
  InstallPromptController,
  UpdateController,
  UpdateReloadGuard,
  isStandalone,
  resolveInstallAffordance,
  type DeferredInstallPrompt,
  type InstallAffordance,
  type InstallState,
  type ServiceWorkerContainerLike,
  type ServiceWorkerRegistrationLike,
  type UpdateActivationOutcome,
  type UpdateReloadOutcome,
  type UpdateStatus,
  type VisibilityDocumentLike,
} from "./pwa";

export interface PwaRuntimeSnapshot {
  readonly installState: InstallState;
  readonly installAffordance: InstallAffordance;
  readonly updateStatus: UpdateStatus;
  readonly updateId: string | null;
  readonly pendingReload: boolean;
}

let installController: InstallPromptController | null = null;
let updateController: UpdateController | null = null;
let dirtyCheck: (() => boolean) | null = null;
let draftVersionCheck: (() => number) | null = null;
let initialized = false;
const listeners = new Set<() => void>();
let snapshot: PwaRuntimeSnapshot = {
  installState: "unavailable",
  installAffordance: null,
  updateStatus: "idle",
  updateId: null,
  pendingReload: false,
};

const rebuildSnapshot = (): void => {
  const installState: InstallState = installController?.state ?? "unavailable";
  const updateStatus: UpdateStatus = updateController?.status ?? "idle";
  const updateId: string | null = updateController?.updateId ?? null;
  const pendingReload = updateReloadGuard.isPending;
  const next: PwaRuntimeSnapshot = {
    installState,
    installAffordance: resolveInstallAffordance(installState),
    updateStatus,
    updateId,
    pendingReload,
  };
  if (
    next.installState === snapshot.installState &&
    next.installAffordance === snapshot.installAffordance &&
    next.updateStatus === snapshot.updateStatus &&
    next.updateId === snapshot.updateId &&
    next.pendingReload === snapshot.pendingReload
  ) {
    return;
  }
  snapshot = next;
  for (const listener of [...listeners]) {
    listener();
  }
};

const updateReloadGuard = new UpdateReloadGuard({
  isDirty: () => dirtyCheck?.() ?? false,
  getDraftVersion: () => draftVersionCheck?.() ?? 0,
  reload: () => {
    window.location.reload();
  },
});

export const setAppUpdateDirtyCheck = (check: (() => boolean) | null): void => {
  dirtyCheck = check;
};

export const setAppUpdateDraftVersionCheck = (check: (() => number) | null): void => {
  draftVersionCheck = check;
};

export const allowDirtyUpdateReloadOnce = (): void => {
  updateReloadGuard.allowDirtyReloadOnce();
};

export const clearDirtyUpdateReloadConfirmation = (): void => {
  updateReloadGuard.clearConfirmedDiscard();
};

export const flushPendingUpdateReload = (): UpdateReloadOutcome | null => {
  const outcome = updateReloadGuard.flushPending();
  rebuildSnapshot();
  return outcome;
};

export const notifyNotesDirtyChange = (dirty: boolean): UpdateReloadOutcome | null => {
  const outcome = updateReloadGuard.handleDirtyChange(dirty);
  rebuildSnapshot();
  return outcome;
};

export const getPwaSnapshot = (): PwaRuntimeSnapshot => snapshot;

export const subscribePwa = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const initPwaRuntime = (): void => {
  if (initialized || typeof window === "undefined") {
    return;
  }
  initialized = true;
  installController = new InstallPromptController({ standalone: () => isStandalone() });
  installController.subscribe(rebuildSnapshot);
  window.addEventListener("beforeinstallprompt", (event) => {
    installController?.handleBeforeInstallPrompt(event as unknown as DeferredInstallPrompt);
  });
  window.addEventListener("appinstalled", () => {
    installController?.handleAppInstalled();
  });
  rebuildSnapshot();
};

export const requestAppInstall = async (): Promise<string> => {
  if (!installController) {
    return "unavailable";
  }
  const outcome = await installController.promptInstall();
  rebuildSnapshot();
  return outcome;
};

export const registerAppServiceWorker = async (): Promise<boolean> => {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }
  if (updateController) {
    return true;
  }
  try {
    const registration = await navigator.serviceWorker.register("/sw.js");
    const visibilityDocument =
      typeof document === "undefined" ? null : (document as unknown as VisibilityDocumentLike);
    updateController = new UpdateController({
      registration: registration as unknown as ServiceWorkerRegistrationLike,
      container: navigator.serviceWorker as unknown as ServiceWorkerContainerLike,
      visibilityDocument,
      reload: () => {
        updateReloadGuard.requestReload();
        rebuildSnapshot();
      },
    });
    updateController.subscribe(rebuildSnapshot);
    rebuildSnapshot();
    return true;
  } catch {
    // offline shell is optional; ignore registration failures
    return false;
  }
};

export const activateAppUpdate = async (): Promise<UpdateActivationOutcome> => {
  if (!updateController) {
    return "no-update";
  }
  const outcome = await updateController.activateUpdate();
  rebuildSnapshot();
  return outcome;
};
