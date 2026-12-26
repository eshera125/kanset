import { useEffect, useRef } from "react";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import type { ResolvedTheme } from "../lib/theme";
import { WALLPAPERS } from "../lib/wallpapers";

interface WallpaperPanelProps {
  currentId: string | null;
  theme?: ResolvedTheme;
  canEdit: boolean;
  saving: boolean;
  error: string | null;
  onSelect: (id: string | null) => void;
  onClose: () => void;
}

export function WallpaperPanel({
  currentId,
  theme = "dark",
  canEdit,
  saving,
  error,
  onSelect,
  onClose,
}: WallpaperPanelProps) {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.panel);
  }, []);

  const disabled = !canEdit || saving;

  return (
    <section
      id="project-wallpaper-panel"
      className="wallpaper-panel"
      role="dialog"
      aria-label="Обои проекта"
    >
      <header className="wallpaper-panel-head">
        <div>
          <h3>Обои проекта</h3>
          <p className="muted small">Встроенная галерея градиентов. Без загрузки файлов.</p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Закрыть выбор обоев"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {error ? (
        <p className="banner error" role="alert">
          {error}
        </p>
      ) : null}
      {!canEdit ? (
        <p className="muted small">Для изменения обоев нужно право управления доской проекта.</p>
      ) : null}
      <div className="wallpaper-grid">
        <button
          type="button"
          className={`wallpaper-swatch wallpaper-none ${currentId === null ? "active" : ""}`}
          aria-pressed={currentId === null}
          disabled={disabled}
          onClick={() => onSelect(null)}
        >
          <span className="wallpaper-swatch-label">Без обоев</span>
        </button>
        {WALLPAPERS.map((preset) => {
          const active = currentId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`wallpaper-swatch ${active ? "active" : ""}`}
              style={{ backgroundImage: theme === "light" ? preset.light : preset.dark }}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onSelect(preset.id)}
            >
              <span className="wallpaper-swatch-label">{preset.name}</span>
            </button>
          );
        })}
      </div>
      {saving ? <p className="muted small">Сохранение…</p> : null}
    </section>
  );
}
