import type { WorkspaceDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MyTasksView } from "./MyTasksView";

const workspace: WorkspaceDto = {
  id: "ws-personal",
  name: "Личное",
  color: null,
  icon: null,
  kind: "personal",
  background: null,
  ownerId: "u-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "owner",
};

describe("MyTasksView", () => {
  it("renders the page title and actions without the workspace breadcrumb", () => {
    const html = renderToStaticMarkup(
      createElement(MyTasksView, {
        workspace,
        projects: [],
        refreshToken: 0,
        onOpenTask: () => {},
      }),
    );
    expect(html).toContain('<h1 class="project-title">Мои задачи</h1>');
    expect(html).not.toContain("breadcrumb");
    expect(html).not.toContain(workspace.name);
    expect(html).toContain('aria-label="Поиск по моим задачам"');
  });
});
