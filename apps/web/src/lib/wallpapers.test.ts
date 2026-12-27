import { describe, expect, it } from "vitest";
import {
  findWallpaper,
  formatWallpaperSize,
  normalizeWallpaperId,
  projectWallpaperUrl,
  readWallpaperHidden,
  resolveActiveUploadWallpaperUrl,
  resolveWallpaperSelection,
  validateWallpaperFile,
  WALLPAPERS,
  wallpaperBackground,
  WALLPAPER_HIDDEN_STORAGE_KEY,
  wallpaperUploadBackground,
  wallpaperUploadProjectId,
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

  it("resolves preset, upload and invalid wallpaper selections", () => {
    const preset = WALLPAPERS[0]!;
    expect(resolveWallpaperSelection(preset.id)).toEqual({ kind: "preset", preset });
    expect(resolveWallpaperSelection("upload:project-1")).toEqual({
      kind: "upload",
      projectId: "project-1",
    });
    expect(resolveWallpaperSelection("upload:../evil")).toEqual({ kind: "none" });
    expect(resolveWallpaperSelection(null)).toEqual({ kind: "none" });
    expect(resolveWallpaperSelection("unknown")).toEqual({ kind: "none" });
    expect(wallpaperUploadProjectId(" upload:project-1 ")).toBe("project-1");
    expect(wallpaperUploadProjectId("aurora")).toBeNull();
    expect(wallpaperBackground("upload:project-1", "dark")).toBeUndefined();
  });

  it("builds cache-busted wallpaper URLs and upload backgrounds", () => {
    expect(projectWallpaperUrl("p 1")).toBe("/api/projects/p%201/wallpaper");
    expect(projectWallpaperUrl("p1", null)).toBe("/api/projects/p1/wallpaper");
    expect(projectWallpaperUrl("p1", "abc")).toBe("/api/projects/p1/wallpaper?v=abc");
    expect(projectWallpaperUrl("p1", "def")).not.toBe(projectWallpaperUrl("p1", "abc"));
    const dark = wallpaperUploadBackground("/api/projects/p1/wallpaper?v=abc", "dark");
    expect(dark).toContain("linear-gradient");
    expect(dark).toContain('url("/api/projects/p1/wallpaper?v=abc")');
    const light = wallpaperUploadBackground("/api/projects/p1/wallpaper", "light");
    expect(light).toContain("rgba(248, 250, 252, 0.38)");
    expect(light).not.toBe(dark);
  });

  it("resolves active upload wallpaper URL with checksum and respects hideWallpaper", () => {
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        background: "upload:p1",
        checksum: "sha256-1",
      }),
    ).toBe("/api/projects/p1/wallpaper?v=sha256-1");
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        background: "upload:p1",
        checksum: null,
      }),
    ).toBe("/api/projects/p1/wallpaper");
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        background: "upload:p1",
        checksum: "sha256-1",
        hideWallpaper: true,
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        background: "upload:p2",
        checksum: "sha256-1",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        background: "aurora",
        checksum: "sha256-1",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: null,
        background: "upload:p1",
        checksum: "sha256-1",
      }),
    ).toBeNull();
  });

  it("validates uploaded wallpaper files on the client", () => {
    const max = 5 * 1024 * 1024;
    expect(validateWallpaperFile({ name: "a.png", type: "image/png", size: 100 })).toEqual({
      ok: true,
      mime: "image/png",
    });
    expect(validateWallpaperFile({ name: "a.jpg", type: "image/jpeg", size: max })).toEqual({
      ok: true,
      mime: "image/jpeg",
    });
    expect(validateWallpaperFile({ name: "photo.webp", type: "", size: 10 })).toEqual({
      ok: true,
      mime: "image/webp",
    });
    expect(
      validateWallpaperFile({ name: "photo.JPG", type: "application/octet-stream", size: 10 }),
    ).toEqual({ ok: true, mime: "image/jpeg" });
    expect(validateWallpaperFile({ name: "a.svg", type: "image/svg+xml", size: 10 })).toEqual({
      ok: false,
      error: "wallpaper_type_invalid",
    });
    expect(validateWallpaperFile({ name: "a.svg", type: "image/png", size: 10 })).toEqual({
      ok: false,
      error: "wallpaper_type_invalid",
    });
    expect(validateWallpaperFile({ name: "a.png", type: "image/jpeg", size: 10 })).toEqual({
      ok: false,
      error: "wallpaper_type_invalid",
    });
    expect(validateWallpaperFile({ name: "a", type: "", size: 10 })).toEqual({
      ok: false,
      error: "wallpaper_type_invalid",
    });
    expect(validateWallpaperFile({ name: "a.png", type: "image/png", size: 0 })).toEqual({
      ok: false,
      error: "wallpaper_empty",
    });
    expect(validateWallpaperFile({ name: "a.png", type: "image/png", size: max + 1 })).toEqual({
      ok: false,
      error: "wallpaper_too_large",
    });
  });

  it("formats wallpaper sizes", () => {
    expect(formatWallpaperSize(0)).toBe("0 Б");
    expect(formatWallpaperSize(-5)).toBe("0 Б");
    expect(formatWallpaperSize(512)).toBe("512 Б");
    expect(formatWallpaperSize(1536)).toBe("1,5 КБ");
    expect(formatWallpaperSize(20 * 1024)).toBe("20 КБ");
    expect(formatWallpaperSize(1024 * 1024)).toBe("1,0 МБ");
    expect(formatWallpaperSize(5 * 1024 * 1024)).toBe("5,0 МБ");
  });
});
