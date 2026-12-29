import type { WorkspaceDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MembersWorkspace } from "./MembersWorkspace";

const workspace: WorkspaceDto = {
  id: "ws-1",
  name: "Team",
  color: null,
  icon: null,
  kind: "team",
  background: null,
  ownerId: "u-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "owner",
};

describe("MembersWorkspace", () => {
  it("renders the Russian loading state before the access matrix loads", () => {
    const html = renderToStaticMarkup(
      createElement(MembersWorkspace, {
        workspace,
        currentUserId: "u-1",
        onMembershipChange: () => {},
      }),
    );
    expect(html).toContain('aria-label="Участники"');
    expect(html).not.toContain("Участники и приглашения");
    expect(html).toContain("Загрузка участников…");
  });

  it("renders personal workspace members shell without invite controls", () => {
    const html = renderToStaticMarkup(
      createElement(MembersWorkspace, {
        workspace: { ...workspace, id: "ws-personal", name: "Личное", kind: "personal" },
        currentUserId: "u-1",
        onMembershipChange: () => {},
      }),
    );
    expect(html).toContain('aria-label="Участники"');
    expect(html).not.toContain("Создать ссылку");
  });
});
