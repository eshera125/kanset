import { describe, expect, it } from "vitest";
import {
  applyAppearance,
  applyColumnColorsEnabled,
  applyPanelAppearance,
  CARD_CODE_STORAGE_KEY,
  CARD_PROJECT_STORAGE_KEY,
  COLUMN_COLORS_STORAGE_KEY,
  DEFAULT_CARD_COLOR_STORAGE_KEY,
  DEFAULT_COLUMN_COLOR_STORAGE_KEY,
  DEFAULT_PANEL_APPEARANCE,
  SURFACE_DARK_TOKEN,
  SURFACE_LIGHT_TOKEN,
  isDefaultColorToken,
  isHexColorToken,
  isPanelAppearance,
  isSurfaceToneToken,
  PANEL_APPEARANCE_STORAGE_KEY,
  PANEL_APPEARANCES,
  readCardVisibility,
  readColumnColorsEnabled,
  readDefaultCardColor,
  readDefaultColumnColor,
  readPanelAppearance,
  resolveSurfaceAppearance,
  resolveSurfaceTone,
  resolveTaskColor,
  writeCardVisibility,
  writeColumnColorsEnabled,
  writeDefaultCardColor,
  writeDefaultColumnColor,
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
    removeItem: (key) => {
      values.delete(key);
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

  it("reads, validates, persists, resolves, and applies default card and column colors", () => {
    expect(isHexColorToken("#3e63dd")).toBe(true);
    expect(isHexColorToken("#fff")).toBe(true);
    expect(isHexColorToken("#ffff")).toBe(true);
    expect(isHexColorToken("#ffffffff")).toBe(true);
    expect(isHexColorToken("#fffff")).toBe(false);
    expect(isHexColorToken("#fffffff")).toBe(false);
    expect(isHexColorToken("red")).toBe(false);
    expect(isHexColorToken("#3e63dd; background: red")).toBe(false);

    const { storage, values } = makeStorage();
    expect(readDefaultCardColor(storage)).toBeNull();
    expect(readDefaultColumnColor(storage)).toBeNull();

    writeDefaultCardColor("#30a46c", storage);
    writeDefaultColumnColor("#3e63dd", storage);
    expect(values.get(DEFAULT_CARD_COLOR_STORAGE_KEY)).toBe("#30a46c");
    expect(values.get(DEFAULT_COLUMN_COLOR_STORAGE_KEY)).toBe("#3e63dd");
    expect(readDefaultCardColor(storage)).toBe("#30a46c");
    expect(readDefaultColumnColor(storage)).toBe("#3e63dd");

    writeDefaultCardColor("invalid", storage);
    expect(values.has(DEFAULT_CARD_COLOR_STORAGE_KEY)).toBe(false);
    writeDefaultColumnColor(null, storage);
    expect(values.has(DEFAULT_COLUMN_COLOR_STORAGE_KEY)).toBe(false);

    expect(resolveTaskColor("#e5484d", "#30a46c")).toBe("#e5484d");
    expect(resolveTaskColor(null, "#30a46c")).toBe("#30a46c");
    expect(resolveTaskColor(null, null)).toBeNull();
    expect(resolveTaskColor("not-a-color", "#30a46c")).toBe("#30a46c");

    const styleMap = new Map<string, string>();
    const doc: AppearanceDocument = {
      documentElement: {
        dataset: {},
        style: {
          setProperty: (name, value) => {
            styleMap.set(name, value);
          },
          removeProperty: (name) => {
            styleMap.delete(name);
          },
        },
      },
    };
    applyAppearance(
      {
        panelAppearance: "solid",
        columnColorsEnabled: true,
        cardCodeVisible: true,
        cardProjectVisible: true,
        defaultCardColor: "#30a46c",
        defaultColumnColor: "#3e63dd",
      },
      doc,
    );
    expect(doc.documentElement.dataset.defaultCardColor).toBe("#30a46c");
    expect(doc.documentElement.dataset.defaultColumnColor).toBe("#3e63dd");
    expect(styleMap.get("--default-card-color")).toBe("#30a46c");
    expect(styleMap.get("--default-column-color")).toBe("#3e63dd");

    applyAppearance(
      {
        panelAppearance: "solid",
        columnColorsEnabled: true,
        cardCodeVisible: true,
        cardProjectVisible: true,
        defaultCardColor: null,
        defaultColumnColor: null,
      },
      doc,
    );
    expect(doc.documentElement.dataset.defaultCardColor).toBeUndefined();
    expect(doc.documentElement.dataset.defaultColumnColor).toBeUndefined();
    expect(styleMap.has("--default-card-color")).toBe(false);
    expect(styleMap.has("--default-column-color")).toBe(false);
  });

  it("handles surface tone tokens without css color leakage", () => {
    expect(isSurfaceToneToken(SURFACE_LIGHT_TOKEN)).toBe(true);
    expect(isSurfaceToneToken(SURFACE_DARK_TOKEN)).toBe(true);
    expect(isSurfaceToneToken("  surface-light  ")).toBe(true);
    expect(isSurfaceToneToken("light")).toBe(false);
    expect(isDefaultColorToken(SURFACE_LIGHT_TOKEN)).toBe(true);
    expect(isDefaultColorToken("#3e63dd")).toBe(true);
    expect(isDefaultColorToken("red")).toBe(false);
    expect(resolveSurfaceTone(SURFACE_LIGHT_TOKEN)).toBe("light");
    expect(resolveSurfaceTone(SURFACE_DARK_TOKEN)).toBe("dark");
    expect(resolveSurfaceTone("#3e63dd")).toBeNull();

    const { storage, values } = makeStorage();
    writeDefaultCardColor(SURFACE_LIGHT_TOKEN, storage);
    writeDefaultColumnColor(SURFACE_DARK_TOKEN, storage);
    expect(values.get(DEFAULT_CARD_COLOR_STORAGE_KEY)).toBe(SURFACE_LIGHT_TOKEN);
    expect(values.get(DEFAULT_COLUMN_COLOR_STORAGE_KEY)).toBe(SURFACE_DARK_TOKEN);
    expect(readDefaultCardColor(storage)).toBe(SURFACE_LIGHT_TOKEN);
    expect(readDefaultColumnColor(storage)).toBe(SURFACE_DARK_TOKEN);

    expect(resolveTaskColor(null, SURFACE_LIGHT_TOKEN)).toBe(SURFACE_LIGHT_TOKEN);
    expect(resolveTaskColor("  surface-light  ", null)).toBe(SURFACE_LIGHT_TOKEN);
    expect(resolveTaskColor("   ", "  surface-dark  ")).toBe(SURFACE_DARK_TOKEN);
    expect(resolveTaskColor(SURFACE_DARK_TOKEN, SURFACE_LIGHT_TOKEN)).toBe(SURFACE_DARK_TOKEN);
    expect(resolveTaskColor("#30a46c", SURFACE_LIGHT_TOKEN)).toBe("#30a46c");
    expect(resolveTaskColor("invalid", SURFACE_DARK_TOKEN)).toBe(SURFACE_DARK_TOKEN);

    expect(resolveSurfaceAppearance(null, SURFACE_LIGHT_TOKEN)).toEqual({
      surface: "light",
      tint: null,
    });
    expect(resolveSurfaceAppearance(SURFACE_DARK_TOKEN, SURFACE_LIGHT_TOKEN)).toEqual({
      surface: "dark",
      tint: null,
    });
    expect(resolveSurfaceAppearance(SURFACE_DARK_TOKEN, "#f76b15")).toEqual({
      surface: "dark",
      tint: null,
    });
    expect(resolveSurfaceAppearance("#30a46c", SURFACE_LIGHT_TOKEN)).toEqual({
      surface: "light",
      tint: "#30a46c",
    });
    expect(resolveSurfaceAppearance("#30a46c", "#f76b15")).toEqual({
      surface: null,
      tint: "#30a46c",
    });

    const styleMap = new Map<string, string>();
    const doc: AppearanceDocument = {
      documentElement: {
        dataset: {},
        style: {
          setProperty: (name, value) => {
            styleMap.set(name, value);
          },
          removeProperty: (name) => {
            styleMap.delete(name);
          },
        },
      },
    };
    applyAppearance(
      {
        panelAppearance: "solid",
        columnColorsEnabled: true,
        cardCodeVisible: true,
        cardProjectVisible: true,
        defaultCardColor: SURFACE_LIGHT_TOKEN,
        defaultColumnColor: SURFACE_DARK_TOKEN,
      },
      doc,
    );
    expect(doc.documentElement.dataset.defaultCardColor).toBe(SURFACE_LIGHT_TOKEN);
    expect(doc.documentElement.dataset.defaultCardSurface).toBe("light");
    expect(doc.documentElement.dataset.defaultColumnColor).toBe(SURFACE_DARK_TOKEN);
    expect(doc.documentElement.dataset.defaultColumnSurface).toBe("dark");
    expect(styleMap.has("--default-card-color")).toBe(false);
    expect(styleMap.has("--default-column-color")).toBe(false);
  });

  it("persists card visibility with a visible fallback", () => {
    const { storage } = makeStorage();
    for (const key of [CARD_CODE_STORAGE_KEY, CARD_PROJECT_STORAGE_KEY]) {
      expect(readCardVisibility(key, storage)).toBe(true);
      writeCardVisibility(key, false, storage);
      expect(readCardVisibility(key, storage)).toBe(false);
      writeCardVisibility(key, true, storage);
      expect(readCardVisibility(key, storage)).toBe(true);
    }
    const broken: AppearanceStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readCardVisibility(CARD_CODE_STORAGE_KEY, broken)).toBe(true);
    expect(() => writeCardVisibility(CARD_CODE_STORAGE_KEY, false, broken)).not.toThrow();
  });

  it("applies dataset attributes to documentElement", () => {
    const doc = makeDocument();
    applyPanelAppearance("solid", doc);
    expect(doc.documentElement.dataset.panelAppearance).toBe("solid");
    applyColumnColorsEnabled(false, doc);
    expect(doc.documentElement.dataset.columnColors).toBe("off");

    applyAppearance(
      {
        panelAppearance: "transparent",
        columnColorsEnabled: true,
        cardCodeVisible: false,
        cardProjectVisible: false,
      },
      doc,
    );
    expect(doc.documentElement.dataset.panelAppearance).toBe("transparent");
    expect(doc.documentElement.dataset.columnColors).toBe("on");
    expect(doc.documentElement.dataset.cardCode).toBe("off");
    expect(doc.documentElement.dataset.cardProject).toBe("off");
    expect(() =>
      applyAppearance(
        {
          panelAppearance: "solid",
          columnColorsEnabled: false,
          cardCodeVisible: true,
          cardProjectVisible: true,
        },
        null,
      ),
    ).not.toThrow();
  });
});
