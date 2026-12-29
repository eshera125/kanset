import { describe, expect, it } from "vitest";
import {
  findWallpaper,
  formatWallpaperSize,
  normalizeWallpaperId,
  projectWallpaperUrl,
  resolveActiveUploadWallpaperUrl,
  resolveEffectiveGlobalWallpaper,
  resolveEffectiveWallpaper,
  resolveWallpaperScreenState,
  resolveWallpaperSelection,
  userWallpaperUrl,
  validateWallpaperFile,
  WALLPAPERS,
  wallpaperBackground,
  wallpaperUploadBackground,
  wallpaperUploadProjectId,
  wallpaperUploadUserId,
  wallpaperUploadWorkspaceId,
  workspaceWallpaperUrl,
} from "./wallpapers";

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

  it("resolves preset, upload and invalid wallpaper selections", () => {
    const preset = WALLPAPERS[0]!;
    expect(resolveWallpaperSelection(preset.id)).toEqual({ kind: "preset", preset });
    expect(resolveWallpaperSelection("upload:user:u-1")).toEqual({
      kind: "user-upload",
      userId: "u-1",
    });
    expect(resolveWallpaperSelection("upload:project-1")).toEqual({
      kind: "upload",
      projectId: "project-1",
    });
    expect(resolveWallpaperSelection("upload:workspace:ws-1")).toEqual({
      kind: "workspace-upload",
      workspaceId: "ws-1",
    });
    expect(resolveWallpaperSelection("none")).toEqual({ kind: "none" });
    expect(resolveWallpaperSelection("upload:../evil")).toEqual({ kind: "none" });
    expect(resolveWallpaperSelection(null)).toEqual({ kind: "inherit" });
    expect(resolveWallpaperSelection("unknown")).toEqual({ kind: "none" });
    expect(wallpaperUploadUserId(" upload:user:u-1 ")).toBe("u-1");
    expect(wallpaperUploadUserId("aurora")).toBeNull();
    expect(wallpaperUploadProjectId(" upload:project-1 ")).toBe("project-1");
    expect(wallpaperUploadProjectId("aurora")).toBeNull();
    expect(wallpaperUploadProjectId("upload:workspace:ws-1")).toBeNull();
    expect(wallpaperUploadWorkspaceId(" upload:workspace:ws-1 ")).toBe("ws-1");
    expect(wallpaperUploadWorkspaceId("aurora")).toBeNull();
    expect(wallpaperBackground("upload:project-1", "dark")).toBeUndefined();
  });

  it("builds cache-busted wallpaper URLs and upload backgrounds", () => {
    expect(projectWallpaperUrl("p 1")).toBe("/api/projects/p%201/wallpaper");
    expect(projectWallpaperUrl("p1", null)).toBe("/api/projects/p1/wallpaper");
    expect(projectWallpaperUrl("p1", "abc")).toBe("/api/projects/p1/wallpaper?v=abc");
    expect(projectWallpaperUrl("p1", "def")).not.toBe(projectWallpaperUrl("p1", "abc"));
    expect(workspaceWallpaperUrl("w 1")).toBe("/api/workspaces/w%201/wallpaper");
    expect(workspaceWallpaperUrl("w1", "abc")).toBe("/api/workspaces/w1/wallpaper?v=abc");
    expect(userWallpaperUrl()).toBe("/api/auth/wallpaper");
    expect(userWallpaperUrl("u-sha")).toBe("/api/auth/wallpaper?v=u-sha");
    expect(wallpaperUploadBackground("/api/projects/p1/wallpaper?v=abc")).toBe(
      'url("/api/projects/p1/wallpaper?v=abc")',
    );
    expect(wallpaperUploadBackground('/wallpaper?name="test"')).toBe(
      'url("/wallpaper?name=%22test%22")',
    );
  });

  it("resolves effective project or workspace wallpaper with explicit none", () => {
    expect(resolveEffectiveWallpaper("sunset", "ocean")).toEqual({
      background: "sunset",
      origin: "project",
    });
    expect(resolveEffectiveWallpaper(null, "ocean")).toEqual({
      background: "ocean",
      origin: "workspace",
    });
    expect(resolveEffectiveWallpaper("none", "ocean")).toEqual({
      background: null,
      origin: "none",
    });
    expect(resolveEffectiveWallpaper(null, null)).toEqual({ background: null, origin: "none" });
    expect(resolveEffectiveWallpaper(null, "none")).toEqual({
      background: null,
      origin: "none",
    });
  });

  it("prioritizes global user wallpaper and explicit none over legacy project/workspace", () => {
    expect(resolveEffectiveGlobalWallpaper("aurora", "sunset", "ocean")).toEqual({
      background: "aurora",
      origin: "user",
    });
    expect(resolveEffectiveGlobalWallpaper("none", "sunset", "ocean")).toEqual({
      background: null,
      origin: "none",
    });
    expect(resolveEffectiveGlobalWallpaper(null, "sunset", "ocean")).toEqual({
      background: "sunset",
      origin: "project",
    });
    expect(resolveEffectiveGlobalWallpaper(null, null, "ocean")).toEqual({
      background: "ocean",
      origin: "workspace",
    });
    expect(
      resolveActiveUploadWallpaperUrl({
        userId: "u1",
        userBackground: "upload:user:u1",
        userChecksum: "sha-user",
        projectId: "p1",
        projectBackground: "upload:p1",
        projectChecksum: "sha-proj",
      }),
    ).toBe("/api/auth/wallpaper?v=sha-user");
    expect(
      resolveActiveUploadWallpaperUrl({
        userId: "u1",
        userBackground: "upload:user:u2",
        userChecksum: "sha-user",
        projectId: "p1",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        userId: "u1",
        userBackground: "none",
        projectId: "p1",
        projectBackground: "upload:p1",
        projectChecksum: "sha-proj",
      }),
    ).toBeNull();
  });

  it("resolves active upload wallpaper URL for project and workspace scopes", () => {
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        projectBackground: "upload:p1",
        projectChecksum: "sha256-1",
      }),
    ).toBe("/api/projects/p1/wallpaper?v=sha256-1");
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        projectBackground: "upload:p1",
      }),
    ).toBe("/api/projects/p1/wallpaper");
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        projectBackground: "upload:p2",
        projectChecksum: "sha256-1",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        projectBackground: "aurora",
        projectChecksum: "sha256-1",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: null,
        projectBackground: "upload:p1",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: null,
        workspaceId: "w1",
        workspaceBackground: "upload:workspace:w1",
        workspaceChecksum: "ws-sha",
      }),
    ).toBe("/api/workspaces/w1/wallpaper?v=ws-sha");
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        workspaceId: "w1",
        projectBackground: null,
        workspaceBackground: "upload:workspace:w1",
        workspaceChecksum: "ws-sha",
      }),
    ).toBe("/api/workspaces/w1/wallpaper?v=ws-sha");
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        workspaceId: "w1",
        projectBackground: "none",
        workspaceBackground: "upload:workspace:w1",
        workspaceChecksum: "ws-sha",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        workspaceId: "w1",
        projectBackground: "aurora",
        workspaceBackground: "upload:workspace:w1",
        workspaceChecksum: "ws-sha",
      }),
    ).toBeNull();
    expect(
      resolveActiveUploadWallpaperUrl({
        projectId: "p1",
        workspaceId: "w2",
        projectBackground: null,
        workspaceBackground: "upload:workspace:w1",
        workspaceChecksum: "ws-sha",
      }),
    ).toBeNull();
  });

  it("shows shared workspace wallpaper on the summary and other workspace views", () => {
    expect(
      resolveWallpaperScreenState({
        isProjectView: false,
        project: { id: "p1", background: "sunset" },
        workspace: { id: "w1", background: "ocean" },
      }),
    ).toEqual({
      enabled: true,
      projectId: null,
      projectBackground: null,
      workspaceId: "w1",
      workspaceBackground: "ocean",
      effective: { background: "ocean", origin: "workspace" },
    });
    expect(
      resolveWallpaperScreenState({
        isProjectView: true,
        project: { id: "p1", background: null },
        workspace: { id: "w1", background: "ocean" },
      }),
    ).toMatchObject({
      enabled: true,
      projectId: "p1",
      projectBackground: null,
      workspaceId: "w1",
      effective: { background: "ocean", origin: "workspace" },
    });
    expect(
      resolveWallpaperScreenState({
        isProjectView: true,
        project: { id: "p1", background: "none" },
        workspace: { id: "w1", background: "ocean" },
      }).effective,
    ).toEqual({ background: null, origin: "none" });
    expect(
      resolveWallpaperScreenState({ isProjectView: false, project: null, workspace: null }).enabled,
    ).toBe(false);
    expect(
      resolveWallpaperScreenState({
        isProjectView: false,
        userBackground: "dusk",
        project: null,
        workspace: null,
      }),
    ).toEqual({
      enabled: true,
      projectId: null,
      projectBackground: null,
      workspaceId: null,
      workspaceBackground: null,
      effective: { background: "dusk", origin: "user" },
    });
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
