import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BoardGroupDto, TaskDto } from "@kanset/shared";
import { BoardView } from "./BoardView";

const task: TaskDto = {
  id: "t-1",
  projectId: "p-1",
  humanId: "P-1",
  title: "Скрытая задача",
  description: "",
  status: "col-1",
  columnId: "col-1",
  priority: "none",
  dueDate: null,
  dueTime: null,
  completedAt: null,
  archivedAt: null,
  createdBy: "u-1",
  assignees: [],
  responsible: null,
  parentId: null,
  position: 0,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  tags: [],
  tagIds: [],
  checklists: [],
};

const makeGroup = (overrides: Partial<BoardGroupDto> = {}): BoardGroupDto => ({
  id: "col-1",
  key: "col-1",
  kind: "column",
  title: "Готово",
  color: null,
  position: 0,
  isDone: false,
  hidden: false,
  tasks: [],
  ...overrides,
});

const renderBoard = (
  groups: BoardGroupDto[],
  options: {
    readonly onSetGroupCollapsed?: (group: BoardGroupDto, collapsed: boolean) => void;
    readonly onHideGroup?: (group: BoardGroupDto) => void;
  } = {},
) =>
  renderToStaticMarkup(
    createElement(BoardView, {
      groups,
      groupBy: "status",
      members: [],
      permissionsByProject: {},
      columnsByProject: {},
      userId: "u-1",
      movingTaskId: null,
      canManageColumns: false,
      onOpenTask: () => {},
      onMove: () => {},
      ...options,
    }),
  );

describe("BoardView hidden columns", () => {
  it("renders a hidden project column as a narrow stripe without tasks", () => {
    const html = renderBoard([makeGroup({ hidden: true, tasks: [task] })]);
    expect(html).toContain("column-collapsed");
    expect(html).toContain('aria-label="Развернуть колонку Готово"');
    expect(html).toContain("Готово");
    expect(html).toContain(">1<");
    expect(html).not.toContain("Скрытая задача");
  });

  it("renders tasks for an expanded project column", () => {
    const html = renderBoard([makeGroup({ hidden: false, tasks: [task] })]);
    expect(html).not.toContain("column-collapsed");
    expect(html).toContain("Скрытая задача");
  });

  it("renders the summary column menu when collapse/hide handlers are provided", () => {
    const html = renderBoard([makeGroup({ tasks: [task] })], {
      onSetGroupCollapsed: () => {},
      onHideGroup: () => {},
    });
    expect(html).toContain('aria-label="Действия с колонкой Готово"');
  });
});
