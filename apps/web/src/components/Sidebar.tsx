import { useState, type RefObject } from "react";
import type { ProjectDto, UserDto, WorkspaceDto } from "@kanset/shared";
import { errorMessage } from "../lib/errors";
import { displayWorkspaceName } from "../lib/format";
import type { InstallAffordance } from "../lib/pwa";
import type { ThemePreference } from "../lib/theme";
import type { SyncStatus } from "../sync/client";
import { NotificationBell } from "./NotificationCenter";
import { ThemeSwitcher } from "./ThemeSwitcher";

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
  projects: ProjectDto[];
  projectsLoading: boolean;
  projectsError: string | null;
  selectedProjectId: string | null;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (name: string, prefix: string | undefined) => Promise<void>;
  navMode: "project" | "my-tasks" | "notes" | "places" | "calendar";
  onSelectMyTasks: () => void;
  onSelectNotes: () => void;
  onSelectPlaces: () => void;
  onSelectCalendar: () => void;
  notificationUnreadCount: number;
  notificationsOpen: boolean;
  onToggleNotifications: () => void;
  onLogout: () => void;
  open?: boolean;
  onClose?: () => void;
  drawerRef?: RefObject<HTMLElement | null>;
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
  hideWallpaper: boolean;
  onToggleHideWallpaper: (hidden: boolean) => void;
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
  projects,
  projectsLoading,
  projectsError,
  selectedProjectId,
  onSelectProject,
  onCreateProject,
  navMode,
  onSelectMyTasks,
  onSelectNotes,
  onSelectPlaces,
  onSelectCalendar,
  notificationUnreadCount,
  notificationsOpen,
  onToggleNotifications,
  onLogout,
  open = false,
  onClose,
  drawerRef,
  themePreference,
  onThemeChange,
  hideWallpaper,
  onToggleHideWallpaper,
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
      className={`sidebar ${open ? "open" : ""}`}
      role={open ? "dialog" : undefined}
      aria-modal={open ? "true" : undefined}
      aria-label="Боковая панель"
    >
      <div className="brand">
        <span className="brand-mark">K</span>
        <div className="brand-text">
          <strong>KanSet</strong>
          <span className="brand-note">задачи команды</span>
        </div>
        <NotificationBell
          unreadCount={notificationUnreadCount}
          open={notificationsOpen}
          onClick={onToggleNotifications}
        />
        {onClose ? (
          <button
            type="button"
            className="icon-button sidebar-close"
            aria-label="Закрыть боковую панель"
            onClick={onClose}
          >
            ×
          </button>
        ) : null}
      </div>
      <div className={`sync-pill sync-${syncStatus}`} role="status" aria-live="polite">
        <span className="sync-dot" aria-hidden="true" />
        {SYNC_STATUS_LABELS[syncStatus]}
      </div>

      <section className="sidebar-section">
        <div className="section-head">
          <h2>Пространства</h2>
          <button
            type="button"
            className="ghost small sidebar-create-btn"
            aria-label="Создать командное пространство"
            title="Новое пространство"
            onClick={() => setWorkspaceFormOpen((open) => !open)}
          >
            + Новое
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
        {selectedWorkspace ? (
          <button type="button" className="ghost" onClick={onManageMembers}>
            Участники и приглашения
          </button>
        ) : null}
        <div className="item-list">
          {workspaces.map((workspace) => (
            <button
              key={workspace.id}
              type="button"
              className={`sidebar-item ${workspace.id === selectedWorkspaceId ? "active" : ""}`}
              onClick={() => onSelectWorkspace(workspace.id)}
            >
              <span className="item-title">{displayWorkspaceName(workspace)}</span>
              <span className={`badge kind-${workspace.kind}`}>
                {workspace.kind === "team" ? "команда" : "личное"}
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="sidebar-section">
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
            + Новый
          </button>
        </div>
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
            const isActive = project.id === selectedProjectId && navMode === "project";
            const itemClass = isActive ? "sidebar-item active" : "sidebar-item";
            return (
              <button
                key={project.id}
                type="button"
                className={itemClass}
                onClick={() => onSelectProject(project.id)}
              >
                <span className="project-dot" style={{ background: project.color ?? undefined }} />
                <span className="item-title">{project.name}</span>
                <span className="item-prefix">{project.prefix}</span>
              </button>
            );
          })}
        </div>
      </section>

      <nav className="sidebar-section">
        <div className="section-head">
          <h2>Представления</h2>
        </div>
        <button
          type="button"
          className={`sidebar-item ${navMode === "my-tasks" ? "active" : ""}`}
          onClick={onSelectMyTasks}
        >
          <span className="item-title">Мои задачи</span>
        </button>
        {selectedWorkspace?.kind === "team" ? (
          <>
            <button
              type="button"
              className={`sidebar-item ${navMode === "notes" ? "active" : ""}`}
              onClick={onSelectNotes}
            >
              <span className="item-title">Заметки</span>
            </button>
            <button
              type="button"
              className={`sidebar-item ${navMode === "places" ? "active" : ""}`}
              onClick={onSelectPlaces}
            >
              <span className="item-title">Места</span>
            </button>
            <button
              type="button"
              className={`sidebar-item ${navMode === "calendar" ? "active" : ""}`}
              onClick={onSelectCalendar}
            >
              <span className="item-title">Календарь</span>
            </button>
          </>
        ) : null}
        {selectedWorkspace?.kind === "personal" ? (
          <p className="muted small">
            Личное пространство не поддерживает доски, задачи, заметки, места и календарь в этом
            этапе.
          </p>
        ) : null}
      </nav>

      <section className="sidebar-section">
        <div className="section-head">
          <h2>Оформление</h2>
        </div>
        <ThemeSwitcher value={themePreference} onChange={onThemeChange} />
        <label className="checkbox">
          <input
            type="checkbox"
            checked={hideWallpaper}
            onChange={(event) => onToggleHideWallpaper(event.target.checked)}
          />
          <span>Скрыть обои</span>
        </label>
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
        <div className="user-block">
          <strong>{user.displayName}</strong>
          <span className="muted small">{user.email}</span>
        </div>
        <button type="button" className="ghost small" onClick={onLogout}>
          Выйти
        </button>
      </footer>
    </aside>
  );
}
