import { describe, expect, it } from "vitest";
import { validateEntitlementsResponse, validateEntitlementsUpdate } from "./entitlements";

const update = {
  planId: "team",
  billingCycle: "monthly",
  status: "active",
  seatLimit: 2,
  storageLimitBytes: 0,
  currentPeriodEnd: "2027-01-01T00:00:00Z",
};

const response = {
  entitlements: {
    ...update,
    edition: "cloud",
    tenantId: "team-one",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  usage: { activeSeats: 2, storageBytes: 0 },
};

describe("entitlement validation", () => {
  it("accepts valid updates and responses", () => {
    expect(validateEntitlementsUpdate(update).ok).toBe(true);
    expect(validateEntitlementsResponse(response).ok).toBe(true);
  });

  it("rejects malformed or unexpected fields", () => {
    for (const invalid of [
      { ...update, seatLimit: 0 },
      { ...update, seatLimit: 1.5 },
      { ...update, storageLimitBytes: -1 },
      { ...update, status: "expired" },
      { ...update, currentPeriodEnd: "2026-02-30T00:00:00Z" },
      { ...update, currentPeriodEnd: "2026-01-01T00:00:00+24:00" },
      { ...update, extra: true },
    ]) {
      expect(validateEntitlementsUpdate(invalid).ok).toBe(false);
    }
    expect(validateEntitlementsResponse({ ...response, extra: true }).ok).toBe(false);
    expect(
      validateEntitlementsResponse({ ...response, usage: { ...response.usage, storageBytes: -1 } })
        .ok,
    ).toBe(false);
    expect(
      validateEntitlementsResponse({
        ...response,
        entitlements: { ...response.entitlements, updatedAt: "no" },
      }).ok,
    ).toBe(false);
  });

  it("requires a valid tenant ID for cloud responses", () => {
    for (const tenantId of [null, "", "   ", "A-team", "ab", "-team"]) {
      expect(
        validateEntitlementsResponse({
          ...response,
          entitlements: { ...response.entitlements, tenantId },
        }).ok,
      ).toBe(false);
    }
    expect(
      validateEntitlementsResponse({
        ...response,
        entitlements: { ...response.entitlements, edition: "self_hosted", tenantId: null },
      }).ok,
    ).toBe(true);
  });
});
