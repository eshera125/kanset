import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { ProjectPermissionsDto } from "@kanset/shared";
import { api } from "../api";
import { ESCAPE_LAYER_PRIORITY, registerEscapeLayer } from "../lib/escape-stack";
import { attachFocusTrap } from "../lib/focus-trap";
import { canOpenProjectAction, type ProjectMenuAction } from "../lib/project-menu";
import { NavIcon } from "./NavIcons";

interface Props {
  projectId: string;
  projectName: string;
  canManageWorkspaceFields: boolean;
  onAction: (projectId: string, action: ProjectMenuAction) => void;
}

export function SidebarProjectMenu({
  projectId,
  projectName,
  canManageWorkspaceFields,
  onAction,
}: Props) {
  const [open, setOpen] = useState(false);
  const [permissions, setPermissions] = useState<ProjectPermissionsDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPermissions(null);
    setFailed(false);
    void api.getPermissions(projectId).then(
      (value) => {
        if (!cancelled) setPermissions(value);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      setStyle({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 222)),
        top: Math.max(12, Math.min(rect.bottom + 4, window.innerHeight - 280)),
      });
    };
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !trigger.current?.contains(event.target) &&
        !menu.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside);
    const priority = ESCAPE_LAYER_PRIORITY.drawer + 1;
    const unregister = registerEscapeLayer(() => setOpen(false), priority);
    const detachTrap = menu.current
      ? attachFocusTrap({
          container: menu.current,
          priority,
          restoreFocusElement: trigger.current,
        })
      : () => {};

    return () => {
      cancelled = true;
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside);
      unregister();
      detachTrap();
    };
  }, [open, projectId]);

  const actions: { action: ProjectMenuAction; label: string }[] = [
    { action: "settings", label: "Настройки проекта" },
    { action: "fields", label: "Поля" },
    { action: "automations", label: "Автоматизации" },
    { action: "wallpaper", label: "Обои" },
    { action: "delete", label: "Удалить проект" },
  ];

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon-button sidebar-more-btn"
        aria-label={`Действия проекта ${projectName}`}
        title="Действия проекта"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <NavIcon name="more" size={16} />
      </button>
      {open
        ? createPortal(
            <div
              ref={menu}
              className="sidebar-project-menu"
              style={style}
              role="dialog"
              aria-label="Действия проекта"
              tabIndex={-1}
            >
              {failed ? <span className="form-error">Не удалось проверить права.</span> : null}
              {actions.map(({ action, label }) => (
                <button
                  key={action}
                  type="button"
                  className={action === "delete" ? "danger" : "ghost"}
                  disabled={!canOpenProjectAction(action, permissions, canManageWorkspaceFields)}
                  onClick={() => {
                    setOpen(false);
                    onAction(projectId, action);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
