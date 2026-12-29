import { useState } from "react";
import type { InvitePreviewResponse, UserDto } from "@kanset/shared";
import {
  validateDisplayName,
  validateEmail,
  validatePassword,
  type ValidationResult,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { invitePreviewProjectLabel, workspaceRoleLabels } from "../lib/invites";

interface AuthScreenProps {
  onAuthenticated: (user: UserDto, token?: string) => Promise<void> | void;
  invitePending?: boolean;
  invitePreview?: InvitePreviewResponse | null;
  invitePreviewLoading?: boolean;
  invitePreviewError?: string | null;
  onRetryInvite?: () => void;
  onDismissInvite?: () => void;
}

const unwrapValidation = <T,>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    throw new Error(describeApiError(400, result.error));
  }
  return result.value;
};

export function AuthScreen({
  onAuthenticated,
  invitePending = false,
  invitePreview = null,
  invitePreviewLoading = false,
  invitePreviewError = null,
  onRetryInvite,
  onDismissInvite,
}: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (invitePending && (invitePreviewLoading || Boolean(invitePreviewError))) {
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const validEmail = unwrapValidation(validateEmail(email));
      const validPassword = unwrapValidation(validatePassword(password));
      if (mode === "register") {
        const validName = unwrapValidation(validateDisplayName(displayName));
        const response = await api.register({
          email: validEmail,
          password: validPassword,
          displayName: validName,
        });
        await onAuthenticated(response.user, response.token);
      } else {
        const response = await api.login({ email: validEmail, password: validPassword });
        await onAuthenticated(response.user, response.token);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const switchMode = () => {
    setMode((current) => (current === "login" ? "register" : "login"));
    setError(null);
  };

  if (invitePending && invitePreviewError) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="auth-brand">
            <img className="brand-mark" src="/icons/cat-white-192.png" alt="" aria-hidden="true" />
            <p className="eyebrow">KanSet</p>
          </div>
          <h1 className="auth-title">Приглашение недоступно</h1>
          <p className="banner error" role="alert">
            {invitePreviewError}
          </p>
          <div className="form-stack">
            {onRetryInvite ? (
              <button type="button" className="primary full-width" onClick={onRetryInvite}>
                Проверить снова
              </button>
            ) : null}
            {onDismissInvite ? (
              <button type="button" className="ghost full-width" onClick={onDismissInvite}>
                Продолжить без приглашения
              </button>
            ) : null}
          </div>
        </section>
      </main>
    );
  }

  const previewProject = invitePreview ? invitePreviewProjectLabel(invitePreview) : null;

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="auth-brand">
          <img className="brand-mark" src="/icons/cat-white-192.png" alt="" aria-hidden="true" />
          <p className="eyebrow">KanSet</p>
        </div>
        <h1 className="auth-title">{mode === "login" ? "Вход" : "Регистрация"}</h1>
        <p className="auth-subtitle">
          {invitePending
            ? "Войдите или зарегистрируйтесь, чтобы принять приглашение."
            : mode === "login"
              ? "Войдите, чтобы открыть пространства и задачи."
              : "Создайте аккаунт — личное пространство появится автоматически."}
        </p>
        {invitePending && invitePreviewLoading ? (
          <p className="invite-preview muted" role="status">
            Проверяем приглашение…
          </p>
        ) : null}
        {invitePending && invitePreview ? (
          <div className="invite-preview" aria-label="Данные приглашения">
            <p className="eyebrow">Вас приглашают</p>
            <strong>
              {invitePreview.workspaceName} · {workspaceRoleLabels[invitePreview.role]}
            </strong>
            {previewProject ? <span>{previewProject}</span> : <span>Только пространство</span>}
            <span className="muted small">
              Действует до {formatDateTime(invitePreview.expiresAt)}
            </span>
          </div>
        ) : null}
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          {mode === "register" ? (
            <label className="field">
              <span>Имя</span>
              <input
                type="text"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                autoComplete="name"
                placeholder="Как вас называть"
              />
            </label>
          ) : null}
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              placeholder="you@example.com"
            />
          </label>
          <label className="field">
            <span>Пароль</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              placeholder="Минимум 8 символов"
            />
          </label>
          {error ? (
            <p className="banner error" role="alert">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            className="primary full-width"
            disabled={submitting || (invitePending && invitePreviewLoading)}
          >
            {submitting ? "Подождите…" : mode === "login" ? "Войти" : "Создать аккаунт"}
          </button>
        </form>
        <button type="button" className="link-button" onClick={switchMode}>
          {mode === "login" ? "Нет аккаунта? Зарегистрироваться" : "Уже есть аккаунт? Войти"}
        </button>
      </section>
    </main>
  );
}
