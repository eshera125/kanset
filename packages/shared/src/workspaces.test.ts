import { describe, expect, it } from "vitest";
import { inviteRoleAllowsProjectBinding, validateInviteProjectBinding } from "./auth";
import {
  GROUP_NAME_MAX_LENGTH,
  isWorkspaceMemberStatus,
  makeWorkspaceWallpaperMarker,
  parseWorkspaceWallpaperUploadMarker,
  validateGroupName,
  validateRequiredWorkspaceRole,
  validateUserId,
  validateWorkspaceBackground,
  validateWorkspaceColor,
  validateWorkspaceIcon,
  validateWorkspaceName,
  validateWorkspaceRole,
  workspaceWallpaperUrl,
  WORKSPACE_BACKGROUND_MAX_LENGTH,
  WORKSPACE_MEMBER_STATUSES,
  WORKSPACE_NAME_MAX_LENGTH,
} from "./workspaces";

describe("workspace validators", () => {
  it("validates and trims workspace names", () => {
    expect(validateWorkspaceName("  Team  ")).toEqual({ ok: true, value: "Team" });
    expect(validateWorkspaceName("   ")).toEqual({
      ok: false,
      error: "workspace_name_required",
    });
    expect(validateWorkspaceName(42)).toEqual({
      ok: false,
      error: "workspace_name_required",
    });
    expect(validateWorkspaceName("a".repeat(WORKSPACE_NAME_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "workspace_name_too_long",
    });
  });

  it("normalizes optional color and icon metadata", () => {
    expect(validateWorkspaceColor(undefined)).toEqual({ ok: true, value: null });
    expect(validateWorkspaceColor(null)).toEqual({ ok: true, value: null });
    expect(validateWorkspaceColor("  #ff00aa  ")).toEqual({ ok: true, value: "#ff00aa" });
    expect(validateWorkspaceColor("   ")).toEqual({ ok: true, value: null });
    expect(validateWorkspaceColor(12)).toEqual({
      ok: false,
      error: "workspace_color_invalid",
    });
    expect(validateWorkspaceIcon(undefined)).toEqual({ ok: true, value: null });
    expect(validateWorkspaceIcon("  briefcase  ")).toEqual({ ok: true, value: "briefcase" });
    expect(validateWorkspaceIcon("")).toEqual({ ok: true, value: null });
    expect(validateWorkspaceIcon(false)).toEqual({
      ok: false,
      error: "workspace_icon_invalid",
    });
  });

  it("validates workspace roles with an optional default", () => {
    expect(validateWorkspaceRole(undefined)).toEqual({ ok: true, value: "member" });
    expect(validateWorkspaceRole("owner")).toEqual({ ok: true, value: "owner" });
    expect(validateWorkspaceRole("admin")).toEqual({ ok: true, value: "admin" });
    expect(validateWorkspaceRole("member")).toEqual({ ok: true, value: "member" });
    expect(validateWorkspaceRole("guest")).toEqual({ ok: true, value: "guest" });
    expect(validateWorkspaceRole("viewer")).toEqual({
      ok: false,
      error: "workspace_role_invalid",
    });
    expect(validateRequiredWorkspaceRole(undefined)).toEqual({
      ok: false,
      error: "workspace_role_invalid",
    });
    expect(validateRequiredWorkspaceRole("admin")).toEqual({ ok: true, value: "admin" });
    expect(validateRequiredWorkspaceRole("guest")).toEqual({ ok: true, value: "guest" });
  });

  it("recognizes workspace member statuses for the access matrix", () => {
    expect(WORKSPACE_MEMBER_STATUSES).toEqual(["active", "disabled"]);
    expect(isWorkspaceMemberStatus("active")).toBe(true);
    expect(isWorkspaceMemberStatus("disabled")).toBe(true);
    expect(isWorkspaceMemberStatus("invited")).toBe(false);
    expect(isWorkspaceMemberStatus(null)).toBe(false);
  });

  it("validates group names and user ids", () => {
    expect(validateGroupName("  Design  ")).toEqual({ ok: true, value: "Design" });
    expect(validateGroupName("   ")).toEqual({ ok: false, error: "group_name_required" });
    expect(validateGroupName("a".repeat(GROUP_NAME_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "group_name_too_long",
    });
    expect(validateUserId("  user-1  ")).toEqual({ ok: true, value: "user-1" });
    expect(validateUserId("")).toEqual({ ok: false, error: "user_id_required" });
    expect(validateUserId(null)).toEqual({ ok: false, error: "user_id_required" });
  });

  it("validates optional invite project bindings", () => {
    expect(validateInviteProjectBinding(undefined, undefined)).toEqual({
      ok: true,
      value: { projectId: null, projectRoleId: null },
    });
    expect(validateInviteProjectBinding(null, null)).toEqual({
      ok: true,
      value: { projectId: null, projectRoleId: null },
    });
    expect(validateInviteProjectBinding(" p1 ", " r1 ")).toEqual({
      ok: true,
      value: { projectId: "p1", projectRoleId: "r1" },
    });
    expect(validateInviteProjectBinding("p1", null)).toEqual({
      ok: true,
      value: { projectId: "p1", projectRoleId: null },
    });
    expect(validateInviteProjectBinding("   ", null)).toEqual({
      ok: false,
      error: "invite_project_invalid",
    });
    expect(validateInviteProjectBinding(42, null)).toEqual({
      ok: false,
      error: "invite_project_invalid",
    });
    expect(validateInviteProjectBinding(null, "r1")).toEqual({
      ok: false,
      error: "invite_project_role_invalid",
    });
    expect(validateInviteProjectBinding("p1", 42)).toEqual({
      ok: false,
      error: "invite_project_role_invalid",
    });
    expect(validateInviteProjectBinding("p1", null, "member")).toEqual({
      ok: true,
      value: { projectId: "p1", projectRoleId: null },
    });
    expect(validateInviteProjectBinding("p1", null, "admin")).toEqual({
      ok: false,
      error: "invite_project_invalid",
    });
    expect(validateInviteProjectBinding("p1", null, "guest")).toEqual({
      ok: true,
      value: { projectId: "p1", projectRoleId: null },
    });
    expect(validateInviteProjectBinding(null, null, "admin")).toEqual({
      ok: true,
      value: { projectId: null, projectRoleId: null },
    });
    expect(inviteRoleAllowsProjectBinding("member")).toBe(true);
    expect(inviteRoleAllowsProjectBinding("guest")).toBe(true);
    expect(inviteRoleAllowsProjectBinding("admin")).toBe(false);
  });

  it("validates workspace backgrounds and wallpaper markers", () => {
    expect(validateWorkspaceBackground(undefined)).toEqual({ ok: true, value: null });
    expect(validateWorkspaceBackground("   ")).toEqual({ ok: true, value: null });
    expect(validateWorkspaceBackground("none")).toEqual({ ok: true, value: null });
    expect(validateWorkspaceBackground(" aurora ")).toEqual({ ok: true, value: "aurora" });
    expect(validateWorkspaceBackground("missing")).toEqual({
      ok: false,
      error: "workspace_background_invalid",
    });
    expect(validateWorkspaceBackground(42)).toEqual({
      ok: false,
      error: "workspace_background_invalid",
    });
    expect(validateWorkspaceBackground("a".repeat(WORKSPACE_BACKGROUND_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: "workspace_background_too_long",
    });
    expect(validateWorkspaceBackground("upload:workspace:ws-1", { workspaceId: "ws-1" })).toEqual({
      ok: true,
      value: "upload:workspace:ws-1",
    });
    expect(validateWorkspaceBackground("upload:workspace:ws-1", { workspaceId: "ws-2" })).toEqual({
      ok: false,
      error: "workspace_background_invalid",
    });
    expect(
      validateWorkspaceBackground("upload:workspace:ws-1", { allowUploadMarker: false }),
    ).toEqual({ ok: false, error: "workspace_background_invalid" });
    expect(validateWorkspaceBackground("upload:ws-1")).toEqual({
      ok: false,
      error: "workspace_background_invalid",
    });
    expect(makeWorkspaceWallpaperMarker("ws-1")).toBe("upload:workspace:ws-1");
    expect(parseWorkspaceWallpaperUploadMarker(" upload:workspace:ws-1 ")).toBe("ws-1");
    expect(parseWorkspaceWallpaperUploadMarker("upload:project-1")).toBeNull();
    expect(parseWorkspaceWallpaperUploadMarker("aurora")).toBeNull();
    expect(workspaceWallpaperUrl("w 1", "abc")).toBe("/api/workspaces/w%201/wallpaper?v=abc");
  });
});
