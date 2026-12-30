import {
  makeProjectPermissionFlags,
  type BoardDto,
  type BoardGroupDto,
  type ColumnDto,
  type MapsConfigDto,
  type ProjectDto,
  type ProjectFieldSettingDto,
  type ProjectPermissionsDto,
  type SummaryBoardProjectDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceSummaryBoardDto,
} from "@kanset/shared";
import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import { App } from "./App";
import { api } from "./api";
import { BoardView } from "./components/BoardView";
import { makeGroup, task } from "./components/board-fixtures";
import { PopoverMenu } from "./components/PopoverMenu";
import { NewTaskModal } from "./components/NewTaskModal";
import { PlacesMap } from "./components/PlacesMap";
import {
  SummaryBoardWorkspace,
  SummarySettings,
  useSummaryScope,
} from "./components/SummaryBoardWorkspace";
import { ProjectWorkspace } from "./components/ProjectWorkspace";
import { TaskPanel } from "./components/TaskPanel";
import type { ColumnPreferences } from "./lib/column-preferences";
import { FOCUSABLE_SELECTOR } from "./lib/focus-trap";
import { DEFAULT_MAP_ZOOM } from "./lib/places";
import { SUBTASK_TEMPLATES_STORAGE_KEY } from "./lib/subtask-templates";
import { summaryBoardProjectOptions } from "./lib/summary-board";
import { sortArchivedTasksNewestFirst } from "./lib/task-archive";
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

const assertCardStickerFit = (card: HTMLElement, total: number) => {
  const container = card.querySelector<HTMLElement>(".card-field-chips");
  assert(Boolean(container), "sticker container missing");
  const row = container!.querySelector<HTMLElement>(":scope > .field-chips")!;
  const items = Array.from(container!.querySelectorAll<HTMLElement>("[data-chip-measure]"));
  const overflows = Array.from(container!.querySelectorAll<HTMLElement>("[data-overflow-measure]"));
  assert(items.length === total && overflows.length === total, "sticker measurements missing");
  const width = container!.getBoundingClientRect().width;
  const gap = Number.parseFloat(getComputedStyle(row).columnGap);
  const widths = items.map((item) => item.getBoundingClientRect().width);
  const fits = (parts: number[]) =>
    parts.reduce((sum, part) => sum + Math.min(part, width), 0) +
      Math.max(0, parts.length - 1) * gap <=
    width;
  let expected = 0;
  for (let count = Math.min(total, 4); count >= 0; count -= 1) {
    const hidden = total - count;
    const parts = widths.slice(0, count);
    if (hidden) parts.push(overflows[hidden - 1]!.getBoundingClientRect().width);
    if (fits(parts)) {
      expected = count;
      break;
    }
  }
  const visible = row.querySelectorAll(":scope > .sticker-chip:not(.sticker-overflow-chip)");
  const overflow = row.querySelector<HTMLElement>(":scope > .sticker-overflow-chip");
  assert(
    visible.length === expected,
    `expected ${expected} visible stickers, got ${visible.length}`,
  );
  assert(
    (overflow?.textContent?.trim() ?? "") === (expected < total ? `+${total - expected}` : ""),
    "incorrect sticker overflow",
  );
  const rects = Array.from(visible, (chip) => chip.getBoundingClientRect());
  if (overflow) rects.push(overflow.getBoundingClientRect());
  assert(
    rects.every((rect) => rect.top === rects[0]!.top),
    "stickers wrapped",
  );
};

const SIDEBAR_TOOL_LABELS = [
  "Сводная",
  "Мои задачи",
  "Заметки",
  "Места",
  "Календарь",
  "Участники",
] as const;

const SIDEBAR_TOOL_MENU_LABELS = [
  "Действия раздела Сводная",
  "Действия раздела Мои задачи",
  "Действия раздела Заметки",
  "Действия раздела Места",
  "Действия раздела Календарь",
  "Действия раздела Участники",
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
  assert(
    !sidebar.textContent?.includes("Участники и приглашения"),
    "old members label kept in sidebar",
  );
  for (const label of SIDEBAR_TOOL_LABELS) {
    const item = sidebar.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    assert(Boolean(item), `missing sidebar item ${label}`);
  }
  for (const menuLabel of SIDEBAR_TOOL_MENU_LABELS) {
    const trigger = nav.querySelector<HTMLElement>(
      `.sidebar-item-row .sidebar-more-btn[aria-label="${menuLabel}"]`,
    );
    assert(Boolean(trigger), `missing tool menu trigger ${menuLabel}`);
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
        columnsVersion={0}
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
  const assertHeaderChrome = (label: string, header: HTMLElement) => {
    const sidebar = find(".sidebar");
    const rect = header.getBoundingClientRect();
    if (mobile) {
      const mobileTop = find(".mobile-topbar").getBoundingClientRect();
      assert(Math.abs(mobileTop.top) <= 1, `${label}: mobile topbar top ${mobileTop.top}`);
      assert(rect.top >= mobileTop.bottom - 1, `${label}: mobile header overlaps topbar`);
      assert(
        rect.left >= 0 && rect.right <= innerWidth + 1,
        `${label}: mobile header overflows viewport`,
      );
      return;
    }
    const sidebarRect = sidebar.getBoundingClientRect();
    assert(Math.abs(rect.top) <= 1, `${label}: desktop header top ${rect.top}`);
    assert(
      Math.abs(rect.left - sidebarRect.right) <= 1,
      `${label}: desktop header left ${rect.left} vs sidebar ${sidebarRect.right}`,
    );
    const style = getComputedStyle(header);
    const sidebarStyle = getComputedStyle(sidebar);
    assert(style.borderTopWidth === "0px", `${label}: desktop header has top border`);
    assert(style.borderLeftWidth === "0px", `${label}: desktop header has left border`);
    assert(style.borderTopLeftRadius === "0px", `${label}: desktop header top-left radius`);
    assert(
      style.backgroundColor === sidebarStyle.backgroundColor,
      `${label}: header background differs from sidebar`,
    );
    assert(
      style.backdropFilter === sidebarStyle.backdropFilter,
      `${label}: header blur differs from sidebar`,
    );
    assert(
      style.borderBottomColor === sidebarStyle.borderRightColor,
      `${label}: header border differs from sidebar`,
    );
    assert(
      style.borderRightColor === sidebarStyle.borderRightColor,
      `${label}: header right border differs from sidebar`,
    );
  };
  const assertNoPersonalWorkspaceName = (label: string, header: HTMLElement) => {
    for (const variant of ["Personal", "Личное"]) {
      assert(
        !header.textContent?.includes(variant),
        `${label}: workspace name ${variant} kept in header`,
      );
    }
  };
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
    name: position === 0 ? "Входящие" : `Column ${position + 1}`,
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
    columns: projectBoard.columns.map((column) => ({ ...column, sourceProjectIds: [project.id] })),
    projects: [{ ...project, columns, permissions: editor }],
    tags: [],
    fieldSettingsByProject: { [project.id]: fields },
    fieldValuesByTask: {
      "task-col-1": Object.fromEntries(fields.map((field) => [field.fieldId, true])),
    },
  };
  const originalFetch = window.fetch;
  const originalImage = window.Image;
  const imageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
  const hadOwnImageSetAttribute = Object.prototype.hasOwnProperty.call(
    HTMLImageElement.prototype,
    "setAttribute",
  );
  const originalImageSetAttribute = HTMLImageElement.prototype.setAttribute;
  const fixtureImage =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  let wallpaperImageLoads = 0;
  let wallpaperPreviewLoads = 0;
  const isWallpaperUrl = (value: string) => value.startsWith("/api/auth/wallpaper");
  const trackedPreloadImages = new WeakSet<HTMLImageElement>();
  const trackedPreviewImages = new WeakSet<HTMLImageElement>();
  const previewSrcByImage = new WeakMap<HTMLImageElement, string>();
  const trackWallpaperPreview = (image: HTMLImageElement, value: string) => {
    previewSrcByImage.set(image, value);
    if (!trackedPreviewImages.has(image)) {
      trackedPreviewImages.add(image);
      image.addEventListener("load", () => {
        if (previewSrcByImage.has(image)) wallpaperPreviewLoads += 1;
      });
    }
  };
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    configurable: true,
    enumerable: imageSrc.enumerable,
    get: imageSrc.get,
    set(this: HTMLImageElement, value: string) {
      const nextValue = String(value);
      if (isWallpaperUrl(nextValue)) {
        if (!trackedPreloadImages.has(this)) trackWallpaperPreview(this, nextValue);
        imageSrc.set!.call(this, fixtureImage);
        return;
      }
      previewSrcByImage.delete(this);
      imageSrc.set!.call(this, value);
    },
  });
  HTMLImageElement.prototype.setAttribute = function (
    this: HTMLImageElement,
    qualifiedName: string,
    value: string,
  ) {
    if (qualifiedName.toLowerCase() === "src") {
      const nextValue = String(value);
      if (isWallpaperUrl(nextValue)) {
        if (!trackedPreloadImages.has(this)) trackWallpaperPreview(this, nextValue);
        originalImageSetAttribute.call(this, qualifiedName, fixtureImage);
        return;
      }
      previewSrcByImage.delete(this);
    }
    originalImageSetAttribute.call(this, qualifiedName, value);
  };
  window.Image = function (width?: number, height?: number) {
    const image = new originalImage(width, height);
    trackedPreloadImages.add(image);
    let isWallpaper = false;
    image.addEventListener("load", () => {
      if (isWallpaper) wallpaperImageLoads += 1;
    });
    Object.defineProperty(image, "src", {
      configurable: true,
      get: () => imageSrc.get!.call(image) as string,
      set: (value: string) => {
        isWallpaper = isWallpaperUrl(value);
        imageSrc.set!.call(image, isWallpaper ? fixtureImage : value);
      },
    });
    return image;
  } as unknown as typeof Image;
  const confirm = window.confirm;
  const openDocument = SyncClient.prototype.openDocument;
  SyncClient.prototype.openDocument = async () => {
    throw new Error("Sync disabled in board fixture");
  };
  let userBackground: string | null = null;
  let releaseOldWallpaper = () => {};
  let releaseWallpaperUpload = () => {};
  let wallpaperUploadStarted = false;
  let wallpaperUploadCount = 0;
  let failNextWallpaperPatch = false;
  let wallpaperPatchFailed = false;
  let wallpaperTasksOverride: TaskDto[] | null = null;
  let wallpaperTaskSeq = 0;
  const pendingWallpaperPost: { resolve?: () => void } = {};
  const getPendingWallpaperPost = (): (() => void) | undefined => pendingWallpaperPost.resolve;
  let holdWallpaperRefresh = false;
  let projectBoardGets = 0;
  let summaryBoardGets = 0;
  const pendingProjectBoardRefreshes: Array<() => void> = [];
  const pendingSummaryBoardRefreshes: Array<() => void> = [];
  const flushWallpaperRefreshes = () => {
    while (pendingProjectBoardRefreshes.length > 0) {
      pendingProjectBoardRefreshes.shift()!();
    }
    while (pendingSummaryBoardRefreshes.length > 0) {
      pendingSummaryBoardRefreshes.shift()!();
    }
  };
  const getWallpaperProjectBoard = (): BoardDto =>
    wallpaperTasksOverride
      ? {
          ...projectBoard,
          columns: projectBoard.columns.map((column, index) =>
            index === 0 ? { ...column, tasks: wallpaperTasksOverride! } : column,
          ),
        }
      : projectBoard;
  const getWallpaperSummaryBoard = (): WorkspaceSummaryBoardDto =>
    wallpaperTasksOverride
      ? {
          ...summary,
          columns: getWallpaperProjectBoard().columns.map((column) => ({
            ...column,
            sourceProjectIds: [project.id],
          })),
        }
      : summary;
  window.fetch = async (url, init) => {
    const path = String(url).split("?")[0];
    const user = {
      id: "u",
      email: "u@example.test",
      displayName: "User",
      background: userBackground,
      createdAt: task.createdAt,
    };
    if (path === "/api/auth/me") return Response.json({ user });
    if (path === "/api/auth/wallpaper" && init?.method === "PUT") {
      wallpaperUploadStarted = true;
      wallpaperUploadCount += 1;
      const checksum = wallpaperUploadCount === 1 ? "fixture" : `fixture-${wallpaperUploadCount}`;
      return new Promise<Response>((resolve) => {
        releaseWallpaperUpload = () => {
          userBackground = "upload:user:u";
          resolve(
            Response.json({
              user: { ...user, background: userBackground },
              wallpaper: {
                url: "/api/auth/wallpaper",
                mime: "image/png",
                size: 1,
                checksum,
                updatedAt: task.createdAt,
              },
            }),
          );
        };
      });
    }
    if (path === "/api/auth/wallpaper" && init?.method === "DELETE") {
      userBackground = "none";
      return Response.json({ user: { ...user, background: userBackground } });
    }
    if (path === "/api/auth/profile" && init?.method === "PATCH") {
      const input = JSON.parse(String(init.body)) as { background: string };
      if (failNextWallpaperPatch) {
        failNextWallpaperPatch = false;
        wallpaperPatchFailed = true;
        return Response.json({ error: "server_error" }, { status: 500 });
      }
      userBackground = input.background;
      if (input.background === "sunset") {
        return new Promise<Response>((resolve) => {
          releaseOldWallpaper = () =>
            resolve(Response.json({ user: { ...user, background: "sunset" } }));
        });
      }
      return Response.json({ user: { ...user, background: userBackground } });
    }
    if (path === "/api/workspaces") return Response.json({ workspaces });
    if (path === "/api/workspaces/ws/projects") return Response.json({ projects });
    if (path === "/api/workspaces/other/projects") return Response.json({ projects: [] });
    if (path === "/api/workspaces/ws/summary-board") {
      summaryBoardGets += 1;
      const response = () => Response.json({ board: getWallpaperSummaryBoard() });
      if (holdWallpaperRefresh) {
        return new Promise<Response>((resolve) => {
          pendingSummaryBoardRefreshes.push(() => resolve(response()));
        });
      }
      return response();
    }
    if (path === "/api/projects/9/permissions") return Response.json({ permissions: editor });
    if (path === "/api/projects/9/columns") return Response.json({ columns });
    if (path === "/api/projects/9/fields") return Response.json({ fields });
    if (path === "/api/task-fields/batch") {
      return Response.json({ fieldValuesByTask: summary.fieldValuesByTask });
    }
    if (path === "/api/projects/9/board") {
      projectBoardGets += 1;
      const response = () => Response.json({ board: getWallpaperProjectBoard() });
      if (holdWallpaperRefresh) {
        return new Promise<Response>((resolve) => {
          pendingProjectBoardRefreshes.push(() => resolve(response()));
        });
      }
      return response();
    }
    if (path === "/api/projects/9/tasks" && init?.method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}")) as {
        readonly title?: string;
        readonly columnId?: string;
      };
      wallpaperTaskSeq += 1;
      const columnId = body.columnId ?? "col-1";
      const created: TaskDto = {
        ...task,
        id: `wallpaper-created-${wallpaperTaskSeq}`,
        humanId: `P9-C${wallpaperTaskSeq}`,
        projectId: project.id,
        title: body.title ?? "Wallpaper regression",
        columnId,
        status: columnId,
        position: wallpaperTasksOverride?.length ?? 0,
      };
      return new Promise<Response>((resolve) => {
        pendingWallpaperPost.resolve = () => {
          wallpaperTasksOverride = wallpaperTasksOverride
            ? [...wallpaperTasksOverride, created]
            : [created];
          resolve(Response.json({ task: created }));
        };
      });
    }
    return new Response(null, { status: 503 });
  };
  const selectWorkspaceView = async (summary: boolean) => {
    if (mobile && !find(".sidebar").classList.contains("open")) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    const label = summary ? "Сводная" : project.name;
    find(`.sidebar [aria-label="${label}"]`).click();
    await settle();
  };
  try {
    root.render(<App />);
    for (let i = 0; i < 60 && !document.querySelector(".summary-board-workspace"); i++) {
      await frame();
    }
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Открыть профиль и настройки"]').click();
    await settle();
    find("#settings-nav-appearance").click();
    await settle();
    find('[aria-label="Цвет карточек по умолчанию: Светлая"]').click();
    find('[aria-label="Цвет колонок по умолчанию: Тёмная"]').click();
    await settle();
    assert(
      localStorage.getItem("kanset.defaultCardColor") === "surface-light",
      "card surface token not stored",
    );
    assert(
      localStorage.getItem("kanset.defaultColumnColor") === "surface-dark",
      "column surface token not stored",
    );
    assert(
      document.documentElement.dataset.defaultCardSurface === "light" &&
        document.documentElement.dataset.defaultColumnSurface === "dark" &&
        !document.documentElement.style.getPropertyValue("--default-card-color") &&
        !document.documentElement.style.getPropertyValue("--default-column-color"),
      "surface default leaked into css color property",
    );
    find('[aria-label="Цвет карточек по умолчанию"] .column-color-clear').click();
    find('[aria-label="Цвет колонок по умолчанию"] .column-color-clear').click();
    await settle();
    assert(
      localStorage.getItem("kanset.defaultCardColor") === null &&
        localStorage.getItem("kanset.defaultColumnColor") === null &&
        !document.documentElement.dataset.defaultCardSurface &&
        !document.documentElement.dataset.defaultColumnSurface,
      "theme reset did not clear surface defaults",
    );
    find('[aria-label="Цвет карточек по умолчанию: Синий"]').click();
    find('[aria-label="Цвет колонок по умолчанию: Зелёный"]').click();
    await settle();
    assert(localStorage.getItem("kanset.defaultCardColor") === "#3e63dd", "card color not stored");
    assert(
      localStorage.getItem("kanset.defaultColumnColor") === "#30a46c",
      "column color not stored",
    );
    for (const [label, theme] of [
      ["Светлая", "light"],
      ["Тёмная", "dark"],
      ["Системная", window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"],
      ["Светлая", "light"],
    ] as const) {
      find(`.theme-switcher [aria-label="${label}"]`).click();
      await settle();
      assert(document.documentElement.dataset.theme === theme, `theme ${label} not applied`);
    }
    const panelButtons = document.querySelectorAll<HTMLButtonElement>(".appearance-mode-option");
    for (const [index, mode] of ["solid", "translucent", "transparent"].entries()) {
      panelButtons[index]!.click();
      await settle();
      assert(
        document.documentElement.dataset.panelAppearance === mode,
        `panel ${mode} not applied`,
      );
    }
    for (const [label, expected] of [
      ["Светлая", "rgba(255, 255, 255, 0.8)"],
      ["Тёмная", "rgba(15, 23, 42, 0.74)"],
    ] as const) {
      find(`.theme-switcher [aria-label="${label}"]`).click();
      await settle();
      for (const selector of mobile
        ? [".sidebar", ".mobile-topbar"]
        : [".sidebar", ".summary-compact-header"]) {
        assert(
          getComputedStyle(find(selector)).backgroundColor === expected,
          `${selector} background in ${label}`,
        );
      }
    }
    find('.theme-switcher [aria-label="Светлая"]').click();
    await settle();
    const colorToggle = find('.settings-section-block input[type="checkbox"]') as HTMLInputElement;
    colorToggle.click();
    await settle();
    assert(document.documentElement.dataset.columnColors === "off", "column colors not disabled");
    const cardToggles = Array.from(document.querySelectorAll<HTMLLabelElement>(".checkbox"));
    const projectToggle = cardToggles
      .find((item) => item.textContent?.includes("Показывать проект"))
      ?.querySelector("input");
    assert(Boolean(projectToggle?.checked), "card project default");
    projectToggle!.click();
    await settle();
    assert(document.documentElement.dataset.cardProject === "off", "card project not disabled");
    assert(document.documentElement.dataset.cardCode === "on", "card code changed");
    assert(
      Boolean(document.querySelector(".summary-board-workspace .human-id")),
      "summary code hidden with project disabled",
    );
    assert(
      !document.querySelector(".summary-board-workspace .project-chip"),
      "summary project rendered with project disabled",
    );
    assert(
      Boolean(document.querySelector(".summary-board-workspace .card-top")),
      "summary card-top missing with code enabled",
    );
    projectToggle!.click();
    await settle();
    for (const label of ["Показывать код задачи", "Показывать проект"]) {
      const toggle = cardToggles
        .find((item) => item.textContent?.includes(label))
        ?.querySelector("input");
      assert(Boolean(toggle?.checked), `${label} default`);
      toggle!.click();
      await settle();
      if (label === "Показывать код задачи") {
        assert(document.documentElement.dataset.cardCode === "off", "card code not disabled");
        assert(document.documentElement.dataset.cardProject === "on", "card project changed");
        assert(
          !document.querySelector(".summary-board-workspace .human-id"),
          "summary code rendered with code disabled",
        );
        assert(
          Boolean(document.querySelector(".summary-board-workspace .project-chip")),
          "summary project hidden with code disabled",
        );
        assert(
          Boolean(document.querySelector(".summary-board-workspace .card-top")),
          "summary card-top missing with project enabled",
        );
      }
    }
    await settle();
    assert(document.documentElement.dataset.cardCode === "off", "card code not disabled");
    assert(document.documentElement.dataset.cardProject === "off", "card project not disabled");
    const oldPreset = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".wallpaper-swatch"),
    ).find((button) => button.textContent?.includes("Закат"));
    assert(Boolean(oldPreset), "old wallpaper preset missing");
    oldPreset!.click();
    await settle();
    find('[aria-label="Закрыть настройки"]').click();
    await settle();
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Открыть профиль и настройки"]').click();
    await settle();
    find("#settings-nav-appearance").click();
    await settle();
    const preset = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".wallpaper-swatch"),
    ).find((button) => button.textContent?.includes("Северное сияние"));
    assert(Boolean(preset), "wallpaper preset missing");
    preset!.click();
    await settle();
    releaseOldWallpaper();
    for (let i = 0; i < 60 && userBackground !== "aurora"; i++) {
      await frame();
    }
    await settle();
    assert(preset!.getAttribute("aria-pressed") === "true", "stale wallpaper response applied");
    const fileInput = find('[aria-label="Выбрать файл обоев"]') as HTMLInputElement;
    const files = new DataTransfer();
    files.items.add(new File(["a"], "wallpaper.png", { type: "image/png" }));
    fileInput.files = files.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    assert(wallpaperUploadStarted, "wallpaper PUT did not start");
    find('[aria-label="Закрыть настройки"]').click();
    await settle();
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Открыть профиль и настройки"]').click();
    await settle();
    find("#settings-nav-appearance").click();
    await settle();
    const latestPreset = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".wallpaper-swatch"),
    ).find((button) => button.textContent?.includes("Северное сияние"));
    assert(Boolean(latestPreset), "latest wallpaper preset missing");
    latestPreset!.click();
    await settle();
    assert(userBackground === "aurora", "wallpaper PUT wrote before release");
    releaseWallpaperUpload();
    for (let i = 0; i < 60 && userBackground !== "aurora"; i++) {
      await frame();
    }
    await settle();
    assert(userBackground === "aurora", "latest wallpaper not saved on server");
    assert(latestPreset!.getAttribute("aria-pressed") === "true", "latest wallpaper not applied");
    find('[aria-label="Закрыть настройки"]').click();
    await settle();
    const summaryWallpaper = find(".app-wallpaper").style.backgroundImage;
    assert(Boolean(summaryWallpaper), "summary wallpaper missing");
    assert(!document.querySelector(".summary-board-workspace .human-id"), "summary code rendered");
    assert(
      !document.querySelector(".summary-board-workspace .project-chip"),
      "summary project rendered",
    );
    assert(
      !document.querySelector(".summary-board-workspace .card-top"),
      "empty summary card-top rendered",
    );
    assert(
      Boolean(document.querySelector(".summary-board-workspace .card-title")),
      "summary card title missing",
    );
    assert(
      Boolean(document.querySelector(".summary-board-workspace .card-meta")),
      "summary card metadata missing",
    );
    await selectWorkspaceView(false);
    for (
      let i = 0;
      i < 60 && !document.querySelector("#workspace-tabpanel .task-card .card-meta");
      i++
    ) {
      await frame();
    }
    assert(Boolean(document.querySelector("#workspace-tabpanel .task-card")), "board did not open");
    assert(!document.querySelector("#workspace-tabpanel .human-id"), "board code rendered");
    assert(!document.querySelector("#workspace-tabpanel .project-chip"), "board project rendered");
    assert(
      !document.querySelector("#workspace-tabpanel .card-top"),
      "empty board card-top rendered",
    );
    assert(
      Boolean(document.querySelector("#workspace-tabpanel .card-title")),
      "board card title missing",
    );
    assert(
      Boolean(document.querySelector("#workspace-tabpanel .card-meta")),
      "board card metadata missing",
    );
    assert(
      find(".app-wallpaper").style.backgroundImage === summaryWallpaper,
      "board wallpaper differs",
    );
    root.render(null);
    await settle();
    root.render(<App />);
    for (
      let i = 0;
      i < 60 &&
      (!document.querySelector(".app-shell.has-wallpaper") ||
        !document.querySelector(".summary-board-workspace .task-card"));
      i++
    ) {
      await frame();
    }
    await settle();
    assert(document.documentElement.dataset.theme === "light", "theme lost after remount");
    assert(
      document.documentElement.dataset.panelAppearance === "transparent",
      "panel lost after remount",
    );
    assert(
      document.documentElement.dataset.columnColors === "off",
      "column colors lost after remount",
    );
    assert(document.documentElement.dataset.cardCode === "off", "card code lost after remount");
    assert(
      document.documentElement.dataset.cardProject === "off",
      "card project lost after remount",
    );
    assert(
      !document.querySelector(".summary-board-workspace .human-id"),
      "summary code rendered after remount",
    );
    assert(
      !document.querySelector(".summary-board-workspace .project-chip"),
      "summary project rendered after remount",
    );
    assert(
      !document.querySelector(".summary-board-workspace .card-top"),
      "empty summary card-top rendered after remount",
    );
    assert(
      find(".app-wallpaper").style.backgroundImage === summaryWallpaper,
      "wallpaper lost after remount",
    );
    assert(userBackground === "aurora", "latest wallpaper lost on server after remount");
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Открыть профиль и настройки"]').click();
    await settle();
    find("#settings-nav-appearance").click();
    await settle();
    const failUploadInput = find('[aria-label="Выбрать файл обоев"]') as HTMLInputElement;
    const failUploadFiles = new DataTransfer();
    failUploadFiles.items.add(new File(["b"], "wallpaper-2.png", { type: "image/png" }));
    failUploadInput.files = failUploadFiles.files;
    failUploadInput.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    assert(wallpaperUploadCount === 2, "second wallpaper PUT did not start");
    find('[aria-label="Закрыть настройки"]').click();
    await settle();
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Открыть профиль и настройки"]').click();
    await settle();
    find("#settings-nav-appearance").click();
    await settle();
    failNextWallpaperPatch = true;
    const failingPreset = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".wallpaper-swatch"),
    ).find((button) => button.textContent?.includes("Закат"));
    assert(Boolean(failingPreset), "failing wallpaper preset missing");
    failingPreset!.click();
    await settle();
    assert(userBackground === "aurora", "second wallpaper PUT wrote before release");
    releaseWallpaperUpload();
    for (let i = 0; i < 60 && !wallpaperPatchFailed; i++) {
      await frame();
    }
    await settle();
    for (let i = 0; i < 60 && wallpaperImageLoads < 1; i++) {
      await frame();
    }
    assert(wallpaperImageLoads >= 1, "uploaded wallpaper image did not load");
    const assertUploadedWallpaperActive = async (phase: string, expectedUrl: string) => {
      assert(userBackground === "upload:user:u", `uploaded wallpaper lost on server ${phase}`);
      const deleteUploadButton = Array.from(
        document.querySelectorAll<HTMLButtonElement>("#global-wallpaper-panel button"),
      ).find((button) => button.textContent?.includes("Удалить свои обои"));
      assert(Boolean(deleteUploadButton), `uploaded wallpaper not applied ${phase}`);
      const anyActivePreset = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".wallpaper-swatch"),
      ).some((button) => button.getAttribute("aria-pressed") === "true");
      assert(!anyActivePreset, `preset remained active ${phase}`);
      assert(
        find(".app-wallpaper").style.backgroundImage === `url("${expectedUrl}")`,
        `uploaded wallpaper URL incorrect ${phase}`,
      );
      const previewSelector = '.wallpaper-upload-preview img[alt="Загруженные обои"]';
      for (let i = 0; i < 60; i++) {
        const image = document.querySelector<HTMLImageElement>(previewSelector);
        if (image && image.complete && image.naturalWidth > 0) {
          break;
        }
        await frame();
      }
      const preview = find(previewSelector) as HTMLImageElement;
      assert(preview.complete && preview.naturalWidth > 0, `wallpaper preview not loaded ${phase}`);
      assert(
        previewSrcByImage.get(preview) === expectedUrl,
        `wallpaper preview URL incorrect ${phase}`,
      );
      assert(
        preview.offsetWidth > 0 && preview.offsetHeight > 0,
        `wallpaper preview hidden ${phase}`,
      );
      assert(
        !find("#global-wallpaper-panel").textContent?.includes(
          "Не удалось загрузить превью обоев.",
        ),
        `wallpaper preview error shown ${phase}`,
      );
    };
    assert(wallpaperPatchFailed, "wallpaper PATCH failure did not run");
    assert(
      Boolean(find("#global-wallpaper-panel .banner.error")),
      "failed wallpaper PATCH error missing",
    );
    await assertUploadedWallpaperActive("after failed PATCH", "/api/auth/wallpaper?v=fixture-2");
    assert(wallpaperPreviewLoads >= 1, "uploaded wallpaper preview did not load");
    const previousImageLoads = wallpaperImageLoads;
    const previousPreviewLoads = wallpaperPreviewLoads;
    root.render(null);
    await settle();
    root.render(<App />);
    for (
      let i = 0;
      i < 60 && !document.querySelector("#workspace-tabpanel .task-card, .summary-board-workspace");
      i++
    ) {
      await frame();
    }
    await settle();
    for (let i = 0; i < 60 && wallpaperImageLoads === previousImageLoads; i++) {
      await frame();
    }
    assert(wallpaperImageLoads > previousImageLoads, "wallpaper image did not load after remount");
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Открыть профиль и настройки"]').click();
    await settle();
    find("#settings-nav-appearance").click();
    await settle();
    assert(
      find('[aria-label="Цвет карточек по умолчанию: Синий"]').getAttribute("aria-pressed") ===
        "true" &&
        find('[aria-label="Цвет колонок по умолчанию: Зелёный"]').getAttribute("aria-pressed") ===
          "true",
      "default colors lost after remount",
    );
    for (const [label, theme] of [
      ["Тёмная", "dark"],
      ["Светлая", "light"],
    ] as const) {
      find(`.theme-switcher [aria-label="${label}"]`).click();
      await settle();
      assert(document.documentElement.dataset.theme === theme, `theme ${label} not applied`);
      await assertUploadedWallpaperActive(`after remount in ${theme}`, "/api/auth/wallpaper");
    }
    assert(
      wallpaperPreviewLoads > previousPreviewLoads,
      "wallpaper preview did not load after remount",
    );
    const invalidFileInput = find('[aria-label="Выбрать файл обоев"]') as HTMLInputElement;
    const invalidFiles = new DataTransfer();
    invalidFiles.items.add(new File(["x"], "bad.gif", { type: "image/gif" }));
    invalidFileInput.files = invalidFiles.files;
    invalidFileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    assert(wallpaperUploadCount === 2, "invalid wallpaper started PUT");
    assert(
      Boolean(find("#global-wallpaper-panel .banner.error")),
      "invalid wallpaper error missing",
    );
    assert(
      !find("#global-wallpaper-panel").textContent?.includes("bad.gif"),
      "invalid wallpaper filename shown",
    );
    const validFileInput = find('[aria-label="Выбрать файл обоев"]') as HTMLInputElement;
    const validFiles = new DataTransfer();
    validFiles.items.add(new File(["c"], "good.png", { type: "image/png" }));
    validFileInput.files = validFiles.files;
    validFileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    assert(wallpaperUploadCount === 3, "third wallpaper PUT did not start");
    assert(
      !find("#global-wallpaper-panel").textContent?.includes("good.png"),
      "filename shown before upload succeeded",
    );
    releaseWallpaperUpload();
    for (let i = 0; i < 60 && !document.querySelector(".wallpaper-upload-filename"); i++) {
      await frame();
    }
    await settle();
    assert(
      find(".wallpaper-upload-filename").textContent?.includes("good.png") === true,
      "uploaded filename missing",
    );
    await assertUploadedWallpaperActive("after valid upload", "/api/auth/wallpaper?v=fixture-3");
    const savedWallpaperTheme = document.documentElement.dataset.theme;
    const makeWallpaperTask = (index: number): TaskDto => ({
      ...task,
      id: `wallpaper-fixture-${index}`,
      humanId: `P9-${index + 1}`,
      title: "Wallpaper regression",
      projectId: project.id,
      columnId: "col-1",
      status: "col-1",
      position: index,
    });
    const firstColumnTaskCount = (boardSelector: string): number => {
      const column = document.querySelector(`${boardSelector} .board-column`);
      return column ? column.querySelectorAll(".task-card").length : -1;
    };
    const loadWallpaperTasks = async (isSummary: boolean, count: number) => {
      const boardSelector = isSummary ? ".summary-board-workspace" : "#workspace-tabpanel";
      wallpaperTasksOverride = Array.from({ length: count }, (_, index) =>
        makeWallpaperTask(index),
      );
      await selectWorkspaceView(!isSummary);
      await selectWorkspaceView(isSummary);
      for (let i = 0; i < 60; i += 1) {
        const sidebarOpen = mobile && find(".sidebar").classList.contains("open");
        if (firstColumnTaskCount(boardSelector) === count && !sidebarOpen) break;
        await frame();
      }
      await settle();
      assert(
        firstColumnTaskCount(boardSelector) === count,
        "wallpaper fixture did not render expected task count",
      );
      window.scrollTo(0, 0);
      await settle();
    };
    const prepareThresholdCount = async (isSummary: boolean): Promise<number> => {
      await loadWallpaperTasks(isSummary, 1);
      const boardSelector = isSummary ? ".summary-board-workspace" : "#workspace-tabpanel";
      const column = find(`${boardSelector} .board-column`);
      const card = column.querySelector<HTMLElement>(".task-card")!;
      const cardsContainer = column.querySelector<HTMLElement>(".column-cards")!;
      const cardGap = Number.parseFloat(getComputedStyle(cardsContainer).rowGap) || 8;
      const step = card.getBoundingClientRect().height + cardGap;
      const mainPaddingBottom =
        Number.parseFloat(getComputedStyle(find(".app-main")).paddingBottom) || 0;
      const freeSpace =
        document.documentElement.clientHeight -
        column.getBoundingClientRect().bottom -
        mainPaddingBottom;
      let count = Math.max(1, 1 + Math.floor(freeSpace / step));
      let overflowedOnce = false;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await loadWallpaperTasks(isSummary, count);
        if (document.documentElement.scrollHeight > document.documentElement.clientHeight) {
          assert(count > 1, "single task already overflows viewport for threshold check");
          overflowedOnce = true;
          count -= 1;
          continue;
        }
        if (overflowedOnce) break;
        count += 1;
      }
      assert(
        overflowedOnce &&
          document.documentElement.scrollHeight <= document.documentElement.clientHeight,
        "threshold fixture could not find exact scroll boundary",
      );
      return count;
    };
    find('[aria-label="Закрыть настройки"]').click();
    await settle();
    try {
      await loadWallpaperTasks(false, 24);
      const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
      const scrollbarProfile = new URLSearchParams(window.location.search).get("scrollbar");
      assert(
        scrollbarProfile === null ||
          scrollbarProfile === "classic" ||
          scrollbarProfile === "overlay",
        "unknown scrollbar profile",
      );
      const classicScrollbar =
        scrollbarProfile === "classic" || (scrollbarProfile === null && scrollbarWidth > 0);
      if (classicScrollbar) {
        assert(scrollbarWidth > 0, "classic scrollbar profile requires a classic scrollbar");
      } else {
        assert(scrollbarWidth === 0, "overlay scrollbar profile requires an overlay scrollbar");
      }
      if (mobile) {
        const fixture = document.createElement("div");
        fixture.style.cssText = "position: fixed; top: 0; left: 0; visibility: hidden";
        fixture.innerHTML =
          '<div class="app-shell"><main class="app-main"><div class="board-scroll"></div></main></div>';
        document.body.append(fixture);
        try {
          const fixtureBoard = fixture.querySelector<HTMLElement>(".board-scroll")!;
          const measure = (reserved: number) => {
            fixture.style.width = `calc(100vw - ${reserved}px)`;
            return fixtureBoard.getBoundingClientRect();
          };
          const fullWidth = measure(0).width;
          const fixtureMain = fixture.querySelector<HTMLElement>(".app-main")!;
          const paddingLeft = Number.parseFloat(getComputedStyle(fixtureMain).paddingLeft);
          const safeRight = Number.parseFloat(getComputedStyle(fixtureMain).paddingRight) - 14;
          assert(
            Math.abs(fullWidth - (window.innerWidth - paddingLeft - 14 - safeRight)) <= 1,
            "mobile board has an extra right reserve without a scrollbar",
          );
          const classicWidth = measure(17).width;
          assert(
            Math.abs(classicWidth - (fullWidth - 3)) <= 1,
            "17px scrollbar exceeds available mobile board width",
          );
          const wideBoard = measure(30);
          assert(
            wideBoard.right <= window.innerWidth - 30 + 1 &&
              Math.abs(wideBoard.width - (fullWidth - 16)) <= 1,
            "wide scrollbar exceeds available mobile board width",
          );
        } finally {
          fixture.remove();
        }
      }
      for (const theme of ["light", "dark"]) {
        document.documentElement.dataset.theme = theme;
        for (const isSummary of [false, true]) {
          const boardSelector = isSummary ? ".summary-board-workspace" : "#workspace-tabpanel";
          for (const scenario of ["threshold", "scroll"] as const) {
            const beforeCount =
              scenario === "threshold" ? await prepareThresholdCount(isSummary) : 24;
            if (scenario === "scroll") {
              await loadWallpaperTasks(isSummary, beforeCount);
              assert(
                document.documentElement.scrollHeight > document.documentElement.clientHeight,
                "long board fixture did not overflow",
              );
              window.scrollTo(0, 40);
              await settle();
              assert(window.scrollY > 0, "long board fixture did not scroll");
            }
            const wallpaper = find(".app-wallpaper");
            assert(
              wallpaper.style.backgroundImage === 'url("/api/auth/wallpaper?v=fixture-3")',
              "uploaded wallpaper missing during composer regression",
            );
            const wallpaperRect = wallpaper.getBoundingClientRect();
            const wallpaperStyle = getComputedStyle(wallpaper);
            const wallpaperPosition = wallpaperStyle.backgroundPosition;
            const wallpaperImage = wallpaperStyle.backgroundImage;
            const viewportWidth = window.innerWidth;
            const initialScrollbarWidth = viewportWidth - document.documentElement.clientWidth;
            const expectedScrollY = window.scrollY;
            const boardScroll = find(`${boardSelector} .board-scroll`);
            const columns = boardScroll.querySelectorAll<HTMLElement>(".board-column");
            const lastColumn = columns[columns.length - 1];
            assert(Boolean(lastColumn), "last board column missing");
            const originalScrollLeft = boardScroll.scrollLeft;
            boardScroll.scrollLeft +=
              lastColumn!.getBoundingClientRect().left - boardScroll.getBoundingClientRect().left;
            await settle();
            const checkRightEdge = () => {
              const boardRect = boardScroll.getBoundingClientRect();
              const currentColumns = boardScroll.querySelectorAll<HTMLElement>(".board-column");
              const currentLastColumn = currentColumns[currentColumns.length - 1];
              assert(Boolean(currentLastColumn), "last board column missing");
              const lastColumnRect = currentLastColumn!.getBoundingClientRect();
              const visibleRight = document.documentElement.clientWidth;
              const main = find(".app-main");
              const mainRight = main.getBoundingClientRect().right;
              const mainPaddingRight = Number.parseFloat(getComputedStyle(main).paddingRight);
              assert(
                boardRect.left >= -1 &&
                  boardRect.right <= visibleRight + 1 &&
                  boardRect.right <= viewportWidth + 1 &&
                  Math.abs(boardRect.right - (mainRight - mainPaddingRight)) <= 1,
                "board bounds exceed the viewport",
              );
              assert(
                lastColumnRect.left >= boardRect.left - 1 &&
                  lastColumnRect.right <= boardRect.right + 1,
                "last board column is clipped at the right edge",
              );
              const lastCard = currentLastColumn!.querySelector<HTMLElement>(".task-card");
              assert(Boolean(lastCard), "last board column card missing");
              const lastCardRect = lastCard!.getBoundingClientRect();
              assert(
                lastCardRect.left >= boardRect.left - 1 &&
                  lastCardRect.right <= boardRect.right + 1 &&
                  lastCardRect.left >= 0 &&
                  lastCardRect.right <= visibleRight + 1,
                "last board card is clipped at the right edge",
              );
            };
            checkRightEdge();
            boardScroll.scrollLeft = originalScrollLeft;
            await settle();
            const geometrySelectors = [
              ["board-scroll", `${boardSelector} .board-scroll`],
              ["board", `${boardSelector} .board`],
              ["column", `${boardSelector} .board-column`],
              ["card", `${boardSelector} .task-card`],
            ] as const;
            const readContentGeometry = () =>
              geometrySelectors.map(([name, selector]) => {
                const rect = find(selector).getBoundingClientRect();
                return { name, left: rect.left, right: rect.right, width: rect.width };
              });
            const baselineGeometry = readContentGeometry();
            const desktopHeader = mobile
              ? null
              : find(isSummary ? ".summary-compact-header" : ".project-workspace > .topbar");
            const desktopActions = mobile || isSummary ? null : find(".topbar-actions");
            const baselineHeader = desktopHeader?.getBoundingClientRect();
            const baselineActions = desktopActions?.getBoundingClientRect();
            assert(
              wallpaperStyle.backgroundSize === "cover",
              "wallpaper background-size is not cover",
            );
            const checkWallpaper = (phase: string) => {
              const active = document.querySelector<HTMLElement>(".app-wallpaper");
              assert(active === wallpaper, `wallpaper element remounted during ${phase}`);
              const rect = wallpaper.getBoundingClientRect();
              const style = getComputedStyle(wallpaper);
              const clientWidth = document.documentElement.clientWidth;
              const shellRect = find(".app-shell").getBoundingClientRect();
              assert(
                rect.left === wallpaperRect.left &&
                  rect.top === wallpaperRect.top &&
                  rect.width === wallpaperRect.width &&
                  rect.height === wallpaperRect.height &&
                  rect.top === 0 &&
                  rect.bottom === window.innerHeight &&
                  rect.left === 0 &&
                  rect.right === viewportWidth &&
                  rect.width === viewportWidth &&
                  window.innerWidth === viewportWidth &&
                  getComputedStyle(document.documentElement).scrollbarGutter === "auto" &&
                  document.documentElement.scrollWidth <= clientWidth &&
                  document.body.scrollWidth <= clientWidth &&
                  document.documentElement.scrollWidth <= viewportWidth &&
                  Math.abs(shellRect.left) <= 1 &&
                  Math.abs(shellRect.width - clientWidth) <= 1 &&
                  window.scrollY === expectedScrollY &&
                  style.backgroundSize === "cover" &&
                  style.backgroundImage === wallpaperImage &&
                  style.backgroundPosition === wallpaperPosition,
                `wallpaper geometry or scroll changed during ${phase}`,
              );
              const geometry = readContentGeometry();
              const currentScrollbarWidth = viewportWidth - clientWidth;
              const paddingBudget = mobile ? 14 : 24;
              const widthChange =
                Math.max(0, initialScrollbarWidth - paddingBudget) -
                Math.max(0, currentScrollbarWidth - paddingBudget);
              for (const baseline of baselineGeometry) {
                const current = geometry.find((item) => item.name === baseline.name);
                assert(Boolean(current), `content geometry missing during ${phase}`);
                const expectedChange =
                  baseline.name === "board-scroll" || baseline.name === "board" || mobile
                    ? widthChange
                    : 0;
                assert(
                  Math.abs(current!.left - baseline.left) <= 1 &&
                    Math.abs(current!.right - baseline.right - expectedChange) <= 1 &&
                    Math.abs(current!.width - baseline.width - expectedChange) <= 1,
                  `content geometry changed during ${phase} (${baseline.name})`,
                );
              }
              const boardBounds = boardScroll.getBoundingClientRect();
              assert(
                boardBounds.left >= -1 && boardBounds.right <= clientWidth + 1,
                `board exceeds available width during ${phase}`,
              );
              if (mobile) {
                const header = find(".mobile-topbar").getBoundingClientRect();
                assert(
                  Math.abs(header.left) <= 1 && Math.abs(header.right - clientWidth) <= 1,
                  `mobile header does not fill the available width during ${phase}`,
                );
              } else if (desktopHeader && baselineHeader) {
                const header = desktopHeader.getBoundingClientRect();
                const headerChange = initialScrollbarWidth - currentScrollbarWidth;
                assert(
                  Math.abs(header.right - baselineHeader.right - headerChange) <= 1 &&
                    Math.abs(header.width - baselineHeader.width - headerChange) <= 1,
                  `desktop header geometry changed during ${phase}`,
                );
                if (desktopActions && baselineActions) {
                  const actions = desktopActions.getBoundingClientRect();
                  assert(
                    Math.abs(actions.right - baselineActions.right - widthChange) <= 1 &&
                      Math.abs(actions.width - baselineActions.width) <= 1,
                    `desktop header actions moved during ${phase}`,
                  );
                }
              }
            };
            const watcher: { active: boolean; phase: string; error: unknown } = {
              active: true,
              phase: "composer open",
              error: null,
            };
            const watchFrames = () => {
              if (!watcher.active) return;
              try {
                checkWallpaper(watcher.phase);
              } catch (error) {
                watcher.error = error;
                watcher.active = false;
                return;
              }
              requestAnimationFrame(watchFrames);
            };
            requestAnimationFrame(watchFrames);
            try {
              const label = `${theme}-${isSummary ? "summary" : "project"}-${scenario}`;
              const addLabel = "Добавить задачу в начало колонки Входящие";
              const addSelector = `${boardSelector} [aria-label="${addLabel}"]`;
              watcher.phase = `${label} open`;
              find(addSelector).click();
              await settle();
              checkWallpaper(watcher.phase);

              watcher.phase = `${label} cancel`;
              find(`${boardSelector} [aria-label="Отменить добавление задачи"]`).click();
              await settle();
              checkWallpaper(watcher.phase);

              watcher.phase = `${label} reopen`;
              find(addSelector).click();
              await settle();
              checkWallpaper(watcher.phase);

              setInput(find(`${boardSelector} .column-composer input`), "Wallpaper regression");
              await settle();
              const boardGetsBefore = isSummary ? summaryBoardGets : projectBoardGets;
              pendingWallpaperPost.resolve = undefined;
              watcher.phase = `${label} post pending`;
              find(`${boardSelector} .column-composer button[type="submit"]`).click();
              for (let i = 0; i < 60 && !pendingWallpaperPost.resolve; i += 1) {
                await frame();
              }
              assert(
                Boolean(pendingWallpaperPost.resolve),
                `creation POST did not start (${label})`,
              );
              await frame();
              checkWallpaper(watcher.phase);

              watcher.phase = `${label} refresh pending`;
              holdWallpaperRefresh = true;
              const releasePost = getPendingWallpaperPost();
              if (!releasePost) throw new Error(`creation POST callback missing (${label})`);
              pendingWallpaperPost.resolve = undefined;
              releasePost();
              const pendingRefreshes = isSummary
                ? pendingSummaryBoardRefreshes
                : pendingProjectBoardRefreshes;
              for (let i = 0; i < 60; i += 1) {
                const currentGets = isSummary ? summaryBoardGets : projectBoardGets;
                if (currentGets > boardGetsBefore && pendingRefreshes.length > 0) break;
                await frame();
              }
              assert(
                (isSummary ? summaryBoardGets : projectBoardGets) > boardGetsBefore &&
                  pendingRefreshes.length > 0,
                `board GET refresh did not start (${label})`,
              );
              await frame();
              await frame();
              checkWallpaper(watcher.phase);

              watcher.phase = `${label} refresh settle`;
              holdWallpaperRefresh = false;
              flushWallpaperRefreshes();
              for (let i = 0; i < 60; i += 1) {
                const composerOpen = Boolean(
                  document.querySelector(`${boardSelector} .column-composer`),
                );
                if (firstColumnTaskCount(boardSelector) === beforeCount + 1 && !composerOpen) {
                  break;
                }
                await frame();
              }
              await settle();
              checkWallpaper(watcher.phase);
              assert(
                firstColumnTaskCount(boardSelector) === beforeCount + 1,
                `created card missing (${label})`,
              );
              assert(
                !document.querySelector(`${boardSelector} .column-composer`),
                `composer did not close (${label})`,
              );
              if (scenario === "threshold") {
                assert(
                  document.documentElement.scrollHeight > document.documentElement.clientHeight,
                  `task insertion did not cross scroll threshold (${label})`,
                );
                if (classicScrollbar) {
                  assert(
                    initialScrollbarWidth === 0 &&
                      window.innerWidth - document.documentElement.clientWidth > 0,
                    `classic scrollbar did not appear after threshold (${label})`,
                  );
                } else {
                  assert(
                    window.innerWidth - document.documentElement.clientWidth === 0,
                    `overlay scrollbar consumed layout width (${label})`,
                  );
                }
              }
              watcher.active = false;
              if (watcher.error) throw watcher.error;
              const currentColumns = boardScroll.querySelectorAll<HTMLElement>(".board-column");
              const currentLastColumn = currentColumns[currentColumns.length - 1];
              assert(Boolean(currentLastColumn), "last board column missing after creation");
              boardScroll.scrollLeft +=
                currentLastColumn!.getBoundingClientRect().left -
                boardScroll.getBoundingClientRect().left;
              await settle();
              checkRightEdge();
              boardScroll.scrollLeft = originalScrollLeft;
              await settle();
              if (scenario === "threshold" && classicScrollbar && !mobile) {
                await loadWallpaperTasks(isSummary, beforeCount);
                assert(
                  window.innerWidth - document.documentElement.clientWidth === 0,
                  `classic scrollbar did not disappear after resetting fixture (${label})`,
                );
                const header = find(
                  isSummary ? ".summary-compact-header" : ".project-workspace > .topbar",
                ).getBoundingClientRect();
                const restoredWallpaper = find(".app-wallpaper").getBoundingClientRect();
                assert(
                  Boolean(baselineHeader) &&
                    Math.abs(header.right - baselineHeader!.right) <= 1 &&
                    Math.abs(header.width - baselineHeader!.width) <= 1 &&
                    restoredWallpaper.right === wallpaperRect.right &&
                    restoredWallpaper.width === wallpaperRect.width &&
                    window.scrollY === expectedScrollY,
                  `desktop header or wallpaper did not return after scrollbar removal (${label})`,
                );
                if (baselineActions) {
                  const actions = find(".topbar-actions").getBoundingClientRect();
                  assert(
                    Math.abs(actions.right - baselineActions.right) <= 1 &&
                      Math.abs(actions.width - baselineActions.width) <= 1,
                    `desktop header actions did not return after scrollbar removal (${label})`,
                  );
                }
              }
            } finally {
              watcher.active = false;
              holdWallpaperRefresh = false;
              pendingWallpaperPost.resolve = undefined;
              flushWallpaperRefreshes();
            }
            if (watcher.error) throw watcher.error;
          }
        }
      }
      if (classicScrollbar) {
        document.documentElement.dataset.theme = "dark";
        await loadWallpaperTasks(false, 24);
        assert(
          document.documentElement.scrollHeight > document.documentElement.clientHeight,
          "classic scrollbar fixture did not overflow the document",
        );
        const classicScrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
        assert(
          classicScrollbarWidth > 0,
          "classic desktop scrollbar did not appear for the long document",
        );
        const docClientWidth = document.documentElement.clientWidth;
        const wallpaper = find(".app-wallpaper").getBoundingClientRect();
        assert(
          wallpaper.left === 0 &&
            wallpaper.right === window.innerWidth &&
            wallpaper.width === window.innerWidth &&
            Math.abs(wallpaper.top) <= 1 &&
            Math.abs(wallpaper.bottom - window.innerHeight) <= 1,
          "wallpaper does not cover the classic scrollbar edge",
        );
        const shell = find(".app-shell").getBoundingClientRect();
        assert(
          Math.abs(shell.left) <= 1 && Math.abs(shell.width - docClientWidth) <= 1,
          "layout exceeds the available width with a classic scrollbar",
        );
        assert(
          document.documentElement.scrollWidth <= docClientWidth &&
            document.body.scrollWidth <= docClientWidth,
          "classic scrollbar causes horizontal overflow",
        );
        const boardScroll = find("#workspace-tabpanel .board-scroll");
        const boardBounds = boardScroll.getBoundingClientRect();
        assert(
          boardBounds.left >= -1 && boardBounds.right <= docClientWidth + 1,
          "board is clipped by the classic scrollbar",
        );
        const boardColumns = boardScroll.querySelectorAll<HTMLElement>(".board-column");
        const lastBoardColumn = boardColumns[boardColumns.length - 1];
        assert(Boolean(lastBoardColumn), "classic scrollbar board column missing");
        boardScroll.scrollLeft += lastBoardColumn!.getBoundingClientRect().left - boardBounds.left;
        await settle();
        const lastColumnBounds = lastBoardColumn!.getBoundingClientRect();
        const lastColumnCard = lastBoardColumn!.querySelector<HTMLElement>(".task-card");
        assert(Boolean(lastColumnCard), "classic scrollbar board card missing");
        const lastCardBounds = lastColumnCard!.getBoundingClientRect();
        assert(
          lastColumnBounds.left >= boardBounds.left - 1 &&
            lastColumnBounds.right <= boardBounds.right + 1 &&
            lastCardBounds.left >= boardBounds.left - 1 &&
            lastCardBounds.right <= boardBounds.right + 1 &&
            lastCardBounds.right <= docClientWidth + 1,
          "last board column or card is clipped with a classic scrollbar",
        );
        boardScroll.scrollLeft = 0;
        window.scrollTo(0, 0);
        await settle();
      }
      const headerChromeTheme = document.documentElement.dataset.theme;
      const headerChromeAppearance = document.documentElement.getAttribute("data-panel-appearance");
      try {
        window.dispatchEvent(new Event("offline"));
        for (
          let i = 0;
          i < 30 && !document.querySelector(".app-main .banner.pwa-offline-banner");
          i++
        ) {
          await frame();
        }
        await settle();
        assert(
          Boolean(document.querySelector(".app-main .banner.pwa-offline-banner")),
          "offline banner missing for header geometry check",
        );
        for (const theme of ["light", "dark"]) {
          document.documentElement.dataset.theme = theme;
          for (const appearance of ["solid", "translucent", "transparent"]) {
            document.documentElement.dataset.panelAppearance = appearance;
            for (const isSummary of [false, true]) {
              await selectWorkspaceView(isSummary);
              await settle();
              if (mobile && find(".sidebar").classList.contains("open")) {
                find(".sidebar-close").click();
                await settle();
              }
              window.scrollTo(0, 0);
              await settle();
              const label = `header chrome ${theme}/${appearance}/${
                isSummary ? "summary" : "project"
              }`;
              assert(
                Boolean(document.querySelector(".app-shell.has-wallpaper")),
                `${label}: wallpaper shell missing`,
              );
              const banner = find(".app-main .banner.pwa-offline-banner");
              const bannerRect = banner.getBoundingClientRect();
              assert(
                bannerRect.left >= 0 && bannerRect.right <= innerWidth + 1,
                `${label}: banner overflows viewport`,
              );
              if (mobile) {
                const mobileTop = find(".mobile-topbar").getBoundingClientRect();
                assert(
                  Math.abs(mobileTop.top) <= 1,
                  `${label}: mobile topbar top ${mobileTop.top}`,
                );
                assert(
                  bannerRect.top >= mobileTop.bottom - 1,
                  `${label}: banner overlaps mobile topbar`,
                );
                continue;
              }
              const header = find(
                isSummary ? ".summary-compact-header" : ".project-workspace > .topbar",
              );
              assertHeaderChrome(label, header);
              const headerRect = header.getBoundingClientRect();
              assert(
                bannerRect.top >= headerRect.bottom - 1,
                `${label}: banner overlaps merged header`,
              );
              const content = find(
                isSummary
                  ? ".summary-board-workspace .board-column"
                  : ".project-workspace .board-scroll",
              );
              assert(
                content.getBoundingClientRect().top >= bannerRect.bottom - 1,
                `${label}: content overlaps banner`,
              );
            }
          }
        }
      } finally {
        window.dispatchEvent(new Event("online"));
        for (
          let i = 0;
          i < 30 && document.querySelector(".app-main .banner.pwa-offline-banner");
          i++
        ) {
          await frame();
        }
        await settle();
        if (headerChromeTheme === undefined) delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = headerChromeTheme;
        if (headerChromeAppearance === null)
          document.documentElement.removeAttribute("data-panel-appearance");
        else document.documentElement.dataset.panelAppearance = headerChromeAppearance;
        window.scrollTo(0, 0);
        await settle();
      }
    } finally {
      wallpaperTasksOverride = null;
      holdWallpaperRefresh = false;
      pendingWallpaperPost.resolve = undefined;
      flushWallpaperRefreshes();
      if (savedWallpaperTheme === undefined) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = savedWallpaperTheme;
      window.scrollTo(0, 0);
      await settle();
      if (mobile && !find(".sidebar").classList.contains("open")) {
        find('[aria-label="Открыть боковую панель"]').click();
        await settle();
      }
      find('[aria-label="Открыть профиль и настройки"]').click();
      await settle();
      find("#settings-nav-appearance").click();
      await settle();
    }
    const deleteTrigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>("#global-wallpaper-panel button"),
    ).find((button) => button.textContent?.includes("Удалить свои обои"));
    assert(Boolean(deleteTrigger), "delete uploaded wallpaper button missing");
    deleteTrigger!.click();
    await settle();
    const confirmDelete = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".wallpaper-upload-confirm button"),
    ).find((button) => button.textContent?.trim() === "Удалить");
    assert(Boolean(confirmDelete), "confirm delete wallpaper button missing");
    confirmDelete!.click();
    for (let i = 0; i < 60 && userBackground !== "none"; i++) {
      await frame();
    }
    await settle();
    assert(userBackground === "none", "deleted wallpaper not saved as none");
    assert(
      !document.querySelector(".wallpaper-upload-filename"),
      "uploaded filename remained after delete",
    );
    assert(
      !document.querySelector(".wallpaper-upload-preview"),
      "uploaded preview remained after delete",
    );
    find('[aria-label="Закрыть настройки"]').click();
    await settle();
    await selectWorkspaceView(true);
    await settle();
    root.render(null);
    await settle();
    for (const key of [
      "kanset.theme",
      "kanset.panelAppearance",
      "kanset.columnColors",
      "kanset.cardCode",
      "kanset.cardProject",
      "kanset.defaultCardColor",
      "kanset.defaultColumnColor",
    ]) {
      localStorage.removeItem(key);
    }
    userBackground = null;
    root.render(<App />);
    for (const isSummary of [true, false]) {
      const selector = isSummary ? ".summary-board-workspace" : "#workspace-tabpanel";
      for (let i = 0; i < 60 && !document.querySelector(`${selector} .task-card`); i++) {
        await frame();
      }
      await settle();
      assert(document.documentElement.dataset.cardCode === "on", "card code default lost");
      assert(document.documentElement.dataset.cardProject === "on", "card project default lost");
      if (isSummary) {
        const sidebar = assertSidebarOrder();
        const assertCreateButtons = () => {
          for (const label of ["Создать командное пространство", "Создать проект"]) {
            const button = sidebar.querySelector<HTMLElement>(`[aria-label="${label}"]`);
            assert(Boolean(button), `${label} missing`);
            const rect = button!.getBoundingClientRect();
            const icon = button!.querySelector("svg")?.getBoundingClientRect();
            assert(rect.width >= 44 && rect.height >= 44, `${label} hit area too small`);
            assert(icon?.width === 16 && icon.height === 16, `${label} icon size wrong`);
          }
        };
        if (mobile) {
          find('[aria-label="Открыть боковую панель"]').click();
          await settle();
          assert(sidebar.classList.contains("open"), "mobile sidebar drawer did not open");
          assert(getComputedStyle(sidebar).visibility === "visible", "mobile sidebar hidden");
          assertCreateButtons();
          for (const label of SIDEBAR_TOOL_LABELS) {
            const item = sidebar.querySelector<HTMLElement>(`[aria-label="${label}"]`);
            assert(
              Boolean(item && item.offsetWidth > 0 && item.offsetHeight > 0),
              `mobile sidebar item hidden: ${label}`,
            );
          }
          for (const menuLabel of SIDEBAR_TOOL_MENU_LABELS) {
            const trigger = sidebar.querySelector<HTMLElement>(`[aria-label="${menuLabel}"]`);
            assert(Boolean(trigger?.offsetWidth), `mobile tool menu hidden: ${menuLabel}`);
          }
          find(".sidebar-close").click();
          await settle();
          assert(!sidebar.classList.contains("open"), "mobile sidebar drawer did not close");
        } else {
          assertCreateButtons();
          for (const menuLabel of SIDEBAR_TOOL_MENU_LABELS) {
            const trigger = sidebar.querySelector<HTMLElement>(`[aria-label="${menuLabel}"]`);
            assert(Boolean(trigger?.offsetWidth), `expanded tool menu hidden: ${menuLabel}`);
          }
          const summaryMenuBtn = sidebar.querySelector<HTMLButtonElement>(
            '[aria-label="Действия раздела Сводная"]',
          )!;
          if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
            assert(
              getComputedStyle(summaryMenuBtn).opacity === "0",
              "expanded tool more button visible without hover/focus",
            );
            summaryMenuBtn.focus();
            assert(
              getComputedStyle(summaryMenuBtn).opacity === "1",
              "focused tool more button stayed invisible",
            );
          }
          assert(
            Boolean(
              sidebar.querySelector<HTMLElement>(
                '.sidebar-projects [aria-label^="Действия проекта"]',
              )?.offsetWidth,
            ),
            "expanded project menu hidden",
          );
          for (const selector of [".sidebar-search-trigger", ".sidebar-item.active"]) {
            const item = sidebar.querySelector<HTMLElement>(selector);
            assert(Boolean(item), `sidebar icon missing: ${selector}`);
            item!.style.transition = "none";
          }
          find(".sidebar-collapse").click();
          await settle();
          assert(sidebar.classList.contains("collapsed"), "sidebar did not collapse");
          assert(
            Math.abs(
              find(".summary-compact-header").getBoundingClientRect().left -
                sidebar.getBoundingClientRect().right,
            ) <= 1,
            "desktop summary header not flush with collapsed sidebar",
          );
          for (const selector of [".sidebar-search-trigger", ".sidebar-item.active"]) {
            const item = sidebar.querySelector<HTMLElement>(selector);
            assert(Boolean(item), `collapsed sidebar icon missing: ${selector}`);
            const style = getComputedStyle(item!);
            assert(style.backgroundColor === "rgba(0, 0, 0, 0)", `${selector} has background`);
            assert(style.borderTopColor === "rgba(0, 0, 0, 0)", `${selector} has border`);
          }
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
          for (const menuLabel of SIDEBAR_TOOL_MENU_LABELS) {
            assert(
              Boolean(
                sidebar.querySelector<HTMLElement>(`[aria-label="${menuLabel}"]`)?.offsetWidth,
              ),
              `tool menu not restored after expand: ${menuLabel}`,
            );
          }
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
        !document.querySelector('[aria-label="Колонки"]'),
        "obsolete project Columns menu still rendered",
      );
      assert(
        !document.querySelector('[aria-label="Колонки сводной"]'),
        "obsolete summary Columns menu still rendered",
      );
      assert(
        !document.querySelector(`${selector} .board-column .column-header .chip.done`),
        "done chip rendered in column header",
      );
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
      const originalTheme = document.documentElement.dataset.theme;
      window.scrollTo(0, 0);
      for (const theme of ["light", "dark"]) {
        document.documentElement.dataset.theme = theme;
        assert(
          !document.querySelector('[aria-label="Вкладки пространства"]'),
          "workspace tabs rendered",
        );
        if (mobile) {
          const headerBottom = find(".mobile-topbar").getBoundingClientRect().bottom;
          const columnTop = find(`${selector} .board-column`).getBoundingClientRect().top;
          assert(columnTop >= headerBottom && columnTop - headerBottom <= 16, "board gap");
          if (isSummary) {
            assert(
              getComputedStyle(find(".summary-compact-header")).display === "none",
              "mobile summary header shown",
            );
          } else {
            assert(
              getComputedStyle(find(".project-workspace > .topbar")).display === "none",
              "mobile project topbar shown",
            );
          }
        } else {
          const header = find(isSummary ? ".summary-compact-header" : ".topbar");
          assertHeaderChrome(`desktop ${isSummary ? "summary" : "project"} ${theme}`, header);
          if (!isSummary) {
            assert(
              header.querySelector(".breadcrumb")?.textContent?.trim() === project.prefix,
              `project header breadcrumb should keep only prefix in ${theme}`,
            );
            assert(
              !header.textContent?.includes("ws /") && !header.textContent?.includes("ws "),
              `project header kept workspace context in ${theme}`,
            );
          }
          const content = find(
            isSummary ? `${selector} .board-column` : ".project-workspace .board-scroll",
          );
          const gap = content.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
          assert(gap >= 0 && gap <= 16, `desktop board gap in ${theme}`);
        }
      }
      if (originalTheme === undefined) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = originalTheme;
      assert(column.width > 0 && card.top < innerHeight, "first card off screen");
      assert(visibleCards >= 1, "no visible cards in viewport");
      assert(document.documentElement.scrollWidth <= innerWidth, "page overflow");
      if (mobile) {
        const header = find(".mobile-topbar").getBoundingClientRect();
        assert(header.height >= 48 && header.height <= 52, "header height");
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
        assertCardStickerFit(find(`${selector} .task-card`), 6);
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
              find(".bottom-sheet").textContent?.includes("Колонки сводной") !== true,
              "obsolete summary columns action kept",
            );
            await goBack();
            assert(!document.querySelector(".bottom-sheet"), "summary actions Back");
          });
          const filterTrigger = find(".mobile-topbar .filter-trigger-btn");
          filterTrigger.click();
          await settle();
          setInput(find('.filter-dialog input[type="search"]'), "filter regression");
          await settle();
          find(".filter-dialog .filter-actions .primary").click();
          await settle();
          assert(filterTrigger.classList.contains("has-active"), "summary filter not active");
          filterTrigger.blur();
          filterTrigger.style.transition = "none";
          assert(!filterTrigger.matches(":hover"), "filter trigger unexpectedly hovered");
          assert(
            getComputedStyle(filterTrigger).backgroundColor === "rgba(0, 0, 0, 0)",
            "active mobile filter has background",
          );
          filterTrigger.click();
          await settle();
          setInput(find('.filter-dialog input[type="search"]'), "");
          await settle();
          find(".filter-dialog .filter-actions .primary").click();
          await settle();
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
        await selectWorkspaceView(true);
        await settle();
        assert(
          find('[aria-label="Название новой колонки"]') === newColInput &&
            newColInput.value === "Unsaved column",
          "project/summary switch lost unsaved column name",
        );
        if (mobile) {
          assert(
            find(".sidebar").classList.contains("open"),
            "sidebar closed after cancelled switch",
          );
          find(".sidebar-close").click();
          await settle();
          assert(!find(".sidebar").classList.contains("open"), "sidebar did not close");
        }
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
      await selectWorkspaceView(!isSummary);
      assert(find(".column-composer input") === draft, "navigation lost draft");
      window.confirm = () => true;
      await selectWorkspaceView(!isSummary);
      const targetLabel = isSummary ? project.name : "Сводная";
      assert(
        find(`.sidebar [aria-label="${targetLabel}"]`).classList.contains("active"),
        "confirmed navigation blocked",
      );
    }
  } finally {
    root.render(null);
    await settle();
    SyncClient.prototype.openDocument = openDocument;
    window.fetch = originalFetch;
    window.Image = originalImage;
    Object.defineProperty(HTMLImageElement.prototype, "src", imageSrc);
    if (hadOwnImageSetAttribute) {
      HTMLImageElement.prototype.setAttribute = originalImageSetAttribute;
    } else {
      delete (
        HTMLImageElement.prototype as {
          setAttribute?: HTMLImageElement["setAttribute"];
        }
      ).setAttribute;
    }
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
  let personalProjects: ProjectDto[] = [];
  const personalColumns: ColumnDto[] = [
    {
      id: "pers-col-1",
      name: "К выполнению",
      workspaceId: "personal",
      projectId: "pers-p1",
      position: 0,
      color: null,
      isDoneColumn: false,
      hidden: false,
      createdAt: task.createdAt,
      updatedAt: task.createdAt,
    },
    {
      id: "pers-col-done",
      name: "Готово",
      workspaceId: "personal",
      projectId: "pers-p1",
      position: 1,
      color: null,
      isDoneColumn: true,
      hidden: false,
      createdAt: task.createdAt,
      updatedAt: task.createdAt,
    },
  ];
  const personalTasks: TaskDto[] = [];
  const personalColumnGroups = (): BoardGroupDto[] =>
    personalColumns.map((column) =>
      makeGroup({
        id: column.id,
        key: column.id,
        title: column.name,
        position: column.position,
        isDone: column.isDoneColumn,
        tasks: column.id === "pers-col-1" ? [...personalTasks] : [],
      }),
    );
  const personalNotes: Array<{
    id: string;
    workspaceId: string;
    projectId: string | null;
    title: string;
    body: string;
    pinned: boolean;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
  }> = [];
  const personalPlaces: Array<{
    id: string;
    workspaceId: string;
    name: string;
    address: string | null;
    lat: number | null;
    lon: number | null;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
  }> = [];
  const personalPermissions: ProjectPermissionsDto = {
    ...permissions,
    workspaceId: "personal",
    projectId: "pers-p1",
    workspaceRole: "owner",
    workspaceAdmin: true,
  };
  window.fetch = async (url, init) => {
    const path = String(url).split("?")[0];
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === "/api/auth/me") {
      return Response.json({
        user: {
          id: "u",
          email: "u@example.test",
          displayName: "User",
          background: null,
          createdAt: task.createdAt,
        },
      });
    }
    if (path === "/api/workspaces") return Response.json({ workspaces: [personalWorkspace] });
    if (path === "/api/workspaces/personal/projects" && method === "GET") {
      return Response.json({ projects: personalProjects });
    }
    if (path === "/api/workspaces/personal/projects" && method === "POST") {
      const input = JSON.parse(String(init?.body ?? "{}")) as { name?: string; prefix?: string };
      const created: ProjectDto = {
        id: "pers-p1",
        workspaceId: "personal",
        name: input.name ?? "Личный проект",
        prefix: input.prefix ?? "PRS",
        color: null,
        icon: null,
        description: null,
        background: null,
        archivedAt: null,
        boardSettings: { defaultGroupField: "status", doneColumnId: null },
        createdAt: task.createdAt,
        updatedAt: task.createdAt,
      };
      personalProjects = [created];
      return Response.json({ project: created }, { status: 201 });
    }
    if (path === "/api/projects/pers-p1/permissions") {
      return Response.json({ permissions: personalPermissions });
    }
    if (path === "/api/projects/pers-p1/columns") {
      return Response.json({ columns: personalColumns });
    }
    if (path === "/api/projects/pers-p1/fields") {
      return Response.json({ fields: [] });
    }
    if (path === "/api/projects/pers-p1/views") {
      return Response.json({ views: [] });
    }
    if (path === "/api/task-fields/batch") {
      return Response.json({ fieldValuesByTask: {} });
    }
    if (path === "/api/projects/pers-p1/board") {
      return Response.json({
        board: {
          projectId: "pers-p1",
          boardSettings: { defaultGroupField: "status", doneColumnId: null },
          groupBy: "status",
          columns: personalColumnGroups(),
          members: [
            {
              workspaceId: "personal",
              userId: "u",
              email: "u@example.test",
              displayName: "User",
              role: "owner",
              createdAt: task.createdAt,
            },
          ],
          tags: [],
          fieldSettings: [],
          fieldValuesByTask: {},
        },
      });
    }
    if (path === "/api/projects/pers-p1/tasks" && method === "GET") {
      return Response.json({
        tasks: [...personalTasks],
        total: personalTasks.length,
        limit: 500,
        offset: 0,
      });
    }
    if (path === "/api/projects/pers-p1/notes" && method === "GET") {
      const notes = personalNotes.filter((note) => note.projectId === "pers-p1");
      return Response.json({ notes, total: notes.length, limit: 100, offset: 0 });
    }
    if (path === "/api/projects/pers-p1/tasks" && method === "POST") {
      const input = JSON.parse(String(init?.body ?? "{}")) as { title?: string; columnId?: string };
      const createdTask: TaskDto = {
        ...task,
        id: `pers-t-${personalTasks.length + 1}`,
        projectId: "pers-p1",
        humanId: `PRS-${personalTasks.length + 1}`,
        title: input.title ?? "Личная задача",
        status: input.columnId ?? "pers-col-1",
        columnId: input.columnId ?? "pers-col-1",
        dueDate: new Date().toISOString().slice(0, 10),
        createdBy: "u",
      };
      personalTasks.push(createdTask);
      return Response.json({ task: createdTask }, { status: 201 });
    }
    if (path === "/api/workspaces/personal/members") {
      return Response.json({
        members: [
          {
            workspaceId: "personal",
            userId: "u",
            email: "u@example.test",
            displayName: "User",
            role: "owner",
            createdAt: task.createdAt,
          },
        ],
      });
    }
    if (path === "/api/workspaces/personal/tags") {
      return Response.json({ tags: [] });
    }
    if (path === "/api/workspaces/personal/fields") {
      return Response.json({ fields: [] });
    }
    if (path === "/api/workspaces/personal/views") {
      return Response.json({ views: [] });
    }
    if (path === "/api/workspaces/personal/tasks") {
      return Response.json({
        tasks: [...personalTasks],
        total: personalTasks.length,
        limit: 500,
        offset: 0,
      });
    }
    if (path === "/api/me/tasks") {
      return Response.json({
        tasks: [...personalTasks],
        total: personalTasks.length,
        limit: 25,
        offset: 0,
      });
    }
    if (path === "/api/workspaces/personal/notes" && method === "GET") {
      return Response.json({
        notes: [...personalNotes],
        total: personalNotes.length,
        limit: 100,
        offset: 0,
      });
    }
    if (path === "/api/workspaces/personal/notes" && method === "POST") {
      const createdNote = {
        id: `pers-note-${personalNotes.length + 1}`,
        workspaceId: "personal",
        projectId: null,
        title: "Личная заметка",
        body: "",
        pinned: false,
        createdBy: "u",
        createdAt: task.createdAt,
        updatedAt: task.createdAt,
        archivedAt: null,
      };
      personalNotes.push(createdNote);
      return Response.json({ note: createdNote }, { status: 201 });
    }
    if (
      path?.startsWith("/api/notes/") &&
      (path.endsWith("/links") || path.endsWith("/backlinks"))
    ) {
      return Response.json({ links: [] });
    }
    if (path === "/api/maps/config") {
      return Response.json({ enabled: false, geocoderEnabled: false, tilesUrl: null });
    }
    if (path === "/api/workspaces/personal/places" && method === "GET") {
      return Response.json({
        places: [...personalPlaces],
        total: personalPlaces.length,
        limit: 20,
        offset: 0,
      });
    }
    if (path === "/api/workspaces/personal/places" && method === "POST") {
      const input = JSON.parse(String(init?.body ?? "{}")) as {
        name?: string;
        address?: string | null;
      };
      const createdPlace = {
        id: `pers-place-${personalPlaces.length + 1}`,
        workspaceId: "personal",
        name: input.name ?? "Дом",
        address: input.address ?? null,
        lat: null,
        lon: null,
        createdBy: "u",
        createdAt: task.createdAt,
        updatedAt: task.createdAt,
      };
      personalPlaces.push(createdPlace);
      return Response.json({ place: createdPlace }, { status: 201 });
    }
    if (path === "/api/calendar/feed-tokens") {
      return Response.json({ tokens: [] });
    }
    if (path === "/api/calendar/subscriptions") {
      return Response.json({ subscriptions: [] });
    }
    if (path === "/api/calendar/events") {
      return Response.json({
        events: personalTasks.map((item) => ({
          id: `task:${item.id}`,
          kind: "task",
          title: `${item.humanId} ${item.title}`,
          start: `${item.dueDate ?? new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
          end: `${item.dueDate ?? new Date().toISOString().slice(0, 10)}T23:59:59.000Z`,
          allDay: true,
          description: null,
          location: null,
          taskId: item.id,
          completedAt: null,
          projectId: item.projectId,
          workspaceId: "personal",
          subscriptionId: null,
          color: null,
          url: null,
        })),
        warnings: [],
      });
    }
    if (path === "/api/me/notifications") {
      return Response.json({ notifications: [], unreadCount: 0, total: 0 });
    }
    if (path === "/api/workspaces/personal/summary-board") {
      return Response.json({
        board: {
          workspaceId: "personal",
          columns: personalProjects.length === 0 ? [] : personalColumnGroups(),
          projects: personalProjects.map((proj) => ({
            ...proj,
            permissions: personalPermissions,
            columns: personalColumns,
          })),
          tags: [],
          fieldSettingsByProject: {},
          fieldValuesByTask: {},
        },
      });
    }
    if (path === "/api/workspaces/personal/access-matrix") {
      return Response.json({
        workspaceId: "personal",
        canManage: true,
        projects: personalProjects.map((proj) => ({
          id: proj.id,
          name: proj.name,
          color: proj.color,
          icon: proj.icon,
          prefix: proj.prefix,
          archivedAt: proj.archivedAt,
          roles: [],
        })),
        members: [
          {
            userId: "u",
            email: "u@example.test",
            displayName: "User",
            role: "owner",
            status: "active",
            createdAt: task.createdAt,
            access: [],
          },
        ],
      });
    }
    return new Response(null, { status: 503 });
  };
  const narrowDesktop = !mobile && innerWidth <= 1024;
  const assertReachable = (element: HTMLElement, label: string) => {
    if (!narrowDesktop) return;
    const rect = element.getBoundingClientRect();
    assert(
      rect.width > 0 &&
        rect.height > 0 &&
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight,
      `${label}: clipped by viewport`,
    );
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    assert(Boolean(hit && element.contains(hit)), `${label}: covered by another element`);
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
  const headingStyles: { label: string; values: string[] }[] = [];
  const headingProperties = ["font-size", "font-weight", "line-height", "color"];
  const assertHeadingTypography = (heading: HTMLElement) => {
    const style = getComputedStyle(heading);
    headingStyles.push({
      label: heading.textContent ?? "",
      values: headingProperties.map((property) => style.getPropertyValue(property)),
    });
  };
  const assertPersonalPageHeader = async (label: string, title: string) => {
    window.scrollTo(0, 0);
    await settle();
    const header = find(".project-workspace > .topbar, .my-tasks-view > .topbar");
    assert(
      header.querySelector("h1.project-title")?.textContent?.trim() === title,
      `${label}: heading changed`,
    );
    assertHeadingTypography(header.querySelector<HTMLElement>("h1")!);
    assert(!header.querySelector(".breadcrumb"), `${label}: workspace breadcrumb kept`);
    assertNoPersonalWorkspaceName(label, header);
    assertHeaderChrome(label, header);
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

    // Create a project in Personal and create a task on its board
    const createPersProjectBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".onboarding-card button"),
    ).find((button) => button.textContent?.trim() === "Создать проект");
    assert(Boolean(createPersProjectBtn), "personal empty project create button missing");
    createPersProjectBtn!.click();
    await settle();
    setInput(find('input[aria-label="Название проекта"]'), "Личный проект");
    await settle();
    find('.onboarding-form button[type="submit"]').click();
    for (
      let i = 0;
      i < 60 && !document.querySelector('[aria-label^="Добавить задачу в начало"]');
      i++
    ) {
      await frame();
    }
    await settle();
    find('[aria-label^="Добавить задачу в начало"]').click();
    await settle();
    const personalTaskInput = find(".column-composer input");
    setInput(personalTaskInput, "Личная задача");
    await settle();
    find('.column-composer button[type="submit"]').click();
    for (let i = 0; i < 60 && !document.body.textContent?.includes("Личная задача"); i++) {
      await frame();
    }
    assert(
      Boolean(document.body.textContent?.includes("Личная задача")),
      "personal task not created on board",
    );
    window.scrollTo(0, 0);
    await settle();
    const personalProjectHeader = find(".project-workspace > .topbar");
    assert(
      personalProjectHeader.querySelector("h1")?.textContent?.trim() === "Личный проект",
      "personal project heading changed",
    );
    assert(
      personalProjectHeader.querySelector(".breadcrumb")?.textContent?.trim() === "PRS",
      "personal project breadcrumb should keep only prefix",
    );
    assertNoPersonalWorkspaceName("personal project", personalProjectHeader);
    assert(
      personalProjectHeader.querySelectorAll('[role="tab"]').length === 4,
      "personal project tabs missing",
    );
    assertHeadingTypography(personalProjectHeader.querySelector<HTMLElement>("h1")!);
    assert(!document.querySelector(".board-toolbar"), "obsolete board toolbar rendered");
    if (mobile) {
      assertHeadingTypography(find(".mobile-topbar strong"));
      assert(
        Boolean(document.querySelector(".mobile-columns-slot .filter-trigger-btn")),
        "mobile filter missing",
      );
      find('.mobile-columns-slot [aria-label="Действия проекта"]').click();
      await settle();
      assert(
        document.querySelectorAll(".filter-trigger-btn").length === 1,
        "mobile project mounted duplicate filter triggers",
      );
      for (const label of ["Сортировка", "Группировка", "Дополнительные действия"]) {
        assert(
          Boolean(document.querySelector(`.project-mobile-actions [aria-label="${label}"]`)),
          `${label}: mobile action missing`,
        );
      }
      const sheet = find('.bottom-sheet[aria-label="Действия проекта"]');
      const summaries = Array.from(
        sheet.querySelectorAll<HTMLElement>(".project-mobile-actions summary"),
      );
      const focusable = Array.from(sheet.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) =>
          element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden",
      );
      assert(summaries.length === 3, "mobile menu summaries missing");
      for (const summary of summaries) {
        const index = focusable.indexOf(summary);
        assert(index >= 0 && index < focusable.length - 1, "summary missing from focus order");
        summary.focus();
        const tabEvent = new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          cancelable: true,
        });
        summary.dispatchEvent(tabEvent);
        assert(!tabEvent.defaultPrevented, "focus trap intercepted Tab on summary");
        assert(document.activeElement === summary, "focus trap moved focus from summary");
        focusable[index + 1]!.focus();
        assert(document.activeElement === focusable[index + 1], "next action cannot receive focus");
      }
      assert(
        document.querySelectorAll(".project-mobile-actions [aria-pressed]").length === 4,
        "mobile tabs missing",
      );
      find('.bottom-sheet[aria-label="Действия проекта"] .sheet-close').click();
      await settle();
      assert(
        getComputedStyle(personalProjectHeader).display === "none",
        "personal project topbar shown on mobile",
      );
      assert(
        find(".mobile-topbar strong").textContent?.trim() === "Личный проект",
        "personal project mobile title changed",
      );
    } else {
      assertHeaderChrome("personal project", personalProjectHeader);
      for (const selector of [
        ".filter-trigger-btn",
        ".board-sort-menu",
        ".board-group-menu",
        '[aria-label="Дополнительные действия"]',
      ]) {
        assert(
          Boolean(personalProjectHeader.querySelector(selector)),
          `${selector}: topbar action missing`,
        );
        assertReachable(
          find(
            `.project-workspace > .topbar ${selector}${selector.includes("-menu") ? " summary" : ""}`,
          ),
          selector,
        );
      }
      for (const tab of personalProjectHeader.querySelectorAll<HTMLElement>('[role="tab"]')) {
        assertReachable(tab, "project tab");
      }
      const gap =
        find(".project-workspace .board-scroll").getBoundingClientRect().top -
        personalProjectHeader.getBoundingClientRect().bottom;
      assert(gap >= 0 && gap <= 16, "narrow desktop board gap");
    }

    const filterTrigger = find(
      mobile ? ".mobile-columns-slot .filter-trigger-btn" : ".topbar .filter-trigger-btn",
    );
    filterTrigger.click();
    await settle();
    assertReachable(find(".filter-dialog"), "filter popover bounds");
    assertReachable(find('.filter-dialog input[type="search"]'), "filter popover");
    setInput(find('.filter-dialog input[type="search"]'), "Личная задача");
    await settle();
    find(".filter-dialog .filter-actions .primary").click();
    await settle();
    assert(Boolean(filterTrigger.querySelector(".filter-badge")), "filter badge missing");
    if (mobile) {
      find('.mobile-columns-slot [aria-label="Действия проекта"]').click();
      await settle();
    }
    const toolsSelector = mobile ? ".project-mobile-actions" : ".project-workspace > .topbar";
    const filterChip = find(`${toolsSelector} .active-filter-chips [aria-label^="Убрать фильтр"]`);
    filterChip.click();
    await settle();
    assert(!filterTrigger.querySelector(".filter-badge"), "filter chip did not clear badge");

    const sortSummary = find(`${toolsSelector} .board-sort-menu summary`);
    sortSummary.click();
    await settle();
    assertReachable(find(`${toolsSelector} .board-sort-menu .toolbar-menu-content`), "sort bounds");
    assertReachable(find(`${toolsSelector} .board-sort-menu select`), "sort popover");
    const sortField = find(`${toolsSelector} .board-sort-menu select`) as HTMLSelectElement;
    const otherField = Array.from(sortField.options).find((option) => option.value !== "position");
    assert(Boolean(otherField), "sort options missing");
    setSelect(sortField, otherField!.value);
    await settle();
    find(`${toolsSelector} .active-filter-chips [aria-label="Сбросить сортировку"]`).click();
    await settle();
    assert(sortField.value === "position", "sort chip did not reset sorting");
    sortSummary.click();
    await settle();

    const groupSummary = find(`${toolsSelector} .board-group-menu summary`);
    groupSummary.click();
    await settle();
    assertReachable(
      find(`${toolsSelector} .board-group-menu .toolbar-menu-content`),
      "group bounds",
    );
    assertReachable(
      find(`${toolsSelector} .board-group-menu [role="menuitemradio"]`),
      "group popover",
    );
    const groupOptions = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        `${toolsSelector} .board-group-menu [role="menuitemradio"]`,
      ),
    );
    const initialGroup = groupOptions.find(
      (option) => option.getAttribute("aria-checked") === "true",
    );
    const otherGroup = groupOptions.find(
      (option) => option.getAttribute("aria-checked") === "false",
    );
    assert(Boolean(initialGroup && otherGroup), "group options missing");
    otherGroup!.click();
    await settle();
    groupSummary.click();
    await settle();
    assert(otherGroup!.getAttribute("aria-checked") === "true", "grouping did not change");
    initialGroup!.click();
    await settle();

    const moreSummary = find(`${toolsSelector} [aria-label="Дополнительные действия"]`);
    moreSummary.click();
    await settle();
    assertReachable(
      find(`${toolsSelector} [aria-label="Дополнительные действия"] + .toolbar-menu-content`),
      "additional actions bounds",
    );
    assertReachable(
      find(
        `${toolsSelector} [aria-label="Дополнительные действия"] + .toolbar-menu-content button`,
      ),
      "additional actions popover",
    );
    assert(
      Array.from(document.querySelectorAll<HTMLButtonElement>(`${toolsSelector} button`)).some(
        (button) => button.textContent?.trim() === "Новая задача (полная форма)",
      ),
      "full task action missing",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    await settle();
    assert(
      !moreSummary.closest<HTMLDetailsElement>("details")?.open,
      "Escape did not close nested menu",
    );
    assert(document.activeElement === moreSummary, "Escape did not restore menu focus");
    if (mobile) {
      assert(
        Boolean(document.querySelector('.bottom-sheet[aria-label="Действия проекта"]')),
        "Escape closed project actions sheet",
      );
      find('.bottom-sheet[aria-label="Действия проекта"] .sheet-close').click();
      await settle();
    }

    for (const [value, label] of [
      ["table", "Таблица"],
      ["calendar", "Календарь"],
      ["notes", "Заметки"],
      ["board", "Доска"],
    ]) {
      if (mobile) {
        find('.mobile-columns-slot [aria-label="Действия проекта"]').click();
        await settle();
        const tab = Array.from(
          document.querySelectorAll<HTMLButtonElement>(".project-mobile-actions [aria-pressed]"),
        ).find((button) => button.textContent?.trim() === label);
        assert(Boolean(tab), `${label}: mobile tab missing`);
        tab!.click();
      } else {
        find(`.topbar [role="tab"][data-tab="${value}"]`).click();
      }
      await settle();
      assert(
        find(`.topbar [role="tab"][data-tab="${value}"]`).getAttribute("aria-selected") === "true",
        `${label}: tab did not switch`,
      );
      assert(!document.querySelector(".board-toolbar"), `${label}: obsolete toolbar rendered`);
      const contentSelector =
        value === "table"
          ? ".table-view .task-row .table-title"
          : value === "calendar"
            ? ".calendar-view .calendar-task-title"
            : value === "notes"
              ? ".notes-list"
              : ".board-scroll";
      for (let i = 0; i < 60; i++) {
        const content = document.querySelector(contentSelector);
        if (content && (value !== "notes" || content.textContent?.includes("Заметок пока нет"))) {
          break;
        }
        await frame();
      }
      const content = find(contentSelector);
      if (value === "table" || value === "calendar") {
        assert(content.textContent?.includes("Личная задача"), `${label}: task did not load`);
      } else if (value === "notes") {
        assert(content.textContent?.includes("Заметок пока нет"), `${label}: notes did not load`);
      }
      assert(!document.querySelector("#workspace-tabpanel .error"), `${label}: content load error`);
    }

    // Open My Tasks, Notes (create note), Places (create place), Calendar (see due task)
    await clickPersonalTool("Мои задачи");
    assert(Boolean(document.querySelector(".my-tasks-view")), "personal my-tasks did not open");
    await assertPersonalPageHeader("personal my tasks", "Мои задачи");
    assert(
      Boolean(document.querySelector('.my-tasks-view input[type="search"]')),
      "personal my tasks actions missing",
    );

    await clickPersonalTool("Заметки");
    for (let i = 0; i < 40 && !document.querySelector(".notes-panel"); i++) {
      await frame();
    }
    assert(Boolean(document.querySelector(".notes-panel")), "personal notes did not open");
    await assertPersonalPageHeader("personal notes", "Заметки");
    const newNoteBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".notes-header button"),
    ).find((button) => button.textContent?.includes("Новая заметка"));
    assert(Boolean(newNoteBtn && !newNoteBtn.disabled), "personal new note button disabled");
    newNoteBtn!.click();
    for (let i = 0; i < 60 && !document.querySelector(".note-title-input"); i++) {
      await frame();
    }
    assert(Boolean(document.querySelector(".note-title-input")), "personal note not created");

    await clickPersonalTool("Места");
    for (let i = 0; i < 40 && !document.querySelector(".places-panel"); i++) {
      await frame();
    }
    assert(Boolean(document.querySelector(".places-panel")), "personal places did not open");
    await assertPersonalPageHeader("personal places", "Места");
    const newPlaceBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".places-header button"),
    ).find((button) => button.textContent?.includes("Новое место"));
    assert(Boolean(newPlaceBtn), "personal new place button missing");
    newPlaceBtn!.click();
    await settle();
    setInput(find("#place-name-input"), "Дом");
    await settle();
    find('.place-editor-modal button[type="submit"]').click();
    for (
      let i = 0;
      i < 60 && !document.querySelector(".places-list")?.textContent?.includes("Дом");
      i++
    ) {
      await frame();
    }
    assert(
      Boolean(document.querySelector(".places-list")?.textContent?.includes("Дом")),
      "personal place not created",
    );

    await clickPersonalTool("Календарь");
    for (let i = 0; i < 40 && !document.querySelector(".workspace-calendar"); i++) {
      await frame();
    }
    assert(
      Boolean(document.querySelector(".workspace-calendar")),
      "personal calendar did not open",
    );
    await assertPersonalPageHeader("personal calendar", "Календарь");
    assert(
      find(".workspace-calendar").textContent?.includes("Настройки календаря") === true,
      "personal calendar actions missing",
    );
    for (
      let i = 0;
      i < 40 &&
      !document.querySelector(".workspace-calendar")?.textContent?.includes("Личная задача");
      i++
    ) {
      await frame();
    }
    assert(
      Boolean(
        document.querySelector(".workspace-calendar")?.textContent?.includes("Личная задача"),
      ),
      "personal calendar task event missing",
    );

    await clickPersonalTool("Участники");
    assert(
      find(".members-workspace-page .project-title").textContent?.trim() === "Участники",
      "personal members did not open",
    );
    await assertPersonalPageHeader("personal members", "Участники");
    assert(
      Boolean(document.querySelector(".members-workspace")),
      "personal members actions missing",
    );
    assert(
      document.title.startsWith("Участники"),
      `personal members document title mismatch: ${document.title}`,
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
    assert(
      Boolean(document.querySelector('.members-workspace input[type="search"]')),
      "personal members search field missing after load",
    );
    assert(
      document.querySelectorAll(".member-card").length === 1 &&
        Boolean(document.querySelector(".member-card")?.textContent?.includes("User")),
      "personal members should show only the owner",
    );
    if (mobile) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    find('[aria-label="Действия раздела Участники"]').click();
    await settle();
    const personalInviteBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    ).find((button) => button.textContent?.trim() === "Пригласить участника");
    assert(
      Boolean(personalInviteBtn?.disabled),
      "personal workspace invite menu item should be disabled",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".sidebar-project-menu"), "personal tool menu survived Escape");
    if (mobile && find(".sidebar").classList.contains("open")) {
      find(".sidebar-close").click();
      await settle();
    }
    await clickPersonalTool("Сводная");
    for (
      let i = 0;
      i < 40 &&
      !document.querySelector(".summary-board-workspace")?.textContent?.includes("Личная задача");
      i++
    ) {
      await frame();
    }
    const summaryBoardEl = document.querySelector(".summary-board-workspace");
    assert(
      summaryBoardEl !== null && Boolean(summaryBoardEl.textContent?.includes("Личная задача")),
      "personal summary did not open with personal task",
    );
    window.scrollTo(0, 0);
    await settle();
    const summaryHeading = find(".summary-compact-title");
    const summaryStyle = getComputedStyle(summaryHeading);
    for (const heading of headingStyles) {
      headingProperties.forEach((property, index) => {
        assert(
          heading.values[index] === summaryStyle.getPropertyValue(property),
          `${heading.label}: ${property} differs from summary`,
        );
      });
    }
    if (mobile) {
      assert(
        find(".mobile-topbar strong").textContent?.trim() === "Сводная",
        "personal summary mobile title changed",
      );
    } else {
      const summaryHeader = find(".summary-compact-header");
      assert(
        summaryHeader.querySelector("h1")?.textContent?.trim() === "Сводная",
        "personal summary heading changed",
      );
      assertNoPersonalWorkspaceName("personal summary", summaryHeader);
      assert(
        Boolean(summaryHeader.querySelector(".summary-column-settings-menu")) &&
          Boolean(summaryHeader.querySelector(".filter-trigger-btn")),
        "personal summary header actions missing",
      );
      assertHeaderChrome("personal summary", summaryHeader);
    }

    const personalCompleteButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="Выполнить задачу PRS-1"]',
    );
    assert(Boolean(personalCompleteButton), "personal summary task completion missing");
    let secondUserPersonalProjectsRequests = 0;
    window.fetch = async (url, init) => {
      const path = String(url).split("?")[0];
      const method = (init?.method ?? "GET").toUpperCase();
      if (path === "/api/auth/me") {
        return Response.json({
          user: {
            id: "u2",
            email: "u2@example.test",
            displayName: "Other",
            background: null,
            createdAt: task.createdAt,
          },
        });
      }
      if (path === "/api/workspaces") {
        return Response.json({ workspaces: [] });
      }
      if (path === "/api/workspaces/personal/projects" && method === "GET") {
        secondUserPersonalProjectsRequests += 1;
        return Response.json({ error: "workspace_not_found" }, { status: 404 });
      }
      if (
        path?.startsWith("/api/workspaces/personal") ||
        path?.startsWith("/api/projects/pers-p1") ||
        path?.startsWith("/api/tasks/")
      ) {
        return Response.json({ error: "workspace_not_found" }, { status: 404 });
      }
      return new Response(null, { status: 403 });
    };
    personalCompleteButton!.click();
    for (
      let i = 0;
      i < 60 &&
      (secondUserPersonalProjectsRequests === 0 ||
        !document
          .querySelector(
            ".summary-board-workspace .state-card.error, .summary-board-workspace .banner.error",
          )
          ?.textContent?.includes("Пространство не найдено."));
      i++
    ) {
      await frame();
    }
    await settle();
    assert(secondUserPersonalProjectsRequests > 0, "second user personal projects request missing");
    assert(
      Boolean(
        document
          .querySelector(".summary-board-workspace")
          ?.textContent?.includes("Пространство не найдено."),
      ),
      "second user personal access error missing",
    );
    assert(
      !document.querySelector(".summary-board-workspace .task-card") &&
        !document.body.textContent?.includes("Личная задача"),
      "second user saw personal tasks",
    );
    root.render(null);
    await settle();
    root.render(<App />);
    for (let i = 0; i < 60 && !document.querySelector(".sidebar-workspaces"); i++) {
      await frame();
    }
    await settle();
    assert(
      !document.querySelector('.sidebar-workspaces [aria-label="Личное"]') &&
        !document.querySelector(".sidebar-workspaces")?.textContent?.includes("Personal"),
      "second user saw personal workspace",
    );
    assert(
      !document.body.textContent?.includes("Личная задача"),
      "second user saw personal tasks after boot",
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
    if (!mobile) {
      const archivedProject: ProjectDto = {
        ...project,
        name: "Очень длинное название архивного проекта ".repeat(12),
        archivedAt: task.createdAt,
      };
      root.render(
        <div style={{ display: "flex", width: "min(901px, 100%)" }}>
          <div style={{ flex: "0 0 240px" }} />
          <main className="app-main">
            <ProjectWorkspace
              project={archivedProject}
              projects={projects}
              workspace={workspaces[0]!}
              refreshToken={0}
              action={null}
              onActionHandled={() => {}}
              onOpenTask={() => {}}
            />
          </main>
        </div>,
      );
      for (
        let i = 0;
        i < 60 &&
        (!document.querySelector(".topbar .filter-trigger-btn") ||
          !document.querySelector(".project-workspace .board-scroll"));
        i++
      ) {
        await frame();
      }
      await settle();
      const header = find(".project-workspace > .topbar");
      const title = find(".project-title-name");
      const badge = find(".project-title .archived");
      const tabs = Array.from(header.querySelectorAll<HTMLElement>('[role="tab"]'));
      const headerRect = header.getBoundingClientRect();
      const badgeRect = badge.getBoundingClientRect();
      assert(title.scrollWidth > title.clientWidth, "long project title was not truncated");
      assert(
        badge.textContent?.trim() === "В архиве" &&
          badgeRect.width > 0 &&
          badgeRect.left >= headerRect.left &&
          badgeRect.right <= headerRect.right,
        "archived project badge clipped",
      );
      assert(
        tabs.length === 4 &&
          tabs.every((tab) => {
            const rect = tab.getBoundingClientRect();
            return rect.width > 0 && rect.left >= headerRect.left && rect.right <= headerRect.right;
          }),
        "archived project tabs clipped",
      );
      const actions = Array.from(
        header.querySelectorAll<HTMLElement>(
          '.filter-trigger-btn, .board-sort-menu summary, .board-group-menu summary, [aria-label="Дополнительные действия"], [role="tab"]',
        ),
      );
      assert(actions.length === 8, "archived project actions missing");
      const rectangles = [badge, ...actions].map((element) => element.getBoundingClientRect());
      for (let i = 0; i < rectangles.length; i++) {
        for (let j = i + 1; j < rectangles.length; j++) {
          const first = rectangles[i]!;
          const second = rectangles[j]!;
          assert(
            first.right <= second.left + 1 ||
              second.right <= first.left + 1 ||
              first.bottom <= second.top + 1 ||
              second.bottom <= first.top + 1,
            "archived project badge, tabs or tools overlap",
          );
        }
      }
      assert(headerRect.height <= 64, "archived project header is not compact");
      const boardGap =
        find(".project-workspace .board-scroll").getBoundingClientRect().top - headerRect.bottom;
      assert(boardGap >= 0 && boardGap <= 16, "archived project board gap");
      assert(header.scrollWidth <= header.clientWidth, "archived project header overflows");
      root.render(null);
      await settle();
    }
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
      find('.project-mobile-actions [aria-label="Дополнительные действия"]').click();
      await settle();
      const action = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".project-mobile-actions button"),
      ).find((button) => button.textContent?.trim() === "Новая задача (полная форма)");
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
      sourceProjectIds: twoProjects.map((item) => item.id),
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
  const confirmState = { calls: 0 };
  const initialManagedCols: ColumnDto[] = [
    {
      id: "mc-1",
      workspaceId: "ws",
      projectId: project.id,
      name: "К выполнению",
      color: null,
      position: 0,
      isDoneColumn: false,
      hidden: false,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    },
    {
      id: "mc-2",
      workspaceId: "ws",
      projectId: project.id,
      name: "В работе",
      color: "#30a46c",
      position: 1,
      isDoneColumn: false,
      hidden: true,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    },
    {
      id: "mc-3",
      workspaceId: "ws",
      projectId: project.id,
      name: "Готово",
      color: null,
      position: 2,
      isDoneColumn: true,
      hidden: false,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    },
  ];
  const ManagedColumnsFixture = () => {
    const [cols, setCols] = useState<ColumnDto[]>(initialManagedCols);
    const groups = [...cols]
      .sort((a, b) => a.position - b.position)
      .map((col) =>
        makeGroup({
          id: col.id,
          key: col.id,
          title: col.name,
          color: col.color,
          position: col.position,
          isDone: col.isDoneColumn,
          hidden: col.hidden,
          tasks: col.id === "mc-1" ? [{ ...task, columnId: col.id, status: col.id }] : [],
        }),
      );
    return (
      <BoardView
        groups={groups}
        groupBy="status"
        members={[]}
        permissionsByProject={{ [task.projectId]: permissions }}
        columnsByProject={{ [task.projectId]: cols.map((col) => ({ id: col.id })) }}
        columns={cols}
        canManageColumns
        userId="u"
        movingTaskId={null}
        onOpenTask={() => {}}
        onMove={() => {}}
        onCreateColumn={async ({ name }) => {
          setCols((current) => [
            ...current,
            {
              ...initialManagedCols[0]!,
              id: `mc-${current.length + 1}`,
              name,
              position: current.length,
              hidden: false,
              isDoneColumn: false,
            },
          ]);
        }}
        onUpdateColumn={async (columnId, input) => {
          setCols((current) =>
            current.map((col) => {
              if (col.id !== columnId) {
                return input.isDoneColumn ? { ...col, isDoneColumn: false } : col;
              }
              return {
                ...col,
                ...(input.name !== undefined ? { name: input.name } : {}),
                ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
                ...(input.isDoneColumn !== undefined ? { isDoneColumn: input.isDoneColumn } : {}),
                ...(input.color !== undefined ? { color: input.color } : {}),
              };
            }),
          );
        }}
        onDeleteColumn={async (columnId) => {
          setCols((current) => current.filter((col) => col.id !== columnId));
        }}
        onReorderColumns={async (columnIds) => {
          const rank = new Map(columnIds.map((id, index) => [id, index]));
          setCols((current) =>
            current.map((col) => ({
              ...col,
              position: rank.get(col.id) ?? col.position,
            })),
          );
        }}
      />
    );
  };
  try {
    root.render(<ManagedColumnsFixture />);
    await settle();
    assert(!document.querySelector('[aria-label="Колонки"]'), "standalone Columns button kept");
    assert(!document.querySelector(".column-header .chip.done"), "done chip kept in header");
    const menuItems = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>(".column-menu .column-menu-item"));
    const findMenuItem = (prefix: string) =>
      menuItems().find((button) => button.textContent?.trim().startsWith(prefix));
    find(".column-menu-trigger").click();
    await settle();
    assert(findMenuItem("Переместить влево")?.disabled === true, "first column move left enabled");
    assert(findMenuItem("Переместить вправо")?.disabled === false, "first move right disabled");
    const showHiddenBtn = findMenuItem("Показать скрытые (1)");
    assert(Boolean(showHiddenBtn), "missing show hidden columns item");
    showHiddenBtn!.click();
    await settle();
    find(".column-hidden-item").click();
    await settle();
    assert(
      document.querySelectorAll(".board-column:not(.column-collapsed)").length === 3,
      "hidden column not restored from column menu",
    );
    const triggers = document.querySelectorAll<HTMLButtonElement>(".column-menu-trigger");
    triggers[triggers.length - 1]!.click();
    await settle();
    assert(findMenuItem("Переместить вправо")?.disabled === true, "last column move right enabled");
    assert(findMenuItem("Снять «готовая»") !== undefined, "missing done toggle in column menu");
    findMenuItem("Снять «готовая»")!.click();
    await settle();
    assert(!document.querySelector(".column-header .chip.done"), "done chip appeared after toggle");
    find(".column-menu-trigger").click();
    await settle();
    findMenuItem("Переместить вправо")!.click();
    await settle();
    const afterStepTitles = Array.from(
      document.querySelectorAll(".board-column .column-header h3"),
    ).map((el) => el.textContent?.trim());
    assert(
      afterStepTitles[0] === "В работе" && afterStepTitles[1] === "К выполнению",
      "column move right failed",
    );
    const dragHandles = document.querySelectorAll<HTMLButtonElement>(".column-drag-handle");
    const colDt = new DataTransfer();
    dragHandles[0]!.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, dataTransfer: colDt }),
    );
    await settle();
    const dropTarget = document.querySelectorAll<HTMLElement>(".board-column")[2]!;
    dropTarget.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: colDt }),
    );
    await settle();
    const afterDragTitles = Array.from(
      document.querySelectorAll(".board-column .column-header h3"),
    ).map((el) => el.textContent?.trim());
    assert(
      afterDragTitles[0] === "К выполнению" && afterDragTitles[2] === "В работе",
      "project column drag-and-drop failed",
    );
    find(".column-menu-trigger").click();
    await settle();
    findMenuItem("Добавить колонку")!.click();
    await settle();
    const inlineAddInput = find(".board-add-column-form input") as HTMLInputElement;
    setInput(inlineAddInput, "Проверка");
    await settle();
    confirmState.calls = 0;
    window.confirm = () => {
      confirmState.calls += 1;
      return false;
    };
    inlineAddInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    assert(confirmState.calls === 1, "inline add Esc confirm count");
    assert(find(".board-add-column-form input") === inlineAddInput, "Esc discarded column draft");
    find(".board-add-column-form button[type='submit']").click();
    await settle();
    assert(
      Array.from(document.querySelectorAll(".board-column .column-header h3")).some(
        (el) => el.textContent?.trim() === "Проверка",
      ),
      "column not created from column menu",
    );
  } finally {
    window.confirm = confirm;
    root.render(null);
    await settle();
  }

  let summaryColumnMutations = 0;
  const summaryStorageKey = "kanset.summaryColumns.u.ws";
  localStorage.removeItem("kanset.summarySelection.u");
  localStorage.removeItem(summaryStorageKey);
  const summaryProjectsFixture: SummaryBoardProjectDto[] = [
    {
      id: "sp-1",
      name: "Alpha",
      prefix: "AL",
      color: "#3e63dd",
      icon: null,
      archivedAt: null,
      permissions: { ...permissions, projectId: "sp-1" },
      columns: [
        {
          id: "sp1-todo",
          name: "To Do",
          color: null,
          position: 0,
          isDoneColumn: false,
          hidden: false,
        },
        {
          id: "sp1-review",
          name: "Review",
          color: null,
          position: 1,
          isDoneColumn: false,
          hidden: false,
        },
        {
          id: "sp1-done",
          name: "Done",
          color: null,
          position: 2,
          isDoneColumn: true,
          hidden: false,
        },
      ],
    },
    {
      id: "sp-2",
      name: "Beta",
      prefix: "BT",
      color: "#30a46c",
      icon: null,
      archivedAt: null,
      permissions: { ...permissions, projectId: "sp-2" },
      columns: [
        {
          id: "sp2-todo",
          name: "To Do",
          color: null,
          position: 0,
          isDoneColumn: false,
          hidden: false,
        },
        {
          id: "sp2-done",
          name: "Done",
          color: null,
          position: 1,
          isDoneColumn: true,
          hidden: false,
        },
      ],
    },
  ];
  let summaryBoardPayload: WorkspaceSummaryBoardDto = {
    workspaceId: "ws",
    columns: [
      {
        id: "name:to do",
        key: "name:to do",
        title: "To Do",
        color: null,
        position: 0,
        isDone: false,
        hidden: false,
        sourceProjectIds: ["sp-1", "sp-2"],
        tasks: [{ ...task, id: "st-1", projectId: "sp-1", columnId: "sp1-todo" }],
      },
      {
        id: "name:review",
        key: "name:review",
        title: "Review",
        color: null,
        position: 1,
        isDone: false,
        hidden: false,
        sourceProjectIds: ["sp-1"],
        tasks: [],
      },
      {
        id: "name:done",
        key: "name:done",
        title: "Done",
        color: null,
        position: 2,
        isDone: true,
        hidden: false,
        sourceProjectIds: ["sp-1", "sp-2"],
        tasks: [{ ...task, id: "st-2", projectId: "sp-2", columnId: "sp2-done" }],
      },
    ],
    projects: summaryProjectsFixture,
    tags: [],
    fieldSettingsByProject: {},
    fieldValuesByTask: {},
  };
  const summaryColSlot = document.createElement("div");
  document.body.append(summaryColSlot);
  let summaryScopeProjects: ProjectDto[] = summaryProjectsFixture.map((item) => ({
    id: item.id,
    name: item.name,
    prefix: item.prefix,
    workspaceId: "ws",
    archivedAt: null,
    background: null,
    color: item.color,
    icon: null,
    description: null,
    boardSettings: { defaultGroupField: "status", doneColumnId: null },
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }));
  window.fetch = async (input, init) => {
    const path = String(input ?? "").split("?")[0] ?? "";
    const method = init?.method ?? "GET";
    if (path.includes("/columns") && method !== "GET") {
      summaryColumnMutations += 1;
    }
    if (path === "/api/workspaces/ws/projects") {
      return Response.json({ projects: summaryScopeProjects });
    }
    if (path === "/api/workspaces/ws/summary-board") {
      return Response.json({ board: summaryBoardPayload });
    }
    if (path === "/api/workspaces/ws/members") {
      return Response.json({ members: [] });
    }
    return new Response(null, { status: 503 });
  };
  const SummaryColumnOrderFixture = ({ version = 0 }: { version?: number }) => {
    const scope = useSummaryScope("u", "ws", [workspaces[0]!], 0, true, true, () => true);
    return (
      <SummaryBoardWorkspace
        scope={scope}
        onSettings={() => {}}
        columnsSlot={summaryColSlot}
        workspace={workspaces[0]!}
        workspaces={[workspaces[0]!]}
        userId="u"
        refreshToken={0}
        columnsVersion={version}
        onOpenTask={() => {}}
        onCreateProject={async () => {}}
      />
    );
  };
  try {
    root.render(<SummaryColumnOrderFixture />);
    for (
      let i = 0;
      i < 60 && document.querySelectorAll(".summary-board-workspace .board-column").length < 2;
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      !document.querySelector('[aria-label="Колонки сводной"]'),
      "standalone summary Columns button kept",
    );
    assert(
      !document.querySelector(".summary-board-workspace .column-header .chip.done"),
      "done chip kept in summary header",
    );
    const summaryTitles = () =>
      Array.from(
        document.querySelectorAll(".summary-board-workspace .board-column .column-header h3"),
      ).map((el) => el.textContent?.trim());
    assert(summaryTitles().join(",") === "To Do,Done", "empty unique column remained visible");
    const doneColumn = Array.from(
      document.querySelectorAll<HTMLElement>(".summary-board-workspace .board-column"),
    ).find((column) => column.querySelector("h3")?.textContent?.trim() === "Done")!;
    const priorTheme = document.documentElement.getAttribute("data-theme");
    const priorAppearance = document.documentElement.getAttribute("data-panel-appearance");
    try {
      for (const theme of ["light", "dark"]) {
        document.documentElement.dataset.theme = theme;
        for (const appearance of ["solid", "translucent", "transparent"]) {
          document.documentElement.dataset.panelAppearance = appearance;
          assert(!doneColumn.style.getPropertyValue("--column-tint"), "done column got a tint");
          assert(
            getComputedStyle(doneColumn.querySelector<HTMLElement>(".column-header")!).boxShadow ===
              "none",
            `done column got an accent in ${theme} ${appearance}`,
          );
        }
      }
    } finally {
      if (priorTheme === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", priorTheme);
      if (priorAppearance === null)
        document.documentElement.removeAttribute("data-panel-appearance");
      else document.documentElement.setAttribute("data-panel-appearance", priorAppearance);
    }
    doneColumn.querySelector<HTMLButtonElement>(".column-menu-trigger")!.click();
    await settle();
    find(".column-menu-item[aria-expanded]").click();
    await settle();
    find('[aria-label="Зелёный"]').click();
    await settle();
    assert(
      doneColumn.style.getPropertyValue("--column-tint") === "#30a46c",
      "done color not applied",
    );
    doneColumn.querySelector<HTMLButtonElement>(".column-menu-trigger")!.click();
    await settle();
    find(".column-menu-item[aria-expanded]").click();
    await settle();
    find(".column-color-clear").click();
    await settle();
    assert(!doneColumn.style.getPropertyValue("--column-tint"), "done color not cleared");
    find(".summary-column-settings-menu summary").click();
    await settle();
    const reviewOption = Array.from(
      document.querySelectorAll<HTMLLabelElement>(".summary-column-settings-panel label"),
    ).find((label) => label.textContent?.includes("Review"));
    assert(Boolean(reviewOption), "hidden unique column missing from settings");
    reviewOption!.querySelector("input")!.click();
    await settle();
    assert(
      summaryTitles().join(",") === "To Do,Review,Done",
      "unexpected initial summary column order",
    );
    find(".summary-board-workspace .column-menu-trigger").click();
    await settle();
    const summaryMenuItems = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>(".column-menu .column-menu-item"));
    const findSummaryItem = (prefix: string) =>
      summaryMenuItems().find((button) => button.textContent?.trim().startsWith(prefix));
    assert(findSummaryItem("Переместить влево")?.disabled === true, "summary move left enabled");
    findSummaryItem("Переместить вправо")!.click();
    await settle();
    assert(summaryTitles().join(",") === "Review,To Do,Done", "summary move right failed");
    root.render(null);
    await settle();
    root.render(<SummaryColumnOrderFixture />);
    for (
      let i = 0;
      i < 60 && document.querySelectorAll(".summary-board-workspace .board-column").length < 3;
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      summaryTitles().join(",") === "Review,To Do,Done",
      "summary column order did not persist across reload",
    );
    find(".summary-board-workspace .column-menu-trigger").click();
    await settle();
    findSummaryItem("Скрыть")!.click();
    await settle();
    assert(summaryTitles().join(",") === "To Do,Done", "summary hide column failed");
    find(".summary-board-workspace .column-menu-trigger").click();
    await settle();
    findSummaryItem("Показать скрытые (1)")!.click();
    await settle();
    find(".column-hidden-item").click();
    await settle();
    assert(summaryTitles().join(",") === "Review,To Do,Done", "summary show hidden failed");
    const summaryHandles = document.querySelectorAll<HTMLButtonElement>(
      ".summary-board-workspace .column-drag-handle",
    );
    const sumDt = new DataTransfer();
    summaryHandles[2]!.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, dataTransfer: sumDt }),
    );
    await settle();
    const summaryTarget = document.querySelectorAll<HTMLElement>(
      ".summary-board-workspace .board-column",
    )[0]!;
    summaryTarget.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: sumDt }),
    );
    await settle();
    assert(summaryTitles().join(",") === "Done,Review,To Do", "summary DnD reorder failed");
    assert(summaryColumnMutations === 0, "summary column reorder mutated source projects");
    const personalProject: SummaryBoardProjectDto = {
      id: "sp-personal",
      name: "Personal",
      prefix: "PE",
      color: "#d97706",
      icon: null,
      archivedAt: null,
      permissions: { ...permissions, projectId: "sp-personal" },
      columns: [
        {
          id: "sp-personal-review",
          name: "Review",
          color: null,
          position: 0,
          isDoneColumn: false,
          hidden: false,
        },
      ],
    };
    const crossProjectsFixture: SummaryBoardProjectDto[] = [
      {
        ...summaryProjectsFixture[0]!,
        columns: summaryProjectsFixture[0]!.columns.filter((column) => column.id !== "sp1-review"),
      },
      summaryProjectsFixture[1]!,
      personalProject,
    ];
    summaryScopeProjects = crossProjectsFixture.map((item) => ({
      id: item.id,
      name: item.name,
      prefix: item.prefix,
      workspaceId: "ws",
      archivedAt: null,
      background: null,
      color: item.color,
      icon: null,
      description: null,
      boardSettings: { defaultGroupField: "status", doneColumnId: null },
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    }));
    summaryBoardPayload = {
      ...summaryBoardPayload,
      projects: crossProjectsFixture,
      columns: [
        summaryBoardPayload.columns[0]!,
        {
          ...summaryBoardPayload.columns[1]!,
          sourceProjectIds: ["sp-personal"],
          tasks: [
            { ...task, id: "st-review", projectId: "sp-personal", columnId: "sp-personal-review" },
          ],
        },
        summaryBoardPayload.columns[2]!,
      ],
    };
    localStorage.setItem(
      summaryStorageKey,
      JSON.stringify({
        collapsed: ["name:stale"],
        hidden: ["name:stale"],
        shown: ["name:stale"],
        order: ["name:stale"],
      }),
    );
    root.render(null);
    await settle();
    root.render(<SummaryColumnOrderFixture />);
    for (
      let i = 0;
      i < 60 &&
      (!summaryTitles().includes("Review") ||
        !document.querySelector('[data-task-id="st-review"]'));
      i++
    ) {
      await frame();
    }
    await settle();
    assert(summaryTitles().includes("Review"), "unique column with a task was hidden");
    assert(
      localStorage.getItem(summaryStorageKey) ===
        JSON.stringify({ collapsed: [], hidden: [], shown: [], order: [] }),
      "stale summary column prefs were not pruned",
    );
    assert(
      !personalProject.columns.some((column) => column.name === "To Do"),
      "personal fixture already had To Do",
    );
    summaryBoardPayload = {
      ...summaryBoardPayload,
      projects: summaryBoardPayload.projects.map((item) =>
        item.id === "sp-personal"
          ? {
              ...item,
              columns: item.columns.map((column) =>
                column.id === "sp-personal-review" ? { ...column, name: "To Do" } : column,
              ),
            }
          : item,
      ),
    };
    root.render(<SummaryColumnOrderFixture version={1} />);
    const todoColumnAfterMerge = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(".summary-board-workspace .board-column"),
      ).find(
        (column) => column.querySelector(".column-header h3")?.textContent?.trim() === "To Do",
      );
    for (
      let i = 0;
      i < 60 &&
      (summaryTitles().includes("Review") ||
        !todoColumnAfterMerge()?.querySelector('[data-task-id="st-review"]'));
      i++
    ) {
      await frame();
    }
    assert(!summaryTitles().includes("Review"), "old column name remained after rename");
    assert(
      summaryTitles().filter((title) => title === "To Do").length === 1,
      "rename did not merge columns",
    );
    assert(
      Boolean(todoColumnAfterMerge()?.querySelector('[data-task-id="st-review"]')),
      "merged task not found inside To Do column",
    );
    assert(
      Boolean(todoColumnAfterMerge()?.querySelector('[data-task-id="st-1"]')),
      "existing Alpha task missing from merged To Do column",
    );
  } finally {
    root.render(null);
    await settle();
    summaryColSlot.remove();
    localStorage.removeItem("kanset.summarySelection.u");
    localStorage.removeItem(summaryStorageKey);
    window.fetch = originalFetch;
    window.confirm = confirm;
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
      permissionsByProject={{
        [task.projectId]: reader ? { ...readOnly, workspaceRole: "guest" } : permissions,
      }}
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

  const savedMenuTemplates = localStorage.getItem(SUBTASK_TEMPLATES_STORAGE_KEY);
  localStorage.setItem(
    SUBTASK_TEMPLATES_STORAGE_KEY,
    JSON.stringify(
      Array.from({ length: 40 }, (_, index) => ({
        id: `menu-template-${index}`,
        title: `Шаблон ${index + 1}`,
        description: "",
        checklistTitle: null,
        checklistItems: [],
      })),
    ),
  );
  const menuBoard = (
    <BoardView
      groups={[
        makeGroup({ tasks: [{ ...task, coverUrl: "/cover" }] }),
        makeGroup({ id: "done", key: "done", title: "Готово", isDone: true, tasks: [] }),
      ]}
      groupBy="status"
      members={[]}
      permissionsByProject={{ [task.projectId]: permissions }}
      columnsByProject={{ [task.projectId]: [{ id: task.columnId }, { id: "done" }] }}
      userId="u"
      movingTaskId={null}
      onOpenTask={() => {}}
      onMove={async () => {}}
      onCreateSubtask={async () => {}}
      onCreateMirror={async () => {}}
      onToggleComplete={async () => {}}
      onRenameTask={async () => {}}
      onTogglePinTask={async () => {}}
      onArchiveTask={async () => {}}
      onDuplicateTask={async () => {}}
      onUploadTaskCover={async () => {}}
      onDeleteTaskCover={async () => {}}
      onSetTaskColor={async () => {}}
      onDeleteTask={async () => {}}
    />
  );
  root.render(menuBoard);
  await settle();
  const fullMenuTrigger = find('[aria-label="Действия с задачей P-1"]');
  if (!mobile) {
    const viewportDescriptor = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const originalTriggerRect = fullMenuTrigger.getBoundingClientRect;
    try {
      for (const [viewportWidth, viewportHeight, left, top, edge] of [
        [1000, 768, 0, 0, "top"],
        [1000, 768, 0, 0, "bottom"],
        [1000, 768, 0, 0, "middle"],
        [1000, 1080, 0, 0, "top"],
        [1000, 1080, 0, 0, "bottom"],
        [220, 768, 100, 40, "bottom"],
      ] as const) {
        const mockViewport = Object.assign(new EventTarget(), {
          width: viewportWidth,
          height: viewportHeight,
          offsetLeft: left,
          offsetTop: top,
          scale: 1,
        });
        Object.defineProperty(window, "visualViewport", {
          configurable: true,
          value: mockViewport,
        });
        const x = edge === "middle" ? left + 40 : left + viewportWidth - 16;
        const y =
          edge === "top"
            ? top + 10
            : edge === "middle"
              ? top + viewportHeight / 2
              : top + viewportHeight - 36;
        fullMenuTrigger.getBoundingClientRect = () => new DOMRect(x - 24, y, 24, 24);
        const scrollBefore = window.scrollY;
        fullMenuTrigger.click();
        await settle();
        const menu = find(".card-menu");
        const bounds = menu.getBoundingClientRect();
        assert(
          bounds.left >= left &&
            bounds.right <= left + viewportWidth &&
            bounds.top >= top &&
            bounds.bottom <= top + viewportHeight,
          "card menu exceeds viewport",
        );
        if (viewportWidth >= 1000) {
          assert(menu.scrollHeight <= menu.clientHeight, "card menu scrolls internally");
        }
        for (const label of [
          "Создать подзадачу",
          "Создать подзадачу по шаблону",
          "Создать зеркало",
          "Сохранить как шаблон",
          "Отметить выполненной",
          "Переименовать",
          "Переместить",
          "Закрепить в колонке",
          "Поместить в архив",
          "Дублировать",
          "Копировать ссылку",
          "Выделить несколько",
          "Заменить обложку",
          "Удалить обложку",
          "Цвет задачи",
        ]) {
          assert(menu.textContent?.includes(label) === true, `card menu action missing: ${label}`);
        }
        assert(
          Array.from(menu.querySelectorAll(".card-menu-item.danger")).some(
            (item) => item.textContent?.trim() === "Удалить",
          ),
          "delete action missing",
        );
        for (const item of viewportWidth >= 1000
          ? menu.querySelectorAll<HTMLElement>("button, .card-menu-section-title")
          : []) {
          const rect = item.getBoundingClientRect();
          const style = getComputedStyle(item);
          assert(
            rect.width > 0 &&
              rect.height > 0 &&
              style.visibility === "visible" &&
              style.display !== "none" &&
              Number(style.opacity) > 0 &&
              rect.top >= top &&
              rect.bottom <= top + viewportHeight &&
              rect.left >= left &&
              rect.right <= left + viewportWidth,
            "card menu item is hidden or exceeds viewport",
          );
        }
        assert(window.scrollY === scrollBefore, "opening card menu moved the page");
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await settle();
      }
    } finally {
      fullMenuTrigger.getBoundingClientRect = originalTriggerRect;
      if (viewportDescriptor) Object.defineProperty(window, "visualViewport", viewportDescriptor);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
    fullMenuTrigger.click();
    await settle();
    const rootElement = document.documentElement;
    const originalTheme = rootElement.getAttribute("data-theme");
    const originalAppearance = rootElement.getAttribute("data-panel-appearance");
    const themeBackgrounds = new Set<string>();
    for (const theme of ["light", "dark"]) {
      rootElement.setAttribute("data-theme", theme);
      const backgrounds = new Set<string>();
      for (const appearance of ["solid", "translucent", "transparent"]) {
        rootElement.setAttribute("data-panel-appearance", appearance);
        const style = getComputedStyle(find(".card-menu"));
        const alpha = Number(
          style.backgroundColor.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/)?.[1] ?? "1",
        );
        assert(
          appearance === "solid" ? alpha === 1 : alpha > 0 && alpha < 1,
          `${theme} ${appearance} panel has incorrect alpha`,
        );
        backgrounds.add(style.backgroundColor);
        themeBackgrounds.add(style.backgroundColor);
        assert(
          appearance === "solid"
            ? style.backdropFilter === "none"
            : style.backdropFilter !== "none",
          "card menu blur does not match panel appearance",
        );
      }
      assert(backgrounds.size === 3, `${theme} panel backgrounds do not differ`);
    }
    assert(themeBackgrounds.size === 6, "light and dark panel backgrounds do not differ");
    if (originalTheme === null) rootElement.removeAttribute("data-theme");
    else rootElement.setAttribute("data-theme", originalTheme);
    if (originalAppearance === null) rootElement.removeAttribute("data-panel-appearance");
    else rootElement.setAttribute("data-panel-appearance", originalAppearance);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
  }
  fullMenuTrigger.click();
  await settle();
  assert(!mobile || Boolean(find(".card-menu").closest(".bottom-sheet")), "card sheet missing");
  find("[data-card-menu-templates-trigger]").click();
  await settle();
  assert(Boolean(find(".card-menu-back")), "templates submenu missing back action");
  assert(find("[data-card-template-item]").textContent?.includes("Шаблон 1"), "template missing");
  if (!mobile) {
    const menu = find(".card-menu");
    const bounds = menu.getBoundingClientRect();
    assert(bounds.top >= 0 && bounds.bottom <= innerHeight, "templates submenu exceeds viewport");
    assert(menu.scrollHeight > menu.clientHeight, "long templates submenu does not overflow");
    assert(getComputedStyle(menu).overflowY === "auto", "templates submenu cannot scroll");
    menu.scrollTop = menu.scrollHeight;
    const lastTemplate = Array.from(
      menu.querySelectorAll<HTMLElement>("[data-card-template-item]"),
    ).at(-1);
    assert(Boolean(lastTemplate), "last template missing");
    const lastBounds = lastTemplate!.getBoundingClientRect();
    assert(
      lastBounds.height > 0 && lastBounds.top >= bounds.top && lastBounds.bottom <= bounds.bottom,
      "last template is inaccessible after scrolling",
    );
  }
  find(".card-menu-back").click();
  await settle();
  find("[data-card-menu-move-trigger]").click();
  await settle();
  assert(Boolean(find("[data-card-move-item]")), "move submenu missing target");
  if (!mobile) {
    const menu = find(".card-menu");
    const bounds = menu.getBoundingClientRect();
    assert(bounds.top >= 0 && bounds.bottom <= innerHeight, "move submenu exceeds viewport");
    assert(menu.scrollHeight <= menu.clientHeight, "move submenu scrolls internally");
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  root.render(null);
  await settle();
  localStorage.setItem(
    SUBTASK_TEMPLATES_STORAGE_KEY,
    JSON.stringify(
      Array.from({ length: 3 }, (_, index) => ({
        id: `short-menu-template-${index}`,
        title: `Короткий шаблон ${index + 1}`,
        description: "",
        checklistTitle: null,
        checklistItems: [],
      })),
    ),
  );
  root.render(menuBoard);
  await settle();
  find('[aria-label="Действия с задачей P-1"]').click();
  await settle();
  find("[data-card-menu-templates-trigger]").click();
  await settle();
  const shortMenu = find(".card-menu");
  const shortTemplates = shortMenu.querySelectorAll<HTMLElement>("[data-card-template-item]");
  assert(shortTemplates.length === 3, "short templates list is incomplete");
  for (const [index, item] of Array.from(shortTemplates).entries()) {
    const bounds = item.getBoundingClientRect();
    const menuBounds = shortMenu.getBoundingClientRect();
    assert(item.textContent?.includes(`Короткий шаблон ${index + 1}`), "short template missing");
    assert(
      bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.top >= menuBounds.top &&
        bounds.bottom <= menuBounds.bottom &&
        bounds.top >= 0 &&
        bounds.bottom <= innerHeight &&
        getComputedStyle(item).visibility === "visible",
      "short template is not visible",
    );
  }
  assert(shortMenu.scrollHeight <= shortMenu.clientHeight, "short templates submenu scrolls");
  root.render(null);
  await settle();
  if (savedMenuTemplates === null) localStorage.removeItem(SUBTASK_TEMPLATES_STORAGE_KEY);
  else localStorage.setItem(SUBTASK_TEMPLATES_STORAGE_KEY, savedMenuTemplates);

  const pendingColors = new Map<string, () => void>();
  const colorRequests: string[] = [];
  root.render(
    <BoardView
      groups={[
        makeGroup({
          tasks: [task, { ...task, id: "t-2", humanId: "P-2" }],
        }),
      ]}
      groupBy="status"
      members={[]}
      permissionsByProject={{ [task.projectId]: permissions }}
      columnsByProject={{ [task.projectId]: [{ id: "col-1" }] }}
      userId="u"
      movingTaskId={null}
      onOpenTask={() => {}}
      onMove={async () => {}}
      onSetTaskColor={(item) => {
        colorRequests.push(item.id);
        return new Promise<void>((resolve) => pendingColors.set(item.id, resolve));
      }}
    />,
  );
  await settle();
  find('[aria-label="Действия с задачей P-1"]').click();
  await settle();
  find(".card-menu .column-color-swatch").click();
  await settle();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  find('[aria-label="Действия с задачей P-2"]').click();
  await settle();
  find(".card-menu .column-color-swatch").click();
  await settle();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  find('[aria-label="Действия с задачей P-1"]').click();
  await settle();
  const busyColor = find(".card-menu .column-color-swatch") as HTMLButtonElement;
  assert(busyColor.disabled, "first task lost its color request lock");
  busyColor.click();
  assert(colorRequests.join(",") === "t-1,t-2", "duplicate task color request started");
  pendingColors.get("t-2")?.();
  await settle();
  assert(busyColor.disabled, "settling the second task unlocked the first");
  pendingColors.get("t-1")?.();
  await settle();
  root.render(null);
  await settle();

  root.render(
    <BoardView
      groups={[
        makeGroup({
          tasks: [
            { ...task, color: null },
            { ...task, id: "t-2", humanId: "P-2", color: "#30a46c" },
          ],
        }),
      ]}
      groupBy="status"
      members={[]}
      permissionsByProject={{ [task.projectId]: permissions }}
      columnsByProject={{ [task.projectId]: [{ id: "col-1" }] }}
      userId="u"
      movingTaskId={null}
      onOpenTask={() => {}}
      onMove={async () => {}}
      onSetTaskColor={async () => {}}
    />,
  );
  await settle();
  const triggerDefault = find('[aria-label="Действия с задачей P-1"]') as HTMLButtonElement;
  assert(
    triggerDefault.getAttribute("aria-haspopup") === "menu",
    "card menu trigger missing aria-haspopup=menu",
  );
  triggerDefault.focus();
  triggerDefault.click();
  await settle();
  const defaultCardMenu = find(".card-menu");
  if (!mobile) {
    assert(defaultCardMenu.getAttribute("role") === "menu", "desktop card menu must be role=menu");
    const firstMenuItem = defaultCardMenu.querySelector('[role="menuitem"]');
    assert(document.activeElement === firstMenuItem, "keyboard open did not focus first menu item");
  } else {
    assert(Boolean(defaultCardMenu.closest('[role="dialog"]')), "mobile card menu missing sheet");
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await settle();
  assert(
    document.activeElement === triggerDefault,
    "Escape did not restore card menu trigger focus",
  );
  if (!mobile) {
    const triggerColored = find('[aria-label="Действия с задачей P-2"]') as HTMLButtonElement;
    triggerColored.focus();
    triggerColored.click();
    await settle();
    const activePreset = find('.card-menu [aria-label="Цвет задачи: Зелёный"]');
    assert(activePreset.getAttribute("aria-pressed") === "true", "active task color not pressed");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(
      document.activeElement === triggerColored,
      "Escape did not restore colored menu trigger focus",
    );
    triggerColored.focus();
    triggerColored.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
    );
    await settle();
    assert(document.activeElement === triggerColored, "mouse click stole focus from menu trigger");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
  }
  root.render(null);
  await settle();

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
  const completeRect = find('[aria-label="Выполнить задачу P-20"]').getBoundingClientRect();
  if (mobile || window.matchMedia("(pointer: coarse)").matches) {
    assert(completeRect.width >= 44 && completeRect.height >= 44, "completion hit area too small");
  }
  const titleRect = find(".task-card .card-title").getBoundingClientRect();
  const moveRect = find(".task-card .quick-move-trigger").getBoundingClientRect();
  if (mobile) {
    assert(moveRect.width >= 44 && moveRect.height >= 44, "move hit area too small");
    assert(
      find(".card-complete svg").getBoundingClientRect().width === 14 &&
        find(".quick-move-trigger svg").getBoundingClientRect().width === 16,
      "card action icon size changed",
    );
  }
  assert(completeRect.right <= titleRect.left, "completion is not left of title");
  assert(titleRect.right <= moveRect.left, "move is not right of title");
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

  const longTitle =
    "Длинный заголовок задачи https://example.test/averylongunbrokenpath повторяется несколько раз";
  const previousTheme = document.documentElement.dataset.theme;
  for (const theme of ["light", "dark"]) {
    document.documentElement.dataset.theme = theme;
    for (const isSummary of [false, true]) {
      for (const count of [1, 2, 3, 4]) {
        const stickerFields = fields.slice(0, count).map((field, index) => ({
          ...field,
          projectId: task.projectId,
          label: ["A", "Средний", "Long label", "B"][index]!,
        }));
        root.render(
          <BoardView
            groups={[
              makeGroup({ tasks: [{ ...task, title: longTitle }] }),
              makeGroup({ id: "done", key: "done", title: "Выполнено", isDone: true, tasks: [] }),
            ]}
            groupBy="status"
            members={[]}
            permissionsByProject={{ [task.projectId]: permissions }}
            columnsByProject={{ [task.projectId]: [{ id: task.columnId }, { id: "done" }] }}
            userId="u"
            movingTaskId={null}
            onOpenTask={() => {}}
            onMove={() => {}}
            onCompleteTask={() => {}}
            fieldSettings={isSummary ? undefined : stickerFields}
            fieldSettingsByProject={isSummary ? { [task.projectId]: stickerFields } : undefined}
            cardProjects={isSummary ? [{ id: task.projectId, name: "Project" }] : undefined}
            cardCodeVisible={false}
            fieldValuesByTask={{
              [task.id]: Object.fromEntries(stickerFields.map((field) => [field.fieldId, true])),
            }}
          />,
        );
        await settle();
        const card = find(".task-card");
        const meta = find(".card-meta");
        const title = find(".card-title");
        const text = find(".card-title > span");
        const textStyle = getComputedStyle(text);
        const lineHeight = Number.parseFloat(textStyle.lineHeight);
        const cardRect = card.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const complete = find(".card-complete").getBoundingClientRect();
        const move = find(".quick-move-trigger").getBoundingClientRect();
        const menu = find(".card-menu-trigger").getBoundingClientRect();
        assert(complete.right <= titleRect.left, "completion overlaps title");
        assert(titleRect.right <= move.left, "move overlaps title");
        assert(move.right <= menu.left, "move overlaps card menu");
        if (mobile) {
          assert(complete.width >= 44 && complete.height >= 44, "completion target too small");
          assert(move.width >= 44 && move.height >= 44, "move target too small");
          assert(menu.width >= 44 && menu.height >= 44, "card menu target too small");
          assert(
            complete.left - cardRect.left >= 0 && complete.left - cardRect.left <= 2,
            "completion is not flush with card left edge",
          );
          assert(
            cardRect.right - menu.right >= 0 && cardRect.right - menu.right <= 2,
            "card menu is not flush with card right edge",
          );
          assert(titleRect.width >= cardRect.width - 136, "card title width too small on mobile");
        }
        assert(title.title === longTitle, "long title tooltip missing");
        assert(textStyle.overflow === "hidden", "title overflow is not hidden");
        assert(textStyle.webkitLineClamp === "2", "title line clamp is not 2");
        assert(textStyle.overflowWrap === "anywhere", "title overflow-wrap is not anywhere");
        assert(
          Math.abs(text.getBoundingClientRect().height - lineHeight * 2) <= 1,
          "title height is not two lines",
        );
        assert(titleRect.bottom <= meta.getBoundingClientRect().top, "title overlaps metadata");
        assertCardStickerFit(card, count);
        if (isSummary && count === 1) {
          const projectChip = card.querySelector<HTMLElement>(".project-chip")!;
          const sticker = card.querySelector<HTMLElement>(".card-field-chips .sticker-chip")!;
          const row = card.querySelector<HTMLElement>(".card-meta")!;
          const gap = Number.parseFloat(getComputedStyle(row).columnGap);
          const measuredSticker = card.querySelector<HTMLElement>("[data-chip-measure]")!;
          assert(
            projectChip.offsetWidth + measuredSticker.offsetWidth + gap <= row.clientWidth,
            "project and sticker fixture does not fit on one row",
          );
          const projectRect = projectChip.getBoundingClientRect();
          const stickerRect = sticker.getBoundingClientRect();
          assert(
            projectRect.top < stickerRect.bottom && stickerRect.top < projectRect.bottom,
            "project and sticker did not share a row",
          );
        }
        await document.fonts.ready;
        await settle();
        assertCardStickerFit(card, count);

        // Simulate a font metric change followed by the browser's font-loading notification.
        const measuredChip = card.querySelector<HTMLElement>("[data-chip-measure]")!;
        const originalChipWidth = measuredChip.getBoundingClientRect().width;
        for (const chip of card.querySelectorAll<HTMLElement>(".sticker-chip")) {
          chip.style.fontSize = "24px";
        }
        assert(
          measuredChip.getBoundingClientRect().width > originalChipWidth,
          "font did not change",
        );
        document.fonts.dispatchEvent(new Event("loadingdone"));
        await settle();
        assertCardStickerFit(card, count);
        for (const chip of card.querySelectorAll<HTMLElement>(".sticker-chip")) {
          chip.style.removeProperty("font-size");
        }
        document.fonts.dispatchEvent(new Event("loadingdone"));
        await settle();
        assertCardStickerFit(card, count);

        const stickerContainer = find(".card-field-chips");
        const countVisibleStickers = () =>
          stickerContainer.querySelectorAll(
            ":scope > .field-chips > .sticker-chip:not(.sticker-overflow-chip)",
          ).length;
        const originalContainerWidth = stickerContainer.getBoundingClientRect().width;
        const originalVisibleCount = countVisibleStickers();

        const column = find(".board-column");
        column.style.flex = "0 0 160px";
        column.style.width = "160px";
        await settle();
        assertCardStickerFit(card, count);
        const narrowedContainerWidth = stickerContainer.getBoundingClientRect().width;
        const narrowedVisibleCount = countVisibleStickers();
        if (count === 4) {
          assert(
            narrowedContainerWidth < originalContainerWidth,
            "sticker container width did not shrink",
          );
          assert(
            narrowedVisibleCount < originalVisibleCount,
            "visible sticker count did not shrink",
          );
        }
        column.style.removeProperty("flex");
        column.style.removeProperty("width");
        await settle();
        assertCardStickerFit(card, count);
        const restoredContainerWidth = stickerContainer.getBoundingClientRect().width;
        const restoredVisibleCount = countVisibleStickers();
        if (count === 4) {
          assert(
            Math.abs(restoredContainerWidth - originalContainerWidth) <= 1,
            "sticker container width did not restore",
          );
          assert(
            restoredVisibleCount === originalVisibleCount,
            "visible sticker count did not restore",
          );
        }
      }
    }
  }
  for (const theme of ["light", "dark"]) {
    document.documentElement.dataset.theme = theme;
    for (const isSummary of [false, true]) {
      for (const projectVisible of [false, true]) {
        for (const codeVisible of [false, true]) {
          const stickerField = {
            ...fields[0]!,
            projectId: task.projectId,
            label: "Дела",
            field: { ...fields[0]!.field, type: "text" as const },
          };
          root.render(
            <BoardView
              groups={[makeGroup({ tasks: [task] })]}
              groupBy="status"
              members={[]}
              permissionsByProject={{ [task.projectId]: permissions }}
              columnsByProject={{ [task.projectId]: [{ id: task.columnId }] }}
              userId="u"
              movingTaskId={null}
              onOpenTask={() => {}}
              onMove={() => {}}
              fieldSettings={isSummary ? undefined : [stickerField]}
              fieldSettingsByProject={isSummary ? { [task.projectId]: [stickerField] } : undefined}
              cardProjects={[{ id: task.projectId, name: "Управление" }]}
              cardProjectVisible={projectVisible}
              cardCodeVisible={codeVisible}
              fieldValuesByTask={{ [task.id]: { [stickerField.fieldId]: "Задачи" } }}
            />,
          );
          await settle();
          const card = find(".task-card");
          const projectChip = card.querySelector<HTMLElement>(".project-chip");
          const sticker = card.querySelector<HTMLElement>(".card-field-chips .sticker-chip");
          assert(Boolean(projectChip) === projectVisible, "project visibility incorrect");
          assert(
            Boolean(card.querySelector(".human-id")) === codeVisible,
            "code visibility incorrect",
          );
          assert(sticker?.getAttribute("title") === "Дела: Задачи", "sticker missing");
          assertCardStickerFit(card, 1);
          if (projectChip && sticker) {
            const row = card.querySelector<HTMLElement>(".card-meta")!;
            const code = card.querySelector<HTMLElement>(".human-id");
            const measuredSticker = card.querySelector<HTMLElement>("[data-chip-measure]")!;
            const gap = Number.parseFloat(getComputedStyle(row).columnGap);
            const required =
              projectChip.getBoundingClientRect().width +
              (code ? code.getBoundingClientRect().width + gap : 0) +
              measuredSticker.getBoundingClientRect().width +
              gap;
            assert(
              required <= row.getBoundingClientRect().width,
              "project and sticker fixture does not fit on one row",
            );
            const projectRect = projectChip.getBoundingClientRect();
            const stickerRect = sticker.getBoundingClientRect();
            assert(
              projectRect.top < stickerRect.bottom && stickerRect.top < projectRect.bottom,
              "project and sticker did not share available row",
            );
            if (code) {
              const codeRect = code.getBoundingClientRect();
              assert(
                codeRect.top < projectRect.bottom && projectRect.top < codeRect.bottom,
                "code and project did not share available row",
              );
            }
          }
        }
      }
    }
  }
  if (previousTheme === undefined) delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = previousTheme;
  root.render(null);
  await settle();

  const mapsConfig: MapsConfigDto = {
    enabled: true,
    geocoderEnabled: false,
    tilesUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
  };
  try {
    root.render(<PlacesMap config={mapsConfig} lat={55.7558} lon={37.6173} />);
    await settle();
    assert(
      !document.querySelector(".places-map-placeholder"),
      "places map rendered placeholder instead of controls",
    );
    const zoomOut = find('.places-map-zoom [aria-label="Уменьшить масштаб"]') as HTMLButtonElement;
    const zoomIn = find('.places-map-zoom [aria-label="Увеличить масштаб"]') as HTMLButtonElement;
    const zoomValue = find(".places-map-zoom span");
    for (const [button, label] of [
      [zoomOut, "zoom out"],
      [zoomIn, "zoom in"],
    ] as const) {
      assert(button.classList.contains("icon-button"), `${label} missing icon-button class`);
      assert(!button.classList.contains("ghost"), `${label} kept ghost class`);
      const neutralStyle = getComputedStyle(button);
      assert(neutralStyle.backgroundColor === "rgba(0, 0, 0, 0)", `${label} has background`);
      assert(neutralStyle.borderTopColor === "rgba(0, 0, 0, 0)", `${label} has top border`);
      assert(neutralStyle.borderRightColor === "rgba(0, 0, 0, 0)", `${label} has right border`);
      assert(neutralStyle.borderBottomColor === "rgba(0, 0, 0, 0)", `${label} has bottom border`);
      assert(neutralStyle.borderLeftColor === "rgba(0, 0, 0, 0)", `${label} has left border`);
    }
    for (const [button, label] of [
      [zoomOut, "zoom out"],
      [zoomIn, "zoom in"],
    ] as const) {
      button.focus();
      await settle();
      for (
        let i = 0;
        i < 30 &&
        (getComputedStyle(button).backgroundColor === "rgba(0, 0, 0, 0)" ||
          getComputedStyle(button).borderTopColor === "rgba(0, 0, 0, 0)");
        i++
      ) {
        await frame();
      }
      assert(document.activeElement === button, `${label} did not receive focus`);
      assert(button.matches(":focus-visible"), `${label} did not match :focus-visible`);
      const focusedStyle = getComputedStyle(button);
      assert(focusedStyle.boxShadow !== "none", `${label} missing focus ring`);
      assert(focusedStyle.backgroundColor !== "rgba(0, 0, 0, 0)", `${label} missing focus bg`);
      assert(focusedStyle.borderTopColor !== "rgba(0, 0, 0, 0)", `${label} missing focus border`);
      button.blur();
    }
    assert(zoomValue.textContent?.trim() === `z${DEFAULT_MAP_ZOOM}`, "initial map zoom wrong");
    zoomIn.click();
    await settle();
    assert(zoomValue.textContent?.trim() === `z${DEFAULT_MAP_ZOOM + 1}`, "map zoom did not grow");
    zoomOut.click();
    await settle();
    assert(zoomValue.textContent?.trim() === `z${DEFAULT_MAP_ZOOM}`, "map zoom did not shrink");
  } finally {
    root.render(null);
    await settle();
  }

  // Sprint 8 stage 3: card actions menu, pin, rename, duplicate, copy link, delete, nested subtasks, progress
  {
    const stage3Parent: TaskDto = {
      ...task,
      id: "s3-parent",
      humanId: "S3-1",
      title: "Родительская задача",
      columnId: "col-1",
      status: "col-1",
      position: 0,
    };
    const stage3Subtasks: TaskDto[] = [0, 1, 2, 3].map((idx) => ({
      ...task,
      id: `s3-sub-${idx}`,
      humanId: `S3-${idx + 2}`,
      title: `Подзадача ${idx + 1}`,
      parentId: stage3Parent.id,
      columnId: idx === 3 ? "col-2" : "col-1",
      status: idx === 3 ? "col-2" : "col-1",
      position: idx,
    }));
    const stage3Orphan: TaskDto = {
      ...task,
      id: "s3-orphan",
      humanId: "S3-9",
      title: "Одинокая подзадача",
      parentId: "missing-parent",
      columnId: "col-1",
      status: "col-1",
      position: 5,
    };
    const copiedTexts: string[] = [];
    const originalClipboard = navigator.clipboard;
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copiedTexts.push(text);
          },
        },
      });
    } catch {
      // ignore if non-configurable
    }
    let nextId = 100;
    const Stage3Harness = () => {
      const [tasks, setTasks] = useState<TaskDto[]>([
        stage3Parent,
        ...stage3Subtasks,
        stage3Orphan,
      ]);
      const g1 = makeGroup({
        id: "col-1",
        key: "col-1",
        title: "В работе",
        tasks: tasks.filter((item) => item.columnId === "col-1"),
      });
      const g2 = makeGroup({
        id: "col-2",
        key: "col-2",
        title: "Готово",
        isDone: true,
        tasks: tasks.filter((item) => item.columnId === "col-2"),
      });
      return (
        <BoardView
          groups={[g1, g2]}
          groupBy="status"
          members={[]}
          permissionsByProject={{ [task.projectId]: permissions }}
          columnsByProject={{ [task.projectId]: [{ id: "col-1" }, { id: "col-2" }] }}
          userId="u"
          movingTaskId={null}
          onOpenTask={() => {}}
          onMove={(moved, _src, target) => {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === moved.id ? { ...item, columnId: target.id, status: target.id } : item,
              ),
            );
          }}
          onToggleComplete={async (toggled) => {
            const nextCompleted = toggled.completedAt ? null : "2026-12-30T10:00:00.000Z";
            setTasks((prev) =>
              prev.map((item) =>
                item.id === toggled.id ? { ...item, completedAt: nextCompleted } : item,
              ),
            );
          }}
          onRenameTask={async (target, nextTitle) => {
            setTasks((prev) =>
              prev.map((item) => (item.id === target.id ? { ...item, title: nextTitle } : item)),
            );
          }}
          onTogglePinTask={async (target) => {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === target.id ? { ...item, pinned: !item.pinned } : item,
              ),
            );
          }}
          onDuplicateTask={async (target) => {
            nextId += 1;
            const copy: TaskDto = {
              ...target,
              id: `s3-copy-${nextId}`,
              humanId: `S3-${nextId}`,
              title: `${target.title} (копия)`,
              pinned: false,
            };
            setTasks((prev) => [...prev, copy]);
          }}
          onDeleteTask={async (target) => {
            setTasks((prev) => prev.filter((item) => item.id !== target.id));
          }}
          onCreateSubtask={async (parent, title) => {
            nextId += 1;
            const created: TaskDto = {
              ...task,
              id: `s3-created-${nextId}`,
              humanId: `S3-${nextId}`,
              title,
              parentId: parent.id,
              columnId: parent.columnId,
              status: parent.status,
            };
            setTasks((prev) => [...prev, created]);
          }}
        />
      );
    };
    try {
      root.render(<Stage3Harness />);
      await settle();

      // Verify no duplicate subtasks on board and column count counts only top-level tasks
      assert(
        document.querySelectorAll('[data-task-id="s3-sub-0"]').length === 0,
        "collapsed subtask should not appear as top-level card",
      );
      assert(
        document.querySelectorAll('[data-task-id="s3-sub-3"]').length === 0,
        "cross-column subtask should not duplicate in Done column",
      );
      assert(
        Boolean(document.querySelector('[data-task-id="s3-orphan"]')),
        "orphan subtask must remain visible as regular card",
      );
      const colCounts = Array.from(document.querySelectorAll(".board-column .count")).map((el) =>
        el.textContent?.trim(),
      );
      assert(colCounts.join(",") === "2,0", `unexpected top-level column counts: ${colCounts}`);

      // Progress 0/4 -> expand -> complete subtask -> 1/4
      const progressBtn = find('[aria-label="Подзадачи S3-1: 0 из 4"]');
      assert(progressBtn.textContent?.includes("0/4") === true, "initial subtask progress not 0/4");
      progressBtn.click();
      await settle();
      assert(
        document.querySelectorAll('[data-task-id="s3-sub-0"]').length === 1 &&
          document.querySelectorAll('[data-task-id="s3-sub-3"]').length === 1,
        "expanded subtasks missing inside parent",
      );
      find('[aria-label="Выполнить задачу S3-2"]').click();
      await settle();
      assert(
        find('[aria-label="Подзадачи S3-1: 1 из 4"]').textContent?.includes("1/4") === true,
        "subtask progress did not update to 1/4",
      );

      // Inline subtask creation (Escape cancel then Enter submit)
      find(".subtask-add-trigger").click();
      await settle();
      const subInput = find('[aria-label="Название подзадачи для S3-1"]') as HTMLInputElement;
      assert(document.activeElement === subInput, "inline subtask input not focused");
      subInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await settle();
      assert(
        !document.querySelector(".subtask-inline-form"),
        "Escape did not cancel subtask input",
      );

      find(".subtask-add-trigger").click();
      await settle();
      setInput(find('[aria-label="Название подзадачи для S3-1"]'), "Новая подзадача 5");
      await settle();
      find(".subtask-inline-form").dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await settle();
      assert(
        find('[aria-label="Подзадачи S3-1: 1 из 5"]').textContent?.includes("1/5") === true,
        "inline subtask creation did not update progress to 1/5",
      );

      // Pin orphan card -> moves above parent in column
      find('[aria-label="Действия с задачей S3-9"]').click();
      await settle();
      const menuButtons = () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"));
      menuButtons()
        .find((btn) => btn.textContent?.includes("Закрепить в колонке"))!
        .click();
      await settle();
      const topCards = Array.from(
        document.querySelectorAll(".board-column:first-child .column-cards > .task-card"),
      ).map((el) => el.getAttribute("data-task-id"));
      assert(
        topCards[0] === "s3-orphan" && topCards[1] === "s3-parent",
        `pinned card did not sort above unpinned: ${topCards}`,
      );

      // Copy link -> clipboard + toast
      find('[aria-label="Действия с задачей S3-9"]').click();
      await settle();
      menuButtons()
        .find((btn) => btn.textContent?.includes("Копировать ссылку"))!
        .click();
      await settle();
      if (copiedTexts.length > 0) {
        assert(copiedTexts[0]?.includes("?task=s3-orphan") === true, "copied task link malformed");
      }
      assert(
        find(".board-toast").textContent?.includes("Ссылка на задачу скопирована") === true,
        "copy link toast missing",
      );

      // Duplicate + Rename + Delete confirm
      find('[aria-label="Действия с задачей S3-9"]').click();
      await settle();
      menuButtons()
        .find((btn) => btn.textContent?.includes("Дублировать"))!
        .click();
      await settle();
      assert(
        Boolean(
          Array.from(document.querySelectorAll(".card-title")).find((el) =>
            el.textContent?.includes("Одинокая подзадача (копия)"),
          ),
        ),
        "duplicated card missing (копия) title",
      );

      find('[aria-label="Действия с задачей S3-9"]').click();
      await settle();
      menuButtons()
        .find((btn) => btn.textContent?.includes("Переименовать"))!
        .click();
      await settle();
      setInput(find('.modal.column-dialog input[type="text"]'), "Переименованная S3-9");
      await settle();
      find(".modal form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
      assert(
        find('[data-task-id="s3-orphan"] .card-title').textContent?.includes(
          "Переименованная S3-9",
        ) === true,
        "rename dialog did not update card title",
      );

      find('[aria-label="Действия с задачей S3-9"]').click();
      await settle();
      menuButtons()
        .find((btn) => btn.textContent?.includes("Удалить"))!
        .click();
      await settle();
      find('.modal[role="alertdialog"] .danger').click();
      await settle();
      assert(!document.querySelector('[data-task-id="s3-orphan"]'), "deleted task still on board");
    } finally {
      if (originalClipboard) {
        try {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: originalClipboard,
          });
        } catch {
          // ignore
        }
      }
      root.render(null);
      await settle();
    }
  }

  // Sprint 8 stage 4: subtask templates, task cover (upload/replace/offline fallback/delete), multi-select
  {
    localStorage.removeItem(SUBTASK_TEMPLATES_STORAGE_KEY);
    let stage4OpenTaskCalls = 0;
    let stage4NextId = 1;
    const otherProjectId = "p-readonly";
    const readonlyFlags = makeProjectPermissionFlags(["view_project"]);
    const readonlyPermissions: ProjectPermissionsDto = {
      ...permissions,
      projectId: otherProjectId,
      projectFlags: readonlyFlags,
      taskFlags: { assigned: readonlyFlags, unassigned: readonlyFlags },
    };
    const Stage4Harness = () => {
      const [tasks, setTasks] = useState<TaskDto[]>([
        {
          ...task,
          id: "s4-1",
          humanId: "S4-1",
          title: "Первая задача",
          columnId: "col-1",
          status: "col-1",
        },
        {
          ...task,
          id: "s4-2",
          humanId: "S4-2",
          title: "Вторая задача",
          columnId: "col-1",
          status: "col-1",
        },
        {
          ...task,
          id: "s4-3",
          humanId: "S4-3",
          title: "Третья задача",
          columnId: "col-1",
          status: "col-1",
        },
        {
          ...task,
          id: "s4-4",
          humanId: "S4-4",
          title: "Четвёртая задача",
          columnId: "col-1",
          status: "col-1",
        },
        {
          ...task,
          id: "s4-ro",
          projectId: otherProjectId,
          humanId: "RO-1",
          title: "Только чтение",
          columnId: "col-1",
          status: "col-1",
        },
      ]);
      const g1 = makeGroup({
        id: "col-1",
        key: "col-1",
        title: "В работе",
        tasks: tasks.filter((item) => item.columnId === "col-1" && item.archivedAt === null),
      });
      const g2 = makeGroup({
        id: "col-2",
        key: "col-2",
        title: "Готово",
        isDone: true,
        tasks: tasks.filter((item) => item.columnId === "col-2" && item.archivedAt === null),
      });
      return (
        <BoardView
          groups={[g1, g2]}
          groupBy="status"
          members={[]}
          permissionsByProject={{
            [task.projectId]: permissions,
            [otherProjectId]: readonlyPermissions,
          }}
          columnsByProject={{
            [task.projectId]: [{ id: "col-1" }, { id: "col-2" }],
            [otherProjectId]: [{ id: "col-1" }],
          }}
          userId="u"
          movingTaskId={null}
          onOpenTask={() => {
            stage4OpenTaskCalls += 1;
          }}
          onMove={(moved, _src, target) => {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === moved.id ? { ...item, columnId: target.id, status: target.id } : item,
              ),
            );
          }}
          onSetTaskColor={async (target, color) => {
            setTasks((prev) =>
              prev.map((item) => (item.id === target.id ? { ...item, color } : item)),
            );
          }}
          onToggleComplete={async (target) => {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === target.id ? { ...item, completedAt: "2026-12-30T10:00:00.000Z" } : item,
              ),
            );
          }}
          onArchiveTask={async (target) => {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === target.id ? { ...item, archivedAt: "2026-12-30T10:00:00.000Z" } : item,
              ),
            );
          }}
          onDeleteTask={async (target) => {
            setTasks((prev) => prev.filter((item) => item.id !== target.id));
          }}
          onCreateSubtask={async (parent, title) => {
            stage4NextId += 1;
            const created: TaskDto = {
              ...task,
              id: `s4-sub-${stage4NextId}`,
              humanId: `S4-${stage4NextId}`,
              title,
              parentId: parent.id,
              columnId: parent.columnId,
              status: parent.status,
            };
            setTasks((prev) => [...prev, created]);
          }}
          onCreateSubtaskFromTemplate={async (parent, tpl) => {
            stage4NextId += 1;
            const created: TaskDto = {
              ...task,
              id: `s4-tpl-${stage4NextId}`,
              humanId: `S4-${stage4NextId}`,
              title: tpl.title,
              description: tpl.description,
              parentId: parent.id,
              columnId: parent.columnId,
              status: parent.status,
            };
            setTasks((prev) => [...prev, created]);
          }}
          onUploadTaskCover={async (target) => {
            const ver = target.coverVersion ? "v2" : "v1";
            const url = `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==#${ver}`;
            setTasks((prev) =>
              prev.map((item) =>
                item.id === target.id ? { ...item, coverVersion: ver, coverUrl: url } : item,
              ),
            );
          }}
          onDeleteTaskCover={async (target) => {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === target.id ? { ...item, coverVersion: null, coverUrl: null } : item,
              ),
            );
          }}
        />
      );
    };

    try {
      root.render(<Stage4Harness />);
      await settle();

      const cardMenuButtons = () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"));

      // 1. Save custom template from task menu + apply from template submenu + delete template
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Сохранить как шаблон"))!
        .click();
      await settle();
      setInput(find('.subtask-template-dialog input[type="text"]'), "Шаблон ревью");
      await settle();
      find(".subtask-template-dialog form").dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await settle();

      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      find("[data-card-menu-templates-trigger]").click();
      await settle();
      const tplBtn = cardMenuButtons().find((btn) => btn.textContent?.includes("Шаблон ревью"));
      assert(Boolean(tplBtn), "saved subtask template not shown in submenu");
      tplBtn!.click();
      await settle();
      assert(
        Boolean(document.querySelector('[data-task-id="s4-1"] .card-subtasks')),
        "subtask list did not expand after template creation",
      );
      assert(
        find('[data-task-id="s4-1"] .card-subtasks').textContent?.includes("Шаблон ревью") === true,
        "subtask created from template missing inside parent",
      );

      // Delete custom template
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      find("[data-card-menu-templates-trigger]").click();
      await settle();
      find('[aria-label="Удалить шаблон «Шаблон ревью»"]').click();
      await settle();
      assert(
        !cardMenuButtons().some((btn) => btn.textContent?.includes("Шаблон ревью")),
        "deleted template still shown in submenu",
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();

      // 2. Task cover: upload, offline fallback, replace, delete
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Загрузить обложку"))!
        .click();
      await settle();
      const coverInput = find(
        'input[type="file"][accept="image/png,image/jpeg,image/webp"]',
      ) as HTMLInputElement;
      const coverFile = new File(
        [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        "cover.png",
        { type: "image/png" },
      );
      const dt = new DataTransfer();
      dt.items.add(coverFile);
      coverInput.files = dt.files;
      coverInput.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
      const coverImg = document.querySelector<HTMLImageElement>(
        '[data-task-id="s4-1"] .card-cover-image',
      );
      assert(Boolean(coverImg?.src.includes("#v1")), "uploaded cover image not rendered on card");

      // Offline / image error fallback
      coverImg!.dispatchEvent(new Event("error"));
      await settle();
      assert(
        Boolean(document.querySelector('[data-task-id="s4-1"] .card-cover-fallback')),
        "cover offline fallback did not render on image error",
      );

      // Replace cover restores image with new version URL, then delete cover removes banner
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Заменить обложку"))!
        .click();
      await settle();
      const dt2 = new DataTransfer();
      dt2.items.add(coverFile);
      coverInput.files = dt2.files;
      coverInput.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
      assert(
        Boolean(
          document
            .querySelector<HTMLImageElement>('[data-task-id="s4-1"] .card-cover-image')
            ?.src.includes("#v2"),
        ),
        "replaced cover did not render new version",
      );

      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Удалить обложку"))!
        .click();
      await settle();
      assert(
        !document.querySelector('[data-task-id="s4-1"] .card-cover'),
        "deleted cover still rendered on card",
      );

      // 3. Multi-select mode: select 2 cards, verify no panel open & no drag, bulk color/complete/archive/delete, permissions, Esc/outside exit
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      assert(
        find(".bulk-actions-count").textContent?.includes("1") === true,
        "selection count should start at 1",
      );
      const card1 = find('[data-task-id="s4-1"]');
      const card2 = find('[data-task-id="s4-2"]');
      assert(
        card1.draggable === false && card2.draggable === false,
        "cards must not be draggable in selection mode",
      );
      find('[data-task-id="s4-2"] .card-title').click();
      await settle();
      assert(stage4OpenTaskCalls === 0, "clicking card in selection mode must not open task panel");
      assert(
        find(".bulk-actions-count").textContent?.includes("2") === true,
        "selection count did not increment to 2",
      );

      // Selecting read-only card disables bulk edit actions
      find('[data-task-id="s4-ro"]').click();
      await settle();
      const bulkBtn = (label: string) =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>(".bulk-actions-buttons button"),
        ).find((btn) => btn.textContent?.includes(label))!;
      assert(bulkBtn("Завершить").disabled, "bulk complete should be disabled with read-only task");
      assert(bulkBtn("В архив").disabled, "bulk archive should be disabled with read-only task");
      assert(bulkBtn("Удалить").disabled, "bulk delete should be disabled with read-only task");
      find('[data-task-id="s4-ro"]').click();
      await settle();

      // Bulk color applies and exits selection mode
      bulkBtn("Цвет").click();
      await settle();
      find('.bulk-color-popover button[aria-label="Цвет: Зелёный"]').click();
      await settle();
      assert(
        !document.querySelector(".bulk-actions-bar"),
        "bulk color did not exit selection mode",
      );
      assert(
        find('[data-task-id="s4-1"]').getAttribute("data-task-color") === "custom" &&
          find('[data-task-id="s4-2"]').getAttribute("data-task-color") === "custom",
        "bulk color did not update both cards",
      );

      // Bulk complete marks selected tasks done and exits selection mode
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find('[data-task-id="s4-2"]').click();
      await settle();
      bulkBtn("Завершить").click();
      await settle();
      assert(
        !document.querySelector(".bulk-actions-bar"),
        "bulk complete did not exit selection mode",
      );
      assert(
        Boolean(document.querySelector('[data-task-id="s4-1"] .card-complete.is-completed')) &&
          Boolean(document.querySelector('[data-task-id="s4-2"] .card-complete.is-completed')) &&
          !document.querySelector('[data-task-id="s4-1"] .status-chip.done') &&
          !document.querySelector('[data-task-id="s4-2"] .status-chip.done'),
        "bulk complete did not mark both cards completed",
      );

      // Bulk move transfers selected tasks to target column and exits selection mode
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find('[data-task-id="s4-2"]').click();
      await settle();
      bulkBtn("Переместить").click();
      await settle();
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '.bulk-popover[aria-label="Массовое перемещение"] .card-menu-item',
        ),
      )
        .find((btn) => btn.textContent?.includes("Готово"))!
        .click();
      await settle();
      assert(!document.querySelector(".bulk-actions-bar"), "bulk move did not exit selection mode");
      const doneColumn = document.querySelectorAll(".board-column")[1];
      assert(
        Boolean(doneColumn?.querySelector('[data-task-id="s4-1"]')) &&
          Boolean(doneColumn?.querySelector('[data-task-id="s4-2"]')),
        "bulk move did not move both cards to target column",
      );

      // Bulk cancel button exits selection mode without modifying tasks
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find('[data-task-id="s4-2"]').click();
      await settle();
      bulkBtn("Отмена").click();
      await settle();
      assert(
        !document.querySelector(".bulk-actions-bar"),
        "bulk cancel did not exit selection mode",
      );
      assert(
        Boolean(document.querySelector('[data-task-id="s4-1"]')) &&
          Boolean(document.querySelector('[data-task-id="s4-2"]')),
        "bulk cancel modified tasks",
      );

      // Re-enter selection mode, test Escape & outside click exit
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      assert(!document.querySelector(".bulk-actions-bar"), "Escape did not exit selection mode");

      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find(".board-scroll").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await settle();
      assert(
        !document.querySelector(".bulk-actions-bar"),
        "outside pointerdown did not exit selection mode",
      );

      // Re-enter selection mode and bulk archive S4-3 and S4-4
      find('[aria-label="Действия с задачей S4-3"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find('[data-task-id="s4-4"]').click();
      await settle();
      bulkBtn("В архив").click();
      await settle();
      assert(
        !document.querySelector(".bulk-actions-bar"),
        "bulk archive did not exit selection mode",
      );
      assert(
        !document.querySelector('[data-task-id="s4-3"]') &&
          !document.querySelector('[data-task-id="s4-4"]'),
        "bulk archive did not remove archived tasks from active board",
      );

      // Re-enter selection mode and bulk delete both tasks with confirm dialog
      find('[aria-label="Действия с задачей S4-1"]').click();
      await settle();
      cardMenuButtons()
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find('[data-task-id="s4-2"]').click();
      await settle();
      bulkBtn("Удалить").click();
      await settle();
      find('.modal[role="alertdialog"] .danger').click();
      await settle();
      assert(
        !document.querySelector('[data-task-id="s4-1"]') &&
          !document.querySelector('[data-task-id="s4-2"]'),
        "bulk delete did not remove selected tasks",
      );
    } finally {
      localStorage.removeItem(SUBTASK_TEMPLATES_STORAGE_KEY);
      root.render(null);
      await settle();
    }
  }

  // Sprint 9 stage 2: done column archive batches, persistent archive section, restore and read-only
  {
    let stage9Tasks: TaskDto[] = [
      {
        ...task,
        id: "s9-root",
        humanId: "S9-1",
        title: "Выполненная задача",
        description: "Описание выполненной задачи",
        columnId: "s9-done",
        status: "s9-done",
        completedAt: "2026-12-30T09:00:00.000Z",
      },
      {
        ...task,
        id: "s9-child",
        humanId: "S9-2",
        title: "Подзадача выполненной",
        parentId: "s9-root",
        columnId: "s9-done",
        status: "s9-done",
        completedAt: "2026-12-30T09:05:00.000Z",
      },
    ];
    let stage9Batch = 0;
    let stage9OpenedTaskId: string | null = null;
    const stage9ReadOnly: ProjectPermissionsDto = {
      ...permissions,
      projectFlags: readerFlags,
      taskFlags: { assigned: readerFlags, unassigned: readerFlags },
    };
    const Stage9Harness = ({ readOnly = false }: { readOnly?: boolean }) => {
      const [, setTick] = useState(0);
      const scopedPermissions = readOnly ? stage9ReadOnly : permissions;
      const update = (updater: (current: TaskDto[]) => TaskDto[]) => {
        stage9Tasks = updater(stage9Tasks);
        setTick((value) => value + 1);
      };
      const activeDone = stage9Tasks.filter(
        (item) => item.columnId === "s9-done" && item.archivedAt === null,
      );
      const activeTodo = stage9Tasks.filter(
        (item) => item.columnId === "s9-todo" && item.archivedAt === null,
      );
      const groups = [
        makeGroup({ id: "s9-todo", key: "s9-todo", title: "В работе", tasks: activeTodo }),
        makeGroup({
          id: "s9-done",
          key: "s9-done",
          title: "Готово",
          isDone: true,
          tasks: activeDone,
        }),
      ];
      return (
        <div>
          <button
            type="button"
            className="harness-add-done"
            onClick={() =>
              update((current) => [
                ...current,
                {
                  ...task,
                  id: `s9-new-${Date.now()}`,
                  humanId: "S9-NEW",
                  title: "Новая выполненная",
                  columnId: "s9-done",
                  status: "s9-done",
                  completedAt: "2026-12-30T12:00:00.000Z",
                  createdAt: "2026-12-30T12:00:00.000Z",
                  updatedAt: "2026-12-30T12:00:00.000Z",
                },
              ])
            }
          >
            add done
          </button>
          <BoardView
            groups={groups}
            groupBy="status"
            members={[]}
            permissionsByProject={{ [task.projectId]: scopedPermissions }}
            columnsByProject={{ [task.projectId]: [{ id: "s9-todo" }, { id: "s9-done" }] }}
            cardProjects={[{ id: task.projectId, name: "Проект", color: "#3b82f6" }]}
            userId="u"
            movingTaskId={null}
            onOpenTask={(taskId) => {
              stage9OpenedTaskId = taskId;
            }}
            onMove={() => {}}
            onArchiveDoneTasks={(group) => {
              stage9Batch += 1;
              const archivedAt = `2026-12-30T10:0${stage9Batch}.000Z`;
              const ids = new Set<string>();
              for (const root of group.tasks.filter((item) => item.parentId === null)) {
                const queue = [root.id];
                while (queue.length > 0) {
                  const id = queue.shift();
                  if (!id || ids.has(id)) continue;
                  ids.add(id);
                  for (const child of stage9Tasks) {
                    if (child.parentId === id) queue.push(child.id);
                  }
                }
              }
              update((current) =>
                current.map((item) => (ids.has(item.id) ? { ...item, archivedAt } : item)),
              );
              return { archivedIds: [...ids], archivedCount: ids.size, archivedAt, failures: [] };
            }}
            loadArchivedTasks={async (_group, query) => {
              const needle = query.search.trim().toLowerCase();
              const matches = sortArchivedTasksNewestFirst(
                stage9Tasks.filter(
                  (item) =>
                    item.columnId === "s9-done" &&
                    item.archivedAt !== null &&
                    (needle.length === 0 ||
                      item.title.toLowerCase().includes(needle) ||
                      item.description.toLowerCase().includes(needle)),
                ),
              );
              return {
                tasks: matches.slice(query.offset, query.offset + query.limit),
                total: matches.length,
              };
            }}
            onArchiveTask={async (target) => {
              if (readOnly) return "Недостаточно прав для архивации задачи.";
              update((current) =>
                current.map((item) =>
                  item.id === target.id ? { ...item, archivedAt: null } : item,
                ),
              );
            }}
          />
        </div>
      );
    };
    try {
      root.render(<Stage9Harness />);
      await settle();
      const firstHide = find(".column-archive-hide");
      assert(
        firstHide.textContent?.includes("Скрыть выполненные в архив (1)") === true,
        "done archive hide action missing root count",
      );
      firstHide.click();
      await settle();
      assert(!document.querySelector('[data-task-id="s9-root"]'), "archived root stayed on board");
      assert(
        !document.querySelector('[data-task-id="s9-child"]'),
        "archived child stayed on board",
      );
      assert(
        find(".column-archive-toggle").textContent?.includes("Архив (2)") === true,
        "archive counter did not include root and child",
      );

      find(".harness-add-done").click();
      await settle();
      assert(
        Boolean(document.querySelector('[data-task-id^="s9-new-"]')),
        "new active done card missing",
      );
      find(".column-archive-hide").click();
      await settle();
      assert(
        find(".column-archive-toggle").textContent?.includes("Архив (3)") === true,
        "repeat hide did not extend archive",
      );

      find(".column-archive-toggle").click();
      await settle();
      for (
        let i = 0;
        i < 60 && document.querySelectorAll(".column-archive-row").length !== 3;
        i++
      ) {
        await frame();
      }
      assert(
        document.querySelectorAll(".column-archive-row").length === 3,
        "archive list not loaded",
      );
      assert(
        document.querySelectorAll(".column-archive-batch").length === 2,
        "archive batches were not separated",
      );
      find(".column-archive-open").click();
      await settle();
      assert(stage9OpenedTaskId !== null, "archive row did not open task panel");

      const archiveSearch = find('[aria-label="Поиск по архиву"]') as HTMLInputElement;
      setInput(archiveSearch, "Новая");
      for (
        let i = 0;
        i < 120 && document.querySelectorAll(".column-archive-row").length !== 1;
        i++
      ) {
        await frame();
      }
      assert(
        document.querySelectorAll(".column-archive-row").length === 1 &&
          find(".column-archive-open").textContent?.includes("Новая выполненная") === true,
        "archive search did not filter rows",
      );
      find(".column-archive-restore").click();
      await settle();
      for (let i = 0; i < 60 && !document.querySelector('[data-task-id^="s9-new-"]'); i++) {
        await frame();
      }
      assert(
        Boolean(document.querySelector('[data-task-id^="s9-new-"]')),
        "restored task did not return to done column",
      );

      root.render(null);
      await settle();
      root.render(<Stage9Harness />);
      await settle();
      assert(
        find(".column-archive-toggle").textContent?.includes("Архив (2)") === true,
        "archive counter lost after reload",
      );
      find(".column-archive-toggle").click();
      await settle();
      for (
        let i = 0;
        i < 60 && document.querySelectorAll(".column-archive-row").length !== 2;
        i++
      ) {
        await frame();
      }
      assert(
        document.querySelectorAll(".column-archive-row").length === 2,
        "archive lost after reload",
      );

      root.render(null);
      await settle();
      root.render(<Stage9Harness readOnly />);
      await settle();
      assert(!document.querySelector(".column-archive-hide"), "read-only saw hide action");
      find(".column-archive-toggle").click();
      await settle();
      for (
        let i = 0;
        i < 60 && document.querySelectorAll(".column-archive-row").length !== 2;
        i++
      ) {
        await frame();
      }
      assert(
        document.querySelectorAll(".column-archive-row").length === 2,
        "read-only archive list missing",
      );
      assert(!document.querySelector(".column-archive-restore"), "read-only saw restore action");
    } finally {
      root.render(null);
      await settle();
    }
  }

  // Sprint 9 stage 2: summary archive across workspaces, API reload, panel, pagination and rights
  {
    const originalFetch = window.fetch;
    const summarySelectionKey = "kanset.summarySelection.u";
    const summaryColumnsKey = "kanset.summaryColumns.u.other,ws";
    const summaryColumnPrefsKey = "kanset.columnPreferences.u.summary:other,ws";
    localStorage.removeItem(summarySelectionKey);
    localStorage.removeItem(summaryColumnsKey);
    localStorage.removeItem(summaryColumnPrefsKey);
    localStorage.setItem(
      summarySelectionKey,
      JSON.stringify({ workspaceIds: ["ws", "other"], projectSelection: ["s9p-a", "s9p-b"] }),
    );
    const pAProject: ProjectDto = {
      ...project,
      id: "s9p-a",
      workspaceId: "ws",
      name: "Alpha",
      prefix: "ALP",
      color: "#3e63dd",
    };
    const pBProject: ProjectDto = {
      ...project,
      id: "s9p-b",
      workspaceId: "other",
      name: "Beta",
      prefix: "BET",
      color: "#30a46c",
    };
    const pAColumns: SummaryBoardProjectDto["columns"] = [
      {
        id: "s9p-a-done",
        name: "Готово",
        color: null,
        position: 0,
        isDoneColumn: true,
        hidden: false,
      },
    ];
    const pBColumns: SummaryBoardProjectDto["columns"] = [
      {
        id: "s9p-b-done",
        name: "Готово",
        color: null,
        position: 0,
        isDoneColumn: true,
        hidden: false,
      },
    ];
    const projectById = new Map<string, ProjectDto>([
      [pAProject.id, pAProject],
      [pBProject.id, pBProject],
    ]);
    const columnsByProject = new Map<string, SummaryBoardProjectDto["columns"]>([
      [pAProject.id, pAColumns],
      [pBProject.id, pBColumns],
    ]);
    const workspaceProjectIds: Record<string, string[]> = {
      ws: [pAProject.id],
      other: [pBProject.id],
    };
    let s9ReadOnly = false;
    const s9ViewerProjects = new Set<string>();
    let s9ArchiveSeq = 0;
    let s9ArchiveRequests = 0;
    const s9RestoredIds: string[] = [];
    const s9CanEdit = (projectId: string): boolean =>
      !s9ReadOnly && !s9ViewerProjects.has(projectId);
    const s9PermissionsFor = (projectId: string, workspaceId: string): ProjectPermissionsDto => {
      const editable = s9CanEdit(projectId);
      const base = editable ? permissions : readOnly;
      const taskFlags = editable
        ? { assigned: flags, unassigned: flags }
        : { assigned: readerFlags, unassigned: readerFlags };
      return {
        ...base,
        projectId,
        workspaceId,
        workspaceRole: editable ? "member" : "guest",
        projectFlags: editable ? flags : readerFlags,
        taskFlags,
      };
    };
    const makeS9Task = (
      overrides: Partial<TaskDto> & {
        readonly id: string;
        readonly title: string;
        readonly projectId: string;
        readonly columnId: string;
      },
    ): TaskDto => ({
      ...task,
      status: overrides.columnId,
      humanId: overrides.id.toUpperCase(),
      description: "",
      completedAt: "2026-12-30T09:00:00.000Z",
      archivedAt: null,
      parentId: null,
      checklists: [],
      ...overrides,
    });
    const s9Tasks: TaskDto[] = [
      makeS9Task({
        id: "a-root",
        humanId: "ALP-1",
        projectId: "s9p-a",
        columnId: "s9p-a-done",
        title: "Уникальный отчёт",
        description: "Описание Alpha",
        checklists: [
          {
            id: "cl-a",
            taskId: "a-root",
            title: "Пометка",
            position: 0,
            items: [
              {
                id: "ci-a",
                checklistId: "cl-a",
                taskId: "a-root",
                title: "Проверить",
                done: false,
                position: 0,
              },
            ],
            progress: { completed: 0, total: 1 },
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
          },
        ],
      }),
      makeS9Task({
        id: "a-child",
        humanId: "ALP-2",
        projectId: "s9p-a",
        columnId: "s9p-a-done",
        title: "Подзадача Alpha",
        parentId: "a-root",
      }),
      makeS9Task({
        id: "b-root",
        humanId: "BET-1",
        projectId: "s9p-b",
        columnId: "s9p-b-done",
        title: "Отчёт Beta",
        description: "Описание Beta",
      }),
      makeS9Task({
        id: "old-a-1",
        humanId: "ALP-OLD",
        projectId: "s9p-a",
        columnId: "s9p-a-done",
        title: "Старый архив A",
        archivedAt: "2026-12-20T10:00:00.000Z",
      }),
      ...Array.from({ length: 24 }, (_, index) =>
        makeS9Task({
          id: `old-b-${index + 1}`,
          humanId: `BET-OLD-${index + 1}`,
          projectId: "s9p-b",
          columnId: "s9p-b-done",
          title: `Архив B ${index + 1}`,
          archivedAt: "2026-12-20T10:00:00.000Z",
        }),
      ),
    ];
    const collectS9SubtreeIds = (rootId: string): string[] => {
      const queue = [rootId];
      const seen = new Set<string>();
      const result: string[] = [];
      while (queue.length > 0) {
        const id = queue.shift();
        if (!id || seen.has(id)) {
          continue;
        }
        seen.add(id);
        result.push(id);
        for (const item of s9Tasks) {
          if (item.parentId === id) {
            queue.push(item.id);
          }
        }
      }
      return result;
    };
    const summaryBoardFor = (workspaceId: string): WorkspaceSummaryBoardDto => {
      const projects: SummaryBoardProjectDto[] = (workspaceProjectIds[workspaceId] ?? []).map(
        (projectId) => {
          const definition = projectById.get(projectId)!;
          const columns = columnsByProject.get(projectId)!;
          return {
            id: definition.id,
            name: definition.name,
            prefix: definition.prefix,
            color: definition.color,
            icon: definition.icon,
            archivedAt: definition.archivedAt,
            permissions: s9PermissionsFor(definition.id, definition.workspaceId),
            columns,
          };
        },
      );
      const columns: WorkspaceSummaryBoardDto["columns"] = [];
      for (const summaryProject of projects) {
        for (const column of summaryProject.columns) {
          const key = `name:${column.name.trim().toLowerCase()}`;
          const tasks = s9Tasks.filter(
            (item) =>
              item.projectId === summaryProject.id &&
              item.columnId === column.id &&
              item.archivedAt === null,
          );
          const existing = columns.find((item) => item.key === key);
          if (existing) {
            existing.sourceProjectIds = [...existing.sourceProjectIds, summaryProject.id];
            existing.sourceColumns = [
              ...(existing.sourceColumns ?? []),
              { projectId: summaryProject.id, columnId: column.id },
            ];
            existing.tasks = [...existing.tasks, ...tasks];
            continue;
          }
          columns.push({
            id: key,
            key,
            title: column.name,
            color: column.color,
            position: column.position,
            isDone: column.isDoneColumn,
            hidden: column.hidden,
            sourceProjectIds: [summaryProject.id],
            sourceColumns: [{ projectId: summaryProject.id, columnId: column.id }],
            tasks,
          });
        }
      }
      return {
        workspaceId,
        columns,
        projects,
        tags: [],
        fieldSettingsByProject: {},
        fieldValuesByTask: {},
      };
    };
    window.fetch = async (input, init) => {
      const url = new URL(String(input), location.origin);
      const path = url.pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      const segments = path.split("/");
      if (method === "GET" && path.endsWith("/projects") && path.startsWith("/api/workspaces/")) {
        const workspaceId = segments[3] ?? "";
        const projects = (workspaceProjectIds[workspaceId] ?? [])
          .map((id) => projectById.get(id))
          .filter((item): item is ProjectDto => item !== undefined);
        return Response.json({ projects });
      }
      if (
        method === "GET" &&
        path.endsWith("/summary-board") &&
        path.startsWith("/api/workspaces/")
      ) {
        const workspaceId = segments[3] ?? "";
        return Response.json({ board: summaryBoardFor(workspaceId) });
      }
      if (method === "GET" && path.startsWith("/api/workspaces/") && path.endsWith("/members")) {
        return Response.json({ members: [] });
      }
      if (method === "GET" && path.startsWith("/api/workspaces/") && path.endsWith("/tags")) {
        return Response.json({ tags: [] });
      }
      if (method === "GET" && path.startsWith("/api/workspaces/") && path.endsWith("/places")) {
        return Response.json({ places: [], total: 0, limit: 20, offset: 0 });
      }
      if (method === "GET" && path.startsWith("/api/workspaces/") && path.endsWith("/tasks")) {
        const workspaceId = segments[3] ?? "";
        const archived = url.searchParams.get("archived");
        const statusIds = (url.searchParams.get("status") ?? "").split(",").filter(Boolean);
        const projectIds = (url.searchParams.get("projectIds") ?? "").split(",").filter(Boolean);
        const needle = (url.searchParams.get("search") ?? "").trim().toLowerCase();
        const limit = Number(url.searchParams.get("limit") ?? "25");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const workspaceProjects = new Set(workspaceProjectIds[workspaceId] ?? []);
        const matches = s9Tasks
          .filter((item) => {
            if (!workspaceProjects.has(item.projectId)) return false;
            if (projectIds.length > 0 && !projectIds.includes(item.projectId)) return false;
            if (statusIds.length > 0 && !statusIds.includes(item.columnId)) return false;
            if (archived === "archived" && item.archivedAt === null) return false;
            if (archived === "active" && item.archivedAt !== null) return false;
            if (
              needle.length > 0 &&
              !item.title.toLowerCase().includes(needle) &&
              !item.description.toLowerCase().includes(needle)
            ) {
              return false;
            }
            return true;
          })
          .sort((left, right) => {
            const leftAt = left.archivedAt ?? "";
            const rightAt = right.archivedAt ?? "";
            if (leftAt !== rightAt) return leftAt < rightAt ? 1 : -1;
            if (left.position !== right.position) return left.position - right.position;
            return left.id.localeCompare(right.id);
          });
        return Response.json({
          tasks: matches.slice(offset, offset + limit),
          total: matches.length,
          limit,
          offset,
        });
      }
      if (method === "GET" && path === "/api/maps/config") {
        return Response.json({ enabled: false, geocoderEnabled: false, tilesUrl: null });
      }
      if (method === "POST" && path === "/api/archive-done") {
        s9ArchiveRequests += 1;
        s9ArchiveSeq += 1;
        const archivedAt = `2026-12-30T10:0${s9ArchiveSeq}:00.000Z`;
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly sources?: readonly { readonly projectId: string; readonly columnId: string }[];
        };
        const archivedIds: string[] = [];
        const failures: { taskId: string; code: string }[] = [];
        for (const source of body.sources ?? []) {
          const sourceProject = projectById.get(source.projectId);
          if (
            !sourceProject ||
            !(workspaceProjectIds[sourceProject.workspaceId] ?? []).includes(source.projectId)
          ) {
            failures.push({ taskId: source.columnId, code: "project_not_found" });
            continue;
          }
          const roots = s9Tasks.filter(
            (item) =>
              item.projectId === source.projectId &&
              item.columnId === source.columnId &&
              item.archivedAt === null &&
              item.parentId === null,
          );
          if (!s9CanEdit(source.projectId)) {
            failures.push(...roots.map((item) => ({ taskId: item.id, code: "forbidden" })));
            continue;
          }
          const ids = new Set<string>();
          for (const root of roots) {
            for (const id of collectS9SubtreeIds(root.id)) {
              ids.add(id);
            }
          }
          for (const item of s9Tasks) {
            if (ids.has(item.id) && item.archivedAt === null) {
              item.archivedAt = archivedAt;
              archivedIds.push(item.id);
            }
          }
        }
        return Response.json({
          archivedIds,
          archivedCount: archivedIds.length,
          archivedAt: archivedIds.length > 0 ? archivedAt : null,
          failures,
        });
      }
      if (method === "POST" && /^\/api\/tasks\/[^/]+\/unarchive-tree$/.test(path)) {
        const taskId = segments[3] ?? "";
        const target = s9Tasks.find((item) => item.id === taskId);
        if (!target) {
          return Response.json({ error: "task_not_found" }, { status: 404 });
        }
        if (!s9CanEdit(target.projectId)) {
          return Response.json({ error: "forbidden" }, { status: 403 });
        }
        const ids = new Set(collectS9SubtreeIds(taskId));
        for (const item of s9Tasks) {
          if (ids.has(item.id) && item.archivedAt !== null) {
            item.archivedAt = null;
            s9RestoredIds.push(item.id);
          }
        }
        return Response.json({ task: target });
      }
      if (path.startsWith("/api/tasks/")) {
        const taskId = segments[3] ?? "";
        const target = s9Tasks.find((item) => item.id === taskId);
        if (!target) {
          return Response.json({ error: "task_not_found" }, { status: 404 });
        }
        const suffix = segments.slice(4).join("/");
        if (method === "GET" && suffix === "") return Response.json({ task: target });
        if (method === "GET" && suffix === "fields") return Response.json({ fieldValues: {} });
        if (method === "GET" && suffix === "comments") return Response.json({ comments: [] });
        if (method === "GET" && suffix === "activity") {
          return Response.json({ activity: [], events: [] });
        }
        if (method === "GET" && suffix === "backlinks") return Response.json({ links: [] });
        if (method === "POST" && suffix === "archive") {
          target.archivedAt = "2026-12-30T12:00:00.000Z";
          return Response.json({ task: target });
        }
        if (method === "POST" && suffix === "unarchive") {
          target.archivedAt = null;
          return Response.json({ task: target });
        }
        if (method === "PATCH" && suffix === "") return Response.json({ task: target });
        return new Response(null, { status: 503 });
      }
      if (path.startsWith("/api/projects/")) {
        const projectId = segments[3] ?? "";
        const definition = projectById.get(projectId);
        if (!definition) {
          return Response.json({ error: "project_not_found" }, { status: 404 });
        }
        const suffix = segments.slice(4).join("/");
        if (method === "GET" && suffix === "permissions") {
          return Response.json({
            permissions: s9PermissionsFor(definition.id, definition.workspaceId),
          });
        }
        if (method === "GET" && suffix === "columns") {
          const columns = (columnsByProject.get(projectId) ?? []).map((column) => ({
            id: column.id,
            workspaceId: definition.workspaceId,
            projectId: definition.id,
            name: column.name,
            color: column.color,
            position: column.position,
            isDoneColumn: column.isDoneColumn,
            hidden: column.hidden,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
          }));
          return Response.json({ columns });
        }
        if (method === "GET" && suffix === "fields") return Response.json({ fields: [] });
        if (method === "GET" && suffix === "tasks") {
          const items = s9Tasks.filter(
            (item) => item.projectId === projectId && item.archivedAt === null,
          );
          return Response.json({ tasks: items, total: items.length, limit: 200, offset: 0 });
        }
        return new Response(null, { status: 503 });
      }
      return new Response(null, { status: 503 });
    };
    const S9SummaryHarness = () => {
      const scope = useSummaryScope(
        "u",
        "ws",
        [workspaces[0]!, workspaces[1]!],
        0,
        true,
        true,
        () => true,
      );
      const [panelTaskId, setPanelTaskId] = useState<string | null>(null);
      return (
        <div>
          <SummaryBoardWorkspace
            scope={scope}
            onSettings={() => {}}
            columnsSlot={null}
            workspace={workspaces[0]!}
            workspaces={[workspaces[0]!, workspaces[1]!]}
            userId="u"
            refreshToken={0}
            columnsVersion={0}
            onOpenTask={setPanelTaskId}
            onCreateProject={async () => {}}
          />
          {panelTaskId ? (
            <TaskPanel
              key={panelTaskId}
              taskId={panelTaskId}
              userId="u"
              onClose={() => setPanelTaskId(null)}
              onChanged={() => {}}
              onOpenTask={setPanelTaskId}
            />
          ) : null}
        </div>
      );
    };
    const archiveToggleText = () =>
      document.querySelector(".column-archive-toggle")?.textContent ?? "";
    const waitArchiveCount = async (count: number) => {
      for (let i = 0; i < 100 && !archiveToggleText().includes(`Архив (${count})`); i++) {
        await frame();
      }
      await settle();
    };
    try {
      root.render(<S9SummaryHarness />);
      for (
        let i = 0;
        i < 100 &&
        !(
          document.querySelector(".summary-board-workspace .column-archive-toggle") &&
          document.querySelector('[data-task-id="a-root"]') &&
          document.querySelector('[data-task-id="b-root"]')
        );
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        archiveToggleText().includes("Архив (25)"),
        "summary archive counter missing initial archived tasks",
      );
      assert(
        find(".column-archive-hide").textContent?.includes("Скрыть выполненные в архив (2)") ===
          true,
        "summary hide action missing active root count",
      );
      find(".column-archive-hide").click();
      await waitArchiveCount(28);
      assert(s9ArchiveRequests === 1, "summary hide should issue one batch request");
      assert(
        !document.querySelector('[data-task-id="a-root"]') &&
          !document.querySelector('[data-task-id="b-root"]'),
        "summary hide did not remove active done cards",
      );
      assert(
        s9Tasks
          .filter((item) => ["a-root", "a-child", "b-root"].includes(item.id))
          .every((item) => item.archivedAt === "2026-12-30T10:01:00.000Z"),
        "summary hide did not archive one shared batch timestamp",
      );

      find(".column-archive-toggle").click();
      for (
        let i = 0;
        i < 100 && document.querySelectorAll(".column-archive-row").length !== 25;
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        document.querySelectorAll(".column-archive-row").length === 25,
        "summary archive first page did not load",
      );
      const moreButton = find(".column-archive-more");
      assert(moreButton.textContent?.includes("Показать ещё") === true, "load more missing");
      moreButton.click();
      for (
        let i = 0;
        i < 100 && document.querySelectorAll(".column-archive-row").length !== 28;
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        document.querySelectorAll(".column-archive-row").length === 28,
        "archive load more did not append old tasks",
      );
      assert(
        document.querySelectorAll(".column-archive-batch").length === 2,
        "summary archive batches were not grouped",
      );

      s9Tasks.push(
        makeS9Task({
          id: "b-new",
          humanId: "BET-NEW",
          projectId: "s9p-b",
          columnId: "s9p-b-done",
          title: "Новая выполненная B",
        }),
      );
      root.render(null);
      await settle();
      root.render(<S9SummaryHarness />);
      for (
        let i = 0;
        i < 100 &&
        !(
          document.querySelector('[data-task-id="b-new"]') &&
          archiveToggleText().includes("Архив (28)")
        );
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        archiveToggleText().includes("Архив (28)"),
        "summary archive counter lost after reload",
      );
      find(".column-archive-hide").click();
      await waitArchiveCount(29);
      assert(s9ArchiveRequests === 2, "repeat hide should be a single batch request");
      assert(
        (s9Tasks.find((item) => item.id === "old-a-1")?.archivedAt ?? null) ===
          "2026-12-20T10:00:00.000Z",
        "repeat hide changed old archive batch",
      );
      assert(
        (s9Tasks.find((item) => item.id === "b-new")?.archivedAt ?? null) ===
          "2026-12-30T10:02:00.000Z",
        "repeat hide did not archive only the new task",
      );

      find(".column-archive-toggle").click();
      for (
        let i = 0;
        i < 100 && document.querySelectorAll(".column-archive-row").length !== 25;
        i++
      ) {
        await frame();
      }
      await settle();
      const archiveSearch = find('.column-archive-panel input[type="search"]') as HTMLInputElement;
      setInput(archiveSearch, "Уникальный");
      for (
        let i = 0;
        i < 140 &&
        !(
          document.querySelectorAll(".column-archive-row").length === 1 &&
          document.querySelector(".column-archive-open")?.textContent?.includes("Уникальный отчёт")
        );
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        document.querySelectorAll(".column-archive-row").length === 1 &&
          find(".column-archive-open").textContent?.includes("Уникальный отчёт") === true,
        "summary archive search did not filter rows",
      );
      find(".column-archive-open").click();
      for (let i = 0; i < 100 && !document.querySelector(".task-panel"); i++) {
        await frame();
      }
      await settle();
      assert(
        find(".task-panel-header").textContent?.includes("Уникальный отчёт") === true,
        "archive row did not open full task panel",
      );
      assert(
        (find(".task-description textarea") as HTMLTextAreaElement).value === "Описание Alpha",
        "full task panel lost archived description",
      );
      find('.task-panel-header [aria-label="Закрыть"]').click();
      for (let i = 0; i < 80 && document.querySelector(".task-panel"); i++) {
        await frame();
      }
      await settle();
      find(".column-archive-restore").click();
      for (let i = 0; i < 100 && !document.querySelector('[data-task-id="a-root"]'); i++) {
        await frame();
      }
      await settle();
      assert(
        Boolean(document.querySelector('[data-task-id="a-root"]')),
        "restored task did not return to summary done column",
      );
      assert(
        s9RestoredIds.includes("a-root") && s9RestoredIds.includes("a-child"),
        "summary restore did not cascade archived subtask",
      );
      await waitArchiveCount(27);

      s9Tasks.push(
        makeS9Task({
          id: "b-locked",
          humanId: "BET-LOCKED",
          projectId: "s9p-b",
          columnId: "s9p-b-done",
          title: "Недоступная для архива B",
        }),
      );
      s9ViewerProjects.add("s9p-b");
      root.render(null);
      await settle();
      root.render(<S9SummaryHarness />);
      for (
        let i = 0;
        i < 100 &&
        !(
          document.querySelector('[data-task-id="b-locked"]') &&
          archiveToggleText().includes("Архив (27)")
        );
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        find(".column-archive-hide").textContent?.includes("Скрыть выполненные в архив (2)") ===
          true,
        "summary partial-rights hide count incorrect",
      );
      find(".column-archive-hide").click();
      await waitArchiveCount(29);
      assert(
        Boolean(document.querySelector('[data-task-id="b-locked"]')),
        "summary hide archived task from read-only project",
      );
      assert(
        find(".column-archive-message.field-error").textContent?.includes("Недостаточно прав") ===
          true,
        "summary partial failure message missing",
      );

      s9ReadOnly = true;
      root.render(null);
      await settle();
      root.render(<S9SummaryHarness />);
      for (
        let i = 0;
        i < 100 &&
        !(
          document.querySelector('[data-task-id="b-locked"]') &&
          archiveToggleText().includes("Архив (29)")
        );
        i++
      ) {
        await frame();
      }
      await settle();
      assert(!document.querySelector(".column-archive-hide"), "read-only saw hide action");
      find(".column-archive-toggle").click();
      for (
        let i = 0;
        i < 100 && document.querySelectorAll(".column-archive-row").length !== 25;
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        document.querySelectorAll(".column-archive-row").length === 25,
        "read-only archive list missing",
      );
      assert(!document.querySelector(".column-archive-restore"), "read-only saw restore action");
    } finally {
      root.render(null);
      await settle();
      window.fetch = originalFetch;
      localStorage.removeItem(summarySelectionKey);
      localStorage.removeItem(summaryColumnsKey);
      localStorage.removeItem(summaryColumnPrefsKey);
    }
  }

  // Sprint 8 stage 5: mirror creation dialog, mirror badge and original navigation
  {
    let stage5NextId = 1;
    const stage5MirrorCall: {
      value: { url: string; method: string; projectId: string; columnId: string } | null;
    } = { value: null };
    const stage5Opened: string[] = [];
    const originalFetch = window.fetch;
    const Stage5Harness = () => {
      const [tasks, setTasks] = useState<TaskDto[]>([
        {
          ...task,
          id: "s5-1",
          humanId: "S5-1",
          title: "Оригинал",
          columnId: "col-1",
          status: "col-1",
        },
        {
          ...task,
          id: "s5-m",
          humanId: "S5-M",
          title: "Зеркало",
          columnId: "col-1",
          status: "col-1",
          mirrorOfTaskId: "s5-1",
        },
      ]);
      const g1 = makeGroup({
        id: "col-1",
        key: "col-1",
        title: "В работе",
        tasks: tasks.filter((item) => item.columnId === "col-1" && item.archivedAt === null),
      });
      const g2 = makeGroup({
        id: "col-2",
        key: "col-2",
        title: "Готово",
        isDone: true,
        tasks: tasks.filter((item) => item.columnId === "col-2" && item.archivedAt === null),
      });
      return (
        <BoardView
          groups={[g1, g2]}
          groupBy="status"
          members={[]}
          permissionsByProject={{
            [task.projectId]: permissions,
            "p-2": { ...permissions, projectId: "p-2" },
            "p-3": { ...permissions, projectId: "p-3", workspaceId: "ws-other" },
            "p-4": {
              ...readOnly,
              projectId: "p-4",
            },
            "p-5": {
              ...permissions,
              projectId: "p-5",
              taskFlags: { assigned: flags, unassigned: readerFlags },
            },
          }}
          columnsByProject={{
            [task.projectId]: [
              { id: "col-1", name: "В работе" },
              { id: "col-hidden", name: "Скрытая" },
            ],
            "p-2": [{ id: "col-2", name: "Готово" }],
            "p-3": [{ id: "col-3", name: "Чужая" }],
            "p-4": [{ id: "col-4", name: "Просмотр" }],
            "p-5": [{ id: "col-5", name: "Без прав" }],
          }}
          mirrorColumnsByProject={{
            [task.projectId]: [{ id: "col-1", name: "В работе" }],
            "p-2": [{ id: "col-2", name: "Готово" }],
            "p-3": [{ id: "col-3", name: "Чужая" }],
            "p-4": [{ id: "col-4", name: "Просмотр" }],
            "p-5": [{ id: "col-5", name: "Без прав" }],
          }}
          projectOptions={[
            { id: task.projectId, name: "Проект A" },
            { id: "p-2", name: "Проект B" },
            { id: "p-3", name: "Проект C" },
            { id: "p-4", name: "Проект D" },
            { id: "p-5", name: "Проект E" },
          ]}
          userId="u"
          movingTaskId={null}
          onOpenTask={(id) => stage5Opened.push(id)}
          onMove={() => {}}
          onCreateMirror={async (source, projectId, columnId) => {
            const created = await api.createTaskMirror(source.id, { projectId, columnId });
            setTasks((prev) => [...prev, created]);
          }}
        />
      );
    };
    window.fetch = async (url, init) => {
      const fullUrl = String(url);
      const path = new URL(fullUrl, location.origin).pathname;
      if (path === "/api/tasks/s5-1/mirror" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as {
          projectId: string;
          columnId: string;
        };
        stage5MirrorCall.value = {
          url: path,
          method: init.method,
          projectId: body.projectId,
          columnId: body.columnId,
        };
        stage5NextId += 1;
        const created: TaskDto = {
          ...task,
          id: `s5-created-${stage5NextId}`,
          humanId: `S5-C${stage5NextId}`,
          title: "Оригинал",
          projectId: body.projectId,
          columnId: body.columnId,
          status: body.columnId,
          mirrorOfTaskId: "s5-1",
        };
        return Response.json({ task: created }, { status: 201 });
      }
      return new Response(null, { status: 503 });
    };
    try {
      root.render(<Stage5Harness />);
      await settle();

      // Mirror badge opens the original.
      find('[data-task-id="s5-m"] .card-mirror-badge').click();
      await settle();
      assert(stage5Opened.includes("s5-1"), "mirror badge did not open the original task");

      // In selection mode the mirror badge selects the card instead of opening the original.
      const openedBeforeSelection = stage5Opened.length;
      find('[aria-label="Действия с задачей S5-1"]').click();
      await settle();
      Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"))
        .find((btn) => btn.textContent?.includes("Выделить несколько"))!
        .click();
      await settle();
      find('[data-task-id="s5-m"] .card-mirror-badge').click();
      await settle();
      assert(
        stage5Opened.length === openedBeforeSelection,
        "mirror badge opened the original task in selection mode",
      );
      assert(
        find('[data-task-id="s5-m"] .card-select-checkbox').getAttribute("aria-checked") === "true",
        "mirror badge did not select the card in selection mode",
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      assert(!document.querySelector(".bulk-actions-bar"), "selection mode did not exit");

      // Card menu -> Создать зеркало -> dialog -> project/column selection -> board update.
      find('[aria-label="Действия с задачей S5-1"]').click();
      await settle();
      Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"))
        .find((btn) => btn.textContent?.includes("Создать зеркало"))!
        .click();
      await settle();
      const dialog = find(".mirror-task-dialog");
      assert(Boolean(dialog), "mirror dialog did not open");
      const dialogRect = dialog.getBoundingClientRect();
      assert(
        dialogRect.left >= 0 &&
          dialogRect.right <= innerWidth + 1 &&
          dialogRect.top >= 0 &&
          dialogRect.bottom <= innerHeight + 1,
        "mirror dialog does not fit viewport",
      );
      assert(
        document.documentElement.scrollWidth <= innerWidth,
        "mirror dialog causes horizontal page overflow",
      );
      const selects = Array.from(dialog.querySelectorAll<HTMLSelectElement>("select"));
      assert(selects.length === 2, "mirror dialog must have project and column selects");
      const mirrorProjectValues = Array.from(selects[0]!.options).map((option) => option.value);
      assert(
        !mirrorProjectValues.includes("p-3") &&
          !mirrorProjectValues.includes("p-4") &&
          !mirrorProjectValues.includes("p-5"),
        "mirror dialog included projects without workspace/edit permissions",
      );
      const currentProjectColumnValues = Array.from(selects[1]!.options).map(
        (option) => option.value,
      );
      assert(
        !currentProjectColumnValues.includes("col-hidden"),
        "mirror dialog included a hidden column of the current project",
      );
      setSelect(selects[0]!, "p-2");
      await settle();
      const updatedSelects = Array.from(
        document.querySelectorAll<HTMLSelectElement>(".mirror-task-dialog select"),
      );
      setSelect(updatedSelects[1]!, "col-2");
      await settle();
      dialog
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
      assert(
        stage5MirrorCall.value?.url === "/api/tasks/s5-1/mirror" &&
          stage5MirrorCall.value?.method === "POST" &&
          stage5MirrorCall.value?.projectId === "p-2" &&
          stage5MirrorCall.value?.columnId === "col-2",
        "mirror dialog did not call the mirror API with selected project/column",
      );
      assert(
        Boolean(document.querySelector('[data-task-id^="s5-created-"] .card-mirror-badge')),
        "created mirror did not render with mirror badge",
      );
      assert(!document.querySelector(".mirror-task-dialog"), "mirror dialog did not close");

      const mirrorMenuTrigger = find('[aria-label="Действия с задачей S5-M"]');
      mirrorMenuTrigger.click();
      await settle();
      assert(
        !Array.from(
          document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"),
        ).some((btn) => btn.textContent?.includes("Создать зеркало")),
        "mirror task menu offered mirror creation",
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();

      // Escape closes the dialog and focus returns to the original card menu trigger.
      const originalMenuTrigger = find('[aria-label="Действия с задачей S5-1"]');
      originalMenuTrigger.click();
      await settle();
      Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"))
        .find((btn) => btn.textContent?.includes("Создать зеркало"))!
        .click();
      await settle();
      assert(
        Boolean(document.querySelector(".mirror-task-dialog")),
        "mirror dialog did not reopen",
      );
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      assert(!document.querySelector(".mirror-task-dialog"), "Escape did not close mirror dialog");
      assert(
        document.activeElement === originalMenuTrigger,
        "mirror dialog Escape did not return focus to the card menu trigger",
      );
    } finally {
      root.render(null);
      await settle();
      window.fetch = originalFetch;
    }
  }

  // Sprint 8 stage 5: async loading of mirror dialog and post-creation content sync
  {
    let asyncCreatedId = "";
    let boardFetchCount = 0;
    let renamedTitlePatch: string | null = null;
    const mirrorMetaControl: { resolve: (() => void) | null } = { resolve: null };
    const mirrorMetaReady = new Promise<void>((resolve) => {
      mirrorMetaControl.resolve = resolve;
    });
    const asyncOpened: string[] = [];
    const originalFetch = window.fetch;
    const asyncSlot = document.createElement("div");
    document.body.append(asyncSlot);
    const asyncProjectA: ProjectDto = {
      ...project,
      id: "9",
      workspaceId: "ws",
      name: "Проект A",
    };
    const asyncProjectB: ProjectDto = {
      ...project,
      id: "p-2",
      workspaceId: "ws",
      name: "Проект B",
    };
    const asyncProjectC: ProjectDto = {
      ...project,
      id: "p-3",
      workspaceId: "ws-other",
      name: "Проект C",
    };
    const asyncProjectD: ProjectDto = {
      ...project,
      id: "p-4",
      workspaceId: "ws",
      name: "Проект D",
    };
    const asyncColumnsA: ColumnDto[] = [
      {
        id: "col-1",
        name: "В работе",
        workspaceId: "ws",
        projectId: asyncProjectA.id,
        position: 0,
        color: null,
        isDoneColumn: false,
        hidden: false,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      },
      {
        id: "col-2",
        name: "Готово",
        workspaceId: "ws",
        projectId: asyncProjectA.id,
        position: 1,
        color: null,
        isDoneColumn: true,
        hidden: false,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      },
      {
        id: "col-hidden",
        name: "Скрытая",
        workspaceId: "ws",
        projectId: asyncProjectA.id,
        position: 2,
        color: null,
        isDoneColumn: false,
        hidden: true,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      },
    ];
    const serverTasks: TaskDto[] = [
      {
        ...task,
        id: "s5a-1",
        projectId: asyncProjectA.id,
        humanId: "S5A-1",
        title: "Оригинал async",
        columnId: "col-1",
        status: "col-1",
        archivedAt: null,
      },
    ];
    const buildAsyncBoard = (): BoardDto => ({
      projectId: asyncProjectA.id,
      boardSettings: asyncProjectA.boardSettings,
      groupBy: "status",
      columns: [
        makeGroup({
          id: "col-1",
          key: "col-1",
          title: "В работе",
          position: 0,
          tasks: serverTasks
            .filter((item) => item.columnId === "col-1")
            .map((item) => ({ ...item })),
        }),
        makeGroup({
          id: "col-2",
          key: "col-2",
          title: "Готово",
          position: 1,
          isDone: true,
          tasks: serverTasks
            .filter((item) => item.columnId === "col-2")
            .map((item) => ({ ...item })),
        }),
      ],
    });
    window.fetch = async (url, init) => {
      const fullUrl = String(url);
      const path = new URL(fullUrl, location.origin).pathname;
      const method = init?.method ?? "GET";
      if (path === "/api/projects/9/permissions") {
        return Response.json({ permissions: editor });
      }
      if (path === "/api/projects/9/columns") {
        return Response.json({ columns: asyncColumnsA });
      }
      if (path === "/api/workspaces/ws/members") {
        return Response.json({ members: [] });
      }
      if (path === "/api/workspaces/ws/tags") {
        return Response.json({ tags: [] });
      }
      if (path === "/api/projects/9/fields") {
        return Response.json({ fields: [] });
      }
      if (path === "/api/task-fields/batch") {
        return Response.json({ fieldValuesByTask: {} });
      }
      if (path === "/api/projects/9/board") {
        boardFetchCount += 1;
        return Response.json({ board: buildAsyncBoard() });
      }
      if (path === "/api/projects/p-2/columns") {
        await mirrorMetaReady;
        return Response.json({
          columns: [
            {
              ...asyncColumnsA[1]!,
              id: "col-p2",
              projectId: "p-2",
              name: "Готово",
              position: 0,
            },
          ],
        });
      }
      if (path === "/api/projects/p-2/permissions") {
        await mirrorMetaReady;
        return Response.json({
          permissions: { ...permissions, projectId: "p-2", workspaceId: "ws" },
        });
      }
      if (path === "/api/projects/p-3/columns") {
        return Response.json({
          columns: [
            {
              ...asyncColumnsA[0]!,
              id: "col-3",
              projectId: "p-3",
              workspaceId: "ws-other",
              name: "Чужая",
            },
          ],
        });
      }
      if (path === "/api/projects/p-3/permissions") {
        return Response.json({
          permissions: { ...permissions, projectId: "p-3", workspaceId: "ws-other" },
        });
      }
      if (path === "/api/projects/p-4/columns") {
        return Response.json({
          columns: [
            {
              ...asyncColumnsA[0]!,
              id: "col-4",
              projectId: "p-4",
              name: "Просмотр",
            },
          ],
        });
      }
      if (path === "/api/projects/p-4/permissions") {
        return Response.json({
          permissions: { ...readOnly, projectId: "p-4", workspaceId: "ws" },
        });
      }
      if (path === "/api/tasks/s5a-1/mirror" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          projectId: string;
          columnId: string;
        };
        const source = serverTasks.find((item) => item.id === "s5a-1")!;
        const created: TaskDto = {
          ...source,
          id: "s5a-mirror",
          humanId: "S5A-M1",
          projectId: body.projectId,
          columnId: body.columnId,
          status: body.columnId,
          mirrorOfTaskId: "s5a-1",
        };
        asyncCreatedId = created.id;
        serverTasks.push(created);
        return Response.json({ task: created }, { status: 201 });
      }
      if (path === "/api/tasks/s5a-1" && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title?: string };
        if (typeof body.title === "string") {
          renamedTitlePatch = body.title;
          for (let index = 0; index < serverTasks.length; index += 1) {
            const item = serverTasks[index]!;
            if (item.id === "s5a-1" || item.mirrorOfTaskId === "s5a-1") {
              serverTasks[index] = { ...item, title: body.title };
            }
          }
        }
        return Response.json({ task: serverTasks.find((item) => item.id === "s5a-1")! });
      }
      return new Response(null, { status: 503 });
    };
    try {
      root.render(
        <ProjectWorkspace
          columnsSlot={asyncSlot}
          project={asyncProjectA}
          projects={[asyncProjectA, asyncProjectB, asyncProjectC, asyncProjectD]}
          workspace={workspaces[0]!}
          refreshToken={0}
          action={null}
          onActionHandled={() => {}}
          onOpenTask={(id) => asyncOpened.push(id)}
        />,
      );
      for (let i = 0; i < 60 && !document.querySelector('[data-task-id="s5a-1"]'); i++) {
        await frame();
      }
      await settle();

      // Open the dialog before async mirror metadata arrives.
      find('[aria-label="Действия с задачей S5A-1"]').click();
      await settle();
      Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"))
        .find((btn) => btn.textContent?.includes("Создать зеркало"))!
        .click();
      await settle();
      const pendingDialog = find(".mirror-task-dialog");
      assert(
        pendingDialog.querySelectorAll("select").length === 0,
        "mirror dialog should show empty state while columns load asynchronously",
      );

      // Resolve async mirror metadata and verify selects populate with filtered options.
      mirrorMetaControl.resolve?.();
      for (
        let i = 0;
        i < 60 && document.querySelectorAll(".mirror-task-dialog select").length !== 2;
        i++
      ) {
        await frame();
      }
      await settle();
      const loadedSelects = Array.from(
        document.querySelectorAll<HTMLSelectElement>(".mirror-task-dialog select"),
      );
      assert(
        loadedSelects.length === 2,
        "mirror dialog did not populate selects after async columns loaded",
      );
      const loadedProjectValues = Array.from(loadedSelects[0]!.options).map(
        (option) => option.value,
      );
      assert(
        loadedProjectValues.includes(asyncProjectA.id) &&
          loadedProjectValues.includes("p-2") &&
          !loadedProjectValues.includes("p-3") &&
          !loadedProjectValues.includes("p-4"),
        "async mirror dialog did not filter unauthorized or cross-workspace projects",
      );
      setSelect(loadedSelects[0]!, asyncProjectA.id);
      await settle();
      const nextSelects = Array.from(
        document.querySelectorAll<HTMLSelectElement>(".mirror-task-dialog select"),
      );
      const columnValues = Array.from(nextSelects[1]!.options).map((option) => option.value);
      assert(
        columnValues.includes("col-1") &&
          columnValues.includes("col-2") &&
          !columnValues.includes("col-hidden"),
        "async mirror dialog exposed hidden columns",
      );
      setSelect(nextSelects[1]!, "col-2");
      await settle();
      document
        .querySelector(".mirror-task-dialog form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      for (
        let i = 0;
        i < 60 &&
        (!document.querySelector('[data-task-id="s5a-mirror"]') ||
          document.querySelector(".mirror-task-dialog"));
        i++
      ) {
        await frame();
      }
      await settle();
      assert(asyncCreatedId === "s5a-mirror", "async mirror creation did not return mirror task");
      const createdCard = find('[data-task-id="s5a-mirror"]');
      assert(
        createdCard.querySelector(".card-title")?.textContent === "Оригинал async",
        "created mirror card did not copy original title",
      );
      createdCard.querySelector<HTMLButtonElement>(".card-mirror-badge")?.click();
      await settle();
      assert(
        asyncOpened.includes("s5a-1"),
        "created mirror badge did not navigate to the original task",
      );

      // Rename the original through the UI and verify the app refreshes the synced mirror title.
      const boardFetchesBeforeRename = boardFetchCount;
      find('[aria-label="Действия с задачей S5A-1"]').click();
      await settle();
      Array.from(document.querySelectorAll<HTMLButtonElement>(".card-menu .card-menu-item"))
        .find((btn) => btn.textContent?.includes("Переименовать"))!
        .click();
      await settle();
      const renameInput = find('.modal input[type="text"]') as HTMLInputElement;
      setInput(renameInput, "Синхронизировано");
      await settle();
      document
        .querySelector(".modal form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      for (
        let i = 0;
        i < 60 &&
        (boardFetchCount <= boardFetchesBeforeRename ||
          document.querySelector('[data-task-id="s5a-mirror"] .card-title')?.textContent !==
            "Синхронизировано");
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        renamedTitlePatch === "Синхронизировано",
        "rename dialog did not send PATCH for the original task",
      );
      assert(
        boardFetchCount > boardFetchesBeforeRename,
        "ProjectWorkspace did not refresh the board after renaming the original task",
      );
      assert(
        find('[data-task-id="s5a-1"] .card-title').textContent === "Синхронизировано" &&
          find('[data-task-id="s5a-mirror"] .card-title').textContent === "Синхронизировано",
        "mirror and original titles did not stay synced after creation",
      );
      const boardColumns = Array.from(document.querySelectorAll<HTMLElement>(".board-column"));
      assert(
        boardColumns.some(
          (col) =>
            col.textContent?.includes("В работе") &&
            Boolean(col.querySelector('[data-task-id="s5a-1"]')) &&
            !col.querySelector('[data-task-id="s5a-mirror"]'),
        ) &&
          boardColumns.some(
            (col) =>
              col.textContent?.includes("Готово") &&
              Boolean(col.querySelector('[data-task-id="s5a-mirror"]')) &&
              !col.querySelector('[data-task-id="s5a-1"]'),
          ),
        "original and created mirror did not stay in independent columns after sync",
      );
    } finally {
      root.render(null);
      await settle();
      window.fetch = originalFetch;
      asyncSlot.remove();
    }
  }

  // Sprint 8 stage 5: mirror badge in TaskPanel opens the original task
  {
    const panelMirrorTask: TaskDto = {
      ...task,
      id: "s5-panel-mirror",
      humanId: "S5-PM",
      title: "Зеркало в панели",
      mirrorOfTaskId: "s5-panel-root",
    };
    const openedFromPanel: string[] = [];
    const originalFetch = window.fetch;
    window.fetch = async (url) => {
      const fullUrl = String(url);
      const path = new URL(fullUrl, location.origin).pathname;
      if (path === `/api/tasks/${panelMirrorTask.id}`) {
        return Response.json({ task: panelMirrorTask });
      }
      if (path === `/api/projects/${panelMirrorTask.projectId}/permissions`) {
        return Response.json({ permissions });
      }
      return new Response(null, { status: 503 });
    };
    try {
      root.render(
        <TaskPanel
          taskId={panelMirrorTask.id}
          userId="u"
          onClose={() => {}}
          onChanged={() => {}}
          onOpenTask={(taskId) => openedFromPanel.push(taskId)}
        />,
      );
      await settle();
      await settle();
      const badge = find(".task-mirror-badge");
      assert(
        badge.getAttribute("aria-label") === "Зеркало задачи: открыть оригинал",
        "TaskPanel mirror badge aria-label missing",
      );
      badge.click();
      await settle();
      assert(
        openedFromPanel.includes("s5-panel-root"),
        "TaskPanel mirror badge did not open the original task",
      );
    } finally {
      root.render(null);
      await settle();
      window.fetch = originalFetch;
    }
  }

  // Sprint 8 stage 3: deep link ?task=<id>, Escape/close without popstate reopen, logout cleanup
  {
    const baseHref = window.location.href;
    const deepLinkTask: TaskDto = {
      ...task,
      id: "deep-link-task",
      humanId: "DL-1",
      title: "Deep Link Task",
    };
    window.history.replaceState(null, "", `${location.pathname}?task=${deepLinkTask.id}`);
    window.fetch = async (url, init) => {
      const fullUrl = String(url);
      const path = new URL(fullUrl, location.origin).pathname;
      const method = init?.method ?? "GET";
      if (path === "/api/auth/me") {
        return Response.json({
          user: {
            id: "u",
            email: "u@example.test",
            displayName: "User",
            background: null,
            createdAt: task.createdAt,
          },
        });
      }
      if (path === "/api/auth/logout" && method === "POST") {
        return Response.json({ ok: true });
      }
      if (path === "/api/workspaces") {
        return Response.json({
          workspaces: [
            {
              id: "ws",
              name: "Команда",
              kind: "team",
              role: "owner",
              ownerId: "u",
              createdAt: task.createdAt,
              color: null,
              icon: null,
              background: null,
            },
          ],
        });
      }
      if (path === "/api/workspaces/ws/projects") return Response.json({ projects: [project] });
      if (path === "/api/workspaces/ws/summary-board") {
        return Response.json({
          board: {
            workspaceId: "ws",
            columns: [],
            projects: [],
            tags: [],
            fieldSettingsByProject: {},
            fieldValuesByTask: {},
          },
        });
      }
      if (path === `/api/tasks/${deepLinkTask.id}`) {
        return Response.json({ task: deepLinkTask });
      }
      if (path === `/api/projects/${deepLinkTask.projectId}/permissions`) {
        return Response.json({ permissions });
      }
      if (path === `/api/projects/${deepLinkTask.projectId}/columns`) {
        return Response.json({ columns });
      }
      if (path === `/api/projects/${deepLinkTask.projectId}/tasks`) {
        return Response.json({ tasks: [deepLinkTask], total: 1, limit: 200, offset: 0 });
      }
      if (path === `/api/tasks/${deepLinkTask.id}/fields`) {
        return Response.json({ fieldValues: {} });
      }
      if (path === `/api/tasks/${deepLinkTask.id}/comments`) {
        return Response.json({ comments: [] });
      }
      if (path === `/api/tasks/${deepLinkTask.id}/activity`) {
        return Response.json({ activity: [], events: [] });
      }
      if (path === `/api/tasks/${deepLinkTask.id}/notes/backlinks`) {
        return Response.json({ notes: [] });
      }
      if (path === `/api/projects/${deepLinkTask.projectId}/fields`) {
        return Response.json({ fields: [] });
      }
      if (path === "/api/workspaces/ws/tags") return Response.json({ tags: [] });
      if (path === "/api/workspaces/ws/members") return Response.json({ members: [] });
      if (path === "/api/workspaces/ws/places") {
        return Response.json({ places: [], total: 0, limit: 20, offset: 0 });
      }
      if (path === "/api/notifications/unread-count") return Response.json({ count: 0 });
      if (path === "/api/notifications") return Response.json({ notifications: [], total: 0 });
      return Response.json({});
    };
    try {
      root.render(<App />);
      for (
        let i = 0;
        i < 80 &&
        !document.querySelector(".task-panel-header")?.textContent?.includes("Deep Link Task");
        i++
      ) {
        await frame();
      }
      await settle();
      assert(
        find(".task-panel-header").textContent?.includes("Deep Link Task") === true,
        "deep link ?task= did not open TaskPanel",
      );
      find('.task-panel-header [aria-label="Закрыть"]').click();
      for (let i = 0; i < 40; i++) {
        await frame();
      }
      await settle();
      assert(!document.querySelector(".task-panel"), "TaskPanel reopened after close/history.back");
      assert(
        !new URLSearchParams(window.location.search).has("task"),
        "?task= remained in URL after closing TaskPanel",
      );

      // Reopen via ?task= and test logout clears ?task=
      window.history.replaceState(null, "", `${location.pathname}?task=${deepLinkTask.id}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
      for (
        let i = 0;
        i < 80 &&
        !document.querySelector(".task-panel-header")?.textContent?.includes("Deep Link Task");
        i++
      ) {
        await frame();
      }
      await settle();
      assert(Boolean(document.querySelector(".task-panel")), "popstate ?task= did not open panel");
      find('.task-panel-header [aria-label="Закрыть"]').click();
      for (let i = 0; i < 40; i++) {
        await frame();
      }
      await settle();
      if (mobile && !find(".sidebar").classList.contains("open")) {
        find('[aria-label="Открыть боковую панель"]').click();
        await settle();
      }
      window.history.replaceState(null, "", `${location.pathname}?task=${deepLinkTask.id}`);
      find(".sidebar-profile-trigger").click();
      await settle();
      const logoutBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.textContent?.trim() === "Выйти из аккаунта",
      );
      assert(Boolean(logoutBtn), "logout button not found in settings");
      logoutBtn!.click();
      for (let i = 0; i < 40; i++) {
        await frame();
      }
      await settle();
      assert(
        !new URLSearchParams(window.location.search).has("task"),
        "?task= remained in URL after logout",
      );
    } finally {
      root.render(null);
      await settle();
      window.history.replaceState(null, "", baseHref);
      window.fetch = originalFetch;
    }
  }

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
  root.render(board("status", true, null, true));
  await settle();
  assert(!document.querySelector(".column-menu-trigger"), "guest can manage columns");
  assert(!document.querySelector('[aria-label^="Добавить задачу"]'), "guest can create task");
  assert(!document.querySelector('[aria-label^="Выполнить задачу"]'), "guest can complete task");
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
  let columnColorUpdates = 0;
  const columnColorPatchState: { failNext: boolean; release: (() => void) | null } = {
    failNext: false,
    release: null,
  };
  const taskColorUpdates: Array<string | null> = [];
  window.fetch = async (input, init) => {
    const path = String(input).split("?")[0];
    const method = init?.method ?? "GET";
    if (path === "/api/projects/9/permissions") return Response.json({ permissions: editor });
    if (path === "/api/workspaces/ws/members") return Response.json({ members: [] });
    if (path === "/api/workspaces/ws/tags") return Response.json({ tags: [] });
    if (path === "/api/projects/9/columns") return Response.json({ columns: completionColumns });
    if (path === "/api/projects/9/columns/col-1" && method === "PATCH") {
      if (columnColorPatchState.failNext) {
        columnColorPatchState.failNext = false;
        await new Promise<void>((resolve) => {
          columnColorPatchState.release = resolve;
        });
        return new Response(null, { status: 503 });
      }
      const body = JSON.parse(String(init?.body)) as { color?: string | null };
      completionColumns[0]!.color = body.color ?? null;
      columnColorUpdates += 1;
      return Response.json({ column: completionColumns[0] });
    }
    if (path === "/api/projects/9/fields") return Response.json({ fields: [] });
    if (path === "/api/task-fields/batch") return Response.json({ fieldValuesByTask: {} });
    if (path === "/api/projects/9/board") return Response.json({ board: completionBoard });
    if (path === "/api/tasks/api-complete-task" && method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as { color?: string | null };
      const targetTask = completionBoard.columns[0]!.tasks[0]!;
      targetTask.color = body.color ?? null;
      taskColorUpdates.push(targetTask.color);
      return Response.json({ task: targetTask });
    }
    if (path === "/api/tasks/api-complete-task/complete" && method === "POST") {
      completionApiAttempts += 1;
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 503 });
  };
  const rolloutSlot = document.createElement("div");
  document.body.append(rolloutSlot);
  let completionApiOpened = 0;
  let rolloutDefaultCardColor: string | null = null;
  let rolloutDefaultColumnColor: string | null = null;
  const renderRolloutWorkspace = () => (
    <ProjectWorkspace
      columnsSlot={rolloutSlot}
      project={project}
      projects={projects}
      workspace={workspaces[0]!}
      refreshToken={0}
      action={null}
      onActionHandled={() => {}}
      defaultCardColor={rolloutDefaultCardColor}
      defaultColumnColor={rolloutDefaultColumnColor}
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
    for (let i = 0; i < 60 && columnColorUpdates === 0; i++) {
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
    assert(columnColorUpdates === 1, "project column color was not saved to server");
    assert(
      getComputedStyle(find("#workspace-tabpanel .column-color")).backgroundColor ===
        "rgb(48, 164, 108)",
      "project column color not applied",
    );
    const columnSurface = find("#workspace-tabpanel .board-column");
    const columnHeader = find("#workspace-tabpanel .board-column .column-header");
    const rootElement = document.documentElement;
    const previousTheme = rootElement.getAttribute("data-theme");
    const previousAppearance = rootElement.getAttribute("data-panel-appearance");
    const previousColumnColors = rootElement.getAttribute("data-column-colors");
    try {
      for (const theme of ["light", "dark"]) {
        rootElement.dataset.theme = theme;
        for (const appearance of ["solid", "translucent", "transparent"]) {
          rootElement.dataset.panelAppearance = appearance;
          rootElement.dataset.columnColors = "on";
          const tintedBackground = getComputedStyle(columnSurface).backgroundColor;
          assert(getComputedStyle(columnHeader).boxShadow !== "none", "missing header accent");
          rootElement.dataset.columnColors = "off";
          assert(
            getComputedStyle(columnSurface).backgroundColor !== tintedBackground,
            `column tint not disabled for ${theme} ${appearance}`,
          );
          assert(getComputedStyle(columnHeader).boxShadow === "none", "header accent not disabled");
          assert(
            getComputedStyle(find("#workspace-tabpanel .column-color")).display === "none",
            "column color marker not disabled",
          );
        }
      }
    } finally {
      for (const [attribute, value] of [
        ["data-theme", previousTheme],
        ["data-panel-appearance", previousAppearance],
        ["data-column-colors", previousColumnColors],
      ] as const) {
        if (value === null) rootElement.removeAttribute(attribute);
        else rootElement.setAttribute(attribute, value);
      }
    }
    const storedPreferences = localStorage.getItem(localPreferencesKey);
    assert(Boolean(storedPreferences), "column preferences not persisted");
    const parsedPreferences = JSON.parse(storedPreferences ?? "{}") as {
      sort?: Record<string, { mode?: string; projectOrder?: string[] }>;
      colors?: Record<string, string | null>;
    };
    assert(
      parsedPreferences.sort?.["col-1"]?.mode === "project" &&
        parsedPreferences.sort?.["col-1"]?.projectOrder?.[0] === "1" &&
        parsedPreferences.colors?.["col-1"] === undefined,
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
    find(".column-menu-item[aria-expanded]").click();
    await settle();
    find(".column-color-clear").click();
    for (let i = 0; i < 60 && columnColorUpdates < 2; i++) {
      await frame();
    }
    await settle();
    assert(columnColorUpdates === 2 && completionColumns[0]!.color === null, "color reset failed");
    assert(
      !find("#workspace-tabpanel .board-column").style.getPropertyValue("--column-tint"),
      "column tint remained after reset",
    );
    columnColorPatchState.failNext = true;
    find(".column-menu-trigger").click();
    await settle();
    find(".column-menu-item[aria-expanded]").click();
    await settle();
    find('[aria-label="Синий"]').click();
    await settle();
    assert(
      find("#workspace-tabpanel .board-column").style.getPropertyValue("--column-tint") ===
        "#3e63dd",
      "column color was not applied optimistically before PATCH resolved",
    );
    for (let i = 0; i < 60 && !columnColorPatchState.release; i++) {
      await frame();
    }
    const releaseColumnColorPatch = columnColorPatchState.release;
    assert(releaseColumnColorPatch !== null, "column color PATCH did not start");
    columnColorPatchState.release = null;
    if (releaseColumnColorPatch) {
      releaseColumnColorPatch();
    }
    for (
      let i = 0;
      i < 60 &&
      Boolean(find("#workspace-tabpanel .board-column").style.getPropertyValue("--column-tint"));
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      !find("#workspace-tabpanel .board-column").style.getPropertyValue("--column-tint") &&
        completionColumns[0]!.color === null,
      "optimistic column color did not roll back after PATCH failure",
    );
    const columnErrorClose = document.querySelector<HTMLButtonElement>(
      ".project-workspace > .banner.error button",
    );
    assert(Boolean(columnErrorClose), "missing error banner after column color PATCH failure");
    columnErrorClose!.click();
    await settle();
    rolloutDefaultCardColor = "#8b5cf6";
    rolloutDefaultColumnColor = "#f76b15";
    root.render(renderRolloutWorkspace());
    await settle();
    assert(
      find("#workspace-tabpanel .board-column").style.getPropertyValue("--column-tint") ===
        "#f76b15",
      "default column color not applied",
    );
    const defaultTaskCard = find("#workspace-tabpanel .task-card");
    assert(
      defaultTaskCard.style.getPropertyValue("--card-tint") === "#8b5cf6" &&
        defaultTaskCard.dataset.taskColor === "default",
      "default card color not applied",
    );
    find('[aria-label="Действия с задачей P-30"]').click();
    await settle();
    find('.card-menu [aria-label="Цвет задачи: Синий"]').click();
    for (let i = 0; i < 60 && taskColorUpdates.length === 0; i++) {
      await frame();
    }
    await settle();
    assert(
      taskColorUpdates[0] === "#3e63dd" &&
        completionBoard.columns[0]!.tasks[0]!.color === "#3e63dd",
      "task color was not saved to server",
    );
    const coloredCard = find("#workspace-tabpanel .task-card");
    assert(
      coloredCard.style.getPropertyValue("--card-tint") === "#3e63dd" &&
        coloredCard.dataset.taskColor === "custom",
      "custom task color did not override default",
    );
    const previousCardTheme = document.documentElement.getAttribute("data-theme");
    try {
      for (const theme of ["light", "dark"]) {
        document.documentElement.dataset.theme = theme;
        assert(
          getComputedStyle(coloredCard).borderInlineStartWidth === "3px",
          `task color accent missing in ${theme} theme`,
        );
      }
    } finally {
      if (previousCardTheme === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", previousCardTheme);
    }
    root.render(null);
    await settle();
    root.render(renderRolloutWorkspace());
    for (let i = 0; i < 60 && !document.querySelector("#workspace-tabpanel .task-card"); i++) {
      await frame();
    }
    await settle();
    assert(
      find("#workspace-tabpanel .task-card").style.getPropertyValue("--card-tint") === "#3e63dd",
      "task color lost after remount",
    );
    find('[aria-label="Действия с задачей P-30"]').click();
    await settle();
    find(".card-menu .column-color-clear").click();
    for (let i = 0; i < 60 && taskColorUpdates.length < 2; i++) {
      await frame();
    }
    await settle();
    assert(
      taskColorUpdates[1] === null && completionBoard.columns[0]!.tasks[0]!.color === null,
      "task color reset failed",
    );
    const resetCard = find("#workspace-tabpanel .task-card");
    assert(
      resetCard.style.getPropertyValue("--card-tint") === "#8b5cf6" &&
        resetCard.dataset.taskColor === "default",
      "task color reset did not fall back to default",
    );
    rolloutDefaultCardColor = null;
    rolloutDefaultColumnColor = null;
    root.render(renderRolloutWorkspace());
    await settle();

    const waitForTransitions = async (element: HTMLElement) => {
      await settle();
      const durations = getComputedStyle(element)
        .transitionDuration.split(",")
        .map((part) => Number.parseFloat(part) * (part.trim().endsWith("ms") ? 1 : 1000))
        .filter((ms) => Number.isFinite(ms) && ms > 0);
      const maxDurationMs = durations.length > 0 ? Math.max(...durations) : 0;
      if (maxDurationMs > 0) {
        const animations =
          typeof element.getAnimations === "function" ? element.getAnimations() : [];
        if (animations.length > 0) {
          await Promise.all(
            animations.map((animation) => animation.finished.catch(() => undefined)),
          );
        } else {
          await new Promise<void>((resolve) => window.setTimeout(resolve, maxDurationMs + 20));
        }
        await settle();
      }
    };
    const previousSurfaceTheme = document.documentElement.getAttribute("data-theme");
    const previousSurfaceColumnColors = document.documentElement.getAttribute("data-column-colors");
    try {
      document.documentElement.dataset.columnColors = "on";
      document.documentElement.dataset.theme = "dark";
      rolloutDefaultCardColor = "surface-light";
      rolloutDefaultColumnColor = null;
      root.render(renderRolloutWorkspace());
      await waitForTransitions(find("#workspace-tabpanel .task-card"));
      const lightCardInDark = find("#workspace-tabpanel .task-card");
      const darkColumnInDark = find("#workspace-tabpanel .board-column");
      assert(
        lightCardInDark.dataset.cardSurface === "light" &&
          !lightCardInDark.style.getPropertyValue("--card-tint") &&
          !darkColumnInDark.dataset.columnSurface,
        "light card surface in dark theme did not apply independently",
      );
      assert(
        getComputedStyle(lightCardInDark).color === "rgb(15, 23, 42)" &&
          getComputedStyle(lightCardInDark).backgroundColor !== "rgb(53, 58, 69)",
        "light card surface in dark theme did not override card text/background",
      );

      rolloutDefaultCardColor = null;
      rolloutDefaultColumnColor = "surface-light";
      root.render(renderRolloutWorkspace());
      await waitForTransitions(find("#workspace-tabpanel .task-card"));
      const defaultDarkCardInLightCol = find("#workspace-tabpanel .task-card");
      const lightColInDark = find("#workspace-tabpanel .board-column");
      assert(
        lightColInDark.dataset.columnSurface === "light" &&
          !lightColInDark.style.getPropertyValue("--column-tint") &&
          !defaultDarkCardInLightCol.dataset.cardSurface &&
          getComputedStyle(defaultDarkCardInLightCol).backgroundColor === "rgb(53, 58, 69)" &&
          getComputedStyle(find("#workspace-tabpanel .column-header h3")).color ===
            "rgb(15, 23, 42)",
        "light column in dark theme leaked tokens into theme-matched card or broke header contrast",
      );

      document.documentElement.dataset.theme = "light";
      rolloutDefaultCardColor = "surface-dark";
      rolloutDefaultColumnColor = "surface-dark";
      root.render(renderRolloutWorkspace());
      await waitForTransitions(find("#workspace-tabpanel .task-card"));
      const darkCardInLight = find("#workspace-tabpanel .task-card");
      const darkColInLight = find("#workspace-tabpanel .board-column");
      assert(
        darkCardInLight.dataset.cardSurface === "dark" &&
          darkColInLight.dataset.columnSurface === "dark" &&
          getComputedStyle(darkCardInLight).backgroundColor === "rgb(53, 58, 69)" &&
          getComputedStyle(darkCardInLight).color === "rgb(248, 250, 252)",
        "dark card/column surfaces in light theme did not apply",
      );

      const previousColumnColorUpdates = columnColorUpdates;
      find(".column-menu-trigger").click();
      await settle();
      find(".column-menu-item[aria-expanded]").click();
      await settle();
      find('[aria-label="Светлая"]').click();
      for (let i = 0; i < 60 && columnColorUpdates === previousColumnColorUpdates; i++) {
        await frame();
      }
      await waitForTransitions(find("#workspace-tabpanel .board-column"));
      const individualColumn = find("#workspace-tabpanel .board-column");
      const individualHeader = find("#workspace-tabpanel .column-header h3");
      const lightColumnBackground = getComputedStyle(individualColumn).backgroundColor;
      assert(
        columnColorUpdates === previousColumnColorUpdates + 1 &&
          completionColumns[0]!.color === "surface-light" &&
          individualColumn.dataset.columnSurface === "light" &&
          getComputedStyle(individualHeader).color === "rgb(15, 23, 42)",
        "individual column surface was not saved and applied",
      );
      document.documentElement.dataset.columnColors = "off";
      await waitForTransitions(individualColumn);
      assert(
        getComputedStyle(individualColumn).backgroundColor !== lightColumnBackground &&
          getComputedStyle(individualHeader).color === "rgb(15, 23, 42)",
        "disabling column colors did not restore theme styles",
      );
      document.documentElement.dataset.columnColors = "on";
      await waitForTransitions(individualColumn);
      assert(
        getComputedStyle(individualColumn).backgroundColor === lightColumnBackground,
        "enabling column colors did not restore the individual surface",
      );
      find(".column-menu-trigger").click();
      await settle();
      find(".column-menu-item[aria-expanded]").click();
      await settle();
      find(".column-color-clear").click();
      for (let i = 0; i < 60 && columnColorUpdates < previousColumnColorUpdates + 2; i++) {
        await frame();
      }
      await waitForTransitions(find("#workspace-tabpanel .board-column"));
      assert(
        columnColorUpdates === previousColumnColorUpdates + 2 &&
          completionColumns[0]!.color === null &&
          find("#workspace-tabpanel .board-column").dataset.columnSurface === "dark" &&
          getComputedStyle(find("#workspace-tabpanel .column-header h3")).color ===
            "rgb(248, 250, 252)",
        "resetting individual column surface did not save or restore the default",
      );
      document.documentElement.dataset.columnColors = "off";
      await waitForTransitions(find("#workspace-tabpanel .board-column"));
      assert(
        getComputedStyle(find("#workspace-tabpanel .column-header h3")).color === "rgb(15, 23, 42)",
        "disabling column colors did not restore theme header tokens",
      );
      document.documentElement.dataset.columnColors = "on";
      await waitForTransitions(find("#workspace-tabpanel .board-column"));
      assert(
        getComputedStyle(find("#workspace-tabpanel .column-header h3")).color ===
          "rgb(248, 250, 252)",
        "enabling column colors did not restore default surface tokens",
      );

      const previousTaskColorUpdates = taskColorUpdates.length;
      find('[aria-label="Действия с задачей P-30"]').click();
      await settle();
      find('.card-menu [aria-label="Цвет задачи: Светлая"]').click();
      for (let i = 0; i < 60 && taskColorUpdates.length === previousTaskColorUpdates; i++) {
        await frame();
      }
      await settle();
      assert(
        taskColorUpdates.length === previousTaskColorUpdates + 1 &&
          taskColorUpdates[previousTaskColorUpdates] === "surface-light" &&
          completionBoard.columns[0]!.tasks[0]!.color === "surface-light",
        "individual task surface was not saved to server",
      );
      assert(
        find("#workspace-tabpanel .task-card").dataset.cardSurface === "light",
        "individual task surface did not override default surface",
      );
      find('[aria-label="Действия с задачей P-30"]').click();
      await settle();
      find(".card-menu .column-color-clear").click();
      for (let i = 0; i < 60 && taskColorUpdates.length < previousTaskColorUpdates + 2; i++) {
        await frame();
      }
      await settle();
      assert(
        taskColorUpdates.length === previousTaskColorUpdates + 2 &&
          taskColorUpdates[previousTaskColorUpdates + 1] === null &&
          completionBoard.columns[0]!.tasks[0]!.color === null,
        "individual task surface reset was not saved to server",
      );
      assert(
        find("#workspace-tabpanel .task-card").dataset.cardSurface === "dark",
        "resetting individual task surface did not fall back to default",
      );

      const nestedSurfaceContainer = document.createElement("div");
      document.body.append(nestedSurfaceContainer);
      const nestedSurfaceRoot = createRoot(nestedSurfaceContainer);
      const renderNestedSurfaceBoard = (parentColor: string | null) => {
        const parentTask: TaskDto = {
          ...task,
          id: "nested-surface-parent",
          humanId: "NS-1",
          title: "Parent surface",
          color: parentColor,
          priority: "high",
          columnId: "col-1",
          status: "col-1",
          position: 0,
        };
        const childTask: TaskDto = {
          ...task,
          id: "nested-surface-child",
          humanId: "NS-2",
          title: "Child theme default",
          parentId: parentTask.id,
          color: null,
          priority: "high",
          columnId: "col-1",
          status: "col-1",
          position: 1,
        };
        const siblingTask: TaskDto = {
          ...task,
          id: "nested-surface-sibling",
          humanId: "NS-3",
          title: "Sibling theme default",
          color: null,
          columnId: "col-1",
          status: "col-1",
          position: 2,
        };
        const group = makeGroup({
          id: "col-1",
          key: "col-1",
          title: "Nested surface",
          tasks: [parentTask, childTask, siblingTask],
        });
        return (
          <BoardView
            groups={[group]}
            groupBy="status"
            members={[]}
            permissionsByProject={{ [task.projectId]: permissions }}
            columnsByProject={{ [task.projectId]: [{ id: "col-1" }] }}
            userId="u"
            movingTaskId={null}
            onOpenTask={() => {}}
            onMove={() => {}}
          />
        );
      };
      try {
        document.documentElement.dataset.theme = "dark";
        nestedSurfaceRoot.render(renderNestedSurfaceBoard("surface-light"));
        await settle();
        find('[aria-label="Подзадачи NS-1: 0 из 1"]').click();
        await settle();
        const nestedParent = find('[data-task-id="nested-surface-parent"]');
        const nestedChild = find('[data-task-id="nested-surface-child"]');
        const nestedSibling = find('[data-task-id="nested-surface-sibling"]');
        await waitForTransitions(nestedParent);
        await waitForTransitions(nestedChild);
        await waitForTransitions(nestedSibling);
        assert(
          nestedParent.dataset.cardSurface === "light" &&
            !nestedChild.dataset.cardSurface &&
            getComputedStyle(nestedParent).color === "rgb(15, 23, 42)" &&
            getComputedStyle(nestedChild).backgroundColor === "rgb(53, 58, 69)" &&
            getComputedStyle(nestedChild).color === "rgb(248, 250, 252)" &&
            getComputedStyle(nestedChild).backgroundColor ===
              getComputedStyle(nestedSibling).backgroundColor &&
            getComputedStyle(
              nestedParent.querySelector<HTMLElement>(":scope > .card-meta > .chip.priority-high")!,
            ).color === "rgb(194, 65, 12)" &&
            getComputedStyle(
              nestedChild.querySelector<HTMLElement>(":scope > .card-meta > .chip.priority-high")!,
            ).color === "rgb(251, 146, 60)",
          "light parent card surface leaked into nested theme-default subtask in dark theme",
        );

        document.documentElement.dataset.theme = "light";
        nestedSurfaceRoot.render(renderNestedSurfaceBoard("surface-dark"));
        await settle();
        const lightThemeParent = find('[data-task-id="nested-surface-parent"]');
        const lightThemeChild = find('[data-task-id="nested-surface-child"]');
        const lightThemeSibling = find('[data-task-id="nested-surface-sibling"]');
        await waitForTransitions(lightThemeParent);
        await waitForTransitions(lightThemeChild);
        await waitForTransitions(lightThemeSibling);
        assert(
          lightThemeParent.dataset.cardSurface === "dark" &&
            !lightThemeChild.dataset.cardSurface &&
            getComputedStyle(lightThemeParent).backgroundColor === "rgb(53, 58, 69)" &&
            getComputedStyle(lightThemeParent).color === "rgb(248, 250, 252)" &&
            getComputedStyle(lightThemeChild).color === "rgb(15, 23, 42)" &&
            getComputedStyle(lightThemeChild).backgroundColor ===
              getComputedStyle(lightThemeSibling).backgroundColor,
          "dark parent card surface leaked into nested theme-default subtask in light theme",
        );
      } finally {
        nestedSurfaceRoot.unmount();
        nestedSurfaceContainer.remove();
      }
    } finally {
      rolloutDefaultCardColor = null;
      rolloutDefaultColumnColor = null;
      completionBoard.columns[0]!.tasks[0]!.color = null;
      completionColumns[0]!.color = null;
      if (previousSurfaceTheme === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", previousSurfaceTheme);
      if (previousSurfaceColumnColors === null) {
        document.documentElement.removeAttribute("data-column-colors");
      } else {
        document.documentElement.setAttribute("data-column-colors", previousSurfaceColumnColors);
      }
      root.render(renderRolloutWorkspace());
      await settle();
    }
    find(".column-menu-trigger").click();
    await settle();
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
  const myTasksQueries: string[] = [];
  let createdNotesCount = 0;
  let toolMenuRole: "owner" | "member" | "guest" = "owner";
  const toolTeamWorkspace = (role: "owner" | "member" | "guest"): WorkspaceDto => ({
    id: "ws",
    name: "Команда",
    kind: "team",
    role,
    ownerId: role === "owner" ? "u" : "owner-2",
    createdAt: task.createdAt,
    color: null,
    icon: null,
    background: null,
  });
  const openToolMenu = async (menuLabel: string) => {
    if (mobile && !find(".sidebar").classList.contains("open")) {
      find('[aria-label="Открыть боковую панель"]').click();
      await settle();
    }
    const trigger = find(`[aria-label="${menuLabel}"]`);
    trigger.click();
    await settle();
    return trigger;
  };
  const clickToolMenuItem = async (menuLabel: string, itemLabel: string) => {
    await openToolMenu(menuLabel);
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    ).find((candidate) => candidate.textContent?.trim() === itemLabel);
    assert(Boolean(button), `missing tool menu item ${itemLabel} in ${menuLabel}`);
    assert(!button!.disabled, `tool menu item unexpectedly disabled: ${itemLabel}`);
    button!.click();
    await settle();
    await settle();
  };
  const setupToolMenuFetch = () => {
    window.fetch = async (url, init) => {
      const fullUrl = String(url);
      const path = fullUrl.split("?")[0];
      const method = init?.method ?? "GET";
      if (path === "/api/auth/me") {
        return Response.json({
          user: {
            id: "u",
            email: "u@example.test",
            displayName: "User",
            background: null,
            createdAt: task.createdAt,
          },
        });
      }
      if (path === "/api/workspaces") {
        return Response.json({ workspaces: [toolTeamWorkspace(toolMenuRole)] });
      }
      if (path === "/api/workspaces/ws/projects") {
        return Response.json({ projects: [project] });
      }
      if (path === "/api/workspaces/ws/summary-board") {
        return Response.json({
          board: {
            workspaceId: "ws",
            columns: [],
            projects: [],
            tags: [],
            fieldSettingsByProject: {},
            fieldValuesByTask: {},
          },
        });
      }
      if (path === "/api/workspaces/ws/members") {
        return Response.json({ members: [] });
      }
      if (path === "/api/me/tasks") {
        myTasksQueries.push(fullUrl);
        return Response.json({ tasks: [], total: 0, limit: 25, offset: 0 });
      }
      if (path === "/api/workspaces/ws/notes" && method === "GET") {
        return Response.json({ notes: [], total: 0, limit: 100, offset: 0 });
      }
      if (path === "/api/workspaces/ws/notes" && method === "POST") {
        createdNotesCount += 1;
        return Response.json(
          {
            note: {
              id: `note-${createdNotesCount}`,
              workspaceId: "ws",
              projectId: null,
              title: "Новая заметка",
              body: "",
              pinned: false,
              createdBy: "u",
              createdAt: task.createdAt,
              updatedAt: task.createdAt,
              archivedAt: null,
            },
          },
          { status: 201 },
        );
      }
      if (
        path?.startsWith("/api/notes/") &&
        (path.endsWith("/links") || path.endsWith("/backlinks"))
      ) {
        return Response.json({ links: [] });
      }
      if (path === "/api/maps/config") {
        return Response.json({ enabled: false, geocoderEnabled: false, tilesUrl: null });
      }
      if (path === "/api/workspaces/ws/places") {
        return Response.json({ places: [], total: 0, limit: 20, offset: 0 });
      }
      if (path === "/api/calendar/feed-tokens") {
        return Response.json({ tokens: [] });
      }
      if (path === "/api/calendar/subscriptions") {
        return Response.json({ subscriptions: [] });
      }
      if (path === "/api/calendar/events") {
        return Response.json({ events: [], warnings: [] });
      }
      if (path === "/api/workspaces/ws/access-matrix") {
        return Response.json({
          workspaceId: "ws",
          canManage: toolMenuRole === "owner",
          projects: [],
          members: [],
        });
      }
      if (path === "/api/workspaces/ws/invites") {
        return Response.json({ invites: [] });
      }
      if (path === "/api/me/notifications") {
        return Response.json({ notifications: [], unreadCount: 0, total: 0 });
      }
      return Response.json({});
    };
  };
  setupToolMenuFetch();
  try {
    root.render(<App />);
    for (
      let i = 0;
      i < 60 && !document.querySelector('[aria-label="Действия раздела Сводная"]');
      i++
    ) {
      await frame();
    }
    await settle();
    assertSidebarOrder();

    const summaryTrigger = await openToolMenu("Действия раздела Сводная");
    assert(Boolean(document.querySelector(".sidebar-project-menu")), "tool menu did not open");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".sidebar-project-menu"), "tool menu survived Escape");
    assert(document.activeElement === summaryTrigger, "tool menu Escape did not restore focus");

    await openToolMenu("Действия раздела Сводная");
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await settle();
    assert(!document.querySelector(".sidebar-project-menu"), "tool menu survived outside click");

    await clickToolMenuItem("Действия раздела Сводная", "Настройки сводной");
    assert(
      document.querySelector(".summary-settings")?.textContent?.includes("Настройки сводной") ===
        true,
      "summary settings dialog did not open from tool menu",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".summary-settings"), "summary settings did not close");

    await clickToolMenuItem("Действия раздела Мои задачи", "Показать архивные");
    for (let i = 0; i < 40 && myTasksQueries.length === 0; i++) {
      await frame();
    }
    await settle();
    assert(
      myTasksQueries.some((query) => query.includes("archived=all")),
      `my tasks archived toggle query missing: ${myTasksQueries.join("; ")}`,
    );
    await clickToolMenuItem("Действия раздела Мои задачи", "Скрыть архивные");
    const queriesBeforeReset = myTasksQueries.length;
    await clickToolMenuItem("Действия раздела Мои задачи", "Сбросить фильтры");
    for (let i = 0; i < 40 && myTasksQueries.length === queriesBeforeReset; i++) {
      await frame();
    }
    assert(
      myTasksQueries.length > queriesBeforeReset &&
        myTasksQueries[myTasksQueries.length - 1]?.includes("archived=active") === true,
      "my tasks reset filters did not restore active filter",
    );

    await clickToolMenuItem("Действия раздела Заметки", "Создать заметку");
    for (let i = 0; i < 60 && createdNotesCount === 0; i++) {
      await frame();
    }
    await settle();
    assert(createdNotesCount === 1, "notes tool menu did not create note");
    assert(Boolean(document.querySelector(".note-editor")), "created note editor not shown");

    await openToolMenu("Действия раздела Места");
    const placesMenuButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    );
    assert(placesMenuButtons.length === 2, "places tool menu item count mismatch");
    assert(document.activeElement === placesMenuButtons[0], "tool menu did not focus first item");
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    assert(
      document.activeElement === placesMenuButtons[1],
      "tool menu ArrowDown did not move focus",
    );
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
    );
    assert(document.activeElement === placesMenuButtons[0], "tool menu ArrowUp did not move focus");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".sidebar-project-menu"), "places tool menu survived Escape");

    await clickToolMenuItem("Действия раздела Места", "Найти место");
    for (let i = 0; i < 40 && !document.querySelector('[aria-label="Поиск мест"]'); i++) {
      await frame();
    }
    await settle();
    assert(
      document.activeElement === document.querySelector('[aria-label="Поиск мест"]'),
      "places search action did not focus search input",
    );
    await clickToolMenuItem("Действия раздела Места", "Добавить место");
    assert(
      Boolean(document.querySelector(".place-editor-modal")),
      "places create action did not open editor dialog",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".place-editor-modal"), "place dialog did not close");

    await clickToolMenuItem("Действия раздела Календарь", "Настройки календаря");
    assert(
      Boolean(document.querySelector(".calendar-settings-modal")),
      "calendar tool menu did not open settings dialog",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(
      !document.querySelector(".calendar-settings-modal"),
      "calendar settings dialog did not close",
    );
    assert(
      Boolean(document.querySelector(".places-panel")),
      "calendar settings broke current navigation",
    );

    await clickToolMenuItem("Действия раздела Участники", "Пригласить участника");
    for (let i = 0; i < 60 && !document.querySelector("#members-invites-title"); i++) {
      await frame();
    }
    await settle();
    assert(
      find(".members-workspace-page .project-title").textContent?.trim() === "Участники",
      "members heading not renamed",
    );
    assert(document.title.startsWith("Участники"), "members document title not renamed");
    assert(
      document.activeElement === document.querySelector(".members-invite-form select"),
      "invite member action did not focus invite role select",
    );
  } finally {
    root.render(null);
    await settle();
  }

  toolMenuRole = "member";
  setupToolMenuFetch();
  try {
    root.render(<App />);
    for (
      let i = 0;
      i < 60 && !document.querySelector('[aria-label="Действия раздела Участники"]');
      i++
    ) {
      await frame();
    }
    await settle();
    await openToolMenu("Действия раздела Участники");
    const memberInviteBtn = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    ).find((button) => button.textContent?.trim() === "Пригласить участника");
    assert(
      Boolean(memberInviteBtn?.disabled),
      "member role should have disabled invite action in tool menu",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    assert(!document.querySelector(".sidebar-project-menu"), "member tool menu survived Escape");
  } finally {
    root.render(null);
    await settle();
  }

  for (const key of [
    "kanset.selectedWorkspace",
    "kanset.selectedProject",
    "kanset.selectedProject.ws",
    "kanset.navState.u",
    "kanset.summarySelection.u",
  ]) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
  toolMenuRole = "guest";
  setupToolMenuFetch();
  try {
    root.render(<App />);
    for (
      let i = 0;
      i < 60 && !document.querySelector('[aria-label="Действия раздела Заметки"]');
      i++
    ) {
      await frame();
    }
    await settle();
    const guestProjectCreate = find('[aria-label="Создать проект"]') as HTMLButtonElement;
    assert(guestProjectCreate.disabled, "guest project create button should be disabled");
    assert(
      !document.querySelector('[aria-label^="Действия проекта"]'),
      "guest project menu should be hidden",
    );
    await openToolMenu("Действия раздела Заметки");
    const guestNoteCreate = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    ).find((button) => button.textContent?.trim() === "Создать заметку");
    assert(Boolean(guestNoteCreate?.disabled), "guest note create action should be disabled");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    await openToolMenu("Действия раздела Места");
    const guestPlaceCreate = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    ).find((button) => button.textContent?.trim() === "Добавить место");
    assert(Boolean(guestPlaceCreate?.disabled), "guest place create action should be disabled");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    await openToolMenu("Действия раздела Участники");
    const guestInvite = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".sidebar-project-menu button"),
    ).find((button) => button.textContent?.trim() === "Пригласить участника");
    assert(Boolean(guestInvite?.disabled), "guest invite action should be disabled");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    find('nav[aria-label="Навигация"] [aria-label="Участники"]').click();
    for (
      let i = 0;
      i < 60 && document.body.textContent?.includes("Только просмотр") !== true;
      i++
    ) {
      await frame();
    }
    await settle();
    assert(
      document.body.textContent?.includes("Только просмотр") === true,
      "guest members view should be read-only",
    );
    assert(!document.querySelector(".members-invite-form"), "guest invite form should be hidden");
  } finally {
    root.render(null);
    await settle();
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
  const guestPermissions: ProjectPermissionsDto = {
    ...permissions,
    workspaceRole: "guest",
    projectFlags: readerFlags,
    taskFlags: { assigned: readerFlags, unassigned: readerFlags },
  };
  window.fetch = async (url) => {
    if (url === `/api/tasks/${task.id}`) return Response.json({ task });
    if (url === `/api/projects/${task.projectId}/permissions`) {
      return Response.json({ permissions: guestPermissions });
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
    const guestTitle = find('[data-task-field="title"]');
    assert(guestTitle.matches(":disabled"), "guest task title should be disabled");
    const completeButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".task-actions button"),
    ).find((button) => button.textContent?.trim() === "Выполнить");
    assert(Boolean(completeButton?.disabled), "guest complete action should be disabled");
    assert(
      document.body.textContent?.includes("Только просмотр: нет прав на редактирование.") === true,
      "guest task panel read-only banner missing",
    );
    assert(
      !document.querySelector('[aria-label="Новый комментарий"]'),
      "guest comment composer should be hidden",
    );
    assert(
      document.body.textContent?.includes("Нет прав на комментирование.") === true,
      "guest comment read-only message missing",
    );
  } finally {
    root.render(null);
    await settle();
    window.fetch = originalFetch;
  }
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
    [375, 812],
    [390, 844],
    [960, 768],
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
