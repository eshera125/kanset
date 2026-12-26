import { describe, expect, it } from "vitest";
import {
  findWallpaper,
  normalizeWallpaperId,
  readWallpaperHidden,
  WALLPAPERS,
  wallpaperBackground,
  WALLPAPER_HIDDEN_STORAGE_KEY,
  writeWallpaperHidden,
  type WallpaperStorage,
} from "./wallpapers";

const makeStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  const storage: WallpaperStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values };
};

describe("wallpaper helpers", () => {
  it("exposes built-in gallery presets with unique ids", () => {
    expect(WALLPAPERS.length).toBeGreaterThan(3);
    const ids = WALLPAPERS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of WALLPAPERS) {
      expect(preset.name.length).toBeGreaterThan(0);
      expect(preset.dark.length).toBeGreaterThan(0);
      expect(preset.light.length).toBeGreaterThan(0);
      expect(preset.dark).not.toMatch(/url\(|unsplash/i);
      expect(preset.light).not.toMatch(/url\(|unsplash/i);
    }
  });

  it("resolves known preset ids and ignores unknown values", () => {
    const preset = WALLPAPERS[0]!;
    expect(findWallpaper(preset.id)?.id).toBe(preset.id);
    expect(findWallpaper(null)).toBeNull();
    expect(findWallpaper("missing")).toBeNull();
    expect(normalizeWallpaperId(preset.id)).toBe(preset.id);
    expect(normalizeWallpaperId("missing")).toBeNull();
    expect(normalizeWallpaperId(undefined)).toBeNull();
  });

  it("returns theme-specific backgrounds", () => {
    const preset = WALLPAPERS[0]!;
    expect(wallpaperBackground(preset.id, "dark")).toBe(preset.dark);
    expect(wallpaperBackground(preset.id)).toBe(preset.dark);
    expect(wallpaperBackground(preset.id, "light")).toBe(preset.light);
    expect(wallpaperBackground(null, "dark")).toBeUndefined();
    expect(wallpaperBackground("missing", "light")).toBeUndefined();
  });

  it("persists local hide-wallpaper toggle", () => {
    const { storage, values } = makeStorage();
    expect(readWallpaperHidden(storage)).toBe(false);
    writeWallpaperHidden(true, storage);
    expect(values.get(WALLPAPER_HIDDEN_STORAGE_KEY)).toBe("1");
    expect(readWallpaperHidden(storage)).toBe(true);
    writeWallpaperHidden(false, storage);
    expect(readWallpaperHidden(storage)).toBe(false);
    expect(
      readWallpaperHidden(makeStorage({ [WALLPAPER_HIDDEN_STORAGE_KEY]: "true" }).storage),
    ).toBe(true);
    expect(readWallpaperHidden(null)).toBe(false);
  });

  it("tolerates unavailable storage", () => {
    const broken: WallpaperStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readWallpaperHidden(broken)).toBe(false);
    expect(() => writeWallpaperHidden(true, broken)).not.toThrow();
  });
});
