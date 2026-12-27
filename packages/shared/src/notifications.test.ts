import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_DUE_REMINDER_BEFORE_DEFAULT_MINUTES,
  NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES,
  NOTIFICATION_LIST_DEFAULT_LIMIT,
  NOTIFICATION_LIST_MAX_LIMIT,
  validateDueReminderBeforeMinutes,
  validateNotificationEditRequest,
  validateNotificationFlag,
  validateNotificationKind,
  validateNotificationListQuery,
  validateNotificationPreferencesUpdate,
  type NotificationDto,
  type NotificationPreferencesDto,
} from "./notifications";

describe("notification validators", () => {
  it("validates kinds and booleans strictly", () => {
    expect(validateNotificationKind("assignment")).toEqual({ ok: true, value: "assignment" });
    expect(validateNotificationKind("due_reminder")).toEqual({ ok: true, value: "due_reminder" });
    expect(validateNotificationKind("push").ok).toBe(false);
    expect(validateNotificationKind(42).ok).toBe(false);

    expect(validateNotificationFlag(true)).toEqual({ ok: true, value: true });
    expect(validateNotificationFlag(false)).toEqual({ ok: true, value: false });
    expect(validateNotificationFlag("true").ok).toBe(false);
    expect(validateNotificationFlag(1).ok).toBe(false);
    expect(validateNotificationFlag(null).ok).toBe(false);
  });

  it("validates due reminder lead time bounds", () => {
    expect(validateDueReminderBeforeMinutes(0)).toEqual({ ok: true, value: 0 });
    expect(validateDueReminderBeforeMinutes(NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES)).toEqual({
      ok: true,
      value: NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES,
    });
    expect(validateDueReminderBeforeMinutes(-1).ok).toBe(false);
    expect(
      validateDueReminderBeforeMinutes(NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES + 1).ok,
    ).toBe(false);
    expect(validateDueReminderBeforeMinutes(1.5).ok).toBe(false);
    expect(validateDueReminderBeforeMinutes("60").ok).toBe(false);
  });

  it("validates partial preference updates", () => {
    expect(validateNotificationPreferencesUpdate({})).toEqual({ ok: true, value: {} });
    expect(
      validateNotificationPreferencesUpdate({
        inAppAssignment: true,
        emailComment: true,
        dueReminderBeforeMinutes: 30,
      }),
    ).toEqual({
      ok: true,
      value: { inAppAssignment: true, emailComment: true, dueReminderBeforeMinutes: 30 },
    });
    expect(validateNotificationPreferencesUpdate({ inAppMention: "yes" }).ok).toBe(false);
    expect(validateNotificationPreferencesUpdate({ dueReminderBeforeMinutes: 43201 }).ok).toBe(
      false,
    );
    expect(validateNotificationPreferencesUpdate({ inAppAssigment: true }).ok).toBe(false);
    expect(validateNotificationPreferencesUpdate({ in_app_assignment: true }).ok).toBe(false);
    expect(validateNotificationPreferencesUpdate({ extra: true }).ok).toBe(false);
    expect(validateNotificationPreferencesUpdate({ inAppAssignment: undefined })).toEqual({
      ok: true,
      value: {},
    });
  });

  it("validates notification list queries and edit requests", () => {
    expect(validateNotificationListQuery()).toEqual({
      ok: true,
      value: { unreadOnly: false, limit: NOTIFICATION_LIST_DEFAULT_LIMIT, offset: 0 },
    });
    expect(validateNotificationListQuery({ unreadOnly: "true", limit: "10", offset: "5" })).toEqual(
      {
        ok: true,
        value: { unreadOnly: true, limit: 10, offset: 5 },
      },
    );
    expect(validateNotificationListQuery({ unreadOnly: "0" })).toEqual({
      ok: true,
      value: { unreadOnly: false, limit: NOTIFICATION_LIST_DEFAULT_LIMIT, offset: 0 },
    });
    expect(validateNotificationListQuery({ limit: NOTIFICATION_LIST_MAX_LIMIT + 1 }).ok).toBe(
      false,
    );
    expect(validateNotificationListQuery({ limit: 0 }).ok).toBe(false);
    expect(validateNotificationListQuery({ offset: -1 }).ok).toBe(false);
    expect(validateNotificationListQuery({ unreadOnly: "maybe" }).ok).toBe(false);

    expect(validateNotificationEditRequest({ read: true })).toEqual({
      ok: true,
      value: { read: true },
    });
    expect(validateNotificationEditRequest({ read: "true" }).ok).toBe(false);
    expect(validateNotificationEditRequest({}).ok).toBe(false);
  });

  it("exposes defaults and DTO shapes", () => {
    expect(NOTIFICATION_DUE_REMINDER_BEFORE_DEFAULT_MINUTES).toBe(60);
    const preferences: NotificationPreferencesDto = {
      userId: "u1",
      inAppAssignment: false,
      emailAssignment: false,
      inAppMention: false,
      emailMention: false,
      inAppComment: false,
      emailComment: false,
      inAppDueReminder: false,
      emailDueReminder: false,
      dueReminderBeforeMinutes: 60,
      updatedAt: null,
    };
    expect(preferences.inAppAssignment).toBe(false);
    const notification: NotificationDto = {
      id: "n1",
      kind: "mention",
      title: "You were mentioned",
      body: "Body",
      data: { taskId: "t1" },
      readAt: null,
      createdAt: "2026-05-01T00:00:00.000Z",
      emailStatus: null,
    };
    expect(notification.kind).toBe("mention");
  });
});
