import type { WorkspaceInviteDto, WorkspaceRole } from "@kanset/shared";

export const workspaceRoleLabels: Record<WorkspaceRole, string> = {
  owner: "Владелец",
  admin: "Администратор",
  member: "Участник",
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

export const canManageInvites = (role: WorkspaceRole): boolean => role !== "member";
export const canRemoveMember = (role: WorkspaceRole, target: WorkspaceRole): boolean =>
  role === "owner" || (role === "admin" && target === "member");
export const isActiveInvite = (invite: WorkspaceInviteDto, now: number): boolean =>
  !invite.usedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > now;

// Tokens are available only in the creation response; keep them in memory for this page session.
export const inviteUrls = new Map<string, string>();
