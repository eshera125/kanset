import { useEffect, useState } from "react";
import type { ProjectPermissionsDto } from "@kanset/shared";
import { api } from "../api";
import { canOpenProjectAction, type ProjectMenuAction } from "../lib/project-menu";
import { SidebarMoreMenu } from "./SidebarMoreMenu";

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
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const actions: { action: ProjectMenuAction; label: string }[] = [
    { action: "settings", label: "Настройки проекта" },
    { action: "fields", label: "Поля" },
    { action: "automations", label: "Автоматизации" },
    { action: "delete", label: "Удалить проект" },
  ];

  return (
    <SidebarMoreMenu
      triggerLabel={`Действия проекта ${projectName}`}
      triggerTitle="Действия проекта"
      menuLabel="Действия проекта"
      open={open}
      onOpenChange={setOpen}
    >
      {(close) => (
        <>
          {failed ? <span className="form-error">Не удалось проверить права.</span> : null}
          {actions.map(({ action, label }) => (
            <button
              key={action}
              type="button"
              className={action === "delete" ? "danger" : "ghost"}
              disabled={!canOpenProjectAction(action, permissions, canManageWorkspaceFields)}
              onClick={() => {
                close();
                onAction(projectId, action);
              }}
            >
              {label}
            </button>
          ))}
        </>
      )}
    </SidebarMoreMenu>
  );
}
