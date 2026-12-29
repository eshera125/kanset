/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  InstallPromptController,
  MANIFEST_SHORTCUTS,
  UpdateController,
  UpdateReloadGuard,
  canInstall,
  decideAppUpdateAction,
  isIosDevice,
  isManifestShortcut,
  isStandalone,
  parseStartupView,
  resolveInstallAffordance,
  resolveUpdateReloadDecision,
  resolveWorkspaceSelectNav,
  shouldShowUpdateBanner,
  validateManifestShortcuts,
  type DeferredInstallPrompt,
  type ManifestShortcut,
  type UpdateStatus,
} from "./pwa";

class FakeEventSource {
  private readonly listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set<() => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener();
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeWorker {
  state: string;
  readonly posted: unknown[] = [];
  private readonly events = new FakeEventSource();

  constructor(state = "installing") {
    this.state = state;
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  addEventListener(type: "statechange", listener: () => void): void {
    this.events.addEventListener(type, listener);
  }

  removeEventListener(type: "statechange", listener: () => void): void {
    this.events.removeEventListener(type, listener);
  }

  setState(state: string): void {
    this.state = state;
    this.events.emit("statechange");
  }

  listenerCount(type: string): number {
    return this.events.listenerCount(type);
  }
}

class FakeRegistration {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  updateCalls = 0;
  rejectUpdate = false;
  private readonly events = new FakeEventSource();

  addEventListener(type: "updatefound", listener: () => void): void {
    this.events.addEventListener(type, listener);
  }

  removeEventListener(type: "updatefound", listener: () => void): void {
    this.events.removeEventListener(type, listener);
  }

  async update(): Promise<void> {
    this.updateCalls += 1;
    if (this.rejectUpdate) {
      throw new Error("update failed");
    }
  }

  emitUpdateFound(): void {
    this.events.emit("updatefound");
  }

  listenerCount(type: string): number {
    return this.events.listenerCount(type);
  }
}

class FakeContainer {
  controller: FakeWorker | null;
  private readonly events = new FakeEventSource();

  constructor(controller: FakeWorker | null = new FakeWorker("activated")) {
    this.controller = controller;
  }

  addEventListener(type: "controllerchange", listener: () => void): void {
    this.events.addEventListener(type, listener);
  }

  removeEventListener(type: "controllerchange", listener: () => void): void {
    this.events.removeEventListener(type, listener);
  }

  emitControllerChange(): void {
    this.events.emit("controllerchange");
  }

  listenerCount(type: string): number {
    return this.events.listenerCount(type);
  }
}

class FakeVisibilityDocument {
  visibilityState = "visible";
  private readonly events = new FakeEventSource();

  addEventListener(type: "visibilitychange", listener: () => void): void {
    this.events.addEventListener(type, listener);
  }

  removeEventListener(type: "visibilitychange", listener: () => void): void {
    this.events.removeEventListener(type, listener);
  }

  emitVisibilityChange(): void {
    this.events.emit("visibilitychange");
  }

  listenerCount(type: string): number {
    return this.events.listenerCount(type);
  }
}

const createPromptEvent = (outcome: "accepted" | "dismissed") => {
  let preventDefaultCalls = 0;
  let promptCalls = 0;
  const event: DeferredInstallPrompt = {
    preventDefault: () => {
      preventDefaultCalls += 1;
    },
    prompt: async () => {
      promptCalls += 1;
    },
    userChoice: Promise.resolve({ outcome, platform: "web" }),
  };
  return {
    event,
    preventDefaultCalls: () => preventDefaultCalls,
    promptCalls: () => promptCalls,
  };
};

const matchMediaFor = (activeMode: string) => (query: string) => ({
  matches: query === `(display-mode: ${activeMode})`,
});

describe("install prompt state machine", () => {
  it("stays unavailable and safe when beforeinstallprompt never fires", async () => {
    const controller = new InstallPromptController();
    expect(controller.state).toBe("unavailable");
    expect(controller.canPrompt).toBe(false);
    await expect(controller.promptInstall()).resolves.toBe("unavailable");
    expect(controller.state).toBe("unavailable");
  });

  it("captures the deferred prompt and becomes available", () => {
    const controller = new InstallPromptController();
    const prompt = createPromptEvent("accepted");
    controller.handleBeforeInstallPrompt(prompt.event);
    expect(prompt.preventDefaultCalls()).toBe(1);
    expect(controller.state).toBe("available");
    expect(controller.canPrompt).toBe(true);
  });

  it("transitions to installed when the user accepts the prompt", async () => {
    const controller = new InstallPromptController();
    const notifications: string[] = [];
    controller.subscribe(() => notifications.push(controller.state));
    const prompt = createPromptEvent("accepted");
    controller.handleBeforeInstallPrompt(prompt.event);
    await expect(controller.promptInstall()).resolves.toBe("accepted");
    expect(prompt.promptCalls()).toBe(1);
    expect(controller.state).toBe("installed");
    expect(controller.canPrompt).toBe(false);
    expect(notifications).toEqual(["available", "installed"]);
    await expect(controller.promptInstall()).resolves.toBe("unavailable");
  });

  it("returns to unavailable when the user dismisses the prompt", async () => {
    const controller = new InstallPromptController();
    const prompt = createPromptEvent("dismissed");
    controller.handleBeforeInstallPrompt(prompt.event);
    await expect(controller.promptInstall()).resolves.toBe("dismissed");
    expect(controller.state).toBe("unavailable");
    await expect(controller.promptInstall()).resolves.toBe("unavailable");
  });

  it("marks installed on appinstalled and ignores the prompt when standalone", () => {
    const controller = new InstallPromptController();
    controller.handleBeforeInstallPrompt(createPromptEvent("accepted").event);
    controller.handleAppInstalled();
    expect(controller.state).toBe("installed");

    const standaloneController = new InstallPromptController({ standalone: () => true });
    expect(standaloneController.state).toBe("installed");
    standaloneController.handleBeforeInstallPrompt(createPromptEvent("accepted").event);
    expect(standaloneController.state).toBe("installed");
    expect(standaloneController.canPrompt).toBe(false);
  });

  it("handles prompt() failures safely", async () => {
    const controller = new InstallPromptController();
    controller.handleBeforeInstallPrompt({
      prompt: async () => {
        throw new Error("prompt failed");
      },
      userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
    });
    await expect(controller.promptInstall()).resolves.toBe("unavailable");
    expect(controller.state).toBe("unavailable");
  });

  it("keeps installed state when appinstalled fires before dismissed userChoice", async () => {
    const controller = new InstallPromptController();
    let resolveChoice: (choice: {
      outcome: "accepted" | "dismissed";
      platform: string;
    }) => void = () => undefined;
    controller.handleBeforeInstallPrompt({
      prompt: async () => undefined,
      userChoice: new Promise((resolve) => {
        resolveChoice = resolve;
      }),
    });
    const pending = controller.promptInstall();
    controller.handleAppInstalled();
    resolveChoice({ outcome: "dismissed", platform: "web" });
    await expect(pending).resolves.toBe("accepted");
    expect(controller.state).toBe("installed");
  });
});

describe("standalone, canInstall and iOS detection", () => {
  it("detects standalone, fullscreen and minimal-ui display modes", () => {
    expect(isStandalone({ matchMedia: matchMediaFor("standalone") })).toBe(true);
    expect(isStandalone({ matchMedia: matchMediaFor("fullscreen") })).toBe(true);
    expect(isStandalone({ matchMedia: matchMediaFor("minimal-ui") })).toBe(true);
    expect(isStandalone({ matchMedia: matchMediaFor("browser") })).toBe(false);
    expect(isStandalone({ matchMedia: () => ({ matches: false }) })).toBe(false);
    const standaloneNavigatorEnv = {
      matchMedia: () => ({ matches: false }),
      navigator: { standalone: true },
    };
    expect(isStandalone(standaloneNavigatorEnv)).toBe(true);
    expect(isStandalone({})).toBe(false);
  });

  it("detects iOS devices and standalone constraints", () => {
    expect(isIosDevice({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" })).toBe(true);
    expect(isIosDevice({ userAgent: "Mozilla/5.0", platform: "iPad" })).toBe(true);
    expect(
      isIosDevice({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)",
        platform: "MacIntel",
        maxTouchPoints: 5,
      }),
    ).toBe(true);
    expect(
      isIosDevice({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)",
        platform: "MacIntel",
        maxTouchPoints: 0,
      }),
    ).toBe(false);
    expect(
      isIosDevice({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", platform: "Linux x86_64" }),
    ).toBe(false);
    expect(isIosDevice(null)).toBe(false);
  });

  it("resolves install affordance for prompt, iOS hint and standalone", () => {
    const desktop = {
      matchMedia: () => ({ matches: false }),
      navigator: { userAgent: "Chrome", platform: "Linux" },
    };
    const ios = {
      matchMedia: () => ({ matches: false }),
      navigator: { userAgent: "iPhone", platform: "iPhone" },
    };
    const standaloneEnv = {
      matchMedia: matchMediaFor("standalone"),
      navigator: { userAgent: "iPhone", platform: "iPhone" },
    };
    expect(resolveInstallAffordance("available", desktop)).toBe("prompt");
    expect(resolveInstallAffordance("unavailable", desktop)).toBeNull();
    expect(resolveInstallAffordance("unavailable", ios)).toBe("ios-hint");
    expect(resolveInstallAffordance("available", ios)).toBe("prompt");
    expect(resolveInstallAffordance("installed", ios)).toBeNull();
    expect(resolveInstallAffordance("unavailable", standaloneEnv)).toBeNull();
    expect(canInstall("available", desktop)).toBe(true);
    expect(canInstall("available", standaloneEnv)).toBe(false);
    expect(canInstall("unavailable", desktop)).toBe(false);
  });
});

describe("service worker update controller", () => {
  it("handles a missing service worker registration without errors", async () => {
    const controller = new UpdateController({ registration: null });
    expect(controller.supported).toBe(false);
    expect(controller.status).toBe("idle");
    await expect(controller.checkForUpdate()).resolves.toBeUndefined();
    await expect(controller.activateUpdate()).resolves.toBe("no-update");
    controller.destroy();
  });

  it("detects a waiting worker as available", () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const controller = new UpdateController({ registration, container: new FakeContainer() });
    expect(controller.supported).toBe(true);
    expect(controller.status).toBe("available");
    controller.destroy();
  });

  it("detects an installing worker becoming waiting via updatefound and statechange", () => {
    const registration = new FakeRegistration();
    const container = new FakeContainer();
    const controller = new UpdateController({ registration, container });
    const states: UpdateStatus[] = [];
    controller.subscribe(() => states.push(controller.status));
    const worker = new FakeWorker("installing");
    registration.installing = worker;
    registration.emitUpdateFound();
    registration.waiting = worker;
    worker.setState("installed");
    expect(controller.status).toBe("available");
    expect(states).toEqual(["available"]);
    expect(worker.listenerCount("statechange")).toBe(1);
    controller.destroy();
    expect(registration.listenerCount("updatefound")).toBe(0);
    expect(worker.listenerCount("statechange")).toBe(0);
  });

  it("detaches statechange listener when updatefound replaces the installing worker", () => {
    const registration = new FakeRegistration();
    const controller = new UpdateController({ registration, container: new FakeContainer() });
    const first = new FakeWorker("installing");
    const second = new FakeWorker("installing");
    registration.installing = first;
    registration.emitUpdateFound();
    expect(first.listenerCount("statechange")).toBe(1);
    registration.installing = second;
    registration.emitUpdateFound();
    expect(first.listenerCount("statechange")).toBe(0);
    expect(second.listenerCount("statechange")).toBe(1);
    controller.destroy();
    expect(second.listenerCount("statechange")).toBe(0);
  });

  it("recovers if postMessage throws during activation and allows retry", async () => {
    const registration = new FakeRegistration();
    const worker = new FakeWorker("installed");
    let shouldThrow = true;
    worker.postMessage = (message: unknown) => {
      if (shouldThrow) {
        throw new Error("postMessage failed");
      }
      worker.posted.push(message);
    };
    registration.waiting = worker;
    const container = new FakeContainer();
    const cleared: number[] = [];
    let nextTimerId = 1;
    let reloads = 0;
    const controller = new UpdateController({
      registration,
      container,
      reload: () => {
        reloads += 1;
      },
      setTimeoutFn: () => nextTimerId++ as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: (handle) => {
        cleared.push(handle as unknown as number);
      },
    });
    expect(controller.status).toBe("available");
    const firstAttempt = controller.activateUpdate();
    await expect(firstAttempt).resolves.toBe("no-update");
    expect(controller.status).toBe("available");
    expect(container.listenerCount("controllerchange")).toBe(1);
    expect(cleared).toEqual([1]);
    container.emitControllerChange();
    expect(reloads).toBe(0);

    shouldThrow = false;
    const secondAttempt = controller.activateUpdate();
    expect(secondAttempt).not.toBe(firstAttempt);
    expect(controller.status).toBe("activating");
    expect(worker.posted).toEqual([{ type: "SKIP_WAITING" }]);
    container.emitControllerChange();
    await expect(secondAttempt).resolves.toBe("activated");
    expect(reloads).toBe(1);
    expect(cleared).toEqual([1, 2]);
    controller.destroy();
    expect(container.listenerCount("controllerchange")).toBe(0);
  });

  it("does not report an update for the first install without a controller", async () => {
    const registration = new FakeRegistration();
    const container = new FakeContainer(null);
    const worker = new FakeWorker("installing");
    const controller = new UpdateController({ registration, container });
    registration.installing = worker;
    registration.emitUpdateFound();
    registration.waiting = worker;
    worker.setState("installed");
    expect(controller.status).toBe("idle");
    expect(controller.updateId).toBeNull();
    await controller.checkForUpdate();
    expect(controller.status).toBe("idle");
    await expect(controller.activateUpdate()).resolves.toBe("no-update");
    controller.destroy();

    const preWaitingRegistration = new FakeRegistration();
    preWaitingRegistration.waiting = new FakeWorker("installed");
    const preWaitingController = new UpdateController({
      registration: preWaitingRegistration,
      container: new FakeContainer(null),
    });
    expect(preWaitingController.status).toBe("idle");
    expect(preWaitingController.updateId).toBeNull();
    preWaitingController.destroy();
  });

  it("resets status to idle when waiting disappears after another tab activates SW", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const container = new FakeContainer();
    let reloads = 0;
    const controller = new UpdateController({
      registration,
      container,
      reload: () => {
        reloads += 1;
      },
    });
    const events: Array<{ status: UpdateStatus; updateId: string | null }> = [];
    controller.subscribe(() => {
      events.push({ status: controller.status, updateId: controller.updateId });
    });
    expect(controller.status).toBe("available");
    expect(controller.updateId).not.toBeNull();
    expect(container.listenerCount("controllerchange")).toBe(1);

    registration.waiting = null;
    container.controller = new FakeWorker("activated");
    container.emitControllerChange();
    expect(controller.status).toBe("idle");
    expect(controller.updateId).toBeNull();
    expect(reloads).toBe(0);
    expect(events).toEqual([{ status: "idle", updateId: null }]);
    await expect(controller.activateUpdate()).resolves.toBe("no-update");
    controller.destroy();
    expect(container.listenerCount("controllerchange")).toBe(0);
  });

  it("assigns a new updateId when another waiting worker replaces a dismissed update", () => {
    const registration = new FakeRegistration();
    const firstWorker = new FakeWorker("installed");
    const secondWorker = new FakeWorker("installing");
    const container = new FakeContainer();
    registration.waiting = firstWorker;
    const controller = new UpdateController({ registration, container });
    const notifications: Array<string | null> = [];
    controller.subscribe(() => {
      notifications.push(controller.updateId);
    });

    const firstId = controller.updateId;
    expect(controller.status).toBe("available");
    expect(firstId).not.toBeNull();
    expect(shouldShowUpdateBanner(controller.status, firstId, firstId)).toBe(false);

    registration.installing = secondWorker;
    registration.emitUpdateFound();
    registration.waiting = secondWorker;
    secondWorker.setState("installed");

    const secondId = controller.updateId;
    expect(controller.status).toBe("available");
    expect(secondId).not.toBeNull();
    expect(secondId).not.toBe(firstId);
    expect(notifications).toEqual([secondId]);
    expect(shouldShowUpdateBanner(controller.status, secondId, firstId)).toBe(true);
    expect(shouldShowUpdateBanner("idle", null, firstId)).toBe(false);
    controller.destroy();
  });

  it("activates the waiting worker via SKIP_WAITING and reloads on controllerchange", async () => {
    const waiting = new FakeWorker("installed");
    const registration = new FakeRegistration();
    registration.waiting = waiting;
    const container = new FakeContainer();
    let reloads = 0;
    const controller = new UpdateController({
      registration,
      container,
      reload: () => {
        reloads += 1;
      },
    });
    const states: UpdateStatus[] = [];
    controller.subscribe(() => states.push(controller.status));
    const activation = controller.activateUpdate();
    expect(controller.activateUpdate()).toBe(activation);
    expect(controller.status).toBe("activating");
    expect(waiting.posted).toEqual([{ type: "SKIP_WAITING" }]);
    expect(reloads).toBe(0);
    expect(container.listenerCount("controllerchange")).toBe(1);
    container.emitControllerChange();
    await expect(activation).resolves.toBe("activated");
    expect(reloads).toBe(1);
    expect(states).toEqual(["activating"]);
    expect(container.listenerCount("controllerchange")).toBe(1);
    container.emitControllerChange();
    expect(reloads).toBe(1);
    controller.destroy();
    expect(container.listenerCount("controllerchange")).toBe(0);
  });

  it("returns no-update when activating without a waiting worker", async () => {
    const controller = new UpdateController({
      registration: new FakeRegistration(),
      container: new FakeContainer(),
    });
    await expect(controller.activateUpdate()).resolves.toBe("no-update");
    expect(controller.status).toBe("idle");
    controller.destroy();
  });

  it("tracks an already installing worker present at construction", () => {
    const registration = new FakeRegistration();
    const worker = new FakeWorker("installing");
    registration.installing = worker;
    const controller = new UpdateController({ registration, container: new FakeContainer() });
    expect(controller.status).toBe("idle");
    expect(worker.listenerCount("statechange")).toBe(1);
    registration.waiting = worker;
    worker.setState("installed");
    expect(controller.status).toBe("available");
    controller.destroy();
    expect(worker.listenerCount("statechange")).toBe(0);
  });

  it("detaches statechange listener when an installing worker becomes redundant", () => {
    const registration = new FakeRegistration();
    const controller = new UpdateController({ registration, container: new FakeContainer() });
    const worker = new FakeWorker("installing");
    registration.installing = worker;
    registration.emitUpdateFound();
    expect(worker.listenerCount("statechange")).toBe(1);
    worker.setState("redundant");
    expect(worker.listenerCount("statechange")).toBe(0);
    expect(controller.status).toBe("idle");
    controller.destroy();
  });

  it("tracks installing worker alongside waiting worker at construction", () => {
    const registration = new FakeRegistration();
    const firstWorker = new FakeWorker("installed");
    const secondWorker = new FakeWorker("installing");
    registration.waiting = firstWorker;
    registration.installing = secondWorker;
    const controller = new UpdateController({ registration, container: new FakeContainer() });
    const notifications: Array<string | null> = [];
    controller.subscribe(() => {
      notifications.push(controller.updateId);
    });

    const firstId = controller.updateId;
    expect(controller.status).toBe("available");
    expect(firstId).not.toBeNull();
    expect(secondWorker.listenerCount("statechange")).toBe(1);
    expect(shouldShowUpdateBanner(controller.status, firstId, firstId)).toBe(false);

    registration.waiting = secondWorker;
    secondWorker.setState("installed");

    const secondId = controller.updateId;
    expect(controller.status).toBe("available");
    expect(secondId).not.toBeNull();
    expect(secondId).not.toBe(firstId);
    expect(notifications).toEqual([secondId]);
    expect(shouldShowUpdateBanner(controller.status, secondId, firstId)).toBe(true);
    controller.destroy();
    expect(secondWorker.listenerCount("statechange")).toBe(0);
  });

  it("reverts to available on controllerchange timeout and allows retry", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const container = new FakeContainer();
    const timeoutHandlers: Array<() => void> = [];
    const cleared: number[] = [];
    let nextTimerId = 7;
    let reloads = 0;
    const controller = new UpdateController({
      registration,
      container,
      controllerChangeTimeoutMs: 5000,
      reload: () => {
        reloads += 1;
      },
      setTimeoutFn: (handler) => {
        timeoutHandlers.push(handler);
        return nextTimerId++ as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: (handle) => {
        cleared.push(handle as unknown as number);
      },
    });
    const activation = controller.activateUpdate();
    expect(timeoutHandlers).toHaveLength(1);
    expect(controller.status).toBe("activating");
    expect(reloads).toBe(0);
    timeoutHandlers[0]?.();
    await expect(activation).resolves.toBe("no-update");
    expect(controller.status).toBe("available");
    expect(reloads).toBe(0);
    expect(cleared).toEqual([7]);
    expect(container.listenerCount("controllerchange")).toBe(1);

    const retry = controller.activateUpdate();
    expect(retry).not.toBe(activation);
    expect(controller.status).toBe("activating");
    container.emitControllerChange();
    await expect(retry).resolves.toBe("activated");
    expect(reloads).toBe(1);
    expect(cleared).toEqual([7, 8]);
    container.emitControllerChange();
    expect(reloads).toBe(1);
    controller.destroy();
    expect(container.listenerCount("controllerchange")).toBe(0);
  });

  it("reloads if a late controllerchange arrives after timeout", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const container = new FakeContainer();
    const timeoutHandlers: Array<() => void> = [];
    const cleared: number[] = [];
    let reloads = 0;
    const controller = new UpdateController({
      registration,
      container,
      controllerChangeTimeoutMs: 5000,
      reload: () => {
        reloads += 1;
      },
      setTimeoutFn: (handler) => {
        timeoutHandlers.push(handler);
        return 11 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: (handle) => {
        cleared.push(handle as unknown as number);
      },
    });
    const activation = controller.activateUpdate();
    timeoutHandlers[0]?.();
    await expect(activation).resolves.toBe("no-update");
    expect(controller.status).toBe("available");
    expect(reloads).toBe(0);
    expect(cleared).toEqual([11]);
    expect(container.listenerCount("controllerchange")).toBe(1);

    registration.waiting = null;
    container.emitControllerChange();
    expect(reloads).toBe(1);
    expect(controller.status).toBe("idle");
    expect(controller.updateId).toBeNull();
    container.emitControllerChange();
    expect(reloads).toBe(1);
    controller.destroy();
    expect(container.listenerCount("controllerchange")).toBe(0);
  });

  it("cancels an in-flight activation cleanly on destroy", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const container = new FakeContainer();
    const cleared: number[] = [];
    let reloads = 0;
    const controller = new UpdateController({
      registration,
      container,
      reload: () => {
        reloads += 1;
      },
      setTimeoutFn: () => 9 as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: (handle) => {
        cleared.push(handle as unknown as number);
      },
    });
    const activation = controller.activateUpdate();
    expect(container.listenerCount("controllerchange")).toBe(1);
    controller.destroy();
    await expect(activation).resolves.toBe("no-update");
    expect(reloads).toBe(0);
    expect(cleared).toEqual([9]);
    expect(container.listenerCount("controllerchange")).toBe(0);
  });

  it("marks available when checkForUpdate reveals a waiting worker", async () => {
    const registration = new FakeRegistration();
    const controller = new UpdateController({ registration, container: new FakeContainer() });
    const originalUpdate = registration.update.bind(registration);
    registration.update = async () => {
      await originalUpdate();
      registration.waiting = new FakeWorker("installed");
    };
    expect(controller.status).toBe("idle");
    await controller.checkForUpdate();
    expect(controller.status).toBe("available");
    controller.destroy();
  });

  it("checks updates on visibility return and interval without leaking listeners", async () => {
    const registration = new FakeRegistration();
    const visibilityDocument = new FakeVisibilityDocument();
    const cleared: number[] = [];
    const intervalHandlers: Array<() => void> = [];
    const controller = new UpdateController({
      registration,
      visibilityDocument,
      updateCheckIntervalMs: 60000,
      setIntervalFn: (handler) => {
        intervalHandlers.push(handler);
        return 42 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalFn: (handle) => {
        cleared.push(handle as unknown as number);
      },
    });
    expect(intervalHandlers).toHaveLength(1);
    visibilityDocument.visibilityState = "hidden";
    visibilityDocument.emitVisibilityChange();
    expect(registration.updateCalls).toBe(0);
    visibilityDocument.visibilityState = "visible";
    visibilityDocument.emitVisibilityChange();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(registration.updateCalls).toBe(1);
    intervalHandlers[0]?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(registration.updateCalls).toBe(2);
    registration.rejectUpdate = true;
    await expect(controller.checkForUpdate()).resolves.toBeUndefined();
    controller.destroy();
    expect(cleared).toEqual([42]);
    expect(registration.listenerCount("updatefound")).toBe(0);
    expect(visibilityDocument.listenerCount("visibilitychange")).toBe(0);
  });
});

describe("update reload guard for dirty note drafts", () => {
  it("decides whether update activation and reload may proceed", () => {
    expect(decideAppUpdateAction({ isDirty: false })).toBe("proceed");
    expect(decideAppUpdateAction({ isDirty: true })).toBe("defer");
    expect(decideAppUpdateAction({ isDirty: true, confirmedDiscard: false })).toBe("defer");
    expect(decideAppUpdateAction({ isDirty: true, confirmedDiscard: true })).toBe("proceed");
    expect(resolveUpdateReloadDecision({ isDirty: false, confirmedDiscard: false })).toBe("reload");
    expect(resolveUpdateReloadDecision({ isDirty: true, confirmedDiscard: false })).toBe("defer");
    expect(resolveUpdateReloadDecision({ isDirty: true, confirmedDiscard: true })).toBe("reload");
    expect(
      resolveUpdateReloadDecision({
        isDirty: true,
        confirmedDiscard: true,
        currentDraftVersion: 2,
        confirmedDraftVersion: 1,
      }),
    ).toBe("defer");
    expect(
      resolveUpdateReloadDecision({
        isDirty: true,
        confirmedDiscard: true,
        currentDraftVersion: 1,
        confirmedDraftVersion: 1,
      }),
    ).toBe("reload");
  });

  it("defers reload when a note draft is dirty and flushes once it becomes clean", () => {
    let dirty = true;
    let reloads = 0;
    const guard = new UpdateReloadGuard({
      isDirty: () => dirty,
      reload: () => {
        reloads += 1;
      },
    });

    expect(guard.flushPending()).toBeNull();
    expect(guard.requestReload()).toBe("deferred");
    expect(guard.isPending).toBe(true);
    expect(reloads).toBe(0);

    expect(guard.handleDirtyChange(true)).toBeNull();
    expect(guard.isPending).toBe(true);
    expect(reloads).toBe(0);

    expect(guard.flushPending()).toBe("deferred");
    expect(reloads).toBe(0);

    dirty = false;
    expect(guard.handleDirtyChange(false)).toBe("reloaded");
    expect(guard.isPending).toBe(false);
    expect(reloads).toBe(1);

    expect(guard.handleDirtyChange(false)).toBeNull();
    expect(reloads).toBe(1);
  });

  it("allows confirmed dirty reload once and clears stale confirmations", () => {
    let dirty = true;
    let reloads = 0;
    const guard = new UpdateReloadGuard({
      isDirty: () => dirty,
      reload: () => {
        reloads += 1;
      },
    });

    guard.allowDirtyReloadOnce();
    guard.clearConfirmedDiscard();
    expect(guard.requestReload()).toBe("deferred");
    expect(reloads).toBe(0);

    guard.allowDirtyReloadOnce();
    expect(guard.flushPending()).toBe("reloaded");
    expect(guard.isPending).toBe(false);
    expect(reloads).toBe(1);

    expect(guard.requestReload()).toBe("deferred");
    expect(reloads).toBe(1);

    dirty = false;
    expect(guard.handleDirtyChange(false)).toBe("reloaded");
    expect(reloads).toBe(2);
  });

  it("reloads immediately for clean drafts and defers on dirty controllerchange", async () => {
    const cleanReg = new FakeRegistration();
    cleanReg.waiting = new FakeWorker("installed");
    const cleanContainer = new FakeContainer();
    let cleanReloads = 0;
    const cleanGuard = new UpdateReloadGuard({
      isDirty: () => false,
      reload: () => {
        cleanReloads += 1;
      },
    });
    const cleanController = new UpdateController({
      registration: cleanReg,
      container: cleanContainer,
      reload: () => {
        cleanGuard.requestReload();
      },
    });
    const cleanActivation = cleanController.activateUpdate();
    cleanContainer.emitControllerChange();
    await expect(cleanActivation).resolves.toBe("activated");
    expect(cleanReloads).toBe(1);
    expect(cleanGuard.isPending).toBe(false);
    cleanController.destroy();

    const dirtyReg = new FakeRegistration();
    dirtyReg.waiting = new FakeWorker("installed");
    const dirtyContainer = new FakeContainer();
    let dirty = false;
    let dirtyReloads = 0;
    const dirtyGuard = new UpdateReloadGuard({
      isDirty: () => dirty,
      reload: () => {
        dirtyReloads += 1;
      },
    });
    const dirtyController = new UpdateController({
      registration: dirtyReg,
      container: dirtyContainer,
      reload: () => {
        dirtyGuard.requestReload();
      },
    });
    const dirtyActivation = dirtyController.activateUpdate();
    dirty = true;
    dirtyContainer.emitControllerChange();
    await expect(dirtyActivation).resolves.toBe("activated");
    expect(dirtyReloads).toBe(0);
    expect(dirtyGuard.isPending).toBe(true);
    dirty = false;
    expect(dirtyGuard.handleDirtyChange(false)).toBe("reloaded");
    expect(dirtyReloads).toBe(1);
    expect(dirtyGuard.isPending).toBe(false);
    dirtyController.destroy();
  });

  it("invalidates dirty reload confirmation after draft changes", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const container = new FakeContainer();
    let dirty = true;
    let draftVersion = 1;
    let reloads = 0;
    const guard = new UpdateReloadGuard({
      isDirty: () => dirty,
      getDraftVersion: () => draftVersion,
      reload: () => {
        reloads += 1;
      },
    });
    const controller = new UpdateController({
      registration,
      container,
      reload: () => {
        guard.requestReload();
      },
    });

    guard.allowDirtyReloadOnce();
    draftVersion = 2;
    const activation = controller.activateUpdate();
    container.emitControllerChange();
    await expect(activation).resolves.toBe("activated");
    expect(reloads).toBe(0);
    expect(guard.isPending).toBe(true);

    expect(guard.flushPending()).toBe("deferred");
    expect(reloads).toBe(0);

    guard.allowDirtyReloadOnce();
    expect(guard.flushPending()).toBe("reloaded");
    expect(reloads).toBe(1);
    expect(guard.isPending).toBe(false);
    controller.destroy();
  });

  it("allows dirty reload when the confirmed draft version is unchanged", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker("installed");
    const container = new FakeContainer();
    let reloads = 0;
    const guard = new UpdateReloadGuard({
      isDirty: () => true,
      getDraftVersion: () => 1,
      reload: () => {
        reloads += 1;
      },
    });
    const controller = new UpdateController({
      registration,
      container,
      reload: () => {
        guard.requestReload();
      },
    });

    guard.allowDirtyReloadOnce();
    const activation = controller.activateUpdate();
    container.emitControllerChange();
    await expect(activation).resolves.toBe("activated");
    expect(reloads).toBe(1);
    expect(guard.isPending).toBe(false);
    controller.destroy();
  });
});

describe("startup view and manifest shortcuts", () => {
  it("applies startup shortcut navMode for both team and personal workspaces", () => {
    expect(
      resolveWorkspaceSelectNav({
        currentNavMode: "calendar",
        pendingStartupView: "calendar",
        targetWorkspaceKind: "team",
      }),
    ).toEqual({
      nextNavMode: "calendar",
      nextPendingStartupView: null,
    });

    expect(
      resolveWorkspaceSelectNav({
        currentNavMode: "notes",
        pendingStartupView: "notes",
        targetWorkspaceKind: "personal",
      }),
    ).toEqual({
      nextNavMode: "notes",
      nextPendingStartupView: null,
    });

    expect(
      resolveWorkspaceSelectNav({
        currentNavMode: "notes",
        pendingStartupView: "notes",
        targetWorkspaceKind: null,
      }),
    ).toEqual({
      nextNavMode: "notes",
      nextPendingStartupView: "notes",
    });

    expect(
      resolveWorkspaceSelectNav({
        currentNavMode: "calendar",
        pendingStartupView: null,
        targetWorkspaceKind: "team",
      }),
    ).toEqual({
      nextNavMode: "project",
      nextPendingStartupView: null,
    });

    expect(
      resolveWorkspaceSelectNav({
        currentNavMode: "project",
        pendingStartupView: "project",
        targetWorkspaceKind: "team",
      }),
    ).toEqual({
      nextNavMode: "project",
      nextPendingStartupView: null,
    });
  });
  it("parses startup views from shortcut query strings safely", () => {
    expect(parseStartupView("?view=my-tasks")).toBe("my-tasks");
    expect(parseStartupView("?foo=1&view=calendar")).toBe("calendar");
    expect(parseStartupView("view=notes")).toBe("notes");
    expect(parseStartupView("?view=places")).toBe("places");
    expect(parseStartupView("?view=project")).toBe("project");
    expect(parseStartupView("?view=unknown")).toBeNull();
    expect(parseStartupView("?view=")).toBeNull();
    expect(parseStartupView("")).toBeNull();
    expect(parseStartupView(null)).toBeNull();
    expect(parseStartupView(undefined)).toBeNull();
    expect(parseStartupView("?view=My-Tasks")).toBeNull();
  });

  it("validates manifest shortcut definitions", () => {
    expect(validateManifestShortcuts(MANIFEST_SHORTCUTS)).toBe(true);
    expect(
      MANIFEST_SHORTCUTS.map((shortcut) =>
        parseStartupView(new URL(shortcut.url, "https://kanset.local").search),
      ),
    ).toEqual(["my-tasks", "calendar", "notes"]);
    expect(validateManifestShortcuts([])).toBe(false);
    expect(validateManifestShortcuts(null)).toBe(false);
    expect(validateManifestShortcuts([{ name: "Без URL", icons: [] }])).toBe(false);
    expect(
      validateManifestShortcuts([
        { name: "Плохой URL", url: "/?view=unknown", icons: MANIFEST_SHORTCUTS[0]?.icons ?? [] },
      ]),
    ).toBe(false);
    expect(
      validateManifestShortcuts([{ name: "Без иконок", url: "/?view=notes", icons: [] }]),
    ).toBe(false);
    expect(
      isManifestShortcut({
        name: "",
        url: "/?view=notes",
        icons: [{ src: "/icons/cat-white-192.png", sizes: "192x192", type: "image/png" }],
      }),
    ).toBe(false);
  });

  it("keeps manifest.webmanifest valid and aligned with shortcuts and icons", () => {
    const manifestPath = fileURLToPath(
      new URL("../../public/manifest.webmanifest", import.meta.url),
    );
    const raw = readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(raw) as Record<string, unknown>;
    expect(manifest.display).toBe("standalone");
    expect(manifest.display_override).toEqual(["standalone", "minimal-ui"]);
    expect(manifest.prefer_related_applications).toBe(false);
    expect(manifest.name).toBe("KanSet — задачи команды");
    expect(manifest.short_name).toBe("KanSet");
    expect(String(manifest.description)).toContain("Канбан");
    expect(manifest.theme_color).toBe("#232833");
    expect(manifest.background_color).toBe("#232833");
    const indexHtml = readFileSync(
      fileURLToPath(new URL("../../index.html", import.meta.url)),
      "utf8",
    );
    expect(indexHtml).toContain("<title>KanSet — задачи команды</title>");
    expect(indexHtml).toContain('<meta name="theme-color" content="#232833" />');
    expect(indexHtml).toMatch(/<meta name="description" content="[^"]*KanSet[^"]*"/);
    expect(indexHtml).toMatch(/<meta name="description" content="[^"]*[А-Яа-я][^"]*"/);
    expect(validateManifestShortcuts(manifest.shortcuts)).toBe(true);
    expect(manifest.shortcuts).toEqual(MANIFEST_SHORTCUTS);
    const icons = manifest.icons as Array<{ src: string; sizes: string }>;
    expect(icons.some((icon) => icon.sizes === "192x192")).toBe(true);
    expect(icons.some((icon) => icon.sizes === "512x512")).toBe(true);
    const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
    for (const icon of icons) {
      expect(existsSync(join(publicDir, icon.src.replace(/^\/+/, "")))).toBe(true);
    }
    const shortcuts = manifest.shortcuts as ManifestShortcut[];
    for (const shortcut of shortcuts) {
      for (const icon of shortcut.icons) {
        expect(existsSync(join(publicDir, icon.src.replace(/^\/+/, "")))).toBe(true);
      }
    }
  });

  it("ships cat brand icons with expected PNG dimensions and embedded favicon", () => {
    const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
    const expected: Array<[string, number]> = [
      ["cat-white-192.png", 192],
      ["cat-white-512.png", 512],
      ["cat-white-maskable-512.png", 512],
    ];
    for (const [name, size] of expected) {
      const buffer = readFileSync(join(publicDir, "icons", name));
      expect(buffer.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(buffer.readUInt32BE(16)).toBe(size);
      expect(buffer.readUInt32BE(20)).toBe(size);
    }
    const favicon = readFileSync(join(publicDir, "favicon-white.svg"), "utf8");
    expect(favicon).toContain("<image");
    expect(favicon).toContain("data:image/png;base64,");
  });
});

describe("offline banner wording", () => {
  it("stays neutral and does not promise automatic synchronization", () => {
    const appPath = fileURLToPath(new URL("../App.tsx", import.meta.url));
    const source = readFileSync(appPath, "utf8");
    const bannerMatch = source.match(/pwa-offline-banner[\s\S]*?<\/div>/);
    expect(bannerMatch).not.toBeNull();
    const banner = bannerMatch?.[0] ?? "";
    expect(banner).toContain(
      "Нет соединения. Часть действий может быть недоступна до восстановления сети.",
    );
    expect(banner).not.toMatch(/синхрониз|автоматическ|все изменения|сохранятся/i);
  });
});
