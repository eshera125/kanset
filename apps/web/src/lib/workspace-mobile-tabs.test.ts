import type { ProjectDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkspaceMobileTabs } from "../components/WorkspaceMobileTabs";

const project = (id: string, name: string, color: string | null): ProjectDto => ({
  id,
  workspaceId: "ws-1",
  name,
  color,
  icon: null,
  prefix: id.toUpperCase(),
  description: null,
  background: null,
  archivedAt: null,
  boardSettings: { defaultGroupField: "status", doneColumnId: null },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
});

const projects: ProjectDto[] = [project("p1", "Alpha", "#111111"), project("p2", "Beta", null)];

describe("WorkspaceMobileTabs", () => {
  it("renders summary first, then available projects with colors and active state", () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceMobileTabs, {
        projects,
        summaryActive: false,
        projectActive: true,
        selectedProjectId: "p2",
        onSelectSummary: () => {},
        onSelectProject: () => {},
      }),
    );
    expect(html).toContain('aria-label="Вкладки пространства"');
    expect(html).toContain('class="mobile-workspace-tabs"');
    expect(html.indexOf("Сводная")).toBeLessThan(html.indexOf("Alpha"));
    expect(html.indexOf("Alpha")).toBeLessThan(html.indexOf("Beta"));
    expect(html).toContain("background:#111111");
    expect(html).toContain('aria-current="page" title="Beta"');
    expect(html).not.toContain('aria-current="page" title="Alpha"');
  });

  it("does not render archived projects in active workspace tabs", () => {
    const archived: ProjectDto = {
      ...project("p3", "Archive", null),
      archivedAt: "2026-12-02T00:00:00.000Z",
    };
    const html = renderToStaticMarkup(
      createElement(WorkspaceMobileTabs, {
        projects: [...projects, archived],
        summaryActive: true,
        projectActive: false,
        selectedProjectId: null,
        onSelectSummary: () => {},
        onSelectProject: () => {},
      }),
    );
    expect(html).toContain("Alpha");
    expect(html).toContain("Beta");
    expect(html).not.toContain("Archive");
  });

  it("keeps summary active on the summary board", () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceMobileTabs, {
        projects,
        summaryActive: true,
        projectActive: false,
        selectedProjectId: "p1",
        onSelectSummary: () => {},
        onSelectProject: () => {},
      }),
    );
    expect(html).toContain('class="mobile-workspace-tab active" aria-current="page">Сводная');
    expect(html).not.toContain('aria-current="page" title="Alpha"');
  });
});
