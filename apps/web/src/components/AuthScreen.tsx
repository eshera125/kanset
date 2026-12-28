import { useState } from "react";
import type { UserDto } from "@kanset/shared";
import {
  validateDisplayName,
  validateEmail,
  validatePassword,
  type ValidationResult,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";

interface AuthScreenProps {
  onAuthenticated: (user: UserDto, token?: string) => Promise<void> | void;
  invitePending?: boolean;
}

const unwrapValidation = <T,>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    throw new Error(describeApiError(400, result.error));
  }
  return result.value;
};

export function AuthScreen({ onAuthenticated, invitePending = false }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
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

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <p className="eyebrow">KanSet</p>
        <h1 className="auth-title">{mode === "login" ? "Вход" : "Регистрация"}</h1>
        <p className="auth-subtitle">
          {invitePending
            ? "Войдите или зарегистрируйтесь, чтобы принять приглашение."
            : mode === "login"
              ? "Войдите, чтобы открыть пространства и задачи."
              : "Создайте аккаунт — личное пространство появится автоматически."}
        </p>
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
          <button type="submit" className="primary full-width" disabled={submitting}>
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
