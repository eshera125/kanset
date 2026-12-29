import type { InvitePreviewResponse, UserDto } from "@kanset/shared";
import { formatDateTime } from "../lib/format";
import { invitePreviewProjectLabel, workspaceRoleLabels } from "../lib/invites";

interface Props {
  user: UserDto;
  preview: InvitePreviewResponse | null;
  previewLoading: boolean;
  previewError: string | null;
  busy: boolean;
  error: string | null;
  onRetryPreview: () => void;
  onAccept: () => void;
  onSwitchAccount: () => void;
  onCancel: () => void;
}

export function InviteAcceptScreen({
  user,
  preview,
  previewLoading,
  previewError,
  busy,
  error,
  onRetryPreview,
  onAccept,
  onSwitchAccount,
  onCancel,
}: Props) {
  const previewProject = preview ? invitePreviewProjectLabel(preview) : null;
  const canAccept = Boolean(preview) && !previewLoading && !previewError && !busy;
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="auth-brand">
          <img className="brand-mark" src="/icons/cat-white-192.png" alt="" aria-hidden="true" />
          <p className="eyebrow">KanSet</p>
        </div>
        <h1 className="auth-title">
          {previewError ? "Приглашение недоступно" : "Приглашение в пространство"}
        </h1>
        {previewError ? (
          <p className="banner error" role="alert">
            {previewError}
          </p>
        ) : previewLoading || !preview ? (
          <p className="invite-preview muted" role="status">
            Проверяем приглашение…
          </p>
        ) : (
          <div className="invite-preview" aria-label="Данные приглашения">
            <strong>
              {preview.workspaceName} · {workspaceRoleLabels[preview.role]}
            </strong>
            {previewProject ? <span>{previewProject}</span> : <span>Только пространство</span>}
            <span className="muted small">Действует до {formatDateTime(preview.expiresAt)}</span>
          </div>
        )}
        <p>
          Вы вошли как {user.displayName} ({user.email}).
        </p>
        {error ? (
          <p className="banner error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-stack">
          {previewError ? (
            <button
              type="button"
              className="primary full-width"
              disabled={busy || previewLoading}
              onClick={onRetryPreview}
            >
              Проверить снова
            </button>
          ) : (
            <button
              type="button"
              className="primary full-width"
              disabled={!canAccept}
              onClick={onAccept}
            >
              {busy ? "Принимаем…" : "Принять приглашение"}
            </button>
          )}
          <button
            type="button"
            className="ghost full-width"
            disabled={busy}
            onClick={onSwitchAccount}
          >
            Сменить аккаунт
          </button>
          <button type="button" className="ghost full-width" disabled={busy} onClick={onCancel}>
            {previewError ? "Перейти в приложение" : "Отмена"}
          </button>
        </div>
      </section>
    </main>
  );
}
