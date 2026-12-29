import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ProjectDto, UserDto, WorkspaceDto } from "@kanset/shared";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  START_PAGE_VIEWS,
  startPageLabel,
  type StartPagePreference,
  type StartPageView,
} from "../lib/navigation";
import type { InstallAffordance } from "../lib/pwa";
import type { ThemePreference } from "../lib/theme";
import { McpIntegrationsSection } from "./McpIntegrationsSection";
import { NavIcon, type NavIconName } from "./NavIcons";
import { NotificationSettingsSection } from "./NotificationSettingsSection";
import { ProfileSettingsSection } from "./ProfileSettingsSection";
import { ThemeSwitcher } from "./ThemeSwitcher";

export type SettingsSection = "profile" | "notifications" | "integrations" | "appearance";

export const SETTINGS_SECTIONS: readonly {
  readonly id: SettingsSection;
  readonly label: string;
  readonly icon: NavIconName;
}[] = [
  { id: "profile", label: "Профиль", icon: "user" },
  { id: "notifications", label: "Уведомления", icon: "bell" },
  { id: "integrations", label: "Интеграции", icon: "columns" },
  { id: "appearance", label: "Внешний вид", icon: "sun" },
];

interface SettingsDialogProps {
  user: UserDto;
  initialSection?: SettingsSection;
  onUserUpdated: (user: UserDto) => void;
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
  installAffordance: InstallAffordance;
  onInstall: () => void;
  selectedWorkspace?: WorkspaceDto | null;
  activeProjects?: readonly ProjectDto[];
  startPagePreference?: StartPagePreference | null;
  onStartPageChange?: (preference: StartPagePreference | null) => void;
  onOpenCalendar?: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export function SettingsDialog({
  user,
  initialSection = "profile",
  onUserUpdated,
  themePreference,
  onThemeChange,
  installAffordance,
  onInstall,
  selectedWorkspace = null,
  activeProjects = [],
  startPagePreference = null,
  onStartPageChange,
  onOpenCalendar,
  onLogout,
  onClose,
}: SettingsDialogProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [iosHintOpen, setIosHintOpen] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(
      () => onCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".settings-close",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  const startPageValue =
    startPagePreference?.view === "project" &&
    startPagePreference.projectId !== null &&
    activeProjects.some((project) => project.id === startPagePreference.projectId)
      ? `project:${startPagePreference.projectId}`
      : startPagePreference?.view === "project"
        ? "summary"
        : (startPagePreference?.view ?? "summary");

  const handleStartPageSelect = (value: string) => {
    if (!onStartPageChange) {
      return;
    }
    if (value.startsWith("project:")) {
      const projectId = value.slice("project:".length);
      const project = activeProjects.find((item) => item.id === projectId);
      if (project) {
        onStartPageChange({
          view: "project",
          projectId: project.id,
          workspaceId: selectedWorkspace?.id ?? null,
        });
        return;
      }
      onStartPageChange({ view: "summary", projectId: null, workspaceId: null });
      return;
    }
    if ((START_PAGE_VIEWS as readonly string[]).includes(value)) {
      onStartPageChange({
        view: value as StartPageView,
        projectId: null,
        workspaceId: null,
      });
    }
  };

  const currentSection = SETTINGS_SECTIONS.find((item) => item.id === section);
  const content = (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="settings-dialog"
        className="modal settings-modal settings-window"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id="settings-dialog-title">Настройки</h2>
            <p className="muted small">Профиль, уведомления, интеграции и внешний вид</p>
          </div>
          <button
            type="button"
            className="icon-button settings-close"
            aria-label="Закрыть настройки"
            title="Закрыть настройки"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Разделы настроек">
            {SETTINGS_SECTIONS.map((item) => {
              const active = item.id === section;
              return (
                <button
                  key={item.id}
                  type="button"
                  id={`settings-nav-${item.id}`}
                  className={`settings-nav-item ${active ? "active" : ""}`.trim()}
                  aria-current={active ? "page" : undefined}
                  aria-controls="settings-content-panel"
                  onClick={() => setSection(item.id)}
                >
                  <NavIcon name={item.icon} size={18} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div
            id="settings-content-panel"
            className="settings-content"
            role="region"
            aria-labelledby={`settings-nav-${section}`}
          >
            <div className="settings-content-head">
              <h3>{currentSection?.label ?? "Настройки"}</h3>
            </div>

            {section === "profile" ? (
              <ProfileSettingsSection
                user={user}
                onUserUpdated={onUserUpdated}
                onLogout={onLogout}
              />
            ) : null}

            {section === "notifications" ? (
              <div className="form-stack">
                <p className="muted small">
                  Выберите события и каналы доставки. По умолчанию все уведомления выключены.
                </p>
                <NotificationSettingsSection />
              </div>
            ) : null}

            {section === "integrations" ? (
              <McpIntegrationsSection
                selectedWorkspace={selectedWorkspace}
                onOpenCalendar={
                  onOpenCalendar
                    ? () => {
                        onClose();
                        onOpenCalendar();
                      }
                    : undefined
                }
              />
            ) : null}

            {section === "appearance" ? (
              <div className="form-stack">
                <section className="settings-section-block">
                  <h3>Тема оформления</h3>
                  <p className="muted small">
                    Выберите светлую, тёмную или системную тему. Настройка сохраняется на этом
                    устройстве.
                  </p>
                  <ThemeSwitcher value={themePreference} onChange={onThemeChange} />
                </section>

                <section className="settings-section-block">
                  <h3>Стартовая страница</h3>
                  <label className="field">
                    <span>Страница при открытии приложения</span>
                    <select
                      value={startPageValue}
                      disabled={!onStartPageChange}
                      onChange={(event) => handleStartPageSelect(event.target.value)}
                    >
                      <option value="summary">Сводная</option>
                      <option value="my-tasks">Мои задачи</option>
                      <option value="notes">Заметки</option>
                      <option value="places">Места</option>
                      <option value="calendar">Календарь</option>
                      {activeProjects.length > 0 ? (
                        <optgroup label="Проект">
                          {activeProjects.map((project) => (
                            <option key={project.id} value={`project:${project.id}`}>
                              Проект: {project.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                    </select>
                  </label>
                  <p className="muted small">
                    Сейчас: {startPageLabel(startPagePreference, activeProjects)}. По умолчанию в
                    командном пространстве открывается «Сводная».
                    {selectedWorkspace
                      ? ` Проекты выбираются из пространства «${selectedWorkspace.name}».`
                      : ""}
                  </p>
                </section>

                {installAffordance ? (
                  <section className="settings-section-block">
                    <h3>Приложение</h3>
                    <div className="button-row">
                      <button
                        type="button"
                        className="primary"
                        aria-expanded={installAffordance === "ios-hint" ? iosHintOpen : undefined}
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
                    </div>
                    {installAffordance === "ios-hint" && iosHintOpen ? (
                      <p className="muted small">
                        В Safari нажмите «Поделиться» → «На экран «Домой»», чтобы открыть KanSet как
                        приложение.
                      </p>
                    ) : null}
                  </section>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return content;
  }
  return createPortal(content, document.body);
}
