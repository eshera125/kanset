import { THEME_PREFERENCES, type ThemePreference } from "../lib/theme";

const THEME_LABELS: Record<ThemePreference, string> = {
  light: "Светлая",
  dark: "Тёмная",
  system: "Система",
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
            aria-pressed={active}
            onClick={() => onChange(preference)}
          >
            {THEME_LABELS[preference]}
          </button>
        );
      })}
    </div>
  );
}
