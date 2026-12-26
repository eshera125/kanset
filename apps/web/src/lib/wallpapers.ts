import type { ResolvedTheme } from "./theme";

export interface WallpaperPreset {
  readonly id: string;
  readonly name: string;
  readonly dark: string;
  readonly light: string;
}

export const WALLPAPER_HIDDEN_STORAGE_KEY = "kanset.hideWallpaper";

export const WALLPAPERS: readonly WallpaperPreset[] = [
  {
    id: "aurora",
    name: "Северное сияние",
    dark: "radial-gradient(circle at 15% 15%, rgba(96, 165, 250, 0.5), transparent 42%), radial-gradient(circle at 85% 25%, rgba(74, 222, 128, 0.38), transparent 40%), linear-gradient(145deg, #0b1c3a, #12324a 55%, #221a4a)",
    light:
      "radial-gradient(circle at 15% 15%, rgba(147, 197, 253, 0.8), transparent 44%), radial-gradient(circle at 85% 25%, rgba(134, 239, 172, 0.65), transparent 42%), linear-gradient(145deg, #e6f1ff, #dff7ef 55%, #ece6ff)",
  },
  {
    id: "sunset",
    name: "Закат",
    dark: "radial-gradient(circle at 20% 20%, rgba(251, 146, 60, 0.48), transparent 42%), radial-gradient(circle at 80% 80%, rgba(244, 114, 182, 0.4), transparent 44%), linear-gradient(145deg, #3b1029, #2a1138 55%, #151b3a)",
    light:
      "radial-gradient(circle at 20% 20%, rgba(253, 186, 116, 0.8), transparent 44%), radial-gradient(circle at 80% 80%, rgba(249, 168, 212, 0.65), transparent 46%), linear-gradient(145deg, #fff1e6, #ffe8f3 55%, #eef0ff)",
  },
  {
    id: "ocean",
    name: "Океан",
    dark: "radial-gradient(circle at 25% 20%, rgba(34, 211, 238, 0.4), transparent 42%), radial-gradient(circle at 85% 75%, rgba(59, 130, 246, 0.42), transparent 44%), linear-gradient(145deg, #07243a, #0c344f 55%, #0f2a4a)",
    light:
      "radial-gradient(circle at 25% 20%, rgba(103, 232, 249, 0.65), transparent 44%), radial-gradient(circle at 85% 75%, rgba(147, 197, 253, 0.7), transparent 46%), linear-gradient(145deg, #e6f8ff, #e0f2ff 55%, #edf4ff)",
  },
  {
    id: "forest",
    name: "Лес",
    dark: "radial-gradient(circle at 20% 25%, rgba(52, 211, 153, 0.36), transparent 42%), radial-gradient(circle at 80% 80%, rgba(163, 230, 53, 0.26), transparent 42%), linear-gradient(145deg, #0a2a22, #113a30 55%, #142a2a)",
    light:
      "radial-gradient(circle at 20% 25%, rgba(110, 231, 183, 0.62), transparent 44%), radial-gradient(circle at 80% 80%, rgba(190, 242, 100, 0.48), transparent 44%), linear-gradient(145deg, #e6fbf4, #eefae6 55%, #e8f5ef)",
  },
  {
    id: "dusk",
    name: "Сумерки",
    dark: "radial-gradient(circle at 18% 22%, rgba(167, 139, 250, 0.44), transparent 42%), radial-gradient(circle at 82% 78%, rgba(244, 114, 182, 0.32), transparent 44%), linear-gradient(145deg, #1b1535, #2a1c45 55%, #191a3a)",
    light:
      "radial-gradient(circle at 18% 22%, rgba(196, 181, 253, 0.8), transparent 44%), radial-gradient(circle at 82% 78%, rgba(249, 168, 212, 0.6), transparent 46%), linear-gradient(145deg, #f1ecff, #f9e9f6 55%, #eef0ff)",
  },
  {
    id: "graphite",
    name: "Графит",
    dark: "radial-gradient(circle at 20% 20%, rgba(148, 163, 184, 0.32), transparent 42%), radial-gradient(circle at 80% 80%, rgba(96, 165, 250, 0.22), transparent 42%), linear-gradient(145deg, #161e2e, #1f2937 55%, #111827)",
    light:
      "radial-gradient(circle at 20% 20%, rgba(203, 213, 225, 0.7), transparent 44%), radial-gradient(circle at 80% 80%, rgba(147, 197, 253, 0.55), transparent 44%), linear-gradient(145deg, #eef2f7, #e6edf7 55%, #f5f7fa)",
  },
];

export const findWallpaper = (value: string | null | undefined): WallpaperPreset | null => {
  if (!value) {
    return null;
  }
  return WALLPAPERS.find((preset) => preset.id === value) ?? null;
};

export const normalizeWallpaperId = (value: string | null | undefined): string | null =>
  findWallpaper(value)?.id ?? null;

export const wallpaperBackground = (
  value: string | null | undefined,
  theme: ResolvedTheme = "dark",
): string | undefined => {
  const preset = findWallpaper(value);
  if (!preset) {
    return undefined;
  }
  return theme === "light" ? preset.light : preset.dark;
};

export interface WallpaperStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const getBrowserStorage = (): WallpaperStorage | null => {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export const readWallpaperHidden = (storage?: WallpaperStorage | null): boolean => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return false;
  }
  try {
    const stored = target.getItem(WALLPAPER_HIDDEN_STORAGE_KEY);
    return stored === "1" || stored === "true";
  } catch {
    return false;
  }
};

export const writeWallpaperHidden = (hidden: boolean, storage?: WallpaperStorage | null): void => {
  const target = storage ?? getBrowserStorage();
  if (!target) {
    return;
  }
  try {
    target.setItem(WALLPAPER_HIDDEN_STORAGE_KEY, hidden ? "1" : "0");
  } catch {
    // storage may be unavailable
  }
};
