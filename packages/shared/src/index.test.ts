import { describe, expect, it } from "vitest";
import { APP_NAME, APP_VERSION } from "./index";

describe("shared app constants", () => {
  it("exposes the KanSet name and version", () => {
    expect(APP_NAME).toBe("KanSet");
    expect(APP_VERSION).toBe("0.0.0");
  });
});
