import {
  parseProjectWallpaperUploadMarker,
  parseUserWallpaperUploadMarker,
  parseWorkspaceWallpaperUploadMarker,
  PROJECT_BACKGROUND_NONE,
  PROJECT_WALLPAPER_MAX_SIZE_BYTES,
  PROJECT_WALLPAPER_MIME_TYPES,
  projectWallpaperUrl,
  USER_BACKGROUND_NONE,
  userWallpaperUrl,
  workspaceWallpaperUrl,
  type ProjectWallpaperMimeType,
} from "@kanset/shared";
import type { ResolvedTheme } from "./theme";

export { projectWallpaperUrl, userWallpaperUrl, workspaceWallpaperUrl };

export interface WallpaperPreset {
  readonly id: string;
  readonly name: string;
  readonly dark: string;
  readonly light: string;
}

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

export type WallpaperSelection =
  | { readonly kind: "inherit" }
  | { readonly kind: "none" }
  | { readonly kind: "preset"; readonly preset: WallpaperPreset }
  | { readonly kind: "user-upload"; readonly userId: string }
  | { readonly kind: "upload"; readonly projectId: string }
  | { readonly kind: "workspace-upload"; readonly workspaceId: string };

export const resolveWallpaperSelection = (value: string | null | undefined): WallpaperSelection => {
  if (value == null) {
    return { kind: "inherit" };
  }
  const preset = findWallpaper(value);
  if (preset) {
    return { kind: "preset", preset };
  }
  const userId = parseUserWallpaperUploadMarker(value);
  if (userId) {
    return { kind: "user-upload", userId };
  }
  const workspaceId = parseWorkspaceWallpaperUploadMarker(value);
  if (workspaceId) {
    return { kind: "workspace-upload", workspaceId };
  }
  const projectId = parseProjectWallpaperUploadMarker(value);
  if (projectId) {
    return { kind: "upload", projectId };
  }
  return { kind: "none" };
};

export const wallpaperUploadUserId = (value: string | null | undefined): string | null =>
  parseUserWallpaperUploadMarker(value);

export const wallpaperUploadProjectId = (value: string | null | undefined): string | null =>
  parseProjectWallpaperUploadMarker(value);

export const wallpaperUploadWorkspaceId = (value: string | null | undefined): string | null =>
  parseWorkspaceWallpaperUploadMarker(value);

export type WallpaperOrigin = "none" | "user" | "project" | "workspace";

export interface EffectiveWallpaper {
  readonly background: string | null;
  readonly origin: WallpaperOrigin;
}

const normalizedBackground = (value: string | null | undefined): string | null => {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const resolveEffectiveWallpaper = (
  projectBackground: string | null | undefined,
  workspaceBackground: string | null | undefined,
): EffectiveWallpaper => {
  const project = normalizedBackground(projectBackground);
  if (project === PROJECT_BACKGROUND_NONE) {
    return { background: null, origin: "none" };
  }
  if (project !== null) {
    return { background: project, origin: "project" };
  }
  const workspace = normalizedBackground(workspaceBackground);
  if (workspace === null || workspace === PROJECT_BACKGROUND_NONE) {
    return { background: null, origin: "none" };
  }
  return { background: workspace, origin: "workspace" };
};

export const resolveEffectiveGlobalWallpaper = (
  userBackground: string | null | undefined,
  projectBackground: string | null | undefined,
  workspaceBackground: string | null | undefined,
): EffectiveWallpaper => {
  const user = normalizedBackground(userBackground);
  if (user === USER_BACKGROUND_NONE) {
    return { background: null, origin: "none" };
  }
  if (user !== null) {
    return { background: user, origin: "user" };
  }
  return resolveEffectiveWallpaper(projectBackground, workspaceBackground);
};

export interface WallpaperScreenState {
  readonly enabled: boolean;
  readonly projectId: string | null;
  readonly projectBackground: string | null;
  readonly workspaceId: string | null;
  readonly workspaceBackground: string | null;
  readonly effective: EffectiveWallpaper;
}

export const resolveWallpaperScreenState = (input: {
  readonly isProjectView: boolean;
  readonly userBackground?: string | null;
  readonly project?: {
    readonly id: string;
    readonly background: string | null;
  } | null;
  readonly workspace?: {
    readonly id: string;
    readonly background: string | null;
  } | null;
}): WallpaperScreenState => {
  const project = input.isProjectView ? (input.project ?? null) : null;
  const workspace = input.workspace ?? null;
  const projectBackground = project?.background ?? null;
  const workspaceBackground = workspace?.background ?? null;
  const userBackground = normalizedBackground(input.userBackground);
  return {
    enabled: project !== null || workspace !== null || userBackground !== null,
    projectId: project?.id ?? null,
    projectBackground,
    workspaceId: workspace?.id ?? null,
    workspaceBackground,
    effective: resolveEffectiveGlobalWallpaper(
      userBackground,
      projectBackground,
      workspaceBackground,
    ),
  };
};

export interface ResolveActiveUploadWallpaperUrlInput {
  readonly userId?: string | null | undefined;
  readonly userBackground?: string | null | undefined;
  readonly userChecksum?: string | null;
  readonly projectId: string | null | undefined;
  readonly workspaceId?: string | null | undefined;
  readonly projectBackground?: string | null | undefined;
  readonly workspaceBackground?: string | null | undefined;
  readonly projectChecksum?: string | null;
  readonly workspaceChecksum?: string | null;
}

export const resolveActiveUploadWallpaperUrl = ({
  userId,
  userBackground,
  userChecksum,
  projectId,
  workspaceId,
  projectBackground,
  workspaceBackground,
  projectChecksum,
  workspaceChecksum,
}: ResolveActiveUploadWallpaperUrlInput): string | null => {
  const effective = resolveEffectiveGlobalWallpaper(
    userBackground,
    projectBackground,
    workspaceBackground,
  );
  if (effective.origin === "user" && effective.background !== null) {
    const selection = resolveWallpaperSelection(effective.background);
    if (selection.kind !== "user-upload") {
      return null;
    }
    if (userId && selection.userId !== userId) {
      return null;
    }
    return userWallpaperUrl(userChecksum ?? null);
  }
  if (effective.origin === "project" && effective.background !== null) {
    if (!projectId) {
      return null;
    }
    const selection = resolveWallpaperSelection(effective.background);
    if (selection.kind !== "upload" || selection.projectId !== projectId) {
      return null;
    }
    return projectWallpaperUrl(selection.projectId, projectChecksum ?? null);
  }
  if (effective.origin === "workspace" && effective.background !== null && workspaceId) {
    const selection = resolveWallpaperSelection(effective.background);
    if (selection.kind !== "workspace-upload" || selection.workspaceId !== workspaceId) {
      return null;
    }
    return workspaceWallpaperUrl(selection.workspaceId, workspaceChecksum ?? null);
  }
  return null;
};

export const wallpaperUploadBackground = (url: string): string => {
  const safeUrl = url.replace(/"/g, "%22");
  return `url("${safeUrl}")`;
};

const WALLPAPER_EXTENSION_MIMES: Record<string, ProjectWallpaperMimeType> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export type WallpaperFileValidationError =
  "wallpaper_type_invalid" | "wallpaper_too_large" | "wallpaper_empty";

export type WallpaperFileValidationResult =
  | { readonly ok: true; readonly mime: ProjectWallpaperMimeType }
  | { readonly ok: false; readonly error: WallpaperFileValidationError };

export interface WallpaperFileLike {
  readonly name?: string;
  readonly type?: string;
  readonly size: number;
}

const isAllowedMime = (value: string): value is ProjectWallpaperMimeType =>
  (PROJECT_WALLPAPER_MIME_TYPES as readonly string[]).includes(value);

export const validateWallpaperFile = (file: WallpaperFileLike): WallpaperFileValidationResult => {
  const declared = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const extensionMatch = /\.([A-Za-z0-9]+)$/.exec(file.name ?? "");
  const extension = extensionMatch?.[1]?.toLowerCase() ?? null;
  const declaredMime =
    declared.length > 0 && declared !== "application/octet-stream" ? declared : null;
  if (declaredMime !== null && !isAllowedMime(declaredMime)) {
    return { ok: false, error: "wallpaper_type_invalid" };
  }
  let mime: ProjectWallpaperMimeType | null = declaredMime;
  if (extension !== null) {
    const extensionMime = WALLPAPER_EXTENSION_MIMES[extension] ?? null;
    if (!extensionMime) {
      return { ok: false, error: "wallpaper_type_invalid" };
    }
    if (mime !== null && mime !== extensionMime) {
      return { ok: false, error: "wallpaper_type_invalid" };
    }
    mime = extensionMime;
  }
  if (!mime) {
    return { ok: false, error: "wallpaper_type_invalid" };
  }
  if (file.size <= 0) {
    return { ok: false, error: "wallpaper_empty" };
  }
  if (file.size > PROJECT_WALLPAPER_MAX_SIZE_BYTES) {
    return { ok: false, error: "wallpaper_too_large" };
  }
  return { ok: true, mime };
};

export const formatWallpaperSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 Б";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} Б`;
  }
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) {
    const rounded =
      kilobytes < 10 ? kilobytes.toFixed(1).replace(".", ",") : String(Math.round(kilobytes));
    return `${rounded} КБ`;
  }
  return `${(kilobytes / 1024).toFixed(1).replace(".", ",")} МБ`;
};
