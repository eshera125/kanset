import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import type { ResolvedTheme } from "../lib/theme";
import {
  formatWallpaperSize,
  resolveWallpaperSelection,
  userWallpaperUrl,
  WALLPAPERS,
} from "../lib/wallpapers";
import { NavIcon } from "./NavIcons";

export interface WallpaperUploadMeta {
  readonly mime: string;
  readonly size: number;
  readonly fileName?: string;
}

interface WallpaperPanelProps {
  currentId: string | null;
  theme?: ResolvedTheme;
  canEdit?: boolean;
  saving: boolean;
  error: string | null;
  wallpaperVersion?: string | null;
  uploadedMeta?: WallpaperUploadMeta | null;
  uploading?: boolean;
  onSelect: (id: string | null) => void;
  onUpload?: (file: File) => void | Promise<void>;
  onDeleteUpload?: () => void | Promise<void>;
  onClose?: () => void;
}

const mimeLabel = (mime: string): string => {
  const subtype = mime.split("/")[1]?.trim().toUpperCase() ?? "";
  return subtype === "JPEG" ? "JPEG" : subtype || mime;
};

export function WallpaperPanel({
  currentId,
  theme = "dark",
  canEdit = true,
  saving,
  error,
  wallpaperVersion = null,
  uploadedMeta = null,
  uploading = false,
  onSelect,
  onUpload,
  onDeleteUpload,
  onClose,
}: WallpaperPanelProps) {
  const onCloseRef = useRef(onClose);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!onClose) {
      return;
    }
    return registerEscapeLayer(() => onCloseRef.current?.(), ESCAPE_LAYER_PRIORITY.panel);
  }, [Boolean(onClose)]);

  const selection = resolveWallpaperSelection(currentId);
  const uploadActive = selection.kind === "user-upload";
  const uploadUrl = uploadActive ? userWallpaperUrl(wallpaperVersion) : null;
  const uploadedFileName =
    uploadActive && uploadedMeta?.fileName?.trim() ? uploadedMeta.fileName.trim() : null;

  useEffect(() => {
    setConfirmingDelete(false);
    setPreviewFailed(false);
  }, [uploadUrl]);

  const disabled = !canEdit || saving || uploading;

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUpload || disabled) {
      return;
    }
    void onUpload(file);
  };

  return (
    <section
      id="global-wallpaper-panel"
      className={`wallpaper-panel ${onClose ? "" : "wallpaper-panel-embedded"}`.trim()}
      role={onClose ? "dialog" : undefined}
      aria-label="Глобальные обои"
    >
      <header className="wallpaper-panel-head">
        <div>
          <h3>Обои</h3>
          <p className="muted small">
            Единый фон для всех досок, Сводной и рабочих экранов. Сохраняется в вашем профиле.
          </p>
        </div>
        {onClose ? (
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть выбор обоев"
            title="Закрыть выбор обоев"
            onClick={onClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        ) : null}
      </header>
      {error ? (
        <p className="banner error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="wallpaper-grid">
        <button
          type="button"
          className={`wallpaper-swatch wallpaper-none ${currentId === "none" ? "active" : ""}`}
          aria-pressed={currentId === "none"}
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
      <div className="wallpaper-upload">
        <div className="wallpaper-upload-head">
          <h4>Свои обои</h4>
          <p className="muted small">PNG, JPEG или WebP до 5 МБ.</p>
        </div>
        {uploadActive && uploadUrl && !previewFailed ? (
          <div className="wallpaper-upload-preview">
            <img src={uploadUrl} alt="Загруженные обои" onError={() => setPreviewFailed(true)} />
            <div className="wallpaper-upload-meta">
              <span className="wallpaper-swatch-label">Загруженные обои</span>
              {uploadedMeta ? (
                <span className="muted small">
                  {mimeLabel(uploadedMeta.mime)} · {formatWallpaperSize(uploadedMeta.size)}
                </span>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="muted small">
            {uploadActive ? "Не удалось загрузить превью обоев." : "Свои обои не загружены."}
          </p>
        )}
        <div className="wallpaper-upload-actions">
          <input
            ref={fileInputRef}
            type="file"
            className="wallpaper-upload-input"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Выбрать файл обоев"
            hidden
            disabled={disabled || !onUpload}
            onChange={handleFileChange}
          />
          <button
            type="button"
            className="primary small wallpaper-upload-button"
            disabled={disabled || !onUpload}
            onClick={() => fileInputRef.current?.click()}
          >
            Загрузить обои
          </button>
          {uploading ? (
            <span className="muted small" role="status">
              Загрузка…
            </span>
          ) : null}
          {uploadedFileName ? (
            <span className="muted small wallpaper-upload-filename" title={uploadedFileName}>
              Файл: {uploadedFileName}
            </span>
          ) : null}
        </div>
        {uploadActive && canEdit && onDeleteUpload ? (
          confirmingDelete ? (
            <div
              className="wallpaper-upload-confirm"
              role="group"
              aria-label="Подтверждение удаления"
            >
              <span className="small">Удалить загруженные обои?</span>
              <button
                type="button"
                className="danger small"
                disabled={disabled}
                onClick={() => {
                  setConfirmingDelete(false);
                  void onDeleteUpload();
                }}
              >
                Удалить
              </button>
              <button
                type="button"
                className="ghost small"
                disabled={disabled}
                onClick={() => setConfirmingDelete(false)}
              >
                Отмена
              </button>
            </div>
          ) : (
            <div className="wallpaper-upload-actions">
              <button
                type="button"
                className="ghost small"
                disabled={disabled}
                onClick={() => setConfirmingDelete(true)}
              >
                Удалить свои обои
              </button>
            </div>
          )
        ) : null}
      </div>
      {saving ? <p className="muted small">Сохранение…</p> : null}
    </section>
  );
}
