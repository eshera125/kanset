import { describe, expect, it } from "vitest";
import {
  CALENDAR_FEED_TOKEN_LABEL_MAX_LENGTH,
  CALENDAR_MAX_PROJECT_IDS,
  CALENDAR_SUBSCRIPTIONS_MAX_PER_USER,
  validateCalendarFeedTokenLabel,
  validateCalendarFrom,
  validateCalendarProjectIds,
  validateCalendarSubscriptionColor,
  validateCalendarSubscriptionEnabled,
  validateCalendarSubscriptionName,
  validateCalendarSubscriptionUrl,
  validateCalendarTo,
  validateCalendarWorkspaceId,
  type CalendarEventDto,
  type CalendarFeedTokenDto,
  type CalendarSubscriptionDto,
} from "./calendar";

describe("calendar validators", () => {
  it("validates feed token labels", () => {
    expect(validateCalendarFeedTokenLabel(undefined)).toEqual({ ok: true, value: null });
    expect(validateCalendarFeedTokenLabel(null)).toEqual({ ok: true, value: null });
    expect(validateCalendarFeedTokenLabel("   ")).toEqual({ ok: true, value: null });
    expect(validateCalendarFeedTokenLabel("  Laptop ")).toEqual({ ok: true, value: "Laptop" });
    expect(validateCalendarFeedTokenLabel(42).ok).toBe(false);
    expect(
      validateCalendarFeedTokenLabel("a".repeat(CALENDAR_FEED_TOKEN_LABEL_MAX_LENGTH + 1)).ok,
    ).toBe(false);
  });

  it("validates subscription names, urls, colors and enabled flags", () => {
    expect(validateCalendarSubscriptionName("  Work  ")).toEqual({ ok: true, value: "Work" });
    expect(validateCalendarSubscriptionName("").ok).toBe(false);
    expect(validateCalendarSubscriptionName("a".repeat(201)).ok).toBe(false);

    expect(validateCalendarSubscriptionUrl(" https://example.com/cal.ics ")).toEqual({
      ok: true,
      value: "https://example.com/cal.ics",
    });
    expect(validateCalendarSubscriptionUrl("http://example.com/cal.ics").ok).toBe(true);
    expect(validateCalendarSubscriptionUrl("ftp://example.com/cal.ics").ok).toBe(false);
    expect(validateCalendarSubscriptionUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateCalendarSubscriptionUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateCalendarSubscriptionUrl("https://user:pass@example.com/cal.ics").ok).toBe(false);
    expect(validateCalendarSubscriptionUrl("not a url").ok).toBe(false);
    expect(validateCalendarSubscriptionUrl("").ok).toBe(false);
    expect(validateCalendarSubscriptionUrl(`https://example.com/${"a".repeat(2000)}`).ok).toBe(
      false,
    );

    expect(validateCalendarSubscriptionColor(undefined)).toEqual({ ok: true, value: null });
    expect(validateCalendarSubscriptionColor("  ")).toEqual({ ok: true, value: null });
    expect(validateCalendarSubscriptionColor(" #336699 ")).toEqual({
      ok: true,
      value: "#336699",
    });
    expect(validateCalendarSubscriptionColor("a".repeat(33)).ok).toBe(false);
    expect(validateCalendarSubscriptionColor(12).ok).toBe(false);

    expect(validateCalendarSubscriptionEnabled(undefined)).toEqual({ ok: true, value: true });
    expect(validateCalendarSubscriptionEnabled(false)).toEqual({ ok: true, value: false });
    expect(validateCalendarSubscriptionEnabled("yes").ok).toBe(false);

    expect(CALENDAR_SUBSCRIPTIONS_MAX_PER_USER).toBeGreaterThan(0);
  });

  it("validates event query parameters", () => {
    expect(validateCalendarFrom(undefined)).toEqual({ ok: true, value: null });
    expect(validateCalendarFrom("  ")).toEqual({ ok: true, value: null });
    expect(validateCalendarFrom("2026-05-01")).toEqual({ ok: true, value: "2026-05-01" });
    expect(validateCalendarFrom("2026-05-01T10:00:00.000Z")).toEqual({
      ok: true,
      value: "2026-05-01T10:00:00.000Z",
    });
    expect(validateCalendarFrom("2026-02-30").ok).toBe(false);
    expect(validateCalendarFrom("2026-02-30T10:00:00Z").ok).toBe(false);
    expect(validateCalendarFrom("2026-05-01T24:00:00Z").ok).toBe(false);
    expect(validateCalendarFrom("2026-05-01T10:60:00Z").ok).toBe(false);
    expect(validateCalendarFrom("2026-05-01T10:00:00+25:00").ok).toBe(false);
    expect(validateCalendarFrom("2026-05-01T10:00:00+02:00")).toEqual({
      ok: true,
      value: "2026-05-01T10:00:00+02:00",
    });
    expect(validateCalendarFrom("2026-05-01T10:00:00").ok).toBe(false);
    expect(validateCalendarFrom(123).ok).toBe(false);

    expect(validateCalendarTo("2026-06-01")).toEqual({ ok: true, value: "2026-06-01" });
    expect(validateCalendarTo("2026-02-30T10:00:00Z").ok).toBe(false);
    expect(validateCalendarTo("yesterday").ok).toBe(false);

    expect(validateCalendarWorkspaceId(undefined)).toEqual({ ok: true, value: null });
    expect(validateCalendarWorkspaceId(" w1 ")).toEqual({ ok: true, value: "w1" });
    expect(validateCalendarWorkspaceId("")).toEqual({ ok: true, value: null });
    expect(validateCalendarWorkspaceId("a".repeat(101)).ok).toBe(false);

    expect(validateCalendarProjectIds(undefined)).toEqual({ ok: true, value: null });
    expect(validateCalendarProjectIds(" p1, p2 ,p1")).toEqual({
      ok: true,
      value: ["p1", "p2"],
    });
    expect(validateCalendarProjectIds(["p1", "p2"])).toEqual({ ok: true, value: ["p1", "p2"] });
    expect(
      validateCalendarProjectIds(
        Array.from({ length: CALENDAR_MAX_PROJECT_IDS + 1 }, (_, i) => `p${i}`),
      ).ok,
    ).toBe(false);
    expect(validateCalendarProjectIds(12).ok).toBe(false);
  });

  it("models calendar DTO types", () => {
    const token: CalendarFeedTokenDto = {
      id: "ft1",
      userId: "u1",
      label: "Laptop",
      createdAt: "2026-01-01T00:00:00.000Z",
      revokedAt: null,
      lastUsedAt: null,
    };
    const subscription: CalendarSubscriptionDto = {
      id: "sub1",
      userId: "u1",
      name: "Work",
      url: "https://example.com/cal.ics",
      color: "#336699",
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const event: CalendarEventDto = {
      id: "task:t1",
      kind: "task",
      title: "KAN-1 Task",
      start: "2026-05-01T00:00:00.000Z",
      end: "2026-05-02T00:00:00.000Z",
      allDay: true,
      taskId: "t1",
      projectId: "p1",
    };
    expect(token.id).toBe("ft1");
    expect(subscription.enabled).toBe(true);
    expect(event.allDay).toBe(true);
  });
});
