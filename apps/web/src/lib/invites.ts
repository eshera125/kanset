import type { InvitePreviewResponse, WorkspaceInviteDto, WorkspaceRole } from "@kanset/shared";
import { ApiError } from "./errors";
import { projectRoleDisplayNameByPreset } from "./settings";

export const workspaceRoleLabels: Record<WorkspaceRole, string> = {
  owner: "Владелец",
  admin: "Администратор",
  member: "Участник",
  guest: "Гость",
};

export const locationWithoutInvite = (href: string): string => {
  const url = new URL(href);
  url.searchParams.delete("invite");
  if (url.pathname.startsWith("/invite/")) {
    url.pathname = "/";
  }
  return `${url.pathname}${url.search}${url.hash}`;
};

export const inviteTokenFromLocation = (pathname: string, search: string): string | null => {
  const query = new URLSearchParams(search).get("invite");
  if (query) {
    return query;
  }
  const match = /^\/invite\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
};

export const canManageInvites = (role: WorkspaceRole): boolean =>
  role === "owner" || role === "admin";
export const canRemoveMember = (role: WorkspaceRole, target: WorkspaceRole): boolean =>
  role === "owner" || (role === "admin" && (target === "member" || target === "guest"));
export const isActiveInvite = (invite: WorkspaceInviteDto, now: number): boolean =>
  !invite.usedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > now;

const TERMINAL_INVITE_ERROR_CODES = new Set([
  "invite_invalid",
  "invite_not_found",
  "invite_expired",
  "invite_used",
  "invite_revoked",
]);

export const isTerminalInviteError = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.status === 410 || TERMINAL_INVITE_ERROR_CODES.has(error.code));

export const invitePreviewProjectLabel = (
  preview: Pick<
    InvitePreviewResponse,
    "projectId" | "projectName" | "projectRoleName" | "projectRolePreset"
  >,
): string | null => {
  if (!preview.projectId || !preview.projectName) {
    return null;
  }
  if (!preview.projectRoleName) {
    return `Проект «${preview.projectName}»`;
  }
  return `Проект «${preview.projectName}» · ${projectRoleDisplayNameByPreset(
    preview.projectRoleName,
    preview.projectRolePreset,
  )}`;
};

// Tokens are available only in the creation response; keep them in memory for this page session.
export const inviteUrls = new Map<string, string>();
