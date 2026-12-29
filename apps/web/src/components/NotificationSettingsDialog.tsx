import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NotificationPreferencesDto } from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import {
  NOTIFICATION_DUE_REMINDER_MINUTES_MAX,
  NOTIFICATION_DUE_REMINDER_MINUTES_MIN,
  NOTIFICATION_EVENT_DEFINITIONS,
  buildNotificationPreferencesPatch,
  hasNotificationPreferencesPatch,
  notificationSettingsDraftFromDto,
  validateNotificationSettingsDraft,
  type NotificationFlagField,
  type NotificationSettingsDraft,
} from "../lib/notifications";
import { NavIcon } from "./NavIcons";

interface NotificationSettingsDialogProps {
  onClose: () => void;
}

export function NotificationSettingsDialog({ onClose }: NotificationSettingsDialogProps) {
  const [baseline, setBaseline] = useState<NotificationPreferencesDto | null>(null);
  const [draft, setDraft] = useState<NotificationSettingsDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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
      initialFocusSelector: ".notification-settings-close",
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .getNotificationPreferences()
      .then((preferences) => {
        if (cancelled) {
          return;
        }
        setBaseline(preferences);
        setDraft(notificationSettingsDraftFromDto(preferences));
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

  const setFlag = (field: NotificationFlagField, value: boolean) => {
    setDraft((current) => {
      if (!current) {
        return current;
      }
      return { ...current, [field]: value } as NotificationSettingsDraft;
    });
    setSaveError(null);
    setNotice(null);
  };

  const setMinutes = (value: string) => {
    setDraft((current) => (current ? { ...current, dueReminderBeforeMinutes: value } : current));
    setSaveError(null);
    setNotice(null);
  };

  const handleSave = async () => {
    if (!draft || saving || loading) {
      return;
    }
    const validated = validateNotificationSettingsDraft(draft);
    if (!validated.ok) {
      setSaveError(describeApiError(400, validated.error));
      setNotice(null);
      return;
    }
    const patch = buildNotificationPreferencesPatch(baseline, validated.value);
    if (!hasNotificationPreferencesPatch(patch)) {
      setSaveError(null);
      setNotice("Изменений нет.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const updated = await api.updateNotificationPreferences(patch, "PATCH");
      setBaseline(updated);
      setDraft(notificationSettingsDraftFromDto(updated));
      setNotice("Настройки уведомлений сохранены.");
    } catch (caught) {
      setSaveError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const dueReminderDisabled = draft ? !draft.inAppDueReminder && !draft.emailDueReminder : false;

  const content = (
    <div
      className="modal-backdrop notification-settings-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="notification-settings-dialog"
        className="modal notification-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Настройки уведомлений"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2>Настройки уведомлений</h2>
            <p className="muted small">
              Выберите события и каналы доставки. По умолчанию все уведомления выключены.
            </p>
          </div>
          <button
            type="button"
            className="icon-button notification-settings-close"
            aria-label="Закрыть настройки уведомлений"
            title="Закрыть настройки уведомлений"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>
        {loading ? (
          <div className="state-card">Загрузка настроек уведомлений…</div>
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
        ) : draft ? (
          <form
            noValidate
            className="notification-settings"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <p className="banner muted-banner">
              Email-уведомления отправляются только если на сервере настроен SMTP. Включайте
              email-каналы только при наличии работающей почты.
            </p>
            <table className="notification-settings-matrix">
              <thead>
                <tr>
                  <th scope="col">Событие</th>
                  <th scope="col">В приложении</th>
                  <th scope="col">Email</th>
                </tr>
              </thead>
              <tbody>
                {NOTIFICATION_EVENT_DEFINITIONS.map((event) => (
                  <tr key={event.key}>
                    <th scope="row">{event.label}</th>
                    <td>
                      <label className="checkbox notification-settings-check">
                        <input
                          type="checkbox"
                          checked={draft[event.inAppField]}
                          disabled={saving}
                          aria-label={`${event.label}: в приложении`}
                          onChange={(changeEvent) =>
                            setFlag(event.inAppField, changeEvent.target.checked)
                          }
                        />
                      </label>
                    </td>
                    <td>
                      <label className="checkbox notification-settings-check">
                        <input
                          type="checkbox"
                          checked={draft[event.emailField]}
                          disabled={saving}
                          aria-label={`${event.label}: email`}
                          onChange={(changeEvent) =>
                            setFlag(event.emailField, changeEvent.target.checked)
                          }
                        />
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <label className="field notification-settings-field">
              <span>Напоминать заранее, минут</span>
              <input
                type="number"
                min={NOTIFICATION_DUE_REMINDER_MINUTES_MIN}
                max={NOTIFICATION_DUE_REMINDER_MINUTES_MAX}
                step={1}
                inputMode="numeric"
                value={draft.dueReminderBeforeMinutes}
                disabled={saving}
                onChange={(event) => setMinutes(event.target.value)}
              />
              <span className="muted small">
                От 0 до 43200 минут (до 30 дней).{" "}
                {dueReminderDisabled
                  ? "Напоминания о сроке выключены — значение применится после включения."
                  : "Используется для напоминаний о сроке."}
              </span>
            </label>
            {saveError ? (
              <p className="banner error" role="alert">
                {saveError}
              </p>
            ) : null}
            {notice ? (
              <p className="muted small" role="status">
                {notice}
              </p>
            ) : null}
            <div className="button-row end">
              <button type="button" className="ghost" disabled={saving} onClick={onClose}>
                Закрыть
              </button>
              <button type="submit" className="primary" disabled={saving}>
                {saving ? "Сохранение…" : "Сохранить"}
              </button>
            </div>
          </form>
        ) : null}
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return null;
  }
  return createPortal(content, document.body);
}
