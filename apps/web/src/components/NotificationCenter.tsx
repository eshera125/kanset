import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NotificationDto } from "@kanset/shared";
import { api } from "../api";
import { errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  NOTIFICATION_PAGE_SIZE,
  applyMarkAllRead,
  applyNotificationMutation,
  buildNotificationsQuery,
  canStartLoadMoreNotifications,
  canStartMarkAllRead,
  canStartNotificationMutation,
  collectNewerNotificationUpdates,
  consumeNotificationMutationGroupReload,
  createNotificationListState,
  createNotificationMutationGroup,
  finishNotificationMutationInGroup,
  formatNotificationAbsoluteTime,
  formatNotificationTime,
  formatUnreadBadge,
  getNextNotificationOffset,
  hasMissingNotificationUpdates,
  hasMoreNotifications,
  isNotificationUnread,
  mergeNotificationPage,
  notificationBellAriaLabel,
  notificationBodyText,
  notificationKindMeta,
  notificationTitleText,
  reconcileNotificationListResponse,
  resolveNotificationControlAvailability,
  resolveNotificationEmptyState,
  resolveNotificationNavigation,
  resolveNotificationUnreadOnlyAfterError,
  startNotificationMutationInGroup,
  type NotificationListState,
  type NotificationMutationGroupState,
  type NotificationNavigation,
  type PendingNotificationUpdate,
} from "../lib/notifications";
import { NotificationSettingsDialog } from "./NotificationSettingsDialog";

export interface NotificationBellProps {
  readonly unreadCount: number;
  readonly open: boolean;
  readonly onClick: () => void;
  readonly className?: string;
  readonly controlsId?: string;
}

export function NotificationBell({
  unreadCount,
  open,
  onClick,
  className,
  controlsId = "notification-center-panel",
}: NotificationBellProps) {
  const badge = formatUnreadBadge(unreadCount);
  const bellClass = [
    "icon-button",
    "notification-bell",
    unreadCount > 0 ? "has-unread" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={bellClass}
      aria-label={notificationBellAriaLabel(unreadCount)}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? controlsId : undefined}
      onClick={onClick}
    >
      <svg
        className="notification-bell-icon"
        viewBox="0 0 24 24"
        width="18"
        height="18"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M12 3a6 6 0 0 0-6 6v3.6c0 .9-.3 1.8-.9 2.5L4 16.5V18h16v-1.5l-1.1-1.4c-.6-.7-.9-1.6-.9-2.5V9a6 6 0 0 0-6-6Zm0 18a2.5 2.5 0 0 0 2.4-1.8h-4.8A2.5 2.5 0 0 0 12 21Z"
          fill="currentColor"
        />
      </svg>
      {badge ? (
        <span className="notification-badge" aria-hidden="true">
          {badge}
        </span>
      ) : null}
    </button>
  );
}

interface NotificationCenterProps {
  readonly onOpenNavigation: (navigation: NotificationNavigation) => void;
  readonly onPanelOpen?: () => void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onUnreadCountChange?: (unreadCount: number) => void;
  readonly showBell?: boolean;
}

export function NotificationCenter({
  onOpenNavigation,
  onPanelOpen,
  open,
  onOpenChange,
  onUnreadCountChange,
  showBell = true,
}: NotificationCenterProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [listState, setListState] = useState<NotificationListState>(() =>
    createNotificationListState(),
  );
  const { notifications, total, unreadCount } = listState;
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [readAllPending, setReadAllPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const mutationGroupRef = useRef<NotificationMutationGroupState>(
    createNotificationMutationGroup(),
  );
  const loadingRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const readAllPendingRef = useRef(false);
  const listStateRef = useRef<NotificationListState>(listState);
  const readAllVersionRef = useRef(0);
  const mutationVersionRef = useRef(0);
  const lastUpdatesRef = useRef<Map<string, PendingNotificationUpdate>>(new Map());
  const requestVersionRef = useRef(0);
  const displayedUnreadOnlyRef = useRef(false);
  const unreadOnlyRef = useRef(false);
  const initialLoadRef = useRef(false);
  const prevPanelOpenRef = useRef(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const onPanelOpenRef = useRef(onPanelOpen);
  const onOpenChangeRef = useRef(onOpenChange);
  const onUnreadCountChangeRef = useRef(onUnreadCountChange);
  const isControlled = open !== undefined;
  const panelOpen = open ?? internalOpen;

  const setPanelOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setInternalOpen(next);
      }
      onOpenChangeRef.current?.(next);
    },
    [isControlled],
  );

  useEffect(() => {
    onPanelOpenRef.current = onPanelOpen;
  }, [onPanelOpen]);

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);

  useEffect(() => {
    onUnreadCountChangeRef.current = onUnreadCountChange;
  }, [onUnreadCountChange]);

  useEffect(() => {
    onUnreadCountChangeRef.current?.(unreadCount);
  }, [unreadCount]);

  const updateListState = useCallback(
    (
      updater: NotificationListState | ((current: NotificationListState) => NotificationListState),
    ) => {
      const next = typeof updater === "function" ? updater(listStateRef.current) : updater;
      listStateRef.current = next;
      setListState(next);
    },
    [],
  );

  const setMutationGroup = useCallback((next: NotificationMutationGroupState) => {
    const prevPendingIds = mutationGroupRef.current.pendingIds;
    mutationGroupRef.current = next;
    if (next.pendingIds !== prevPendingIds) {
      setPendingIds(next.pendingIds);
    }
  }, []);

  const loadFirstPage = useCallback(
    async (options: {
      unreadOnly: boolean;
      rollbackUnreadOnly?: boolean;
      preserveError?: boolean;
    }) => {
      const version = requestVersionRef.current + 1;
      requestVersionRef.current = version;
      const requestReadAllVersion = readAllVersionRef.current;
      const requestMutationVersion = mutationVersionRef.current;
      loadingRef.current = true;
      loadingMoreRef.current = false;
      setLoadingMore(false);
      setLoading(true);
      if (!options.preserveError) {
        setError(null);
      }
      try {
        const response = await api.listNotifications(
          buildNotificationsQuery({
            unreadOnly: options.unreadOnly,
            limit: NOTIFICATION_PAGE_SIZE,
            offset: 0,
          }),
        );
        if (
          requestVersionRef.current !== version ||
          readAllVersionRef.current !== requestReadAllVersion
        ) {
          return;
        }
        const newerUpdates = collectNewerNotificationUpdates(
          lastUpdatesRef.current,
          requestMutationVersion,
        );
        const missingUpdates = hasMissingNotificationUpdates(response.notifications, newerUpdates);
        const followUp = consumeNotificationMutationGroupReload(mutationGroupRef.current, {
          missingUpdates,
          readAllPending: readAllPendingRef.current,
          requestPreserveError: options.preserveError,
        });
        setMutationGroup(followUp.group);
        displayedUnreadOnlyRef.current = options.unreadOnly;
        unreadOnlyRef.current = options.unreadOnly;
        setUnreadOnly(options.unreadOnly);
        updateListState(
          reconcileNotificationListResponse(response, options.unreadOnly, newerUpdates),
        );
        for (const [id, entry] of lastUpdatesRef.current) {
          if (entry.version <= requestMutationVersion) {
            lastUpdatesRef.current.delete(id);
          }
        }
        if (followUp.shouldReload) {
          void loadFirstPage({
            unreadOnly: unreadOnlyRef.current,
            preserveError: followUp.preserveError,
          });
        }
      } catch (caught) {
        if (
          requestVersionRef.current === version &&
          readAllVersionRef.current === requestReadAllVersion
        ) {
          if (mutationGroupRef.current.pendingIds.size === 0) {
            setMutationGroup(createNotificationMutationGroup());
          }
          const nextUnreadOnly = resolveNotificationUnreadOnlyAfterError(
            displayedUnreadOnlyRef.current,
            options.rollbackUnreadOnly,
          );
          unreadOnlyRef.current = nextUnreadOnly;
          setUnreadOnly(nextUnreadOnly);
          setError(errorMessage(caught));
        }
      } finally {
        if (requestVersionRef.current === version) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [setMutationGroup, updateListState],
  );

  useEffect(() => {
    if (initialLoadRef.current) {
      return;
    }
    initialLoadRef.current = true;
    void loadFirstPage({ unreadOnly: false });
  }, [loadFirstPage]);

  useEffect(() => {
    if (panelOpen && !prevPanelOpenRef.current) {
      onPanelOpenRef.current?.();
      void loadFirstPage({ unreadOnly: unreadOnlyRef.current });
    }
    prevPanelOpenRef.current = panelOpen;
  }, [panelOpen, loadFirstPage]);

  useEffect(() => {
    if (!panelOpen) {
      return;
    }
    return registerEscapeLayer(() => setPanelOpen(false), ESCAPE_LAYER_PRIORITY.modal);
  }, [panelOpen, setPanelOpen]);

  useEffect(() => {
    if (!panelOpen) {
      return;
    }
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    return attachFocusTrap({
      container: panel,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".notification-panel-close",
    });
  }, [panelOpen]);

  const setNotificationRead = async (notification: NotificationDto, read: boolean) => {
    if (
      !canStartNotificationMutation({
        id: notification.id,
        pendingIds: mutationGroupRef.current.pendingIds,
        readAllPending: readAllPendingRef.current,
        loadingMore: loadingMoreRef.current,
      })
    ) {
      return;
    }
    const readAllVersion = readAllVersionRef.current;
    let failed = false;
    let needsReload = false;
    const start = startNotificationMutationInGroup(mutationGroupRef.current, notification.id);
    setMutationGroup(start.group);
    if (start.clearError) {
      setError(null);
    }
    try {
      const updated = await api.updateNotification(notification.id, { read });
      if (readAllVersionRef.current !== readAllVersion) {
        return;
      }
      const mutationVersion = mutationVersionRef.current + 1;
      mutationVersionRef.current = mutationVersion;
      lastUpdatesRef.current.set(updated.id, { version: mutationVersion, notification: updated });
      if (hasMissingNotificationUpdates(listStateRef.current.notifications, [updated])) {
        needsReload = true;
      }
      updateListState((current) => applyNotificationMutation(current, updated));
    } catch (caught) {
      if (readAllVersionRef.current === readAllVersion) {
        failed = true;
        setError(errorMessage(caught));
      }
    } finally {
      const result = finishNotificationMutationInGroup(mutationGroupRef.current, notification.id, {
        failed,
        needsReload,
        readAllPending: readAllPendingRef.current,
        loading: loadingRef.current,
      });
      setMutationGroup(result.group);
      if (result.shouldReload) {
        void loadFirstPage({
          unreadOnly: unreadOnlyRef.current,
          preserveError: result.preserveError,
        });
      }
    }
  };

  const handleMarkAllRead = async () => {
    if (
      !canStartMarkAllRead({
        loading: loadingRef.current,
        readAllPending: readAllPendingRef.current,
        pendingCount: mutationGroupRef.current.pendingIds.size,
        unreadCount: listStateRef.current.unreadCount,
      })
    ) {
      return;
    }
    readAllPendingRef.current = true;
    setReadAllPending(true);
    setError(null);
    try {
      const result = await api.markAllNotificationsRead();
      readAllVersionRef.current += 1;
      requestVersionRef.current += 1;
      lastUpdatesRef.current.clear();
      setMutationGroup(createNotificationMutationGroup());
      loadingRef.current = false;
      loadingMoreRef.current = false;
      setLoading(false);
      setLoadingMore(false);
      const readAt = new Date().toISOString();
      updateListState((current) => applyMarkAllRead(current, result.unreadCount, readAt));
      unreadOnlyRef.current = displayedUnreadOnlyRef.current;
      setUnreadOnly(displayedUnreadOnlyRef.current);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      readAllPendingRef.current = false;
      setReadAllPending(false);
    }
  };

  const loadMore = async () => {
    if (
      !hasMoreNotifications(listStateRef.current) ||
      !canStartLoadMoreNotifications({
        loading: loadingRef.current,
        loadingMore: loadingMoreRef.current,
        readAllPending: readAllPendingRef.current,
        pendingCount: mutationGroupRef.current.pendingIds.size,
      })
    ) {
      return;
    }
    const version = requestVersionRef.current;
    const requestReadAllVersion = readAllVersionRef.current;
    const requestMutationVersion = mutationVersionRef.current;
    const requestedOffset = getNextNotificationOffset(listStateRef.current);
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const response = await api.listNotifications(
        buildNotificationsQuery({
          unreadOnly: displayedUnreadOnlyRef.current,
          limit: NOTIFICATION_PAGE_SIZE,
          offset: requestedOffset,
        }),
      );
      if (
        requestVersionRef.current !== version ||
        readAllVersionRef.current !== requestReadAllVersion
      ) {
        return;
      }
      const newerUpdates = collectNewerNotificationUpdates(
        lastUpdatesRef.current,
        requestMutationVersion,
      );
      const replaceCounters = mutationVersionRef.current === requestMutationVersion;
      updateListState((current) =>
        mergeNotificationPage(current, response, newerUpdates, replaceCounters, requestedOffset),
      );
    } catch (caught) {
      if (
        requestVersionRef.current === version &&
        readAllVersionRef.current === requestReadAllVersion
      ) {
        setError(errorMessage(caught));
      }
    } finally {
      if (requestVersionRef.current === version) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  };

  const handleBellClick = () => {
    setPanelOpen(!panelOpen);
  };

  const handleUnreadOnlyChange = (checked: boolean) => {
    const previousUnreadOnly = displayedUnreadOnlyRef.current;
    unreadOnlyRef.current = checked;
    setUnreadOnly(checked);
    void loadFirstPage({
      unreadOnly: checked,
      rollbackUnreadOnly: previousUnreadOnly,
    });
  };

  const handleNotificationClick = (notification: NotificationDto) => {
    if (isNotificationUnread(notification)) {
      void setNotificationRead(notification, true);
    }
    const navigation = resolveNotificationNavigation(notification.data);
    if (navigation.kind === "none") {
      return;
    }
    setPanelOpen(false);
    onOpenNavigation(navigation);
  };

  const handleToggleRead = (notification: NotificationDto) => {
    void setNotificationRead(notification, isNotificationUnread(notification));
  };

  const controls = resolveNotificationControlAvailability({
    loading,
    loadingMore,
    readAllPending,
    pendingCount: pendingIds.size,
    unreadCount,
  });
  const emptyState = resolveNotificationEmptyState({
    unreadOnly,
    total,
    hasMore: hasMoreNotifications(listState),
  });

  return (
    <>
      {showBell ? (
        <NotificationBell unreadCount={unreadCount} open={panelOpen} onClick={handleBellClick} />
      ) : null}
      {panelOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              className="notification-panel-backdrop"
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  setPanelOpen(false);
                }
              }}
            >
              <section
                ref={panelRef}
                id="notification-center-panel"
                className="notification-panel"
                role="dialog"
                aria-modal="true"
                aria-label="Центр уведомлений"
                aria-busy={controls.busy}
                tabIndex={-1}
              >
                <header className="notification-panel-header">
                  <div>
                    <h2>Уведомления</h2>
                    <p className="muted small">
                      {unreadCount > 0
                        ? `Непрочитанных: ${unreadCount}`
                        : "Все уведомления прочитаны"}
                    </p>
                  </div>
                  <div className="notification-panel-header-actions">
                    <button
                      type="button"
                      className="ghost small"
                      onClick={() => setSettingsOpen(true)}
                    >
                      Настройки
                    </button>
                    <button
                      type="button"
                      className="icon-button notification-panel-close"
                      aria-label="Закрыть уведомления"
                      onClick={() => setPanelOpen(false)}
                    >
                      ×
                    </button>
                  </div>
                </header>
                <div className="notification-panel-toolbar">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={unreadOnly}
                      disabled={controls.filterDisabled}
                      onChange={(event) => handleUnreadOnlyChange(event.target.checked)}
                    />
                    <span>Только непрочитанные</span>
                  </label>
                  <div className="notification-panel-actions">
                    <button
                      type="button"
                      className="ghost small"
                      disabled={controls.markAllReadDisabled}
                      onClick={() => void handleMarkAllRead()}
                    >
                      {readAllPending ? "Отмечаем…" : "Прочитать все"}
                    </button>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={controls.refreshDisabled}
                      onClick={() => void loadFirstPage({ unreadOnly })}
                    >
                      {loading ? "Обновление…" : "Обновить"}
                    </button>
                  </div>
                </div>
                {error ? (
                  <div className="banner error" role="alert">
                    <span>{error}</span>
                    <div className="notification-panel-actions">
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => void loadFirstPage({ unreadOnly })}
                      >
                        Повторить
                      </button>
                      <button type="button" className="ghost small" onClick={() => setError(null)}>
                        Закрыть
                      </button>
                    </div>
                  </div>
                ) : null}
                {loading && notifications.length === 0 ? (
                  <div className="notification-panel-state muted">Загрузка уведомлений…</div>
                ) : notifications.length === 0 ? (
                  <div className="notification-panel-state muted">{emptyState.message}</div>
                ) : (
                  <ul className="notification-list">
                    {notifications.map((notification) => {
                      const meta = notificationKindMeta(notification.kind);
                      const unread = isNotificationUnread(notification);
                      const navigation = resolveNotificationNavigation(notification.data);
                      const pending = pendingIds.has(notification.id);
                      const title = notificationTitleText(notification);
                      const body = notificationBodyText(notification);
                      const itemClass = unread ? "notification-item unread" : "notification-item";
                      const itemDisabled = pending || readAllPending || loadingMore;
                      const toggleLabel = unread
                        ? "Отметить прочитанным"
                        : "Отметить непрочитанным";
                      const targetLabel =
                        navigation.kind === "task" ? "Открыть задачу" : "Открыть проект";
                      return (
                        <li key={notification.id} className={itemClass}>
                          <button
                            type="button"
                            className="notification-item-main"
                            disabled={itemDisabled}
                            onClick={() => handleNotificationClick(notification)}
                          >
                            <span
                              className={`notification-kind-icon kind-${meta.tone}`}
                              aria-hidden="true"
                            >
                              {meta.icon}
                            </span>
                            <span className="notification-item-content">
                              <span className="notification-item-top">
                                <span className={`chip notification-kind-chip kind-${meta.tone}`}>
                                  {meta.label}
                                </span>
                                <time
                                  className="notification-time muted small"
                                  dateTime={notification.createdAt}
                                  title={formatNotificationAbsoluteTime(notification.createdAt)}
                                >
                                  {formatNotificationTime(notification.createdAt)}
                                </time>
                                {unread ? (
                                  <span className="notification-unread-dot" aria-hidden="true" />
                                ) : null}
                              </span>
                              <strong className="notification-title">
                                {unread ? <span className="sr-only">Непрочитанное: </span> : null}
                                {title}
                              </strong>
                              {body ? <span className="notification-body">{body}</span> : null}
                              {navigation.kind !== "none" ? (
                                <span className="notification-target muted small">
                                  {targetLabel}
                                </span>
                              ) : null}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="ghost small notification-read-toggle"
                            disabled={itemDisabled}
                            onClick={() => handleToggleRead(notification)}
                          >
                            {pending ? "…" : toggleLabel}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {hasMoreNotifications(listState) ? (
                  <div className="notification-panel-footer">
                    <span className="muted small">
                      Показано {notifications.length} из {total}
                    </span>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={controls.loadMoreDisabled}
                      onClick={() => void loadMore()}
                    >
                      {loadingMore ? "Загрузка…" : "Показать ещё"}
                    </button>
                  </div>
                ) : listState.paginationStalled && notifications.length < total ? (
                  <div className="notification-panel-footer" role="status" aria-live="polite">
                    <span className="muted small">
                      Показано {notifications.length} из {total}. Список изменился — обновите, чтобы
                      загрузить актуальные уведомления.
                    </span>
                    <button
                      type="button"
                      className="ghost small"
                      disabled={controls.refreshDisabled}
                      onClick={() => void loadFirstPage({ unreadOnly })}
                    >
                      Обновить
                    </button>
                  </div>
                ) : null}
              </section>
            </div>,
            document.body,
          )
        : null}
      {settingsOpen ? <NotificationSettingsDialog onClose={() => setSettingsOpen(false)} /> : null}
    </>
  );
}
