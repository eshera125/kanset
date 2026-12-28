import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROJECT_BOARD_SETTINGS,
  isProjectWallpaperMime,
  makeProjectPermissionFlags,
  makeProjectWallpaperMarker,
  parseProjectWallpaperUploadMarker,
  PROJECT_BACKGROUND_MAX_LENGTH,
  PROJECT_DESCRIPTION_MAX_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
  PROJECT_PERMISSION_FLAGS,
  PROJECT_PREFIX_MAX_LENGTH,
  PROJECT_PRESET_FLAGS,
  PROJECT_ROLE_NAME_MAX_LENGTH,
  PROJECT_WALLPAPER_MAX_SIZE_BYTES,
  PROJECT_WALLPAPER_MIME_TYPES,
  PROJECT_WALLPAPER_PRESET_IDS,
  projectWallpaperUrl,
  validateGroupId,
  validateProjectBackground,
  validateProjectBoardSettings,
  validateProjectColor,
  validateProjectDescription,
  validateProjectIcon,
  validateProjectName,
  validateProjectOwnOnly,
  validateProjectPermissionFlags,
  validateProjectPrefix,
  validateProjectRoleName,
  validateProjectVisibilityMode,
} from "./projects";

describe("project permission flags and presets", () => {
  it("exposes the fixed action flag names", () => {
    expect(PROJECT_PERMISSION_FLAGS).toEqual([
      "view_project",
      "edit_tasks",
      "manage_board",
      "manage_fields",
      "manage_automations",
      "manage_members",
      "comment",
    ]);
  });

  it("builds flags and built-in role presets", () => {
    expect(makeProjectPermissionFlags()).toEqual({
      view_project: false,
      edit_tasks: false,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: false,
    });
    expect(PROJECT_PRESET_FLAGS.manager).toEqual({
      view_project: true,
      edit_tasks: true,
      manage_board: true,
      manage_fields: true,
      manage_automations: true,
      manage_members: true,
      comment: true,
    });
    expect(PROJECT_PRESET_FLAGS.member).toEqual({
      view_project: true,
      edit_tasks: true,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: true,
    });
    expect(PROJECT_PRESET_FLAGS.viewer).toEqual({
      view_project: true,
      edit_tasks: false,
      manage_board: false,
      manage_fields: false,
      manage_automations: false,
      manage_members: false,
      comment: false,
    });
  });
});

describe("project validators", () => {
  it("validates names and normalized task prefixes", () => {
    expect(validateProjectName("  Roadmap  ")).toEqual({ ok: true, value: "Roadmap" });
    expect(validateProjectName("   ")).toEqual({ ok: false, error: "project_name_required" });
    expect(validateProjectName("a".repeat(PROJECT_NAME_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "project_name_too_long",
    });
    expect(validateProjectPrefix(" kan ")).toEqual({ ok: true, value: "KAN" });
    expect(validateProjectPrefix("K2")).toEqual({ ok: true, value: "K2" });
    expect(validateProjectPrefix("1KAN")).toEqual({
      ok: false,
      error: "project_prefix_invalid",
    });
    expect(validateProjectPrefix("KA-N")).toEqual({
      ok: false,
      error: "project_prefix_invalid",
    });
    expect(validateProjectPrefix("")).toEqual({ ok: false, error: "project_prefix_required" });
    expect(validateProjectPrefix("A".repeat(PROJECT_PREFIX_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "project_prefix_too_long",
    });
  });

  it("normalizes optional project metadata", () => {
    expect(validateProjectColor(undefined)).toEqual({ ok: true, value: null });
    expect(validateProjectColor("  #112233  ")).toEqual({ ok: true, value: "#112233" });
    expect(validateProjectColor(12)).toEqual({ ok: false, error: "project_color_invalid" });
    expect(validateProjectIcon("  kanban  ")).toEqual({ ok: true, value: "kanban" });
    expect(validateProjectIcon(false)).toEqual({ ok: false, error: "project_icon_invalid" });
    expect(validateProjectDescription("  Text  ")).toEqual({ ok: true, value: "Text" });
    expect(validateProjectDescription("   ")).toEqual({ ok: true, value: null });
    expect(validateProjectDescription("a".repeat(PROJECT_DESCRIPTION_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "project_description_too_long",
    });
    expect(validateProjectBackground(" aurora ")).toEqual({ ok: true, value: "aurora" });
    expect(validateProjectBackground("   ")).toEqual({ ok: true, value: null });
    expect(validateProjectBackground(null)).toEqual({ ok: true, value: null });
    expect(validateProjectBackground("none")).toEqual({ ok: true, value: "none" });
    expect(validateProjectBackground("wall-1")).toEqual({
      ok: false,
      error: "project_background_invalid",
    });
    expect(validateProjectBackground("upload:project-123")).toEqual({
      ok: true,
      value: "upload:project-123",
    });
    expect(validateProjectBackground("upload:project-123", { allowUploadMarker: false })).toEqual({
      ok: false,
      error: "project_background_invalid",
    });
    expect(validateProjectBackground("upload:")).toEqual({
      ok: false,
      error: "project_background_invalid",
    });
    expect(validateProjectBackground("upload:../evil")).toEqual({
      ok: false,
      error: "project_background_invalid",
    });
    expect(validateProjectBackground("a".repeat(PROJECT_BACKGROUND_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "project_background_too_long",
    });
    expect(validateProjectBackground(3)).toEqual({
      ok: false,
      error: "project_background_invalid",
    });
  });

  it("exposes wallpaper constants, marker helpers and URLs", () => {
    expect(PROJECT_WALLPAPER_PRESET_IDS).toContain("aurora");
    expect(PROJECT_WALLPAPER_MIME_TYPES).toEqual(["image/png", "image/jpeg", "image/webp"]);
    expect(PROJECT_WALLPAPER_MAX_SIZE_BYTES).toBe(5 * 1024 * 1024);
    expect(isProjectWallpaperMime("image/png")).toBe(true);
    expect(isProjectWallpaperMime("IMAGE/JPEG")).toBe(true);
    expect(isProjectWallpaperMime("image/svg+xml")).toBe(false);
    expect(isProjectWallpaperMime(3)).toBe(false);
    expect(makeProjectWallpaperMarker("p-1")).toBe("upload:p-1");
    expect(parseProjectWallpaperUploadMarker(" upload:p-1 ")).toBe("p-1");
    expect(parseProjectWallpaperUploadMarker("upload:../x")).toBeNull();
    expect(parseProjectWallpaperUploadMarker("aurora")).toBeNull();
    expect(projectWallpaperUrl("p 1")).toBe("/api/projects/p%201/wallpaper");
    expect(projectWallpaperUrl("p1", "abc")).toBe("/api/projects/p1/wallpaper?v=abc");
  });

  it("merges partial board settings and validates fields", () => {
    expect(validateProjectBoardSettings(undefined)).toEqual({
      ok: true,
      value: { defaultGroupField: "status", doneColumnId: null },
    });
    expect(
      validateProjectBoardSettings({
        defaultGroupField: "priority",
        doneColumnId: "col-done",
      }),
    ).toEqual({
      ok: true,
      value: { defaultGroupField: "priority", doneColumnId: "col-done" },
    });
    expect(
      validateProjectBoardSettings(
        { doneColumnId: null },
        { defaultGroupField: "priority", doneColumnId: "col-done" },
      ),
    ).toEqual({
      ok: true,
      value: { defaultGroupField: "priority", doneColumnId: null },
    });
    expect(validateProjectBoardSettings({ defaultGroupField: "  " })).toEqual({
      ok: false,
      error: "project_board_group_field_required",
    });
    expect(validateProjectBoardSettings({ unknown: true })).toEqual({
      ok: false,
      error: "project_board_settings_invalid",
    });
    expect(validateProjectBoardSettings({ doneColumnId: 5 })).toEqual({
      ok: false,
      error: "project_board_done_column_invalid",
    });
    expect(DEFAULT_PROJECT_BOARD_SETTINGS).toEqual({
      defaultGroupField: "status",
      doneColumnId: null,
    });
  });

  it("validates role names, flag patches and visibility modes", () => {
    expect(validateProjectRoleName("  Own Editor  ")).toEqual({ ok: true, value: "Own Editor" });
    expect(validateProjectRoleName("")).toEqual({
      ok: false,
      error: "project_role_name_required",
    });
    expect(validateProjectRoleName("a".repeat(PROJECT_ROLE_NAME_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "project_role_name_too_long",
    });
    expect(validateProjectPermissionFlags({ view_project: true, edit_tasks: false })).toEqual({
      ok: true,
      value: { view_project: true, edit_tasks: false },
    });
    expect(validateProjectPermissionFlags(undefined)).toEqual({ ok: true, value: {} });
    expect(validateProjectPermissionFlags({ unknown_flag: true })).toEqual({
      ok: false,
      error: "project_flags_invalid",
    });
    expect(validateProjectPermissionFlags({ view_project: "yes" })).toEqual({
      ok: false,
      error: "project_flags_invalid",
    });
    expect(validateProjectOwnOnly(true)).toEqual({ ok: true, value: true });
    expect(validateProjectOwnOnly("true")).toEqual({
      ok: false,
      error: "project_visibility_invalid",
    });
    expect(validateProjectVisibilityMode("all_tasks")).toEqual({ ok: true, value: false });
    expect(validateProjectVisibilityMode("own_tasks")).toEqual({ ok: true, value: true });
    expect(validateProjectVisibilityMode("own")).toEqual({
      ok: false,
      error: "project_visibility_invalid",
    });
    expect(validateGroupId("  group-1  ")).toEqual({ ok: true, value: "group-1" });
    expect(validateGroupId("")).toEqual({ ok: false, error: "group_id_required" });
  });
});
