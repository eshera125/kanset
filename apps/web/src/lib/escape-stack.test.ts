import { describe, expect, it } from "vitest";
import {
  ESCAPE_LAYER_PRIORITY,
  EscapeStack,
  type EscapeEventTarget,
  type EscapeKeyEvent,
} from "./escape-stack";

const makeTarget = () => {
  const listeners = new Set<(event: EscapeKeyEvent) => void>();
  const target: EscapeEventTarget = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  const dispatch = (event: EscapeKeyEvent) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  return { target, listeners, dispatch };
};

describe("escape stack", () => {
  it("closes only the highest-priority layer regardless of registration order", () => {
    const { target, dispatch } = makeTarget();
    const stack = new EscapeStack(target);
    const closed: string[] = [];

    const unregModal = stack.register(() => closed.push("modal"), ESCAPE_LAYER_PRIORITY.modal);
    const unregPanel = stack.register(() => closed.push("panel"), ESCAPE_LAYER_PRIORITY.panel);
    const unregDrawer = stack.register(() => closed.push("drawer"), ESCAPE_LAYER_PRIORITY.drawer);

    let prevented = false;
    dispatch({
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(closed).toEqual(["drawer"]);
    expect(prevented).toBe(true);

    unregDrawer();
    dispatch({ key: "Escape" });
    expect(closed).toEqual(["drawer", "modal"]);

    unregModal();
    dispatch({ key: "Escape" });
    expect(closed).toEqual(["drawer", "modal", "panel"]);

    unregPanel();
    expect(stack.size).toBe(0);
  });

  it("closes the most recently registered layer when priorities tie", () => {
    const stack = new EscapeStack();
    const closed: string[] = [];

    const unregFirst = stack.register(() => closed.push("task-panel"), ESCAPE_LAYER_PRIORITY.modal);
    const unregSecond = stack.register(() => closed.push("new-task"), ESCAPE_LAYER_PRIORITY.modal);

    expect(stack.handleEscape()).toBe(true);
    expect(closed).toEqual(["new-task"]);

    unregSecond();
    expect(stack.handleEscape()).toBe(true);
    expect(closed).toEqual(["new-task", "task-panel"]);

    unregFirst();
    expect(stack.handleEscape()).toBe(false);
  });

  it("ignores unrelated, prevented, or composing events and cleans up listeners", () => {
    const { target, listeners, dispatch } = makeTarget();
    const stack = new EscapeStack(target);
    let count = 0;

    expect(listeners.size).toBe(0);
    const unregister = stack.register(() => {
      count += 1;
    }, ESCAPE_LAYER_PRIORITY.panel);
    expect(listeners.size).toBe(1);

    dispatch({ key: "Enter" });
    dispatch({ key: "Escape", defaultPrevented: true });
    dispatch({ key: "Escape", isComposing: true });
    expect(count).toBe(0);

    unregister();
    unregister();
    expect(listeners.size).toBe(0);
    expect(stack.size).toBe(0);
  });
});
