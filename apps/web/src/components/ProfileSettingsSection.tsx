import { useEffect, useState, type FormEvent } from "react";
import type { UserDto } from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import {
  buildDisplayNameUpdate,
  buildEmailUpdate,
  profileInitials,
  validateProfilePasswordDraft,
} from "../lib/profile";
import type { UserRequestField, UserRequestToken } from "../lib/user-request";

interface ProfileSettingsSectionProps {
  readonly user: UserDto;
  readonly onUserUpdated: (user: UserDto, request: UserRequestToken) => void;
  readonly beginUserRequest: (field: UserRequestField) => UserRequestToken;
  readonly onLogout: () => void;
}

export function ProfileSettingsSection({
  user,
  onUserUpdated,
  beginUserRequest,
  onLogout,
}: ProfileSettingsSectionProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [email, setEmail] = useState(user.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameNotice, setNameNotice] = useState<string | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(user.displayName);
    setEmail(user.email);
  }, [user.id]);

  const handleNameSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (nameBusy) {
      return;
    }
    const update = buildDisplayNameUpdate(user, displayName);
    if (!update.ok) {
      setNameError(describeApiError(400, update.error));
      setNameNotice(null);
      return;
    }
    if (update.value === null) {
      setNameError(null);
      setNameNotice("Имя не изменилось.");
      return;
    }
    setNameBusy(true);
    setNameError(null);
    setNameNotice(null);
    const request = beginUserRequest("displayName");
    try {
      const updated = await api.updateProfile(update.value);
      onUserUpdated(updated, request);
      setDisplayName(updated.displayName);
      setNameNotice("Имя сохранено.");
    } catch (caught) {
      setNameError(errorMessage(caught));
    } finally {
      setNameBusy(false);
    }
  };

  const handleEmailSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (emailBusy) {
      return;
    }
    const update = buildEmailUpdate(user, email);
    if (!update.ok) {
      setEmailError(describeApiError(400, update.error));
      setEmailNotice(null);
      return;
    }
    if (update.value === null) {
      setEmailError(null);
      setEmailNotice("Email не изменился.");
      return;
    }
    setEmailBusy(true);
    setEmailError(null);
    setEmailNotice(null);
    const request = beginUserRequest("email");
    try {
      const updated = await api.updateProfile(update.value);
      onUserUpdated(updated, request);
      setEmail(updated.email);
      setEmailNotice("Email изменён. Текущая сессия сохранена.");
    } catch (caught) {
      setEmailError(errorMessage(caught));
    } finally {
      setEmailBusy(false);
    }
  };

  const handlePasswordSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (passwordBusy) {
      return;
    }
    const validated = validateProfilePasswordDraft(currentPassword, newPassword);
    if (!validated.ok) {
      setPasswordError(describeApiError(400, validated.error));
      setPasswordNotice(null);
      return;
    }
    setPasswordBusy(true);
    setPasswordError(null);
    setPasswordNotice(null);
    try {
      await api.changePassword(validated.value);
      setCurrentPassword("");
      setNewPassword("");
      setPasswordNotice("Пароль изменён. Остальные сессии завершены.");
    } catch (caught) {
      setPasswordError(errorMessage(caught));
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <div className="form-stack profile-settings">
      <section className="profile-card">
        <div className="profile-avatar" aria-hidden="true">
          {profileInitials(user.displayName)}
        </div>
        <div className="profile-card-main">
          <strong>{user.displayName}</strong>
          <span className="muted small">{user.email}</span>
        </div>
      </section>

      <section className="settings-section-block">
        <h3>Имя</h3>
        <form
          className="compact-form"
          noValidate
          onSubmit={(event) => void handleNameSubmit(event)}
        >
          <label className="field">
            <span>Отображаемое имя</span>
            <input
              type="text"
              autoComplete="name"
              value={displayName}
              disabled={nameBusy}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          {nameError ? (
            <p className="banner error" role="alert">
              {nameError}
            </p>
          ) : null}
          {nameNotice ? (
            <p className="muted small" role="status">
              {nameNotice}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="submit" className="primary small" disabled={nameBusy}>
              {nameBusy ? "Сохранение…" : "Сохранить имя"}
            </button>
          </div>
        </form>
      </section>

      <section className="settings-section-block">
        <h3>Email</h3>
        <form
          className="compact-form"
          noValidate
          onSubmit={(event) => void handleEmailSubmit(event)}
        >
          <label className="field">
            <span>Email для входа</span>
            <input
              type="email"
              autoComplete="email"
              value={email}
              disabled={emailBusy}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {emailError ? (
            <p className="banner error" role="alert">
              {emailError}
            </p>
          ) : null}
          {emailNotice ? (
            <p className="muted small" role="status">
              {emailNotice}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="submit" className="primary small" disabled={emailBusy}>
              {emailBusy ? "Сохранение…" : "Сменить email"}
            </button>
          </div>
        </form>
      </section>

      <section className="settings-section-block">
        <h3>Пароль</h3>
        <form
          className="compact-form"
          noValidate
          onSubmit={(event) => void handlePasswordSubmit(event)}
        >
          <label className="field">
            <span>Текущий пароль</span>
            <input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              disabled={passwordBusy}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </label>
          <label className="field">
            <span>Новый пароль</span>
            <input
              type="password"
              autoComplete="new-password"
              value={newPassword}
              disabled={passwordBusy}
              onChange={(event) => setNewPassword(event.target.value)}
            />
            <span className="muted small">
              Не короче 8 символов. Остальные сессии будут завершены.
            </span>
          </label>
          {passwordError ? (
            <p className="banner error" role="alert">
              {passwordError}
            </p>
          ) : null}
          {passwordNotice ? (
            <p className="muted small" role="status">
              {passwordNotice}
            </p>
          ) : null}
          <div className="button-row end">
            <button type="submit" className="primary small" disabled={passwordBusy}>
              {passwordBusy ? "Сохранение…" : "Сменить пароль"}
            </button>
          </div>
        </form>
      </section>

      <section className="settings-section-block settings-danger-zone">
        <div className="button-row between">
          <span className="muted small">Выход из текущей сессии на этом устройстве.</span>
          <button type="button" className="danger" onClick={onLogout}>
            Выйти из аккаунта
          </button>
        </div>
      </section>
    </div>
  );
}
