import { describe, expect, it } from "vitest";
import {
  applyAppearance,
  applyColumnColorsEnabled,
  applyPanelAppearance,
  COLUMN_COLORS_STORAGE_KEY,
  DEFAULT_PANEL_APPEARANCE,
  isPanelAppearance,
  PANEL_APPEARANCE_STORAGE_KEY,
  PANEL_APPEARANCES,
  readColumnColorsEnabled,
  readPanelAppearance,
  writeColumnColorsEnabled,
  writePanelAppearance,
  type AppearanceDocument,
  type AppearanceStorage,
} from "./appearance";

const makeStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  const storage: AppearanceStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values };
};

const makeDocument = (): AppearanceDocument => ({
  documentElement: { dataset: {} },
});

describe("appearance helpers", () => {
  it("validates panel appearance modes", () => {
    expect(PANEL_APPEARANCES).toEqual(["solid", "translucent", "transparent"]);
    expect(DEFAULT_PANEL_APPEARANCE).toBe("translucent");
    expect(isPanelAppearance("solid")).toBe(true);
    expect(isPanelAppearance("translucent")).toBe(true);
    expect(isPanelAppearance("transparent")).toBe(true);
    expect(isPanelAppearance("glass")).toBe(false);
    expect(isPanelAppearance(null)).toBe(false);
  });

  it("reads and writes panel appearance with translucent fallback", () => {
    expect(readPanelAppearance(makeStorage().storage)).toBe("translucent");
    expect(
      readPanelAppearance(makeStorage({ [PANEL_APPEARANCE_STORAGE_KEY]: "solid" }).storage),
    ).toBe("solid");
    expect(
      readPanelAppearance(makeStorage({ [PANEL_APPEARANCE_STORAGE_KEY]: "transparent" }).storage),
    ).toBe("transparent");
    expect(
      readPanelAppearance(makeStorage({ [PANEL_APPEARANCE_STORAGE_KEY]: "invalid" }).storage),
    ).toBe("translucent");
    expect(readPanelAppearance(null)).toBe("translucent");

    const { storage, values } = makeStorage();
    writePanelAppearance("transparent", storage);
    expect(values.get(PANEL_APPEARANCE_STORAGE_KEY)).toBe("transparent");
    expect(readPanelAppearance(storage)).toBe("transparent");

    const broken: AppearanceStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readPanelAppearance(broken)).toBe("translucent");
    expect(() => writePanelAppearance("solid", broken)).not.toThrow();
  });

  it("reads and writes column color toggle with true fallback", () => {
    expect(readColumnColorsEnabled(makeStorage().storage)).toBe(true);
    expect(
      readColumnColorsEnabled(makeStorage({ [COLUMN_COLORS_STORAGE_KEY]: "false" }).storage),
    ).toBe(false);
    expect(readColumnColorsEnabled(makeStorage({ [COLUMN_COLORS_STORAGE_KEY]: "0" }).storage)).toBe(
      false,
    );
    expect(
      readColumnColorsEnabled(makeStorage({ [COLUMN_COLORS_STORAGE_KEY]: "true" }).storage),
    ).toBe(true);
    expect(
      readColumnColorsEnabled(makeStorage({ [COLUMN_COLORS_STORAGE_KEY]: "bogus" }).storage),
    ).toBe(true);
    expect(readColumnColorsEnabled(null)).toBe(true);

    const { storage, values } = makeStorage();
    writeColumnColorsEnabled(false, storage);
    expect(values.get(COLUMN_COLORS_STORAGE_KEY)).toBe("false");
    expect(readColumnColorsEnabled(storage)).toBe(false);
    writeColumnColorsEnabled(true, storage);
    expect(values.get(COLUMN_COLORS_STORAGE_KEY)).toBe("true");
    expect(readColumnColorsEnabled(storage)).toBe(true);

    const broken: AppearanceStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readColumnColorsEnabled(broken)).toBe(true);
    expect(() => writeColumnColorsEnabled(false, broken)).not.toThrow();
  });

  it("applies dataset attributes to documentElement", () => {
    const doc = makeDocument();
    applyPanelAppearance("solid", doc);
    expect(doc.documentElement.dataset.panelAppearance).toBe("solid");
    applyColumnColorsEnabled(false, doc);
    expect(doc.documentElement.dataset.columnColors).toBe("off");

    applyAppearance({ panelAppearance: "transparent", columnColorsEnabled: true }, doc);
    expect(doc.documentElement.dataset.panelAppearance).toBe("transparent");
    expect(doc.documentElement.dataset.columnColors).toBe("on");
    expect(() =>
      applyAppearance({ panelAppearance: "solid", columnColorsEnabled: false }, null),
    ).not.toThrow();
  });
});
