import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MirrorTaskDialog } from "./TaskDialogs";
import { task } from "./board-fixtures";

describe("MirrorTaskDialog", () => {
  it("renders an accessible dialog with available projects and columns", () => {
    const html = renderToStaticMarkup(
      createElement(MirrorTaskDialog, {
        task,
        projects: [
          { id: "p-1", name: "Проект A" },
          { id: "p-2", name: "Проект B" },
        ],
        columnsByProject: {
          "p-1": [{ id: "col-1", name: "В работе" }],
          "p-2": [{ id: "col-2", name: "Готово" }],
        },
        busy: false,
        onSubmit: async () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="mirror-task-title"');
    expect(html).toContain("Создать зеркало");
    expect(html).toContain("Проект A");
    expect(html).toContain("Проект B");
    expect(html).toContain("В работе");
  });

  it("shows a clear empty state when no project or column is available", () => {
    const html = renderToStaticMarkup(
      createElement(MirrorTaskDialog, {
        task,
        projects: [{ id: "p-1", name: "Проект A" }],
        columnsByProject: {},
        busy: false,
        onSubmit: async () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain("Нет доступных проектов и колонок");
    expect(html).toContain("Закрыть");
  });
});
