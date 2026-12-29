import type { InvitePreviewResponse, UserDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthScreen } from "./AuthScreen";
import { InviteAcceptScreen } from "./InviteAcceptScreen";

const user: UserDto = {
  id: "u-1",
  email: "invitee@example.com",
  displayName: "Invitee",
  background: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const preview: InvitePreviewResponse = {
  workspaceName: "Студия",
  workspaceColor: null,
  workspaceIcon: null,
  role: "member",
  projectId: "p-1",
  projectName: "Запуск",
  projectRoleId: "r-1",
  projectRoleName: "viewer",
  projectRolePreset: "viewer",
  expiresAt: "2026-01-08T00:00:00.000Z",
};

describe("invite preview screens", () => {
  it("shows invite workspace and project details for an authenticated user", () => {
    const html = renderToStaticMarkup(
      createElement(InviteAcceptScreen, {
        user,
        preview,
        previewLoading: false,
        previewError: null,
        busy: false,
        error: null,
        onRetryPreview: () => {},
        onAccept: () => {},
        onSwitchAccount: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain("Студия · Участник");
    expect(html).toContain("Проект «Запуск» · Наблюдатель");
    expect(html).toContain("Принять приглашение");
  });

  it("blocks accepting when the invite preview fails", () => {
    const acceptHtml = renderToStaticMarkup(
      createElement(InviteAcceptScreen, {
        user,
        preview: null,
        previewLoading: false,
        previewError: "Срок действия приглашения истёк.",
        busy: false,
        error: null,
        onRetryPreview: () => {},
        onAccept: () => {},
        onSwitchAccount: () => {},
        onCancel: () => {},
      }),
    );
    expect(acceptHtml).toContain("Приглашение недоступно");
    expect(acceptHtml).toContain("Проверить снова");
    expect(acceptHtml).not.toContain("Принять приглашение");

    const authHtml = renderToStaticMarkup(
      createElement(AuthScreen, {
        onAuthenticated: () => {},
        invitePending: true,
        invitePreview: null,
        invitePreviewLoading: false,
        invitePreviewError: "Срок действия приглашения истёк.",
        onRetryInvite: () => {},
        onDismissInvite: () => {},
      }),
    );
    expect(authHtml).toContain("Приглашение недоступно");
    expect(authHtml).toContain("Продолжить без приглашения");
    expect(authHtml).not.toContain("Создать аккаунт");
  });

  it("shows preview details before login", () => {
    const html = renderToStaticMarkup(
      createElement(AuthScreen, {
        onAuthenticated: () => {},
        invitePending: true,
        invitePreview: preview,
        invitePreviewLoading: false,
        invitePreviewError: null,
        onRetryInvite: () => {},
        onDismissInvite: () => {},
      }),
    );
    expect(html).toContain("Вас приглашают");
    expect(html).toContain("Студия · Участник");
    expect(html).toContain("Проект «Запуск» · Наблюдатель");
  });
});
