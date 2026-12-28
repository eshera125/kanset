import { THEME_PREFERENCES, type ThemePreference } from "../lib/theme";

const THEME_LABELS: Record<ThemePreference, string> = {
  light: "Светлая",
  dark: "Тёмная",
  system: "Системная",
};

const THEME_ICONS: Record<ThemePreference, string> = {
  light: "☀",
  dark: "☾",
  system: "◐",
};

interface ThemeSwitcherProps {
  value: ThemePreference;
  onChange: (value: ThemePreference) => void;
}

export function ThemeSwitcher({ value, onChange }: ThemeSwitcherProps) {
  return (
    <div className="theme-switcher" role="group" aria-label="Тема оформления">
      {THEME_PREFERENCES.map((preference) => {
        const active = value === preference;
        return (
          <button
            key={preference}
            type="button"
            className={`theme-option ${active ? "active" : ""}`}
            aria-label={THEME_LABELS[preference]}
            title={THEME_LABELS[preference]}
            aria-pressed={active}
            onClick={() => onChange(preference)}
          >
            <span aria-hidden="true">{THEME_ICONS[preference]}</span>
          </button>
        );
      })}
    </div>
  );
}
