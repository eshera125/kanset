import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  USER_BACKGROUND_NONE,
  type ProjectDto,
  type UserDto,
  type WorkspaceDto,
} from "@kanset/shared";
import { api } from "../api";
import { PANEL_APPEARANCES, resolveSurfaceTone, type PanelAppearance } from "../lib/appearance";
import { COLUMN_COLOR_PRESETS, resolveColorPresetSwatch } from "../lib/columns";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  START_PAGE_VIEWS,
  startPageLabel,
  type StartPagePreference,
  type StartPageView,
} from "../lib/navigation";
import type { InstallAffordance } from "../lib/pwa";
import type { ResolvedTheme, ThemePreference } from "../lib/theme";
import type { UserRequestField, UserRequestToken } from "../lib/user-request";
import { validateWallpaperFile } from "../lib/wallpapers";
import { McpIntegrationsSection } from "./McpIntegrationsSection";
import { NavIcon, type NavIconName } from "./NavIcons";
import { NotificationSettingsSection } from "./NotificationSettingsSection";
import { ProfileSettingsSection } from "./ProfileSettingsSection";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { WallpaperPanel, type WallpaperUploadMeta } from "./WallpaperPanel";

const PANEL_APPEARANCE_LABELS: Record<PanelAppearance, string> = {
  solid: "Сплошная",
  translucent: "Полупрозрачная",
  transparent: "Прозрачная",
};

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
  onUserUpdated: (user: UserDto, request: UserRequestToken, checksum?: string | null) => void;
  beginUserRequest: (field: UserRequestField) => UserRequestToken;
  enqueueWallpaper: <T>(operation: (request: UserRequestToken) => Promise<T>) => Promise<T>;
  themePreference: ThemePreference;
  resolvedTheme?: ResolvedTheme;
  onThemeChange: (preference: ThemePreference) => void;
  panelAppearance?: PanelAppearance;
  onPanelAppearanceChange?: (mode: PanelAppearance) => void;
  columnColorsEnabled?: boolean;
  onColumnColorsChange?: (enabled: boolean) => void;
  defaultColumnColor?: string | null;
  onDefaultColumnColorChange?: (color: string | null) => void;
  defaultCardColor?: string | null;
  onDefaultCardColorChange?: (color: string | null) => void;
  cardCodeVisible?: boolean;
  cardProjectVisible?: boolean;
  onCardCodeChange?: (visible: boolean) => void;
  onCardProjectChange?: (visible: boolean) => void;
  userWallpaperChecksum?: string | null;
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
  beginUserRequest,
  enqueueWallpaper,
  themePreference,
  resolvedTheme,
  onThemeChange,
  panelAppearance = "translucent",
  onPanelAppearanceChange,
  columnColorsEnabled = true,
  onColumnColorsChange,
  defaultColumnColor = null,
  onDefaultColumnColorChange,
  defaultCardColor = null,
  onDefaultCardColorChange,
  cardCodeVisible = true,
  cardProjectVisible = true,
  onCardCodeChange,
  onCardProjectChange,
  userWallpaperChecksum = null,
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
  const [wallpaperSaving, setWallpaperSaving] = useState(false);
  const [wallpaperUploading, setWallpaperUploading] = useState(false);
  const [wallpaperError, setWallpaperError] = useState<string | null>(null);
  const [wallpaperMeta, setWallpaperMeta] = useState<WallpaperUploadMeta | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const mountedRef = useRef(true);
  const activeUserIdRef = useRef(user.id);
  activeUserIdRef.current = user.id;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeTheme: ResolvedTheme =
    resolvedTheme ?? (themePreference === "light" ? "light" : "dark");

  const handleSelectWallpaper = async (background: string | null) => {
    const nextBackground = background ?? USER_BACKGROUND_NONE;
    if (wallpaperSaving || wallpaperUploading) {
      return;
    }
    const requestUserId = user.id;
    setWallpaperSaving(true);
    setWallpaperError(null);
    try {
      const updated = await enqueueWallpaper(async (request) => {
        const nextUser = await api.updateProfile({ background: nextBackground });
        if (activeUserIdRef.current === requestUserId && nextUser.id === requestUserId) {
          onUserUpdated(nextUser, request, null);
        }
        return nextUser;
      });
      if (
        mountedRef.current &&
        activeUserIdRef.current === requestUserId &&
        updated.id === requestUserId
      ) {
        setWallpaperMeta(null);
      }
    } catch (caught) {
      if (mountedRef.current && activeUserIdRef.current === requestUserId) {
        setWallpaperError(errorMessage(caught));
      }
    } finally {
      if (mountedRef.current && activeUserIdRef.current === requestUserId) {
        setWallpaperSaving(false);
      }
    }
  };

  const handleUploadWallpaper = async (file: File) => {
    if (wallpaperSaving || wallpaperUploading) {
      return;
    }
    const validation = validateWallpaperFile(file);
    if (!validation.ok) {
      setWallpaperError(describeApiError(400, validation.error));
      return;
    }
    const requestUserId = user.id;
    setWallpaperUploading(true);
    setWallpaperError(null);
    try {
      const response = await enqueueWallpaper(async (request) => {
        const uploaded = await api.uploadUserWallpaper(file, validation.mime);
        if (activeUserIdRef.current === requestUserId && uploaded.user.id === requestUserId) {
          onUserUpdated(uploaded.user, request, uploaded.wallpaper.checksum);
        }
        return uploaded;
      });
      if (
        mountedRef.current &&
        activeUserIdRef.current === requestUserId &&
        response.user.id === requestUserId
      ) {
        setWallpaperMeta({
          mime: response.wallpaper.mime,
          size: response.wallpaper.size,
          fileName: file.name,
        });
      }
    } catch (caught) {
      if (mountedRef.current && activeUserIdRef.current === requestUserId) {
        setWallpaperError(errorMessage(caught));
      }
    } finally {
      if (mountedRef.current && activeUserIdRef.current === requestUserId) {
        setWallpaperUploading(false);
      }
    }
  };

  const handleDeleteWallpaper = async () => {
    if (wallpaperSaving || wallpaperUploading) {
      return;
    }
    const requestUserId = user.id;
    setWallpaperSaving(true);
    setWallpaperError(null);
    try {
      const updated = await enqueueWallpaper(async (request) => {
        const nextUser = await api.deleteUserWallpaper();
        if (activeUserIdRef.current === requestUserId && nextUser.id === requestUserId) {
          onUserUpdated(nextUser, request, null);
        }
        return nextUser;
      });
      if (
        mountedRef.current &&
        activeUserIdRef.current === requestUserId &&
        updated.id === requestUserId
      ) {
        setWallpaperMeta(null);
      }
    } catch (caught) {
      if (mountedRef.current && activeUserIdRef.current === requestUserId) {
        setWallpaperError(errorMessage(caught));
      }
    } finally {
      if (mountedRef.current && activeUserIdRef.current === requestUserId) {
        setWallpaperSaving(false);
      }
    }
  };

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
                beginUserRequest={beginUserRequest}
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
                  <h3>Левая и верхняя панели</h3>
                  <p className="muted small">
                    Настройте прозрачность боковой и верхней панелей. Режим сохраняется на этом
                    устройстве.
                  </p>
                  <div
                    className="appearance-mode-group"
                    role="group"
                    aria-label="Прозрачность левой и верхней панелей"
                  >
                    {PANEL_APPEARANCES.map((mode) => {
                      const active = panelAppearance === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`appearance-mode-option ${active ? "active" : ""}`.trim()}
                          aria-pressed={active}
                          disabled={!onPanelAppearanceChange}
                          onClick={() => onPanelAppearanceChange?.(mode)}
                        >
                          {PANEL_APPEARANCE_LABELS[mode]}
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="settings-section-block">
                  <h3>Колонки доски</h3>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={columnColorsEnabled}
                      disabled={!onColumnColorsChange}
                      onChange={(event) => onColumnColorsChange?.(event.target.checked)}
                    />
                    <span>Включить цвет у колонок</span>
                  </label>
                  <p className="muted small">
                    Если выключено, цветовые метки колонок скрываются на всех досках и в Сводной.
                  </p>
                  <div className="appearance-color-setting">
                    <span className="muted small">Цвет колонок по умолчанию</span>
                    <div
                      className="column-color-row appearance-color-row"
                      role="group"
                      aria-label="Цвет колонок по умолчанию"
                    >
                      {COLUMN_COLOR_PRESETS.map((preset) => {
                        const active = defaultColumnColor === preset.value;
                        const surfaceTone = resolveSurfaceTone(preset.value);
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            className={`column-color-swatch ${active ? "active" : ""}`.trim()}
                            data-surface-swatch={surfaceTone ?? undefined}
                            style={{ background: resolveColorPresetSwatch(preset) }}
                            aria-label={`Цвет колонок по умолчанию: ${preset.label}`}
                            aria-pressed={active}
                            title={preset.label}
                            disabled={!onDefaultColumnColorChange}
                            onClick={() => onDefaultColumnColorChange?.(preset.value)}
                          />
                        );
                      })}
                      <button
                        type="button"
                        className={`column-color-clear ${
                          defaultColumnColor === null ? "active" : ""
                        }`.trim()}
                        aria-pressed={defaultColumnColor === null}
                        disabled={!onDefaultColumnColorChange}
                        onClick={() => onDefaultColumnColorChange?.(null)}
                      >
                        Как в теме
                      </button>
                    </div>
                  </div>
                </section>

                <section className="settings-section-block">
                  <h3>Карточки задач</h3>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={cardCodeVisible}
                      disabled={!onCardCodeChange}
                      onChange={(event) => onCardCodeChange?.(event.target.checked)}
                    />
                    <span>Показывать код задачи</span>
                  </label>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={cardProjectVisible}
                      disabled={!onCardProjectChange}
                      onChange={(event) => onCardProjectChange?.(event.target.checked)}
                    />
                    <span>Показывать проект</span>
                  </label>
                  <div className="appearance-color-setting">
                    <span className="muted small">Цвет карточек по умолчанию</span>
                    <div
                      className="column-color-row appearance-color-row"
                      role="group"
                      aria-label="Цвет карточек по умолчанию"
                    >
                      {COLUMN_COLOR_PRESETS.map((preset) => {
                        const active = defaultCardColor === preset.value;
                        const surfaceTone = resolveSurfaceTone(preset.value);
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            className={`column-color-swatch ${active ? "active" : ""}`.trim()}
                            data-surface-swatch={surfaceTone ?? undefined}
                            style={{ background: resolveColorPresetSwatch(preset) }}
                            aria-label={`Цвет карточек по умолчанию: ${preset.label}`}
                            aria-pressed={active}
                            title={preset.label}
                            disabled={!onDefaultCardColorChange}
                            onClick={() => onDefaultCardColorChange?.(preset.value)}
                          />
                        );
                      })}
                      <button
                        type="button"
                        className={`column-color-clear ${
                          defaultCardColor === null ? "active" : ""
                        }`.trim()}
                        aria-pressed={defaultCardColor === null}
                        disabled={!onDefaultCardColorChange}
                        onClick={() => onDefaultCardColorChange?.(null)}
                      >
                        Как в теме
                      </button>
                    </div>
                    <p className="muted small">
                      Индивидуальный цвет задачи перекрывает цвет по умолчанию.
                    </p>
                  </div>
                </section>

                <section className="settings-section-block">
                  <WallpaperPanel
                    currentId={user.background}
                    theme={activeTheme}
                    saving={wallpaperSaving}
                    uploading={wallpaperUploading}
                    error={wallpaperError}
                    wallpaperVersion={userWallpaperChecksum}
                    uploadedMeta={wallpaperMeta}
                    onSelect={(id) => {
                      void handleSelectWallpaper(id);
                    }}
                    onUpload={handleUploadWallpaper}
                    onDeleteUpload={handleDeleteWallpaper}
                  />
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
