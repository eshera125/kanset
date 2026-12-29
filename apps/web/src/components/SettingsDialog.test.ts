import type { UserDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS, SettingsDialog } from "./SettingsDialog";

const user: UserDto = {
  id: "u1",
  email: "anna@example.com",
  displayName: "Анна Иванова",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const renderDialog = (initialSection: (typeof SETTINGS_SECTIONS)[number]["id"]) =>
  renderToStaticMarkup(
    createElement(SettingsDialog, {
      user,
      initialSection,
      onUserUpdated: () => {},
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

  it("renders the notifications section inside settings", () => {
    const html = renderDialog("notifications");
    expect(html).toContain("Загрузка настроек уведомлений…");
    expect(html).not.toContain("notification-settings-modal");
  });

  it("renders integration management and appearance theme choices", () => {
    const integrations = renderDialog("integrations");
    expect(integrations).toContain("MCP для AI-агентов");

    const appearance = renderDialog("appearance");
    expect(appearance).toContain("Тема оформления");
    expect(appearance).toContain('aria-label="Светлая"');
    expect(appearance).toContain('aria-label="Тёмная"');
    expect(appearance).toContain('aria-label="Системная"');
    expect(appearance).toContain("Стартовая страница");
  });
});
