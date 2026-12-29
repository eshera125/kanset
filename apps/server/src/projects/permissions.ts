import type { DatabaseSync } from "node:sqlite";
import {
  makeProjectPermissionFlags,
  PROJECT_PERMISSION_FLAGS,
  type ProjectEffectiveRoleDto,
  type ProjectPermissionFlag,
  type ProjectPermissionFlags,
  type ProjectPermissionsDto,
  type ProjectRolePreset,
  type ProjectRoleSource,
  type ProjectTaskFlagsDto,
  type WorkspaceRole,
} from "@kanset/shared";

interface ProjectWorkspaceRow {
  project_id: string;
  workspace_id: string;
  workspace_role: WorkspaceRole | null;
}

interface RoleAccessRow {
  role_id: string;
  name: string;
  preset: string | null;
  builtin: number;
  view_project: number;
  edit_tasks: number;
  manage_board: number;
  manage_fields: number;
  manage_automations: number;
  manage_members: number;
  comment: number;
  own_only: number;
  source: string;
  group_id: string | null;
}

export interface ProjectPermissions {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly workspaceRole: WorkspaceRole | null;
  readonly workspaceAdmin: boolean;
  readonly ownOnly: boolean;
  readonly roles: readonly ProjectEffectiveRoleDto[];
  readonly projectFlags: ProjectPermissionFlags;
  readonly taskFlags: ProjectTaskFlagsDto;
  can(flag: ProjectPermissionFlag, isAssigned: boolean): boolean;
  canProject(flag: ProjectPermissionFlag): boolean;
  canView(): boolean;
  toDto(): ProjectPermissionsDto;
}

export interface ResolveProjectPermissionsInput {
  readonly db: DatabaseSync;
  readonly projectId: string;
  readonly userId: string;
}

const rowFlags = (row: RoleAccessRow): ProjectPermissionFlags => ({
  view_project: Number(row.view_project) === 1,
  edit_tasks: Number(row.edit_tasks) === 1,
  manage_board: Number(row.manage_board) === 1,
  manage_fields: Number(row.manage_fields) === 1,
  manage_automations: Number(row.manage_automations) === 1,
  manage_members: Number(row.manage_members) === 1,
  comment: Number(row.comment) === 1,
});

const toEffectiveRole = (row: RoleAccessRow): ProjectEffectiveRoleDto => ({
  roleId: row.role_id,
  name: row.name,
  preset: row.preset as ProjectRolePreset | null,
  builtin: Number(row.builtin) === 1,
  flags: rowFlags(row),
  ownOnly: Number(row.own_only) === 1,
  source: row.source as ProjectRoleSource,
  groupId: row.group_id,
});

const WORKSPACE_PROJECT_SQL =
  "SELECT p.id AS project_id, p.workspace_id, wm.role AS workspace_role " +
  "FROM projects p " +
  "LEFT JOIN workspace_members wm ON wm.workspace_id = p.workspace_id AND wm.user_id = ? " +
  "WHERE p.id = ?";

const PROJECT_ROLE_GRANTS_SQL =
  "SELECT pr.id AS role_id, pr.name, pr.preset, pr.builtin, " +
  "pr.view_project, pr.edit_tasks, pr.manage_board, pr.manage_fields, " +
  "pr.manage_automations, pr.manage_members, pr.comment, pr.own_only, " +
  "'direct' AS source, NULL AS group_id " +
  "FROM project_members pm " +
  "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
  "WHERE pm.project_id = ? AND pm.workspace_id = ? AND pm.user_id = ? " +
  "UNION ALL " +
  "SELECT pr.id AS role_id, pr.name, pr.preset, pr.builtin, " +
  "pr.view_project, pr.edit_tasks, pr.manage_board, pr.manage_fields, " +
  "pr.manage_automations, pr.manage_members, pr.comment, pr.own_only, " +
  "'group' AS source, pm.group_id AS group_id " +
  "FROM project_members pm " +
  "JOIN project_roles pr ON pr.id = pm.role_id AND pr.project_id = pm.project_id " +
  "JOIN group_members gm ON gm.group_id = pm.group_id " +
  "AND gm.workspace_id = pm.workspace_id AND gm.user_id = ? " +
  "WHERE pm.project_id = ? AND pm.workspace_id = ? AND pm.group_id IS NOT NULL";

const buildPermissions = (input: {
  project: ProjectWorkspaceRow;
  userId: string;
  workspaceRole: WorkspaceRole;
  roles: ProjectEffectiveRoleDto[];
}): ProjectPermissions => {
  const { project, userId, workspaceRole, roles } = input;
  const workspaceAdmin = workspaceRole === "owner" || workspaceRole === "admin";
  const readOnlyGuest = workspaceRole === "guest";

  const canViewTask = (isAssigned: boolean): boolean =>
    roles.some((role) => role.flags.view_project && (!role.ownOnly || isAssigned));
  const can = (flag: ProjectPermissionFlag, isAssigned: boolean): boolean => {
    if (!canViewTask(isAssigned)) {
      return false;
    }
    if (flag === "view_project") {
      return true;
    }
    if (readOnlyGuest) {
      return false;
    }
    return roles.some((role) => role.flags[flag] && (!role.ownOnly || isAssigned));
  };
  const canProject = (flag: ProjectPermissionFlag): boolean => {
    if (readOnlyGuest && flag !== "view_project") {
      return false;
    }
    return roles.some((role) => role.flags[flag]);
  };
  const flagsFor = (isAssigned: boolean): ProjectPermissionFlags =>
    makeProjectPermissionFlags(PROJECT_PERMISSION_FLAGS.filter((flag) => can(flag, isAssigned)));

  const assigned = flagsFor(true);
  const unassigned = flagsFor(false);
  const projectFlags = makeProjectPermissionFlags(
    PROJECT_PERMISSION_FLAGS.filter((flag) => canProject(flag)),
  );
  const ownOnly = assigned.view_project && !unassigned.view_project;

  const permissions: ProjectPermissions = {
    projectId: project.project_id,
    workspaceId: project.workspace_id,
    userId,
    workspaceRole,
    workspaceAdmin,
    ownOnly,
    roles,
    projectFlags,
    taskFlags: { assigned, unassigned },
    can,
    canProject,
    canView: () => canProject("view_project"),
    toDto: () => ({
      projectId: project.project_id,
      workspaceId: project.workspace_id,
      userId,
      workspaceRole,
      workspaceAdmin,
      ownOnly,
      projectFlags: { ...projectFlags },
      taskFlags: {
        assigned: { ...assigned },
        unassigned: { ...unassigned },
      },
      roles: roles.map((role) => ({
        ...role,
        flags: readOnlyGuest
          ? {
              ...role.flags,
              edit_tasks: false,
              manage_board: false,
              manage_fields: false,
              manage_automations: false,
              manage_members: false,
              comment: false,
            }
          : { ...role.flags },
      })),
    }),
  };

  return permissions;
};

export const resolveProjectPermissions = ({
  db,
  projectId,
  userId,
}: ResolveProjectPermissionsInput): ProjectPermissions | null => {
  const project = db.prepare(WORKSPACE_PROJECT_SQL).get(userId, projectId) as
    ProjectWorkspaceRow | undefined;
  if (!project || project.workspace_role === null) {
    return null;
  }

  if (project.workspace_role === "owner" || project.workspace_role === "admin") {
    const adminRole: ProjectEffectiveRoleDto = {
      roleId: "workspace_admin",
      name: project.workspace_role,
      preset: null,
      builtin: false,
      flags: makeProjectPermissionFlags(PROJECT_PERMISSION_FLAGS),
      ownOnly: false,
      source: "workspace_admin",
      groupId: null,
    };
    return buildPermissions({
      project,
      userId,
      workspaceRole: project.workspace_role,
      roles: [adminRole],
    });
  }

  const rows = db
    .prepare(PROJECT_ROLE_GRANTS_SQL)
    .all(
      projectId,
      project.workspace_id,
      userId,
      userId,
      projectId,
      project.workspace_id,
    ) as unknown as RoleAccessRow[];
  if (rows.length === 0) {
    return null;
  }

  return buildPermissions({
    project,
    userId,
    workspaceRole: project.workspace_role,
    roles: rows.map(toEffectiveRole),
  });
};
