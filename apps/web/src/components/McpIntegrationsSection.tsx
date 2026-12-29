import { useEffect, useState, type FormEvent } from "react";
import {
  MCP_TOKEN_LABEL_MAX_LENGTH,
  MCP_TOKEN_MAX_TTL_DAYS,
  type CreateMcpTokenResponse,
  type McpSettingsDto,
  type McpTokenDto,
  type McpTokenScope,
  type WorkspaceDto,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { displayWorkspaceName, formatDateTime } from "../lib/format";
import {
  MCP_TOKEN_SCOPE_LABELS,
  MCP_TOKEN_STATUS_LABELS,
  buildCreateMcpTokenRequest,
  isMcpUnavailableError,
  mcpEffectiveWriteReason,
  mcpTokenStatus,
} from "../lib/settings";

export interface McpIntegrationsInitialState {
  readonly settings: McpSettingsDto | null;
  readonly tokens: readonly McpTokenDto[];
  readonly createdToken?: CreateMcpTokenResponse | null;
  readonly unavailable?: boolean;
}

export interface McpIntegrationsSectionProps {
  readonly selectedWorkspace?: WorkspaceDto | null;
  readonly onOpenCalendar?: () => void;
  readonly initialMcpState?: McpIntegrationsInitialState;
}

export function McpIntegrationsSection({
  selectedWorkspace = null,
  onOpenCalendar,
  initialMcpState,
}: McpIntegrationsSectionProps) {
  const [mcpLoading, setMcpLoading] = useState(initialMcpState === undefined);
  const [mcpLoaded, setMcpLoaded] = useState(
    initialMcpState !== undefined && !initialMcpState.unavailable,
  );
  const [mcpUnavailable, setMcpUnavailable] = useState(Boolean(initialMcpState?.unavailable));
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpReload, setMcpReload] = useState(0);
  const [mcpSettings, setMcpSettings] = useState<McpSettingsDto | null>(
    initialMcpState?.settings ?? null,
  );
  const [tokens, setTokens] = useState<McpTokenDto[]>(() =>
    initialMcpState ? [...initialMcpState.tokens] : [],
  );
  const [tokenLabel, setTokenLabel] = useState("");
  const [tokenScope, setTokenScope] = useState<McpTokenScope>("read");
  const [tokenExpiresDays, setTokenExpiresDays] = useState("");
  const [createdToken, setCreatedToken] = useState<CreateMcpTokenResponse | null>(
    initialMcpState?.createdToken ?? null,
  );
  const [copyNotice, setCopyNotice] = useState<string | null>(null);

  useEffect(() => {
    if (initialMcpState !== undefined && mcpReload === 0) {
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
  }, [initialMcpState, mcpReload]);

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

  return (
    <div className="form-stack">
      <section className="settings-section-block">
        <h3>MCP для AI-агентов</h3>
        <p className="muted small">
          Подключите AI-агента к KanSet по протоколу MCP. Токены создаются здесь и показывают секрет
          только один раз.
        </p>
      </section>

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
                  className={`chip ${mcpSettings.instanceWriteEnabled ? "done" : "muted-chip"}`}
                >
                  Сервер: {mcpSettings.instanceWriteEnabled ? "запись включена" : "только чтение"}
                </span>
                <span
                  className={`chip ${mcpSettings.effectiveWriteEnabled ? "done" : "muted-chip"}`}
                >
                  Итог: {mcpSettings.effectiveWriteEnabled ? "чтение и запись" : "только чтение"}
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
                        onChange={(event) => setTokenScope(event.target.value as McpTokenScope)}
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
                      <strong>Токен создан.</strong> Скопируйте его сейчас — он показывается только
                      один раз.
                    </p>
                    <input
                      type="text"
                      readOnly
                      autoComplete="off"
                      spellCheck={false}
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
                      {copyNotice ? <span className="muted small">{copyNotice}</span> : null}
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
                            {token.expiresAt ? ` · до ${formatDateTime(token.expiresAt)}` : ""}
                            {token.lastUsedAt
                              ? ` · использован ${formatDateTime(token.lastUsedAt)}`
                              : ""}
                          </span>
                        </div>
                        <div className="settings-row-actions">
                          <span className={`chip ${status === "active" ? "done" : "muted-chip"}`}>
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

      {selectedWorkspace ? (
        <section className="settings-section-block">
          <h3>Календарные подписки</h3>
          <p className="muted small">
            Внешние iCal-подписки и экспортная лента пространства «
            {displayWorkspaceName(selectedWorkspace)}» настраиваются в разделе «Календарь» →
            «Настройки календаря».
          </p>
          {onOpenCalendar ? (
            <div className="button-row">
              <button type="button" className="ghost small" onClick={onOpenCalendar}>
                Открыть календарь
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
