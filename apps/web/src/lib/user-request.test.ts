import type { UserDto } from "@kanset/shared";
import { describe, expect, it } from "vitest";
import { createUserRequestSequence, mergeUpdatedUserField } from "./user-request";

const baseUser: UserDto = {
  id: "u1",
  email: "anna@example.com",
  displayName: "Анна",
  background: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("user request sequence", () => {
  it("rejects an older response for the same field after a newer request starts", () => {
    const sequence = createUserRequestSequence();
    const oldWallpaper = sequence.begin("background");
    const newWallpaper = sequence.begin("background");
    expect(sequence.isCurrent(oldWallpaper)).toBe(false);
    expect(sequence.isCurrent(newWallpaper)).toBe(true);

    const oldName = sequence.begin("displayName");
    const newName = sequence.begin("displayName");
    expect(sequence.isCurrent(oldName)).toBe(false);
    expect(sequence.isCurrent(newName)).toBe(true);
  });

  it("keeps wallpaper response current when later displayName or email requests fail", () => {
    const sequence = createUserRequestSequence();
    const wallpaperUpload = sequence.begin("background");
    const nameChange = sequence.begin("displayName");
    const emailChange = sequence.begin("email");

    expect(sequence.isCurrent(wallpaperUpload)).toBe(true);
    expect(sequence.isCurrent(nameChange)).toBe(true);
    expect(sequence.isCurrent(emailChange)).toBe(true);

    const afterWallpaper = mergeUpdatedUserField(
      baseUser,
      { ...baseUser, background: "upload:user:u1" },
      wallpaperUpload.field,
    );
    expect(afterWallpaper).toEqual({
      ...baseUser,
      background: "upload:user:u1",
    });
  });

  it("merges only the updated field and ignores responses for another user", () => {
    const withName = mergeUpdatedUserField(
      baseUser,
      { ...baseUser, displayName: "Анна Петрова", background: "sunset" },
      "displayName",
    );
    expect(withName).toEqual({
      ...baseUser,
      displayName: "Анна Петрова",
    });

    const withWallpaper = mergeUpdatedUserField(
      withName,
      { ...baseUser, displayName: "Анна", background: "upload:user:u1" },
      "background",
    );
    expect(withWallpaper).toEqual({
      ...baseUser,
      displayName: "Анна Петрова",
      background: "upload:user:u1",
    });

    const withEmail = mergeUpdatedUserField(
      withWallpaper,
      { ...baseUser, email: "new@example.com", background: null },
      "email",
    );
    expect(withEmail).toEqual({
      ...baseUser,
      displayName: "Анна Петрова",
      email: "new@example.com",
      background: "upload:user:u1",
    });

    expect(
      mergeUpdatedUserField(
        withEmail,
        { ...baseUser, id: "u2", background: "ocean" },
        "background",
      ),
    ).toBe(withEmail);
  });
});
