export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "kanset.theme";
export const THEME_PREFERENCES: readonly ThemePreference[] = ["light", "dark", "system"];
export const THEME_COLORS: Record<ResolvedTheme, string> = {
  light: "#eef4ff",
  dark: "#0f172a",
};

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SystemThemeQuery {
  readonly matches: boolean;
  addEventListener?(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener?(type: "change", listener: (event: { matches: boolean }) => void): void;
  addListener?(listener: (event: { matches: boolean }) => void): void;
  removeListener?(listener: (event: { matches: boolean }) => void): void;
}

export interface ThemeDocument {
  readonly documentElement: {
    readonly dataset: Record<string, string | undefined>;
  };
  querySelector(selector: string): { setAttribute(name: string, value: string): void } | null;
}

const getBrowserStorage = (): ThemeStorage | null => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const getThemeDocument = (): ThemeDocument | null => {
  if (typeof document === "undefined") {
    return null;
  }
  return document as unknown as ThemeDocument;
};

export const isThemePreference = (value: unknown): value is ThemePreference =>
  value === "light" || value === "dark" || value === "system";

export const readThemePreference = (storage?: ThemeStorage | null): ThemePreference => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return "system";
  }
  try {
    const stored = target.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : "system";
  } catch {
    return "system";
  }
};

export const writeThemePreference = (
  preference: ThemePreference,
  storage?: ThemeStorage | null,
): void => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return;
  }
  try {
    target.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // storage may be unavailable
  }
};

export const resolveTheme = (preference: ThemePreference, prefersDark: boolean): ResolvedTheme => {
  if (preference === "system") {
    return prefersDark ? "dark" : "light";
  }
  return preference;
};

export const getSystemThemeQuery = (): SystemThemeQuery | null => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  try {
    return window.matchMedia("(prefers-color-scheme: dark)") as unknown as SystemThemeQuery;
  } catch {
    return null;
  }
};

export const systemPrefersDark = (
  query: SystemThemeQuery | null = getSystemThemeQuery(),
): boolean => query?.matches === true;

export const subscribeSystemTheme = (
  listener: (prefersDark: boolean) => void,
  query: SystemThemeQuery | null = getSystemThemeQuery(),
): (() => void) => {
  if (!query) {
    return () => {};
  }
  const handler = (event: { matches: boolean }) => listener(event.matches);
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", handler);
    return () => query.removeEventListener?.("change", handler);
  }
  if (typeof query.addListener === "function") {
    query.addListener(handler);
    return () => query.removeListener?.(handler);
  }
  return () => {};
};

export const applyTheme = (
  theme: ResolvedTheme,
  doc: ThemeDocument | null = getThemeDocument(),
): void => {
  if (!doc) {
    return;
  }
  doc.documentElement.dataset.theme = theme;
  const meta = doc.querySelector('meta[name="theme-color"]');
  meta?.setAttribute("content", THEME_COLORS[theme]);
};

export const initTheme = (): ThemePreference => {
  const preference = readThemePreference();
  applyTheme(resolveTheme(preference, systemPrefersDark()));
  return preference;
};
