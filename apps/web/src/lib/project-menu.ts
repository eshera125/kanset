import type { ProjectPermissionsDto } from "@kanset/shared";

export type ProjectMenuAction = "settings" | "fields" | "automations" | "wallpaper" | "delete";

export interface PendingProjectAction {
  projectId: string;
  workspaceId: string;
  action: ProjectMenuAction;
}

export const actionForProject = (
  pending: PendingProjectAction | null,
  workspaceId: string,
  projectId: string,
): PendingProjectAction | null =>
  pending?.workspaceId === workspaceId && pending.projectId === projectId ? pending : null;

export const canOpenProjectAction = (
  action: ProjectMenuAction,
  permissions: ProjectPermissionsDto | null,
  canManageWorkspaceFields: boolean,
): boolean => {
  if (!permissions) return false;
  const flags = permissions.projectFlags;
  switch (action) {
    case "settings":
      return flags.manage_board || flags.manage_members;
    case "fields":
      return flags.manage_fields || canManageWorkspaceFields;
    case "automations":
      return flags.manage_automations;
    case "wallpaper":
      return flags.manage_board;
    case "delete":
      return flags.manage_members;
  }
};
