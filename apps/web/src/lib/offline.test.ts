import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import { isBrowserOffline, isNetworkError, resolveBootFailure } from "./offline";

describe("offline helpers", () => {
  it("detects explicit browser offline state only", () => {
    expect(isBrowserOffline({ onLine: false })).toBe(true);
    expect(isBrowserOffline({ onLine: true })).toBe(false);
    expect(isBrowserOffline({})).toBe(false);
    expect(isBrowserOffline(null)).toBe(false);
    expect(isBrowserOffline(undefined)).toBe(false);
  });

  it("identifies network errors by ApiError status 0", () => {
    expect(isNetworkError(new ApiError(0, "network_error"))).toBe(true);
    expect(isNetworkError(new ApiError(401, "unauthorized"))).toBe(false);
    expect(isNetworkError(new ApiError(500, "internal_error"))).toBe(false);
    expect(isNetworkError(new Error("network_error"))).toBe(false);
  });

  it("classifies boot failures into unauthorized, offline, or server error", () => {
    expect(resolveBootFailure(new ApiError(401, "unauthorized"), { onLine: false })).toEqual({
      kind: "unauthorized",
      message: null,
    });
    expect(resolveBootFailure(new ApiError(0, "network_error"), { onLine: true })).toEqual({
      kind: "offline",
      message: null,
    });
    expect(resolveBootFailure(new Error("fetch failed"), { onLine: false })).toEqual({
      kind: "offline",
      message: null,
    });
    expect(resolveBootFailure(new ApiError(500, "internal_error"), { onLine: true })).toEqual({
      kind: "error",
      message: "Ошибка сервера. Попробуйте ещё раз.",
    });
  });
});
