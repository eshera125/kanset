import { useEffect, useRef, useState } from "react";
import type {
  CalendarFeedTokenDto,
  CalendarSubscriptionDto,
  CreateCalendarFeedTokenResponse,
  WorkspaceDto,
} from "@kanset/shared";
import { api } from "../api";
import {
  applyFeedTokenRevokeToCreatedToken,
  canStartCalendarFeedTokenOperation,
  canStartSubscriptionOperation,
  createCalendarFeedTokenLockState,
  createSubscriptionLockState,
  feedTokenDisplayLabel,
  feedTokenStatusLabel,
  isCalendarFeedTokenBusy,
  isSubscriptionBusy,
  isSubscriptionIdBusy,
  runLockedCalendarFeedTokenOperation,
  runLockedSubscriptionOperation,
  safeCalendarColor,
  syncSubscriptionEditorWithUpdate,
  toPublicFeedUrl,
  validateCalendarFeedTokenLabelInput,
  validateCalendarSubscriptionForm,
  type CalendarFeedTokenLockController,
  type CalendarFeedTokenLockState,
  type CalendarSubscriptionEditorSnapshot,
  type CalendarSubscriptionFormDraft,
  type CalendarSubscriptionLockState,
  type SubscriptionLockController,
} from "../lib/calendar";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { formatDateTime } from "../lib/format";
import { NavIcon } from "./NavIcons";

interface CalendarSettingsDialogProps {
  workspace: WorkspaceDto;
  onClose: () => void;
  onChanged: () => void;
}

const emptySubscriptionDraft = (): CalendarSubscriptionFormDraft => ({
  name: "",
  url: "",
  color: "",
  enabled: true,
});

export function CalendarSettingsDialog({
  workspace,
  onClose,
  onChanged,
}: CalendarSettingsDialogProps) {
  const [tokens, setTokens] = useState<CalendarFeedTokenDto[]>([]);
  const [subscriptions, setSubscriptions] = useState<CalendarSubscriptionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [tokenLabel, setTokenLabel] = useState("");
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenNotice, setTokenNotice] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<CreateCalendarFeedTokenResponse | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [tokenLock, setTokenLock] = useState<CalendarFeedTokenLockState>(() =>
    createCalendarFeedTokenLockState(),
  );
  const tokenLockRef = useRef<CalendarFeedTokenLockState>(tokenLock);
  const tokenBusy = isCalendarFeedTokenBusy(tokenLock);
  const tokenSubmitting = tokenLock.active?.kind === "create";
  const revokingId = tokenLock.active?.kind === "revoke" ? tokenLock.active.id : null;
  const tokenLockController: CalendarFeedTokenLockController = {
    getState: () => tokenLockRef.current,
    setState: (next) => {
      tokenLockRef.current = next;
      setTokenLock(next);
    },
  };
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [subscriptionNotice, setSubscriptionNotice] = useState<string | null>(null);
  const [editorState, setEditorState] = useState<CalendarSubscriptionEditorSnapshot>(() => ({
    editor: null,
    draft: emptySubscriptionDraft(),
  }));
  const { editor, draft } = editorState;
  const readOnly = workspace.role === "guest";
  const [editorError, setEditorError] = useState<string | null>(null);
  const [subscriptionLock, setSubscriptionLock] = useState<CalendarSubscriptionLockState>(() =>
    createSubscriptionLockState(),
  );
  const subscriptionLockRef = useRef<CalendarSubscriptionLockState>(subscriptionLock);
  const editorSaving = subscriptionLock.editorSaving;
  const subscriptionsBusy = isSubscriptionBusy(subscriptionLock);
  const lockController: SubscriptionLockController = {
    getState: () => subscriptionLockRef.current,
    setState: (next) => {
      subscriptionLockRef.current = next;
      setSubscriptionLock(next);
    },
  };
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.modal);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    return attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: 'input[type="text"]',
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([api.listFeedTokens(), api.listSubscriptions()])
      .then(([tokenList, subscriptionList]) => {
        if (cancelled) {
          return;
        }
        setTokens(tokenList);
        setSubscriptions(subscriptionList);
      })
      .catch((caught) => {
        if (!cancelled) {
          setLoadError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadVersion]);

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNotice(`${label} скопирован.`);
    } catch {
      setCopyNotice("Не удалось скопировать. Скопируйте вручную.");
    }
  };

  const handleCreateToken = async () => {
    if (!canStartCalendarFeedTokenOperation(tokenLockRef.current)) {
      return;
    }
    const validated = validateCalendarFeedTokenLabelInput(tokenLabel);
    if (!validated.ok) {
      setTokenError(describeApiError(400, validated.error));
      return;
    }
    await runLockedCalendarFeedTokenOperation(tokenLockController, { kind: "create" }, async () => {
      setTokenError(null);
      setTokenNotice(null);
      setCopyNotice(null);
      try {
        const created = await api.createFeedToken(
          validated.value === null ? {} : { label: validated.value },
          workspace.id,
        );
        setTokens((current) => [
          created.token,
          ...current.filter((item) => item.id !== created.token.id),
        ]);
        setCreatedToken(created);
        setTokenLabel("");
        setTokenNotice("Токен создан. Ссылка показана один раз — скопируйте её сейчас.");
        onChanged();
      } catch (caught) {
        setTokenError(errorMessage(caught));
      }
    });
  };

  const handleRevokeToken = async (token: CalendarFeedTokenDto) => {
    if (!canStartCalendarFeedTokenOperation(tokenLockRef.current)) {
      return;
    }
    const label = feedTokenDisplayLabel(token);
    if (!window.confirm(`Отозвать токен «${label}»? Ссылка перестанет работать.`)) {
      return;
    }
    await runLockedCalendarFeedTokenOperation(
      tokenLockController,
      { kind: "revoke", id: token.id },
      async () => {
        setTokenError(null);
        setTokenNotice(null);
        try {
          const updated = await api.revokeFeedToken(token.id, workspace.id);
          setTokens((current) => current.map((item) => (item.id === updated.id ? updated : item)));
          setCreatedToken((current) => applyFeedTokenRevokeToCreatedToken(current, updated));
          if (createdToken?.token.id === updated.id) {
            setCopyNotice(null);
          }
          onChanged();
        } catch (caught) {
          setTokenError(errorMessage(caught));
        }
      },
    );
  };

  const openCreateSubscription = () => {
    if (!canStartSubscriptionOperation(subscriptionLockRef.current)) {
      return;
    }
    setEditorState({ editor: { mode: "create" }, draft: emptySubscriptionDraft() });
    setEditorError(null);
    setSubscriptionNotice(null);
  };

  const openEditSubscription = (subscription: CalendarSubscriptionDto) => {
    if (!canStartSubscriptionOperation(subscriptionLockRef.current)) {
      return;
    }
    setEditorState({
      editor: { mode: "edit", subscription },
      draft: {
        name: subscription.name,
        url: subscription.url,
        color: subscription.color ?? "",
        enabled: subscription.enabled,
      },
    });
    setEditorError(null);
    setSubscriptionNotice(null);
  };

  const closeEditor = () => {
    setEditorState({ editor: null, draft: emptySubscriptionDraft() });
    setEditorError(null);
  };

  const patchDraft = (patch: Partial<CalendarSubscriptionFormDraft>) => {
    setEditorState((current) => ({ ...current, draft: { ...current.draft, ...patch } }));
    setEditorError(null);
  };

  const handleSaveSubscription = async () => {
    if (!editor || !canStartSubscriptionOperation(subscriptionLockRef.current)) {
      return;
    }
    const validated = validateCalendarSubscriptionForm(draft);
    if (!validated.ok) {
      setEditorError(describeApiError(400, validated.error));
      return;
    }
    await runLockedSubscriptionOperation(lockController, { kind: "editor" }, async () => {
      setEditorError(null);
      try {
        if (editor.mode === "edit") {
          const updated = await api.updateSubscription(
            editor.subscription.id,
            validated.value,
            workspace.id,
          );
          setSubscriptions((current) =>
            current.map((item) => (item.id === updated.id ? updated : item)),
          );
          setSubscriptionNotice("Подписка сохранена.");
        } else {
          const created = await api.createSubscription(validated.value, workspace.id);
          setSubscriptions((current) => [...current, created]);
          setSubscriptionNotice("Подписка добавлена.");
        }
        closeEditor();
        onChanged();
      } catch (caught) {
        setEditorError(errorMessage(caught));
      }
    });
  };

  const handleToggleSubscription = async (
    subscription: CalendarSubscriptionDto,
    enabled: boolean,
  ) => {
    await runLockedSubscriptionOperation(
      lockController,
      { kind: "subscription", id: subscription.id },
      async () => {
        setSubscriptionError(null);
        setSubscriptionNotice(null);
        try {
          const updated = await api.updateSubscription(subscription.id, { enabled }, workspace.id);
          setSubscriptions((current) =>
            current.map((item) => (item.id === updated.id ? updated : item)),
          );
          setEditorState((current) => syncSubscriptionEditorWithUpdate(current, updated));
          onChanged();
        } catch (caught) {
          setSubscriptionError(errorMessage(caught));
        }
      },
    );
  };

  const handleDeleteSubscription = async (subscription: CalendarSubscriptionDto) => {
    if (!canStartSubscriptionOperation(subscriptionLockRef.current)) {
      return;
    }
    if (!window.confirm(`Удалить подписку «${subscription.name}»?`)) {
      return;
    }
    await runLockedSubscriptionOperation(
      lockController,
      { kind: "subscription", id: subscription.id },
      async () => {
        setSubscriptionError(null);
        setSubscriptionNotice(null);
        try {
          await api.deleteSubscription(subscription.id, workspace.id);
          setSubscriptions((current) => current.filter((item) => item.id !== subscription.id));
          setEditorState((current) =>
            current.editor?.mode === "edit" && current.editor.subscription.id === subscription.id
              ? { editor: null, draft: emptySubscriptionDraft() }
              : current,
          );
          setSubscriptionNotice("Подписка удалена.");
          onChanged();
        } catch (caught) {
          setSubscriptionError(errorMessage(caught));
        }
      },
    );
  };

  const handleRefreshSubscription = async (subscription: CalendarSubscriptionDto) => {
    await runLockedSubscriptionOperation(
      lockController,
      { kind: "subscription", id: subscription.id },
      async () => {
        setSubscriptionError(null);
        setSubscriptionNotice(null);
        try {
          const result = await api.refreshSubscription(subscription.id, workspace.id);
          setSubscriptionNotice(
            `Календарь «${subscription.name}» обновлён: событий — ${result.events.length}.`,
          );
          onChanged();
        } catch (caught) {
          setSubscriptionError(errorMessage(caught));
        }
      },
    );
  };

  const origin = typeof window === "undefined" ? null : window.location.origin;
  const publicFeedUrl = createdToken ? toPublicFeedUrl(createdToken.feedUrl, origin) : null;
  const draftColor = safeCalendarColor(draft.color);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="calendar-settings-dialog"
        className="modal calendar-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Настройки календаря"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2>Настройки календаря</h2>
            <p className="muted small">
              {workspace.name} · персональные ICS-токены и внешние подписки
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>
        {readOnly ? (
          <p className="banner muted-banner" role="status">
            Только просмотр: гостевой роли недоступно изменение календарных токенов и подписок.
          </p>
        ) : null}
        {loading ? (
          <div className="state-card">Загрузка настроек календаря…</div>
        ) : loadError ? (
          <div className="banner error" role="alert">
            <span>{loadError}</span>
            <button
              type="button"
              className="ghost small"
              onClick={() => setReloadVersion((value) => value + 1)}
            >
              Повторить
            </button>
          </div>
        ) : (
          <div className="calendar-settings">
            <section
              className="calendar-settings-section"
              aria-labelledby="calendar-feed-tokens-heading"
            >
              <div className="field-settings-heading">
                <div>
                  <h3 id="calendar-feed-tokens-heading">ICS feed-токены</h3>
                  <p className="muted small">
                    Персональные ссылки для подписки внешних календарей на ваши задачи KanSet.
                  </p>
                </div>
              </div>
              <form
                className="calendar-settings-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleCreateToken();
                }}
              >
                <label className="field">
                  <span>Метка токена (необязательно)</span>
                  <input
                    type="text"
                    value={tokenLabel}
                    disabled={readOnly || tokenBusy}
                    placeholder="Например, Ноутбук"
                    onChange={(event) => {
                      setTokenLabel(event.target.value);
                      setTokenError(null);
                    }}
                  />
                </label>
                <button type="submit" className="primary small" disabled={readOnly || tokenBusy}>
                  {tokenSubmitting ? "Создание…" : "Создать токен"}
                </button>
              </form>
              {tokenError ? (
                <p className="banner error" role="alert">
                  {tokenError}
                </p>
              ) : null}
              {tokenNotice ? (
                <p className="muted small" role="status">
                  {tokenNotice}
                </p>
              ) : null}
              {createdToken && publicFeedUrl ? (
                <div className="calendar-secret-box" role="status">
                  <p className="banner warning">
                    Скопируйте ссылку сейчас: plaintext токена показывается только один раз и больше
                    не будет доступен.
                  </p>
                  <label className="field">
                    <span>Ссылка для внешнего календаря</span>
                    <div className="calendar-feed-url-row">
                      <input
                        type="text"
                        readOnly
                        value={publicFeedUrl}
                        aria-label="Публичная ссылка ICS"
                        onFocus={(event) => event.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => void copyText(publicFeedUrl, "Ссылка")}
                      >
                        Копировать ссылку
                      </button>
                    </div>
                  </label>
                  <div className="field">
                    <span>Токен</span>
                    <div className="calendar-feed-url-row">
                      <code className="calendar-token-plaintext">{createdToken.plaintext}</code>
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => void copyText(createdToken.plaintext, "Токен")}
                      >
                        Копировать токен
                      </button>
                    </div>
                  </div>
                  <div className="button-row">
                    <button
                      type="button"
                      className="ghost small"
                      onClick={() => {
                        setCreatedToken(null);
                        setCopyNotice(null);
                        setTokenNotice(null);
                      }}
                    >
                      Скрыть
                    </button>
                    {copyNotice ? (
                      <span className="muted small" role="status">
                        {copyNotice}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <h4 className="calendar-settings-subheading">Ваши токены</h4>
              {tokens.length === 0 ? (
                <p className="muted small">Токенов пока нет.</p>
              ) : (
                <ul className="calendar-settings-list">
                  {tokens.map((token) => {
                    const revoked = token.revokedAt !== null;
                    const statusClass = revoked
                      ? "chip calendar-token-status kind-revoked"
                      : "chip calendar-token-status kind-active";
                    return (
                      <li
                        key={token.id}
                        className={`calendar-token-row ${revoked ? "revoked" : ""}`}
                      >
                        <div className="calendar-token-info">
                          <strong>{feedTokenDisplayLabel(token)}</strong>
                          <span className="muted small">
                            Создан: {formatDateTime(token.createdAt)}
                          </span>
                          <span className="muted small">
                            Последнее использование:{" "}
                            {token.lastUsedAt
                              ? formatDateTime(token.lastUsedAt)
                              : "не использовался"}
                          </span>
                          {token.revokedAt ? (
                            <span className="muted small">
                              Отозван: {formatDateTime(token.revokedAt)}
                            </span>
                          ) : null}
                        </div>
                        <div className="calendar-token-actions">
                          <span className={statusClass}>{feedTokenStatusLabel(token)}</span>
                          {!revoked ? (
                            <button
                              type="button"
                              className="danger small"
                              disabled={readOnly || tokenBusy}
                              onClick={() => void handleRevokeToken(token)}
                            >
                              {revokingId === token.id ? "Отзыв…" : "Отозвать"}
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section
              className="calendar-settings-section"
              aria-labelledby="calendar-subscriptions-heading"
            >
              <div className="field-settings-heading">
                <div>
                  <h3 id="calendar-subscriptions-heading">Внешние ICS-подписки</h3>
                  <p className="muted small">
                    Публичные и приватные ICS-ленты, которые отображаются в общем календаре.
                  </p>
                </div>
                <button
                  type="button"
                  className="primary small"
                  disabled={readOnly || subscriptionsBusy}
                  onClick={openCreateSubscription}
                >
                  Добавить подписку
                </button>
              </div>
              {subscriptionError ? (
                <p className="banner error" role="alert">
                  {subscriptionError}
                </p>
              ) : null}
              {subscriptionNotice ? (
                <p className="muted small" role="status">
                  {subscriptionNotice}
                </p>
              ) : null}
              {subscriptions.length === 0 ? (
                <p className="muted small">Внешних подписок пока нет.</p>
              ) : (
                <ul className="calendar-settings-list">
                  {subscriptions.map((subscription) => {
                    const color = safeCalendarColor(subscription.color);
                    const rowBusy = isSubscriptionIdBusy(subscriptionLock, subscription.id);
                    return (
                      <li key={subscription.id} className="calendar-subscription-row">
                        <div className="calendar-subscription-info">
                          <div className="calendar-subscription-title">
                            <span
                              className="calendar-color-dot"
                              style={color ? { backgroundColor: color } : undefined}
                              aria-hidden="true"
                            />
                            <strong>{subscription.name}</strong>
                            <span className="chip calendar-subscription-status">
                              {subscription.enabled ? "Включена" : "Выключена"}
                            </span>
                          </div>
                          <span
                            className="calendar-subscription-url muted small"
                            title={subscription.url}
                          >
                            {subscription.url}
                          </span>
                          <label className="checkbox">
                            <input
                              type="checkbox"
                              checked={subscription.enabled}
                              disabled={readOnly || subscriptionsBusy}
                              onChange={(event) =>
                                void handleToggleSubscription(subscription, event.target.checked)
                              }
                            />
                            <span>Показывать в календаре</span>
                          </label>
                        </div>
                        <div className="calendar-subscription-actions">
                          <button
                            type="button"
                            className="ghost small"
                            disabled={readOnly || subscriptionsBusy}
                            onClick={() => void handleRefreshSubscription(subscription)}
                          >
                            {rowBusy ? "Обновление…" : "Обновить"}
                          </button>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={readOnly || subscriptionsBusy}
                            onClick={() => openEditSubscription(subscription)}
                          >
                            Изменить
                          </button>
                          <button
                            type="button"
                            className="danger small"
                            disabled={readOnly || subscriptionsBusy}
                            onClick={() => void handleDeleteSubscription(subscription)}
                          >
                            Удалить
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              {editor && !readOnly ? (
                <form
                  noValidate
                  className="calendar-settings-form calendar-subscription-editor"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void handleSaveSubscription();
                  }}
                >
                  <h4>{editor.mode === "create" ? "Новая подписка" : "Изменение подписки"}</h4>
                  <div className="field-grid">
                    <label className="field">
                      <span>Название</span>
                      <input
                        type="text"
                        value={draft.name}
                        disabled={editorSaving}
                        placeholder="Например, Рабочий календарь"
                        onChange={(event) => patchDraft({ name: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>Ссылка на ICS</span>
                      <input
                        type="url"
                        value={draft.url}
                        disabled={editorSaving}
                        placeholder="https://example.com/calendar.ics"
                        onChange={(event) => patchDraft({ url: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span>Цвет (необязательно)</span>
                      <div className="calendar-color-input">
                        <span
                          className="calendar-color-dot"
                          style={draftColor ? { backgroundColor: draftColor } : undefined}
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={draft.color}
                          disabled={editorSaving}
                          placeholder="#336699"
                          onChange={(event) => patchDraft({ color: event.target.value })}
                        />
                      </div>
                    </label>
                  </div>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      disabled={subscriptionsBusy}
                      onChange={(event) => patchDraft({ enabled: event.target.checked })}
                    />
                    <span>Включить подписку</span>
                  </label>
                  {editorError ? (
                    <p className="banner error" role="alert">
                      {editorError}
                    </p>
                  ) : null}
                  <div className="button-row end">
                    <button
                      type="button"
                      className="ghost"
                      disabled={editorSaving}
                      onClick={closeEditor}
                    >
                      Отмена
                    </button>
                    <button type="submit" className="primary" disabled={subscriptionsBusy}>
                      {editorSaving
                        ? "Сохранение…"
                        : editor.mode === "create"
                          ? "Добавить"
                          : "Сохранить"}
                    </button>
                  </div>
                </form>
              ) : null}
            </section>
          </div>
        )}
      </section>
    </div>
  );
}
