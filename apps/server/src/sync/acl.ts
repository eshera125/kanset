import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceRole } from "@kanset/shared";
import { resolveProjectPermissions } from "../projects/permissions";
import type { SyncDocumentKind } from "./registry";

export type SyncAccessDeniedReason =
  "unauthorized" | "document_not_found" | "workspace_not_team" | "forbidden";

export interface ParsedDocumentName {
  readonly kind: SyncDocumentKind;
  readonly id: string;
  readonly name: string;
}

export interface SyncDocumentAccessAllowed {
  readonly allowed: true;
  readonly userId: string;
  readonly documentName: string;
  readonly kind: SyncDocumentKind;
  readonly documentId: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly projectIds: readonly string[];
  readonly readOnly: boolean;
  readonly ownOnly: boolean;
  readonly canEditProject: boolean;
  readonly canManageBoard: boolean;
  readonly canManageRoles: boolean;
  readonly canManageFields: boolean;
  readonly canComment: boolean;
  readonly canModerateComments: boolean;
}

export interface SyncDocumentAccessDenied {
  readonly allowed: false;
  readonly reason: SyncAccessDeniedReason;
}

export type SyncDocumentAccess = SyncDocumentAccessAllowed | SyncDocumentAccessDenied;

export interface ResolveSyncDocumentAccessInput {
  readonly db: DatabaseSync;
  readonly userId: string;
  readonly documentName: string;
}

const DOCUMENT_NAME_PATTERN = /^(workspace|project|task|note|view):([^\s:]+)$/;

export const parseDocumentName = (documentName: string): ParsedDocumentName | null => {
  const match = DOCUMENT_NAME_PATTERN.exec(documentName);
  if (!match) {
    return null;
  }
  const kind = match[1] as SyncDocumentKind | undefined;
  const id = match[2];
  if (!kind || !id) {
    return null;
  }
  return { kind, id, name: documentName };
};

interface WorkspaceAccessRow {
  id: string;
  kind: string;
  role: WorkspaceRole | null;
}

interface ProjectAccessRow {
  id: string;
  workspace_id: string;
  workspace_kind: string;
  workspace_role: WorkspaceRole | null;
}

interface TaskAccessRow {
  id: string;
  project_id: string;
  workspace_id: string;
  responsible_user_id: string | null;
  workspace_kind: string;
  workspace_role: WorkspaceRole | null;
}

interface NoteAccessRow {
  id: string;
  workspace_id: string;
  project_id: string | null;
  created_by: string;
  workspace_kind: string;
  workspace_role: WorkspaceRole | null;
}

const denied = (reason: SyncAccessDeniedReason): SyncDocumentAccess => ({
  allowed: false,
  reason,
});

const resolveWorkspaceAccess = (
  db: DatabaseSync,
  userId: string,
  id: string,
  documentName: string,
): SyncDocumentAccess => {
  const row = db
    .prepare(
      "SELECT w.id, w.kind, wm.role FROM workspaces w " +
        "LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = ? " +
        "WHERE w.id = ?",
    )
    .get(userId, id) as unknown as WorkspaceAccessRow | undefined;
  if (!row || row.role === null) {
    return denied("document_not_found");
  }
  if (row.kind !== "team") {
    return denied("workspace_not_team");
  }
  return {
    allowed: true,
    userId,
    documentName,
    kind: "workspace",
    documentId: row.id,
    workspaceId: row.id,
    projectId: null,
    projectIds: [],
    readOnly: row.role !== "owner",
    ownOnly: false,
    canEditProject: false,
    canManageBoard: false,
    canManageRoles: false,
    canManageFields: false,
    canComment: false,
    canModerateComments: false,
  };
};

const resolveProjectAccess = (
  db: DatabaseSync,
  userId: string,
  id: string,
  documentName: string,
): SyncDocumentAccess => {
  const row = db
    .prepare(
      "SELECT p.id, p.workspace_id, w.kind AS workspace_kind, wm.role AS workspace_role " +
        "FROM projects p JOIN workspaces w ON w.id = p.workspace_id " +
        "LEFT JOIN workspace_members wm ON wm.workspace_id = p.workspace_id " +
        "AND wm.user_id = ? WHERE p.id = ? AND p.archived_at IS NULL",
    )
    .get(userId, id) as unknown as ProjectAccessRow | undefined;
  if (!row || row.workspace_role === null) {
    return denied("document_not_found");
  }
  if (row.workspace_kind !== "team") {
    return denied("workspace_not_team");
  }
  const permissions = resolveProjectPermissions({
    db,
    projectId: row.id,
    userId,
  });
  if (!permissions || !permissions.canView()) {
    return denied("document_not_found");
  }
  const canManageBoard = !permissions.ownOnly && permissions.canProject("manage_board");
  const canManageRoles = !permissions.ownOnly && permissions.canProject("manage_members");
  const canManageFields = !permissions.ownOnly && permissions.canProject("manage_fields");
  const canEditProject =
    !permissions.ownOnly &&
    (permissions.can("edit_tasks", false) || permissions.canProject("manage_board"));
  const canWrite = canEditProject || canManageFields;
  return {
    allowed: true,
    userId,
    documentName,
    kind: "project",
    documentId: row.id,
    workspaceId: row.workspace_id,
    projectId: row.id,
    projectIds: [row.id],
    readOnly: !canWrite,
    ownOnly: permissions.ownOnly,
    canEditProject,
    canManageBoard,
    canManageRoles,
    canManageFields,
    canComment: false,
    canModerateComments: false,
  };
};

const resolveTaskAccess = (
  db: DatabaseSync,
  userId: string,
  id: string,
  documentName: string,
): SyncDocumentAccess => {
  const row = db
    .prepare(
      "SELECT t.id, t.project_id, t.workspace_id, t.responsible_user_id, " +
        "w.kind AS workspace_kind, wm.role AS workspace_role " +
        "FROM tasks t JOIN projects p ON p.id = t.project_id " +
        "JOIN workspaces w ON w.id = t.workspace_id " +
        "LEFT JOIN workspace_members wm ON wm.workspace_id = t.workspace_id " +
        "AND wm.user_id = ? WHERE t.id = ? AND p.archived_at IS NULL",
    )
    .get(userId, id) as unknown as TaskAccessRow | undefined;
  if (!row || row.workspace_role === null) {
    return denied("document_not_found");
  }
  if (row.workspace_kind !== "team") {
    return denied("workspace_not_team");
  }
  const assignee = db
    .prepare("SELECT 1 AS assigned FROM task_assignees WHERE task_id = ? AND user_id = ?")
    .get(id, userId) as { assigned: number } | undefined;
  const isAssigned = Boolean(assignee) || row.responsible_user_id === userId;
  const permissions = resolveProjectPermissions({
    db,
    projectId: row.project_id,
    userId,
  });
  if (!permissions || !permissions.can("view_project", isAssigned)) {
    return denied("document_not_found");
  }
  const canWrite = permissions.can("edit_tasks", isAssigned);
  const canComment = permissions.can("comment", isAssigned);
  const canModerateComments = canComment && permissions.can("manage_board", isAssigned);
  return {
    allowed: true,
    userId,
    documentName,
    kind: "task",
    documentId: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    projectIds: [row.project_id],
    readOnly: !canWrite,
    ownOnly: permissions.ownOnly,
    canEditProject: false,
    canManageBoard: false,
    canManageRoles: false,
    canManageFields: false,
    canComment,
    canModerateComments,
  };
};

export const canWriteNoteProject = (
  db: DatabaseSync,
  userId: string,
  workspaceId: string,
  projectId: string,
): boolean => {
  const project = db
    .prepare("SELECT id, workspace_id, archived_at FROM projects WHERE id = ?")
    .get(projectId) as { id: string; workspace_id: string; archived_at: string | null } | undefined;
  if (!project || project.workspace_id !== workspaceId || project.archived_at !== null) {
    return false;
  }
  const permissions = resolveProjectPermissions({ db, projectId, userId });
  return (
    permissions !== null &&
    permissions.canView() &&
    !permissions.ownOnly &&
    (permissions.canProject("edit_tasks") || permissions.canProject("manage_board"))
  );
};

const resolveNoteAccess = (
  db: DatabaseSync,
  userId: string,
  id: string,
  documentName: string,
): SyncDocumentAccess => {
  const row = db
    .prepare(
      "SELECT n.id, n.workspace_id, n.project_id, n.created_by, " +
        "w.kind AS workspace_kind, wm.role AS workspace_role " +
        "FROM notes n JOIN workspaces w ON w.id = n.workspace_id " +
        "LEFT JOIN workspace_members wm ON wm.workspace_id = n.workspace_id " +
        "AND wm.user_id = ? WHERE n.id = ? AND n.archived_at IS NULL",
    )
    .get(userId, id) as unknown as NoteAccessRow | undefined;
  if (!row || row.workspace_role === null) {
    return denied("document_not_found");
  }
  if (row.workspace_kind !== "team") {
    return denied("workspace_not_team");
  }
  const role = row.workspace_role;
  if (row.project_id === null) {
    const canWrite = row.created_by === userId || role === "owner" || role === "admin";
    return {
      allowed: true,
      userId,
      documentName,
      kind: "note",
      documentId: row.id,
      workspaceId: row.workspace_id,
      projectId: null,
      projectIds: [],
      readOnly: !canWrite,
      ownOnly: false,
      canEditProject: canWrite,
      canManageBoard: false,
      canManageRoles: false,
      canManageFields: false,
      canComment: false,
      canModerateComments: false,
    };
  }
  const project = db
    .prepare("SELECT id, workspace_id, archived_at FROM projects WHERE id = ?")
    .get(row.project_id) as
    { id: string; workspace_id: string; archived_at: string | null } | undefined;
  if (!project || project.workspace_id !== row.workspace_id || project.archived_at !== null) {
    return denied("document_not_found");
  }
  const permissions = resolveProjectPermissions({
    db,
    projectId: row.project_id,
    userId,
  });
  if (!permissions || !permissions.canView()) {
    return denied("document_not_found");
  }
  const canWrite =
    !permissions.ownOnly &&
    (permissions.canProject("edit_tasks") || permissions.canProject("manage_board"));
  return {
    allowed: true,
    userId,
    documentName,
    kind: "note",
    documentId: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    projectIds: [row.project_id],
    readOnly: !canWrite,
    ownOnly: permissions.ownOnly,
    canEditProject: canWrite,
    canManageBoard: false,
    canManageRoles: false,
    canManageFields: false,
    canComment: false,
    canModerateComments: false,
  };
};

export const resolveSyncDocumentAccess = ({
  db,
  userId,
  documentName,
}: ResolveSyncDocumentAccessInput): SyncDocumentAccess => {
  const parsed = parseDocumentName(documentName);
  if (!parsed) {
    return denied("document_not_found");
  }
  switch (parsed.kind) {
    case "workspace":
      return resolveWorkspaceAccess(db, userId, parsed.id, parsed.name);
    case "project":
      return resolveProjectAccess(db, userId, parsed.id, parsed.name);
    case "task":
      return resolveTaskAccess(db, userId, parsed.id, parsed.name);
    case "note":
      return resolveNoteAccess(db, userId, parsed.id, parsed.name);
    case "view":
      // Reserved prefix: view: requires per-user scope filtering.
      return denied("document_not_found");
  }
};
