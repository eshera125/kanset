import { describe, expect, it, vi } from "vitest";
import { copyTextToClipboard, taskIdFromSearch, taskShareUrl, urlWithTask } from "./task-link";

describe("task links", () => {
  it("reads an encoded task id, trims whitespace, and ignores empty values", () => {
    expect(taskIdFromSearch("?view=project&task=a%2Bb")).toBe("a+b");
    expect(taskIdFromSearch("?task=")).toBeNull();
    expect(taskIdFromSearch("?task=%20")).toBeNull();
    expect(taskIdFromSearch("?task=%20%20t-42%20")).toBe("t-42");
    expect(taskIdFromSearch("?view=project")).toBeNull();
  });

  it("updates the task without losing invite, view or hash", () => {
    const href = "https://example.com/?invite=abc&view=project#section";
    expect(urlWithTask(href, "a+b")).toBe("/?invite=abc&view=project&task=a%2Bb#section");
    expect(urlWithTask("https://example.com/?invite=abc&view=project&task=old#section", null)).toBe(
      "/?invite=abc&view=project#section",
    );
    expect(urlWithTask(href, "   ")).toBe("/?invite=abc&view=project#section");
  });

  it("builds a clean share link from origin, pathname, and task id", () => {
    expect(taskShareUrl("https://example.com/app?invite=secret&view=board#top", "t-123")).toBe(
      "https://example.com/app?task=t-123",
    );
  });

  it("copies via navigator.clipboard and falls back to execCommand when denied", async () => {
    const writeText = vi.fn(async () => undefined);
    const copied = await copyTextToClipboard("https://example.com/?task=t-1", {
      clipboard: { writeText },
    });
    expect(copied).toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://example.com/?task=t-1");

    const appended: unknown[] = [];
    const removed: unknown[] = [];
    const textarea = {
      value: "",
      style: {} as Record<string, string>,
      select: vi.fn(),
      setSelectionRange: vi.fn(),
      setAttribute: vi.fn(),
    };
    const execCommand = vi.fn(() => true);
    const copiedWithFallback = await copyTextToClipboard("https://example.com/?task=t-2", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
      document: {
        body: {
          appendChild: (node) => appended.push(node),
          removeChild: (node) => removed.push(node),
        },
        createElement: () => textarea,
        execCommand,
      },
    });
    expect(copiedWithFallback).toBe(true);
    expect(textarea.value).toBe("https://example.com/?task=t-2");
    expect(textarea.select).toHaveBeenCalledOnce();
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(appended).toHaveLength(1);
    expect(removed).toHaveLength(1);

    expect(
      await copyTextToClipboard("https://example.com/?task=t-3", {
        clipboard: null,
        document: null,
      }),
    ).toBe(false);
  });
});
