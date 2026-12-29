import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  MCP_TOKEN_LABEL_MAX_LENGTH,
  MCP_TOKEN_MAX_TTL_DAYS,
  type CreateMcpTokenResponse,
  type McpSettingsDto,
  type McpTokenDto,
  type McpTokenScope,
  type ProjectDto,
  type UserDto,
  type WorkspaceDto,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { formatDateTime } from "../lib/format";
import {
  START_PAGE_VIEWS,
  startPageLabel,
  type StartPagePreference,
  type StartPageView,
} from "../lib/navigation";
import type { InstallAffordance } from "../lib/pwa";
import {
  MCP_TOKEN_SCOPE_LABELS,
  MCP_TOKEN_STATUS_LABELS,
  buildCreateMcpTokenRequest,
  isMcpUnavailableError,
  mcpEffectiveWriteReason,
  mcpTokenStatus,
} from "../lib/settings";
import type { ThemePreference } from "../lib/theme";
import { NavIcon } from "./NavIcons";
import { NotificationSettingsDialog } from "./NotificationSettingsDialog";
import { ThemeSwitcher } from "./ThemeSwitcher";

type AccountSettingsTab = "profile" | "mcp";

interface AccountSettingsDialogProps {
  user: UserDto;
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
  installAffordance: InstallAffordance;
  onInstall: () => void;
  selectedWorkspace?: WorkspaceDto | null;
  activeProjects?: readonly ProjectDto[];
  startPagePreference?: StartPagePreference | null;
  onStartPageChange?: (preference: StartPagePreference | null) => void;
  onLogout: () => void;
  onClose: () => void;
}

export function AccountSettingsDialog({
  user,
  themePreference,
  onThemeChange,
  installAffordance,
  onInstall,
  selectedWorkspace = null,
  activeProjects = [],
  startPagePreference = null,
  onStartPageChange,
  onLogout,
  onClose,
}: AccountSettingsDialogProps) {
  const [tab, setTab] = useState<AccountSettingsTab>("profile");
  const [notificationSettingsOpen, setNotificationSettingsOpen] = useState(false);
  const [iosHintOpen, setIosHintOpen] = useState(false);

  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpLoaded, setMcpLoaded] = useState(false);
  const [mcpUnavailable, setMcpUnavailable] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpReload, setMcpReload] = useState(0);
  const [mcpSettings, setMcpSettings] = useState<McpSettingsDto | null>(null);
  const [tokens, setTokens] = useState<McpTokenDto[]>([]);
  const [tokenLabel, setTokenLabel] = useState("");
  const [tokenScope, setTokenScope] = useState<McpTokenScope>("read");
  const [tokenExpiresDays, setTokenExpiresDays] = useState("");
  const [createdToken, setCreatedToken] = useState<CreateMcpTokenResponse | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);

  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(
      () => onCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".account-settings-close",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  useEffect(() => {
    if (tab !== "mcp") {
      return;
    }
    let cancelled = false;
    setMcpLoading(true);
    setMcpError(null);
    setMcpUnavailable(false);
    Promise.all([api.getMcpSettings(), api.listMcpTokens()])
      .then(([settings, tokenList]) => {
        if (cancelled) {
          return;
        }
        setMcpSettings(settings);
        setTokens(tokenList);
        setMcpLoaded(true);
      })
      .catch((caught) => {
        if (cancelled) {
          return;
        }
        if (isMcpUnavailableError(caught)) {
          setMcpUnavailable(true);
          setMcpLoaded(false);
        } else {
          setMcpError(errorMessage(caught));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setMcpLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tab, mcpReload]);

  const handleToggleUserWrite = async (writeEnabled: boolean) => {
    if (mcpBusy || !mcpSettings) {
      return;
    }
    setMcpBusy(true);
    setMcpError(null);
    setMcpNotice(null);
    try {
      const updated = await api.updateMcpSettings({ writeEnabled });
      setMcpSettings(updated);
      setMcpNotice(
        writeEnabled
          ? "Запись через MCP для вашего аккаунта разрешена."
          : "Запись через MCP для вашего аккаунта отключена.",
      );
    } catch (caught) {
      if (isMcpUnavailableError(caught)) {
        setMcpUnavailable(true);
      } else {
        setMcpError(errorMessage(caught));
      }
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCreateToken = async (event: FormEvent) => {
    event.preventDefault();
    if (mcpBusy) {
      return;
    }
    const validated = buildCreateMcpTokenRequest({
      label: tokenLabel,
      scope: tokenScope,
      expiresInDays: tokenExpiresDays,
    });
    if (!validated.ok) {
      setMcpError(describeApiError(400, validated.error));
      return;
    }
    setMcpBusy(true);
    setMcpError(null);
    setMcpNotice(null);
    setCopyNotice(null);
    try {
      const created = await api.createMcpToken(validated.value);
      setCreatedToken(created);
      setTokens((current) => [created.token, ...current]);
      setTokenLabel("");
      setTokenScope("read");
      setTokenExpiresDays("");
      setMcpNotice("Токен создан. Сохраните его сейчас — он больше не будет показан.");
    } catch (caught) {
      if (isMcpUnavailableError(caught)) {
        setMcpUnavailable(true);
      } else {
        setMcpError(errorMessage(caught));
      }
    } finally {
      setMcpBusy(false);
    }
  };

  const handleRevokeToken = async (token: McpTokenDto) => {
    if (mcpBusy) {
      return;
    }
    const display = token.label || "без названия";
    if (!window.confirm(`Отозвать токен MCP «${display}»?`)) {
      return;
    }
    setMcpBusy(true);
    setMcpError(null);
    setMcpNotice(null);
    try {
      const revoked = await api.revokeMcpToken(token.id);
      setTokens((current) => current.map((item) => (item.id === revoked.id ? revoked : item)));
      setCreatedToken((current) => (current?.token.id === revoked.id ? null : current));
      setMcpNotice("Токен отозван.");
    } catch (caught) {
      if (isMcpUnavailableError(caught)) {
        setMcpUnavailable(true);
      } else {
        setMcpError(errorMessage(caught));
      }
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCopyPlaintext = async () => {
    if (!createdToken) {
      return;
    }
    try {
      await navigator.clipboard.writeText(createdToken.plaintext);
      setCopyNotice("Скопировано.");
    } catch {
      setCopyNotice("Не удалось скопировать. Скопируйте токен вручную.");
    }
  };

  const startPageValue =
    startPagePreference?.view === "project" &&
    startPagePreference.projectId !== null &&
    activeProjects.some((project) => project.id === startPagePreference.projectId)
      ? `project:${startPagePreference.projectId}`
      : startPagePreference?.view === "project"
        ? "summary"
        : (startPagePreference?.view ?? "summary");

  const handleStartPageSelect = (value: string) => {
    if (!onStartPageChange) {
      return;
    }
    if (value.startsWith("project:")) {
      const projectId = value.slice("project:".length);
      const project = activeProjects.find((item) => item.id === projectId);
      if (project) {
        onStartPageChange({
          view: "project",
          projectId: project.id,
          workspaceId: selectedWorkspace?.id ?? null,
        });
        return;
      }
      onStartPageChange({ view: "summary", projectId: null, workspaceId: null });
      return;
    }
    if ((START_PAGE_VIEWS as readonly string[]).includes(value)) {
      onStartPageChange({
        view: value as StartPageView,
        projectId: null,
        workspaceId: null,
      });
    }
  };

  const content = (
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
        id="account-settings-dialog"
        className="modal settings-modal account-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-settings-title"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id="account-settings-title">Профиль и настройки</h2>
            <p className="muted small">{user.email}</p>
          </div>
          <button
            type="button"
            className="icon-button account-settings-close"
            aria-label="Закрыть настройки аккаунта"
            title="Закрыть настройки аккаунта"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>

        <div className="tabs settings-tabs" role="tablist" aria-label="Разделы настроек аккаунта">
          <button
            type="button"
            role="tab"
            id="account-settings-tab-profile"
            aria-selected={tab === "profile"}
            aria-controls="account-settings-panel"
            className={`tab ${tab === "profile" ? "active" : ""}`}
            onClick={() => setTab("profile")}
          >
            Профиль
          </button>
          <button
            type="button"
            role="tab"
            id="account-settings-tab-mcp"
            aria-selected={tab === "mcp"}
            aria-controls="account-settings-panel"
            className={`tab ${tab === "mcp" ? "active" : ""}`}
            onClick={() => setTab("mcp")}
          >
            MCP
          </button>
        </div>

        <div
          id="account-settings-panel"
          role="tabpanel"
          aria-labelledby={
            tab === "profile" ? "account-settings-tab-profile" : "account-settings-tab-mcp"
          }
          className="settings-panel"
        >
          {tab === "profile" ? (
            <div className="form-stack">
              <section className="settings-section-block">
                <h3>Учётная запись</h3>
                <div className="field-grid">
                  <label className="field">
                    <span>Имя</span>
                    <input type="text" value={user.displayName} readOnly />
                  </label>
                  <label className="field">
                    <span>Email</span>
                    <input type="email" value={user.email} readOnly />
                  </label>
                </div>
                <p className="muted small">
                  Данные профиля доступны только для чтения (редактирование не поддерживается API).
                </p>
              </section>

              <ThemeSwitcher value={themePreference} onChange={onThemeChange} />

              <section className="settings-section-block">
                <h3>Стартовая страница</h3>
                <label className="field">
                  <span>Страница при открытии приложения</span>
                  <select
                    value={startPageValue}
                    disabled={!onStartPageChange}
                    onChange={(event) => handleStartPageSelect(event.target.value)}
                  >
                    <option value="summary">Сводная</option>
                    <option value="my-tasks">Мои задачи</option>
                    <option value="notes">Заметки</option>
                    <option value="places">Места</option>
                    <option value="calendar">Календарь</option>
                    {activeProjects.length > 0 ? (
                      <optgroup label="Проект">
                        {activeProjects.map((project) => (
                          <option key={project.id} value={`project:${project.id}`}>
                            Проект: {project.name}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                  </select>
                </label>
                <p className="muted small">
                  Сейчас: {startPageLabel(startPagePreference, activeProjects)}. По умолчанию в
                  командном пространстве открывается «Сводная».
                  {selectedWorkspace
                    ? ` Проекты выбираются из пространства «${selectedWorkspace.name}».`
                    : ""}
                </p>
              </section>

              <section className="settings-section-block">
                <h3>Уведомления</h3>
                <p className="muted small">Настройте события и каналы доставки уведомлений.</p>
                <div className="button-row">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setNotificationSettingsOpen(true)}
                  >
                    Настройки уведомлений
                  </button>
                </div>
              </section>

              {installAffordance ? (
                <section className="settings-section-block">
                  <h3>Приложение</h3>
                  <div className="button-row">
                    <button
                      type="button"
                      className="primary"
                      aria-expanded={installAffordance === "ios-hint" ? iosHintOpen : undefined}
                      onClick={() => {
                        if (installAffordance === "ios-hint") {
                          setIosHintOpen((open) => !open);
                          return;
                        }
                        onInstall();
                      }}
                    >
                      Установить приложение
                    </button>
                  </div>
                  {installAffordance === "ios-hint" && iosHintOpen ? (
                    <p className="muted small">
                      В Safari нажмите «Поделиться» → «На экран «Домой»», чтобы открыть KanSet как
                      приложение.
                    </p>
                  ) : null}
                </section>
              ) : null}

              <section className="settings-section-block settings-danger-zone">
                <div className="button-row between">
                  <span className="muted small">Выход из текущей сессии на этом устройстве.</span>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      onClose();
                      onLogout();
                    }}
                  >
                    Выйти
                  </button>
                </div>
              </section>
            </div>
          ) : (
            <div className="form-stack">
              {mcpLoading ? (
                <p className="muted small">Загрузка настроек MCP…</p>
              ) : mcpUnavailable ? (
                <div className="state-card">
                  <h3>MCP недоступен на сервере</h3>
                  <p className="muted small">
                    Эндпоинт MCP отключён или не поддерживается текущим экземпляром сервера.
                  </p>
                </div>
              ) : (
                <>
                  {mcpError ? (
                    <div className="banner error" role="alert">
                      <span>{mcpError}</span>
                      <button
                        type="button"
                        className="ghost small"
                        onClick={() => setMcpReload((value) => value + 1)}
                      >
                        Повторить
                      </button>
                    </div>
                  ) : null}
                  {mcpNotice ? (
                    <p className="muted small" role="status">
                      {mcpNotice}
                    </p>
                  ) : null}

                  {mcpSettings ? (
                    <section className="settings-section-block">
                      <h3>Доступ на запись</h3>
                      <div className="settings-status-row">
                        <span
                          className={`chip ${
                            mcpSettings.instanceWriteEnabled ? "done" : "muted-chip"
                          }`}
                        >
                          Сервер:{" "}
                          {mcpSettings.instanceWriteEnabled ? "запись включена" : "только чтение"}
                        </span>
                        <span
                          className={`chip ${
                            mcpSettings.effectiveWriteEnabled ? "done" : "muted-chip"
                          }`}
                        >
                          Итог:{" "}
                          {mcpSettings.effectiveWriteEnabled ? "чтение и запись" : "только чтение"}
                        </span>
                      </div>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={mcpSettings.userWriteEnabled}
                          disabled={mcpBusy}
                          onChange={(event) => void handleToggleUserWrite(event.target.checked)}
                        />
                        <span>Разрешить запись для моего аккаунта</span>
                      </label>
                      <p className="muted small">{mcpEffectiveWriteReason(mcpSettings)}</p>
                    </section>
                  ) : null}

                  {mcpLoaded ? (
                    <>
                      <section className="settings-section-block">
                        <h3>Создать токен</h3>
                        <p className="muted small">
                          Управление настройками и токенами доступно только по сессионной cookie.
                        </p>
                        <form
                          className="compact-form"
                          noValidate
                          onSubmit={(event) => void handleCreateToken(event)}
                        >
                          <label className="field">
                            <span>Название токена</span>
                            <input
                              type="text"
                              maxLength={MCP_TOKEN_LABEL_MAX_LENGTH}
                              value={tokenLabel}
                              disabled={mcpBusy}
                              placeholder="Например, Рабочий ноутбук"
                              onChange={(event) => setTokenLabel(event.target.value)}
                            />
                          </label>
                          <div className="field-grid">
                            <label className="field">
                              <span>Режим</span>
                              <select
                                value={tokenScope}
                                disabled={mcpBusy}
                                onChange={(event) =>
                                  setTokenScope(event.target.value as McpTokenScope)
                                }
                              >
                                <option value="read">{MCP_TOKEN_SCOPE_LABELS.read}</option>
                                <option value="agent">{MCP_TOKEN_SCOPE_LABELS.agent}</option>
                              </select>
                            </label>
                            <label className="field">
                              <span>Срок, дней (необязательно)</span>
                              <input
                                type="number"
                                min={1}
                                max={MCP_TOKEN_MAX_TTL_DAYS}
                                step={1}
                                inputMode="numeric"
                                value={tokenExpiresDays}
                                disabled={mcpBusy}
                                placeholder="Без срока"
                                onChange={(event) => setTokenExpiresDays(event.target.value)}
                              />
                            </label>
                          </div>
                          <div className="button-row end">
                            <button type="submit" className="primary small" disabled={mcpBusy}>
                              {mcpBusy ? "Создание…" : "Создать токен"}
                            </button>
                          </div>
                        </form>

                        {createdToken ? (
                          <div className="mcp-secret-box" role="status" aria-live="polite">
                            <p className="small">
                              <strong>Токен создан.</strong> Скопируйте его сейчас — он показывается
                              только один раз.
                            </p>
                            <input
                              type="text"
                              readOnly
                              value={createdToken.plaintext}
                              aria-label="Секрет нового токена MCP"
                              onFocus={(event) => event.currentTarget.select()}
                            />
                            <div className="button-row">
                              <button
                                type="button"
                                className="primary small"
                                onClick={() => void handleCopyPlaintext()}
                              >
                                Копировать токен
                              </button>
                              <button
                                type="button"
                                className="ghost small"
                                onClick={() => {
                                  setCreatedToken(null);
                                  setCopyNotice(null);
                                }}
                              >
                                Скрыть
                              </button>
                              {copyNotice ? (
                                <span className="muted small">{copyNotice}</span>
                              ) : null}
                            </div>
                          </div>
                        ) : null}
                      </section>

                      <section className="settings-section-block">
                        <h3>Токены MCP</h3>
                        {tokens.length === 0 ? (
                          <p className="muted small">Токенов пока нет.</p>
                        ) : (
                          tokens.map((token) => {
                            const status = mcpTokenStatus(token);
                            return (
                              <div className="members-row" key={token.id}>
                                <div className="settings-row-main">
                                  <strong>{token.label || "Без названия"}</strong>
                                  <span className="muted small">
                                    {MCP_TOKEN_SCOPE_LABELS[token.scope]} · создан{" "}
                                    {formatDateTime(token.createdAt)}
                                    {token.expiresAt
                                      ? ` · до ${formatDateTime(token.expiresAt)}`
                                      : ""}
                                    {token.lastUsedAt
                                      ? ` · использован ${formatDateTime(token.lastUsedAt)}`
                                      : ""}
                                  </span>
                                </div>
                                <div className="settings-row-actions">
                                  <span
                                    className={`chip ${
                                      status === "active" ? "done" : "muted-chip"
                                    }`}
                                  >
                                    {MCP_TOKEN_STATUS_LABELS[status]}
                                  </span>
                                  {status === "active" ? (
                                    <button
                                      type="button"
                                      className="ghost small"
                                      disabled={mcpBusy}
                                      onClick={() => void handleRevokeToken(token)}
                                    >
                                      Отозвать
                                    </button>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </section>
                    </>
                  ) : null}
                </>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return null;
  }
  return (
    <>
      {createPortal(content, document.body)}
      {notificationSettingsOpen ? (
        <NotificationSettingsDialog onClose={() => setNotificationSettingsOpen(false)} />
      ) : null}
    </>
  );
}
