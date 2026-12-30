import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  ArchiveDoneColumnResult,
  BoardGroupDto,
  ColumnDto,
  ProjectFieldSettingDto,
  ProjectPermissionsDto,
  TaskDto,
} from "@kanset/shared";
import type { ColumnPreferences } from "../lib/column-preferences";
import {
  matchesExpandedComposerGroup,
  resolveRestorableComposerDraft,
  type ComposerDraftSnapshot,
} from "../lib/composer";
import {
  BoardView,
  canSwitchComposer,
  executeTaskColorRequest,
  isBoardComposerDirty,
  positionCardMenu,
  type BoardHiddenGroupOption,
  type BoardViewProjectOption,
} from "./BoardView";
import { NewTaskModal } from "./NewTaskModal";
import type { ArchiveTaskPage, ArchiveTaskQuery } from "../lib/task-archive";
import { ArchiveSection } from "./ArchiveSection";
import { makeGroup, task } from "./board-fixtures";

describe("card menu placement", () => {
  const viewport = { left: 20, top: 30, width: 1000, height: 768 };
  const menu = { width: 260, height: 600 };

  it("opens below the top edge and clamps to the right edge", () => {
    expect(positionCardMenu({ top: 40, bottom: 70, right: 1030 }, menu, viewport)).toEqual({
      top: 76,
      left: 752,
    });
  });

  it("flips above the bottom edge and clamps to the left edge", () => {
    expect(positionCardMenu({ top: 770, bottom: 790, right: 100 }, menu, viewport)).toEqual({
      top: 164,
      left: 28,
    });
  });

  it("clamps vertically when neither side has enough room", () => {
    expect(positionCardMenu({ top: 400, bottom: 430, right: 500 }, menu, viewport).top).toBe(38);
  });
});

const stickerFields = (count: number): ProjectFieldSettingDto[] =>
  Array.from({ length: count }, (_, index) => {
    const fieldId = `field-${index}`;
    return {
      projectId: task.projectId,
      workspaceId: "ws-1",
      fieldId,
      field: {
        id: fieldId,
        workspaceId: "ws-1",
        name: `Sticker ${index}`,
        type: "checkbox" as const,
        options: [],
        createdBy: "u-1",
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        archivedAt: null,
      },
      position: index,
      visible: true,
      label: `Sticker ${index}`,
      color: null,
      icon: null,
      required: false,
      showOnCard: true,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  });

const renderBoard = (
  groups: BoardGroupDto[],
  options: {
    readonly unfilteredGroups?: readonly BoardGroupDto[];
    readonly positionKey?: string;
    readonly columnColorSource?: "server" | "local";
    readonly onSetGroupCollapsed?: (group: BoardGroupDto, collapsed: boolean) => void;
    readonly onHideGroup?: (group: BoardGroupDto) => void;
    readonly canCreateTasks?: boolean;
    readonly onCreateTask?: (
      group: BoardGroupDto,
      title: string,
      projectId?: string,
    ) => Promise<void>;
    readonly fieldSettings?: readonly ProjectFieldSettingDto[];
    readonly fieldSettingsByProject?: Readonly<
      Record<string, readonly ProjectFieldSettingDto[] | undefined>
    >;
    readonly fieldValuesByTask?: Readonly<Record<string, Record<string, unknown> | undefined>>;
    readonly columns?: readonly ColumnDto[];
    readonly canManageColumns?: boolean;
    readonly onCreateColumn?: (input: { readonly name: string }) => Promise<void>;
    readonly onUpdateColumn?: () => Promise<void>;
    readonly onDeleteColumn?: () => Promise<void>;
    readonly onReorderColumns?: () => Promise<void>;
    readonly hiddenGroups?: readonly BoardHiddenGroupOption[];
    readonly onShowHiddenGroup?: (groupKey: string) => void;
    readonly onMoveGroup?: (group: BoardGroupDto, direction: "left" | "right") => void;
    readonly onReorderGroups?: (sourceGroupKey: string, targetGroupKey: string) => void;
    readonly permissionsByProject?: Readonly<Record<string, ProjectPermissionsDto | undefined>>;
    readonly columnsByProject?: Readonly<
      Record<string, readonly Pick<ColumnDto, "id">[] | undefined>
    >;
    readonly cardProjects?: readonly BoardViewProjectOption[];
    readonly cardCodeVisible?: boolean;
    readonly cardProjectVisible?: boolean;
    readonly defaultCardColor?: string | null;
    readonly defaultColumnColor?: string | null;
    readonly onSetTaskColor?: (
      task: TaskDto,
      color: string | null,
    ) => Promise<string | void> | string | void;
    readonly sortProjects?: readonly BoardViewProjectOption[];
    readonly columnPreferences?: ColumnPreferences;
    readonly onColumnPreferencesChange?: (preferences: ColumnPreferences) => void;
    readonly onSetGroupColor?: (group: BoardGroupDto, color: string | null) => void;
    readonly onCompleteTask?: (
      task: TaskDto,
      source: BoardGroupDto,
      target: BoardGroupDto,
    ) => Promise<string | void> | string | void;
    readonly onToggleComplete?: () => Promise<string | void> | string | void;
    readonly onArchiveTask?: (task: TaskDto) => Promise<string | void> | string | void;
    readonly onArchiveDoneTasks?: (
      group: BoardGroupDto,
    ) => Promise<ArchiveDoneColumnResult | string | void> | ArchiveDoneColumnResult | string | void;
    readonly loadArchivedTasks?: (
      group: BoardGroupDto,
      query: ArchiveTaskQuery,
      signal?: AbortSignal,
    ) => Promise<ArchiveTaskPage>;
    readonly archiveEnabled?: boolean;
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

const makeBoardPermissions = (canEditTasks: boolean): ProjectPermissionsDto => {
  const flags = {
    view_project: true,
    edit_tasks: canEditTasks,
    manage_board: false,
    manage_fields: false,
    manage_automations: false,
    manage_members: false,
    comment: true,
  };
  return {
    projectId: task.projectId,
    workspaceId: "ws-1",
    userId: "u-1",
    workspaceRole: "member",
    workspaceAdmin: false,
    ownOnly: false,
    projectFlags: flags,
    taskFlags: {
      assigned: flags,
      unassigned: flags,
    },
    roles: [],
  };
};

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

  it("keeps the complete long title in the accessible button and tooltip", () => {
    const title = "Длинный заголовок https://example.test/verylongunbrokenpath";
    const html = renderBoard([makeGroup({ tasks: [{ ...task, title }] })]);
    expect(html).toContain(`title="${title}"`);
    expect(html).toContain(`<span>${title}</span>`);
  });

  it("shows four stickers and a +N overflow chip for six checkbox fields", () => {
    const fields = stickerFields(6);
    const values = Object.fromEntries(fields.map((field) => [field.fieldId, true]));
    const html = renderBoard([makeGroup({ tasks: [task] })], {
      fieldSettings: fields,
      fieldValuesByTask: { [task.id]: values },
    });
    expect(html.match(/class="chip sticker-chip"/g)).toHaveLength(4);
    expect(html).toContain("Sticker 0");
    expect(html).toContain("Sticker 3");
    expect(html).toContain("+2");
    expect(html).toContain("Ещё стикеры: Sticker 4");
  });

  it("keeps tag, metadata, and field sticker limits separate on cards", () => {
    const fields = stickerFields(6);
    const values = Object.fromEntries(fields.map((field) => [field.fieldId, true]));
    const metadataTask: TaskDto = {
      ...task,
      dueDate: "2026-12-31",
      assignees: ["u-1"],
      tags: Array.from({ length: 5 }, (_, index) => ({
        id: `tag-${index}`,
        workspaceId: "ws-1",
        name: `Tag ${index}`,
        color: null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      })),
    };
    const html = renderBoard([makeGroup({ tasks: [metadataTask] })], {
      fieldSettings: fields,
      fieldValuesByTask: { [task.id]: values },
    });
    expect(html.match(/class="chip sticker-chip"/g)).toHaveLength(4);
    expect(html).toContain("Tag 0");
    expect(html).toContain("Tag 2");
    expect(html).not.toContain(">Tag 3<");
    expect(html).toContain("tag-overflow-chip");
    expect(html).toContain("+2");
    expect(html).toContain("Sticker 0");
  });

  it("places card title and quick-move before code/source and metadata", () => {
    const html = renderBoard(
      [
        makeGroup({ tasks: [task] }),
        makeGroup({ id: "next", key: "next", title: "Следующая", tasks: [] }),
      ],
      {
        permissionsByProject: {
          [task.projectId]: {
            projectId: task.projectId,
            workspaceId: "ws-1",
            userId: "u-1",
            workspaceRole: "member",
            workspaceAdmin: false,
            ownOnly: false,
            projectFlags: {
              view_project: true,
              edit_tasks: true,
              manage_board: false,
              manage_fields: false,
              manage_automations: false,
              manage_members: false,
              comment: true,
            },
            taskFlags: {
              assigned: {
                view_project: true,
                edit_tasks: true,
                manage_board: false,
                manage_fields: false,
                manage_automations: false,
                manage_members: false,
                comment: true,
              },
              unassigned: {
                view_project: true,
                edit_tasks: true,
                manage_board: false,
                manage_fields: false,
                manage_automations: false,
                manage_members: false,
                comment: true,
              },
            },
            roles: [],
          },
        },
        columnsByProject: { [task.projectId]: [{ id: "next" }, { id: task.columnId }] },
        cardProjects: [{ id: task.projectId, name: "Проект", color: "#3b82f6" }],
      },
    );
    expect(html.indexOf('class="card-header"')).toBeLessThan(
      html.indexOf('class="card-meta card-top"'),
    );
    expect(html.indexOf('class="card-title"')).toBeLessThan(html.indexOf("quick-move-trigger"));
    expect(html.indexOf("quick-move-trigger")).toBeLessThan(html.indexOf('class="human-id"'));
    expect(html.indexOf('class="human-id"')).toBeLessThan(html.indexOf("Проект"));
  });

  it("conditionally renders card code, project chip, and card-top container", () => {
    const cardProjects: readonly BoardViewProjectOption[] = [
      { id: task.projectId, name: "Проект", color: "#3b82f6" },
    ];
    const plainTask: TaskDto = {
      ...task,
      dueDate: "2026-12-30",
      tags: [
        {
          id: "tag-0",
          workspaceId: "ws-1",
          name: "Важное",
          color: null,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        },
      ],
    };
    const defaultHtml = renderBoard([makeGroup({ tasks: [plainTask] })], { cardProjects });
    expect(defaultHtml).toContain('class="card-meta card-top"');
    expect(defaultHtml).toContain(`<span class="human-id">${task.humanId}</span>`);
    expect(defaultHtml).toContain("project-chip");

    const codeOnlyHtml = renderBoard([makeGroup({ tasks: [plainTask] })], {
      cardProjects,
      cardProjectVisible: false,
    });
    expect(codeOnlyHtml).toContain('class="card-meta card-top"');
    expect(codeOnlyHtml).toContain(`<span class="human-id">${task.humanId}</span>`);
    expect(codeOnlyHtml).not.toContain("project-chip");

    const projectOnlyHtml = renderBoard([makeGroup({ tasks: [plainTask] })], {
      cardProjects,
      cardCodeVisible: false,
    });
    expect(projectOnlyHtml).toContain('class="card-meta card-top"');
    expect(projectOnlyHtml).not.toContain('class="human-id"');
    expect(projectOnlyHtml).toContain("project-chip");

    const hiddenPlainHtml = renderBoard([makeGroup({ tasks: [plainTask] })], {
      cardProjects,
      cardCodeVisible: false,
      cardProjectVisible: false,
    });
    expect(hiddenPlainHtml).not.toContain("card-top");
    expect(hiddenPlainHtml).not.toContain('class="human-id"');
    expect(hiddenPlainHtml).not.toContain("project-chip");
    expect(hiddenPlainHtml).toContain(plainTask.title);
    expect(hiddenPlainHtml).toContain('class="card-meta"');
    expect(hiddenPlainHtml).toContain("Важное");
    expect(hiddenPlainHtml).toContain("Срок:");

    const metaTask: TaskDto = {
      ...plainTask,
      priority: "high",
      completedAt: "2026-12-02T10:00:00.000Z",
      archivedAt: "2026-12-03T10:00:00.000Z",
    };
    const hiddenWithMetaHtml = renderBoard([makeGroup({ tasks: [metaTask] })], {
      cardProjects,
      cardCodeVisible: false,
      cardProjectVisible: false,
    });
    expect(hiddenWithMetaHtml).toContain('class="card-meta card-top"');
    expect(hiddenWithMetaHtml.indexOf("priority-chip")).toBeLessThan(
      hiddenWithMetaHtml.indexOf("Важное"),
    );
    expect(hiddenWithMetaHtml).not.toContain('class="human-id"');
    expect(hiddenWithMetaHtml).not.toContain("project-chip");
    expect(hiddenWithMetaHtml).toContain("priority-chip priority-high");
    expect(hiddenWithMetaHtml).not.toContain("status-chip done");
    expect(hiddenWithMetaHtml).toContain("status-chip archived");

    const completedHtml = renderBoard(
      [makeGroup({ tasks: [{ ...task, completedAt: "2026-12-02T10:00:00.000Z" }] })],
      {
        cardCodeVisible: false,
        cardProjectVisible: false,
        permissionsByProject: { [task.projectId]: makeBoardPermissions(true) },
        onToggleComplete: () => {},
      },
    );
    expect(completedHtml.match(/class="card-complete is-completed/g)).toHaveLength(1);
    expect(completedHtml).not.toContain("status-chip done");
    expect(completedHtml).not.toContain('class="card-meta');

    const readOnlyCompletedHtml = renderBoard(
      [makeGroup({ tasks: [{ ...task, completedAt: "2026-12-02T10:00:00.000Z" }] })],
      {
        cardCodeVisible: false,
        cardProjectVisible: false,
        permissionsByProject: { [task.projectId]: makeBoardPermissions(false) },
      },
    );
    expect(readOnlyCompletedHtml.match(/class="card-complete is-completed/g)).toHaveLength(1);
    expect(readOnlyCompletedHtml).toContain(
      '<span class="card-complete is-completed is-readonly" role="img"',
    );
    expect(readOnlyCompletedHtml).not.toContain('<button type="button" class="card-complete');
    expect(readOnlyCompletedHtml).not.toContain("status-chip done");
    expect(readOnlyCompletedHtml).not.toContain('class="card-meta');
  });

  it("renders empty states with Show all and Reset filters actions", () => {
    const hiddenHtml = renderToStaticMarkup(
      createElement(BoardView, {
        groups: [],
        groupBy: "status",
        members: [],
        permissionsByProject: {},
        columnsByProject: {},
        userId: "u-1",
        movingTaskId: null,
        onShowAllColumns: () => {},
        onOpenTask: () => {},
        onMove: () => {},
      }),
    );
    expect(hiddenHtml).toContain("Показать все");

    const filteredEmptyHtml = renderToStaticMarkup(
      createElement(BoardView, {
        groups: [makeGroup({ tasks: [] })],
        groupBy: "status",
        members: [],
        permissionsByProject: {},
        columnsByProject: {},
        userId: "u-1",
        movingTaskId: null,
        hasActiveFilters: true,
        onResetFilters: () => {},
        onOpenTask: () => {},
        onMove: () => {},
      }),
    );
    expect(filteredEmptyHtml).toContain("Сбросить фильтры");
  });

  it("resolves 6 per-project checkbox fields on summary cards and keeps +N overflow", () => {
    const fields = stickerFields(6);
    const values = Object.fromEntries(fields.map((field) => [field.fieldId, true]));
    const html = renderBoard([makeGroup({ tasks: [task] })], {
      fieldSettingsByProject: { [task.projectId]: fields },
      fieldValuesByTask: { [task.id]: values },
    });
    expect(html.match(/class="chip sticker-chip"/g)).toHaveLength(4);
    expect(html).toContain('type="button" class="chip sticker-chip sticker-overflow-chip"');
    expect(html).toContain("+2");
    expect(html).toContain("Ещё стикеры: Sticker 4");
  });

  it("caps mixed styled stickers independently from due date and tags", () => {
    const fields = stickerFields(6).map((setting, index) => ({
      ...setting,
      color: "#3b82f6",
      icon: "★",
      label: `Метка ${index}`,
    }));
    const values = Object.fromEntries(fields.map((field) => [field.fieldId, true]));
    const partialMetaTask: TaskDto = {
      ...task,
      dueDate: "2026-12-31",
      tags: [
        {
          id: "tag-1",
          workspaceId: "ws-1",
          name: "Urgent",
          color: null,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
        },
      ],
    };
    const html = renderBoard([makeGroup({ tasks: [partialMetaTask] })], {
      fieldSettings: fields,
      fieldValuesByTask: { [task.id]: values },
    });
    expect(html.match(/class="chip sticker-chip"/g)).toHaveLength(4);
    expect(html).toContain("Метка 0");
    expect(html).toContain("Метка 3");
    expect(html).toContain("+2");
    expect(html).toContain("Ещё стикеры: Метка 4");
  });

  it("renders inline column creation trigger only when column management is enabled", () => {
    const group = makeGroup({ tasks: [task] });
    const managerHtml = renderBoard([group], {
      canManageColumns: true,
      onCreateColumn: async () => {},
      onUpdateColumn: async () => {},
      onDeleteColumn: async () => {},
      onReorderColumns: async () => {},
    });
    expect(managerHtml).toContain('aria-label="Добавить колонку"');
    const readerHtml = renderBoard([group], { canManageColumns: false });
    expect(readerHtml).not.toContain('aria-label="Добавить колонку"');
  });

  it("renders the summary column menu when collapse/hide handlers are provided", () => {
    const html = renderBoard([makeGroup({ tasks: [task] })], {
      onSetGroupCollapsed: () => {},
      onHideGroup: () => {},
    });
    expect(html).toContain('aria-label="Действия с колонкой Готово"');
  });

  it("shows local sort and color menu without manage_board permission", () => {
    const html = renderBoard([makeGroup({ tasks: [task] })], {
      canManageColumns: false,
      columnPreferences: { sort: {}, colors: {} },
      onColumnPreferencesChange: () => {},
      onSetGroupColor: () => {},
    });
    expect(html).toContain('aria-label="Действия с колонкой Готово"');
    expect(html).not.toContain('aria-label="Добавить колонку"');
    expect(html).not.toContain("column-drag-handle");
  });

  it("omits done chip from column headers and enables summary column drag", () => {
    const doneGroup = makeGroup({
      id: "done",
      key: "name:done",
      title: "Выполнено",
      isDone: true,
      tasks: [task],
    });
    const html = renderBoard([doneGroup], {
      onMoveGroup: () => {},
      onReorderGroups: () => {},
    });
    expect(html).not.toContain('class="chip done"');
    expect(html).not.toContain(">готовая<");
    expect(html).toContain('aria-label="Перетащить колонку Выполнено"');
    expect(html).toContain('draggable="true"');

    const managedDoneHtml = renderBoard(
      [
        makeGroup({
          id: "col-done",
          key: "col-done",
          title: "Готово",
          isDone: true,
          tasks: [task],
        }),
      ],
      {
        canManageColumns: true,
        columns: [
          {
            id: "col-done",
            workspaceId: "ws-1",
            projectId: task.projectId,
            name: "Готово",
            color: null,
            position: 0,
            isDoneColumn: true,
            hidden: false,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
          },
        ],
        onCreateColumn: async () => {},
        onUpdateColumn: async () => {},
        onDeleteColumn: async () => {},
        onReorderColumns: async () => {},
      },
    );
    expect(managedDoneHtml).not.toContain('class="chip done"');
    expect(managedDoneHtml).not.toContain(">готовая<");
    expect(managedDoneHtml).toContain('aria-label="Перетащить колонку Готово"');
    expect(managedDoneHtml).toContain('draggable="true"');
  });

  it("offers creation only in the column header without a duplicate bottom trigger", () => {
    const group = makeGroup({ tasks: [task] });
    const html = renderBoard([group], {
      canCreateTasks: true,
      onCreateTask: async () => {},
    });
    expect(html).toContain('aria-label="Добавить задачу в начало колонки Готово"');
    expect(html.indexOf('aria-label="Добавить задачу в начало колонки Готово"')).toBeLessThan(
      html.indexOf("Скрытая задача"),
    );
    expect(html).not.toContain("Добавить задачу в колонку Готово");
    expect(html).not.toContain("+ Добавить задачу");
    const emptyHtml = renderBoard([makeGroup({ tasks: [] })], {
      canCreateTasks: true,
      onCreateTask: async () => {},
    });
    expect(emptyHtml).toContain('aria-label="Добавить задачу в начало колонки Готово"');
    expect(emptyHtml).not.toContain("Добавить задачу в колонку Готово");
    const reader = renderBoard([group, makeGroup({ id: "next", key: "next" })]);
    expect(reader).not.toContain("Добавить задачу в начало колонки");
    expect(reader).not.toContain("quick-move-trigger");
  });

  it("shows a task completion button only for editable active tasks with a done column", () => {
    const doneGroup = makeGroup({
      id: "col-done",
      key: "col-done",
      title: "Выполнено",
      isDone: true,
      tasks: [],
    });
    const activeTask: TaskDto = { ...task, id: "t-active", humanId: "P-10" };
    const completedTask: TaskDto = {
      ...task,
      id: "t-completed",
      humanId: "P-11",
      completedAt: "2026-12-02T10:00:00.000Z",
    };
    const html = renderBoard([makeGroup({ tasks: [activeTask, completedTask] }), doneGroup], {
      permissionsByProject: { [task.projectId]: makeBoardPermissions(true) },
      columnsByProject: {
        [task.projectId]: [{ id: "col-1" }, { id: "col-done" }],
      },
      onCompleteTask: async () => {},
    });
    expect(html).toContain('aria-label="Выполнить задачу P-10"');
    expect(html.indexOf('aria-label="Выполнить задачу P-10"')).toBeLessThan(
      html.indexOf('class="card-title"'),
    );
    expect(html.indexOf('class="card-title"')).toBeLessThan(html.indexOf("quick-move-trigger"));
    expect(html).not.toContain('aria-label="Выполнить задачу P-11"');

    const readerHtml = renderBoard([makeGroup({ tasks: [activeTask] }), doneGroup], {
      permissionsByProject: { [task.projectId]: makeBoardPermissions(false) },
      columnsByProject: {
        [task.projectId]: [{ id: "col-1" }, { id: "col-done" }],
      },
      onCompleteTask: async () => {},
    });
    expect(readerHtml).not.toContain('aria-label="Выполнить задачу P-10"');
  });

  it("sorts tasks in a column by configured project order and applies color overrides", () => {
    const first: TaskDto = { ...task, id: "t-a", projectId: "p-1", title: "Задача A" };
    const second: TaskDto = { ...task, id: "t-b", projectId: "p-2", title: "Задача B" };
    const preferences: ColumnPreferences = {
      sort: {
        "col-1": { mode: "project", projectOrder: ["p-2", "p-1"] },
      },
      colors: { "col-1": "#30a46c" },
    };
    const html = renderBoard([makeGroup({ tasks: [first, second] })], {
      columnPreferences: preferences,
    });
    expect(html.indexOf("Задача B")).toBeLessThan(html.indexOf("Задача A"));
    expect(html).toContain("#30a46c");
  });

  it("uses the server color for project columns despite stale local preferences", () => {
    const column: ColumnDto = {
      id: "col-1",
      workspaceId: "ws-1",
      projectId: task.projectId,
      name: "Колонка",
      color: "#3e63dd",
      position: 0,
      isDoneColumn: false,
      hidden: false,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
    const html = renderBoard([makeGroup({ id: column.id, key: column.id })], {
      columnColorSource: "server",
      columns: [column],
      columnPreferences: { sort: {}, colors: { "col-1": "#30a46c" } },
    });
    expect(html).toContain("--column-tint:#3e63dd");
    expect(html).not.toContain("#30a46c");
  });

  it("retains the local color on a collapsed summary column", () => {
    const html = renderBoard([makeGroup({ id: "col-1", key: "col-1", hidden: true })], {
      columnColorSource: "local",
      columnPreferences: { sort: {}, colors: { "col-1": "#30a46c" } },
    });
    expect(html).toContain("column-collapsed");
    expect(html).toContain("--column-tint:#30a46c");
  });

  it("applies default column color only when column has no own color", () => {
    const withoutColor = renderBoard([makeGroup({ id: "col-1", key: "col-1", color: null })], {
      columnColorSource: "local",
      defaultColumnColor: "#8b5cf6",
    });
    expect(withoutColor).toContain("--column-tint:#8b5cf6");

    const withOwnColor = renderBoard([makeGroup({ id: "col-1", key: "col-1", color: "#3e63dd" })], {
      columnColorSource: "local",
      defaultColumnColor: "#8b5cf6",
    });
    expect(withOwnColor).toContain("--column-tint:#3e63dd");
    expect(withOwnColor).not.toContain("--column-tint:#8b5cf6");
  });

  it("falls back to defaults for invalid server colors", () => {
    const html = renderBoard(
      [makeGroup({ color: "invalid-color", tasks: [{ ...task, color: "#12345" }] })],
      {
        columnColorSource: "server",
        defaultColumnColor: "#30a46c",
        defaultCardColor: "#3e63dd",
      },
    );
    expect(html).toContain("--column-tint:#30a46c");
    expect(html).toContain("--card-tint:#3e63dd");
    expect(html).not.toContain("invalid-color");
  });

  it("applies task color over default card color and renders card action menu trigger", () => {
    const groupWithDefault = makeGroup({
      tasks: [{ ...task, color: null }],
    });
    const defaultHtml = renderBoard([groupWithDefault], {
      defaultCardColor: "#f76b15",
      permissionsByProject: { [task.projectId]: makeBoardPermissions(true) },
      onSetTaskColor: () => {},
    });
    expect(defaultHtml).toContain("--card-tint:#f76b15");
    expect(defaultHtml).toContain('data-task-color="default"');
    expect(defaultHtml).toContain(`aria-label="Действия с задачей ${task.humanId}"`);

    const groupWithCustom = makeGroup({
      tasks: [{ ...task, color: "#30a46c" }],
    });
    const customHtml = renderBoard([groupWithCustom], {
      defaultCardColor: "#f76b15",
      permissionsByProject: { [task.projectId]: makeBoardPermissions(true) },
      onSetTaskColor: () => {},
    });
    expect(customHtml).toContain("--card-tint:#30a46c");
    expect(customHtml).toContain('data-task-color="custom"');
    expect(customHtml).not.toContain("--card-tint:#f76b15");
  });

  it("renders nested subtasks inside parent, counts top-level tasks, and shows progress", () => {
    const parent: TaskDto = { ...task, id: "p-1", humanId: "P-1", title: "Родитель" };
    const sub1: TaskDto = {
      ...task,
      id: "s-1",
      humanId: "P-2",
      title: "Подзадача 1",
      parentId: "p-1",
    };
    const subDone: TaskDto = {
      ...task,
      id: "s-2",
      humanId: "P-3",
      title: "Подзадача 2",
      parentId: "p-1",
      columnId: "col-done",
      status: "col-done",
      completedAt: "2026-12-03T10:00:00.000Z",
    };
    const orphan: TaskDto = {
      ...task,
      id: "s-orphan",
      humanId: "P-4",
      title: "Сиротская подзадача",
      parentId: "missing-parent",
    };
    const html = renderBoard([
      makeGroup({ id: "col-1", key: "col-1", title: "В работе", tasks: [parent, sub1, orphan] }),
      makeGroup({
        id: "col-done",
        key: "col-done",
        title: "Готово",
        isDone: true,
        tasks: [subDone],
      }),
    ]);

    expect(html).toContain('aria-label="Подзадачи P-1: 1 из 2"');
    expect(html).toContain(">1/2<");
    expect(html).toContain("Сиротская подзадача");
    expect(html).toContain('<span class="count">2</span>');
    expect(html).toContain('<span class="count">0</span>');
  });

  it("renders pin marker and sorts pinned tasks above unpinned in column", () => {
    const regular: TaskDto = {
      ...task,
      id: "t-reg",
      humanId: "P-1",
      title: "Обычная",
      pinned: false,
    };
    const pinned: TaskDto = {
      ...task,
      id: "t-pin",
      humanId: "P-2",
      title: "Закреплённая",
      pinned: true,
    };
    const html = renderBoard([makeGroup({ tasks: [regular, pinned] })]);
    expect(html).toContain('data-task-pinned="true"');
    expect(html).toContain('aria-label="Закреплено в колонке"');
    expect(html.indexOf("Закреплённая")).toBeLessThan(html.indexOf("Обычная"));
  });

  it("ignores stale task color responses after switching or closing the picker", async () => {
    let activeSession = 1;
    let mounted = true;
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const onSettled = vi.fn();

    let resolveFirst!: (value: string | void) => void;
    const firstPromise = new Promise<string | void>((resolve) => {
      resolveFirst = resolve;
    });
    const staleSuccess = executeTaskColorRequest(task, "#30a46c", () => firstPromise, {
      isActive: () => activeSession === 1,
      isMounted: () => mounted,
      onError,
      onSuccess,
      onSettled,
    });
    activeSession = 2;
    resolveFirst(undefined);
    await staleSuccess;
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(1);

    let rejectSecond!: (reason?: unknown) => void;
    const secondPromise = new Promise<string | void>((_, reject) => {
      rejectSecond = reject;
    });
    const staleError = executeTaskColorRequest(task, "#e5484d", () => secondPromise, {
      isActive: () => activeSession === 2,
      isMounted: () => mounted,
      onError,
      onSuccess,
      onSettled,
    });
    activeSession = 3;
    rejectSecond(new Error("boom"));
    await staleError;
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(2);

    const activeError = executeTaskColorRequest(task, null, () => "Ошибка сохранения", {
      isActive: () => activeSession === 3,
      isMounted: () => mounted,
      onError,
      onSuccess,
      onSettled,
    });
    await activeError;
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith("Ошибка сохранения");
    expect(onSettled).toHaveBeenCalledTimes(3);

    mounted = false;
    const unmountedDone = executeTaskColorRequest(task, "#3e63dd", () => undefined, {
      isActive: () => false,
      isMounted: () => mounted,
      onError,
      onSuccess,
      onSettled,
    });
    await unmountedDone;
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(3);
  });
});

describe("composer navigation", () => {
  it("keeps a draft when switching columns is cancelled", () => {
    const confirmDiscard = vi.fn(() => false);
    expect(canSwitchComposer("first", "second", "Черновик", confirmDiscard)).toBe(false);
    expect(confirmDiscard).toHaveBeenCalledOnce();
  });

  it("does not ask when returning to the same draft or leaving an empty one", () => {
    const confirmDiscard = vi.fn(() => false);
    expect(canSwitchComposer("first", "first", "Черновик", confirmDiscard)).toBe(true);
    expect(canSwitchComposer("first", "second", "  ", confirmDiscard)).toBe(true);
    expect(confirmDiscard).not.toHaveBeenCalled();
  });

  it("treats unsaved new column name as dirty when column management is enabled", () => {
    expect(isBoardComposerDirty("", false, "")).toBe(false);
    expect(isBoardComposerDirty("   ", true, "   ")).toBe(false);
    expect(isBoardComposerDirty("Задача", false, "")).toBe(true);
    expect(isBoardComposerDirty("", true, "Новая колонка")).toBe(true);
    expect(isBoardComposerDirty("", false, "Новая колонка")).toBe(false);
    expect(isBoardComposerDirty("", true, "Новая колонка", false)).toBe(false);
    expect(isBoardComposerDirty("Задача", true, "Новая колонка", false)).toBe(true);
  });
});

describe("NewTaskModal", () => {
  it("renders initial draft title, column selection, and sticky modal actions", () => {
    const html = renderToStaticMarkup(
      createElement(NewTaskModal, {
        projectId: task.projectId,
        columns: [
          {
            id: "col-1",
            workspaceId: "ws-1",
            projectId: task.projectId,
            name: "Готово",
            color: null,
            position: 0,
            isDoneColumn: false,
            hidden: false,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
          },
          {
            id: "col-2",
            workspaceId: "ws-1",
            projectId: task.projectId,
            name: "В работе",
            color: null,
            position: 1,
            isDoneColumn: false,
            hidden: false,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
          },
        ],
        initialTitle: "Черновик из колонки",
        initialColumnId: "col-2",
        onClose: () => {},
        onCreated: () => {},
      }),
    );
    expect(html).toContain('value="Черновик из колонки"');
    expect(html).toContain('value="col-2" selected=""');
    expect(html).toContain("modal-actions");
    expect(html).toContain("Создать задачу");
    expect(html).toContain("Отмена");
  });

  it("restores a saved draft only when user, access, group and project stay valid", () => {
    const draft: ComposerDraftSnapshot = {
      userId: "u-1",
      key: "col-1",
      grouping: "status",
      title: "Saved draft",
      projectId: "proj-1",
    };
    expect(
      resolveRestorableComposerDraft({
        draft,
        userId: "u-1",
        groupBy: "status",
        canCreateTasks: true,
        availableGroupKeys: ["col-1"],
        availableProjectIds: ["proj-1"],
      }),
    ).toEqual(draft);
    expect(
      resolveRestorableComposerDraft({
        draft,
        userId: "u-2",
        groupBy: "status",
        canCreateTasks: true,
        availableGroupKeys: ["col-1"],
      }),
    ).toBeNull();
    expect(
      resolveRestorableComposerDraft({
        draft,
        userId: "u-1",
        groupBy: "status",
        canCreateTasks: false,
        availableGroupKeys: ["col-1"],
      }),
    ).toBeNull();
    expect(
      resolveRestorableComposerDraft({
        draft,
        userId: "u-1",
        groupBy: "status",
        canCreateTasks: true,
        availableGroupKeys: ["col-2"],
      }),
    ).toBeNull();
    expect(
      resolveRestorableComposerDraft({
        draft,
        userId: "u-1",
        groupBy: "status",
        canCreateTasks: true,
        availableGroupKeys: ["col-1"],
        availableProjectIds: ["proj-2"],
      }),
    ).toBeNull();
  });

  it("renders initial priority from initialPayload", () => {
    const html = renderToStaticMarkup(
      createElement(NewTaskModal, {
        projectId: task.projectId,
        columns: [],
        initialTitle: "Срочный баг",
        initialPayload: { title: "Срочный баг", priority: "high" },
        onClose: () => {},
        onCreated: () => {},
      }),
    );
    expect(html).toContain('value="high" selected=""');
  });

  it("matches created tasks against expanded composer group across groupings", () => {
    expect(
      matchesExpandedComposerGroup(
        { ...task, columnId: "col-2" },
        { title: "T", columnId: "col-2" },
        { projectId: task.projectId, key: "col-2", grouping: "status", columnId: "col-2" },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        { ...task, columnId: "col-1" },
        { title: "T", columnId: "col-1" },
        { projectId: task.projectId, key: "col-2", grouping: "status", columnId: "col-2" },
      ),
    ).toBe(false);
    expect(
      matchesExpandedComposerGroup(
        { ...task, priority: "high" },
        { title: "T", priority: "high" },
        {
          projectId: task.projectId,
          key: "high",
          grouping: "priority",
          initialPayload: { title: "T", priority: "high" },
        },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        { ...task, priority: "low" },
        { title: "T", priority: "low" },
        {
          projectId: task.projectId,
          key: "high",
          grouping: "priority",
          initialPayload: { title: "T", priority: "high" },
        },
      ),
    ).toBe(false);
    expect(
      matchesExpandedComposerGroup(
        { ...task, assignees: ["u-2"] },
        { title: "T", assigneeIds: ["u-2"] },
        { projectId: task.projectId, key: "u-2", grouping: "assignee" },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        { ...task, assignees: [] },
        { title: "T", assigneeIds: [] },
        { projectId: task.projectId, key: "none", grouping: "assignee" },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        { ...task, responsible: "u-3" },
        { title: "T", responsibleUserId: "u-3" },
        { projectId: task.projectId, key: "u-3", grouping: "responsible" },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        { ...task, tagIds: ["tag-1"] },
        { title: "T", tagIds: ["tag-1"] },
        { projectId: task.projectId, key: "tag-1", grouping: "tag" },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        task,
        { title: "T", fieldValues: { f1: true, f2: true } },
        {
          projectId: task.projectId,
          key: "value:true",
          grouping: "field:f1",
          initialPayload: { title: "T", fieldValues: { f1: true } },
        },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        task,
        { title: "T", fieldValues: { f2: true } },
        {
          projectId: task.projectId,
          key: "value:true",
          grouping: "field:f1",
          initialPayload: { title: "T", fieldValues: { f1: true } },
        },
      ),
    ).toBe(false);
    expect(
      matchesExpandedComposerGroup(
        task,
        { title: "T", fieldValues: { f1: ["opt-1", "opt-2"] } },
        {
          projectId: task.projectId,
          key: "value:opt-1",
          grouping: "field:f1",
          initialPayload: { title: "T", fieldValues: { f1: ["opt-1"] } },
        },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        task,
        { title: "T" },
        { projectId: task.projectId, key: "none", grouping: "field:f1" },
      ),
    ).toBe(true);
    expect(
      matchesExpandedComposerGroup(
        { ...task, projectId: "other-project" },
        { title: "T", priority: "high" },
        {
          projectId: task.projectId,
          key: "high",
          grouping: "priority",
          initialPayload: { title: "T", priority: "high" },
        },
      ),
    ).toBe(false);
  });
});

describe("BoardView cover banner", () => {
  it("renders cover image banner when coverUrl is present and omits it otherwise", () => {
    const plainHtml = renderBoard([makeGroup({ tasks: [task] })]);
    expect(plainHtml).not.toContain("card-cover");

    const covered: TaskDto = {
      ...task,
      id: "t-cover",
      humanId: "P-99",
      coverVersion: "chk-1",
      coverUrl: "/api/tasks/t-cover/cover?v=chk-1",
    };
    const coveredHtml = renderBoard([makeGroup({ tasks: [covered] })]);
    expect(coveredHtml).toContain('class="card-cover"');
    expect(coveredHtml).toContain('src="/api/tasks/t-cover/cover?v=chk-1"');
  });
});

describe("BoardView mirror badge", () => {
  it("renders a mirror badge for mirrored tasks and omits it for regular tasks", () => {
    const plainHtml = renderBoard([makeGroup({ tasks: [task] })]);
    expect(plainHtml).not.toContain("card-mirror-badge");

    const mirrored: TaskDto = {
      ...task,
      id: "t-mirror",
      humanId: "P-MIRROR",
      mirrorOfTaskId: "t-root",
    };
    const mirroredHtml = renderBoard([makeGroup({ tasks: [mirrored] })]);
    expect(mirroredHtml).toContain("card-mirror-badge");
    expect(mirroredHtml).toContain('data-card-mirror-root="t-root"');
    expect(mirroredHtml).toContain('aria-label="Зеркало задачи P-MIRROR: открыть оригинал"');
  });
});

describe("BoardView surface tones", () => {
  it("applies surface attributes without leaking tokens into tint or background css", () => {
    const html = renderBoard(
      [
        makeGroup({
          id: "col-1",
          key: "col-1",
          color: null,
          tasks: [{ ...task, color: null }],
        }),
      ],
      {
        defaultColumnColor: "surface-dark",
        defaultCardColor: "surface-light",
      },
    );
    expect(html).toContain('data-column-surface="dark"');
    expect(html).toContain('data-surface-dot="dark"');
    expect(html).toContain('data-card-surface="light"');
    expect(html).toContain('data-task-color="default"');
    expect(html).not.toContain("--column-tint");
    expect(html).not.toContain("--card-tint");
    expect(html).not.toContain("background:surface-");
  });

  it("combines default surface with hex tint and respects individual overrides", () => {
    const combinedHtml = renderBoard(
      [
        makeGroup({
          id: "col-1",
          key: "col-1",
          color: "#3e63dd",
          tasks: [{ ...task, color: "#30a46c" }],
        }),
      ],
      {
        defaultColumnColor: "surface-dark",
        defaultCardColor: "surface-light",
      },
    );
    expect(combinedHtml).toContain('data-column-surface="dark"');
    expect(combinedHtml).toContain("--column-tint:#3e63dd");
    expect(combinedHtml).toContain('data-card-surface="light"');
    expect(combinedHtml).toContain("--card-tint:#30a46c");
    expect(combinedHtml).toContain('data-task-color="custom"');

    const overrideHtml = renderBoard(
      [
        makeGroup({
          id: "col-1",
          key: "col-1",
          color: "surface-light",
          tasks: [{ ...task, color: "surface-dark" }],
        }),
      ],
      {
        defaultColumnColor: "#f76b15",
        defaultCardColor: "surface-light",
      },
    );
    expect(overrideHtml).toContain('data-column-surface="light"');
    expect(overrideHtml).toContain('data-card-surface="dark"');
    expect(overrideHtml).toContain('data-task-color="custom"');
    expect(overrideHtml).not.toContain("--column-tint");
    expect(overrideHtml).not.toContain("--card-tint");
  });

  it("keeps surface token on collapsed summary column without tint", () => {
    const html = renderBoard([makeGroup({ id: "col-1", key: "col-1", hidden: true })], {
      columnColorSource: "local",
      columnPreferences: { sort: {}, colors: { "col-1": "surface-light" } },
    });
    expect(html).toContain("column-collapsed");
    expect(html).toContain('data-column-surface="light"');
    expect(html).toContain('data-surface-dot="light"');
    expect(html).not.toContain("--column-tint");
  });
});

describe("BoardView done archive", () => {
  const doneGroup = (): BoardGroupDto =>
    makeGroup({
      id: "col-done",
      key: "col-done",
      title: "Готово",
      isDone: true,
      tasks: [
        {
          ...task,
          id: "t-root",
          humanId: "P-1",
          title: "Выполненная root",
          columnId: "col-done",
          completedAt: "2026-12-30T10:00:00.000Z",
        },
        {
          ...task,
          id: "t-child",
          humanId: "P-2",
          title: "Подзадача",
          parentId: "t-root",
          columnId: "col-done",
          completedAt: "2026-12-30T10:00:00.000Z",
        },
      ],
    });

  it("offers hiding only active root done tasks to editors", () => {
    const html = renderBoard([doneGroup()], {
      permissionsByProject: { [task.projectId]: makeBoardPermissions(true) },
      onArchiveDoneTasks: () => ({
        archivedIds: [],
        archivedCount: 0,
        archivedAt: null,
        failures: [],
      }),
      loadArchivedTasks: async () => ({ tasks: [], total: 0 }),
    });
    expect(html).toContain("Скрыть выполненные в архив (1)");
    expect(html).not.toContain("Скрыть выполненные в архив (2)");
    expect(html).toContain('aria-label="Архив колонки Готово"');
  });

  it("counts archive roots and availability from unfiltered column tasks", () => {
    const editableHiddenRoot: TaskDto = {
      ...task,
      id: "t-hidden-editable",
      humanId: "P-10",
      title: "Скрытая выполненная root",
      columnId: "col-done",
    };
    const editableHiddenChild: TaskDto = {
      ...task,
      id: "t-hidden-child",
      humanId: "P-11",
      title: "Скрытая подзадача",
      parentId: editableHiddenRoot.id,
      columnId: "col-done",
    };
    const readOnlyVisibleRoot: TaskDto = {
      ...task,
      id: "t-visible-readonly",
      projectId: "p-2",
      humanId: "P-12",
      title: "Видимая readonly",
      columnId: "col-done",
    };
    const filteredGroup = makeGroup({
      id: "col-done",
      key: "col-done",
      title: "Готово",
      isDone: true,
      tasks: [readOnlyVisibleRoot],
    });
    const unfilteredGroup = makeGroup({
      id: "col-done",
      key: "col-done",
      title: "Готово",
      isDone: true,
      tasks: [editableHiddenRoot, editableHiddenChild, readOnlyVisibleRoot],
    });
    const html = renderBoard([filteredGroup], {
      unfilteredGroups: [unfilteredGroup],
      permissionsByProject: {
        [task.projectId]: makeBoardPermissions(true),
        [readOnlyVisibleRoot.projectId]: {
          ...makeBoardPermissions(false),
          projectId: readOnlyVisibleRoot.projectId,
        },
      },
      onArchiveDoneTasks: () => ({
        archivedIds: [],
        archivedCount: 0,
        archivedAt: null,
        failures: [],
      }),
      loadArchivedTasks: async () => ({ tasks: [], total: 0 }),
    });
    expect(html).toContain("Скрыть выполненные в архив (2)");
    expect(html).not.toContain("Скрыть выполненные в архив (3)");
  });

  it("hides archive mutation for read-only users and when archive is disabled", () => {
    const readOnlyHtml = renderBoard([doneGroup()], {
      permissionsByProject: { [task.projectId]: makeBoardPermissions(false) },
      onArchiveDoneTasks: () => ({
        archivedIds: [],
        archivedCount: 0,
        archivedAt: null,
        failures: [],
      }),
      loadArchivedTasks: async () => ({ tasks: [], total: 0 }),
    });
    expect(readOnlyHtml).not.toContain("Скрыть выполненные в архив");

    const disabledHtml = renderBoard([doneGroup()], {
      permissionsByProject: { [task.projectId]: makeBoardPermissions(true) },
      archiveEnabled: false,
      onArchiveDoneTasks: () => ({
        archivedIds: [],
        archivedCount: 0,
        archivedAt: null,
        failures: [],
      }),
      loadArchivedTasks: async () => ({ tasks: [], total: 0 }),
    });
    expect(disabledHtml).not.toContain("Скрыть выполненные в архив");
    expect(disabledHtml).not.toContain('aria-label="Архив колонки Готово"');
  });

  it("renders the persistent Archive (N) toggle for read-only and editor users", () => {
    const baseProps = {
      columnKey: "col-done",
      columnTitle: "Готово",
      activeRootCount: 1,
      loadArchive: async () => ({ tasks: [], total: 3 }),
      onOpenTask: () => {},
      onRestore: () => {},
    };
    const editorHtml = renderToStaticMarkup(
      createElement(ArchiveSection, {
        ...baseProps,
        canHide: true,
        initialCount: 3,
        onHideCompleted: () => ({
          archivedIds: [],
          archivedCount: 0,
          archivedAt: null,
          failures: [],
        }),
        canRestore: () => true,
      }),
    );
    expect(editorHtml).toContain("Архив (3)");
    expect(editorHtml).toContain("Скрыть выполненные в архив (1)");
    expect(editorHtml).toContain('aria-expanded="false"');

    const readOnlyHtml = renderToStaticMarkup(
      createElement(ArchiveSection, {
        ...baseProps,
        canHide: false,
        initialCount: 2,
        canRestore: () => false,
      }),
    );
    expect(readOnlyHtml).toContain("Архив (2)");
    expect(readOnlyHtml).not.toContain("Скрыть выполненные в архив");
  });
});
