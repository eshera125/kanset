import { describe, expect, it } from "vitest";
import type { WorkspaceInviteDto } from "@kanset/shared";
import { ApiError } from "./errors";
import {
  canManageInvites,
  canRemoveMember,
  invitePreviewProjectLabel,
  inviteTokenFromLocation,
  isActiveInvite,
  isTerminalInviteError,
  locationWithoutInvite,
  workspaceRoleLabels,
} from "./invites";

describe("invites", () => {
  it("reads query and server path tokens safely", () => {
    expect(inviteTokenFromLocation("/", "?invite=abc")).toBe("abc");
    expect(inviteTokenFromLocation("/invite/a%2Bb", "")).toBe("a+b");
    expect(inviteTokenFromLocation("/invite/%XX", "")).toBeNull();
    expect(inviteTokenFromLocation("/other", "")).toBeNull();
  });
  it("removes invitation tokens while retaining other URL state", () => {
    expect(locationWithoutInvite("https://example.com/?invite=abc&view=board#task")).toBe(
      "/?view=board#task",
    );
    expect(locationWithoutInvite("https://example.com/invite/abc?view=board#task")).toBe(
      "/?view=board#task",
    );
  });
  it("provides Russian labels for every workspace role", () => {
    expect(workspaceRoleLabels).toEqual({
      owner: "Владелец",
      admin: "Администратор",
      member: "Участник",
      guest: "Гость",
    });
  });
  it("restricts management by role", () => {
    expect(canManageInvites("member")).toBe(false);
    expect(canManageInvites("guest")).toBe(false);
    expect(canManageInvites("admin")).toBe(true);
    expect(canManageInvites("owner")).toBe(true);
    expect(canRemoveMember("admin", "owner")).toBe(false);
    expect(canRemoveMember("admin", "member")).toBe(true);
    expect(canRemoveMember("admin", "guest")).toBe(true);
    expect(canRemoveMember("guest", "member")).toBe(false);
    expect(canRemoveMember("owner", "admin")).toBe(true);
    expect(canRemoveMember("owner", "guest")).toBe(true);
  });
  it("formats invite preview project labels", () => {
    expect(
      invitePreviewProjectLabel({
        projectId: null,
        projectName: null,
        projectRoleName: null,
        projectRolePreset: null,
      }),
    ).toBeNull();
    expect(
      invitePreviewProjectLabel({
        projectId: "p1",
        projectName: "Alpha",
        projectRoleName: "member",
        projectRolePreset: "member",
      }),
    ).toBe("Проект «Alpha» · Участник");
    expect(
      invitePreviewProjectLabel({
        projectId: "p1",
        projectName: "Alpha",
        projectRoleName: "custom",
        projectRolePreset: null,
      }),
    ).toBe("Проект «Alpha» · custom");
  });
  it("excludes expired, used and revoked invitations", () => {
    const invite: WorkspaceInviteDto = {
      id: "i",
      workspaceId: "w",
      role: "member",
      projectId: null,
      projectName: null,
      projectRoleId: null,
      projectRoleName: null,
      projectRolePreset: null,
      createdBy: "u",
      createdAt: "2026-01-01",
      expiresAt: "2027-01-01",
      usedAt: null,
      usedBy: null,
      revokedAt: null,
    };
    const now = Date.parse("2026-12-01");
    expect(isActiveInvite(invite, now)).toBe(true);
    expect(isActiveInvite({ ...invite, expiresAt: "2026-12-01" }, now)).toBe(false);
    expect(isActiveInvite({ ...invite, usedAt: "2026-01-02" }, now)).toBe(false);
    expect(isActiveInvite({ ...invite, revokedAt: "2026-01-02" }, now)).toBe(false);
  });
  it("detects terminal invite errors so stale previews are cleared", () => {
    expect(isTerminalInviteError(new ApiError(410, "invite_expired"))).toBe(true);
    expect(isTerminalInviteError(new ApiError(410, "invite_used"))).toBe(true);
    expect(isTerminalInviteError(new ApiError(410, "invite_revoked"))).toBe(true);
    expect(isTerminalInviteError(new ApiError(404, "invite_invalid"))).toBe(true);
    expect(isTerminalInviteError(new ApiError(500, "internal_error"))).toBe(false);
    expect(isTerminalInviteError(new ApiError(0, "network_error"))).toBe(false);
    expect(isTerminalInviteError(new Error("network"))).toBe(false);
  });
});
