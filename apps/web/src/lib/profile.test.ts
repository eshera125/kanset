import type { UserDto } from "@kanset/shared";
import { describe, expect, it } from "vitest";
import {
  buildDisplayNameUpdate,
  buildEmailUpdate,
  profileInitials,
  validateProfilePasswordDraft,
} from "./profile";

const user: UserDto = {
  id: "u1",
  email: "anna@example.com",
  displayName: "Анна Иванова",
  background: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("profile helpers", () => {
  it("builds initials from display names and handles empty names", () => {
    expect(profileInitials("Анна Иванова")).toBe("АИ");
    expect(profileInitials("  owner  ")).toBe("O");
    expect(profileInitials("   ")).toBe("?");
  });

  it("trims changed display names and skips unchanged values", () => {
    expect(buildDisplayNameUpdate(user, "  Мария  ")).toEqual({
      ok: true,
      value: { displayName: "Мария" },
    });
    expect(buildDisplayNameUpdate(user, " Анна Иванова ")).toEqual({ ok: true, value: null });
    expect(buildDisplayNameUpdate(user, "   ")).toEqual({
      ok: false,
      error: "display_name_required",
    });
  });

  it("normalizes email updates and reports invalid input", () => {
    expect(buildEmailUpdate(user, "  New@Example.COM ")).toEqual({
      ok: true,
      value: { email: "new@example.com" },
    });
    expect(buildEmailUpdate(user, "ANNA@example.com")).toEqual({ ok: true, value: null });
    expect(buildEmailUpdate(user, "bad-email")).toEqual({ ok: false, error: "email_invalid" });
  });

  it("validates current and new passwords", () => {
    expect(validateProfilePasswordDraft("old-password", "new-password")).toEqual({
      ok: true,
      value: { currentPassword: "old-password", newPassword: "new-password" },
    });
    expect(validateProfilePasswordDraft("", "new-password")).toEqual({
      ok: false,
      error: "current_password_required",
    });
    expect(validateProfilePasswordDraft("old-password", "short")).toEqual({
      ok: false,
      error: "password_too_short",
    });
  });
});
