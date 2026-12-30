import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

describe("board layout css regressions", () => {
  it("shares page heading typography and removes the board toolbar", () => {
    expect(styles).toMatch(
      /\.project-title,\s*\.summary-compact-title\s*\{[^}]*font-size:\s*15px;[^}]*font-weight:\s*600;[^}]*line-height:\s*1\.45;[^}]*color:\s*var\(--text-soft\);/s,
    );
    expect(styles).not.toContain(".board-toolbar");
    expect(styles).toMatch(
      /\.project-workspace > \.topbar \.toolbar-menu-content\s*\{[^}]*right:\s*0;/s,
    );
  });

  it("keeps panel text readable over contrasting wallpaper and hover layers", () => {
    expect(styles).toContain("color-mix(in srgb, var(--panel-accent) 16%, transparent)");
    expect(styles).toContain("color-mix(in srgb, var(--panel-danger) 16%, transparent)");
    const rootTokens = styles.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
    const lightTokens = styles.match(/:root\[data-theme="light"\]\s*\{([^}]*)\}/)?.[1] ?? "";
    const color = (tokens: string, name: string) => {
      const hex = tokens.match(new RegExp(`--panel-${name}:\\s*#([0-9a-f]{6})`, "i"))?.[1];
      expect(hex).toBeDefined();
      return (hex ?? "000000").match(/\w{2}/g)!.map((channel) => parseInt(channel, 16));
    };
    const blend = (foreground: number[], background: number[], alpha: number) =>
      foreground.map((channel, index) => channel * alpha + background[index]! * (1 - alpha));
    const luminance = (channels: number[]) =>
      channels.reduce((sum, channel, index) => {
        const value = channel / 255;
        const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        return sum + linear * ([0.2126, 0.7152, 0.0722][index] ?? 0);
      }, 0);
    for (const [theme, tokens, wallpaper] of [
      ["light", lightTokens, [0, 0, 0]],
      ["dark", rootTokens, [255, 255, 255]],
    ] as const) {
      for (const appearance of ["solid", "translucent", "transparent"]) {
        const selector =
          theme === "light"
            ? `:root[data-theme="light"][data-panel-appearance="${appearance}"]`
            : `:root[data-panel-appearance="${appearance}"]`;
        const rule = styles.split(`${selector} {`)[1]?.split("}")[0] ?? "";
        const background = rule.match(
          /--panel-bg:\s*(?:#([0-9a-f]{6})|rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\))/i,
        );
        expect(background).not.toBeNull();
        const panel = background?.[1]
          ? background[1].match(/\w{2}/g)!.map((channel) => parseInt(channel, 16))
          : [Number(background?.[2]), Number(background?.[3]), Number(background?.[4])];
        const base = blend(panel, [...wallpaper], Number(background?.[5] ?? 1));
        for (const token of ["text-soft", "muted", "danger"]) {
          const text = color(tokens, token);
          const hover = blend(color(tokens, token === "danger" ? "danger" : "accent"), base, 0.16);
          for (const surface of [base, hover]) {
            const values = [luminance(text), luminance(surface)].sort((a, b) => a - b);
            expect((values[1]! + 0.05) / (values[0]! + 0.05)).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it("uses panel appearance and theme tokens for board popovers", () => {
    expect(styles).toMatch(
      /\.toolbar-menu-content,\s*\.column-menu,\s*\.quick-move-menu,\s*\.bulk-popover,\s*\.card-color-popover,\s*\.card-menu\s*\{[^}]*--text:\s*var\(--panel-text\);[^}]*border-color:\s*var\(--panel-border\);[^}]*background:\s*var\(--panel-bg\);[^}]*backdrop-filter:\s*var\(--panel-blur\);/s,
    );
    expect(styles).toMatch(/\.card-menu\s*\{[^}]*gap:\s*0;[^}]*padding:\s*4px;/s);
    expect(styles).not.toMatch(/\.card-menu\s*\{[^}]*(max-height|overflow-y)\s*:/s);
    expect(styles).not.toMatch(/\.card-menu-templates-list\s*\{[^}]*(max-height|overflow-y)\s*:/s);
    expect(styles).toMatch(/\.card-menu \.column-color-row\s*\{[^}]*padding:\s*0;/s);
    expect(styles).toMatch(/\.bottom-sheet \.card-menu[\s\S]*?background:\s*transparent;/);
  });

  it("keeps wallpaper and scrollbar geometry independent of document height", () => {
    expect(styles).not.toMatch(/scrollbar-gutter\s*:/);
    expect(styles).toMatch(
      /\.app-wallpaper\s*\{[^}]*position:\s*fixed;[^}]*top:\s*0;[^}]*bottom:\s*0;[^}]*left:\s*0;[^}]*width:\s*100vw;[^}]*background-size:\s*cover;[^}]*background-position:\s*center;/s,
    );
    expect(styles).not.toMatch(/\.app-wallpaper\s*\{[^}]*(?:right|inset)\s*:/s);
    expect(styles).toMatch(/\.app-shell\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*100%;[^}]*\}/s);
    expect(styles).not.toMatch(/\.app-shell\s*\{[^}]*padding-right:/s);
    expect(styles).toMatch(
      /\.app-main\s*\{[^}]*padding-right:\s*calc\(max\(0px, 24px - \(100vw - 100cqw\)\) \+ env\(safe-area-inset-right\)\);/s,
    );
    expect(styles).toMatch(
      /\.app-main\s*\{[^}]*padding-right:\s*calc\(max\(0px, 14px - \(100vw - 100cqw\)\) \+ env\(safe-area-inset-right\)\);/s,
    );
    expect(styles).toMatch(/\.app-shell\s*\{[^}]*container-type:\s*inline-size;/s);
    expect(styles).toMatch(/html,\s*body,\s*#root\s*\{[^}]*overflow-x:\s*clip;/s);
  });

  it("uses one fixed desktop column width independent of column count", () => {
    expect(styles).toContain("--board-column-width: 300px;");
    expect(styles).toMatch(
      /\.board-column\s*\{[^}]*flex:\s*0 0 var\(--board-column-width\);[^}]*width:\s*var\(--board-column-width\);[^}]*max-width:\s*var\(--board-column-width\);/s,
    );
    expect(styles).not.toMatch(/\.board-column\s*\{[^}]*flex:\s*1/s);
  });

  it("keeps mobile columns full width and collapsed columns as a narrow stripe", () => {
    expect(styles).toMatch(
      /\.board-column\s*\{[^}]*flex:\s*0 0 100%;[^}]*width:\s*100%;[^}]*max-width:\s*100%;/s,
    );
    expect(styles).toMatch(
      /\.board-column\.column-collapsed\s*\{[^}]*flex:\s*0 0 44px;[^}]*width:\s*44px;[^}]*max-width:\s*44px;/s,
    );
    expect(styles).toContain("writing-mode: vertical-rl;");
  });

  it("keeps collapsed sidebar controls equally sized and centered", () => {
    expect(styles).toMatch(
      /\.sidebar\.collapsed\s+\.sidebar-collapse,\s*\.sidebar\.collapsed\s+\.sidebar-search-trigger,\s*\.sidebar\.collapsed\s+\.sidebar-item\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px;[^}]*justify-content:\s*center;/s,
    );
    expect(styles).toMatch(
      /\.sidebar\.collapsed\s+\.sidebar-more-menu,\s*\.sidebar\.collapsed\s+\.sidebar-more-btn[\s\S]*?\{[^}]*display:\s*none;/s,
    );
    expect(styles).not.toMatch(
      /\.sidebar\.collapsed\s+\.sidebar-item-row\s*\{[^}]*flex-direction:\s*column;/s,
    );
    expect(styles).toMatch(
      /\.sidebar\.collapsed\s+\.sidebar-item-row\s*\{[^}]*justify-content:\s*center;/s,
    );
    expect(styles).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\.sidebar-item-row\s+\.sidebar-more-btn\s*\{[^}]*opacity:\s*0;/s,
    );
    expect(styles).toMatch(
      /\.sidebar-item-row:hover\s+\.sidebar-more-btn[\s\S]*?\{[^}]*opacity:\s*1;/s,
    );
  });

  it("hides board and sidebar scrollbars while keeping scrolling containers", () => {
    expect(styles).toMatch(
      /\.board-scroll,\s*\.sidebar,\s*\.summary-scope-list\s*\{[^}]*scrollbar-width:\s*none;[^}]*\}/s,
    );
    expect(styles).toMatch(
      /\.board-scroll::-webkit-scrollbar,\s*\.sidebar::-webkit-scrollbar,\s*\.summary-scope-list::-webkit-scrollbar\s*\{[^}]*display:\s*none;[^}]*\}/s,
    );
    expect(styles).toMatch(/\.board-scroll\s*\{[^}]*overflow-x:\s*auto;/s);
    expect(styles).toMatch(/\.sidebar\s*\{[^}]*overflow-y:\s*auto;/s);
  });

  it("removes obsolete standalone column manager styles", () => {
    expect(styles).not.toContain(".columns-manager");
    expect(styles).not.toContain(".summary-columns");
    expect(styles).not.toContain(".board-columns-trigger");
    expect(styles).toContain(".column-hidden-list");
  });

  it("does not style the removed duplicate add-task trigger below cards", () => {
    expect(styles).not.toContain("column-add-task-trigger");
  });

  it("keeps the card completion button compact with a separate hit area", () => {
    expect(styles).toMatch(
      /\.card-complete\s*\{[^}]*width:\s*26px;[^}]*height:\s*26px;[^}]*border-radius:\s*50%;/s,
    );
    expect(styles).toMatch(
      /@media \(max-width: 900px\)[\s\S]*\.card-complete\s*\{[^}]*width:\s*44px;/,
    );
    expect(styles).toMatch(
      /@media \(pointer: coarse\)\s*\{\s*\.card-complete\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/s,
    );
  });

  it("does not hide card metadata via css display none", () => {
    expect(styles).not.toContain(':root[data-card-code="off"]');
    expect(styles).not.toContain(':root[data-card-project="off"]');
    expect(styles).not.toContain(".card-top:not(:has(");
  });

  it("keeps icon buttons transparent until interaction", () => {
    expect(styles).toMatch(
      /\.icon-button\s*\{[^}]*border: 1px solid transparent;[^}]*background: transparent;/s,
    );
    expect(styles).toContain(".icon-button:focus-visible");
    expect(styles).toMatch(/\.card-complete\s*\{[^}]*border: 1px solid transparent;/s);
    expect(styles).toMatch(
      /\.tab-icon-btn:hover,\s*\.tab-icon-btn:focus-visible,\s*\.tab-icon-btn:active\s*\{[^}]*background:\s*rgba\(148, 163, 184, 0\.14\);[^}]*color:\s*var\(--text\);/s,
    );
    expect(styles).toMatch(
      /\.column-drag-handle\s*\{[^}]*border:\s*1px solid transparent;[^}]*background:\s*transparent;[^}]*transition:\s*background 120ms ease,/s,
    );
    expect(styles).toMatch(
      /\.column-drag-handle:active:not\(:disabled\)\s*\{[^}]*cursor:\s*grabbing;[^}]*border-color:\s*var\(--border\);[^}]*background:\s*rgba\(148, 163, 184, 0\.22\);/s,
    );
  });

  it("highlights theme selection by color and profile interaction smoothly", () => {
    expect(styles).toMatch(
      /\.theme-option\s*\{[^}]*background:\s*transparent;[^}]*transition:\s*background 120ms ease,\s*color 120ms ease;/s,
    );
    expect(styles).toMatch(/\.theme-option\.active\s*\{\s*color:\s*var\(--accent\);\s*\}/);
    expect(styles).toMatch(
      /\.theme-option:hover,\s*\.theme-option:focus-visible,\s*\.theme-option:active\s*\{[^}]*background:/s,
    );
    expect(styles).toMatch(
      /\.sidebar-profile-trigger\s*\{[^}]*transition:\s*background 120ms ease;/s,
    );
    expect(styles).toMatch(
      /\.sidebar-profile-trigger:hover,\s*\.sidebar-profile-trigger:active\s*\{[^}]*background:/s,
    );
  });
});

describe("dark theme, mobile typography, and motion regressions", () => {
  it("aligns dark body and surfaces with #232833/#353a45 while keeping light theme intact", () => {
    expect(styles).toMatch(
      /body\s*\{[^}]*linear-gradient\(145deg,\s*#232833,\s*#282e3b 55%,\s*#353a45\);/s,
    );
    expect(styles).toContain("--bg: #232833;");
    expect(styles).toContain("--bg-card: #353a45;");
    expect(styles).toContain("--accent: #7cb9ff;");
    expect(styles).toContain("--muted: #a9b5c7;");
    expect(styles).toMatch(/\.primary\s*\{[^}]*linear-gradient\(135deg,\s*#2563eb,\s*#1d4ed8\);/s);
    expect(styles).toMatch(
      /:root:not\(\[data-theme="light"\]\)\s+\.notification-badge\s*\{[^}]*background:\s*#dc2626;/s,
    );
    expect(styles).not.toContain(".app-shell.has-wallpaper .summary-compact-header");
    expect(styles).toMatch(/:root\[data-theme="light"\]\s*\{[^}]*--bg:\s*#eef4ff;/s);
    expect(styles).toMatch(
      /:root\[data-theme="light"\]\s+body\s*\{[^}]*linear-gradient\(145deg,\s*#eff6ff,\s*#e0ecff 55%,\s*#f8fafc\);/s,
    );
  });

  it("does not reserve a mobile workspace tabs row", () => {
    expect(styles).not.toContain("mobile-workspace-tab");
    expect(styles).not.toContain("has-mobile-workspace-tabs");
    expect(styles).toMatch(/\.app-shell\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\);/s);
  });

  it("enforces mobile typography scale for 360/390 viewports", () => {
    expect(styles).toMatch(
      /\.card-title\s*\{[^}]*font-size:\s*14px;\s*line-height:\s*19px;\s*font-weight:\s*400;/s,
    );
    expect(styles).toMatch(/\.filter-row\s*\{[^}]*font-size:\s*15px;\s*line-height:\s*20px;/s);
    expect(styles).toMatch(
      /\.mobile-topbar strong\s*\{[^}]*font-size:\s*15px;\s*line-height:\s*1\.45;\s*font-weight:\s*600;[^}]*color:\s*var\(--text-soft\);/s,
    );
    expect(styles).toMatch(
      /\.task-panel-header h2\s*\{[^}]*font-size:\s*16px;\s*line-height:\s*21px;\s*font-weight:\s*600;/s,
    );
    expect(styles).toMatch(
      /\.task-mobile-tabs button,\s*\.topbar \.tab\s*\{[^}]*font-size:\s*13px;\s*line-height:\s*18px;/s,
    );
    expect(styles).toMatch(
      /\.human-id,\s*\.chip,\s*\.badge,\s*\.count,\s*\.filter-reset-hint,\s*\.filter-row small,\s*\.column-empty\s*\{[^}]*font-size:\s*12px;\s*line-height:\s*16px;/s,
    );
  });

  it("uses 100-240ms transform/opacity motion and reduced motion", () => {
    expect(styles).toContain("@keyframes kanset-sheet-up");
    expect(styles).toContain("@keyframes kanset-panel-in");
    expect(styles).toContain("@keyframes kanset-modal-in");
    expect(styles).toContain("@keyframes kanset-pop-in");
    expect(styles).toContain("animation: kanset-sheet-up 220ms");
    expect(styles).toContain("animation: kanset-panel-in 220ms");
    expect(styles).toContain("animation: kanset-modal-in 200ms");
    expect(styles).toContain("animation: kanset-pop-in 140ms");
    expect(styles).toContain("transform 200ms cubic-bezier(0.22, 1, 0.36, 1)");
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation:\s*none !important;\s*transition:\s*none !important;\s*scroll-behavior:\s*auto !important;/s,
    );
    expect(styles).toMatch(/\.board-scroll\s*\{[^}]*overscroll-behavior-x:\s*auto;/s);
  });
});

describe("panel appearance, column colors toggle, and global wallpaper css", () => {
  it("defines solid, translucent, and transparent panel modes for dark and light themes", () => {
    expect(styles).toMatch(
      /:root\[data-theme="light"\]\[data-panel-appearance="translucent"\]\s*\{[^}]*--panel-bg:\s*rgba\(255, 255, 255, 0\.88\)/s,
    );
    expect(styles).toMatch(
      /:root\[data-panel-appearance="transparent"\]\s*\{[^}]*--panel-bg:\s*rgba\(15, 23, 42, 0\.74\)/s,
    );
    expect(styles).toMatch(
      /:root\[data-theme="light"\]\[data-panel-appearance="transparent"\]\s*\{[^}]*--panel-bg:\s*rgba\(255, 255, 255, 0\.8\)/s,
    );
    for (const mode of ["solid", "translucent", "transparent"] as const) {
      expect(styles).toContain(`:root[data-panel-appearance="${mode}"]`);
      expect(styles).toContain(`:root[data-theme="light"][data-panel-appearance="${mode}"]`);
    }
    expect(styles).toMatch(
      /\.sidebar\s*\{[^}]*background:\s*var\(--panel-bg\);[^}]*backdrop-filter:\s*var\(--panel-blur\);/s,
    );
    expect(styles).toMatch(
      /\.topbar\s*\{[^}]*background:\s*var\(--panel-bg\);[^}]*backdrop-filter:\s*var\(--panel-blur\);/s,
    );
    expect(styles).toMatch(
      /\.summary-compact-header\s*\{[^}]*background:\s*var\(--panel-bg\);[^}]*backdrop-filter:\s*var\(--panel-blur\);/s,
    );
    expect(styles).toMatch(
      /\.mobile-topbar\s*\{[^}]*background:\s*var\(--panel-bg\);[^}]*backdrop-filter:\s*var\(--panel-blur\);/s,
    );
    expect(styles).toContain(':root[data-panel-appearance="translucent"] .sidebar');
    expect(styles).toContain(':root[data-panel-appearance="transparent"] .sidebar');
    expect(styles).toContain(
      ':root[data-theme="light"][data-panel-appearance="translucent"] .sidebar',
    );
    expect(styles).toContain(
      ':root[data-theme="light"][data-panel-appearance="transparent"] .sidebar',
    );
    expect(styles).toContain("--muted: #cbd5e1;");
    expect(styles).toContain("--muted: #475569;");
  });

  it("hides column color badges when column colors are disabled", () => {
    expect(styles).toMatch(
      /:root\[data-column-colors="off"\]\s+\.column-color\s*\{\s*display:\s*none;\s*\}/s,
    );
  });

  it("removes legacy wallpaper scope styling and supports embedded global wallpaper panel", () => {
    expect(styles).not.toContain("wallpaper-scope");
    expect(styles).toContain(".wallpaper-panel-embedded");
  });

  it("merges desktop page headers into the top-left chrome without touching mobile headers", () => {
    const desktop = styles.slice(styles.lastIndexOf("@media (min-width: 901px)"));
    expect(desktop).toMatch(
      /\.app-main \.project-workspace > \.topbar,\s*\.app-main \.project-workspace > \.summary-compact-header,\s*\.app-main \.my-tasks-view > \.topbar\s*\{[^}]*margin-top:\s*calc\(-20px - env\(safe-area-inset-top\)\);[^}]*margin-right:\s*calc\(-1 \* \(max\(0px, 24px - \(100vw - 100cqw\)\) \+ env\(safe-area-inset-right\)\)\);[^}]*margin-left:\s*-24px;[^}]*padding:\s*calc\(6px \+ env\(safe-area-inset-top\)\) calc\(24px \+ env\(safe-area-inset-right\)\) 6px 24px;[^}]*padding-right:\s*calc\(max\(0px, 24px - \(100vw - 100cqw\)\) \+ env\(safe-area-inset-right\)\);[^}]*min-height:\s*44px;[^}]*border-top:\s*0;[^}]*border-left:\s*0;[^}]*border-radius:\s*0;[^}]*background:\s*var\(--panel-bg\);[^}]*backdrop-filter:\s*var\(--panel-blur\);/s,
    );
    expect(desktop).not.toContain(":not(:has(> .banner))");
    expect(desktop).not.toContain(".summary-compact-header:first-child");
    expect(styles).not.toContain(".app-shell.has-wallpaper .summary-compact-header");
    expect(styles).toMatch(
      /\.project-workspace > \.banner,\s*\.my-tasks-view > \.banner\s*\{[^}]*margin-bottom:\s*0;/s,
    );
    expect(desktop).toMatch(/\.topbar \.breadcrumb\s*\{[^}]*margin:\s*0;/s);
    expect(desktop).toMatch(
      /\.topbar \.project-title\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*gap:\s*4px;/s,
    );
    expect(desktop).toMatch(
      /\.topbar \.project-title-name\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s,
    );
    expect(desktop).toMatch(/\.topbar \.project-title \.archived\s*\{[^}]*flex-shrink:\s*0;/s);
    expect(styles).toMatch(
      /@media \(max-width: 900px\)\s*\{[\s\S]*?\.sidebar\s*\{[^}]*padding-top:\s*calc\(18px \+ env\(safe-area-inset-top\)\);[^}]*\}\s*\.app-main\s*\{[^}]*padding-top:\s*14px;/s,
    );
    expect(styles).toMatch(
      /@media \(max-width: 900px\)\s*\{\s*\.summary-compact-header\s*\{[^}]*min-height:\s*0;/s,
    );
  });

  it("defines independent light/dark surface tokens for cards and columns", () => {
    const normalized = styles.replace(/\s+/g, " ");
    expect(normalized).toContain('.task-card[data-card-surface="light"]');
    expect(normalized).toContain('.task-card[data-card-surface="dark"]');
    expect(normalized).toContain(
      ':root:not([data-theme="light"]) .task-card[data-card-surface] .task-card:not([data-card-surface])',
    );
    expect(normalized).toContain(
      ':root[data-theme="light"] .task-card[data-card-surface] .task-card:not([data-card-surface])',
    );
    expect(normalized).toContain(
      '.task-card[data-card-surface="light"] > .card-meta > .chip.priority-high',
    );
    expect(normalized).toContain('.board-column[data-column-surface="light"]');
    expect(normalized).toContain('.board-column[data-column-surface="dark"]');
    expect(normalized).toContain('.board-column[data-column-surface="light"] > .column-header');
    expect(normalized).toContain(
      '.board-column[data-column-surface="light"] > .column-cards > .column-empty',
    );
    expect(normalized).toContain(
      '.board-column[data-column-surface="light"] > .collapsed-column-toggle',
    );
    expect(normalized).toContain('.column-color-swatch[data-surface-swatch="light"]');
    expect(normalized).toContain('.column-color[data-surface-dot="dark"]');
  });
});
