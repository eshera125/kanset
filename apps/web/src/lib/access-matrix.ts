import {
  PROJECT_PERMISSION_FLAGS,
  type AccessMatrixEntryDto,
  type AccessMatrixMemberDto,
  type AccessMatrixProjectDto,
  type ProjectPermissionFlags,
  type ProjectRoleSource,
  type WorkspaceInviteDto,
  type WorkspaceMemberStatus,
  type WorkspaceRole,
} from "@kanset/shared";
import { workspaceRoleLabels } from "./invites";
import { PROJECT_PERMISSION_LABELS, projectRoleDisplayNameByPreset } from "./settings";

export const workspaceMemberStatusLabels: Record<WorkspaceMemberStatus, string> = {
  active: "Активен",
  disabled: "Отключён",
};

export const accessSourceLabels: Record<ProjectRoleSource, string> = {
  workspace_admin: "Права пространства",
  direct: "Прямой доступ",
  group: "Через группу",
};

export type InviteLifecycleStatus = "active" | "expired" | "used" | "revoked";

export const inviteLifecycleLabels: Record<InviteLifecycleStatus, string> = {
  active: "Активно",
  expired: "Истекло",
  used: "Использовано",
  revoked: "Отозвано",
};

export const inviteLifecycleStatus = (
  invite: WorkspaceInviteDto,
  now: number = Date.now(),
): InviteLifecycleStatus => {
  if (invite.revokedAt) {
    return "revoked";
  }
  if (invite.usedAt) {
    return "used";
  }
  if (Date.parse(invite.expiresAt) <= now) {
    return "expired";
  }
  return "active";
};

export type InviteStatusFilter = "all" | InviteLifecycleStatus;

export const INVITE_STATUS_FILTERS: readonly { value: InviteStatusFilter; label: string }[] = [
  { value: "all", label: "Все статусы" },
  { value: "active", label: "Активные" },
  { value: "expired", label: "Просроченные" },
  { value: "used", label: "Использованные" },
  { value: "revoked", label: "Отозванные" },
];

export const filterInvitesByStatus = (
  invites: readonly WorkspaceInviteDto[],
  filter: InviteStatusFilter,
  now: number = Date.now(),
): WorkspaceInviteDto[] =>
  filter === "all"
    ? [...invites]
    : invites.filter((invite) => inviteLifecycleStatus(invite, now) === filter);

export const inviteProjectSummary = (invite: WorkspaceInviteDto): string => {
  if (!invite.projectId || !invite.projectName) {
    return "Только пространство";
  }
  if (!invite.projectRoleName) {
    return `Проект «${invite.projectName}»`;
  }
  return `Проект «${invite.projectName}» · ${projectRoleDisplayNameByPreset(
    invite.projectRoleName,
    invite.projectRolePreset ?? null,
  )}`;
};

export const memberInitials = (displayName: string, email: string): string => {
  const parts = displayName
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length > 0) {
    return parts
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("");
  }
  const fallback = email.trim()[0] ?? "?";
  return fallback.toUpperCase();
};

export const enabledPermissionLabels = (flags: ProjectPermissionFlags): string => {
  const active = PROJECT_PERMISSION_FLAGS.filter((flag) => flags[flag]).map(
    (flag) => PROJECT_PERMISSION_LABELS[flag],
  );
  return active.length > 0 ? active.join(", ") : "Нет прав";
};

export const accessRoleLabel = (entry: AccessMatrixEntryDto): string => {
  if (entry.source === "workspace_admin") {
    return workspaceRoleLabels[entry.roleName as WorkspaceRole] ?? entry.roleName;
  }
  return projectRoleDisplayNameByPreset(entry.roleName, entry.rolePreset);
};

export const accessSourceLabel = (entry: AccessMatrixEntryDto): string => {
  if (entry.source === "group" && entry.groupName) {
    return `${accessSourceLabels.group}: ${entry.groupName}`;
  }
  return accessSourceLabels[entry.source];
};

export interface AccessMatrixMemberFilter {
  readonly search: string;
  readonly projectId: string;
}

export const filterAccessMatrixMembers = (
  members: readonly AccessMatrixMemberDto[],
  filter: AccessMatrixMemberFilter,
): AccessMatrixMemberDto[] => {
  const search = filter.search.trim().toLowerCase();
  const projectId = filter.projectId.trim();
  return members.filter((member) => {
    if (
      search.length > 0 &&
      !member.displayName.toLowerCase().includes(search) &&
      !member.email.toLowerCase().includes(search)
    ) {
      return false;
    }
    if (projectId.length > 0 && !member.access.some((entry) => entry.projectId === projectId)) {
      return false;
    }
    return true;
  });
};

export const visibleAccessMatrixProjects = (
  projects: readonly AccessMatrixProjectDto[],
  projectId: string,
): AccessMatrixProjectDto[] => {
  const trimmed = projectId.trim();
  return trimmed.length > 0 ? projects.filter((project) => project.id === trimmed) : [...projects];
};

export const directAccessForProject = (
  member: AccessMatrixMemberDto,
  projectId: string,
): AccessMatrixEntryDto | null =>
  member.access.find(
    (entry) =>
      entry.projectId === projectId && entry.source === "direct" && entry.projectMemberId !== null,
  ) ?? null;

export const projectAccessEntries = (
  member: AccessMatrixMemberDto,
  projectId: string,
): AccessMatrixEntryDto[] => member.access.filter((entry) => entry.projectId === projectId);

export const defaultProjectRoleId = (project: AccessMatrixProjectDto): string => {
  const preferred =
    project.roles.find((role) => role.preset === "member") ??
    project.roles.find((role) => role.preset === "viewer") ??
    project.roles[0];
  return preferred?.id ?? "";
};

const isGuestManageableRole = (role: WorkspaceRole): boolean =>
  role === "member" || role === "guest";

export const canChangeWorkspaceRole = (
  currentUserRole: WorkspaceRole,
  targetRole: WorkspaceRole,
  nextRole: WorkspaceRole,
  ownerCount: number,
): boolean => {
  if (targetRole === nextRole) {
    return false;
  }
  if (currentUserRole === "owner") {
    return !(targetRole === "owner" && nextRole !== "owner" && ownerCount <= 1);
  }
  if (currentUserRole === "admin") {
    return isGuestManageableRole(targetRole) && isGuestManageableRole(nextRole);
  }
  return false;
};

export const canRemoveWorkspaceMember = (
  currentUserRole: WorkspaceRole,
  targetRole: WorkspaceRole,
  ownerCount: number,
): boolean => {
  if (currentUserRole === "owner") {
    return !(targetRole === "owner" && ownerCount <= 1);
  }
  if (currentUserRole === "admin") {
    return isGuestManageableRole(targetRole);
  }
  return false;
};

export const canManageProjectAccessCell = (
  canManage: boolean,
  member: AccessMatrixMemberDto,
  entry: AccessMatrixEntryDto | null,
): boolean =>
  canManage &&
  (member.role === "member" || member.role === "guest") &&
  (entry === null || entry.source === "direct");
