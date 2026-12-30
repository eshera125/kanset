export const taskIdFromSearch = (search: string): string | null => {
  const value = new URLSearchParams(search).get("task")?.trim();
  return value ? value : null;
};

export const urlWithTask = (href: string, taskId: string | null): string => {
  const url = new URL(href);
  const normalized = taskId?.trim() || null;
  if (normalized) {
    url.searchParams.set("task", normalized);
  } else {
    url.searchParams.delete("task");
  }
  return `${url.pathname}${url.search}${url.hash}`;
};

export const taskShareUrl = (href: string, taskId: string): string => {
  const url = new URL(href);
  const next = new URL(`${url.origin}${url.pathname}`);
  next.searchParams.set("task", taskId.trim());
  return next.toString();
};

export interface ClipboardTextarea {
  value: string;
  setAttribute?(name: string, val: string): void;
  style: {
    position?: string;
    left?: string;
    top?: string;
    opacity?: string;
  };
  focus?: () => void;
  select: () => void;
  setSelectionRange?: (start: number, end: number) => void;
}

export interface ClipboardEnvironment {
  readonly clipboard?: { writeText(value: string): Promise<void> } | null;
  readonly document?: {
    readonly body?: {
      appendChild(node: unknown): void;
      removeChild(node: unknown): void;
    } | null;
    createElement?(tag: "textarea"): ClipboardTextarea;
    execCommand?: (commandId: string) => boolean;
  } | null;
}

const browserClipboardEnvironment = (): ClipboardEnvironment => ({
  clipboard: typeof navigator !== "undefined" ? navigator.clipboard : null,
  document:
    typeof document !== "undefined"
      ? {
          body: document.body
            ? {
                appendChild: (node) => {
                  if (node instanceof Node) {
                    document.body?.appendChild(node);
                  }
                },
                removeChild: (node) => {
                  if (node instanceof Node) {
                    document.body?.removeChild(node);
                  }
                },
              }
            : null,
          createElement: (tag) => document.createElement(tag),
          execCommand: (commandId) => document.execCommand(commandId),
        }
      : null,
});

export const copyTextToClipboard = async (
  text: string,
  env: ClipboardEnvironment = browserClipboardEnvironment(),
): Promise<boolean> => {
  if (env.clipboard?.writeText) {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      // fall back to textarea + execCommand
    }
  }
  const doc = env.document;
  if (!doc?.createElement || !doc.body || !doc.execCommand) {
    return false;
  }
  const textarea = doc.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute?.("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  textarea.style.opacity = "0";
  doc.body.appendChild(textarea);
  try {
    textarea.focus?.();
    textarea.select();
    textarea.setSelectionRange?.(0, text.length);
    return Boolean(doc.execCommand("copy"));
  } catch {
    return false;
  } finally {
    doc.body.removeChild(textarea);
  }
};
