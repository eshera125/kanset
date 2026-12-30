import type {
  CreateMcpTokenResponse,
  McpSettingsDto,
  McpTokenDto,
  NotificationPreferencesDto,
  UserDto,
  WorkspaceDto,
} from "@kanset/shared";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { McpIntegrationsSection } from "./McpIntegrationsSection";
import { NotificationSettingsSection } from "./NotificationSettingsSection";
import { SETTINGS_SECTIONS, SettingsDialog } from "./SettingsDialog";

const user: UserDto = {
  id: "u1",
  email: "anna@example.com",
  displayName: "Анна Иванова",
  background: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const teamWorkspace: WorkspaceDto = {
  id: "ws-team",
  name: "Команда разработки",
  color: null,
  icon: null,
  kind: "team",
  background: null,
  ownerId: "u1",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "owner",
};

const personalWorkspace: WorkspaceDto = {
  ...teamWorkspace,
  id: "ws-personal",
  name: "Личное",
  kind: "personal",
};

const renderDialog = (
  initialSection: (typeof SETTINGS_SECTIONS)[number]["id"],
  overrides: Partial<ComponentProps<typeof SettingsDialog>> = {},
) =>
  renderToStaticMarkup(
    createElement(SettingsDialog, {
      user,
      initialSection,
      onUserUpdated: () => {},
      beginUserRequest: (field) => ({ field, sequence: 1 }),
      enqueueWallpaper: (operation) => operation({ field: "background", sequence: 1 }),
      themePreference: "system",
      onThemeChange: () => {},
      installAffordance: null,
      onInstall: () => {},
      selectedWorkspace: null,
      activeProjects: [],
      startPagePreference: null,
      onStartPageChange: () => {},
      onLogout: () => {},
      onClose: () => {},
      ...overrides,
    }),
  );

describe("SettingsDialog sections", () => {
  it("renders all four settings sections in navigation", () => {
    const html = renderDialog("profile");
    for (const section of SETTINGS_SECTIONS) {
      expect(html).toContain(`id="settings-nav-${section.id}"`);
      expect(html).toContain(`<span>${section.label}</span>`);
    }
    expect(html).toContain('aria-label="Разделы настроек"');
    expect(html).toContain('aria-label="Закрыть настройки"');
  });

  it("renders editable profile fields and logout inside profile", () => {
    const html = renderDialog("profile");
    expect(html).toContain("Имя");
    expect(html).toContain("Email");
    expect(html).toContain("Текущий пароль");
    expect(html).toContain("Новый пароль");
    expect(html).toContain("Сохранить имя");
    expect(html).toContain("Сменить email");
    expect(html).toContain("Сменить пароль");
    expect(html).toContain("Выйти из аккаунта");
    expect(html).toContain("АИ");
  });

  it("renders the notifications section inside settings without duplicate modal", () => {
    const html = renderDialog("notifications");
    expect(html).toContain("Выберите события и каналы доставки.");
    expect(html).toContain("Загрузка настроек уведомлений…");
    expect(html).not.toContain("notification-settings-modal");
    expect(html).not.toContain("notification-settings-backdrop");
  });

  it("renders notification matrix captions without fake push or sound controls", () => {
    const preferences: NotificationPreferencesDto = {
      userId: "u1",
      inAppAssignment: true,
      emailAssignment: false,
      inAppMention: true,
      emailMention: true,
      inAppComment: false,
      emailComment: false,
      inAppDueReminder: false,
      emailDueReminder: false,
      dueReminderBeforeMinutes: 30,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const html = renderToStaticMarkup(
      createElement(NotificationSettingsSection, { initialPreferences: preferences }),
    );
    expect(html).toContain("notification-settings-matrix");
    expect(html).toContain('<th scope="col">Событие</th>');
    expect(html).toContain('<th scope="col">В приложении</th>');
    expect(html).toContain('<th scope="col">Email</th>');
    expect(html).toContain("Назначение");
    expect(html).toContain("Вас назначили исполнителем или ответственным");
    expect(html).toContain("Упоминание");
    expect(html).toContain("Комментарий");
    expect(html).toContain("Напоминание о сроке");
    expect(html).toContain('aria-label="Назначение: в приложении"');
    expect(html).toContain('aria-label="Назначение: email"');
    expect(html).toContain('value="30"');
    expect(html).toContain("Напоминания о сроке выключены");
    expect(html).toContain("SMTP");
    expect(html).not.toContain("Push");
    expect(html).not.toContain("Звук");
  });

  it("renders calendar subscription shortcut for both team and personal workspaces in integrations", () => {
    const teamHtml = renderDialog("integrations", {
      selectedWorkspace: teamWorkspace,
      onOpenCalendar: () => {},
    });
    expect(teamHtml).toContain("MCP для AI-агентов");
    expect(teamHtml).toContain("Календарные подписки");
    expect(teamHtml).toContain("Команда разработки");
    expect(teamHtml).toContain("Открыть календарь");
    expect(teamHtml).not.toContain("OAuth");

    const personalHtml = renderDialog("integrations", {
      selectedWorkspace: personalWorkspace,
      onOpenCalendar: () => {},
    });
    expect(personalHtml).toContain("MCP для AI-агентов");
    expect(personalHtml).toContain("Календарные подписки");
    expect(personalHtml).toContain("Личное");
    expect(personalHtml).toContain("Открыть календарь");

    const noWorkspaceHtml = renderDialog("integrations", {
      selectedWorkspace: null,
      onOpenCalendar: () => {},
    });
    expect(noWorkspaceHtml).not.toContain("Открыть календарь");
  });

  it("renders MCP write settings, one-time token secret, and token statuses", () => {
    const settings: McpSettingsDto = {
      instanceWriteEnabled: true,
      userWriteEnabled: true,
      effectiveWriteEnabled: true,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const activeToken: McpTokenDto = {
      id: "tok-1",
      userId: "u1",
      label: "Рабочий ноутбук",
      scope: "agent",
      workspaceIds: null,
      projectIds: null,
      metadata: {},
      createdAt: "2026-01-01T10:00:00.000Z",
      expiresAt: "2027-01-01T10:00:00.000Z",
      lastUsedAt: null,
      revokedAt: null,
    };
    const revokedToken: McpTokenDto = {
      id: "tok-2",
      userId: "u1",
      label: "Старый ключ",
      scope: "read",
      workspaceIds: null,
      projectIds: null,
      metadata: {},
      createdAt: "2025-12-01T10:00:00.000Z",
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: "2025-12-10T10:00:00.000Z",
    };
    const createdToken: CreateMcpTokenResponse = {
      token: activeToken,
      plaintext: "kmcp_test_secret_once_123",
    };

    const html = renderToStaticMarkup(
      createElement(McpIntegrationsSection, {
        selectedWorkspace: teamWorkspace,
        onOpenCalendar: () => {},
        initialMcpState: {
          settings,
          tokens: [activeToken, revokedToken],
          createdToken,
        },
      }),
    );

    expect(html).toContain("Доступ на запись");
    expect(html).toContain("Разрешить запись для моего аккаунта");
    expect(html).toContain("Сервер: запись включена");
    expect(html).toContain("Итог: чтение и запись");
    expect(html).toContain("Создать токен");
    expect(html).toContain("mcp-secret-box");
    expect(html).toContain("kmcp_test_secret_once_123");
    expect(html).toContain("показывается только один раз");
    expect(html).toContain("Рабочий ноутбук");
    expect(html).toContain("Старый ключ");
    expect(html).toContain("Активен");
    expect(html).toContain("Отозван");
    expect(html.split(">Отозвать<").length - 1).toBe(1);
    expect(html).toContain("Открыть календарь");
    expect(html).not.toContain("OAuth");

    const withoutSecretHtml = renderToStaticMarkup(
      createElement(McpIntegrationsSection, {
        selectedWorkspace: teamWorkspace,
        onOpenCalendar: () => {},
        initialMcpState: {
          settings,
          tokens: [activeToken],
        },
      }),
    );
    expect(withoutSecretHtml).not.toContain("mcp-secret-box");
    expect(withoutSecretHtml).not.toContain("kmcp_");

    const unavailableHtml = renderToStaticMarkup(
      createElement(McpIntegrationsSection, {
        selectedWorkspace: teamWorkspace,
        onOpenCalendar: () => {},
        initialMcpState: {
          settings: null,
          tokens: [],
          unavailable: true,
        },
      }),
    );
    expect(unavailableHtml).toContain("MCP недоступен на сервере");
    expect(unavailableHtml).toContain("Открыть календарь");
  });

  it("renders appearance controls, global wallpapers, and start page", () => {
    const appearance = renderDialog("appearance", {
      panelAppearance: "transparent",
      onPanelAppearanceChange: () => {},
      columnColorsEnabled: false,
      onColumnColorsChange: () => {},
      user: { ...user, background: "aurora" },
    });
    expect(appearance).toContain("Тема оформления");
    expect(appearance).toContain('aria-label="Светлая"');
    expect(appearance).toContain('aria-label="Тёмная"');
    expect(appearance).toContain('aria-label="Системная"');
    expect(appearance).toContain("Левая и верхняя панели");
    expect(appearance).toContain('aria-label="Прозрачность левой и верхней панелей"');
    expect(appearance).toContain("Сплошная");
    expect(appearance).toContain("Полупрозрачная");
    expect(appearance).toContain("Прозрачная");
    expect(appearance).toMatch(
      /<button[^>]*class="appearance-mode-option active"[^>]*aria-pressed="true"[^>]*>Прозрачная<\/button>/,
    );
    expect(appearance).toContain("Включить цвет у колонок");
    expect(appearance).toContain("Цвет колонок по умолчанию");
    expect(appearance).toContain("Показывать код задачи");
    expect(appearance).toContain("Показывать проект");
    expect(appearance).toContain("Цвет карточек по умолчанию");
    expect(appearance).toContain("Как в теме");
    expect(appearance).toContain('id="global-wallpaper-panel"');
    expect(appearance).toContain("Загрузить обои");
    expect(appearance).not.toContain("wallpaper-scope");
    expect(appearance).toContain("Стартовая страница");

    const surfaceDefaults = renderDialog("appearance", {
      defaultColumnColor: "surface-dark",
      defaultCardColor: "surface-light",
      onDefaultColumnColorChange: () => {},
      onDefaultCardColorChange: () => {},
    });
    expect(surfaceDefaults).toContain('aria-label="Цвет колонок по умолчанию: Светлая"');
    expect(surfaceDefaults).toContain('aria-label="Цвет колонок по умолчанию: Тёмная"');
    expect(surfaceDefaults).toContain('aria-label="Цвет карточек по умолчанию: Светлая"');
    expect(surfaceDefaults).toContain('aria-label="Цвет карточек по умолчанию: Тёмная"');
    expect(surfaceDefaults).toContain('data-surface-swatch="light"');
    expect(surfaceDefaults).toContain('data-surface-swatch="dark"');
    expect(surfaceDefaults).toMatch(
      /class="column-color-swatch active"[^>]*data-surface-swatch="dark"[^>]*aria-label="Цвет колонок по умолчанию: Тёмная"[^>]*aria-pressed="true"/,
    );
    expect(surfaceDefaults).toMatch(
      /class="column-color-swatch active"[^>]*data-surface-swatch="light"[^>]*aria-label="Цвет карточек по умолчанию: Светлая"[^>]*aria-pressed="true"/,
    );
    expect(surfaceDefaults).not.toContain("background:surface-");
  });
});
