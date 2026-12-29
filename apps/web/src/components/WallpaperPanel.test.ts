import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WallpaperPanel } from "./WallpaperPanel";

const renderPanel = (overrides: Partial<Parameters<typeof WallpaperPanel>[0]> = {}): string =>
  renderToStaticMarkup(
    createElement(WallpaperPanel, {
      currentId: null,
      workspaceCurrentId: null,
      saving: false,
      error: null,
      canEdit: true,
      onSelect: () => {},
      onDeleteUpload: () => {},
      onClose: () => {},
      ...overrides,
    }),
  );

describe("WallpaperPanel inheritance", () => {
  it("marks the inherited workspace wallpaper as active instead of no wallpaper", () => {
    const html = renderPanel({ currentId: null, workspaceCurrentId: "aurora" });
    expect(html).toMatch(/<button[^>]*class="wallpaper-swatch active"[^>]*aria-pressed="true"/);
    expect(html).toContain("Северное сияние");
    expect(html).toMatch(
      /<button[^>]*class="wallpaper-swatch wallpaper-none[^"]*"[^>]*aria-pressed="false"/,
    );
  });

  it("keeps an explicit project opt-out active over the workspace wallpaper", () => {
    const html = renderPanel({ currentId: "none", workspaceCurrentId: "aurora" });
    expect(html).toMatch(
      /<button[^>]*class="wallpaper-swatch wallpaper-none active"[^>]*aria-pressed="true"/,
    );
    expect(html).not.toMatch(/<button[^>]*class="wallpaper-swatch active"[^>]*aria-pressed="true"/);
  });

  it("previews an inherited workspace upload in project scope", () => {
    const html = renderPanel({
      currentId: null,
      workspaceCurrentId: "upload:workspace:ws-1",
      workspaceId: "ws-1",
      workspaceWallpaperVersion: "sha256-1",
    });
    expect(html).toContain('src="/api/workspaces/ws-1/wallpaper?v=sha256-1"');
    expect(html).toContain('alt="Загруженные обои пространства"');
    expect(html).not.toContain("Свои обои не загружены.");
  });

  it("gates deletion of an inherited workspace upload by workspace permission", () => {
    const projectManager = renderPanel({
      currentId: null,
      workspaceCurrentId: "upload:workspace:ws-1",
      workspaceId: "ws-1",
      canEdit: true,
      canEditWorkspace: false,
    });
    expect(projectManager).not.toContain("Удалить свои обои");

    const workspaceAdmin = renderPanel({
      currentId: null,
      workspaceCurrentId: "upload:workspace:ws-1",
      workspaceId: "ws-1",
      canEdit: false,
      canEditWorkspace: true,
    });
    const deleteButton =
      workspaceAdmin.match(/<button[^>]*>Удалить свои обои<\/button>/)?.[0] ?? "";
    expect(deleteButton).toContain("Удалить свои обои");
    expect(deleteButton).not.toContain("disabled");
  });
});
