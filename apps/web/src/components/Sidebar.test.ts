import type { ProjectDto, UserDto, WorkspaceDto } from "@kanset/shared";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildSidebarPermanentTools, Sidebar } from "./Sidebar";

type SidebarProps = ComponentProps<typeof Sidebar>;

const user: UserDto = {
  id: "u1",
  email: "u@example.test",
  displayName: "User",
  background: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const teamWorkspace: WorkspaceDto = {
  id: "ws",
  name: "Команда",
  kind: "team",
  role: "owner",
  ownerId: "u1",
  createdAt: "2026-01-01T00:00:00.000Z",
  color: null,
  icon: null,
  background: null,
};

const personalWorkspace: WorkspaceDto = {
  ...teamWorkspace,
  id: "personal",
  name: "Personal",
  kind: "personal",
};

const project: ProjectDto = {
  id: "p1",
  workspaceId: "ws",
  name: "Alpha",
  color: null,
  icon: null,
  prefix: "ALP",
  description: null,
  background: null,
  archivedAt: null,
  boardSettings: { defaultGroupField: "status", doneColumnId: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const TOOL_LABELS = [
  "Сводная",
  "Мои задачи",
  "Заметки",
  "Места",
  "Календарь",
  "Участники",
] as const;

const TOOL_MENU_LABELS = [
  "Действия раздела Сводная",
  "Действия раздела Мои задачи",
  "Действия раздела Заметки",
  "Действия раздела Места",
  "Действия раздела Календарь",
  "Действия раздела Участники",
] as const;

const createProps = (overrides: Partial<SidebarProps> = {}): SidebarProps => ({
  user,
  syncStatus: "connected",
  workspaces: [teamWorkspace, personalWorkspace],
  workspacesLoading: false,
  workspaceError: null,
  selectedWorkspaceId: "ws",
  onSelectWorkspace: () => {},
  onCreateWorkspace: async () => {},
  onManageMembers: () => {},
  onOpenWorkspaceSettings: () => {},
  projects: [project],
  archivedProjects: [],
  projectsLoading: false,
  projectsError: null,
  selectedProjectId: project.id,
  onSelectProject: () => {},
  onCreateProject: async () => {},
  onProjectAction: () => {},
  onRestoreProject: async () => {},
  navMode: "summary",
  onSummarySettings: () => {},
  onSelectSummary: () => {},
  onSelectMyTasks: () => {},
  onSelectNotes: () => {},
  onSelectPlaces: () => {},
  onSelectCalendar: () => {},
  myTasksShowArchived: false,
  onToggleMyTasksArchived: () => {},
  onResetMyTasksFilters: () => {},
  onCreateNote: () => {},
  onCreatePlace: () => {},
  onSearchPlaces: () => {},
  onOpenCalendarSettings: () => {},
  onInviteMember: () => {},
  notificationUnreadCount: 0,
  notificationsOpen: false,
  onToggleNotifications: () => {},
  installAffordance: null,
  onInstall: () => {},
  ...overrides,
});

const expectOrdered = (html: string, markers: readonly string[]) => {
  let previous = -1;
  for (const marker of markers) {
    const index = html.indexOf(marker);
    expect(index).toBeGreaterThan(previous);
    previous = index;
  }
};

describe("Sidebar navigation", () => {
  it("orders permanent tools before workspaces and projects", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, createProps()));
    expectOrdered(html, [
      'aria-label="Сводная"',
      'aria-label="Мои задачи"',
      'aria-label="Заметки"',
      'aria-label="Места"',
      'aria-label="Календарь"',
      'aria-label="Участники"',
      "<h2>Пространства</h2>",
      "<h2>Проекты</h2>",
      'aria-label="Alpha"',
    ]);
    expect(html.split('aria-label="Сводная"').length - 1).toBe(1);
    expect(html).not.toContain("Участники и приглашения");
    const toolsSection = html.slice(
      html.indexOf('<nav class="sidebar-section sidebar-tools"'),
      html.indexOf("</nav>"),
    );
    expect(toolsSection.split('class="sidebar-item-row"').length - 1).toBe(6);
    for (const menuLabel of TOOL_MENU_LABELS) {
      expect(toolsSection).toContain(`aria-label="${menuLabel}"`);
    }
    const projectsSection = html.slice(
      html.indexOf('<section class="sidebar-section sidebar-projects"'),
    );
    expect(projectsSection).not.toContain('aria-label="Сводная"');
  });

  it("keeps all permanent tools and tool actions enabled for a personal workspace while keeping invites disabled", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        createProps({
          selectedWorkspaceId: "personal",
          projects: [],
          selectedProjectId: null,
          onToggleMyTasksArchived: () => {},
          onResetMyTasksFilters: () => {},
          onCreateNote: () => {},
          onCreatePlace: () => {},
          onSearchPlaces: () => {},
          onOpenCalendarSettings: () => {},
          onInviteMember: () => {},
        }),
      ),
    );
    for (const label of TOOL_LABELS) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    for (const menuLabel of TOOL_MENU_LABELS) {
      expect(html).toContain(`aria-label="${menuLabel}"`);
    }
    expect(html).toContain('aria-label="Личное"');
    expect(html).toContain('title="Личное"');
    expect(html).not.toContain("Личное пространство не поддерживает");

    const tools = buildSidebarPermanentTools({
      selectedWorkspace: personalWorkspace,
      myTasksShowArchived: false,
      onSummarySettings: () => {},
      onSelectSummary: () => {},
      onSelectMyTasks: () => {},
      onSelectNotes: () => {},
      onSelectPlaces: () => {},
      onSelectCalendar: () => {},
      onManageMembers: () => {},
      onToggleMyTasksArchived: () => {},
      onResetMyTasksFilters: () => {},
      onCreateNote: () => {},
      onCreatePlace: () => {},
      onSearchPlaces: () => {},
      onOpenCalendarSettings: () => {},
      onInviteMember: () => {},
    });
    const actionsByLabel = new Map(
      tools.flatMap((tool) => tool.actions.map((action) => [action.label, action] as const)),
    );
    expect(actionsByLabel.get("Создать заметку")?.disabled).toBe(false);
    expect(actionsByLabel.get("Добавить место")?.disabled).toBe(false);
    expect(actionsByLabel.get("Настройки календаря")?.disabled).toBe(false);
    expect(actionsByLabel.get("Пригласить участника")?.disabled).toBe(true);
  });

  it("disables guest write actions and hides project management", () => {
    const guestWorkspace: WorkspaceDto = { ...teamWorkspace, role: "guest" };
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        createProps({
          workspaces: [guestWorkspace, personalWorkspace],
          selectedWorkspaceId: "ws",
          projects: [project],
          selectedProjectId: project.id,
        }),
      ),
    );
    expect(html).toContain('aria-label="Создать проект"');
    expect(html).toMatch(/aria-label="Создать проект"[^>]*disabled/);
    expect(html).not.toContain('aria-label="Действия проекта Alpha"');

    const tools = buildSidebarPermanentTools({
      selectedWorkspace: guestWorkspace,
      myTasksShowArchived: false,
      onSummarySettings: () => {},
      onSelectSummary: () => {},
      onSelectMyTasks: () => {},
      onSelectNotes: () => {},
      onSelectPlaces: () => {},
      onSelectCalendar: () => {},
      onManageMembers: () => {},
      onToggleMyTasksArchived: () => {},
      onResetMyTasksFilters: () => {},
      onCreateNote: () => {},
      onCreatePlace: () => {},
      onSearchPlaces: () => {},
      onOpenCalendarSettings: () => {},
      onInviteMember: () => {},
    });
    const actionsByLabel = new Map(
      tools.flatMap((tool) => tool.actions.map((action) => [action.label, action] as const)),
    );
    expect(actionsByLabel.get("Создать заметку")?.disabled).toBe(true);
    expect(actionsByLabel.get("Добавить место")?.disabled).toBe(true);
    expect(actionsByLabel.get("Пригласить участника")?.disabled).toBe(true);
    expect(actionsByLabel.get("Настройки календаря")?.disabled).toBe(false);
  });

  it("keeps permanent tools visible when only a personal workspace exists", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        createProps({
          workspaces: [personalWorkspace],
          selectedWorkspaceId: "personal",
          projects: [],
          selectedProjectId: null,
        }),
      ),
    );
    for (const label of TOOL_LABELS) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    expect(html).toContain('aria-label="Действия раздела Сводная"');
  });

  it("keeps accessible labels and titles in the collapsed sidebar", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, createProps({ collapsed: true, navMode: "notes" })),
    );
    expect(html).toMatch(/class="sidebar\s+collapsed"/);
    expect(html).toContain('aria-label="Сводная"');
    expect(html).toContain('title="Сводная доска"');
    expect(html).toContain('aria-label="Мои задачи"');
    expect(html).toContain('aria-label="Заметки"');
    expect(html).toContain('aria-label="Места"');
    expect(html).toContain('aria-label="Календарь"');
    expect(html).toContain('aria-label="Участники"');
    expect(html).not.toContain("Участники и приглашения");
    expect(html).toContain('aria-label="Действия проекта Alpha"');
    expect(html).toContain('aria-label="Действия с пространством Команда"');
    for (const menuLabel of TOOL_MENU_LABELS) {
      expect(html).toContain(`aria-label="${menuLabel}"`);
    }
    expect(html).toContain("sidebar-more-btn");
  });

  it("routes the sidebar footer to settings without duplicate theme or logout controls", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, createProps({ onOpenAccountSettings: () => {} })),
    );
    expect(html).toContain('aria-label="Открыть профиль и настройки"');
    expect(html).toContain("sidebar-profile-trigger");
    expect(html).toContain(">U<");
    expect(html).not.toContain("theme-switcher");
    expect(html).not.toContain("Тема оформления");
    expect(html).not.toContain(">Выйти<");
  });
});
