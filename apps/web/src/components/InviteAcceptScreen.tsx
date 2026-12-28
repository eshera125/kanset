import type { UserDto } from "@kanset/shared";

interface Props {
  user: UserDto;
  busy: boolean;
  error: string | null;
  onAccept: () => void;
  onSwitchAccount: () => void;
  onCancel: () => void;
}

export function InviteAcceptScreen({
  user,
  busy,
  error,
  onAccept,
  onSwitchAccount,
  onCancel,
}: Props) {
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <p className="eyebrow">KanSet</p>
        <h1 className="auth-title">Приглашение в пространство</h1>
        <p>
          Вы вошли как {user.displayName} ({user.email}).
        </p>
        {error ? (
          <p className="banner error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-stack">
          <button type="button" className="primary full-width" disabled={busy} onClick={onAccept}>
            {busy ? "Принимаем…" : "Принять приглашение"}
          </button>
          <button
            type="button"
            className="ghost full-width"
            disabled={busy}
            onClick={onSwitchAccount}
          >
            Сменить аккаунт
          </button>
          <button type="button" className="ghost full-width" disabled={busy} onClick={onCancel}>
            Перейти в приложение
          </button>
        </div>
      </section>
    </main>
  );
}
