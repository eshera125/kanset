import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

describe("board layout css regressions", () => {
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
  });
});
