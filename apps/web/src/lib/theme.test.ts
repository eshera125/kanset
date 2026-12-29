import { describe, expect, it } from "vitest";
import {
  applyTheme,
  readThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  systemPrefersDark,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  writeThemePreference,
  type SystemThemeQuery,
  type ThemeDocument,
  type ThemeStorage,
} from "./theme";

const makeStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  const storage: ThemeStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values };
};

const makeDocument = () => {
  const attributes: Record<string, string> = {};
  const doc: ThemeDocument = {
    documentElement: { dataset: {} },
    querySelector: (selector) =>
      selector === 'meta[name="theme-color"]'
        ? {
            setAttribute: (name, value) => {
              attributes[name] = value;
            },
          }
        : null,
  };
  return { doc, attributes };
};

describe("theme helpers", () => {
  it("reads preference from storage with system fallback", () => {
    expect(readThemePreference(makeStorage().storage)).toBe("system");
    expect(readThemePreference(makeStorage({ [THEME_STORAGE_KEY]: "dark" }).storage)).toBe("dark");
    expect(readThemePreference(makeStorage({ [THEME_STORAGE_KEY]: "light" }).storage)).toBe(
      "light",
    );
    expect(readThemePreference(makeStorage({ [THEME_STORAGE_KEY]: "system" }).storage)).toBe(
      "system",
    );
    expect(readThemePreference(makeStorage({ [THEME_STORAGE_KEY]: "sepia" }).storage)).toBe(
      "system",
    );
    expect(readThemePreference(null)).toBe("system");
  });

  it("persists preference and tolerates failing storage", () => {
    const { storage, values } = makeStorage();
    writeThemePreference("dark", storage);
    expect(values.get(THEME_STORAGE_KEY)).toBe("dark");
    writeThemePreference("light", storage);
    expect(readThemePreference(storage)).toBe("light");

    const broken: ThemeStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readThemePreference(broken)).toBe("system");
    expect(() => writeThemePreference("dark", broken)).not.toThrow();
  });

  it("resolves explicit and system themes", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("tracks system media query and subscriptions", () => {
    const listeners = new Set<(event: { matches: boolean }) => void>();
    let matches = false;
    const query: SystemThemeQuery = {
      get matches() {
        return matches;
      },
      addEventListener: (_type, listener) => {
        listeners.add(listener);
      },
      removeEventListener: (_type, listener) => {
        listeners.delete(listener);
      },
    };
    expect(systemPrefersDark(query)).toBe(false);
    const seen: boolean[] = [];
    const unsubscribe = subscribeSystemTheme((prefersDark) => seen.push(prefersDark), query);
    matches = true;
    listeners.forEach((listener) => listener({ matches: true }));
    matches = false;
    listeners.forEach((listener) => listener({ matches: false }));
    expect(seen).toEqual([true, false]);
    unsubscribe();
    expect(listeners.size).toBe(0);
    expect(systemPrefersDark(null)).toBe(false);
    expect(subscribeSystemTheme(() => undefined, null)()).toBeUndefined();
  });

  it("applies data-theme and meta theme-color", () => {
    expect(THEME_COLORS.light).toBe("#eef4ff");
    expect(THEME_COLORS.dark).toBe("#232833");
    const { doc, attributes } = makeDocument();
    applyTheme("light", doc);
    expect(doc.documentElement.dataset.theme).toBe("light");
    expect(attributes.content).toBe(THEME_COLORS.light);

    applyTheme("dark", doc);
    expect(doc.documentElement.dataset.theme).toBe("dark");
    expect(attributes.content).toBe(THEME_COLORS.dark);
    expect(() => applyTheme("dark", null)).not.toThrow();
  });
});
