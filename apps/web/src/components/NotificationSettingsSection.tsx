import { useEffect, useState } from "react";
import type { NotificationPreferencesDto } from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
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

export interface NotificationSettingsSectionProps {
  readonly initialPreferences?: NotificationPreferencesDto;
}

export function NotificationSettingsSection({
  initialPreferences,
}: NotificationSettingsSectionProps) {
  const [baseline, setBaseline] = useState<NotificationPreferencesDto | null>(
    initialPreferences ?? null,
  );
  const [draft, setDraft] = useState<NotificationSettingsDraft | null>(() =>
    initialPreferences ? notificationSettingsDraftFromDto(initialPreferences) : null,
  );
  const [loading, setLoading] = useState(initialPreferences === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (initialPreferences !== undefined && reloadVersion === 0) {
      return;
    }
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
  }, [initialPreferences, reloadVersion]);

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

  if (loading) {
    return <div className="state-card">Загрузка настроек уведомлений…</div>;
  }

  if (loadError) {
    return (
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
    );
  }

  if (!draft) {
    return null;
  }

  return (
    <form
      noValidate
      className="notification-settings"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSave();
      }}
    >
      <p className="banner muted-banner">
        Email-уведомления отправляются только если на сервере настроен SMTP. Включайте email-каналы
        только при наличии работающей почты.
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
              <th scope="row">
                <div className="notification-settings-event-title">{event.label}</div>
                <div className="notification-settings-event-desc muted small">
                  {event.description}
                </div>
              </th>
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
        <button type="submit" className="primary" disabled={saving}>
          {saving ? "Сохранение…" : "Сохранить"}
        </button>
      </div>
    </form>
  );
}
