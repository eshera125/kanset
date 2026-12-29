import { useState, type RefObject } from "react";
import type { ProjectDto, UserDto, WorkspaceDto } from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { displayWorkspaceName } from "../lib/format";
import type { InstallAffordance } from "../lib/pwa";
import { canManageWorkspaceFields } from "../lib/fields";
import type { ProjectMenuAction } from "../lib/project-menu";
import { canDeleteWorkspace } from "../lib/settings";
import type { ThemePreference } from "../lib/theme";
import type { SyncStatus } from "../sync/client";
import { DetailsMenu } from "./DetailsMenu";
import { NavIcon } from "./NavIcons";
import { NotificationBell } from "./NotificationCenter";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { SidebarProjectMenu } from "./SidebarProjectMenu";

const SYNC_STATUS_LABELS: Record<SyncStatus, string> = {
  offline: "Офлайн",
  connecting: "Подключение…",
  connected: "Онлайн",
  syncing: "Синхронизация…",
};

interface SidebarProps {
  user: UserDto;
  syncStatus: SyncStatus;
  workspaces: WorkspaceDto[];
  workspacesLoading: boolean;
  workspaceError: string | null;
  selectedWorkspaceId: string | null;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
  onManageMembers: () => void;
  onOpenWorkspaceSettings?: () => void;
  onOpenWorkspaceDelete?: () => void;
  projects: ProjectDto[];
  archivedProjects: ProjectDto[];
  projectsLoading: boolean;
  projectsError: string | null;
  selectedProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string, prefix: string | undefined) => Promise<void>;
  onProjectAction: (projectId: string, action: ProjectMenuAction) => void;
  onRestoreProject: (projectId: string) => Promise<void>;
  navMode: "summary" | "project" | "my-tasks" | "notes" | "places" | "calendar" | "members";
  onSummarySettings: () => void;
  onSelectSummary: () => void;
  onSelectMyTasks: () => void;
  onSelectNotes: () => void;
  onSelectPlaces: () => void;
  onSelectCalendar: () => void;
  notificationUnreadCount: number;
  notificationsOpen: boolean;
  onToggleNotifications: () => void;
  searchOpen?: boolean;
  onOpenSearch?: () => void;
  onOpenAccountSettings?: () => void;
  onLogout: () => void;
  open?: boolean;
  onClose?: () => void;
  drawerRef?: RefObject<HTMLElement | null>;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
  installAffordance: InstallAffordance;
  onInstall: () => void;
}

export function Sidebar({
  user,
  syncStatus,
  workspaces,
  workspacesLoading,
  workspaceError,
  selectedWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  onManageMembers,
  onOpenWorkspaceSettings,
  onOpenWorkspaceDelete,
  projects,
  archivedProjects,
  projectsLoading,
  projectsError,
  selectedProjectId,
  onSelectProject,
  onCreateProject,
  onProjectAction,
  onRestoreProject,
  navMode,
  onSummarySettings,
  onSelectSummary,
  onSelectMyTasks,
  onSelectNotes,
  onSelectPlaces,
  onSelectCalendar,
  notificationUnreadCount,
  notificationsOpen,
  onToggleNotifications,
  searchOpen = false,
  onOpenSearch,
  onOpenAccountSettings,
  onLogout,
  open = false,
  onClose,
  drawerRef,
  collapsed = false,
  onToggleCollapsed,
  themePreference,
  onThemeChange,
  installAffordance,
  onInstall,
}: SidebarProps) {
  const [iosHintOpen, setIosHintOpen] = useState(false);
  const [workspaceFormOpen, setWorkspaceFormOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceSubmitting, setWorkspaceSubmitting] = useState(false);
  const [workspaceFormError, setWorkspaceFormError] = useState<string | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectPrefix, setProjectPrefix] = useState("");
  const [projectSubmitting, setProjectSubmitting] = useState(false);
  const [projectFormError, setProjectFormError] = useState<string | null>(null);
  const [restoringProjectId, setRestoringProjectId] = useState<string | null>(null);

  const handleRestoreProject = async (projectId: string) => {
    if (restoringProjectId !== null) {
      return;
    }
    setRestoringProjectId(projectId);
    try {
      await onRestoreProject(projectId);
    } finally {
      setRestoringProjectId(null);
    }
  };

  const selectedWorkspace = workspaces.find((item) => item.id === selectedWorkspaceId) ?? null;

  const handleCreateWorkspace = async () => {
    const name = workspaceName.trim();
    if (!name) {
      setWorkspaceFormError("Укажите название пространства.");
      return;
    }
    setWorkspaceSubmitting(true);
    setWorkspaceFormError(null);
    try {
      await onCreateWorkspace(name);
      setWorkspaceName("");
      setWorkspaceFormOpen(false);
    } catch (caught) {
      setWorkspaceFormError(errorMessage(caught));
    } finally {
      setWorkspaceSubmitting(false);
    }
  };

  const handleCreateProject = async () => {
    const name = projectName.trim();
    if (!name) {
      setProjectFormError("Укажите название проекта.");
      return;
    }
    setProjectSubmitting(true);
    setProjectFormError(null);
    try {
      await onCreateProject(name, projectPrefix.trim() || undefined);
      setProjectName("");
      setProjectPrefix("");
      setProjectFormOpen(false);
    } catch (caught) {
      setProjectFormError(errorMessage(caught));
    } finally {
      setProjectSubmitting(false);
    }
  };

  return (
    <aside
      ref={drawerRef}
      id="app-sidebar"
      className={`sidebar ${open ? "open" : ""} ${collapsed ? "collapsed" : ""}`}
      role={open ? "dialog" : undefined}
      aria-modal={open ? "true" : undefined}
      aria-label="Боковая панель"
    >
      <div className="brand">
        <img className="brand-mark" src="/icons/cat-white-192.png" alt="" aria-hidden="true" />
        <div className="brand-text">
          <strong>KanSet</strong>
          <span className="brand-note">задачи команды</span>
        </div>
        <NotificationBell
          unreadCount={notificationUnreadCount}
          open={notificationsOpen}
          onClick={onToggleNotifications}
        />
        <button
          type="button"
          className="icon-button sidebar-collapse"
          aria-label={collapsed ? "Развернуть боковую панель" : "Свернуть боковую панель"}
          title={collapsed ? "Развернуть боковую панель" : "Свернуть боковую панель"}
          onClick={onToggleCollapsed}
        >
          <NavIcon name={collapsed ? "chevron-right" : "chevron-left"} size={18} />
        </button>
        {onClose ? (
          <button
            type="button"
            className="icon-button sidebar-close"
            aria-label="Закрыть боковую панель"
            title="Закрыть боковую панель"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        ) : null}
      </div>
      <div className={`sync-pill sync-${syncStatus}`} role="status" aria-live="polite">
        <span className="sync-dot" aria-hidden="true" />
        {SYNC_STATUS_LABELS[syncStatus]}
      </div>
      {onOpenSearch ? (
        <button
          type="button"
          className="ghost sidebar-search-trigger"
          aria-label="Открыть поиск"
          title="Открыть поиск"
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
          aria-controls={searchOpen ? "global-search-dialog" : undefined}
          onClick={onOpenSearch}
        >
          <NavIcon className="search-trigger-icon" name="search" size={18} />
          <span className="sidebar-search-label">Поиск</span>
          <kbd className="search-shortcut-hint" aria-hidden="true">
            Ctrl+K
          </kbd>
        </button>
      ) : null}

      <nav className="sidebar-section" aria-label="Навигация">
        <button
          type="button"
          className={`sidebar-item ${navMode === "my-tasks" ? "active" : ""}`}
          aria-label="Мои задачи"
          title="Мои задачи"
          onClick={onSelectMyTasks}
        >
          <span className="sidebar-nav-icon" aria-hidden="true">
            <NavIcon name="my-tasks" size={20} />
          </span>
          <span className="item-title">Мои задачи</span>
        </button>
        {selectedWorkspace?.kind === "team" ? (
          <>
            <button
              type="button"
              className={`sidebar-item ${navMode === "notes" ? "active" : ""}`}
              aria-label="Заметки"
              title="Заметки"
              onClick={onSelectNotes}
            >
              <span className="sidebar-nav-icon" aria-hidden="true">
                <NavIcon name="notes" size={20} />
              </span>
              <span className="item-title">Заметки</span>
            </button>
            <button
              type="button"
              className={`sidebar-item ${navMode === "places" ? "active" : ""}`}
              aria-label="Места"
              title="Места"
              onClick={onSelectPlaces}
            >
              <span className="sidebar-nav-icon" aria-hidden="true">
                <NavIcon name="places" size={20} />
              </span>
              <span className="item-title">Места</span>
            </button>
            <button
              type="button"
              className={`sidebar-item ${navMode === "calendar" ? "active" : ""}`}
              aria-label="Календарь"
              title="Календарь"
              onClick={onSelectCalendar}
            >
              <span className="sidebar-nav-icon" aria-hidden="true">
                <NavIcon name="calendar" size={20} />
              </span>
              <span className="item-title">Календарь</span>
            </button>
          </>
        ) : null}
        {selectedWorkspace ? (
          <button
            type="button"
            className={`sidebar-item ${navMode === "members" ? "active" : ""}`}
            aria-label="Участники и приглашения"
            title="Участники и приглашения"
            onClick={onManageMembers}
          >
            <span className="sidebar-nav-icon" aria-hidden="true">
              <NavIcon name="members" size={20} />
            </span>
            <span className="item-title">Участники и приглашения</span>
          </button>
        ) : null}
        {selectedWorkspace?.kind === "personal" ? (
          <p className="muted small">
            Личное пространство не поддерживает доски, задачи, заметки, места и календарь в этом
            этапе.
          </p>
        ) : null}
      </nav>

      <section className="sidebar-section sidebar-projects">
        <div className="section-head">
          <h2>Проекты</h2>
          <button
            type="button"
            className="ghost small sidebar-create-btn"
            aria-label="Создать проект"
            title="Новый проект"
            disabled={!selectedWorkspace}
            onClick={() => setProjectFormOpen((open) => !open)}
          >
            <NavIcon name="plus" size={16} />
          </button>
        </div>
        {workspaces.some((workspace) => workspace.kind === "team") ? (
          <div className="item-list sidebar-summary-list">
            <button
              type="button"
              className={`sidebar-item sidebar-summary-item ${
                navMode === "summary" ? "active" : ""
              }`.trim()}
              aria-label="Сводная"
              title="Сводная доска"
              aria-current={navMode === "summary" ? "page" : undefined}
              onClick={onSelectSummary}
            >
              <span className="sidebar-nav-icon" aria-hidden="true">
                <NavIcon name="summary" size={20} />
              </span>
              <span className="item-title">Сводная</span>
            </button>
            <button
              type="button"
              className="icon-button"
              title="Настройки сводной"
              aria-label="Настройки сводной"
              aria-haspopup="dialog"
              onClick={onSummarySettings}
            >
              <NavIcon name="more" size={18} />
            </button>
          </div>
        ) : null}
        {projectFormOpen ? (
          <form
            className="compact-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateProject();
            }}
          >
            <input
              type="text"
              autoFocus
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              placeholder="Название проекта"
              aria-label="Название проекта"
            />
            <input
              type="text"
              value={projectPrefix}
              onChange={(event) => setProjectPrefix(event.target.value)}
              placeholder="Префикс (необязательно)"
              aria-label="Префикс проекта"
            />
            <div className="form-row">
              <button type="submit" className="primary small" disabled={projectSubmitting}>
                Создать
              </button>
              <button
                type="button"
                className="ghost small"
                onClick={() => setProjectFormOpen(false)}
              >
                Отмена
              </button>
            </div>
            {projectFormError ? <p className="form-error">{projectFormError}</p> : null}
          </form>
        ) : null}
        {projectsLoading ? <p className="muted small">Загрузка…</p> : null}
        {projectsError ? <p className="form-error">{projectsError}</p> : null}
        {!projectsLoading && projects.length === 0 ? (
          <p className="muted small">Проектов пока нет.</p>
        ) : null}
        <div className="item-list">
          {projects.map((project) => {
            const isSelected = project.id === selectedProjectId;
            const isActive = isSelected && navMode === "project";
            const itemClass = isActive ? "sidebar-item active" : "sidebar-item";
            return (
              <div className="sidebar-item-row" key={project.id}>
                <button
                  type="button"
                  className={itemClass}
                  aria-label={project.name}
                  title={project.name}
                  onClick={() => onSelectProject(project.id)}
                >
                  <span
                    className="project-dot"
                    style={{ background: project.color ?? undefined }}
                  />
                  <span className="item-title">{project.name}</span>
                  <span className="item-prefix">{project.prefix}</span>
                </button>
                <SidebarProjectMenu
                  projectId={project.id}
                  projectName={project.name}
                  canManageWorkspaceFields={canManageWorkspaceFields(selectedWorkspace?.role)}
                  onAction={onProjectAction}
                />
              </div>
            );
          })}
        </div>
        {archivedProjects.length > 0 ? (
          <details className="sidebar-archive-section">
            <summary>Архив проектов ({archivedProjects.length})</summary>
            <div className="item-list sidebar-archive-list">
              {archivedProjects.map((project) => {
                const isSelected = project.id === selectedProjectId && navMode === "project";
                return (
                  <div className="sidebar-item-row sidebar-archive-row" key={project.id}>
                    <button
                      type="button"
                      className={`sidebar-item ${isSelected ? "active" : ""}`.trim()}
                      aria-label={project.name}
                      title={project.name}
                      onClick={() => onSelectProject(project.id)}
                    >
                      <span
                        className="project-dot"
                        style={{ background: project.color ?? undefined }}
                      />
                      <span className="item-title">{project.name}</span>
                      <span className="badge">архив</span>
                    </button>
                    <button
                      type="button"
                      className="ghost small sidebar-archive-restore"
                      disabled={restoringProjectId !== null}
                      aria-label={`Восстановить проект ${project.name}`}
                      onClick={() => void handleRestoreProject(project.id)}
                    >
                      {restoringProjectId === project.id ? "…" : "Восстановить"}
                    </button>
                    <SidebarProjectMenu
                      projectId={project.id}
                      projectName={project.name}
                      canManageWorkspaceFields={canManageWorkspaceFields(selectedWorkspace?.role)}
                      onAction={onProjectAction}
                    />
                  </div>
                );
              })}
            </div>
          </details>
        ) : null}
      </section>

      <section className="sidebar-section sidebar-workspaces">
        <div className="section-head">
          <h2>Пространства</h2>
          <button
            type="button"
            className="ghost small sidebar-create-btn"
            aria-label="Создать командное пространство"
            title="Новое пространство"
            onClick={() => setWorkspaceFormOpen((open) => !open)}
          >
            <NavIcon name="plus" size={16} />
          </button>
        </div>
        {workspaceFormOpen ? (
          <form
            className="compact-form"
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateWorkspace();
            }}
          >
            <input
              type="text"
              autoFocus
              value={workspaceName}
              onChange={(event) => setWorkspaceName(event.target.value)}
              placeholder="Название команды"
              aria-label="Название командного пространства"
            />
            <div className="form-row">
              <button type="submit" className="primary small" disabled={workspaceSubmitting}>
                Создать
              </button>
              <button
                type="button"
                className="ghost small"
                onClick={() => setWorkspaceFormOpen(false)}
              >
                Отмена
              </button>
            </div>
            {workspaceFormError ? <p className="form-error">{workspaceFormError}</p> : null}
          </form>
        ) : null}
        {workspacesLoading ? <p className="muted small">Загрузка…</p> : null}
        {workspaceError ? <p className="form-error">{workspaceError}</p> : null}
        <div className="item-list">
          {workspaces.map((workspace) => {
            const isActive = workspace.id === selectedWorkspaceId;
            return (
              <div className="sidebar-item-row" key={workspace.id}>
                <button
                  type="button"
                  className={`sidebar-item ${isActive ? "active" : ""}`}
                  onClick={() => onSelectWorkspace(workspace.id)}
                >
                  <span className="item-title">{displayWorkspaceName(workspace)}</span>
                  <span className={`badge kind-${workspace.kind}`}>
                    {workspace.kind === "team" ? "команда" : "личное"}
                  </span>
                </button>
                {isActive && (onOpenWorkspaceSettings || onOpenWorkspaceDelete) ? (
                  <DetailsMenu className="sidebar-more-menu">
                    <summary
                      className="icon-button sidebar-more-btn"
                      aria-label={`Действия с пространством ${displayWorkspaceName(workspace)}`}
                      title="Действия с пространством"
                    >
                      <NavIcon name="more" size={16} />
                    </summary>
                    <div className="project-actions-list sidebar-more-list">
                      <button type="button" className="ghost small" onClick={onManageMembers}>
                        Участники и приглашения
                      </button>
                      {onOpenWorkspaceSettings ? (
                        <button
                          type="button"
                          className="ghost small"
                          onClick={onOpenWorkspaceSettings}
                        >
                          Настройки пространства
                        </button>
                      ) : null}
                      {onOpenWorkspaceDelete && canDeleteWorkspace(workspace) ? (
                        <button
                          type="button"
                          className="ghost small danger"
                          onClick={onOpenWorkspaceDelete}
                        >
                          Удалить пространство
                        </button>
                      ) : null}
                    </div>
                  </DetailsMenu>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {installAffordance ? (
        <section className="sidebar-section pwa-install-section">
          <div className="section-head">
            <h2>Приложение</h2>
          </div>
          <button
            type="button"
            className="primary small pwa-install-button"
            aria-expanded={installAffordance === "ios-hint" ? iosHintOpen : undefined}
            aria-controls={installAffordance === "ios-hint" ? "pwa-install-hint" : undefined}
            onClick={() => {
              if (installAffordance === "ios-hint") {
                setIosHintOpen((open) => !open);
                return;
              }
              onInstall();
            }}
          >
            Установить приложение
          </button>
          {installAffordance === "ios-hint" && iosHintOpen ? (
            <p id="pwa-install-hint" className="muted small pwa-install-hint">
              В Safari нажмите «Поделиться» → «На экран «Домой»», чтобы открыть KanSet как
              приложение.
            </p>
          ) : null}
        </section>
      ) : null}

      <footer className="sidebar-footer">
        <ThemeSwitcher value={themePreference} onChange={onThemeChange} />
        {onOpenAccountSettings ? (
          <button
            type="button"
            className="user-block sidebar-profile-trigger"
            aria-label="Открыть профиль и настройки"
            title="Профиль и настройки"
            onClick={onOpenAccountSettings}
          >
            <strong>{user.displayName}</strong>
            <span className="muted small">{user.email}</span>
          </button>
        ) : (
          <div className="user-block">
            <strong>{user.displayName}</strong>
            <span className="muted small">{user.email}</span>
          </div>
        )}
        <button type="button" className="ghost small" onClick={onLogout}>
          Выйти
        </button>
      </footer>
    </aside>
  );
}
