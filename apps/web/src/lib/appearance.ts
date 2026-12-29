export type PanelAppearance = "solid" | "translucent" | "transparent";

export const PANEL_APPEARANCES: readonly PanelAppearance[] = [
  "solid",
  "translucent",
  "transparent",
];
export const DEFAULT_PANEL_APPEARANCE: PanelAppearance = "translucent";
export const PANEL_APPEARANCE_STORAGE_KEY = "kanset.panelAppearance";
export const COLUMN_COLORS_STORAGE_KEY = "kanset.columnColors";
export const CARD_CODE_STORAGE_KEY = "kanset.cardCode";
export const CARD_PROJECT_STORAGE_KEY = "kanset.cardProject";

export const readCardVisibility = (key: string, storage?: AppearanceStorage | null): boolean => {
  try {
    const value = (storage ?? getBrowserStorage())?.getItem(key);
    return value !== "false" && value !== "0";
  } catch {
    return true;
  }
};

export const writeCardVisibility = (
  key: string,
  enabled: boolean,
  storage?: AppearanceStorage | null,
): void => {
  try {
    (storage ?? getBrowserStorage())?.setItem(key, String(enabled));
  } catch {
    // storage may be unavailable
  }
};

export interface AppearanceState {
  readonly panelAppearance: PanelAppearance;
  readonly columnColorsEnabled: boolean;
  readonly cardCodeVisible: boolean;
  readonly cardProjectVisible: boolean;
}

export interface AppearanceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AppearanceDocument {
  readonly documentElement: {
    readonly dataset: Record<string, string | undefined>;
  };
}

const getBrowserStorage = (): AppearanceStorage | null => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const getAppearanceDocument = (): AppearanceDocument | null => {
  if (typeof document === "undefined") {
    return null;
  }
  return document as unknown as AppearanceDocument;
};

export const isPanelAppearance = (value: unknown): value is PanelAppearance =>
  value === "solid" || value === "translucent" || value === "transparent";

export const readPanelAppearance = (storage?: AppearanceStorage | null): PanelAppearance => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return DEFAULT_PANEL_APPEARANCE;
  }
  try {
    const stored = target.getItem(PANEL_APPEARANCE_STORAGE_KEY);
    return isPanelAppearance(stored) ? stored : DEFAULT_PANEL_APPEARANCE;
  } catch {
    return DEFAULT_PANEL_APPEARANCE;
  }
};

export const writePanelAppearance = (
  mode: PanelAppearance,
  storage?: AppearanceStorage | null,
): void => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return;
  }
  try {
    target.setItem(PANEL_APPEARANCE_STORAGE_KEY, mode);
  } catch {
    // storage may be unavailable
  }
};

export const readColumnColorsEnabled = (storage?: AppearanceStorage | null): boolean => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return true;
  }
  try {
    const stored = target.getItem(COLUMN_COLORS_STORAGE_KEY);
    if (stored === "false" || stored === "0") {
      return false;
    }
    return true;
  } catch {
    return true;
  }
};

export const writeColumnColorsEnabled = (
  enabled: boolean,
  storage?: AppearanceStorage | null,
): void => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return;
  }
  try {
    target.setItem(COLUMN_COLORS_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // storage may be unavailable
  }
};

export const applyPanelAppearance = (
  mode: PanelAppearance,
  doc: AppearanceDocument | null = getAppearanceDocument(),
): void => {
  if (!doc) {
    return;
  }
  doc.documentElement.dataset.panelAppearance = mode;
};

export const applyColumnColorsEnabled = (
  enabled: boolean,
  doc: AppearanceDocument | null = getAppearanceDocument(),
): void => {
  if (!doc) {
    return;
  }
  doc.documentElement.dataset.columnColors = enabled ? "on" : "off";
};

export const applyAppearance = (
  state: AppearanceState,
  doc: AppearanceDocument | null = getAppearanceDocument(),
): void => {
  applyPanelAppearance(state.panelAppearance, doc);
  applyColumnColorsEnabled(state.columnColorsEnabled, doc);
  if (doc) {
    doc.documentElement.dataset.cardCode = state.cardCodeVisible ? "on" : "off";
    doc.documentElement.dataset.cardProject = state.cardProjectVisible ? "on" : "off";
  }
};

export const initAppearance = (): AppearanceState => {
  const state: AppearanceState = {
    panelAppearance: readPanelAppearance(),
    columnColorsEnabled: readColumnColorsEnabled(),
    cardCodeVisible: readCardVisibility(CARD_CODE_STORAGE_KEY),
    cardProjectVisible: readCardVisibility(CARD_PROJECT_STORAGE_KEY),
  };
  applyAppearance(state);
  return state;
};
