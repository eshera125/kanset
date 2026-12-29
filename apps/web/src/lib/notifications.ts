import {
  NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES,
  NOTIFICATION_LIST_MAX_LIMIT,
  validateDueReminderBeforeMinutes,
  type NotificationDto,
  type NotificationKind,
  type NotificationListResponse,
  type NotificationPreferencesDto,
  type UpdateNotificationPreferencesRequest,
  type ValidationResult,
} from "@kanset/shared";
import { formatDateTime } from "./format";

export const NOTIFICATION_PAGE_SIZE = 20;

export interface NotificationKindMeta {
  readonly label: string;
  readonly icon: string;
  readonly tone: string;
}

export const NOTIFICATION_KIND_META: Record<NotificationKind, NotificationKindMeta> = {
  assignment: { label: "Назначение", icon: "→", tone: "assignment" },
  mention: { label: "Упоминание", icon: "@", tone: "mention" },
  comment: { label: "Комментарий", icon: "✎", tone: "comment" },
  due_reminder: { label: "Напоминание о сроке", icon: "!", tone: "due_reminder" },
};

const UNKNOWN_KIND_META: NotificationKindMeta = {
  label: "Уведомление",
  icon: "•",
  tone: "unknown",
};

export const notificationKindMeta = (kind: string): NotificationKindMeta =>
  NOTIFICATION_KIND_META[kind as NotificationKind] ?? UNKNOWN_KIND_META;

export const notificationKindLabel = (kind: string): string => notificationKindMeta(kind).label;

export const safeNotificationText = (value: unknown, fallback = "—"): string => {
  if (typeof value !== "string") {
    return fallback;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
};

export const notificationTitleText = (notification: Pick<NotificationDto, "title">): string =>
  safeNotificationText(notification.title, "Уведомление");

export const notificationBodyText = (notification: Pick<NotificationDto, "body">): string =>
  safeNotificationText(notification.body, "");

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

const formatDaysAgo = (days: number): string => {
  const mod10 = days % 10;
  const mod100 = days % 100;
  if (mod10 === 1 && mod100 !== 11) {
    return `${days} день назад`;
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${days} дня назад`;
  }
  return `${days} дней назад`;
};

export const formatNotificationAbsoluteTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.trim() || "—";
  }
  return formatDateTime(iso);
};

export const formatNotificationTime = (iso: string, now: Date = new Date()): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.trim() || "—";
  }
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < MINUTE_MS) {
    return "только что";
  }
  if (diffMs < HOUR_MS) {
    return `${Math.floor(diffMs / MINUTE_MS)} мин назад`;
  }
  if (diffMs < DAY_MS) {
    return `${Math.floor(diffMs / HOUR_MS)} ч назад`;
  }
  const days = Math.floor(diffMs / DAY_MS);
  if (days < 7) {
    return formatDaysAgo(days);
  }
  return formatDateTime(iso);
};

const NOTIFICATION_DATA_ID_MAX_LENGTH = 200;

const readNotificationId = (data: Record<string, unknown>, key: string): string | null => {
  const value = data[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > NOTIFICATION_DATA_ID_MAX_LENGTH) {
    return null;
  }
  return trimmed;
};

export interface ParsedNotificationData {
  readonly taskId: string | null;
  readonly projectId: string | null;
  readonly workspaceId: string | null;
}

export const parseNotificationData = (data: unknown): ParsedNotificationData => {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return { taskId: null, projectId: null, workspaceId: null };
  }
  const record = data as Record<string, unknown>;
  return {
    taskId: readNotificationId(record, "taskId"),
    projectId: readNotificationId(record, "projectId"),
    workspaceId: readNotificationId(record, "workspaceId"),
  };
};

export type NotificationNavigation =
  | {
      readonly kind: "task";
      readonly taskId: string;
      readonly projectId: string | null;
      readonly workspaceId: string | null;
    }
  | {
      readonly kind: "project";
      readonly projectId: string;
      readonly workspaceId: string | null;
    }
  | { readonly kind: "none" };

export const resolveNotificationNavigation = (data: unknown): NotificationNavigation => {
  const parsed = parseNotificationData(data);
  if (parsed.taskId) {
    return {
      kind: "task",
      taskId: parsed.taskId,
      projectId: parsed.projectId,
      workspaceId: parsed.workspaceId,
    };
  }
  if (parsed.projectId) {
    return { kind: "project", projectId: parsed.projectId, workspaceId: parsed.workspaceId };
  }
  return { kind: "none" };
};

export type NotificationNavigationTargetMode =
  "project" | "my-tasks" | "notes" | "places" | "calendar";

export type NotificationNavigationAction =
  | { readonly kind: "ignore" }
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "navigate";
      readonly switchesMode: boolean;
      readonly confirmMessage: string;
      readonly nextWorkspaceId: string | null;
      readonly pendingProjectId: string | null;
      readonly nextProjectId: string | null;
      readonly nextNavMode: "project" | null;
      readonly taskId: string | null;
    };

export const resolveNotificationNavigationAction = (options: {
  readonly navigation: NotificationNavigation;
  readonly workspaces: readonly { readonly id: string }[];
  readonly selectedWorkspaceId: string | null;
  readonly projects: readonly { readonly id: string }[];
  readonly selectedProjectId: string | null;
  readonly navMode: NotificationNavigationTargetMode;
}): NotificationNavigationAction => {
  const { navigation, workspaces, selectedWorkspaceId, projects, selectedProjectId, navMode } =
    options;
  if (navigation.kind === "none") {
    return { kind: "ignore" };
  }
  const hasExplicitWorkspace = navigation.workspaceId !== null;
  const targetWorkspace = hasExplicitWorkspace
    ? (workspaces.find((workspace) => workspace.id === navigation.workspaceId) ?? null)
    : null;
  const workspaceUnavailable = hasExplicitWorkspace && targetWorkspace === null;
  const workspaceChanges = targetWorkspace !== null && targetWorkspace.id !== selectedWorkspaceId;

  if (navigation.kind === "project") {
    if (workspaceUnavailable) {
      return { kind: "unavailable", message: "Проект недоступен." };
    }
    if (workspaceChanges && targetWorkspace) {
      return {
        kind: "navigate",
        switchesMode: true,
        confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
        nextWorkspaceId: targetWorkspace.id,
        pendingProjectId: navigation.projectId,
        nextProjectId: null,
        nextNavMode: "project",
        taskId: null,
      };
    }
    const projectAvailable = projects.some((project) => project.id === navigation.projectId);
    if (!projectAvailable) {
      return { kind: "unavailable", message: "Проект недоступен." };
    }
    const projectChanges = navigation.projectId !== selectedProjectId;
    const modeChanges = navMode !== "project";
    return {
      kind: "navigate",
      switchesMode: projectChanges || modeChanges,
      confirmMessage: "Есть несохранённые изменения. Перейти к проекту?",
      nextWorkspaceId: null,
      pendingProjectId: null,
      nextProjectId: projectChanges ? navigation.projectId : null,
      nextNavMode: modeChanges || projectChanges ? "project" : null,
      taskId: null,
    };
  }

  if (workspaceChanges && targetWorkspace) {
    return {
      kind: "navigate",
      switchesMode: true,
      confirmMessage: "Есть несохранённые изменения. Перейти к задаче?",
      nextWorkspaceId: targetWorkspace.id,
      pendingProjectId: navigation.projectId,
      nextProjectId: null,
      nextNavMode: "project",
      taskId: navigation.taskId,
    };
  }
  const projectAvailable =
    !workspaceUnavailable &&
    navigation.projectId !== null &&
    projects.some((project) => project.id === navigation.projectId);
  const projectChanges = projectAvailable && navigation.projectId !== selectedProjectId;
  return {
    kind: "navigate",
    switchesMode: projectChanges,
    confirmMessage: "Есть несохранённые изменения. Перейти к задаче?",
    nextWorkspaceId: null,
    pendingProjectId: null,
    nextProjectId: projectChanges ? navigation.projectId : null,
    nextNavMode: projectChanges ? "project" : null,
    taskId: navigation.taskId,
  };
};

export const resolveProjectSelectionAfterLoad = (options: {
  readonly isTeam: boolean;
  readonly projects: readonly { readonly id: string }[];
  readonly pendingProjectId: string | null;
  readonly storedProjectId: string | null;
}): { readonly projectId: string | null; readonly unavailableMessage: string | null } => {
  const { isTeam, projects, pendingProjectId, storedProjectId } = options;
  if (!isTeam) {
    return {
      projectId: null,
      unavailableMessage: pendingProjectId !== null ? "Проект недоступен." : null,
    };
  }
  if (pendingProjectId !== null) {
    if (projects.some((project) => project.id === pendingProjectId)) {
      return { projectId: pendingProjectId, unavailableMessage: null };
    }
    return { projectId: null, unavailableMessage: "Проект недоступен." };
  }
  if (storedProjectId && projects.some((project) => project.id === storedProjectId)) {
    return { projectId: storedProjectId, unavailableMessage: null };
  }
  return { projectId: projects[0]?.id ?? null, unavailableMessage: null };
};

export interface NotificationMutationGroupState {
  readonly pendingIds: ReadonlySet<string>;
  readonly needsReload: boolean;
  readonly hasError: boolean;
}

export const createNotificationMutationGroup = (): NotificationMutationGroupState => ({
  pendingIds: new Set(),
  needsReload: false,
  hasError: false,
});

export const startNotificationMutationInGroup = (
  group: NotificationMutationGroupState,
  id: string,
): { readonly group: NotificationMutationGroupState; readonly clearError: boolean } => {
  const isNewGroup = group.pendingIds.size === 0;
  const pendingIds = new Set(group.pendingIds);
  pendingIds.add(id);
  return {
    group: {
      pendingIds,
      needsReload: isNewGroup ? false : group.needsReload,
      hasError: isNewGroup ? false : group.hasError,
    },
    clearError: isNewGroup,
  };
};

export const finishNotificationMutationInGroup = (
  group: NotificationMutationGroupState,
  id: string,
  options: {
    readonly failed?: boolean;
    readonly needsReload?: boolean;
    readonly readAllPending: boolean;
    readonly loading: boolean;
  },
): {
  readonly group: NotificationMutationGroupState;
  readonly shouldReload: boolean;
  readonly preserveError: boolean;
} => {
  const pendingIds = new Set(group.pendingIds);
  pendingIds.delete(id);
  const hasError = group.hasError || Boolean(options.failed);
  const needsReload = group.needsReload || Boolean(options.needsReload);
  const groupIdle = pendingIds.size === 0;
  if (needsReload && groupIdle && !options.readAllPending && !options.loading) {
    return {
      group: { pendingIds, needsReload: false, hasError: false },
      shouldReload: true,
      preserveError: hasError,
    };
  }
  const keepState = !groupIdle || needsReload || options.loading;
  return {
    group: {
      pendingIds,
      needsReload,
      hasError: keepState ? hasError : false,
    },
    shouldReload: false,
    preserveError: hasError,
  };
};

export const consumeNotificationMutationGroupReload = (
  group: NotificationMutationGroupState,
  options: {
    readonly missingUpdates: boolean;
    readonly readAllPending: boolean;
    readonly requestPreserveError?: boolean;
  },
): {
  readonly group: NotificationMutationGroupState;
  readonly shouldReload: boolean;
  readonly preserveError: boolean;
} => {
  const needsReload = group.needsReload || options.missingUpdates;
  const preserveError = Boolean(options.requestPreserveError) || group.hasError;
  if (group.pendingIds.size > 0) {
    return {
      group: needsReload === group.needsReload ? group : { ...group, needsReload },
      shouldReload: false,
      preserveError,
    };
  }
  if (needsReload && !options.readAllPending) {
    return {
      group: { pendingIds: group.pendingIds, needsReload: false, hasError: false },
      shouldReload: true,
      preserveError,
    };
  }
  return {
    group:
      group.needsReload || group.hasError
        ? { pendingIds: group.pendingIds, needsReload: false, hasError: false }
        : group,
    shouldReload: false,
    preserveError,
  };
};

export const isNotificationUnread = (notification: Pick<NotificationDto, "readAt">): boolean =>
  notification.readAt === null || notification.readAt === "";

export const countUnreadNotifications = (
  notifications: readonly Pick<NotificationDto, "readAt">[],
): number => notifications.filter((notification) => isNotificationUnread(notification)).length;

export const clampUnreadCount = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
};

export const formatUnreadBadge = (unreadCount: number): string | null => {
  const count = clampUnreadCount(unreadCount);
  if (count === 0) {
    return null;
  }
  return count > 99 ? "99+" : String(count);
};

export const notificationBellAriaLabel = (unreadCount: number): string => {
  const count = clampUnreadCount(unreadCount);
  return count === 0 ? "Уведомления" : `Уведомления, непрочитанных: ${count}`;
};

export interface NotificationFilterOptions {
  readonly unreadOnly?: boolean;
}

export const filterNotifications = (
  notifications: readonly NotificationDto[],
  options: NotificationFilterOptions = {},
): NotificationDto[] =>
  options.unreadOnly
    ? notifications.filter((notification) => isNotificationUnread(notification))
    : [...notifications];

export const sortNotifications = (notifications: readonly NotificationDto[]): NotificationDto[] =>
  [...notifications].sort((left, right) => {
    const leftTime = new Date(left.createdAt).getTime();
    const rightTime = new Date(right.createdAt).getTime();
    const leftValid = Number.isFinite(leftTime);
    const rightValid = Number.isFinite(rightTime);
    if (leftValid && rightValid && leftTime !== rightTime) {
      return rightTime - leftTime;
    }
    if (leftValid !== rightValid) {
      return leftValid ? -1 : 1;
    }
    return right.id.localeCompare(left.id);
  });

export const prepareNotifications = (
  notifications: readonly NotificationDto[],
  options: NotificationFilterOptions = {},
): NotificationDto[] => sortNotifications(filterNotifications(notifications, options));

export const appendNotificationPage = (
  current: readonly NotificationDto[],
  incoming: readonly NotificationDto[],
): NotificationDto[] => {
  const seen = new Set(current.map((notification) => notification.id));
  const merged = [...current];
  for (const notification of incoming) {
    if (seen.has(notification.id)) {
      continue;
    }
    seen.add(notification.id);
    merged.push(notification);
  }
  return sortNotifications(merged);
};

export const replaceNotification = (
  notifications: readonly NotificationDto[],
  updated: NotificationDto,
): NotificationDto[] =>
  notifications.map((notification) => (notification.id === updated.id ? updated : notification));

export const markNotificationsReadLocally = (
  notifications: readonly NotificationDto[],
  readAt: string,
): NotificationDto[] =>
  notifications.map((notification) =>
    isNotificationUnread(notification) ? { ...notification, readAt } : notification,
  );

export interface NotificationListState {
  readonly notifications: NotificationDto[];
  readonly total: number;
  readonly unreadCount: number;
  readonly unreadOnly: boolean;
  readonly nextOffset?: number;
  readonly hasMore?: boolean;
  readonly paginationStalled?: boolean;
}

export interface PendingNotificationUpdate {
  readonly version: number;
  readonly notification: NotificationDto;
}

export const createNotificationListState = (unreadOnly = false): NotificationListState => ({
  notifications: [],
  total: 0,
  unreadCount: 0,
  unreadOnly,
  nextOffset: 0,
  hasMore: false,
  paginationStalled: false,
});

export const getNextNotificationOffset = (state: NotificationListState): number => {
  const offset = state.nextOffset ?? state.notifications.length;
  return Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : state.notifications.length;
};

export const hasMoreNotifications = (state: NotificationListState): boolean =>
  state.hasMore ?? state.notifications.length < state.total;

export const canStartMarkAllRead = (options: {
  readonly loading?: boolean;
  readonly readAllPending: boolean;
  readonly pendingCount: number;
  readonly unreadCount: number;
}): boolean =>
  !options.loading &&
  !options.readAllPending &&
  options.pendingCount === 0 &&
  clampUnreadCount(options.unreadCount) > 0;

export const canStartNotificationMutation = (options: {
  readonly id: string;
  readonly pendingIds: ReadonlySet<string>;
  readonly readAllPending: boolean;
  readonly loadingMore: boolean;
}): boolean =>
  !options.pendingIds.has(options.id) && !options.readAllPending && !options.loadingMore;

export const canStartLoadMoreNotifications = (options: {
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly readAllPending: boolean;
  readonly pendingCount: number;
}): boolean =>
  !options.loading && !options.loadingMore && !options.readAllPending && options.pendingCount === 0;

export interface NotificationControlAvailability {
  readonly busy: boolean;
  readonly markAllReadDisabled: boolean;
  readonly refreshDisabled: boolean;
  readonly filterDisabled: boolean;
  readonly loadMoreDisabled: boolean;
}

export const resolveNotificationControlAvailability = (options: {
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly readAllPending: boolean;
  readonly pendingCount: number;
  readonly unreadCount: number;
}): NotificationControlAvailability => ({
  busy: options.loading || options.loadingMore || options.readAllPending,
  markAllReadDisabled: !canStartMarkAllRead({
    loading: options.loading,
    readAllPending: options.readAllPending,
    pendingCount: options.pendingCount,
    unreadCount: options.unreadCount,
  }),
  refreshDisabled: options.loading || options.readAllPending,
  filterDisabled: options.loading || options.readAllPending,
  loadMoreDisabled: !canStartLoadMoreNotifications({
    loading: options.loading,
    loadingMore: options.loadingMore,
    readAllPending: options.readAllPending,
    pendingCount: options.pendingCount,
  }),
});

export type NotificationEmptyStateKind = "empty" | "unread-remaining";

export interface NotificationEmptyState {
  readonly kind: NotificationEmptyStateKind;
  readonly remaining: number;
  readonly message: string;
}

export const resolveNotificationEmptyState = (options: {
  readonly unreadOnly: boolean;
  readonly total: number;
  readonly hasMore: boolean;
}): NotificationEmptyState => {
  const remaining =
    options.unreadOnly && Number.isFinite(options.total) && options.total > 0
      ? Math.floor(options.total)
      : 0;
  if (remaining > 0) {
    return {
      kind: "unread-remaining",
      remaining,
      message: options.hasMore
        ? `Осталось непрочитанных: ${remaining}. Нажмите «Показать ещё».`
        : `Осталось непрочитанных: ${remaining}. Обновите список, чтобы загрузить их.`,
    };
  }
  return {
    kind: "empty",
    remaining: 0,
    message: options.unreadOnly ? "Непрочитанных уведомлений нет." : "Уведомлений пока нет.",
  };
};

export const hasMissingNotificationUpdates = (
  notifications: readonly Pick<NotificationDto, "id">[],
  updates: readonly Pick<NotificationDto, "id">[],
): boolean => {
  if (updates.length === 0) {
    return false;
  }
  const presentIds = new Set(notifications.map((item) => item.id));
  return updates.some((item) => !presentIds.has(item.id));
};

export const applyNotificationMutation = (
  state: NotificationListState,
  updated: NotificationDto,
): NotificationListState => {
  const existing = state.notifications.find((item) => item.id === updated.id);
  if (!existing) {
    return state;
  }
  const wasUnread = isNotificationUnread(existing);
  const nowUnread = isNotificationUnread(updated);
  const removeFromFiltered = state.unreadOnly && !nowUnread;
  const notifications = removeFromFiltered
    ? state.notifications.filter((item) => item.id !== updated.id)
    : replaceNotification(state.notifications, updated);
  const total = removeFromFiltered ? Math.max(0, state.total - 1) : state.total;
  let unreadCount = state.unreadCount;
  if (wasUnread && !nowUnread) {
    unreadCount = Math.max(0, unreadCount - 1);
  } else if (!wasUnread && nowUnread) {
    unreadCount += 1;
  }
  const currentOffset = getNextNotificationOffset(state);
  const nextOffset = removeFromFiltered ? Math.max(0, currentOffset - 1) : currentOffset;
  const paginationStalled = state.paginationStalled ?? false;
  const hasMore =
    state.hasMore === undefined
      ? undefined
      : removeFromFiltered
        ? state.hasMore && !paginationStalled && notifications.length < total && nextOffset < total
        : state.hasMore;
  return {
    ...state,
    notifications,
    total,
    unreadCount,
    nextOffset,
    ...(hasMore === undefined ? {} : { hasMore }),
  };
};

export const applyMarkAllRead = (
  state: NotificationListState,
  unreadCount: number,
  readAt: string,
): NotificationListState => ({
  ...state,
  notifications: state.unreadOnly ? [] : markNotificationsReadLocally(state.notifications, readAt),
  total: state.unreadOnly ? 0 : state.total,
  unreadCount: clampUnreadCount(unreadCount),
  ...(state.unreadOnly ? { nextOffset: 0, hasMore: false, paginationStalled: false } : {}),
});

export const collectNewerNotificationUpdates = (
  updates: ReadonlyMap<string, PendingNotificationUpdate>,
  sinceMutationVersion: number,
): NotificationDto[] =>
  [...updates.values()]
    .filter((entry) => entry.version > sinceMutationVersion)
    .sort((left, right) => left.version - right.version)
    .map((entry) => entry.notification);

export const reconcileNotificationListResponse = (
  response: Pick<NotificationListResponse, "notifications" | "total" | "unreadCount">,
  unreadOnly: boolean,
  newerUpdates: readonly NotificationDto[] = [],
): NotificationListState => {
  const receivedCount = response.notifications.length;
  const initialTotal = response.total;
  const initialHasMore = receivedCount > 0 && receivedCount < initialTotal;
  let state: NotificationListState = {
    notifications: sortNotifications(response.notifications),
    total: initialTotal,
    unreadCount: clampUnreadCount(response.unreadCount),
    unreadOnly,
    nextOffset: receivedCount,
    hasMore: initialHasMore,
    paginationStalled: receivedCount === 0 && initialTotal > 0,
  };
  for (const updated of newerUpdates) {
    state = applyNotificationMutation(state, updated);
  }
  return state;
};

export const mergeNotificationPage = (
  state: NotificationListState,
  response: Pick<NotificationListResponse, "notifications" | "total" | "unreadCount">,
  newerUpdates: readonly NotificationDto[] = [],
  replaceCounters = true,
  requestedOffset?: number,
): NotificationListState => {
  const baseOffset =
    requestedOffset !== undefined && Number.isFinite(requestedOffset)
      ? Math.max(0, Math.floor(requestedOffset))
      : getNextNotificationOffset(state);
  const receivedCount = response.notifications.length;
  const existingIds = new Set(state.notifications.map((item) => item.id));
  const incomingBase = response.notifications.filter((item) => !existingIds.has(item.id));
  let incomingState: NotificationListState = {
    notifications: incomingBase,
    total: response.total,
    unreadCount: clampUnreadCount(response.unreadCount),
    unreadOnly: state.unreadOnly,
  };
  for (const updated of newerUpdates) {
    incomingState = applyNotificationMutation(incomingState, updated);
  }
  const notifications = appendNotificationPage(state.notifications, incomingState.notifications);
  const total = replaceCounters ? response.total : state.total;
  const unreadCount = replaceCounters ? clampUnreadCount(response.unreadCount) : state.unreadCount;
  const nextOffset = baseOffset + receivedCount;
  let hasMore: boolean;
  let paginationStalled: boolean;
  if (receivedCount === 0 || incomingBase.length === 0) {
    hasMore = false;
    paginationStalled = notifications.length < total;
  } else {
    hasMore = notifications.length < total && nextOffset < total;
    paginationStalled = !hasMore && notifications.length < total;
  }
  return {
    ...state,
    notifications,
    total,
    unreadCount,
    nextOffset,
    hasMore,
    paginationStalled,
  };
};

export const resolveNotificationUnreadOnlyAfterError = (
  displayedUnreadOnly: boolean,
  rollbackUnreadOnly?: boolean,
): boolean => rollbackUnreadOnly ?? displayedUnreadOnly;

export interface NotificationQueryOptions {
  readonly unreadOnly?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export const buildNotificationsQuery = (
  options: NotificationQueryOptions = {},
): URLSearchParams => {
  const query = new URLSearchParams();
  if (options.unreadOnly) {
    query.set("unreadOnly", "true");
  }
  const requestedLimit = options.limit ?? NOTIFICATION_PAGE_SIZE;
  const normalizedLimit = Number.isFinite(requestedLimit)
    ? Math.floor(requestedLimit)
    : NOTIFICATION_PAGE_SIZE;
  const limit = Math.min(Math.max(1, normalizedLimit), NOTIFICATION_LIST_MAX_LIMIT);
  query.set("limit", String(limit));
  const requestedOffset = options.offset ?? 0;
  const offset = Number.isFinite(requestedOffset) ? Math.max(0, Math.floor(requestedOffset)) : 0;
  query.set("offset", String(offset));
  return query;
};

export interface NotificationSettingsDraft {
  readonly inAppAssignment: boolean;
  readonly emailAssignment: boolean;
  readonly inAppMention: boolean;
  readonly emailMention: boolean;
  readonly inAppComment: boolean;
  readonly emailComment: boolean;
  readonly inAppDueReminder: boolean;
  readonly emailDueReminder: boolean;
  readonly dueReminderBeforeMinutes: string;
}

export const NOTIFICATION_FLAG_FIELDS = [
  "inAppAssignment",
  "emailAssignment",
  "inAppMention",
  "emailMention",
  "inAppComment",
  "emailComment",
  "inAppDueReminder",
  "emailDueReminder",
] as const;

export type NotificationFlagField = (typeof NOTIFICATION_FLAG_FIELDS)[number];

export interface NotificationEventDefinition {
  readonly key: NotificationKind;
  readonly label: string;
  readonly description: string;
  readonly inAppField: NotificationFlagField;
  readonly emailField: NotificationFlagField;
}

export const NOTIFICATION_EVENT_DEFINITIONS: readonly NotificationEventDefinition[] = [
  {
    key: "assignment",
    label: "Назначение",
    description: "Вас назначили исполнителем или ответственным",
    inAppField: "inAppAssignment",
    emailField: "emailAssignment",
  },
  {
    key: "mention",
    label: "Упоминание",
    description: "Вас упомянули через @ в комментарии",
    inAppField: "inAppMention",
    emailField: "emailMention",
  },
  {
    key: "comment",
    label: "Комментарий",
    description: "Новый комментарий в вашей задаче",
    inAppField: "inAppComment",
    emailField: "emailComment",
  },
  {
    key: "due_reminder",
    label: "Напоминание о сроке",
    description: "Приближается или наступил срок задачи",
    inAppField: "inAppDueReminder",
    emailField: "emailDueReminder",
  },
];

export const NOTIFICATION_DUE_REMINDER_MINUTES_MIN = 0;
export const NOTIFICATION_DUE_REMINDER_MINUTES_MAX = NOTIFICATION_DUE_REMINDER_BEFORE_MAX_MINUTES;

export const notificationSettingsDraftFromDto = (
  preferences: NotificationPreferencesDto,
): NotificationSettingsDraft => ({
  inAppAssignment: preferences.inAppAssignment,
  emailAssignment: preferences.emailAssignment,
  inAppMention: preferences.inAppMention,
  emailMention: preferences.emailMention,
  inAppComment: preferences.inAppComment,
  emailComment: preferences.emailComment,
  inAppDueReminder: preferences.inAppDueReminder,
  emailDueReminder: preferences.emailDueReminder,
  dueReminderBeforeMinutes: String(preferences.dueReminderBeforeMinutes),
});

export const parseDueReminderMinutesInput = (value: string | number): ValidationResult<number> => {
  if (typeof value === "number") {
    return validateDueReminderBeforeMinutes(value);
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: "notification_due_reminder_before_minutes_invalid" };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return { ok: false, error: "notification_due_reminder_before_minutes_invalid" };
  }
  return validateDueReminderBeforeMinutes(parsed);
};

export interface NotificationSettingsValues {
  readonly inAppAssignment: boolean;
  readonly emailAssignment: boolean;
  readonly inAppMention: boolean;
  readonly emailMention: boolean;
  readonly inAppComment: boolean;
  readonly emailComment: boolean;
  readonly inAppDueReminder: boolean;
  readonly emailDueReminder: boolean;
  readonly dueReminderBeforeMinutes: number;
}

export const validateNotificationSettingsDraft = (
  draft: NotificationSettingsDraft,
): ValidationResult<NotificationSettingsValues> => {
  const minutes = parseDueReminderMinutesInput(draft.dueReminderBeforeMinutes);
  if (!minutes.ok) {
    return minutes;
  }
  return {
    ok: true,
    value: {
      inAppAssignment: draft.inAppAssignment,
      emailAssignment: draft.emailAssignment,
      inAppMention: draft.inAppMention,
      emailMention: draft.emailMention,
      inAppComment: draft.inAppComment,
      emailComment: draft.emailComment,
      inAppDueReminder: draft.inAppDueReminder,
      emailDueReminder: draft.emailDueReminder,
      dueReminderBeforeMinutes: minutes.value,
    },
  };
};

export const buildNotificationPreferencesPatch = (
  baseline: NotificationPreferencesDto | null,
  next: NotificationSettingsValues,
): UpdateNotificationPreferencesRequest => {
  const patch: UpdateNotificationPreferencesRequest = {};
  for (const field of NOTIFICATION_FLAG_FIELDS) {
    if (!baseline || next[field] !== baseline[field]) {
      patch[field] = next[field];
    }
  }
  if (!baseline || next.dueReminderBeforeMinutes !== baseline.dueReminderBeforeMinutes) {
    patch.dueReminderBeforeMinutes = next.dueReminderBeforeMinutes;
  }
  return patch;
};

export const hasNotificationPreferencesPatch = (
  patch: UpdateNotificationPreferencesRequest,
): boolean => Object.keys(patch).length > 0;
