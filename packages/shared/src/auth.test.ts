import { describe, expect, it } from "vitest";
import {
  makeUserWallpaperMarker,
  parseUserWallpaperUploadMarker,
  userWallpaperUrl,
  validateChangePasswordInput,
  validateProfileUpdate,
  validateUserBackground,
} from "./auth";

describe("profile validation", () => {
  it("validates and normalizes display name, email, and background updates", () => {
    expect(validateProfileUpdate({ displayName: "  Анна Иванова  " })).toEqual({
      ok: true,
      value: { displayName: "Анна Иванова" },
    });
    expect(validateProfileUpdate({ email: "  Anna@Example.COM " })).toEqual({
      ok: true,
      value: { email: "anna@example.com" },
    });
    expect(validateProfileUpdate({ background: " aurora " })).toEqual({
      ok: true,
      value: { background: "aurora" },
    });
    expect(validateProfileUpdate({ background: "none" })).toEqual({
      ok: true,
      value: { background: "none" },
    });
    expect(validateProfileUpdate({ background: null })).toEqual({
      ok: true,
      value: { background: null },
    });
    expect(validateProfileUpdate({ displayName: "Анна", email: "a@b.co" })).toEqual({
      ok: true,
      value: { displayName: "Анна", email: "a@b.co" },
    });
  });

  it("rejects empty updates and invalid profile fields", () => {
    expect(validateProfileUpdate({})).toEqual({ ok: false, error: "invalid_input" });
    expect(validateProfileUpdate({ displayName: "   " })).toEqual({
      ok: false,
      error: "display_name_required",
    });
    expect(validateProfileUpdate({ displayName: "a".repeat(101) })).toEqual({
      ok: false,
      error: "display_name_too_long",
    });
    expect(validateProfileUpdate({ email: "not-an-email" })).toEqual({
      ok: false,
      error: "email_invalid",
    });
    expect(validateProfileUpdate({ email: `${"a".repeat(250)}@b.co` })).toEqual({
      ok: false,
      error: "email_too_long",
    });
    expect(validateProfileUpdate({ background: "unknown-preset" })).toEqual({
      ok: false,
      error: "user_background_invalid",
    });
    expect(validateProfileUpdate({ background: "upload:user:u1" })).toEqual({
      ok: false,
      error: "user_background_invalid",
    });
  });

  it("validates user backgrounds and wallpaper markers", () => {
    expect(validateUserBackground(null)).toEqual({ ok: true, value: null });
    expect(validateUserBackground("  ")).toEqual({ ok: true, value: null });
    expect(validateUserBackground("none")).toEqual({ ok: true, value: "none" });
    expect(validateUserBackground("sunset")).toEqual({ ok: true, value: "sunset" });
    expect(validateUserBackground("upload:user:u-1", { userId: "u-1" })).toEqual({
      ok: true,
      value: "upload:user:u-1",
    });
    expect(validateUserBackground("upload:user:u-2", { userId: "u-1" })).toEqual({
      ok: false,
      error: "user_background_invalid",
    });
    expect(validateUserBackground(123)).toEqual({
      ok: false,
      error: "user_background_invalid",
    });
    expect(validateUserBackground("a".repeat(501))).toEqual({
      ok: false,
      error: "user_background_too_long",
    });
    expect(makeUserWallpaperMarker("u-1")).toBe("upload:user:u-1");
    expect(parseUserWallpaperUploadMarker(" upload:user:u-1 ")).toBe("u-1");
    expect(parseUserWallpaperUploadMarker("upload:user:../bad")).toBeNull();
    expect(parseUserWallpaperUploadMarker("aurora")).toBeNull();
    expect(userWallpaperUrl()).toBe("/api/auth/wallpaper");
    expect(userWallpaperUrl("sha-1")).toBe("/api/auth/wallpaper?v=sha-1");
  });

  it("validates current and new passwords for password changes", () => {
    expect(
      validateChangePasswordInput({
        currentPassword: "old-password-1",
        newPassword: "new-password-2",
      }),
    ).toEqual({
      ok: true,
      value: { currentPassword: "old-password-1", newPassword: "new-password-2" },
    });
    expect(
      validateChangePasswordInput({ currentPassword: "", newPassword: "new-password-2" }),
    ).toEqual({ ok: false, error: "current_password_required" });
    expect(
      validateChangePasswordInput({
        currentPassword: "old-password-1",
        newPassword: "short",
      }),
    ).toEqual({ ok: false, error: "password_too_short" });
    expect(
      validateChangePasswordInput({
        currentPassword: "old-password-1",
        newPassword: "a".repeat(129),
      }),
    ).toEqual({ ok: false, error: "password_too_long" });
    expect(
      validateChangePasswordInput({
        currentPassword: "a".repeat(129),
        newPassword: "new-password-2",
      }),
    ).toEqual({ ok: false, error: "current_password_too_long" });
  });
});
