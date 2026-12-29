import {
  makeProjectPermissionFlags,
  type BoardDto,
  type ColumnDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import { App } from "./App";
import { BoardView } from "./components/BoardView";
import { ColumnsManagerMenu } from "./components/ColumnsManagerMenu";
import { makeGroup, task } from "./components/board-fixtures";
import { PopoverMenu } from "./components/PopoverMenu";
import { NewTaskModal } from "./components/NewTaskModal";
import {
  SummaryBoardWorkspace,
  SummarySettings,
  useSummaryScope,
} from "./components/SummaryBoardWorkspace";
import { ProjectWorkspace } from "./components/ProjectWorkspace";
import { TaskPanel } from "./components/TaskPanel";
import type { ColumnPreferences } from "./lib/column-preferences";
import { summaryBoardProjectOptions } from "./lib/summary-board";
import { SyncClient } from "./sync/client";
import "./styles.css";

const host = document.getElementById("root")!;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const settle = async () => {
  await frame();
  await frame();
};
const assert = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message);
};
const find = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(selector);
  return element;
};

const SIDEBAR_TOOL_LABELS = [
  "Сводная",
  "Мои задачи",
  "Заметки",
  "Места",
  "Календарь",
  "Участники и приглашения",
] as const;

const assertSidebarOrder = () => {
  const sidebar = find(".sidebar");
  const toolLabels = Array.from(
    sidebar.querySelectorAll<HTMLButtonElement>('nav[aria-label="Навигация"] .sidebar-item'),
  ).map((button) => button.getAttribute("aria-label"));
  assert(
    JSON.stringify(toolLabels) === JSON.stringify(SIDEBAR_TOOL_LABELS),
    `sidebar tool order: ${toolLabels.join(", ")}`,
  );
  const nav = find(".sidebar-tools");
  const workspacesSection = find(".sidebar-workspaces");
  const projectsSection = find(".sidebar-projects");
  assert(
    Boolean(nav.compareDocumentPosition(workspacesSection) & Node.DOCUMENT_POSITION_FOLLOWING),
    "workspaces section not after tools",
  );
  assert(
    Boolean(
      workspacesSection.compareDocumentPosition(projectsSection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
    "projects section not after workspaces",
  );
  const headings = Array.from(
    sidebar.querySelectorAll<HTMLElement>(".sidebar-section > .section-head h2"),
  ).map((heading) => heading.textContent?.trim());
  assert(
    headings[0] === "Пространства" && headings[1] === "Проекты",
    `sidebar section order: ${headings.join(", ")}`,
  );
  assert(!projectsSection.querySelector('[aria-label="Сводная"]'), "summary left in projects");
  assert(
    !sidebar.textContent?.includes("Личное пространство не поддерживает"),
    "personal workspace explanation kept",
  );
  for (const label of SIDEBAR_TOOL_LABELS) {
    const item = sidebar.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    assert(Boolean(item), `missing sidebar item ${label}`);
  }
  return sidebar;
};

const goBack = async () => {
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("Back timeout")), 2000);
    window.addEventListener(
      "popstate",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    history.back();
  });
  await settle();
};

const setInput = (input: HTMLElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const setSelect = (select: HTMLSelectElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
};

const viewportBottom = () =>
  window.visualViewport
    ? window.visualViewport.offsetTop + window.visualViewport.height
    : window.innerHeight;

const withKeyboardViewport = async (
  runWithViewport: (viewport: EventTarget & { height: number; offsetTop: number }) => Promise<void>,
) => {
  const descriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
  const mockViewport = Object.assign(new EventTarget(), {
    height: Math.max(300, innerHeight - 300),
    offsetTop: 0,
    scale: 1,
  });
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: mockViewport,
  });
  try {
    await runWithViewport(mockViewport);
  } finally {
    if (descriptor) {
      Object.defineProperty(window, "visualViewport", descriptor);
    } else {
      delete (window as { visualViewport?: unknown }).visualViewport;
    }
  }
};

const withScrollableBackground = async (
  runCheck: (spacer: HTMLElement, scrollBefore: number) => Promise<void>,
) => {
  const prevScrollY = window.scrollY;
  const spacer = document.createElement("div");
  spacer.style.cssText = "height: 2000px; width: 1px; pointer-events: none;";
  document.body.append(spacer);
  window.scrollTo(0, 200);
  await settle();
  const scrollBefore = document.scrollingElement?.scrollTop ?? window.scrollY;
  try {
    await runCheck(spacer, scrollBefore);
  } finally {
    spacer.remove();
    window.scrollTo(0, prevScrollY);
    await settle();
  }
};

const assertBackgroundScrollLocked = (
  overlaySelector: string,
  spacer: HTMLElement,
  scrollBefore: number,
) => {
  assert(document.body.style.overflow === "hidden", "background body scroll not locked");
  assert(
    document.documentElement.style.overflow === "hidden",
    "background documentElement scroll not locked",
  );
  const overlay = find(overlaySelector);
  for (const target of [overlay, spacer]) {
    const label = target.className || target.tagName;
    const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 240 });
    target.dispatchEvent(wheel);
    assert(wheel.defaultPrevented, `wheel event not prevented on ${label}`);
    const touchMove = new Event("touchmove", { bubbles: true, cancelable: true });
    target.dispatchEvent(touchMove);
    assert(touchMove.defaultPrevented, `touchmove event not prevented on ${label}`);
  }
  const scrollAfter = document.scrollingElement?.scrollTop ?? window.scrollY;
  assert(
    scrollAfter === scrollBefore && window.scrollY === scrollBefore,
    `background scroll position changed: ${scrollBefore} -> ${scrollAfter}`,
  );
};

function SummaryStickerFixture({
  workspace,
  workspaces: fixtureWorkspaces,
  columnsSlot,
  onOpenTask,
  onSettings = () => {},
  refreshToken = 0,
  showTask = false,
}: {
  workspace: WorkspaceDto;
  workspaces?: readonly WorkspaceDto[];
  columnsSlot: HTMLElement | null;
  onOpenTask: (taskId: string) => void;
  onSettings?: () => void;
  refreshToken?: number;
  showTask?: boolean;
}) {
  const [taskId, setTaskId] = useState<string | null>(null);
  const taskOpened = useRef(false);
  const scopeWorkspaces = fixtureWorkspaces ?? [workspace];
  const scope = useSummaryScope(
    "u",
    workspace.id,
    scopeWorkspaces,
    refreshToken,
    true,
    true,
    () => true,
  );
  return (
    <>
      <SummaryBoardWorkspace
        scope={scope}
        columnsSlot={columnsSlot}
        onSettings={onSettings}
        workspace={workspace}
        workspaces={scopeWorkspaces}
        userId="u"
        refreshToken={refreshToken}
        onOpenTask={(id) => {
          onOpenTask(id);
          if (showTask && !taskOpened.current) {
            taskOpened.current = true;
            setTaskId(id);
          }
        }}
        onCreateProject={async () => {}}
      />
      {taskId ? (
        <TaskPanel
          taskId={taskId}
          userId="u"
          onClose={() => setTaskId(null)}
          onChanged={() => {}}
          onOpenTask={setTaskId}
        />
      ) : null}
    </>
  );
}

function ScopeFixture({
  workspaces,
  workspaceId = "ws",
  loaded,
  userId = "u",
  refreshToken = 0,
  enabled = true,
}: {
  workspaces: WorkspaceDto[];
  workspaceId?: string | null;
  loaded: boolean;
  userId?: string;
  refreshToken?: number;
  enabled?: boolean;
}) {
  const scope = useSummaryScope(
    userId,
    workspaceId,
    workspaces,
    refreshToken,
    enabled,
    loaded,
    () => true,
  );
  return (
    <>
      <output id="scope-result" data-loaded={String(scope.catalogLoaded)}>
        {JSON.stringify(scope.selection)}
      </output>
      <SummarySettings scope={scope} onClose={() => {}} />
    </>
  );
}

async function run() {
  // Keep the app's navigation and preferences inside this test frame.
  for (const key of ["localStorage", "sessionStorage"]) {
    const values = new Map<string, string>();
    Object.defineProperty(window, key, {
      value: {
        getItem: (name: string) => values.get(name) ?? null,
        setItem: (name: string, value: string) => values.set(name, value),
        removeItem: (name: string) => values.delete(name),
      },
    });
  }
  const root = createRoot(host);
  const projects = Array.from({ length: 10 }, (_, index): ProjectDto => ({
    id: String(index),
    name: `Project with a long title ${index}`,
    prefix: `P${index}`,
    workspaceId: "ws",
    archivedAt: null,
    background: null,
    color: null,
    icon: null,
    description: null,
    boardSettings: { defaultGroupField: "status", doneColumnId: null },
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }));
  const flags = makeProjectPermissionFlags(["view_project", "edit_tasks", "manage_board"]);
  const permissions: ProjectPermissionsDto = {
    userId: "u",
    workspaceId: "ws",
    projectId: task.projectId,
    workspaceRole: "member",
    workspaceAdmin: false,
    ownOnly: false,
    projectFlags: flags,
    taskFlags: { assigned: flags, unassigned: flags },
    roles: [],
  };
  const readerFlags = makeProjectPermissionFlags(["view_project"]);
  const readOnly: ProjectPermissionsDto = {
    ...permissions,
    projectFlags: readerFlags,
    taskFlags: { assigned: readerFlags, unassigned: readerFlags },
  };
  const mobile = innerWidth <= 900;
  const project = projects[9]!;
  const fields: ProjectFieldSettingDto[] = Array.from({ length: 6 }, (_, index) => {
    const id = `field-${index}`;
    return {
      projectId: project.id,
      workspaceId: "ws",
      fieldId: id,
      field: {
        id,
        workspaceId: "ws",
        name: `Sticker ${index}`,
        type: "checkbox",
        options: [],
        createdBy: "u",
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        archivedAt: null,
      },
      position: index,
      visible: true,
      label: null,
      color: null,
      icon: null,
      required: false,
      showOnCard: true,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  });
  const workspaces = ["ws", "other"].map((id): WorkspaceDto => ({
    id,
    name: id,
    kind: "team",
    role: "member",
    ownerId: "owner",
    createdAt: task.createdAt,
    color: null,
    icon: null,
    background: null,
  }));
  const columns = Array.from({ length: 5 }, (_, position): ColumnDto => ({
    id: `col-${position + 1}`,
    name: `Column ${position + 1}`,
    workspaceId: project.workspaceId,
    projectId: project.id,
    position,
    color: null,
    isDoneColumn: false,
    hidden: false,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }));
  const projectBoard: BoardDto = {
    projectId: project.id,
    boardSettings: project.boardSettings,
    groupBy: "status",
    columns: columns.map(({ id, name, position }) =>
      makeGroup({
        id,
        key: id,
        title: name,
        position,
        tasks:
          position === 0
            ? [
                { ...task, id: `task-${id}`, projectId: project.id, columnId: id, status: id },
                {
                  ...task,
                  id: `task-${id}-plain`,
                  humanId: "P-2",
                  title: "Task without fields and a long title that wraps across lines",
                  projectId: project.id,
                  columnId: id,
                  status: id,
                  position: 1,
                },
              ]
            : [{ ...task, id: `task-${id}`, projectId: project.id, columnId: id, status: id }],
      }),
    ),
  };
  const editor = { ...permissions, projectId: project.id };
  const summary: WorkspaceSummaryBoardDto = {
    workspaceId: project.workspaceId,
    columns: projectBoard.columns,
    projects: [{ ...project, columns, permissions: editor }],
    tags: [],
    fieldSettingsByProject: { [project.id]: fields },
    fieldValuesByTask: {
      "task-col-1": Object.fromEntries(fields.map((field) => [field.fieldId, true])),
    },
  };
  const originalFetch = window.fetch;
  const confirm = window.confirm;
  const openDocument = SyncClient.prototype.openDocument;
  SyncClient.prototype.openDocument = async () => {
    throw new Error("Sync disabled in board fixture");
  };
  window.fetch = async (url) => {
    const path = String(url).split("?")[0];
    const user = {
      id: "u",
      email: "u@example.test",
      displayName: "User",
      createdAt: task.createdAt,
    };
    if (path === "/api/auth/me") return Response.json({ user });
    if (path === "/api/workspaces") return Response.json({ workspaces });
    if (path === "/api/workspaces/ws/projects") return Response.json({ projects });
    if (path === "/api/workspaces/other/projects") return Response.json({ projects: [] });
    if (path === "/api/workspaces/ws/summary-board") return Response.json({ board: summary });
    if (path === "/api/projects/9/permissions") return Response.json({ permissions: editor });
    if (path === "/api/projects/9/columns") return Response.json({ columns });
    if (path === "/api/projects/9/fields") return Response.json({ fields });
    if (path === "/api/task-fields/batch") {
      return Response.json({ fieldValuesByTask: summary.fieldValuesByTask });
    }
    if (path === "/api/projects/9/board") return Response.json({ board: projectBoard });
    return new Response(null, { status: 503 });
  };
  const summaryTab = ".mobile-workspace-tab:first-child";
  const projectTab = ".mobile-workspace-tab:last-child";
  try {
    root.render(<App />);
    for (const isSummary of [true, false]) {
      const selector = isSummary ? ".summary-board-workspace" : "#workspace-tabpanel";
      for (let i = 0; i < 60 && !document.querySelector(`${selector} .task-card`); i++) {
        await frame();
      }
      await settle();
      if (isSummary) {
        const sidebar = assertSidebarOrder();
        if (mobile) {
          find('[aria-label="Открыть боковую панель"]').click();
          await settle();
          assert(sidebar.classList.contains("open"), "mobile sidebar drawer did not open");
          assert(getComputedStyle(sidebar).visibility === "visible", "mobile sidebar hidden");
          for (const label of SIDEBAR_TOOL_LABELS) {
            const item = sidebar.querySelector<HTMLElement>(`[aria-label="${label}"]`);
            assert(
              Boolean(item && item.offsetWidth > 0 && item.offsetHeight > 0),
              `mobile sidebar item hidden: ${label}`,
            );
          }
          const summarySettings = sidebar.querySelector<HTMLElement>(
            '[aria-label="Настройки сводной"]',
          );
          assert(Boolean(summarySettings?.offsetWidth), "mobile summary settings hidden");
          find(".sidebar-close").click();
          await settle();
          assert(!sidebar.classList.contains("open"), "mobile sidebar drawer did not close");
        } else {
          const summarySettings = sidebar.querySelector<HTMLElement>(
            '[aria-label="Настройки сводной"]',
          );
          assert(Boolean(summarySettings?.offsetWidth), "expanded summary settings hidden");
          assert(
            Boolean(
              sidebar.querySelector<HTMLElement>(
                '.sidebar-projects [aria-label^="Действия проекта"]',
              )?.offsetWidth,
            ),
            "expanded project menu hidden",
          );
          find(".sidebar-collapse").click();
          await settle();
          assert(sidebar.classList.contains("collapsed"), "sidebar did not collapse");
          const visibleMore = Array.from(
            sidebar.querySelectorAll<HTMLElement>(".sidebar-more-btn, .sidebar-more-menu"),
          ).filter((element) => element.offsetWidth > 0 || element.offsetHeight > 0);
          assert(visibleMore.length === 0, "collapsed sidebar shows secondary menus");
          for (const label of SIDEBAR_TOOL_LABELS) {
            const item = sidebar.querySelector<HTMLElement>(`[aria-label="${label}"]`);
            assert(
              Boolean(item && item.getAttribute("title") && item.offsetWidth === 40),
              `collapsed sidebar item broken: ${label}`,
            );
          }
          const collapsedProject = sidebar.querySelector<HTMLElement>(
            ".sidebar-projects .sidebar-item-row > .sidebar-item",
          );
          assert(
            Boolean(collapsedProject && collapsedProject.offsetWidth === 40),
            "collapsed project item width",
          );
          find(".sidebar-collapse").click();
          await settle();
          assert(!sidebar.classList.contains("collapsed"), "sidebar did not expand");
          assert(
            Boolean(
              sidebar.querySelector<HTMLElement>('[aria-label="Настройки сводной"]')?.offsetWidth,
            ),
            "summary settings not restored after expand",
          );
          assert(
            Boolean(
              sidebar.querySelector<HTMLElement>(
                '.sidebar-projects [aria-label^="Действия проекта"]',
              )?.offsetWidth,
            ),
            "project menu not restored after expand",
          );
        }
      }
      assert(
        getComputedStyle(find(".sidebar")).scrollbarWidth === "none",
        "sidebar scrollbar visible",
      );
      const boardScroll = find(`${selector} .board-scroll`);
      assert(getComputedStyle(boardScroll).scrollbarWidth === "none", "board scrollbar visible");
      assert(getComputedStyle(boardScroll).overflowX === "auto", "board scroll broken");
      assert(!document.querySelector(`${selector} .column-add-task-trigger`), "add trigger kept");
      assert(
        !document.querySelector(`${selector} [aria-label^="Добавить задачу в колонку"]`),
        "duplicate add button kept",
      );
      const column = find(`${selector} .board-column`).getBoundingClientRect();
      const card = find(`${selector} .task-card`).getBoundingClientRect();
      const visibleCards = Array.from(
        document.querySelectorAll<HTMLElement>(`${selector} .task-card`),
      ).filter((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth
        );
      }).length;
      const actionRows = new Set(
        Array.from(document.querySelectorAll<HTMLElement>(`${selector} header button`))
          .filter((element) => element.offsetWidth > 0)
          .map((element) => Math.round(element.getBoundingClientRect().top)),
      ).size;
      const measurements = JSON.parse(host.dataset.measurements ?? "[]") as unknown[];
      measurements.push({
        view: isSummary ? "summary" : "project",
        column: { x: column.x, y: column.y },
        card: { x: card.x, y: card.y },
        actionRows,
        visibleCards,
      });
      host.dataset.measurements = JSON.stringify(measurements);
      assert(column.width > 0 && card.top < innerHeight, "first card off screen");
      assert(visibleCards >= 1, "no visible cards in viewport");
      assert(document.documentElement.scrollWidth <= innerWidth, "page overflow");
      if (mobile) {
        const header = find(".mobile-topbar").getBoundingClientRect();
        const tabs = find(".mobile-workspace-tabs").getBoundingClientRect();
        const active = find('.mobile-workspace-tab[aria-current="page"]');
        assert(active.matches(isSummary ? summaryTab : projectTab), "wrong active tab");
        const tab = active.getBoundingClientRect();
        assert(tab.left >= tabs.left && tab.right <= tabs.right && tab.width > 0, "clipped tab");
        assert(header.height >= 48 && header.height <= 52, "header height");
        assert(column.top >= tabs.bottom && column.top - tabs.bottom <= 16, "board gap");
        for (const button of document.querySelectorAll<HTMLButtonElement>(
          ".mobile-topbar button",
        )) {
          assert(
            button.offsetWidth >= 44 && button.offsetHeight >= 44,
            `mobile topbar target < 44px: ${button.getAttribute("aria-label") ?? ""}`,
          );
        }
        assert(find(".mobile-columns-slot button").offsetWidth > 0, "missing header actions");
        assert(
          find(isSummary ? '[aria-label="Действия сводной"]' : '[aria-label="Действия проекта"]')
            .offsetWidth > 0,
          "missing unified header actions",
        );
        assert(
          document.querySelectorAll(`${selector} .sticker-chip:not(.sticker-overflow-chip)`)
            .length === 4,
          "card sticker limit",
        );
        assert(
          find(`${selector} .sticker-overflow-chip`).textContent?.trim() === "+2",
          "card sticker overflow",
        );
        if (isSummary) {
          const summaryColTrigger = find(`${selector} .column-menu-trigger`);
          summaryColTrigger.focus();
          summaryColTrigger.click();
          await settle();
          await goBack();
          assert(
            document.activeElement === summaryColTrigger,
            "summary column menu focus not restored",
          );
          await withScrollableBackground(async (spacer, scrollBefore) => {
            find('[aria-label="Действия сводной"]').click();
            await settle();
            assertBackgroundScrollLocked(".bottom-sheet-overlay", spacer, scrollBefore);
            assert(
              find(".bottom-sheet").textContent?.includes("Настройки сводной") === true,
              "missing summary settings action",
            );
            assert(
              find(".bottom-sheet").textContent?.includes("Колонки сводной") === true,
              "missing summary columns action",
            );
            await goBack();
            assert(!document.querySelector(".bottom-sheet"), "summary actions Back");
          });
        }
      }
      if (!isSummary && mobile) {
        for (const action of [".column-menu-item:first-child", ".column-menu-item.danger"]) {
          const trigger = find(".column-menu-trigger");
          trigger.focus();
          trigger.click();
          await settle();
          find(action).click();
          await settle();
          assert(document.body.style.overflow === "hidden", "column dialog scroll lock");
          const dialog = find(".column-dialog");
          if (action.endsWith("first-child")) {
            setInput(find(".column-dialog input"), "Changed");
            await settle();
            window.confirm = () => false;
            await goBack();
            assert(find(".column-dialog") === dialog, "Back discarded column name");
            window.confirm = () => true;
          }
          await goBack();
          assert(!dialog.isConnected && !document.body.style.overflow, "column dialog Back");
          assert(document.activeElement === trigger, "column dialog focus not restored");
        }
      }
      if (!isSummary) {
        const columnTrigger = find(".column-menu-trigger");
        columnTrigger.click();
        await settle();
        const colorTrigger = find(".column-menu-item[aria-expanded]");
        colorTrigger.click();
        await settle();
        find(".column-color-swatch").focus();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
        assert(document.activeElement === colorTrigger, "color picker focus not restored");
        await goBack();
        assert(document.activeElement === columnTrigger, "column menu focus not restored");
        find('[aria-label="Добавить колонку"]').click();
        await settle();
        const newColInput = find('[aria-label="Название новой колонки"]') as HTMLInputElement;
        setInput(newColInput, "Unsaved column");
        await settle();
        window.confirm = () => false;
        if (mobile) {
          find('[aria-label="Действия проекта"]').click();
          await settle();
          const tableAction = Array.from(
            document.querySelectorAll<HTMLButtonElement>(".bottom-sheet button"),
          ).find((button) => button.textContent?.trim() === "Таблица");
          assert(Boolean(tableAction), "missing mobile table action");
          tableAction!.click();
        } else {
          find('[data-tab="table"]').click();
        }
        await settle();
        assert(
          find('[aria-label="Название новой колонки"]') === newColInput &&
            newColInput.value === "Unsaved column",
          "view switch lost unsaved column name",
        );
        find(summaryTab).click();
        await settle();
        assert(
          find('[aria-label="Название новой колонки"]') === newColInput &&
            newColInput.value === "Unsaved column",
          "project/summary switch lost unsaved column name",
        );
        let colConfirmCalls = 0;
        window.confirm = () => {
          colConfirmCalls += 1;
          return false;
        };
        const addColInput = find(".board-add-column-form input");
        addColInput.focus();
        addColInput.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        await settle();
        assert(colConfirmCalls === 1, "add column Escape cancel confirm count");
        assert(
          find(".board-add-column-form input") === newColInput &&
            newColInput.value === "Unsaved column",
          "add column Escape cancel discarded draft",
        );
        colConfirmCalls = 0;
        window.confirm = () => {
          colConfirmCalls += 1;
          return true;
        };
        addColInput.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        await settle();
        assert(colConfirmCalls === 1, "add column Escape confirm count");
        assert(!document.querySelector(".board-add-column-form"), "add column Escape failed");
        find('[aria-label="Добавить колонку"]').click();
        await settle();
        const cancelColBtn = Array.from(
          document.querySelectorAll<HTMLButtonElement>(".board-add-column button"),
        ).find((button) => button.textContent?.trim() === "Отмена");
        assert(Boolean(cancelColBtn), "missing add column cancel");
        cancelColBtn!.click();
        await settle();
        assert(!document.querySelector(".board-add-column-form"), "add column cancel failed");
        window.confirm = confirm;
      }
      find('[aria-label^="Добавить задачу в начало"]').click();
      await settle();
      const draft = find(".column-composer input");
      setInput(draft, "draft");
      await settle();
      if (isSummary && mobile) {
        find('[aria-label="Открыть полную форму задачи"]').click();
        for (
          let i = 0;
          i < 30 &&
          document.querySelectorAll('.modal .sticker-picker-option input[type="checkbox"]')
            .length !== 6;
          i++
        ) {
          await frame();
        }
        await settle();
        const stickerInputs = document.querySelectorAll<HTMLInputElement>(
          '.modal .sticker-picker-option input[type="checkbox"]',
        );
        assert(stickerInputs.length === 6, "summary full form fields");
        stickerInputs[0]!.click();
        await settle();
        window.confirm = () => true;
        const cancel = Array.from(
          document.querySelectorAll<HTMLButtonElement>(".modal button"),
        ).find((button) => button.textContent?.trim() === "Отмена");
        assert(Boolean(cancel), "missing summary modal cancel");
        cancel!.click();
        await settle();
        assert(!document.querySelector(".modal"), "summary modal did not close");
        assert(find(".column-composer input") === draft, "summary sticker lost composer draft");
        assert(
          (find(".column-composer-project") as HTMLSelectElement).value === project.id,
          "summary sticker lost project",
        );
        window.confirm = confirm;
      }
      window.confirm = () => false;
      if (!isSummary) {
        if (mobile) {
          find('[aria-label="Действия проекта"]').click();
          await settle();
          const tableAction = Array.from(
            document.querySelectorAll<HTMLButtonElement>(".bottom-sheet button"),
          ).find((button) => button.textContent?.trim() === "Таблица");
          assert(Boolean(tableAction), "missing mobile table action");
          tableAction!.click();
        } else {
          find('[data-tab="table"]').click();
        }
        await settle();
        assert(find(".column-composer input") === draft, "view lost draft");
      }
      const target = find(isSummary ? projectTab : summaryTab);
      target.click();
      await settle();
      assert(find(".column-composer input") === draft, "navigation lost draft");
      window.confirm = () => true;
      target.click();
      await settle();
      assert(target.getAttribute("aria-current") === "page", "confirmed navigation blocked");
    }
  } finally {
    root.render(null);
    await settle();
    SyncClient.prototype.openDocument = openDocument;
    window.fetch = originalFetch;
    window.confirm = confirm;
  }
  for (const key of [
    "kanset.selectedWorkspace",
    "kanset.selectedProject",
    "kanset.selectedProject.ws",
    "kanset.navState.u",
    "kanset.startPage.u",
    "kanset.summarySelection.u",
    "kanset.sidebarCollapsed",
  ]) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
  const personalWorkspace: WorkspaceDto = {
    id: "personal",
    name: "Personal",
    kind: "personal",
    role: "owner",
    ownerId: "u",
    createdAt: task.createdAt,
    color: null,
    icon: null,
    background: null,
  };
  window.fetch = async (url) => {
    const path = String(url).split("?")[0];
    if (path === "/api/auth/me") {
      return Response.json({
        user: {
          id: "u",
          email: "u@example.test",
          displayName: "User",
          createdAt: task.createdAt,
        },
      });
    }
    if (path === "/api/workspaces") return Response.json({ workspaces: [personalWorkspace] });
    if (path === "/api/workspaces/personal/projects") return Response.json({ projects: [] });
    if (path === "/api/workspaces/personal/summary-board") {
      return Response.json({
        board: {
          workspaceId: "personal",
          columns: [],
          projects: [],
          tags: [],
          fieldSettingsByProject: {},
          fieldValuesByTask: {},
        },
      });
    }
    if (path === "/api/workspaces/personal/access-matrix") {
      return Response.json({
        workspaceId: "personal",
        canManage: false,
        projects: [],
        members: [],
      });
    }
    return new Response(null, { status: 503 });
  };
  const clickPersonalTool = async (label: string) => {
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find(`.sidebar [aria-label="${label}"]`).click();
    await settle();
    await settle();
    if (mobile) {
      assert(!find(".sidebar").classList.contains("open"), `mobile drawer stayed open: ${label}`);
    }
  };
  try {
    root.render(<App />);
    for (
      let i = 0;
      i < 60 && !document.querySelector('.sidebar-workspaces [aria-label="Личное"]');
      i++
    ) {
      await frame();
    }
    await settle();
    assertSidebarOrder();
    for (const heading of ["Заметки", "Места", "Календарь", "Мои задачи"]) {
      await clickPersonalTool(heading);
      const title = find(".state-card h1").textContent?.trim();
      assert(title === heading, `personal ${heading} empty state: ${title ?? "none"}`);
    }
    await clickPersonalTool("Участники и приглашения");
    assert(
      find(".members-workspace-page .project-title").textContent?.trim() ===
        "Участники и приглашения",
      "personal members did not open",
    );
    for (
      let i = 0;
      i < 30 &&
      !document.body.textContent?.includes("В личном пространстве приглашения недоступны.");
      i++
    ) {
      await frame();
    }
    assert(
      Boolean(document.body.textContent?.includes("В личном пространстве приглашения недоступны.")),
      "personal members empty state missing",
    );
    await clickPersonalTool("Сводная");
    assert(
      document.querySelector(".summary-board-workspace") !== null,
      "personal summary did not open",
    );
  } finally {
    root.render(null);
    await settle();
  }
  localStorage.setItem(
    "kanset.summarySelection.u",
    JSON.stringify({ workspaceIds: ["ws"], projectSelection: [project.id] }),
  );
  const pendingProjects: { resolve?: (response: Response) => void } = {};
  window.fetch = () =>
    new Promise<Response>((resolve) => {
      pendingProjects.resolve = resolve;
    });
  root.render(<ScopeFixture workspaces={[]} loaded={false} />);
  await settle();
  assert(find("#scope-result").textContent === "null", "empty startup normalized selection");
  root.render(<ScopeFixture workspaces={[workspaces[0]!]} loaded />);
  await settle();
  assert(find("#scope-result").textContent === "null", "selection loaded before projects");
  pendingProjects.resolve?.(Response.json({ projects }));
  await settle();
  await settle();
  assert(find("#scope-result").dataset.loaded === "true", "saved catalog not loaded");
  assert(find("#scope-result").textContent?.includes('"9"') === true, "saved project lost");
  root.render(null);
  await settle();

  const raceRequests: { resolve?: (response: Response) => void }[] = [];
  window.fetch = () =>
    new Promise<Response>((resolve) => {
      raceRequests.push({ resolve });
    });
  root.render(<ScopeFixture workspaces={[workspaces[0]!]} loaded refreshToken={1} />);
  await settle();
  assert(find("#scope-result").dataset.loaded === "false", "loaded before projects");
  root.render(<ScopeFixture workspaces={[workspaces[0]!]} loaded refreshToken={2} />);
  await settle();
  assert(raceRequests.length === 2, "missing catalog requests");
  raceRequests[0]!.resolve?.(Response.json({ projects: [] }));
  await settle();
  await settle();
  assert(find("#scope-result").dataset.loaded === "false", "stale catalog accepted");
  assert(find("#scope-result").textContent === "null", "stale catalog normalized selection");
  raceRequests[1]!.resolve?.(Response.json({ projects }));
  await settle();
  await settle();
  assert(find("#scope-result").dataset.loaded === "true", "fresh catalog not loaded");
  assert(find("#scope-result").textContent?.includes('"9"') === true, "saved project lost");
  const savedSelection = localStorage.getItem("kanset.summarySelection.u");
  root.render(<ScopeFixture workspaces={[workspaces[0]!]} loaded refreshToken={3} />);
  await settle();
  raceRequests[2]!.resolve?.(new Response(null, { status: 503 }));
  await settle();
  await settle();
  assert(Boolean(document.querySelector('[role="alert"]')), "catalog error missing");
  assert(!document.querySelector(".summary-scope-project"), "stale projects selectable");
  assert(localStorage.getItem("kanset.summarySelection.u") === savedSelection, "selection lost");
  Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent === "Повторить")!
    .click();
  await settle();
  raceRequests[3]!.resolve?.(Response.json({ projects }));
  await settle();
  await settle();
  assert(find("#scope-result").dataset.loaded === "true", "catalog retry failed");
  const otherProject: ProjectDto = { ...projects[0]!, id: "other-1", workspaceId: "other" };
  window.fetch = async (url) => {
    const path = String(url).split("?")[0];
    if (path === "/api/workspaces/other/summary-board") {
      return Response.json({
        board: {
          workspaceId: "other",
          columns: [],
          projects: [],
          tags: [],
          fieldSettingsByProject: {},
          fieldValuesByTask: {},
        },
      });
    }
    if (path === "/api/workspaces/ws/projects") {
      return Response.json({ projects: [projects[0]!] });
    }
    if (path === "/api/workspaces/other/projects") {
      return Response.json({ projects: [otherProject] });
    }
    return new Response(null, { status: 403 });
  };
  const revokedProjectSelection = '{"workspaceIds":["ws"],"projectSelection":[]}';
  root.render(
    <ScopeFixture workspaces={[workspaces[0]!]} workspaceId="ws" loaded refreshToken={4} />,
  );
  await settle();
  for (
    let i = 0;
    i < 60 &&
    (find("#scope-result").dataset.loaded !== "true" ||
      find("#scope-result").textContent !== revokedProjectSelection);
    i++
  ) {
    await frame();
  }
  assert(
    find("#scope-result").textContent === revokedProjectSelection,
    "revoked project kept in summary selection",
  );
  const switchedWorkspaceSelection = '{"workspaceIds":["other"],"projectSelection":[]}';
  root.render(
    <ScopeFixture workspaces={[workspaces[1]!]} workspaceId="ws" loaded refreshToken={5} />,
  );
  await settle();
  for (
    let i = 0;
    i < 60 &&
    (find("#scope-result").dataset.loaded !== "true" ||
      find("#scope-result").textContent !== switchedWorkspaceSelection);
    i++
  ) {
    await frame();
  }
  assert(
    find("#scope-result").textContent === switchedWorkspaceSelection,
    "revoked workspace did not switch to available workspace",
  );
  const emptyWorkspaceSelection = '{"workspaceIds":[],"projectSelection":[]}';
  root.render(<ScopeFixture workspaces={[]} workspaceId={null} loaded refreshToken={6} />);
  await settle();
  for (
    let i = 0;
    i < 60 &&
    (find("#scope-result").dataset.loaded !== "true" ||
      find("#scope-result").textContent !== emptyWorkspaceSelection);
    i++
  ) {
    await frame();
  }
  assert(
    find("#scope-result").textContent === emptyWorkspaceSelection,
    "revoked all workspaces kept stale selection",
  );
  root.render(null);
  await settle();

  const slot = document.createElement("div");
  document.body.append(slot);
  let projectTasksCreated = 0;
  const lastProjectTask: {
    payload: {
      readonly title?: string;
      readonly columnId?: string;
      readonly priority?: string;
      readonly fieldValues?: Record<string, unknown>;
    } | null;
  } = { payload: null };
  let projectBoardStatus = 200;
  let projectCanEdit = true;
  const delayedProjectMove: { resolve?: (response: Response) => void } = {};
  window.fetch = async (input, init) => {
    const path = String(input).split("?")[0];
    const method = init?.method ?? "GET";
    if (path === "/api/projects/9/permissions") {
      return Response.json({
        permissions: projectCanEdit ? editor : { ...readOnly, projectId: project.id },
      });
    }
    if (path === "/api/projects/9/columns") return Response.json({ columns });
    if (path === "/api/projects/9/board") {
      if (projectBoardStatus !== 200) {
        return new Response(null, { status: projectBoardStatus });
      }
      const groupByParam = new URL(String(input), location.origin).searchParams.get("groupBy");
      if (groupByParam === "priority") {
        return Response.json({
          board: {
            ...projectBoard,
            groupBy: "priority",
            columns: [
              makeGroup({
                id: "high",
                key: "high",
                title: "high",
                kind: "value",
                tasks: projectBoard.columns[0]?.tasks ?? [],
              }),
            ],
          },
        });
      }
      return Response.json({ board: projectBoard });
    }
    if (path === "/api/projects/9/board/move" && method === "POST") {
      return new Promise<Response>((resolve) => {
        delayedProjectMove.resolve = resolve;
      });
    }
    if (path === "/api/projects/9/fields") return Response.json({ fields });
    if (path === "/api/task-fields/batch") return Response.json({ fieldValuesByTask: {} });
    if (path === "/api/projects/9/tasks" && method === "POST") {
      projectTasksCreated += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly title?: string;
        readonly columnId?: string;
        readonly priority?: string;
        readonly fieldValues?: Record<string, unknown>;
      };
      lastProjectTask.payload = body;
      const columnId = body.columnId ?? "col-1";
      return Response.json({
        task: {
          ...task,
          id: `created-${projectTasksCreated}`,
          projectId: project.id,
          title: body.title ?? "Новая задача",
          columnId,
          status: columnId,
          priority: body.priority ?? "none",
        },
      });
    }
    return new Response(null, { status: 503 });
  };
  try {
    root.render(
      <ProjectWorkspace
        columnsSlot={slot}
        project={project}
        projects={projects}
        workspace={workspaces[0]!}
        refreshToken={0}
        action={null}
        onActionHandled={() => {}}
        onOpenTask={() => {}}
      />,
    );
    for (let i = 0; i < 60 && !document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    await settle();
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    const draftInput = find(".column-composer input") as HTMLInputElement;
    setInput(draftInput, "draft");
    await settle();
    if (mobile) {
      find('[aria-label="Действия проекта"]').click();
      await settle();
      const action = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".bottom-sheet button"),
      ).find((button) => button.textContent?.trim() === "Новая задача");
      assert(Boolean(action), "missing new task action");
      action!.click();
    } else {
      find('[aria-label="Дополнительные действия"]').click();
      await settle();
      const action = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".toolbar-menu-content button"),
      ).find((button) => button.textContent?.trim() === "Новая задача (полная форма)");
      assert(Boolean(action), "missing new task action");
      action!.click();
    }
    await settle();
    const modalTitle = find('.modal input[type="text"]') as HTMLInputElement;
    setInput(modalTitle, "separate");
    await settle();
    find('.modal button[type="submit"]').click();
    for (let i = 0; i < 30 && document.querySelector(".modal"); i++) await frame();
    await settle();
    assert(projectTasksCreated === 1, "separate task not created");
    assert(
      find(".column-composer input") === draftInput && draftInput.value === "draft",
      "separate creation cleared column draft",
    );
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    const status = document.querySelectorAll<HTMLSelectElement>(".modal select")[1];
    assert(Boolean(status), "missing status select");
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
      status,
      "col-2",
    );
    status!.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    find('.modal button[type="submit"]').click();
    for (let i = 0; i < 30 && document.querySelector(".modal"); i++) await frame();
    await settle();
    assert(projectTasksCreated === 2, "task in other column not created");
    assert(
      find(".column-composer input") === draftInput,
      "task in another column cleared the draft",
    );
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    setInput(draftInput, "draft edited while full form is open");
    await settle();
    find('.modal button[type="submit"]').click();
    for (let i = 0; i < 30 && document.querySelector(".modal"); i++) await frame();
    await settle();
    assert(projectTasksCreated === 3, "expanded composer task not created");
    assert(
      find(".column-composer input") === draftInput &&
        draftInput.value === "draft edited while full form is open",
      "newer composer draft was cleared",
    );
    projectBoardStatus = 503;
    root.render(
      <ProjectWorkspace
        columnsSlot={slot}
        project={project}
        projects={projects}
        workspace={workspaces[0]!}
        refreshToken={1}
        action={null}
        onActionHandled={() => {}}
        onOpenTask={() => {}}
      />,
    );
    for (let i = 0; i < 30 && !document.querySelector(".banner.error"); i++) await frame();
    await settle();
    assert(
      find(".column-composer input") === draftInput &&
        draftInput.value === "draft edited while full form is open",
      "background 503 refresh lost project draft",
    );
    projectBoardStatus = 403;
    root.render(
      <ProjectWorkspace
        columnsSlot={slot}
        project={project}
        projects={projects}
        workspace={workspaces[0]!}
        refreshToken={2}
        action={null}
        onActionHandled={() => {}}
        onOpenTask={() => {}}
      />,
    );
    for (let i = 0; i < 30 && document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    await settle();
    assert(!document.querySelector("#workspace-tabpanel .task-card"), "stale board after 403");
    projectBoardStatus = 200;
    find(".banner.error button").click();
    for (let i = 0; i < 60 && !document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    await settle();
    assert(
      (find(".column-composer input") as HTMLInputElement).value ===
        "draft edited while full form is open",
      "project draft not restored after retry",
    );
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    assert(Boolean(document.querySelector(".modal")), "project form did not open");
    projectCanEdit = false;
    root.render(
      <ProjectWorkspace
        columnsSlot={slot}
        project={project}
        projects={projects}
        workspace={workspaces[0]!}
        refreshToken={3}
        action={null}
        onActionHandled={() => {}}
        onOpenTask={() => {}}
      />,
    );
    for (let i = 0; i < 60 && document.querySelector(".modal"); i++) await frame();
    assert(!document.querySelector(".modal"), "project form survived permission revocation");
    projectCanEdit = true;
    root.render(
      <ProjectWorkspace
        columnsSlot={slot}
        project={project}
        projects={projects}
        workspace={workspaces[0]!}
        refreshToken={4}
        action={null}
        onActionHandled={() => {}}
        onOpenTask={() => {}}
      />,
    );
    for (let i = 0; i < 60 && !document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    await settle();
    if (!document.querySelector(".column-composer input")) {
      find('[aria-label^="Добавить задачу в начало"]').click();
      await settle();
    }
    setInput(find(".column-composer input"), "group draft");
    await settle();
    const openGroupOption = async (label: string) => {
      if (mobile) {
        const trigger = Array.from(
          document.querySelectorAll<HTMLButtonElement>('[aria-label^="Фильтры"]'),
        ).find((button) => button.getClientRects().length > 0);
        assert(Boolean(trigger), "missing visible filter trigger");
        await withKeyboardViewport(async (viewport) => {
          trigger!.click();
          await settle();
          viewport.dispatchEvent(new Event("resize"));
          const search = find('.filter-dialog input[type="search"]');
          search.focus();
          await settle();
          assert(
            find(".filter-dialog .filter-actions .primary").getBoundingClientRect().bottom <=
              viewportBottom(),
            "filter apply button clipped by keyboard",
          );
          assert(document.body.style.overflow === "hidden", "filter did not lock background");
        });
        const selects = Array.from(
          document.querySelectorAll<HTMLSelectElement>(".filter-dialog select"),
        );
        const groupSelect = selects.find((select) =>
          Array.from(select.options).some((option) => option.textContent?.trim() === label),
        );
        assert(Boolean(groupSelect), `missing group option ${label}`);
        const option = Array.from(groupSelect!.options).find(
          (item) => item.textContent?.trim() === label,
        );
        setSelect(groupSelect!, option!.value);
        await settle();
        find(".filter-dialog .filter-actions .primary").click();
        await settle();
        if (document.querySelector(".filter-dialog")) {
          find('[aria-label="Закрыть фильтры"]').click();
          await settle();
        }
        assert(document.activeElement === trigger, "filter focus not restored");
        assert(!document.body.style.overflow, "filter scroll lock not released");
        return;
      }
      find(".board-group-menu summary").click();
      await settle();
      const option = Array.from(
        document.querySelectorAll<HTMLButtonElement>('.board-group-menu [role="menuitemradio"]'),
      ).find((button) => button.textContent?.trim() === label);
      assert(Boolean(option), `missing group option ${label}`);
      option!.click();
      await settle();
    };
    window.confirm = () => false;
    await openGroupOption("Приоритет");
    assert(
      (find(".column-composer input") as HTMLInputElement).value === "group draft",
      "cancelled group switch lost draft",
    );
    window.confirm = () => true;
    await openGroupOption("Приоритет");
    for (let i = 0; i < 30 && document.querySelector(".column-composer"); i++) await frame();
    await settle();
    assert(!document.querySelector(".column-composer"), "group switch kept composer open");
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    setInput(find(".column-composer input"), "priority draft");
    await settle();
    find('[aria-label="Открыть полную форму задачи"]').click();
    for (
      let i = 0;
      i < 30 &&
      document.querySelectorAll('.modal .sticker-picker-option input[type="checkbox"]').length !==
        6;
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      (document.querySelectorAll<HTMLSelectElement>(".modal select")[0]?.value ?? "") === "high",
      "priority grouping lost in full create modal",
    );
    document
      .querySelectorAll<HTMLInputElement>(
        '.modal .sticker-picker-option input[type="checkbox"]',
      )[0]!
      .click();
    await settle();
    find('.modal button[type="submit"]').click();
    for (let i = 0; i < 30 && document.querySelector(".modal"); i++) await frame();
    await settle();
    assert(
      lastProjectTask.payload?.priority === "high" &&
        lastProjectTask.payload.fieldValues?.["field-0"] === true,
      "priority full create did not send group priority or sticker",
    );
    for (let i = 0; i < 10 && document.querySelector(".column-composer"); i++) await frame();
    assert(!document.querySelector(".column-composer"), "priority created draft not cleared");
    await openGroupOption("Статус");
    for (
      let i = 0;
      i < 60 && document.querySelectorAll("#workspace-tabpanel .board-column").length < 2;
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      !document.querySelector(".column-composer"),
      "returning to status restored discarded draft",
    );
    if (!mobile) {
      const sourceCard = find("#workspace-tabpanel .task-card");
      const targetColumn = document.querySelectorAll<HTMLElement>(
        "#workspace-tabpanel .board-column",
      )[1]!;
      const dt = new DataTransfer();
      sourceCard.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
      await settle();
      targetColumn.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
      );
      for (let i = 0; i < 30 && !delayedProjectMove.resolve; i++) await frame();
      assert(Boolean(delayedProjectMove.resolve), "project move request not started");
      projectBoardStatus = 403;
      root.render(
        <ProjectWorkspace
          columnsSlot={slot}
          project={project}
          projects={projects}
          workspace={workspaces[0]!}
          refreshToken={5}
          action={null}
          onActionHandled={() => {}}
          onOpenTask={() => {}}
        />,
      );
      for (let i = 0; i < 30 && document.querySelector("#workspace-tabpanel .task-card"); i++) {
        await frame();
      }
      await settle();
      assert(!document.querySelector("#workspace-tabpanel .task-card"), "stale board after 403");
      delayedProjectMove.resolve?.(new Response(null, { status: 403 }));
      await settle();
      await settle();
      assert(
        !document.querySelector("#workspace-tabpanel .task-card"),
        "delayed 403 move rollback resurrected stale project board",
      );
    }
  } finally {
    root.render(null);
    await settle();
    slot.remove();
    window.fetch = originalFetch;
    window.confirm = confirm;
  }

  const summarySlot = document.createElement("div");
  document.body.append(summarySlot);
  const twoProjects = [projects[8]!, project];
  const otherColumns = columns.map((column) => ({
    ...column,
    id: `other-${column.id}`,
    projectId: projects[8]!.id,
  }));
  const twoProjectSummary: WorkspaceSummaryBoardDto = {
    workspaceId: project.workspaceId,
    columns: projectBoard.columns.map((column) => ({
      ...column,
      key: `name:${column.title.toLowerCase()}`,
    })),
    projects: twoProjects.map((item) => ({
      ...item,
      columns: item.id === project.id ? columns : otherColumns,
      permissions: { ...permissions, projectId: item.id },
    })),
    tags: [],
    fieldSettingsByProject: { [project.id]: fields },
    fieldValuesByTask: {
      "task-col-1": Object.fromEntries(fields.map((field) => [field.fieldId, true])),
    },
  };
  const sameNamedProjects = twoProjectSummary.projects.map((item, index) => ({
    ...item,
    name: "Shared",
    permissions: { ...item.permissions, workspaceId: workspaces[index]!.id },
  }));
  const chosenProject: { id: string | undefined } = { id: undefined };
  root.render(
    <BoardView
      groups={projectBoard.columns}
      groupBy="status"
      members={[]}
      permissionsByProject={{}}
      columnsByProject={{}}
      userId="u"
      movingTaskId={null}
      canCreateTasks
      projectOptions={summaryBoardProjectOptions(sameNamedProjects, workspaces)}
      onCreateTask={async (_group, _title, projectId) => {
        chosenProject.id = projectId;
      }}
      onOpenTask={() => {}}
      onMove={() => {}}
    />,
  );
  await settle();
  find('[aria-label^="Добавить задачу в начало"]').click();
  await settle();
  const sameNameSelect = find(".column-composer-project") as HTMLSelectElement;
  assert(
    sameNameSelect.options[0]?.textContent === "Shared — ws" &&
      sameNameSelect.options[1]?.textContent === "Shared — other",
    "same-named projects lack workspace names",
  );
  setSelect(sameNameSelect, sameNamedProjects[1]!.id);
  setInput(find(".column-composer input"), "Selected project");
  await settle();
  find('.column-composer button[type="submit"]').click();
  await settle();
  assert(chosenProject.id === sameNamedProjects[1]!.id, "wrong same-named project selected");
  root.render(null);
  await settle();
  type SummaryPayload = {
    projectId: string;
    columnId?: string;
    fieldValues?: Record<string, unknown>;
  };
  const summaryCreated: { payload: SummaryPayload | null } = { payload: null };
  const delayedColumns: { resolve?: (response: Response) => void } = {};
  const delayedSummaryMove: { resolve?: (response: Response) => void } = {};
  let delayedColumnRequests = 2;
  let summaryProjectsStatus = 503;
  let summaryBoardStatus = 200;
  let summaryCatalogProjects = twoProjects;
  let pendingSummaryBoard: { resolve?: (response: Response) => void } | null = null;
  let summaryCanEdit = true;
  let summaryWorkspaceRole: "admin" | "member" = "admin";
  let createdSummaryTask: typeof task | null = null;
  localStorage.removeItem("kanset.summarySelection.u");
  window.fetch = async (input, init) => {
    const path = String(input).split("?")[0];
    const method = init?.method ?? "GET";
    if (path === "/api/workspaces/other/projects") return Response.json({ projects: [] });
    if (path === "/api/workspaces/other/summary-board") {
      return Response.json({
        board: {
          workspaceId: "other",
          columns: [],
          projects: [],
          tags: [],
          fieldSettingsByProject: {},
          fieldValuesByTask: {},
        },
      });
    }
    if (path === "/api/workspaces/ws/projects") {
      if (summaryProjectsStatus !== 200) {
        return new Response(null, { status: summaryProjectsStatus });
      }
      return Response.json({ projects: summaryCatalogProjects });
    }
    if (path === "/api/workspaces/ws/summary-board") {
      if (pendingSummaryBoard) {
        const pending = pendingSummaryBoard;
        return new Promise<Response>((resolve) => {
          pending.resolve = resolve;
        });
      }
      if (summaryBoardStatus !== 200) {
        return new Response(null, { status: summaryBoardStatus });
      }
      return Response.json({
        board: {
          ...twoProjectSummary,
          columns: twoProjectSummary.columns.map((column) =>
            createdSummaryTask && column.id === createdSummaryTask.columnId
              ? { ...column, tasks: [...column.tasks, createdSummaryTask] }
              : column,
          ),
          projects: twoProjectSummary.projects.map((item) =>
            item.id === project.id
              ? {
                  ...item,
                  permissions: summaryCanEdit
                    ? { ...item.permissions, workspaceRole: summaryWorkspaceRole }
                    : { ...readOnly, projectId: item.id, workspaceRole: "member" },
                }
              : item,
          ),
        },
      });
    }
    if (path === "/api/projects/9/board/move" && method === "POST") {
      return new Promise<Response>((resolve) => {
        delayedSummaryMove.resolve = resolve;
      });
    }
    if (path === "/api/workspaces/ws/members") return Response.json({ members: [] });
    if (path === "/api/projects/9/columns") {
      if (delayedColumnRequests > 0) {
        delayedColumnRequests -= 1;
        return new Promise<Response>((resolve) => {
          delayedColumns.resolve = resolve;
        });
      }
      return Response.json({ columns });
    }
    if (path === "/api/projects/9/fields") return Response.json({ fields });
    if (path === "/api/tasks/summary-created") return Response.json({ task: createdSummaryTask });
    if (path === "/api/projects/9/permissions") return Response.json({ permissions: editor });
    if (path === "/api/projects/8/fields") return Response.json({ fields: [] });
    if (path === "/api/projects/9/tasks" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly title?: string;
        readonly columnId?: string;
        readonly fieldValues?: Record<string, unknown>;
      };
      summaryCreated.payload = {
        projectId: project.id,
        columnId: body.columnId,
        fieldValues: body.fieldValues,
      };
      createdSummaryTask = {
        ...task,
        id: "summary-created",
        projectId: project.id,
        title: body.title ?? "Новая задача",
        columnId: body.columnId ?? "col-1",
        status: body.columnId ?? "col-1",
      };
      return Response.json({ task: createdSummaryTask });
    }
    return new Response(null, { status: 503 });
  };
  try {
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
      />,
    );
    for (
      let i = 0;
      i < 60 && !document.querySelector(".summary-board-workspace [role='alert']");
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      Boolean(document.querySelector(".summary-board-workspace [role='alert']")),
      "initial catalog error not shown on summary board",
    );
    const summaryText = document.querySelector(".summary-board-workspace")?.textContent ?? "";
    assert(
      !summaryText.includes("Загрузка сводной"),
      "summary stuck loading on initial catalog error",
    );
    summaryProjectsStatus = 200;
    find(".summary-board-workspace [role='alert'] button").click();
    for (let i = 0; i < 60 && !document.querySelector(".summary-board-workspace .task-card"); i++) {
      await frame();
    }
    await settle();
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    const projectSelect = find(".column-composer-project") as HTMLSelectElement;
    if (mobile) {
      assert(
        projectSelect.offsetHeight >= 44,
        `column composer project select < 44px: ${projectSelect.offsetHeight}`,
      );
    }
    setSelect(projectSelect, project.id);
    const summaryDraftInput = find(".column-composer input") as HTMLInputElement;
    setInput(summaryDraftInput, "summary draft");
    await settle();
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    setSelect(projectSelect, projects[8]!.id);
    await settle();
    delayedColumns.resolve?.(Response.json({ columns }));
    await settle();
    assert(!document.querySelector(".modal"), "previous project opened after columns response");
    setSelect(projectSelect, project.id);
    await settle();
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    window.confirm = () => true;
    find(".column-composer-cancel").click();
    await settle();
    delayedColumns.resolve?.(Response.json({ columns }));
    await settle();
    assert(!document.querySelector(".modal"), "cancelled draft opened after columns response");
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    setSelect(find(".column-composer-project") as HTMLSelectElement, project.id);
    const restoredSummaryDraft = find(".column-composer input") as HTMLInputElement;
    setInput(restoredSummaryDraft, "summary draft");
    await settle();
    const runSummaryModalCheck = async (spacer: HTMLElement, scrollBefore: number) => {
      restoredSummaryDraft.focus();
      restoredSummaryDraft.setSelectionRange(3, 7);
      const expandButton = find('[aria-label="Открыть полную форму задачи"]');
      expandButton.focus();
      expandButton.click();
      for (
        let i = 0;
        i < 30 &&
        document.querySelectorAll('.modal .sticker-picker-option input[type="checkbox"]').length !==
          6;
        i++
      ) {
        await frame();
      }
      await settle();
      assertBackgroundScrollLocked(".modal-backdrop", spacer, scrollBefore);
      assert(
        document.activeElement === document.querySelector('.modal input[type="text"]'),
        "summary modal initial focus",
      );
      assert(
        find(".modal .modal-actions").getBoundingClientRect().bottom <= viewportBottom(),
        "summary modal actions clipped by viewport",
      );
      if (mobile) {
        for (const option of document.querySelectorAll<HTMLElement>(
          ".modal .sticker-picker-option",
        )) {
          assert(option.offsetHeight >= 44, "sticker picker option < 44px");
        }
      }
      document
        .querySelectorAll<HTMLInputElement>(
          '.modal .sticker-picker-option input[type="checkbox"]',
        )[0]!
        .click();
      await settle();
      window.confirm = () => true;
      const cancelBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".modal button"),
      ).find((button) => button.textContent?.trim() === "Отмена");
      assert(Boolean(cancelBtn), "missing summary cancel");
      cancelBtn!.click();
      await settle();
      assert(!document.querySelector(".modal"), "summary cancel did not close");
      assert(
        document.activeElement === restoredSummaryDraft,
        "summary modal did not restore focus to draft input",
      );
      assert(
        restoredSummaryDraft.selectionStart === 3 && restoredSummaryDraft.selectionEnd === 7,
        "summary modal did not preserve cursor selection",
      );
      assert(
        !document.body.style.overflow && !document.documentElement.style.overflow,
        "summary modal scroll not restored",
      );
    };
    await withScrollableBackground(async (spacer, scrollBefore) => {
      if (mobile) {
        await withKeyboardViewport(async () => {
          await runSummaryModalCheck(spacer, scrollBefore);
        });
      } else {
        await runSummaryModalCheck(spacer, scrollBefore);
      }
    });
    assert(
      (find(".column-composer input") as HTMLInputElement).value === "summary draft",
      "summary sticker cancel lost draft",
    );
    assert(
      (find(".column-composer-project") as HTMLSelectElement).value === project.id,
      "summary sticker cancel lost target project",
    );
    summaryBoardStatus = 503;
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
        refreshToken={1}
      />,
    );
    for (
      let i = 0;
      i < 30 && !document.querySelector(".summary-board-workspace .banner.error");
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      find(".column-composer input") === restoredSummaryDraft &&
        restoredSummaryDraft.value === "summary draft",
      "summary background 503 lost draft",
    );
    summaryBoardStatus = 403;
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
        refreshToken={2}
        showTask
      />,
    );
    for (let i = 0; i < 30 && document.querySelector(".summary-board-workspace .task-card"); i++) {
      await frame();
    }
    await settle();
    assert(
      !document.querySelector(".summary-board-workspace .task-card"),
      "stale summary board after 403",
    );
    summaryBoardStatus = 200;
    find(".summary-board-workspace .banner.error button").click();
    for (let i = 0; i < 60 && !document.querySelector(".summary-board-workspace .task-card"); i++) {
      await frame();
    }
    await settle();
    assert(
      (find(".column-composer input") as HTMLInputElement).value === "summary draft",
      "summary draft not restored after retry",
    );
    assert(
      (find(".column-composer-project") as HTMLSelectElement).value === project.id,
      "summary target project not restored after retry",
    );
    find('[aria-label="Открыть полную форму задачи"]').click();
    for (
      let i = 0;
      i < 30 &&
      document.querySelectorAll('.modal .sticker-picker-option input[type="checkbox"]').length !==
        6;
      i++
    ) {
      await frame();
    }
    await settle();
    document
      .querySelectorAll<HTMLInputElement>(
        '.modal .sticker-picker-option input[type="checkbox"]',
      )[0]!
      .click();
    await settle();
    const countBefore = Number(find(".summary-board-workspace .column-header .count").textContent);
    const scrollBefore = find(".summary-board-workspace .board-scroll").scrollLeft;
    find('.modal button[type="submit"]').click();
    for (let i = 0; i < 30 && document.querySelector(".modal"); i++) await frame();
    await settle();
    assert(
      summaryCreated.payload?.projectId === project.id &&
        summaryCreated.payload.columnId === columns[0]!.id &&
        summaryCreated.payload.fieldValues?.["field-0"] === true,
      "summary sticker submit did not preserve project or fieldValues",
    );
    for (let i = 0; i < 10 && document.querySelector(".column-composer"); i++) await frame();
    assert(!document.querySelector(".column-composer"), "summary created draft not cleared");
    assert(Boolean(document.querySelector(".task-panel")), "created task did not open");
    for (
      let i = 0;
      i < 60 &&
      (document.querySelector<HTMLInputElement>('.task-panel [data-task-field="title"]')?.value !==
        "summary draft" ||
        Number(find(".summary-board-workspace .column-header .count").textContent) !==
          countBefore + 1);
      i++
    ) {
      await frame();
    }
    assert(
      (find('.task-panel [data-task-field="title"]') as HTMLInputElement).value === "summary draft",
      "created task panel did not load created title",
    );
    assert(
      Number(find(".summary-board-workspace .column-header .count").textContent) ===
        countBefore + 1,
      "created task count did not increase once",
    );
    find('.task-panel [aria-label="Закрыть"]').click();
    await settle();
    assert(!document.querySelector(".task-panel"), "task did not close");
    assert(
      find(".summary-board-workspace .board-scroll").scrollLeft === scrollBefore,
      "board column changed on return",
    );
    assert(
      Number(find(".summary-board-workspace .column-header .count").textContent) ===
        countBefore + 1,
      "task count changed on return",
    );
    const secondColumn = document.querySelectorAll<HTMLElement>(
      ".summary-board-workspace .board-column",
    )[1]!;
    secondColumn
      .querySelector<HTMLButtonElement>('[aria-label^="Добавить задачу в начало"]')!
      .click();
    await settle();
    setSelect(find(".column-composer-project") as HTMLSelectElement, project.id);
    setInput(find(".column-composer input"), "second column draft");
    await settle();
    find('[aria-label="Открыть полную форму задачи"]').click();
    for (
      let i = 0;
      i < 30 &&
      document.querySelectorAll('.modal .sticker-picker-option input[type="checkbox"]').length !==
        6;
      i++
    ) {
      await frame();
    }
    document
      .querySelectorAll<HTMLInputElement>(
        '.modal .sticker-picker-option input[type="checkbox"]',
      )[0]!
      .click();
    await settle();
    find('.modal button[type="submit"]').click();
    for (let i = 0; i < 30 && document.querySelector(".modal"); i++) await frame();
    await settle();
    assert(
      summaryCreated.payload?.projectId === project.id &&
        summaryCreated.payload.columnId === columns[1]!.id &&
        summaryCreated.payload.fieldValues?.["field-0"] === true,
      "second summary column or sticker was lost",
    );
    for (let i = 0; i < 10 && document.querySelector(".column-composer"); i++) await frame();
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    setSelect(find(".column-composer-project") as HTMLSelectElement, project.id);
    setInput(find(".column-composer input"), "permission draft");
    await settle();
    find('[aria-label="Открыть полную форму задачи"]').click();
    for (let i = 0; i < 30 && !document.querySelector(".modal"); i++) await frame();
    assert(Boolean(document.querySelector(".modal")), "summary form did not open");
    const findAddStickerButton = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>(".modal button")).find(
        (button) => button.textContent?.trim() === "+ Стикер",
      );
    assert(Boolean(findAddStickerButton()), "admin missing add sticker button in summary modal");
    summaryWorkspaceRole = "member";
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
        refreshToken={3}
      />,
    );
    for (let i = 0; i < 60 && findAddStickerButton(); i++) await frame();
    await settle();
    assert(Boolean(document.querySelector(".modal")), "summary form closed on role downgrade");
    assert(!findAddStickerButton(), "add sticker button stayed visible after role downgrade");
    summaryCanEdit = false;
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
        refreshToken={4}
      />,
    );
    for (let i = 0; i < 60 && document.querySelector(".modal"); i++) await frame();
    assert(!document.querySelector(".modal"), "summary form survived permission revocation");
    await settle();
    const revokedSelect = find(".column-composer-project") as HTMLSelectElement;
    assert(
      !Array.from(revokedSelect.options).some((option) => option.value === project.id),
      "revoked project remained selectable in summary composer",
    );
    assert(revokedSelect.value === "", "revoked project select value was not cleared");
    assert(
      find(".column-composer [role='alert']").textContent?.includes("Нет прав") === true,
      "missing revoked project alert in summary composer",
    );
    assert(
      (find('.column-composer button[type="submit"]') as HTMLButtonElement).disabled,
      "summary composer submit not disabled for revoked project",
    );
    assert(
      (find(".column-composer-expand") as HTMLButtonElement).disabled,
      "summary composer expand not disabled for revoked project",
    );
    assert(
      (find(".column-composer input") as HTMLInputElement).value === "permission draft",
      "permission revocation lost summary draft text",
    );
    setSelect(revokedSelect, projects[8]!.id);
    await settle();
    assert(
      !(find('.column-composer button[type="submit"]') as HTMLButtonElement).disabled,
      "summary composer submit stayed disabled after selecting valid project",
    );
    assert(
      (find(".column-composer input") as HTMLInputElement).value === "permission draft",
      "selecting valid project lost summary draft text",
    );
    window.confirm = () => true;
    find(".column-composer-cancel").click();
    await settle();
    window.confirm = confirm;
    if (!mobile) {
      summaryCanEdit = true;
      root.render(
        <SummaryStickerFixture
          workspace={workspaces[0]!}
          columnsSlot={summarySlot}
          onOpenTask={() => {}}
          refreshToken={5}
        />,
      );
      for (
        let i = 0;
        i < 60 && document.querySelectorAll(".summary-board-workspace .board-column").length < 2;
        i++
      ) {
        await frame();
      }
      await settle();
      const sourceCard = find(".summary-board-workspace .task-card");
      const targetColumn = document.querySelectorAll<HTMLElement>(
        ".summary-board-workspace .board-column",
      )[1]!;
      const dt = new DataTransfer();
      sourceCard.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
      await settle();
      targetColumn.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
      );
      for (let i = 0; i < 30 && !delayedSummaryMove.resolve; i++) await frame();
      assert(Boolean(delayedSummaryMove.resolve), "summary move request not started");
      summaryBoardStatus = 403;
      root.render(
        <SummaryStickerFixture
          workspace={workspaces[0]!}
          columnsSlot={summarySlot}
          onOpenTask={() => {}}
          refreshToken={6}
        />,
      );
      for (
        let i = 0;
        i < 30 && document.querySelector(".summary-board-workspace .task-card");
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        !document.querySelector(".summary-board-workspace .task-card"),
        "stale summary board after 403",
      );
      delayedSummaryMove.resolve?.(new Response(null, { status: 403 }));
      await settle();
      await settle();
      assert(
        !document.querySelector(".summary-board-workspace .task-card"),
        "delayed 403 move rollback resurrected stale summary board",
      );
    }
    root.render(null);
    await settle();
    summaryCanEdit = true;
    summaryBoardStatus = 200;
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
      />,
    );
    for (let i = 0; i < 60 && !document.querySelector(".summary-board-workspace .task-card"); i++) {
      await frame();
    }
    assert(Boolean(document.querySelector(".summary-board-workspace .task-card")), "missing card");
    summaryCatalogProjects = [twoProjects[0]!];
    const pending: { resolve?: (response: Response) => void } = {};
    pendingSummaryBoard = pending;
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[0]!}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
        refreshToken={10}
      />,
    );
    for (let i = 0; i < 60 && !pending.resolve; i++) await frame();
    await settle();
    assert(Boolean(pending.resolve), "summary refresh did not start");
    assert(!document.querySelector(".summary-board-workspace .task-card"), "revoked card visible");
    pending.resolve?.(new Response(null, { status: 503 }));
    await settle();
    assert(
      !document.querySelector(".summary-board-workspace .task-card"),
      "503 restored revoked card",
    );
    pendingSummaryBoard = null;
    root.render(null);
    await settle();
    localStorage.setItem(
      "kanset.summarySelection.u",
      JSON.stringify({ workspaceIds: ["other"], projectSelection: "all" }),
    );
    let emptyScopeSettingsClicks = 0;
    root.render(
      <SummaryStickerFixture
        workspace={workspaces[1]!}
        workspaces={[workspaces[1]!, workspaces[0]!]}
        columnsSlot={summarySlot}
        onOpenTask={() => {}}
        onSettings={() => {
          emptyScopeSettingsClicks += 1;
        }}
      />,
    );
    for (
      let i = 0;
      i < 60 &&
      !document
        .querySelector(".summary-board-workspace .state-card")
        ?.textContent?.includes("нет доступных активных проектов");
      i++
    ) {
      await frame();
    }
    await settle();
    const emptySettingsButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".summary-board-workspace .state-card button"),
    ).find((button) => button.textContent?.trim() === "Настройки сводной");
    assert(Boolean(emptySettingsButton), "missing summary settings button");
    emptySettingsButton!.click();
    assert(emptyScopeSettingsClicks === 1, "summary settings button did not open settings");
  } finally {
    root.render(null);
    await settle();
    summarySlot.remove();
    localStorage.removeItem("kanset.summarySelection.u");
    window.fetch = originalFetch;
    window.confirm = confirm;
  }

  window.fetch = async () => Response.json({ fields: [] });
  let newTaskClosed = false;
  const opener = document.createElement("button");
  opener.type = "button";
  opener.textContent = "open";
  document.body.append(opener);
  opener.focus();
  const runNewTaskCheck = async (
    spacer: HTMLElement,
    scrollBefore: number,
    viewport?: EventTarget & { height: number; offsetTop: number },
  ) => {
    root.render(
      <NewTaskModal
        projectId={project.id}
        columns={columns}
        onClose={() => {
          newTaskClosed = true;
        }}
        onCreated={() => {}}
      />,
    );
    await settle();
    assertBackgroundScrollLocked(".modal-backdrop", spacer, scrollBefore);
    assert(
      document.activeElement === document.querySelector('.modal input[type="text"]'),
      "new task initial focus",
    );
    assert(
      find(".modal .modal-actions").getBoundingClientRect().bottom <= viewportBottom(),
      "new task actions clipped by viewport",
    );
    if (viewport) {
      viewport.height = Math.max(260, innerHeight - 360);
      viewport.dispatchEvent(new Event("resize"));
      await settle();
      assert(
        find(".modal .modal-actions").getBoundingClientRect().bottom <= viewportBottom(),
        "new task actions clipped after viewport resize",
      );
    }
    await goBack();
    assert(newTaskClosed, "new task Back did not close");
    root.render(null);
    await settle();
    assert(document.activeElement === opener, "new task focus not restored");
    assert(
      !document.body.style.overflow && !document.documentElement.style.overflow,
      "new task scroll not restored",
    );
    const unlockedWheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 240 });
    spacer.dispatchEvent(unlockedWheel);
    assert(!unlockedWheel.defaultPrevented, "wheel event still blocked after modal close");
  };
  try {
    await withScrollableBackground(async (spacer, scrollBefore) => {
      if (mobile) {
        await withKeyboardViewport(async (viewport) => {
          await runNewTaskCheck(spacer, scrollBefore, viewport);
        });
      } else {
        await runNewTaskCheck(spacer, scrollBefore);
      }
    });
  } finally {
    opener.remove();
  }
  let createRequests = 0;
  let createdTasks = 0;
  let closedWhileSubmitting = false;
  const pendingCreate: { resolve?: (response: Response) => void } = {};
  window.fetch = (_input, init) => {
    if (init?.method === "POST") {
      createRequests += 1;
      return new Promise<Response>((resolve) => {
        pendingCreate.resolve = resolve;
      });
    }
    return Promise.resolve(Response.json({ fields: [] }));
  };
  try {
    root.render(
      <NewTaskModal
        projectId={project.id}
        columns={columns}
        initialTitle="One task"
        onClose={() => {
          closedWhileSubmitting = true;
        }}
        onCreated={() => {
          createdTasks += 1;
        }}
      />,
    );
    await settle();
    const form = find(".modal form");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    assert(createRequests === 1, "duplicate create requests while submitting");
    find('.modal button[aria-label="Закрыть"]').click();
    assert(!closedWhileSubmitting, "modal closed while creating task");
    pendingCreate.resolve?.(Response.json({ task }));
    await settle();
    assert(createdTasks === 1, "duplicate task creation callbacks");
  } finally {
    root.render(null);
    await settle();
    window.fetch = originalFetch;
  }
  const columnsSheetSelector = mobile ? ".bottom-sheet" : ".columns-manager-panel";
  const confirmState = { calls: 0 };
  const columnActionState = { updated: 0, deleted: 0 };
  try {
    let navigated = false;
    root.render(
      <>
        <ColumnsManagerMenu
          columns={columns}
          busy={false}
          onCreate={async () => {}}
          onUpdate={async () => {
            columnActionState.updated += 1;
          }}
          onDelete={async () => {
            columnActionState.deleted += 1;
          }}
          onReorder={async () => {}}
        />
        <button type="button" id="outside-navigation" onClick={() => (navigated = true)}>
          Navigate
        </button>
      </>,
    );
    await settle();
    find('[aria-label="Колонки"]').click();
    await settle();
    assert(Boolean(document.querySelector(columnsSheetSelector)), "columns manager did not open");
    if (!mobile) {
      const firstColumn = columns[0];
      if (!firstColumn) throw new Error("column fixture missing");
      const renameButton = find(
        `[aria-label="Переименовать колонку «${firstColumn.name}»"]`,
      ) as HTMLButtonElement;
      renameButton.click();
      await settle();
      assert(Boolean(document.querySelector(".column-dialog")), "rename dialog did not open");
      setInput(find(".column-dialog input"), "Renamed column");
      await settle();
      find(".column-dialog button[type='submit']").click();
      await settle();
      assert(columnActionState.updated === 1, "rename dialog submit was blocked by popover");
      assert(!document.querySelector(".column-dialog"), "rename dialog did not close after submit");

      find(`[aria-label="Удалить колонку «${firstColumn.name}»"]`).click();
      await settle();
      assert(Boolean(document.querySelector(".column-dialog")), "delete dialog did not open");
      find(".column-dialog button.ghost").click();
      await settle();
      assert(
        !document.querySelector(".column-dialog"),
        "delete dialog cancel was blocked by popover",
      );
      assert(columnActionState.deleted === 0, "delete dialog cancel invoked delete");
    }
    find('[aria-label="Добавить колонку"]').click();
    await settle();
    const addInput = find('[aria-label="Название новой колонки"]') as HTMLInputElement;
    setInput(addInput, "Draft column");
    await settle();
    if (!mobile) {
      window.confirm = () => false;
      const navigation = find("#outside-navigation");
      navigation.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, cancelable: true }),
      );
      navigation.click();
      await settle();
      assert(!navigated && addInput.value === "Draft column", "outside click lost column draft");

      confirmState.calls = 0;
      window.confirm = () => {
        confirmState.calls += 1;
        return false;
      };
      navigation.click();
      await settle();
      assert(
        !navigated && addInput.value === "Draft column",
        "keyboard click bypassed column draft guard",
      );
      assert(confirmState.calls === 1, "keyboard click guard confirm call count");
    }
    confirmState.calls = 0;
    window.confirm = () => {
      confirmState.calls += 1;
      return false;
    };
    await goBack();
    assert(confirmState.calls === 1, "Back confirm call count");
    assert(
      find('[aria-label="Название новой колонки"]') === addInput &&
        addInput.value === "Draft column",
      "Back cancelled discard lost column draft",
    );
    assert(
      Boolean(document.querySelector(columnsSheetSelector)),
      "Back cancelled discard closed columns manager",
    );
    confirmState.calls = 0;
    window.confirm = () => {
      confirmState.calls += 1;
      return true;
    };
    await goBack();
    assert(confirmState.calls === 1, "confirmed Back confirm call count");
    assert(!document.querySelector(".columns-manager-add-form"), "Back did not close add form");
    assert(
      Boolean(document.querySelector(columnsSheetSelector)),
      "confirmed Back closed columns manager",
    );
    find('[aria-label="Добавить колонку"]').click();
    await settle();
    const escInput = find('[aria-label="Название новой колонки"]') as HTMLInputElement;
    setInput(escInput, "Esc column");
    await settle();
    confirmState.calls = 0;
    window.confirm = () => {
      confirmState.calls += 1;
      return false;
    };
    escInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    assert(confirmState.calls === 1, "Esc confirm call count");
    assert(
      find('[aria-label="Название новой колонки"]') === escInput && escInput.value === "Esc column",
      "Esc cancelled discard lost column draft",
    );
    assert(
      Boolean(document.querySelector(columnsSheetSelector)),
      "Esc cancelled discard closed columns manager",
    );
    confirmState.calls = 0;
    window.confirm = () => {
      confirmState.calls += 1;
      return true;
    };
    escInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    assert(confirmState.calls === 1, "confirmed Esc confirm call count");
    assert(!document.querySelector(".columns-manager-add-form"), "Esc did not close add form");
    assert(
      Boolean(document.querySelector(columnsSheetSelector)),
      "confirmed Esc closed columns manager",
    );
    await goBack();
    assert(
      !document.querySelector(columnsSheetSelector),
      "second Back did not close columns manager",
    );
  } finally {
    window.confirm = confirm;
    root.render(null);
    await settle();
  }
  window.fetch = originalFetch;

  let opened = 0;
  let attempts = 0;
  let createAttempts = 0;
  const pendingQuickCreate: { resolve?: () => void } = {};
  let expandedTitle = "";
  let expandedIsCurrent: (() => boolean) | undefined;
  const board = (
    groupBy: "status" | "priority" | "tag" = "status",
    reader = false,
    composerReset: {
      nonce: number;
      key: string;
      grouping: "status";
      title: string;
      isCurrent?: () => boolean;
    } | null = null,
    managed = false,
  ) => (
    <BoardView
      positionKey="board"
      groups={[
        makeGroup({
          id: "next",
          key: "next",
          title: "Next",
          kind: groupBy === "tag" ? "value" : "column",
          tasks: groupBy === "tag" ? [task] : [],
        }),
        makeGroup({
          kind: groupBy === "tag" ? "value" : "column",
          tasks:
            groupBy === "tag"
              ? [task]
              : Array.from({ length: 20 }, (_, i) => ({ ...task, id: String(i) })),
        }),
      ]}
      groupBy={groupBy}
      userId="u"
      members={[]}
      movingTaskId={null}
      columnsByProject={{ [task.projectId]: [{ id: "next" }, { id: task.columnId }] }}
      permissionsByProject={{ [task.projectId]: reader ? readOnly : permissions }}
      columns={managed ? columns : undefined}
      canManageColumns={managed && !reader}
      onCreateColumn={managed ? async () => {} : undefined}
      onUpdateColumn={managed ? async () => {} : undefined}
      onDeleteColumn={managed ? async () => {} : undefined}
      onReorderColumns={managed ? async () => {} : undefined}
      canCreateTasks={!reader}
      onCreateTask={() => {
        createAttempts += 1;
        return new Promise<void>((resolve) => {
          pendingQuickCreate.resolve = resolve;
        });
      }}
      composerReset={composerReset}
      onOpenFullCreate={(_group, title, _projectId, isCurrent) => {
        expandedTitle = title;
        expandedIsCurrent = isCurrent;
      }}
      onOpenTask={() => opened++}
      onMove={async () => (++attempts === 1 ? "Offline" : undefined)}
    />
  );
  root.render(board());
  await settle();
  find('[aria-label^="Добавить задачу в начало"]').click();
  await settle();
  setInput(find(".column-composer input"), "One task");
  await settle();
  const quickForm = find(".column-composer");
  quickForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  quickForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  assert(createAttempts === 1, "duplicate quick create requests");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  find(".column-composer-cancel").click();
  assert(Boolean(document.querySelector(".column-composer")), "composer closed while submitting");
  pendingQuickCreate.resolve?.();
  await settle();
  assert(!document.querySelector(".column-composer"), "composer did not close after create");
  root.render(null);
  await settle();
  if (!mobile) {
    root.unmount();
    return;
  }
  for (const action of [".column-menu-item:first-child", ".column-menu-item.danger"]) {
    root.render(board("status", false, null, true));
    await settle();
    find(".column-menu-trigger").click();
    await settle();
    find(action).click();
    await settle();
    assert(Boolean(document.querySelector(".column-dialog")), "column dialog did not open");
    root.render(board("status", true, null, true));
    await settle();
    assert(!document.querySelector(".column-dialog"), "column dialog survived permission loss");
    root.render(board("status", false, null, true));
    await settle();
    assert(!document.querySelector(".column-dialog"), "stale column dialog reopened");
  }
  root.render(board("status", false, null, true));
  await settle();
  find('[aria-label="Добавить колонку"]').click();
  await settle();
  setInput(find('[aria-label="Название новой колонки"]'), "Draft col");
  await settle();
  root.render(board("status", true, null, true));
  await settle();
  assert(!document.querySelector(".board-add-column-form"), "add column survived permission loss");
  root.render(board("status", false, null, true));
  await settle();
  assert(!document.querySelector(".board-add-column-form"), "stale add column reopened");
  find('[aria-label="Добавить колонку"]').click();
  await settle();
  assert(
    (find('[aria-label="Название новой колонки"]') as HTMLInputElement).value === "",
    "stale add column draft kept",
  );
  find(".board-add-column-actions button.ghost").click();
  await settle();
  root.render(board());
  await settle();
  const scroll = find(".board-scroll");
  scroll.scrollLeft = scroll.scrollWidth;
  window.scrollTo(0, 300);
  await settle();
  const left = scroll.scrollLeft;
  assert(left > 0 && scrollY === 300 && document.body.scrollWidth <= innerWidth, "board bounds");
  const title = find(".card-title");
  const swipe = [
    ["touchstart", 120],
    ["touchmove", 30],
    ["touchend", 30],
  ] as const;
  for (const [type, x] of swipe) {
    title.dispatchEvent(
      Object.assign(new Event(type, { bubbles: true }), { touches: [{ clientX: x, clientY: 0 }] }),
    );
  }
  title.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  assert(opened === 0, "swipe opened a task");
  title.click();
  assert(opened === 1, "keyboard activation blocked");
  root.render(null);
  await settle();
  root.render(board());
  await settle();
  assert(find(".board-scroll").scrollLeft === left && scrollY === 300, "return position");

  find(".quick-move-trigger").click();
  await settle();
  find(".bottom-sheet [role=menuitem]").click();
  await settle();
  assert(find(".bottom-sheet [role=alert]").innerText.includes("Offline"), "move error");
  find(".bottom-sheet [role=menuitem]").click();
  await settle();
  assert(attempts === 2 && opened === 1 && !document.querySelector(".bottom-sheet"), "retry");

  find('[aria-label^="Добавить задачу в начало"]').click();
  await settle();
  const input = find(".column-composer input");
  setInput(input, "draft");
  await settle();
  try {
    window.confirm = () => false;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    find(".column-composer-cancel").click();
    await settle();
    assert(find(".column-composer input") === input, "discard cancelled");
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    assert(expandedTitle === "draft", "full form did not receive draft");
    assert(find(".column-composer input") === input, "expanding discarded draft");
    setInput(input, "edited draft");
    await settle();
    setInput(input, "draft");
    await settle();
    root.render(
      board("status", false, { nonce: 1, key: "other", grouping: "status", title: "draft" }),
    );
    await settle();
    assert(find(".column-composer input") === input, "unrelated creation discarded draft");
    root.render(
      board("status", false, {
        nonce: 2,
        key: "next",
        grouping: "status",
        title: "draft",
        isCurrent: expandedIsCurrent,
      }),
    );
    await settle();
    assert(find(".column-composer input") === input, "newer draft revision was cleared");
    find('[aria-label="Открыть полную форму задачи"]').click();
    await settle();
    root.render(
      board("status", false, {
        nonce: 3,
        key: "next",
        grouping: "status",
        title: "draft",
        isCurrent: expandedIsCurrent,
      }),
    );
    await settle();
    assert(!document.querySelector(".column-composer"), "created draft not cleared");
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    setInput(find(".column-composer input"), "draft");
    await settle();
    root.render(board("priority"));
    await settle();
    assert(!document.querySelector(".column-composer"), "draft in wrong grouping");
    root.render(board());
    await settle();
    const restored = find(".column-composer input");
    assert(restored instanceof HTMLInputElement && restored.value === "draft", "draft lost");
  } finally {
    window.confirm = confirm;
  }

  root.render(null);
  await settle();
  root.render(board("tag", true));
  await settle();
  assert(!document.querySelector(".quick-move-trigger"), "reader can move");
  assert(!document.querySelector('[aria-label^="Добавить задачу"]'), "reader can create");
  root.render(board("tag"));
  await settle();
  const triggers = document.querySelectorAll<HTMLButtonElement>(".quick-move-trigger");
  assert(triggers.length === 2, "missing duplicate task");
  triggers[1]!.click();
  await settle();
  assert(document.querySelectorAll(".bottom-sheet").length === 1, "duplicate move sheets");
  assert(triggers[0]!.getAttribute("aria-expanded") === "false", "wrong source");
  assert(triggers[1]!.getAttribute("aria-expanded") === "true", "missing source");
  await goBack();
  assert(document.activeElement === triggers[1], "quick move focus not restored");

  const completionCalls: string[] = [];
  let completionOpened = 0;
  const CompletionFixture = () => {
    const [tasks, setTasks] = useState([{ ...task, id: "complete-task", humanId: "P-20" }]);
    return (
      <BoardView
        groups={[
          makeGroup({ tasks }),
          makeGroup({ id: "done", key: "done", title: "Выполнено", isDone: true, tasks: [] }),
        ]}
        groupBy="status"
        members={[]}
        permissionsByProject={{ [task.projectId]: permissions }}
        columnsByProject={{ [task.projectId]: [{ id: "col-1" }, { id: "done" }] }}
        userId="u"
        movingTaskId={null}
        onOpenTask={() => {
          completionOpened += 1;
        }}
        onMove={() => {}}
        onCompleteTask={async (clicked, _source, target) => {
          completionCalls.push(target.key);
          if (completionCalls.length === 1) {
            return "Не удалось выполнить задачу: Offline";
          }
          setTasks((current) => current.filter((item) => item.id !== clicked.id));
        }}
      />
    );
  };
  root.render(<CompletionFixture />);
  await settle();
  find('[aria-label="Выполнить задачу P-20"]').click();
  await settle();
  assert(completionCalls.length === 1 && completionCalls[0] === "done", "completion target wrong");
  assert(
    find(".banner.error").textContent?.includes("Не удалось выполнить задачу") === true,
    "completion error missing",
  );
  assert(completionOpened === 0, "complete opened card");
  assert(Boolean(document.querySelector('[aria-label="Выполнить задачу P-20"]')), "task lost");
  find('[aria-label="Выполнить задачу P-20"]').click();
  await settle();
  assert(completionCalls.length === 2, "completion retry failed");
  assert(!document.querySelector('[aria-label="Выполнить задачу P-20"]'), "completed button kept");
  assert(!document.querySelector(".task-card"), "completed card not removed");
  root.render(null);
  await settle();

  const sortFixtureProjects = [
    { id: "p-1", name: "Первый" },
    { id: "p-2", name: "Второй" },
  ];
  const SortFixture = () => {
    const [preferences, setPreferences] = useState<ColumnPreferences>({ sort: {}, colors: {} });
    const tasks = [
      { ...task, id: "sort-1", projectId: "p-1", title: "Задача P1" },
      { ...task, id: "sort-2", projectId: "p-2", title: "Задача P2" },
    ];
    return (
      <BoardView
        groups={[makeGroup({ tasks })]}
        groupBy="status"
        members={[]}
        permissionsByProject={{ "p-1": permissions, "p-2": permissions }}
        columnsByProject={{ "p-1": [{ id: "col-1" }], "p-2": [{ id: "col-1" }] }}
        sortProjects={sortFixtureProjects}
        columnPreferences={preferences}
        onColumnPreferencesChange={setPreferences}
        onSetGroupColor={(group, color) =>
          setPreferences((current) => ({
            ...current,
            colors: { ...current.colors, [group.key]: color },
          }))
        }
        userId="u"
        movingTaskId={null}
        onOpenTask={() => {}}
        onMove={() => {}}
      />
    );
  };
  root.render(<SortFixture />);
  await settle();
  find(".column-menu-trigger").click();
  await settle();
  const sortButton = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".column-sort-option"),
  ).find((button) => button.textContent?.trim() === "По проектам");
  assert(Boolean(sortButton), "missing project sort option");
  sortButton!.click();
  await settle();
  assert(Boolean(document.querySelector(".column-project-order")), "missing project order");
  (find('[aria-label="Опустить проект Первый"]') as HTMLButtonElement).click();
  await settle();
  const sortedTitles = Array.from(document.querySelectorAll(".column-cards .card-title")).map(
    (element) => element.textContent?.trim(),
  );
  assert(
    sortedTitles[0] === "Задача P2" && sortedTitles[1] === "Задача P1",
    "project sort order wrong",
  );
  find(".column-menu-item[aria-expanded]").click();
  await settle();
  find('[aria-label="Зелёный"]').click();
  await settle();
  assert(
    getComputedStyle(find(".column-color")).backgroundColor === "rgb(48, 164, 108)",
    "summary column color not applied",
  );
  find(".column-menu-trigger").click();
  await settle();
  find(".column-menu-item[aria-expanded]").click();
  await settle();
  assert(Boolean(document.querySelector(".column-color-row")), "column color picker did not open");
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await settle();
  assert(!document.querySelector(".column-menu"), "column menu survived outside click");
  find(".column-menu-trigger").click();
  await settle();
  assert(
    !document.querySelector(".column-color-row"),
    "column color picker kept after outside close",
  );
  find(".column-menu-item[aria-expanded]").click();
  await settle();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert(!document.querySelector(".column-menu"), "column menu survived Escape");
  find(".column-menu-trigger").click();
  await settle();
  assert(!document.querySelector(".column-color-row"), "column color picker kept after Escape");
  root.render(null);
  await settle();

  const localPreferencesKey = "kanset.columnPreferences.u.project:9";
  localStorage.removeItem(localPreferencesKey);
  const completionTask: TaskDto = {
    ...task,
    id: "api-complete-task",
    projectId: project.id,
    humanId: "P-30",
    title: "Complete via API",
    columnId: "col-1",
    status: "col-1",
  };
  const completionColumns = columns.slice(0, 2).map((column, index) => ({
    ...column,
    isDoneColumn: index === 1,
  }));
  const completionBoard: BoardDto = {
    ...projectBoard,
    boardSettings: { defaultGroupField: "status", doneColumnId: "col-2" },
    columns: [
      makeGroup({
        id: "col-1",
        key: "col-1",
        title: "Column 1",
        position: 0,
        tasks: [completionTask],
      }),
      makeGroup({
        id: "col-2",
        key: "col-2",
        title: "Done",
        position: 1,
        isDone: true,
        tasks: [],
      }),
    ],
  };
  let completionApiAttempts = 0;
  window.fetch = async (input, init) => {
    const path = String(input).split("?")[0];
    const method = init?.method ?? "GET";
    if (path === "/api/projects/9/permissions") return Response.json({ permissions: editor });
    if (path === "/api/workspaces/ws/members") return Response.json({ members: [] });
    if (path === "/api/workspaces/ws/tags") return Response.json({ tags: [] });
    if (path === "/api/projects/9/columns") return Response.json({ columns: completionColumns });
    if (path === "/api/projects/9/fields") return Response.json({ fields: [] });
    if (path === "/api/task-fields/batch") return Response.json({ fieldValuesByTask: {} });
    if (path === "/api/projects/9/board") return Response.json({ board: completionBoard });
    if (path === "/api/tasks/api-complete-task/complete" && method === "POST") {
      completionApiAttempts += 1;
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 503 });
  };
  const rolloutSlot = document.createElement("div");
  document.body.append(rolloutSlot);
  let completionApiOpened = 0;
  const renderRolloutWorkspace = () => (
    <ProjectWorkspace
      columnsSlot={rolloutSlot}
      project={project}
      projects={projects}
      workspace={workspaces[0]!}
      refreshToken={0}
      action={null}
      onActionHandled={() => {}}
      onOpenTask={() => {
        completionApiOpened += 1;
      }}
    />
  );
  try {
    root.render(renderRolloutWorkspace());
    for (let i = 0; i < 60 && !document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    await settle();
    find(".column-menu-trigger").click();
    await settle();
    const projectSortButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".column-sort-option"),
    ).find((button) => button.textContent?.trim() === "По проектам");
    assert(Boolean(projectSortButton), "missing project sort option in project board");
    projectSortButton!.click();
    await settle();
    const moveProjectDown = find(
      '[aria-label="Опустить проект Project with a long title 0"]',
    ) as HTMLButtonElement;
    moveProjectDown.click();
    await settle();
    find(".column-menu-item[aria-expanded]").click();
    await settle();
    find('[aria-label="Зелёный"]').click();
    await settle();
    assert(
      getComputedStyle(find("#workspace-tabpanel .column-color")).backgroundColor ===
        "rgb(48, 164, 108)",
      "project column color not applied",
    );
    const storedPreferences = localStorage.getItem(localPreferencesKey);
    assert(Boolean(storedPreferences), "column preferences not persisted");
    const parsedPreferences = JSON.parse(storedPreferences ?? "{}") as {
      sort?: Record<string, { mode?: string; projectOrder?: string[] }>;
      colors?: Record<string, string | null>;
    };
    assert(
      parsedPreferences.sort?.["col-1"]?.mode === "project" &&
        parsedPreferences.sort?.["col-1"]?.projectOrder?.[0] === "1" &&
        parsedPreferences.colors?.["col-1"] === "#30a46c",
      "persisted column preferences wrong",
    );
    root.render(null);
    await settle();
    root.render(renderRolloutWorkspace());
    for (let i = 0; i < 60 && !document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    for (
      let i = 0;
      i < 60 &&
      getComputedStyle(find("#workspace-tabpanel .column-color")).backgroundColor !==
        "rgb(48, 164, 108)";
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      getComputedStyle(find("#workspace-tabpanel .column-color")).backgroundColor ===
        "rgb(48, 164, 108)",
      "project column color lost after reload",
    );
    find(".column-menu-trigger").click();
    await settle();
    const restoredSort = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".column-sort-option"),
    ).find((button) => button.textContent?.trim() === "По проектам");
    assert(restoredSort?.getAttribute("aria-checked") === "true", "column sort lost after reload");
    assert(
      find(".column-project-order-name").textContent?.trim() === "Project with a long title 1",
      "project order lost after reload",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".column-menu"), "column menu did not close");
    find('[aria-label="Выполнить задачу P-30"]').click();
    for (
      let i = 0;
      i < 60 &&
      !(
        completionApiAttempts === 1 &&
        document.querySelector("#workspace-tabpanel .banner.error") &&
        document.querySelector('[aria-label="Выполнить задачу P-30"]')
      );
      i++
    ) {
      await frame();
    }
    await settle();
    assert(completionApiAttempts === 1, "completion API not called");
    assert(
      find("#workspace-tabpanel .banner.error").textContent?.includes(
        "Не удалось выполнить задачу",
      ) === true,
      "completion API error missing",
    );
    assert(
      Boolean(
        document.querySelector(
          "#workspace-tabpanel .board-column:first-child .task-card [aria-label='Выполнить задачу P-30']",
        ),
      ),
      "optimistic completion not rolled back",
    );
    assert(completionApiOpened === 0, "completion error opened task");
  } finally {
    root.render(null);
    await settle();
    rolloutSlot.remove();
    localStorage.removeItem(localPreferencesKey);
    window.fetch = originalFetch;
  }

  root.render(
    <PopoverMenu label="outer" triggerContent="outer">
      {() => (
        <PopoverMenu label="inner" triggerContent="inner">
          {() => <button>choice</button>}
        </PopoverMenu>
      )}
    </PopoverMenu>,
  );
  await settle();
  find('[aria-label="outer"]').click();
  await settle();
  find('button[aria-label="inner"]').click();
  await settle();
  assert(document.querySelectorAll(".bottom-sheet").length === 2, "nested sheets");
  await goBack();
  assert(document.querySelectorAll(".bottom-sheet").length === 1, "Back closed two levels");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert(!document.querySelector(".bottom-sheet") && !document.body.style.overflow, "cleanup");
  window.fetch = async (url) => {
    if (url === `/api/tasks/${task.id}`) return Response.json({ task });
    if (url === `/api/projects/${task.projectId}/permissions`) {
      return Response.json({ permissions });
    }
    return new Response(null, { status: 503 });
  };
  try {
    root.render(
      <TaskPanel
        taskId={task.id}
        userId="u"
        onClose={() => {}}
        onChanged={() => {}}
        onOpenTask={() => {}}
      />,
    );
    await settle();
    await settle();
    const field = find('[data-task-field="title"]');
    setInput(field, "");
    await settle();
    find(".task-mobile-tabs button:nth-child(2)").click();
    await settle();
    assert(find(".task-description").offsetHeight > 0 && !field.offsetHeight, "description tab");
    find(".task-footer-actions button").click();
    await settle();
    assert(field.offsetHeight > 0 && field.getBoundingClientRect().top >= 0, "validation tab");
    assert(find(".task-save-error").innerText.length > 0, "missing validation error");
  } finally {
    root.unmount();
    window.fetch = originalFetch;
  }
}

if (window === window.parent) {
  // Frames share browser history, so finish the first Back sequence before the next.
  const sizes = [
    [360, 800],
    [390, 844],
    [1024, 768],
    [1280, 800],
    [1440, 900],
  ] as const;
  for (const [width, height] of sizes) {
    const child = document.createElement("iframe");
    child.width = String(width);
    child.height = String(height);
    child.src = location.pathname;
    const done = new Promise<void>((resolve) => {
      child.addEventListener("complete", () => resolve(), { once: true });
    });
    host.append(child);
    await done;
  }
} else {
  try {
    await run();
    await settle();
    host.textContent = `PASS ${innerWidth}×${innerHeight} ${host.dataset.measurements ?? "[]"}`;
  } catch (error) {
    host.textContent = `FAIL ${innerWidth}×${innerHeight} ${String(error)}`;
  } finally {
    window.frameElement?.dispatchEvent(new Event("complete"));
  }
}
