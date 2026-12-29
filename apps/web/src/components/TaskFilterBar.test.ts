import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaskFilterBar } from "./TaskFilterBar";

describe("TaskFilterBar", () => {
  it("marks non-default sort separately from active filter count", () => {
    const html = renderToStaticMarkup(
      createElement(TaskFilterBar, {
        filters: { archived: "active" },
        columns: [],
        members: [],
        tags: [],
        onChange: () => {},
        sort: { field: "priority", direction: "desc" },
        sortOptions: [
          { value: "position", label: "Позиция" },
          { value: "priority", label: "Приоритет" },
        ],
        onSortChange: () => {},
      }),
    );
    expect(html).toContain("has-custom-sort");
    expect(html).not.toContain("has-active");
    expect(html).toContain("toolbar-active-dot");
    expect(html).toContain("chip-sort");
    expect(html).toContain("Сортировка: Приоритет (↓) ×");
    expect(html).not.toContain("Сбросить условия");
  });

  it("renders active filter chips alongside custom sort and condition reset", () => {
    const html = renderToStaticMarkup(
      createElement(TaskFilterBar, {
        filters: { archived: "active", priorities: ["high"] },
        columns: [],
        members: [],
        tags: [],
        onChange: () => {},
        sort: { field: "dueDate", direction: "asc" },
        sortOptions: [
          { value: "position", label: "Позиция" },
          { value: "dueDate", label: "Срок" },
        ],
        onSortChange: () => {},
      }),
    );
    expect(html).toContain("has-active");
    expect(html).toContain("has-custom-sort");
    expect(html).toContain('class="filter-badge"');
    expect(html).toContain("Приоритет: Высокий ×");
    expect(html).toContain("Сортировка: Срок (↑) ×");
    expect(html).toContain("Сбросить условия");
  });
});
