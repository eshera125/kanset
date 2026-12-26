import { describe, expect, it } from "vitest";
import {
  GROUP_NAME_MAX_LENGTH,
  validateGroupName,
  validateRequiredWorkspaceRole,
  validateUserId,
  validateWorkspaceColor,
  validateWorkspaceIcon,
  validateWorkspaceName,
  validateWorkspaceRole,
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
    expect(validateWorkspaceRole("guest")).toEqual({
      ok: false,
      error: "workspace_role_invalid",
    });
    expect(validateRequiredWorkspaceRole(undefined)).toEqual({
      ok: false,
      error: "workspace_role_invalid",
    });
    expect(validateRequiredWorkspaceRole("admin")).toEqual({ ok: true, value: "admin" });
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
});
