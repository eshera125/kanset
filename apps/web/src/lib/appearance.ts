export type PanelAppearance = "solid" | "translucent" | "transparent";

export const PANEL_APPEARANCES: readonly PanelAppearance[] = [
  "solid",
  "translucent",
  "transparent",
];
export const DEFAULT_PANEL_APPEARANCE: PanelAppearance = "translucent";
export const PANEL_APPEARANCE_STORAGE_KEY = "kanset.panelAppearance";
export const COLUMN_COLORS_STORAGE_KEY = "kanset.columnColors";
export const DEFAULT_CARD_COLOR_STORAGE_KEY = "kanset.defaultCardColor";
export const DEFAULT_COLUMN_COLOR_STORAGE_KEY = "kanset.defaultColumnColor";
export const CARD_CODE_STORAGE_KEY = "kanset.cardCode";
export const CARD_PROJECT_STORAGE_KEY = "kanset.cardProject";

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export const isHexColorToken = (value: unknown): value is string =>
  typeof value === "string" && HEX_COLOR_PATTERN.test(value.trim());

export const isCssColor = (value: unknown): value is string => {
  if (typeof value !== "string" || !value.trim()) return false;
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(value.trim())) return false;
  if (/\bvar\s*\(/i.test(value)) return false;
  return typeof CSS === "undefined" || typeof CSS.supports !== "function"
    ? isHexColorToken(value)
    : CSS.supports("color", value.trim());
};

export const readDefaultColor = (
  key: string,
  storage?: AppearanceStorage | null,
): string | null => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return null;
  }
  try {
    const stored = target.getItem(key);
    if (!stored) {
      return null;
    }
    const trimmed = stored.trim();
    return isHexColorToken(trimmed) ? trimmed : null;
  } catch {
    return null;
  }
};

export const writeDefaultColor = (
  key: string,
  color: string | null,
  storage?: AppearanceStorage | null,
): void => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return;
  }
  try {
    const trimmed = typeof color === "string" ? color.trim() : "";
    if (trimmed && isHexColorToken(trimmed)) {
      target.setItem(key, trimmed);
    } else if (target.removeItem) {
      target.removeItem(key);
    } else {
      target.setItem(key, "");
    }
  } catch {
    // storage may be unavailable
  }
};

export const readDefaultCardColor = (storage?: AppearanceStorage | null): string | null =>
  readDefaultColor(DEFAULT_CARD_COLOR_STORAGE_KEY, storage);

export const writeDefaultCardColor = (
  color: string | null,
  storage?: AppearanceStorage | null,
): void => writeDefaultColor(DEFAULT_CARD_COLOR_STORAGE_KEY, color, storage);

export const readDefaultColumnColor = (storage?: AppearanceStorage | null): string | null =>
  readDefaultColor(DEFAULT_COLUMN_COLOR_STORAGE_KEY, storage);

export const writeDefaultColumnColor = (
  color: string | null,
  storage?: AppearanceStorage | null,
): void => writeDefaultColor(DEFAULT_COLUMN_COLOR_STORAGE_KEY, color, storage);

export const resolveTaskColor = (
  taskColor: string | null | undefined,
  defaultColor: string | null | undefined,
): string | null =>
  isCssColor(taskColor) ? taskColor.trim() : isCssColor(defaultColor) ? defaultColor.trim() : null;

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
  readonly defaultCardColor?: string | null;
  readonly defaultColumnColor?: string | null;
}

export interface AppearanceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface AppearanceDocument {
  readonly documentElement: {
    readonly dataset: Record<string, string | undefined>;
    readonly style?: {
      setProperty(name: string, value: string): void;
      removeProperty(name: string): void;
    };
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

export const applyDefaultCardColor = (
  color: string | null | undefined,
  doc: AppearanceDocument | null = getAppearanceDocument(),
): void => {
  if (!doc) {
    return;
  }
  const value = typeof color === "string" && isHexColorToken(color) ? color.trim() : null;
  if (value) {
    doc.documentElement.dataset.defaultCardColor = value;
    doc.documentElement.style?.setProperty("--default-card-color", value);
  } else {
    delete doc.documentElement.dataset.defaultCardColor;
    doc.documentElement.style?.removeProperty("--default-card-color");
  }
};

export const applyDefaultColumnColor = (
  color: string | null | undefined,
  doc: AppearanceDocument | null = getAppearanceDocument(),
): void => {
  if (!doc) {
    return;
  }
  const value = typeof color === "string" && isHexColorToken(color) ? color.trim() : null;
  if (value) {
    doc.documentElement.dataset.defaultColumnColor = value;
    doc.documentElement.style?.setProperty("--default-column-color", value);
  } else {
    delete doc.documentElement.dataset.defaultColumnColor;
    doc.documentElement.style?.removeProperty("--default-column-color");
  }
};

export const applyAppearance = (
  state: AppearanceState,
  doc: AppearanceDocument | null = getAppearanceDocument(),
): void => {
  applyPanelAppearance(state.panelAppearance, doc);
  applyColumnColorsEnabled(state.columnColorsEnabled, doc);
  applyDefaultCardColor(state.defaultCardColor, doc);
  applyDefaultColumnColor(state.defaultColumnColor, doc);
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
    defaultCardColor: readDefaultCardColor(),
    defaultColumnColor: readDefaultColumnColor(),
  };
  applyAppearance(state);
  return state;
};
