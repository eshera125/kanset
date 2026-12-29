import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ProjectDto } from "@kanset/shared";
import { api } from "../api";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { projectDeleteErrorMessage } from "../lib/project-archive";
import { NavIcon } from "./NavIcons";

interface DeleteProjectDialogProps {
  readonly project: ProjectDto;
  readonly onCancel: () => void;
  readonly onDeleted: (project: ProjectDto) => void;
}

export function DeleteProjectDialog({ project, onCancel, onDeleted }: DeleteProjectDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);

  const requestCancel = useCallback(() => {
    if (deleting) {
      return;
    }
    onCancel();
  }, [deleting, onCancel]);
  const requestCancelRef = useRef(requestCancel);
  requestCancelRef.current = requestCancel;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const unregisterEscape = registerEscapeLayer(
      () => requestCancelRef.current(),
      ESCAPE_LAYER_PRIORITY.modal,
    );
    const detachTrap = attachFocusTrap({
      container: dialog,
      priority: ESCAPE_LAYER_PRIORITY.modal,
      initialFocusSelector: ".delete-project-cancel",
    });
    return () => {
      detachTrap();
      unregisterEscape();
    };
  }, []);

  const handleDelete = async () => {
    if (deleting) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await api.deleteProject(project.id);
      onDeleted(project);
    } catch (caught) {
      setError(projectDeleteErrorMessage(caught));
      setDeleting(false);
    }
  };

  const content = (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          requestCancel();
        }
      }}
    >
      <section
        ref={dialogRef}
        id="delete-project-dialog"
        className="modal settings-modal delete-project-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-project-title"
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id="delete-project-title">Удалить проект?</h2>
            <p className="muted small">
              {project.name} · {project.prefix}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрыть подтверждение удаления"
            title="Закрыть подтверждение удаления"
            disabled={deleting}
            onClick={requestCancel}
          >
            <NavIcon name="close" size={18} />
          </button>
        </header>
        <div className="form-stack">
          <p className="banner error" role="alert">
            Проект «{project.name}» будет удалён навсегда вместе со всеми задачами, заметками,
            обоями, участниками и ролями. Это действие нельзя отменить.
          </p>
          <p className="muted small">
            Если проект может понадобиться позже, лучше архивировать его в настройках проекта.
          </p>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="button-row end">
            <button
              type="button"
              className="ghost delete-project-cancel"
              disabled={deleting}
              onClick={requestCancel}
            >
              Отмена
            </button>
            <button
              type="button"
              className="danger"
              disabled={deleting}
              onClick={() => void handleDelete()}
            >
              {deleting ? "Удаление…" : "Удалить навсегда"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );

  if (typeof document === "undefined") {
    return null;
  }
  return createPortal(content, document.body);
}
