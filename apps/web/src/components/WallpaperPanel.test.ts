import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WallpaperPanel } from "./WallpaperPanel";

const renderPanel = (overrides: Partial<Parameters<typeof WallpaperPanel>[0]> = {}): string =>
  renderToStaticMarkup(
    createElement(WallpaperPanel, {
      currentId: null,
      saving: false,
      error: null,
      onSelect: () => {},
      onDeleteUpload: () => {},
      onClose: () => {},
      ...overrides,
    }),
  );

describe("WallpaperPanel global mode", () => {
  it("renders presets without project/workspace scope selector", () => {
    const html = renderPanel({ currentId: "aurora" });
    expect(html).toMatch(/<button[^>]*class="wallpaper-swatch active"[^>]*aria-pressed="true"/);
    expect(html).toContain("Северное сияние");
    expect(html).not.toContain("wallpaper-scope");
    expect(html).not.toContain("Только этот проект");
    expect(html).not.toContain("Применить ко всем проектам");
  });

  it("marks none only for an explicit choice, not inherited legacy wallpaper", () => {
    expect(renderPanel({ currentId: "none" })).toMatch(
      /<button[^>]*class="wallpaper-swatch wallpaper-none active"[^>]*aria-pressed="true"/,
    );
    expect(renderPanel({ currentId: null })).toMatch(
      /<button[^>]*class="wallpaper-swatch wallpaper-none "[^>]*aria-pressed="false"/,
    );
  });

  it("previews an uploaded user wallpaper and allows deleting it", () => {
    const html = renderPanel({
      currentId: "upload:user:u-1",
      wallpaperVersion: "sha256-1",
      uploadedMeta: { mime: "image/png", size: 2048, fileName: "sunset.png" },
    });
    expect(html).toContain('src="/api/auth/wallpaper?v=sha256-1"');
    expect(html).toContain('alt="Загруженные обои"');
    expect(html).toContain("PNG · 2,0 КБ");
    expect(html).toContain('title="sunset.png"');
    expect(html).toContain("Файл: sunset.png");
    expect(html).toContain("Удалить свои обои");
    expect(html).not.toContain("Свои обои не загружены.");
  });

  it("hides uploaded filename when wallpaper is reset, preset, or metadata lacks a name", () => {
    const staleMeta = { mime: "image/png", size: 2048, fileName: "sunset.png" };
    for (const currentId of ["aurora", "none", null]) {
      const html = renderPanel({ currentId, uploadedMeta: staleMeta });
      expect(html).not.toContain("wallpaper-upload-filename");
      expect(html).not.toContain("sunset.png");
    }
    const blankName = renderPanel({
      currentId: "upload:user:u-1",
      wallpaperVersion: "sha256-1",
      uploadedMeta: { mime: "image/png", size: 2048, fileName: "   " },
    });
    expect(blankName).not.toContain("wallpaper-upload-filename");
  });

  it("omits close button when embedded in settings", () => {
    const html = renderPanel({ onClose: undefined });
    expect(html).toContain("wallpaper-panel-embedded");
    expect(html).not.toContain("Закрыть выбор обоев");
  });
});
