import { describe, expect, it } from "vitest";
import {
  makeProjectPermissionFlags,
  type AccessMatrixEntryDto,
  type AccessMatrixMemberDto,
  type AccessMatrixProjectDto,
  type WorkspaceInviteDto,
} from "@kanset/shared";
import {
  accessRoleLabel,
  accessSourceLabel,
  canChangeWorkspaceRole,
  canManageProjectAccessCell,
  canRemoveWorkspaceMember,
  defaultProjectRoleId,
  directAccessForProject,
  enabledPermissionLabels,
  filterAccessMatrixMembers,
  filterInvitesByStatus,
  INVITE_STATUS_FILTERS,
  inviteLifecycleLabels,
  inviteLifecycleStatus,
  inviteProjectSummary,
  memberInitials,
  projectAccessEntries,
  visibleAccessMatrixProjects,
  workspaceMemberStatusLabels,
} from "./access-matrix";

const entry = (overrides: Partial<AccessMatrixEntryDto> = {}): AccessMatrixEntryDto => ({
  projectId: "p1",
  projectMemberId: "pm1",
  roleId: "role-member",
  roleName: "member",
  rolePreset: "member",
  flags: makeProjectPermissionFlags(["view_project", "edit_tasks", "comment"]),
  ownOnly: false,
  source: "direct",
  groupId: null,
  groupName: null,
  ...overrides,
});

const project = (id: string, name: string): AccessMatrixProjectDto => ({
  id,
  name,
  color: null,
  icon: null,
  prefix: id.toUpperCase(),
  archivedAt: null,
  roles: [
    {
      id: `${id}-manager`,
      name: "manager",
      preset: "manager",
      builtin: true,
      flags: makeProjectPermissionFlags(["view_project", "edit_tasks"]),
      ownOnly: false,
    },
    {
      id: `${id}-member`,
      name: "member",
      preset: "member",
      builtin: true,
      flags: makeProjectPermissionFlags(["view_project"]),
      ownOnly: false,
    },
  ],
});

const member = (
  userId: string,
  displayName: string,
  email: string,
  access: AccessMatrixEntryDto[],
  role: AccessMatrixMemberDto["role"] = "member",
): AccessMatrixMemberDto => ({
  userId,
  email,
  displayName,
  role,
  status: "active",
  createdAt: "2026-01-01T00:00:00.000Z",
  access,
});

const projects = [project("p1", "Alpha"), project("p2", "Beta")];
const members = [
  member("u1", "Анна Иванова", "anna@example.com", [entry()]),
  member("u2", "Борис Петров", "boris@example.com", [
    entry({
      projectId: "p2",
      projectMemberId: "pm2",
      source: "group",
      groupId: "g1",
      groupName: "Design",
    }),
  ]),
  member(
    "u3",
    "Owner",
    "owner@example.com",
    [
      entry({
        projectId: "p1",
        projectMemberId: null,
        roleId: "workspace_admin",
        roleName: "owner",
        rolePreset: null,
        flags: makeProjectPermissionFlags([
          "view_project",
          "edit_tasks",
          "manage_board",
          "manage_fields",
          "manage_automations",
          "manage_members",
          "comment",
        ]),
        source: "workspace_admin",
      }),
    ],
    "owner",
  ),
];

describe("access matrix helpers", () => {
  it("filters participants by name, email and project", () => {
    expect(filterAccessMatrixMembers(members, { search: "анна", projectId: "" })).toHaveLength(1);
    expect(filterAccessMatrixMembers(members, { search: "BORIS@", projectId: "" })).toHaveLength(1);
    expect(
      filterAccessMatrixMembers(members, { search: "", projectId: "p2" }).map(
        (item) => item.userId,
      ),
    ).toEqual(["u2"]);
    expect(filterAccessMatrixMembers(members, { search: "нет", projectId: "" })).toEqual([]);
    expect(visibleAccessMatrixProjects(projects, "p2").map((item) => item.id)).toEqual(["p2"]);
    expect(visibleAccessMatrixProjects(projects, "")).toHaveLength(2);
  });

  it("formats labels, initials and invite lifecycle statuses", () => {
    expect(workspaceMemberStatusLabels).toEqual({ active: "Активен", disabled: "Отключён" });
    expect(memberInitials("Анна Иванова", "anna@example.com")).toBe("АИ");
    expect(memberInitials("  ", "boris@example.com")).toBe("B");
    expect(enabledPermissionLabels(makeProjectPermissionFlags(["view_project", "comment"]))).toBe(
      "Просмотр проекта, Комментарии",
    );
    expect(enabledPermissionLabels(makeProjectPermissionFlags([]))).toBe("Нет прав");
    expect(accessRoleLabel(entry())).toBe("Участник");
    expect(accessRoleLabel(entry({ roleName: "custom", rolePreset: null }))).toBe("custom");
    expect(accessRoleLabel(members[2]!.access[0]!)).toBe("Владелец");
    expect(accessSourceLabel(entry())).toBe("Прямой доступ");
    expect(accessSourceLabel(entry({ source: "group", groupName: "Design" }))).toBe(
      "Через группу: Design",
    );
    expect(inviteLifecycleLabels).toEqual({
      active: "Активно",
      expired: "Истекло",
      used: "Использовано",
      revoked: "Отозвано",
    });
    const invite: WorkspaceInviteDto = {
      id: "i1",
      workspaceId: "w1",
      role: "member",
      projectId: "p1",
      projectName: "Alpha",
      projectRoleId: "p1-member",
      projectRoleName: "member",
      projectRolePreset: "member",
      createdBy: "u1",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-02T00:00:00.000Z",
      usedAt: null,
      usedBy: null,
      revokedAt: null,
    };
    const now = Date.parse("2026-01-01T12:00:00.000Z");
    expect(inviteLifecycleStatus(invite, now)).toBe("active");
    expect(inviteLifecycleStatus(invite, Date.parse("2026-01-03T00:00:00.000Z"))).toBe("expired");
    expect(inviteLifecycleStatus({ ...invite, usedAt: "2026-01-01T13:00:00.000Z" }, now)).toBe(
      "used",
    );
    expect(inviteLifecycleStatus({ ...invite, revokedAt: "2026-01-01T13:00:00.000Z" }, now)).toBe(
      "revoked",
    );
    expect(inviteProjectSummary(invite)).toBe("Проект «Alpha» · Участник");
    expect(inviteProjectSummary({ ...invite, projectId: null, projectName: null })).toBe(
      "Только пространство",
    );
    expect(INVITE_STATUS_FILTERS.map((option) => option.value)).toEqual([
      "all",
      "active",
      "expired",
      "used",
      "revoked",
    ]);
    const expired = { ...invite, expiresAt: "2026-01-01T06:00:00.000Z" };
    const used = { ...invite, usedAt: "2026-01-01T13:00:00.000Z" };
    const revoked = { ...invite, revokedAt: "2026-01-01T13:00:00.000Z" };
    const list = [invite, expired, used, revoked];
    expect(filterInvitesByStatus(list, "all", now)).toHaveLength(4);
    expect(filterInvitesByStatus(list, "active", now).map((item) => item.id)).toEqual(["i1"]);
    expect(filterInvitesByStatus(list, "expired", now)).toEqual([expired]);
    expect(filterInvitesByStatus(list, "used", now)).toEqual([used]);
    expect(filterInvitesByStatus(list, "revoked", now)).toEqual([revoked]);
  });

  it("resolves direct project access and guards owner/admin mutations", () => {
    expect(directAccessForProject(members[0]!, "p1")?.projectMemberId).toBe("pm1");
    expect(directAccessForProject(members[1]!, "p2")).toBeNull();
    expect(projectAccessEntries(members[1]!, "p2")).toHaveLength(1);
    expect(defaultProjectRoleId(projects[0]!)).toBe("p1-member");

    expect(canChangeWorkspaceRole("owner", "owner", "admin", 1)).toBe(false);
    expect(canChangeWorkspaceRole("owner", "owner", "admin", 2)).toBe(true);
    expect(canChangeWorkspaceRole("owner", "member", "guest", 2)).toBe(true);
    expect(canChangeWorkspaceRole("admin", "member", "admin", 2)).toBe(false);
    expect(canChangeWorkspaceRole("admin", "member", "guest", 2)).toBe(true);
    expect(canChangeWorkspaceRole("admin", "guest", "member", 2)).toBe(true);
    expect(canChangeWorkspaceRole("admin", "admin", "guest", 2)).toBe(false);
    expect(canChangeWorkspaceRole("guest", "guest", "admin", 2)).toBe(false);
    expect(canChangeWorkspaceRole("guest", "member", "guest", 2)).toBe(false);
    expect(canRemoveWorkspaceMember("owner", "owner", 1)).toBe(false);
    expect(canRemoveWorkspaceMember("owner", "admin", 1)).toBe(true);
    expect(canRemoveWorkspaceMember("admin", "member", 1)).toBe(true);
    expect(canRemoveWorkspaceMember("admin", "guest", 1)).toBe(true);
    expect(canRemoveWorkspaceMember("admin", "admin", 1)).toBe(false);
    expect(canRemoveWorkspaceMember("member", "member", 1)).toBe(false);
    expect(canRemoveWorkspaceMember("guest", "guest", 1)).toBe(false);

    expect(canManageProjectAccessCell(true, members[0]!, entry())).toBe(true);
    expect(
      canManageProjectAccessCell(
        true,
        members[0]!,
        entry({ projectMemberId: null, source: "group" }),
      ),
    ).toBe(false);
    expect(canManageProjectAccessCell(true, members[2]!, null)).toBe(false);
    expect(canManageProjectAccessCell(false, members[0]!, null)).toBe(false);
    const guestMember = member("u4", "Гость", "guest@example.com", [], "guest");
    expect(canManageProjectAccessCell(true, guestMember, null)).toBe(true);
    expect(canManageProjectAccessCell(true, guestMember, entry())).toBe(true);
  });
});
