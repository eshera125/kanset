import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import type { ResolvedTheme } from "../lib/theme";
import {
  formatWallpaperSize,
  projectWallpaperUrl,
  resolveWallpaperSelection,
  WALLPAPERS,
  workspaceWallpaperUrl,
  type WallpaperScope,
} from "../lib/wallpapers";
import { NavIcon } from "./NavIcons";

export interface WallpaperUploadMeta {
  readonly mime: string;
  readonly size: number;
}

interface WallpaperPanelProps {
  currentId: string | null;
  workspaceCurrentId?: string | null;
  theme?: ResolvedTheme;
  canEdit: boolean;
  canEditWorkspace?: boolean;
  saving: boolean;
  error: string | null;
  projectId?: string | null;
  workspaceId?: string | null;
  wallpaperVersion?: string | null;
  workspaceWallpaperVersion?: string | null;
  uploadedMeta?: WallpaperUploadMeta | null;
  workspaceUploadedMeta?: WallpaperUploadMeta | null;
  uploading?: boolean;
  onSelect: (id: string | null, scope: WallpaperScope) => void;
  onUpload?: (file: File, scope: WallpaperScope) => void | Promise<void>;
  onDeleteUpload?: (scope: WallpaperScope) => void | Promise<void>;
  onClose: () => void;
}

const mimeLabel = (mime: string): string => {
  const subtype = mime.split("/")[1]?.trim().toUpperCase() ?? "";
  return subtype === "JPEG" ? "JPEG" : subtype || mime;
};

export function WallpaperPanel({
  currentId,
  workspaceCurrentId = null,
  theme = "dark",
  canEdit,
  canEditWorkspace = false,
  saving,
  error,
  projectId = null,
  workspaceId = null,
  wallpaperVersion = null,
  workspaceWallpaperVersion = null,
  uploadedMeta = null,
  workspaceUploadedMeta = null,
  uploading = false,
  onSelect,
  onUpload,
  onDeleteUpload,
  onClose,
}: WallpaperPanelProps) {
  const onCloseRef = useRef(onClose);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [scope, setScope] = useState<WallpaperScope>("project");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    return registerEscapeLayer(() => onCloseRef.current(), ESCAPE_LAYER_PRIORITY.panel);
  }, []);

  const activeCurrentId =
    scope === "workspace" ? workspaceCurrentId : (currentId ?? workspaceCurrentId);
  const selection = resolveWallpaperSelection(activeCurrentId);
  const uploadProjectId = selection.kind === "upload" ? selection.projectId : null;
  const uploadWorkspaceId = selection.kind === "workspace-upload" ? selection.workspaceId : null;
  const uploadActive = uploadWorkspaceId !== null || uploadProjectId !== null;
  const activeVersion =
    uploadWorkspaceId !== null || scope === "workspace"
      ? workspaceWallpaperVersion
      : wallpaperVersion;
  const activeMeta =
    uploadWorkspaceId !== null || scope === "workspace" ? workspaceUploadedMeta : uploadedMeta;
  const uploadUrl = uploadWorkspaceId
    ? workspaceWallpaperUrl(workspaceId ?? uploadWorkspaceId, activeVersion)
    : uploadProjectId
      ? projectWallpaperUrl(projectId ?? uploadProjectId, activeVersion)
      : null;
  const uploadScope: WallpaperScope = uploadWorkspaceId !== null ? "workspace" : "project";
  const uploadCanEdit = uploadScope === "workspace" ? canEditWorkspace : canEdit;

  useEffect(() => {
    setConfirmingDelete(false);
    setPreviewFailed(false);
  }, [uploadUrl]);

  const scopeCanEdit = scope === "workspace" ? canEditWorkspace : canEdit;
  const disabled = !scopeCanEdit || saving || uploading;
  const deleteDisabled = !uploadCanEdit || saving || uploading;

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUpload || disabled) {
      return;
    }
    setSelectedFileName(file.name);
    void onUpload(file, scope);
  };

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
          <p className="muted small">Встроенные градиенты и загрузка своих обоев.</p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Закрыть выбор обоев"
          title="Закрыть выбор обоев"
          onClick={onClose}
        >
          <NavIcon name="close" size={18} />
        </button>
      </header>
      {error ? (
        <p className="banner error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="wallpaper-scope" role="group" aria-label="Область применения обоев">
        <button
          type="button"
          className={`wallpaper-scope-option ${scope === "project" ? "active" : ""}`}
          aria-pressed={scope === "project"}
          disabled={saving || uploading}
          onClick={() => setScope("project")}
        >
          Только этот проект
        </button>
        <button
          type="button"
          className={`wallpaper-scope-option ${scope === "workspace" ? "active" : ""}`}
          aria-pressed={scope === "workspace"}
          disabled={!canEditWorkspace || saving || uploading}
          title={
            canEditWorkspace
              ? "Применить обои ко всем проектам пространства"
              : "Нужны права владельца или администратора пространства"
          }
          onClick={() => setScope("workspace")}
        >
          Применить ко всем проектам
        </button>
      </div>
      {!scopeCanEdit ? (
        <p className="muted small">
          {scope === "workspace"
            ? "Для изменения общих обоев нужны права владельца или администратора пространства."
            : "Для изменения обоев нужно право управления доской проекта."}
        </p>
      ) : null}
      <div className="wallpaper-grid">
        <button
          type="button"
          className={`wallpaper-swatch wallpaper-none ${
            activeCurrentId === null || activeCurrentId === "none" ? "active" : ""
          }`}
          aria-pressed={activeCurrentId === null || activeCurrentId === "none"}
          disabled={disabled}
          onClick={() => onSelect(null, scope)}
        >
          <span className="wallpaper-swatch-label">Без обоев</span>
        </button>
        {WALLPAPERS.map((preset) => {
          const active = activeCurrentId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`wallpaper-swatch ${active ? "active" : ""}`}
              style={{ backgroundImage: theme === "light" ? preset.light : preset.dark }}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onSelect(preset.id, scope)}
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
            <img
              src={uploadUrl}
              alt={
                uploadScope === "workspace"
                  ? "Загруженные обои пространства"
                  : "Загруженные обои проекта"
              }
              onError={() => setPreviewFailed(true)}
            />
            <div className="wallpaper-upload-meta">
              <span className="wallpaper-swatch-label">Загруженные обои</span>
              {activeMeta ? (
                <span className="muted small">
                  {mimeLabel(activeMeta.mime)} · {formatWallpaperSize(activeMeta.size)}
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
          {selectedFileName ? (
            <span className="muted small wallpaper-upload-filename" title={selectedFileName}>
              Файл: {selectedFileName}
            </span>
          ) : null}
        </div>
        {uploadActive && uploadCanEdit && onDeleteUpload ? (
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
                disabled={deleteDisabled}
                onClick={() => {
                  setConfirmingDelete(false);
                  void onDeleteUpload(uploadScope);
                }}
              >
                Удалить
              </button>
              <button
                type="button"
                className="ghost small"
                disabled={deleteDisabled}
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
                disabled={deleteDisabled}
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
