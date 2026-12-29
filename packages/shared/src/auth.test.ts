import { describe, expect, it } from "vitest";
import { validateChangePasswordInput, validateProfileUpdate } from "./auth";

describe("profile validation", () => {
  it("validates and normalizes display name and email updates", () => {
    expect(validateProfileUpdate({ displayName: "  Анна Иванова  " })).toEqual({
      ok: true,
      value: { displayName: "Анна Иванова" },
    });
    expect(validateProfileUpdate({ email: "  Anna@Example.COM " })).toEqual({
      ok: true,
      value: { email: "anna@example.com" },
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
