import { describe, expect, it } from "vitest";
import type { NotificationDto, NotificationPreferencesDto } from "@kanset/shared";
import { formatDateTime } from "./format";
import {
  NOTIFICATION_PAGE_SIZE,
  appendNotificationPage,
  applyMarkAllRead,
  applyNotificationMutation,
  buildNotificationPreferencesPatch,
  buildNotificationsQuery,
  canStartLoadMoreNotifications,
  canStartMarkAllRead,
  canStartNotificationMutation,
  clampUnreadCount,
  collectNewerNotificationUpdates,
  consumeNotificationMutationGroupReload,
  countUnreadNotifications,
  createNotificationMutationGroup,
  filterNotifications,
  finishNotificationMutationInGroup,
  formatNotificationAbsoluteTime,
  formatNotificationTime,
  formatUnreadBadge,
  getNextNotificationOffset,
  hasMissingNotificationUpdates,
  hasMoreNotifications,
  hasNotificationPreferencesPatch,
  isNotificationUnread,
  markNotificationsReadLocally,
  mergeNotificationPage,
  notificationBellAriaLabel,
  notificationBodyText,
  notificationKindLabel,
  notificationKindMeta,
  notificationSettingsDraftFromDto,
  notificationTitleText,
  parseDueReminderMinutesInput,
  parseNotificationData,
  prepareNotifications,
  reconcileNotificationListResponse,
  replaceNotification,
  resolveNotificationControlAvailability,
  resolveNotificationEmptyState,
  resolveNotificationNavigation,
  resolveNotificationNavigationAction,
  resolveNotificationUnreadOnlyAfterError,
  resolveProjectSelectionAfterLoad,
  safeNotificationText,
  sortNotifications,
  startNotificationMutationInGroup,
  validateNotificationSettingsDraft,
  type NotificationListState,
  type NotificationSettingsDraft,
  type PendingNotificationUpdate,
} from "./notifications";

const makeNotification = (overrides: Partial<NotificationDto> = {}): NotificationDto => ({
  id: "n-1",
  kind: "assignment",
  title: "Вам назначена задача",
  body: "Задача назначена.",
  data: { taskId: "t-1", projectId: "p-1", workspaceId: "w-1" },
  readAt: null,
  createdAt: "2026-12-27T10:00:00.000Z",
  emailStatus: null,
  ...overrides,
});

const makePreferences = (
  overrides: Partial<NotificationPreferencesDto> = {},
): NotificationPreferencesDto => ({
  userId: "u-1",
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
  ...overrides,
});

const baseDraft = (): NotificationSettingsDraft =>
  notificationSettingsDraftFromDto(makePreferences());

const makeDraft = (
  overrides: Partial<NotificationSettingsDraft> = {},
): NotificationSettingsDraft => {
  return { ...baseDraft(), ...overrides };
};

describe("notification kind metadata", () => {
  it("maps known kinds to labels, icons and tones", () => {
    expect(notificationKindLabel("assignment")).toBe("Назначение");
    expect(notificationKindMeta("assignment").icon).toBe("→");
    expect(notificationKindMeta("assignment").tone).toBe("assignment");

    expect(notificationKindLabel("mention")).toBe("Упоминание");
    expect(notificationKindMeta("mention").icon).toBe("@");
    expect(notificationKindMeta("mention").tone).toBe("mention");

    expect(notificationKindLabel("comment")).toBe("Комментарий");
    expect(notificationKindMeta("comment").icon).toBe("✎");
    expect(notificationKindMeta("comment").tone).toBe("comment");

    expect(notificationKindLabel("due_reminder")).toBe("Напоминание о сроке");
    expect(notificationKindMeta("due_reminder").icon).toBe("!");
    expect(notificationKindMeta("due_reminder").tone).toBe("due_reminder");
  });

  it("falls back safely for unknown kinds", () => {
    expect(notificationKindLabel("unknown_kind")).toBe("Уведомление");
    expect(notificationKindMeta("unknown_kind")).toEqual({
      label: "Уведомление",
      icon: "•",
      tone: "unknown",
    });
  });
});

describe("notification time formatting", () => {
  const now = new Date("2026-12-27T12:00:00.000Z");

  it("formats relative time for recent notifications", () => {
    expect(formatNotificationTime("2026-12-27T12:00:00.000Z", now)).toBe("только что");
    expect(formatNotificationTime("2026-12-27T11:59:30.000Z", now)).toBe("только что");
    expect(formatNotificationTime("2026-12-27T11:59:00.000Z", now)).toBe("1 мин назад");
    expect(formatNotificationTime("2026-12-27T11:15:00.000Z", now)).toBe("45 мин назад");
    expect(formatNotificationTime("2026-12-27T09:00:00.000Z", now)).toBe("3 ч назад");
    expect(formatNotificationTime("2026-12-27T12:10:00.000Z", now)).toBe("только что");
  });

  it("formats relative days and falls back to absolute dates", () => {
    expect(formatNotificationTime("2026-12-26T12:00:00.000Z", now)).toBe("1 день назад");
    expect(formatNotificationTime("2026-12-25T12:00:00.000Z", now)).toBe("2 дня назад");
    expect(formatNotificationTime("2026-12-22T12:00:00.000Z", now)).toBe("5 дней назад");
    expect(formatNotificationTime("2026-12-20T12:00:00.000Z", now)).toBe(
      formatDateTime("2026-12-20T12:00:00.000Z"),
    );
  });

  it("handles invalid and absolute timestamps", () => {
    expect(formatNotificationTime("not-a-date", now)).toBe("not-a-date");
    expect(formatNotificationTime("   ", now)).toBe("—");
    expect(formatNotificationAbsoluteTime("not-a-date")).toBe("not-a-date");
    expect(formatNotificationAbsoluteTime("   ")).toBe("—");
    expect(formatNotificationAbsoluteTime("2026-12-20T12:00:00.000Z")).toBe(
      formatDateTime("2026-12-20T12:00:00.000Z"),
    );
  });
});

describe("notification data parsing and navigation", () => {
  const emptyTarget = { taskId: null, projectId: null, workspaceId: null };

  it("extracts and trims safe ids from notification data", () => {
    const parsed = parseNotificationData({ taskId: " t-1 ", projectId: "p-1", workspaceId: "w-1" });
    expect(parsed.taskId).toBe("t-1");
    expect(parsed.projectId).toBe("p-1");
    expect(parsed.workspaceId).toBe("w-1");
  });

  it("ignores invalid or unsafe notification data safely", () => {
    expect(parseNotificationData(null)).toEqual(emptyTarget);
    expect(parseNotificationData("bad")).toEqual(emptyTarget);
    expect(parseNotificationData([1, 2])).toEqual(emptyTarget);
    expect(parseNotificationData({ taskId: 42, projectId: "   ", workspaceId: ["w-1"] })).toEqual(
      emptyTarget,
    );
    expect(parseNotificationData({ taskId: "x".repeat(201) })).toEqual(emptyTarget);
  });

  it("resolves task navigation before project navigation", () => {
    const taskNav = resolveNotificationNavigation({ taskId: "t-1", projectId: "p-1" });
    expect(taskNav.kind).toBe("task");
    if (taskNav.kind === "task") {
      expect(taskNav.taskId).toBe("t-1");
      expect(taskNav.projectId).toBe("p-1");
      expect(taskNav.workspaceId).toBeNull();
    }

    const fallback = resolveNotificationNavigation({ taskId: 42, projectId: " p-1 " });
    expect(fallback).toEqual({ kind: "project", projectId: "p-1", workspaceId: null });

    const projectNav = resolveNotificationNavigation({ projectId: " p-1 ", workspaceId: "w-1" });
    expect(projectNav).toEqual({ kind: "project", projectId: "p-1", workspaceId: "w-1" });

    const invalidNav = resolveNotificationNavigation({ taskId: 42, projectId: "  " });
    expect(invalidNav).toEqual({ kind: "none" });
  });
});

describe("notification list helpers", () => {
  const older = makeNotification({
    id: "n-old",
    createdAt: "2026-12-26T10:00:00.000Z",
    readAt: "2026-12-26T11:00:00.000Z",
  });
  const newer = makeNotification({ id: "n-new", createdAt: "2026-12-27T10:00:00.000Z" });

  it("counts and filters unread notifications", () => {
    expect(isNotificationUnread(older)).toBe(false);
    expect(isNotificationUnread(newer)).toBe(true);
    expect(countUnreadNotifications([older, newer])).toBe(1);
    expect(countUnreadNotifications([older])).toBe(0);

    const all = filterNotifications([older, newer]);
    expect(all.map((item) => item.id)).toEqual(["n-old", "n-new"]);
    const unread = filterNotifications([older, newer], { unreadOnly: true });
    expect(unread.map((item) => item.id)).toEqual(["n-new"]);
  });

  it("sorts by date descending and handles invalid timestamps", () => {
    const invalid = makeNotification({ id: "n-invalid", createdAt: "not-a-date" });
    const sorted = sortNotifications([invalid, older, newer]);
    expect(sorted.map((item) => item.id)).toEqual(["n-new", "n-old", "n-invalid"]);
    const prepared = prepareNotifications([older, newer], { unreadOnly: true });
    expect(prepared.map((item) => item.id)).toEqual(["n-new"]);
  });

  it("appends pages, replaces items and marks notifications read locally", () => {
    const appended = appendNotificationPage([newer], [newer, older]);
    expect(appended.map((item) => item.id)).toEqual(["n-new", "n-old"]);

    const readNotification = { ...newer, readAt: "2026-12-27T11:00:00.000Z" };
    const replaced = replaceNotification([newer, older], readNotification);
    expect(replaced[0]?.readAt).toBe("2026-12-27T11:00:00.000Z");
    expect(replaced[1]).toBe(older);

    const marked = markNotificationsReadLocally([newer, older], "2026-12-27T12:00:00.000Z");
    expect(marked[0]?.readAt).toBe("2026-12-27T12:00:00.000Z");
    expect(marked[1]?.readAt).toBe("2026-12-26T11:00:00.000Z");
  });

  it("formats unread counters and badge values", () => {
    expect(clampUnreadCount(-3)).toBe(0);
    expect(clampUnreadCount(2.9)).toBe(2);
    expect(clampUnreadCount(Number.NaN)).toBe(0);
    expect(clampUnreadCount("5")).toBe(0);
    expect(formatUnreadBadge(0)).toBeNull();
    expect(formatUnreadBadge(7)).toBe("7");
    expect(formatUnreadBadge(99)).toBe("99");
    expect(formatUnreadBadge(100)).toBe("99+");
    expect(notificationBellAriaLabel(0)).toBe("Уведомления");
    expect(notificationBellAriaLabel(3)).toBe("Уведомления, непрочитанных: 3");
  });

  it("builds list query parameters with limits and offsets", () => {
    const defaults = buildNotificationsQuery();
    expect(defaults.get("unreadOnly")).toBeNull();
    expect(defaults.get("limit")).toBe(String(NOTIFICATION_PAGE_SIZE));
    expect(defaults.get("offset")).toBe("0");

    const filtered = buildNotificationsQuery({ unreadOnly: true, limit: 500, offset: -5 });
    expect(filtered.get("unreadOnly")).toBe("true");
    expect(filtered.get("limit")).toBe("100");
    expect(filtered.get("offset")).toBe("0");

    const clamped = buildNotificationsQuery({ unreadOnly: false, limit: 0, offset: 12.8 });
    expect(clamped.get("unreadOnly")).toBeNull();
    expect(clamped.get("limit")).toBe("1");
    expect(clamped.get("offset")).toBe("12");
  });
});

describe("notification settings draft and patch", () => {
  const prefs = makePreferences({
    inAppMention: true,
    emailComment: true,
    dueReminderBeforeMinutes: 120,
    updatedAt: "2026-12-27T10:00:00.000Z",
  });

  it("builds a draft from preferences with opt-in defaults off", () => {
    const defaultDraft = baseDraft();
    expect(defaultDraft.inAppAssignment).toBe(false);
    expect(defaultDraft.emailAssignment).toBe(false);
    expect(defaultDraft.inAppMention).toBe(false);
    expect(defaultDraft.emailMention).toBe(false);
    expect(defaultDraft.inAppComment).toBe(false);
    expect(defaultDraft.emailComment).toBe(false);
    expect(defaultDraft.inAppDueReminder).toBe(false);
    expect(defaultDraft.emailDueReminder).toBe(false);
    expect(defaultDraft.dueReminderBeforeMinutes).toBe("60");

    const draft = notificationSettingsDraftFromDto(prefs);
    expect(draft.inAppMention).toBe(true);
    expect(draft.emailComment).toBe(true);
    expect(draft.dueReminderBeforeMinutes).toBe("120");
  });

  it("validates due reminder minutes boundaries and invalid input", () => {
    expect(parseDueReminderMinutesInput("0")).toEqual({ ok: true, value: 0 });
    expect(parseDueReminderMinutesInput("43200")).toEqual({ ok: true, value: 43200 });
    expect(parseDueReminderMinutesInput(" 90 ")).toEqual({ ok: true, value: 90 });
    expect(parseDueReminderMinutesInput(60)).toEqual({ ok: true, value: 60 });

    for (const invalid of ["", "  ", "-1", "1.5", "abc", "43201", "999999999999999999999"]) {
      expect(parseDueReminderMinutesInput(invalid)).toEqual({
        ok: false,
        error: "notification_due_reminder_before_minutes_invalid",
      });
    }
    for (const invalid of [-1, 43201, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(parseDueReminderMinutesInput(invalid)).toEqual({
        ok: false,
        error: "notification_due_reminder_before_minutes_invalid",
      });
    }
  });

  it("validates drafts into typed settings values", () => {
    const validated = validateNotificationSettingsDraft({
      ...notificationSettingsDraftFromDto(prefs),
      inAppDueReminder: true,
      dueReminderBeforeMinutes: " 30 ",
    });
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.value.inAppDueReminder).toBe(true);
      expect(validated.value.dueReminderBeforeMinutes).toBe(30);
      expect(validated.value.inAppMention).toBe(true);
    }

    const invalidDraft = validateNotificationSettingsDraft(
      makeDraft({ dueReminderBeforeMinutes: "43201" }),
    );
    expect(invalidDraft).toEqual({
      ok: false,
      error: "notification_due_reminder_before_minutes_invalid",
    });
  });

  it("builds a patch with only changed preference fields", () => {
    const unchanged = validateNotificationSettingsDraft(notificationSettingsDraftFromDto(prefs));
    expect(unchanged.ok).toBe(true);
    if (!unchanged.ok) {
      return;
    }
    expect(buildNotificationPreferencesPatch(prefs, unchanged.value)).toEqual({});
    expect(hasNotificationPreferencesPatch({})).toBe(false);

    const changed = validateNotificationSettingsDraft({
      ...notificationSettingsDraftFromDto(prefs),
      inAppAssignment: true,
      inAppMention: false,
      emailDueReminder: true,
      dueReminderBeforeMinutes: "15",
    });
    expect(changed.ok).toBe(true);
    if (changed.ok) {
      const patch = buildNotificationPreferencesPatch(prefs, changed.value);
      expect(patch).toEqual({
        inAppAssignment: true,
        inAppMention: false,
        emailDueReminder: true,
        dueReminderBeforeMinutes: 15,
      });
      expect(hasNotificationPreferencesPatch(patch)).toBe(true);
    }
  });

  it("returns all fields when there is no baseline preferences", () => {
    const defaults = validateNotificationSettingsDraft(
      makeDraft({ dueReminderBeforeMinutes: "0" }),
    );
    expect(defaults.ok).toBe(true);
    if (defaults.ok) {
      expect(buildNotificationPreferencesPatch(null, defaults.value)).toEqual({
        inAppAssignment: false,
        emailAssignment: false,
        inAppMention: false,
        emailMention: false,
        inAppComment: false,
        emailComment: false,
        inAppDueReminder: false,
        emailDueReminder: false,
        dueReminderBeforeMinutes: 0,
      });
    }
  });
});

describe("safe notification text", () => {
  it("keeps text as plain strings without interpreting markup", () => {
    const html = "<img src=x onerror=alert(1)>";
    expect(safeNotificationText(html)).toBe(html);
    expect(safeNotificationText("  hi  ")).toBe("hi");
    expect(safeNotificationText("   ", "fallback")).toBe("fallback");
    expect(safeNotificationText(42, "fallback")).toBe("fallback");
    expect(safeNotificationText("<script>alert(1)</script>")).toBe("<script>alert(1)</script>");
    expect(notificationTitleText({ title: "  " })).toBe("Уведомление");
    expect(notificationBodyText({ body: " <b>text</b> " })).toBe("<b>text</b>");
    expect(notificationBodyText({ body: "   " })).toBe("");
  });
});

describe("notification concurrency and filter error regressions", () => {
  const unread = makeNotification({
    id: "n-1",
    createdAt: "2026-12-27T10:00:00.000Z",
    readAt: null,
  });
  const read = makeNotification({
    id: "n-1",
    createdAt: "2026-12-27T10:00:00.000Z",
    readAt: "2026-12-27T11:00:00.000Z",
  });
  const secondUnread = makeNotification({
    id: "n-2",
    createdAt: "2026-12-27T09:00:00.000Z",
    readAt: null,
  });

  it("applies PATCH result after a stale GET already overwrote the list", () => {
    const staleSnapshot = reconcileNotificationListResponse(
      { notifications: [unread, secondUnread], total: 2, unreadCount: 2 },
      false,
    );
    const next = applyNotificationMutation(staleSnapshot, read);

    expect(next.notifications.find((item) => item.id === "n-1")?.readAt).toBe(read.readAt);
    expect(next.unreadCount).toBe(1);
    expect(next.total).toBe(2);
  });

  it("reconciles stale GET responses that finish after a newer PATCH", () => {
    const updates = new Map<string, PendingNotificationUpdate>([
      ["n-1", { version: 2, notification: read }],
    ]);
    const newer = collectNewerNotificationUpdates(updates, 1);

    const allView = reconcileNotificationListResponse(
      { notifications: [unread, secondUnread], total: 2, unreadCount: 2 },
      false,
      newer,
    );
    expect(allView.notifications.find((item) => item.id === "n-1")?.readAt).toBe(read.readAt);
    expect(allView.unreadCount).toBe(1);

    const unreadView = reconcileNotificationListResponse(
      { notifications: [unread, secondUnread], total: 2, unreadCount: 2 },
      true,
      newer,
    );
    expect(unreadView.notifications.map((item) => item.id)).toEqual(["n-2"]);
    expect(unreadView.total).toBe(1);
    expect(unreadView.unreadCount).toBe(1);
  });

  it("does not double-decrement when GET already includes the PATCH result", () => {
    const updates = new Map<string, PendingNotificationUpdate>([
      ["n-1", { version: 2, notification: read }],
    ]);
    const newer = collectNewerNotificationUpdates(updates, 1);

    const freshAll = reconcileNotificationListResponse(
      { notifications: [read, secondUnread], total: 2, unreadCount: 1 },
      false,
      newer,
    );
    expect(freshAll.unreadCount).toBe(1);
    expect(freshAll.total).toBe(2);

    const freshUnread = reconcileNotificationListResponse(
      { notifications: [secondUnread], total: 1, unreadCount: 1 },
      true,
      newer,
    );
    expect(freshUnread.notifications.map((item) => item.id)).toEqual(["n-2"]);
    expect(freshUnread.total).toBe(1);
    expect(freshUnread.unreadCount).toBe(1);
  });

  it("re-applies newer updates on loadMore and preserves counters when stale", () => {
    const current: NotificationListState = {
      notifications: [secondUnread],
      total: 2,
      unreadCount: 1,
      unreadOnly: true,
    };
    const thirdUnread = makeNotification({
      id: "n-3",
      createdAt: "2026-12-27T08:00:00.000Z",
      readAt: null,
    });
    const merged = mergeNotificationPage(
      current,
      { notifications: [unread, thirdUnread], total: 3, unreadCount: 3 },
      [read],
      false,
    );

    expect(merged.notifications.map((item) => item.id)).toEqual(["n-2", "n-3"]);
    expect(merged.total).toBe(2);
    expect(merged.unreadCount).toBe(1);
  });

  it("blocks mark-all-read while an individual PATCH is pending", () => {
    expect(
      canStartMarkAllRead({
        loading: false,
        readAllPending: false,
        pendingCount: 1,
        unreadCount: 3,
      }),
    ).toBe(false);
    expect(
      canStartMarkAllRead({
        loading: false,
        readAllPending: true,
        pendingCount: 0,
        unreadCount: 3,
      }),
    ).toBe(false);
    expect(
      canStartMarkAllRead({
        loading: true,
        readAllPending: false,
        pendingCount: 0,
        unreadCount: 3,
      }),
    ).toBe(false);
    expect(
      canStartMarkAllRead({
        loading: false,
        readAllPending: false,
        pendingCount: 0,
        unreadCount: 0,
      }),
    ).toBe(false);
    expect(
      canStartMarkAllRead({
        loading: false,
        readAllPending: false,
        pendingCount: 0,
        unreadCount: 2,
      }),
    ).toBe(true);
  });

  it("marks visible notifications read or clears filtered list on mark-all-read", () => {
    const readAt = "2026-12-27T12:00:00.000Z";
    const allState = applyMarkAllRead(
      { notifications: [unread, read], total: 2, unreadCount: 1, unreadOnly: false },
      0,
      readAt,
    );
    expect(allState.notifications.map((item) => item.readAt)).toEqual([readAt, read.readAt]);
    expect(allState.total).toBe(2);
    expect(allState.unreadCount).toBe(0);

    const unreadState = applyMarkAllRead(
      { notifications: [unread], total: 1, unreadCount: 1, unreadOnly: true },
      0,
      readAt,
    );
    expect(unreadState.notifications).toEqual([]);
    expect(unreadState.total).toBe(0);
    expect(unreadState.unreadCount).toBe(0);
  });

  it("rolls back filter state to match the retained list after a filter switch error", () => {
    expect(resolveNotificationUnreadOnlyAfterError(false, false)).toBe(false);
    expect(resolveNotificationUnreadOnlyAfterError(true, true)).toBe(true);
    expect(resolveNotificationUnreadOnlyAfterError(true)).toBe(true);
  });

  it("re-applies a read-to-unread toggle over an intermediate GET snapshot", () => {
    const revertedUnread = makeNotification({
      id: "n-1",
      createdAt: "2026-12-27T10:00:00.000Z",
      readAt: null,
    });
    const updates = new Map<string, PendingNotificationUpdate>([
      ["n-1", { version: 3, notification: revertedUnread }],
    ]);
    const newer = collectNewerNotificationUpdates(updates, 1);

    const reconciled = reconcileNotificationListResponse(
      { notifications: [read], total: 1, unreadCount: 0 },
      false,
      newer,
    );
    expect(reconciled.notifications[0]?.readAt).toBeNull();
    expect(reconciled.unreadCount).toBe(1);
  });

  it("flags missing PATCH record when switching to unreadOnly during read-to-unread", () => {
    const revertedUnread = makeNotification({
      id: "n-1",
      createdAt: "2026-12-27T10:00:00.000Z",
      readAt: null,
    });
    const updates = new Map<string, PendingNotificationUpdate>([
      ["n-1", { version: 2, notification: revertedUnread }],
    ]);
    const newer = collectNewerNotificationUpdates(updates, 1);
    const staleUnreadResponse = {
      notifications: [secondUnread],
      total: 1,
      unreadCount: 1,
    };

    const reconciled = reconcileNotificationListResponse(staleUnreadResponse, true, newer);
    expect(reconciled.notifications.map((item) => item.id)).toEqual(["n-2"]);
    expect(reconciled.total).toBe(1);
    expect(reconciled.unreadCount).toBe(1);
    expect(hasMissingNotificationUpdates(staleUnreadResponse.notifications, newer)).toBe(true);
    expect(hasMissingNotificationUpdates([revertedUnread, secondUnread], newer)).toBe(false);
    expect(hasMissingNotificationUpdates(staleUnreadResponse.notifications, [])).toBe(false);
  });

  it("mutually blocks pagination and individual PATCH and uses updated offset", () => {
    expect(
      canStartNotificationMutation({
        id: "n-1",
        pendingIds: new Set(),
        readAllPending: false,
        loadingMore: true,
      }),
    ).toBe(false);
    expect(
      canStartNotificationMutation({
        id: "n-1",
        pendingIds: new Set(["n-1"]),
        readAllPending: false,
        loadingMore: false,
      }),
    ).toBe(false);
    expect(
      canStartNotificationMutation({
        id: "n-1",
        pendingIds: new Set(["n-2"]),
        readAllPending: true,
        loadingMore: false,
      }),
    ).toBe(false);
    expect(
      canStartNotificationMutation({
        id: "n-1",
        pendingIds: new Set(["n-2"]),
        readAllPending: false,
        loadingMore: false,
      }),
    ).toBe(true);

    expect(
      canStartLoadMoreNotifications({
        loading: false,
        loadingMore: false,
        readAllPending: false,
        pendingCount: 1,
      }),
    ).toBe(false);
    expect(
      canStartLoadMoreNotifications({
        loading: true,
        loadingMore: false,
        readAllPending: false,
        pendingCount: 0,
      }),
    ).toBe(false);
    expect(
      canStartLoadMoreNotifications({
        loading: false,
        loadingMore: true,
        readAllPending: false,
        pendingCount: 0,
      }),
    ).toBe(false);
    expect(
      canStartLoadMoreNotifications({
        loading: false,
        loadingMore: false,
        readAllPending: true,
        pendingCount: 0,
      }),
    ).toBe(false);
    expect(
      canStartLoadMoreNotifications({
        loading: false,
        loadingMore: false,
        readAllPending: false,
        pendingCount: 0,
      }),
    ).toBe(true);

    const thirdUnread = makeNotification({
      id: "n-3",
      createdAt: "2026-12-27T08:00:00.000Z",
      readAt: null,
    });
    const fourthUnread = makeNotification({
      id: "n-4",
      createdAt: "2026-12-27T07:00:00.000Z",
      readAt: null,
    });
    const afterRead = applyNotificationMutation(
      { notifications: [unread, secondUnread], total: 4, unreadCount: 4, unreadOnly: true },
      read,
    );
    expect(afterRead.notifications.map((item) => item.id)).toEqual(["n-2"]);
    expect(afterRead.notifications.length).toBe(1);
    const serverUnread = [secondUnread, thirdUnread, fourthUnread];
    const nextQuery = buildNotificationsQuery({
      unreadOnly: true,
      offset: afterRead.notifications.length,
    });
    const nextOffset = Number(nextQuery.get("offset"));
    const nextPage = serverUnread.slice(nextOffset, nextOffset + 1);
    const merged = mergeNotificationPage(afterRead, {
      notifications: nextPage,
      total: serverUnread.length,
      unreadCount: serverUnread.length,
    });
    expect(nextOffset).toBe(1);
    expect(merged.notifications.map((item) => item.id)).toEqual(["n-2", "n-3"]);
  });

  it("stops pagination with stalled state when a page adds no new records", () => {
    const firstPage = reconcileNotificationListResponse(
      { notifications: [unread, secondUnread], total: 4, unreadCount: 4 },
      false,
    );
    expect(getNextNotificationOffset(firstPage)).toBe(2);
    expect(hasMoreNotifications(firstPage)).toBe(true);
    expect(firstPage.paginationStalled).toBe(false);

    const duplicatePage = mergeNotificationPage(firstPage, {
      notifications: [unread, secondUnread],
      total: 6,
      unreadCount: 6,
    });
    expect(duplicatePage.notifications.map((item) => item.id)).toEqual(["n-1", "n-2"]);
    expect(getNextNotificationOffset(duplicatePage)).toBe(4);
    expect(hasMoreNotifications(duplicatePage)).toBe(false);
    expect(duplicatePage.paginationStalled).toBe(true);

    const emptyPage = mergeNotificationPage(firstPage, {
      notifications: [],
      total: 4,
      unreadCount: 4,
    });
    expect(getNextNotificationOffset(emptyPage)).toBe(2);
    expect(hasMoreNotifications(emptyPage)).toBe(false);
    expect(emptyPage.paginationStalled).toBe(true);
  });

  it("advances offset by received rows on partial overlap", () => {
    const third = makeNotification({
      id: "n-3",
      createdAt: "2026-12-27T08:00:00.000Z",
      readAt: null,
    });
    const fourth = makeNotification({
      id: "n-4",
      createdAt: "2026-12-27T07:00:00.000Z",
      readAt: null,
    });
    const firstPage = reconcileNotificationListResponse(
      { notifications: [unread, secondUnread], total: 4, unreadCount: 4 },
      false,
    );
    const partialPage = mergeNotificationPage(firstPage, {
      notifications: [secondUnread, third],
      total: 5,
      unreadCount: 5,
    });
    expect(partialPage.notifications.map((item) => item.id)).toEqual(["n-1", "n-2", "n-3"]);
    expect(getNextNotificationOffset(partialPage)).toBe(4);
    expect(hasMoreNotifications(partialPage)).toBe(true);
    expect(partialPage.paginationStalled).toBe(false);

    const finalPage = mergeNotificationPage(partialPage, {
      notifications: [fourth],
      total: 5,
      unreadCount: 5,
    });
    expect(finalPage.notifications.map((item) => item.id)).toEqual(["n-1", "n-2", "n-3", "n-4"]);
    expect(getNextNotificationOffset(finalPage)).toBe(5);
    expect(hasMoreNotifications(finalPage)).toBe(false);
    expect(finalPage.paginationStalled).toBe(true);
  });

  it("stops pagination when initial page is empty despite non-zero total", () => {
    const emptyInitial = reconcileNotificationListResponse(
      { notifications: [], total: 3, unreadCount: 3 },
      false,
    );
    expect(getNextNotificationOffset(emptyInitial)).toBe(0);
    expect(hasMoreNotifications(emptyInitial)).toBe(false);
    expect(emptyInitial.paginationStalled).toBe(true);
  });

  it("adjusts nextOffset when marking unread item read in unreadOnly list", () => {
    const third = makeNotification({
      id: "n-3",
      createdAt: "2026-12-27T08:00:00.000Z",
      readAt: null,
    });
    const fourth = makeNotification({
      id: "n-4",
      createdAt: "2026-12-27T07:00:00.000Z",
      readAt: null,
    });
    const firstPage = reconcileNotificationListResponse(
      { notifications: [unread, secondUnread], total: 4, unreadCount: 4 },
      true,
    );
    expect(getNextNotificationOffset(firstPage)).toBe(2);

    const afterRead = applyNotificationMutation(firstPage, read);
    expect(afterRead.notifications.map((item) => item.id)).toEqual(["n-2"]);
    expect(afterRead.total).toBe(3);
    expect(getNextNotificationOffset(afterRead)).toBe(1);
    expect(hasMoreNotifications(afterRead)).toBe(true);

    const nextPage = mergeNotificationPage(afterRead, {
      notifications: [third, fourth],
      total: 3,
      unreadCount: 3,
    });
    expect(nextPage.notifications.map((item) => item.id)).toEqual(["n-2", "n-3", "n-4"]);
    expect(getNextNotificationOffset(nextPage)).toBe(3);
    expect(hasMoreNotifications(nextPage)).toBe(false);
    expect(nextPage.paginationStalled).toBe(false);
  });

  it("triggers reload on filter switch GET when newer PATCH record is absent", () => {
    const revertedUnread = makeNotification({
      id: "n-1",
      createdAt: "2026-12-27T10:00:00.000Z",
      readAt: null,
    });
    const updates = new Map<string, PendingNotificationUpdate>([
      ["n-1", { version: 2, notification: revertedUnread }],
    ]);
    const newer = collectNewerNotificationUpdates(updates, 1);
    const response = { notifications: [secondUnread], total: 1, unreadCount: 1 };
    const missingUpdates = hasMissingNotificationUpdates(response.notifications, newer);
    expect(missingUpdates).toBe(true);

    const followUp = consumeNotificationMutationGroupReload(createNotificationMutationGroup(), {
      missingUpdates,
      readAllPending: false,
    });
    expect(followUp.shouldReload).toBe(true);
    expect(followUp.preserveError).toBe(false);
  });

  it("preserves error across parallel PATCH group when a later success triggers reload", () => {
    const first = startNotificationMutationInGroup(createNotificationMutationGroup(), "n-1");
    expect(first.clearError).toBe(true);

    const second = startNotificationMutationInGroup(first.group, "n-2");
    expect(second.clearError).toBe(false);
    expect(second.group.pendingIds.size).toBe(2);

    const failedFirst = finishNotificationMutationInGroup(second.group, "n-1", {
      failed: true,
      needsReload: false,
      readAllPending: false,
      loading: false,
    });
    expect(failedFirst.shouldReload).toBe(false);
    expect(failedFirst.preserveError).toBe(true);
    expect(failedFirst.group.hasError).toBe(true);

    const third = startNotificationMutationInGroup(failedFirst.group, "n-3");
    expect(third.clearError).toBe(false);
    expect(third.group.hasError).toBe(true);

    const succeededSecond = finishNotificationMutationInGroup(third.group, "n-2", {
      failed: false,
      needsReload: true,
      readAllPending: false,
      loading: false,
    });
    expect(succeededSecond.shouldReload).toBe(false);
    expect(succeededSecond.group.needsReload).toBe(true);
    expect(succeededSecond.group.hasError).toBe(true);

    const succeededThird = finishNotificationMutationInGroup(succeededSecond.group, "n-3", {
      failed: false,
      needsReload: false,
      readAllPending: false,
      loading: false,
    });
    expect(succeededThird.shouldReload).toBe(true);
    expect(succeededThird.preserveError).toBe(true);
    expect(succeededThird.group.pendingIds.size).toBe(0);
    expect(succeededThird.group.needsReload).toBe(false);
    expect(succeededThird.group.hasError).toBe(false);

    const nextGroup = startNotificationMutationInGroup(succeededThird.group, "n-4");
    expect(nextGroup.clearError).toBe(true);
    expect(nextGroup.group.hasError).toBe(false);
  });

  it("preserves error when reload is deferred until an in-flight GET completes", () => {
    const first = startNotificationMutationInGroup(createNotificationMutationGroup(), "n-1");
    const second = startNotificationMutationInGroup(first.group, "n-2");

    const failedFirst = finishNotificationMutationInGroup(second.group, "n-1", {
      failed: true,
      needsReload: false,
      readAllPending: false,
      loading: true,
    });
    const succeededSecond = finishNotificationMutationInGroup(failedFirst.group, "n-2", {
      failed: false,
      needsReload: true,
      readAllPending: false,
      loading: true,
    });
    expect(succeededSecond.shouldReload).toBe(false);
    expect(succeededSecond.group.needsReload).toBe(true);
    expect(succeededSecond.group.hasError).toBe(true);

    const followUp = consumeNotificationMutationGroupReload(succeededSecond.group, {
      missingUpdates: false,
      readAllPending: false,
      requestPreserveError: false,
    });
    expect(followUp.shouldReload).toBe(true);
    expect(followUp.preserveError).toBe(true);
    expect(followUp.group.needsReload).toBe(false);
    expect(followUp.group.hasError).toBe(false);
  });

  it("preserves group error when a lone failed PATCH finishes during an in-flight GET", () => {
    const started = startNotificationMutationInGroup(createNotificationMutationGroup(), "n-1");
    const failed = finishNotificationMutationInGroup(started.group, "n-1", {
      failed: true,
      needsReload: false,
      readAllPending: false,
      loading: true,
    });
    expect(failed.group.hasError).toBe(true);

    const followUp = consumeNotificationMutationGroupReload(failed.group, {
      missingUpdates: true,
      readAllPending: false,
      requestPreserveError: false,
    });
    expect(followUp.shouldReload).toBe(true);
    expect(followUp.preserveError).toBe(true);
  });
});

describe("resolveNotificationNavigationAction", () => {
  const workspaces = [{ id: "w-1" }, { id: "w-2" }];
  const projects = [{ id: "p-1" }, { id: "p-2" }];

  it("keeps current mode and reports unavailable for inaccessible projectId only", () => {
    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "project", projectId: "p-missing", workspaceId: null },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "notes",
      }),
    ).toEqual({ kind: "unavailable", message: "Проект недоступен." });

    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "project", projectId: "p-missing", workspaceId: "w-1" },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "project",
      }),
    ).toEqual({ kind: "unavailable", message: "Проект недоступен." });

    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "project", projectId: "p-2", workspaceId: "w-missing" },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "my-tasks",
      }),
    ).toEqual({ kind: "unavailable", message: "Проект недоступен." });
  });

  it("navigates to available projects in current or other workspace", () => {
    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "project", projectId: "p-2", workspaceId: null },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "notes",
      }),
    ).toEqual({
      kind: "navigate",
      switchesMode: true,
      confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
      nextWorkspaceId: null,
      pendingProjectId: null,
      nextProjectId: "p-2",
      nextNavMode: "project",
      taskId: null,
    });

    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "project", projectId: "p-remote", workspaceId: "w-2" },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "notes",
      }),
    ).toEqual({
      kind: "navigate",
      switchesMode: true,
      confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
      nextWorkspaceId: "w-2",
      pendingProjectId: "p-remote",
      nextProjectId: null,
      nextNavMode: "project",
      taskId: null,
    });
  });

  it("keeps mode for task notifications targeting unavailable project or workspace", () => {
    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "task", taskId: "t-1", projectId: "p-missing", workspaceId: null },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "notes",
      }),
    ).toEqual({
      kind: "navigate",
      switchesMode: false,
      confirmMessage: "Есть несохранённые изменения. Перейти к задаче?",
      nextWorkspaceId: null,
      pendingProjectId: null,
      nextProjectId: null,
      nextNavMode: null,
      taskId: "t-1",
    });

    expect(
      resolveNotificationNavigationAction({
        navigation: { kind: "task", taskId: "t-2", projectId: "p-2", workspaceId: "w-missing" },
        workspaces,
        selectedWorkspaceId: "w-1",
        projects,
        selectedProjectId: "p-1",
        navMode: "notes",
      }),
    ).toEqual({
      kind: "navigate",
      switchesMode: false,
      confirmMessage: "Есть несохранённые изменения. Перейти к задаче?",
      nextWorkspaceId: null,
      pendingProjectId: null,
      nextProjectId: null,
      nextNavMode: null,
      taskId: "t-2",
    });
  });
});

describe("resolveProjectSelectionAfterLoad", () => {
  const projects = [{ id: "p-stored" }, { id: "p-first" }];

  it("selects matching pending project without fallback when available", () => {
    expect(
      resolveProjectSelectionAfterLoad({
        isTeam: true,
        projects,
        pendingProjectId: "p-first",
        storedProjectId: "p-stored",
      }),
    ).toEqual({ projectId: "p-first", unavailableMessage: null });
  });

  it("refuses fallback to stored or first project when pending project is missing", () => {
    expect(
      resolveProjectSelectionAfterLoad({
        isTeam: true,
        projects,
        pendingProjectId: "p-missing",
        storedProjectId: "p-stored",
      }),
    ).toEqual({ projectId: null, unavailableMessage: "Проект недоступен." });

    expect(
      resolveProjectSelectionAfterLoad({
        isTeam: false,
        projects: [],
        pendingProjectId: "p-missing",
        storedProjectId: null,
      }),
    ).toEqual({ projectId: null, unavailableMessage: "Проект недоступен." });
  });

  it("falls back to stored or first project during normal workspace load", () => {
    expect(
      resolveProjectSelectionAfterLoad({
        isTeam: true,
        projects,
        pendingProjectId: null,
        storedProjectId: "p-stored",
      }),
    ).toEqual({ projectId: "p-stored", unavailableMessage: null });

    expect(
      resolveProjectSelectionAfterLoad({
        isTeam: true,
        projects,
        pendingProjectId: null,
        storedProjectId: "p-deleted",
      }),
    ).toEqual({ projectId: "p-stored", unavailableMessage: null });

    expect(
      resolveProjectSelectionAfterLoad({
        isTeam: false,
        projects,
        pendingProjectId: null,
        storedProjectId: "p-stored",
      }),
    ).toEqual({ projectId: null, unavailableMessage: null });
  });
});

describe("notification control availability and empty state regressions", () => {
  it("disables controls and marks the panel busy while a load is in flight", () => {
    expect(
      resolveNotificationControlAvailability({
        loading: true,
        loadingMore: false,
        readAllPending: false,
        pendingCount: 0,
        unreadCount: 3,
      }),
    ).toEqual({
      busy: true,
      markAllReadDisabled: true,
      refreshDisabled: true,
      filterDisabled: true,
      loadMoreDisabled: true,
    });

    expect(
      resolveNotificationControlAvailability({
        loading: false,
        loadingMore: false,
        readAllPending: false,
        pendingCount: 0,
        unreadCount: 3,
      }),
    ).toEqual({
      busy: false,
      markAllReadDisabled: false,
      refreshDisabled: false,
      filterDisabled: false,
      loadMoreDisabled: false,
    });
  });

  it("disables controls while read-all or pending mutations are in flight", () => {
    const readAllPending = resolveNotificationControlAvailability({
      loading: false,
      loadingMore: false,
      readAllPending: true,
      pendingCount: 0,
      unreadCount: 3,
    });
    expect(readAllPending).toEqual({
      busy: true,
      markAllReadDisabled: true,
      refreshDisabled: true,
      filterDisabled: true,
      loadMoreDisabled: true,
    });

    const pendingMutations = resolveNotificationControlAvailability({
      loading: false,
      loadingMore: false,
      readAllPending: false,
      pendingCount: 1,
      unreadCount: 3,
    });
    expect(pendingMutations).toEqual({
      busy: false,
      markAllReadDisabled: true,
      refreshDisabled: false,
      filterDisabled: false,
      loadMoreDisabled: true,
    });
  });

  it("reports remaining unread notifications after reading the loaded page", () => {
    const unread = makeNotification({
      id: "n-1",
      createdAt: "2026-12-27T10:00:00.000Z",
      readAt: null,
    });
    const read = { ...unread, readAt: "2026-12-27T11:00:00.000Z" };
    const firstPage = reconcileNotificationListResponse(
      { notifications: [unread], total: 3, unreadCount: 3 },
      true,
    );
    const afterRead = applyNotificationMutation(firstPage, read);

    expect(afterRead.notifications).toEqual([]);
    expect(afterRead.total).toBe(2);
    expect(afterRead.unreadCount).toBe(2);
    expect(hasMoreNotifications(afterRead)).toBe(true);
    expect(
      resolveNotificationEmptyState({
        unreadOnly: true,
        total: afterRead.total,
        hasMore: hasMoreNotifications(afterRead),
      }),
    ).toEqual({
      kind: "unread-remaining",
      remaining: 2,
      message: "Осталось непрочитанных: 2. Нажмите «Показать ещё».",
    });
  });

  it("shows empty messages only when there is nothing left to load", () => {
    expect(resolveNotificationEmptyState({ unreadOnly: true, total: 0, hasMore: false })).toEqual({
      kind: "empty",
      remaining: 0,
      message: "Непрочитанных уведомлений нет.",
    });
    expect(resolveNotificationEmptyState({ unreadOnly: false, total: 0, hasMore: false })).toEqual({
      kind: "empty",
      remaining: 0,
      message: "Уведомлений пока нет.",
    });
  });

  it("asks to refresh when remaining unread pages are stalled", () => {
    expect(resolveNotificationEmptyState({ unreadOnly: true, total: 5, hasMore: false })).toEqual({
      kind: "unread-remaining",
      remaining: 5,
      message: "Осталось непрочитанных: 5. Обновите список, чтобы загрузить их.",
    });
  });
});
