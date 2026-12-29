import { describe, expect, it } from "vitest";
import { makeProjectPermissionFlags, type ProjectPermissionsDto } from "@kanset/shared";
import { actionForProject, canOpenProjectAction } from "./project-menu";

const flags = makeProjectPermissionFlags(["view_project"]);
const permissions: ProjectPermissionsDto = {
  projectId: "project-1",
  workspaceId: "workspace-1",
  userId: "user-1",
  workspaceRole: "member",
  workspaceAdmin: false,
  ownOnly: false,
  projectFlags: flags,
  taskFlags: { assigned: flags, unassigned: flags },
  roles: [],
};

describe("project sidebar action permissions", () => {
  it("keeps actions disabled while permissions are unavailable", () => {
    expect(canOpenProjectAction("fields", null, true)).toBe(false);
    expect(canOpenProjectAction("settings", null, false)).toBe(false);
  });

  it("respects project flags and workspace field administration", () => {
    expect(canOpenProjectAction("settings", permissions, false)).toBe(false);
    expect(canOpenProjectAction("fields", permissions, false)).toBe(false);
    expect(canOpenProjectAction("fields", permissions, true)).toBe(true);
    expect(canOpenProjectAction("automations", permissions, false)).toBe(false);
    expect(canOpenProjectAction("wallpaper", permissions, false)).toBe(false);
    expect(canOpenProjectAction("delete", permissions, false)).toBe(false);
    const manager: ProjectPermissionsDto = {
      ...permissions,
      projectFlags: makeProjectPermissionFlags([
        "manage_board",
        "manage_fields",
        "manage_automations",
        "manage_members",
      ]),
    };
    for (const action of ["settings", "fields", "automations", "wallpaper", "delete"] as const) {
      expect(canOpenProjectAction(action, manager, false)).toBe(true);
    }
    const memberManager: ProjectPermissionsDto = {
      ...permissions,
      projectFlags: makeProjectPermissionFlags(["manage_members"]),
    };
    expect(canOpenProjectAction("settings", memberManager, false)).toBe(true);
    expect(canOpenProjectAction("wallpaper", memberManager, false)).toBe(false);
    expect(canOpenProjectAction("delete", memberManager, false)).toBe(true);
  });
});

describe("pending project action", () => {
  it("only reaches its original workspace and project", () => {
    const pending = {
      workspaceId: "workspace-1",
      projectId: "project-1",
      action: "fields",
    } as const;
    expect(actionForProject(pending, "workspace-1", "project-1")).toBe(pending);
    expect(actionForProject(pending, "workspace-2", "project-1")).toBeNull();
    expect(actionForProject(pending, "workspace-1", "project-2")).toBeNull();
    expect(actionForProject(null, "workspace-1", "project-1")).toBeNull();
  });
});
