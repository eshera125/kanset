import { describe, expect, it } from "vitest";
import {
  canRestoreFocus,
  canRestoreFocusToLayer,
  FOCUSABLE_SELECTOR,
  FocusTrapStack,
  getNextTrapFocusIndex,
} from "./focus-trap";

describe("focus trap helpers", () => {
  it("wraps focus at drawer boundaries and keeps middle navigation native", () => {
    expect(getNextTrapFocusIndex(3, 0, true)).toBe(2);
    expect(getNextTrapFocusIndex(3, 0, false)).toBeNull();
    expect(getNextTrapFocusIndex(3, 1, false)).toBeNull();
    expect(getNextTrapFocusIndex(3, 1, true)).toBeNull();
    expect(getNextTrapFocusIndex(3, 2, false)).toBe(0);
    expect(getNextTrapFocusIndex(3, 2, true)).toBeNull();
  });

  it("pulls focus back when outside range or on a single control", () => {
    expect(getNextTrapFocusIndex(3, -1, false)).toBe(0);
    expect(getNextTrapFocusIndex(3, -1, true)).toBe(2);
    expect(getNextTrapFocusIndex(3, 5, false)).toBe(0);
    expect(getNextTrapFocusIndex(3, 5, true)).toBe(2);
    expect(getNextTrapFocusIndex(1, 0, false)).toBe(0);
    expect(getNextTrapFocusIndex(1, 0, true)).toBe(0);
  });

  it("returns null when there are no focusable elements", () => {
    expect(getNextTrapFocusIndex(0, -1, false)).toBeNull();
    expect(getNextTrapFocusIndex(0, 0, true)).toBeNull();
  });

  it("excludes disabled controls and tabindex=-1 from focusable selector", () => {
    expect(FOCUSABLE_SELECTOR).toContain('button:not([disabled]):not([tabindex="-1"])');
    expect(FOCUSABLE_SELECTOR).toContain('[tabindex]:not([tabindex="-1"])');
  });

  it("restores focus only to connected, visible, enabled elements", () => {
    expect(canRestoreFocus(null)).toBe(false);
    expect(canRestoreFocus(undefined)).toBe(false);
    expect(canRestoreFocus({ isConnected: false, getClientRects: () => ({ length: 1 }) })).toBe(
      false,
    );
    expect(canRestoreFocus({ isConnected: true, getClientRects: () => ({ length: 0 }) })).toBe(
      false,
    );
    expect(
      canRestoreFocus({
        isConnected: true,
        getClientRects: () => ({ length: 1 }),
        matches: (selector) => selector === ":disabled",
      }),
    ).toBe(false);
    expect(
      canRestoreFocus({
        isConnected: true,
        getClientRects: () => ({ length: 1 }),
        matches: () => false,
      }),
    ).toBe(true);
  });

  it("tracks topmost focus trap by priority and LIFO registration order", () => {
    const stack = new FocusTrapStack<string>();
    const focused: string[] = [];

    const taskPanel = stack.register({
      priority: 40,
      focus: () => focused.push("task-panel"),
      contains: (el) => el === "task-btn",
    });
    expect(taskPanel.isTop()).toBe(true);

    const newTask = stack.register({
      priority: 40,
      focus: () => focused.push("new-task"),
      contains: (el) => el === "new-task-input",
    });
    expect(taskPanel.isTop()).toBe(false);
    expect(newTask.isTop()).toBe(true);

    const drawer = stack.register({
      priority: 60,
      focus: () => focused.push("drawer"),
      contains: (el) => el === "drawer-close",
    });
    expect(newTask.isTop()).toBe(false);
    expect(drawer.isTop()).toBe(true);
    expect(stack.size).toBe(3);

    expect(newTask.unregister()).toEqual({ wasTop: false, nextTop: stack.getTop() });
    expect(newTask.unregister().wasTop).toBe(false);
    expect(drawer.isTop()).toBe(true);
    expect(stack.size).toBe(2);

    const closedDrawer = drawer.unregister();
    expect(closedDrawer.wasTop).toBe(true);
    expect(closedDrawer.nextTop?.contains("task-btn")).toBe(true);
    closedDrawer.nextTop?.focus();
    expect(focused).toEqual(["task-panel"]);

    const closedTaskPanel = taskPanel.unregister();
    expect(closedTaskPanel).toEqual({ wasTop: true, nextTop: null });
    expect(stack.size).toBe(0);
  });

  it("restores focus only inside the next active trap layer", () => {
    const visibleElement = {
      isConnected: true,
      getClientRects: () => ({ length: 1 }),
      matches: () => false,
    };
    const hiddenElement = {
      isConnected: true,
      getClientRects: () => ({ length: 0 }),
      matches: () => false,
    };

    expect(canRestoreFocusToLayer(visibleElement, null)).toBe(true);
    expect(canRestoreFocusToLayer(hiddenElement, null)).toBe(false);
    expect(
      canRestoreFocusToLayer(visibleElement, { contains: (el) => el === visibleElement }),
    ).toBe(true);
    expect(canRestoreFocusToLayer(visibleElement, { contains: () => false })).toBe(false);
  });
});
