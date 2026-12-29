import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { WORKSPACE_NAME_MAX_LENGTH, type WorkspaceDto } from "@kanset/shared";
import { api } from "../api";
import { describeApiError, errorMessage } from "../lib/errors";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { displayWorkspaceName } from "../lib/format";
import {
  canDeleteWorkspace,
  canManageWorkspaceSettings,
  isWorkspaceDeleteConfirmed,
  shouldSyncWorkspaceName,
  validateWorkspaceRename,
} from "../lib/settings";
import { NavIcon } from "./NavIcons";

interface WorkspaceSettingsDialogProps {
  workspace: WorkspaceDto;
  initialFocusDelete?: boolean;
  onClose: () => void;
  onUpdated: (workspace: WorkspaceDto) => void;
  onOpenMembers: () => void;
  onBeforeDelete?: () => Promise<boolean>;
  onDeleted: (workspaceId: string) => void;
}

export function WorkspaceSettingsDialog({
  workspace,
  initialFocusDelete = false,
  onClose,
  onUpdated,
  onOpenMembers,
  onBeforeDelete,
  onDeleted,
}: WorkspaceSettingsDialogProps) {
  const [name, setName] = useState(workspace.name);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const prevWorkspaceRef = useRef({ id: workspace.id, name: workspace.name });
  const nameRef = useRef(name);
  nameRef.current = name;

  const canEdit = canManageWorkspaceSettings(workspace);
  const allowDelete = canDeleteWorkspace(workspace);
  const dirty = canEdit && name.trim() !== workspace.name;
  const busy = saving || deleting;
  const deleteReady = allowDelete && isWorkspaceDeleteConfirmed(workspace.name, deleteConfirm);

  const requestClose = useCallback(() => {
    if (busy) {
      return;
    }
    if (dirty && !window.confirm("Есть несохранённые изменения. Закрыть настройки пространства?")) {
      return;
    }
    onClose();
  }, [busy, dirty, onClose]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    const prev = prevWorkspaceRef.current;
    const next = { id: workspace.id, name: workspace.name };
    prevWorkspaceRef.current = next;
    if (prev.id === next.id && prev.name === next.name) {
      return;
    }
    if (shouldSyncWorkspaceName(prev, next, nameRef.current)) {
      setName(next.name);
    }
  }, [workspace.id, workspace.name]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(
      () => requestCloseRef.current(),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector:
        initialFocusDelete && allowDelete
          ? "#workspace-delete-confirm-input"
          : ".workspace-settings-close",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, [allowDelete, initialFocusDelete]);

  const handleRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit || saving) {
      return;
    }
    const validated = validateWorkspaceRename(workspace.name, name);
    if (!validated.ok) {
      setError(describeApiError(400, validated.error));
      setNotice(null);
      return;
    }
    if (!validated.value.changed) {
      setError(null);
      setNotice("Изменений нет.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateWorkspace(workspace.id, { name: validated.value.name });
      setName(updated.name);
      onUpdated(updated);
      setNotice("Название пространства сохранено.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteReady || busy) {
      return;
    }
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      if (onBeforeDelete) {
        const allowed = await onBeforeDelete();
        if (!allowed) {
          setDeleting(false);
          return;
        }
      }
      await api.deleteWorkspace(workspace.id);
      onDeleted(workspace.id);
    } catch (caught) {
      setError(errorMessage(caught));
      setDeleting(false);
    }
  };

  const handleOpenMembers = () => {
    if (busy) {
      return;
    }
    if (dirty && !window.confirm("Есть несохранённые изменения. Перейти к участникам?")) {
      return;
    }
    onClose();
    onOpenMembers();
  };

  const content = (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="workspace-settings-dialog"
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-settings-title"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id="workspace-settings-title">Настройки пространства</h2>
            <p className="muted small">{displayWorkspaceName(workspace)}</p>
          </div>
          <button
            type="button"
            className="icon-button workspace-settings-close"
            aria-label="Закрыть настройки пространства"
            title="Закрыть настройки пространства"
            disabled={busy}
            onClick={requestClose}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>

        <div className="form-stack">
          <form className="form-stack" noValidate onSubmit={(event) => void handleRename(event)}>
            <label className="field">
              <span>Название пространства</span>
              <input
                type="text"
                maxLength={WORKSPACE_NAME_MAX_LENGTH}
                value={workspace.kind === "personal" ? displayWorkspaceName(workspace) : name}
                disabled={!canEdit || busy}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                  setNotice(null);
                }}
              />
            </label>
            {workspace.kind === "personal" ? (
              <p className="muted small">
                Личное пространство защищено: переименование и удаление недоступны.
              </p>
            ) : !canEdit ? (
              <p className="muted small">
                Переименование и удаление пространства доступны только владельцу.
              </p>
            ) : null}
            {canEdit ? (
              <div className="button-row end">
                <button type="submit" className="primary" disabled={busy || !dirty}>
                  {saving ? "Сохранение…" : "Сохранить название"}
                </button>
              </div>
            ) : null}
          </form>

          {error ? (
            <p className="banner error" role="alert">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="muted small" role="status">
              {notice}
            </p>
          ) : null}

          <section className="settings-section-block">
            <h3>Участники и приглашения</h3>
            <p className="muted small">Управление участниками, ролями и ссылками-приглашениями.</p>
            <div className="button-row">
              <button type="button" className="ghost" disabled={busy} onClick={handleOpenMembers}>
                Открыть «Участники и приглашения»
              </button>
            </div>
          </section>

          {allowDelete ? (
            <section className="settings-section-block settings-danger-zone">
              <h3>Удаление пространства</h3>
              <p className="muted small">
                Будут безвозвратно удалены все проекты, задачи, заметки, места и файлы обоев этого
                пространства. Для подтверждения введите название «{workspace.name}».
              </p>
              <label className="field">
                <span>Подтверждение названия</span>
                <input
                  id="workspace-delete-confirm-input"
                  type="text"
                  value={deleteConfirm}
                  disabled={busy}
                  placeholder={workspace.name}
                  onChange={(event) => {
                    setDeleteConfirm(event.target.value);
                    setError(null);
                  }}
                />
              </label>
              <div className="button-row end">
                <button
                  type="button"
                  className="danger"
                  disabled={!deleteReady || busy}
                  onClick={() => void handleDelete()}
                >
                  {deleting ? "Удаление…" : "Удалить пространство навсегда"}
                </button>
              </div>
            </section>
          ) : null}
        </div>
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return null;
  }
  return createPortal(content, document.body);
}
