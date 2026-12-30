import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isSystemEdgeGesture, SYSTEM_EDGE_GESTURE_MARGIN_PX } from "./BottomSheet";
import { NAV_ICON_NAMES, NavIcon } from "./NavIcons";
import { NotificationBell } from "./NotificationCenter";
import { ThemeSwitcher } from "./ThemeSwitcher";

const collectTsxFiles = (dir: string): string[] => {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results;
};

describe("NavIcons unified SVG system", () => {
  it("renders every icon with unified stroke metrics and accessible hidden semantics", () => {
    expect(NAV_ICON_NAMES).toHaveLength(43);
    for (const name of NAV_ICON_NAMES) {
      const html = renderToStaticMarkup(createElement(NavIcon, { name, size: 16 }));
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain('width="16"');
      expect(html).toContain('height="16"');
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain('focusable="false"');
    }
  });

  it("removes ad-hoc inline <svg> tags from all tsx files outside NavIcons.tsx", () => {
    const srcDir = fileURLToPath(new URL("..", import.meta.url));
    const tsxFiles = collectTsxFiles(srcDir);
    const offenders = tsxFiles.filter((filePath) => {
      if (filePath.replace(/\\/g, "/").endsWith("/components/NavIcons.tsx")) {
        return false;
      }
      return readFileSync(filePath, "utf8").includes("<svg");
    });
    expect(offenders).toEqual([]);
  });

  it("removes standalone text glyph controls in tsx files", () => {
    const srcDir = fileURLToPath(new URL("..", import.meta.url));
    const tsxFiles = collectTsxFiles(srcDir);
    const glyphLine = /^\s*[×⋯⋮←›‹]+\s*$/;
    const offenders = tsxFiles.flatMap((filePath) =>
      readFileSync(filePath, "utf8")
        .split(/\r?\n/)
        .map((line, index) => ({ filePath, line, index: index + 1 }))
        .filter((entry) => glyphLine.test(entry.line))
        .map((entry) => `${entry.filePath}:${entry.index}`),
    );
    expect(offenders).toEqual([]);
  });

  it("provides accessible aria-label and title on icon-only controls", () => {
    const bellHtml = renderToStaticMarkup(
      createElement(NotificationBell, { unreadCount: 3, open: false, onClick: () => {} }),
    );
    expect(bellHtml).toContain("aria-label=");
    expect(bellHtml).toContain("title=");
    expect(bellHtml).toContain('class="notification-bell-icon"');

    const themeHtml = renderToStaticMarkup(
      createElement(ThemeSwitcher, { value: "dark", onChange: () => {} }),
    );
    expect(themeHtml).toContain('aria-label="Светлая"');
    expect(themeHtml).toContain('title="Светлая"');
    expect(themeHtml).toContain('aria-label="Тёмная"');
    expect(themeHtml).toContain('title="Тёмная"');
    expect(themeHtml).toContain('aria-label="Системная"');
    expect(themeHtml).toContain('title="Системная"');
    expect(themeHtml).not.toContain("☀");
    expect(themeHtml).not.toContain("☾");
    expect(themeHtml).not.toContain("◐");
    expect(themeHtml.match(/<svg/g)).toHaveLength(3);
  });
});

describe("system edge gesture protection", () => {
  it("ignores left and right screen edge touches while blocking center background touches", () => {
    const leftEdge = {
      touches: [{ clientX: SYSTEM_EDGE_GESTURE_MARGIN_PX }],
    } as unknown as Event;
    const rightEdge = {
      touches: [{ clientX: 390 - SYSTEM_EDGE_GESTURE_MARGIN_PX }],
    } as unknown as Event;
    const center = {
      touches: [{ clientX: 195 }],
    } as unknown as Event;
    const multiTouch = {
      touches: [{ clientX: 10 }, { clientX: 200 }],
    } as unknown as Event;
    const synthetic = new Event("touchmove", { bubbles: true, cancelable: true });

    expect(isSystemEdgeGesture(leftEdge, 390)).toBe(true);
    expect(isSystemEdgeGesture(rightEdge, 390)).toBe(true);
    expect(isSystemEdgeGesture(center, 390)).toBe(false);
    expect(isSystemEdgeGesture(multiTouch, 390)).toBe(false);
    expect(isSystemEdgeGesture(synthetic, 390)).toBe(false);
  });
});
