import type { BoardGroupDto, TaskDto } from "@kanset/shared";

export const task: TaskDto = {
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

export const makeGroup = (overrides: Partial<BoardGroupDto> = {}): BoardGroupDto => ({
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
