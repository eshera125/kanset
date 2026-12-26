import type { Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { ProjectError, type ProjectService } from "./service";

export interface ProjectRoutesOptions {
  readonly authService: AuthService | null;
  readonly projectService: ProjectService | null;
}

export const registerProjectRoutes = (app: Hono, options: ProjectRoutesOptions): void => {
  const { authService, projectService } = options;

  const requireService = (): ProjectService => {
    if (!projectService) {
      throw new ProjectError("service_unavailable", 503);
    }
    return projectService;
  };

  app.get("/api/workspaces/:workspaceId/projects", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const projects = requireService().listProjects(user.id, c.req.param("workspaceId"));
      return c.json({ projects }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/projects", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const project = requireService().createProject(user.id, c.req.param("workspaceId"), {
        name: body.name,
        prefix: body.prefix,
        color: body.color,
        icon: body.icon,
        description: body.description,
        background: body.background,
        boardSettings: body.boardSettings,
      });
      return c.json({ project }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const project = requireService().getProject(user.id, c.req.param("id"));
      return c.json({ project }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const project = requireService().updateProject(user.id, c.req.param("id"), {
        name: body.name,
        prefix: body.prefix,
        color: body.color,
        icon: body.icon,
        description: body.description,
        background: body.background,
        boardSettings: body.boardSettings,
        archived: body.archived,
      });
      return c.json({ project }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/projects/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteProject(user.id, c.req.param("id"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:id/archive", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const project = requireService().archiveProject(user.id, c.req.param("id"));
      return c.json({ project }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:id/restore", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const project = requireService().restoreProject(user.id, c.req.param("id"));
      return c.json({ project }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:id/permissions", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const permissions = requireService().getPermissions(user.id, c.req.param("id"));
      return c.json({ permissions }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:id/members", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const members = requireService().listMembers(user.id, c.req.param("id"));
      return c.json({ members }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:id/members", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const member = requireService().addMember(user.id, c.req.param("id"), {
        userId: body.userId,
        groupId: body.groupId,
        roleId: body.roleId,
      });
      return c.json({ member }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:id/members/:memberId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const member = requireService().updateMember(
        user.id,
        c.req.param("id"),
        c.req.param("memberId"),
        { roleId: body.roleId },
      );
      return c.json({ member }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/projects/:id/members/:memberId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().removeMember(user.id, c.req.param("id"), c.req.param("memberId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:id/roles", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const roles = requireService().listRoles(user.id, c.req.param("id"));
      return c.json({ roles }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:id/roles", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const role = requireService().createRole(user.id, c.req.param("id"), {
        name: body.name,
        flags: body.flags,
        ownOnly: body.ownOnly,
        visibility: body.visibility,
      });
      return c.json({ role }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:id/roles/:roleId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const role = requireService().updateRole(user.id, c.req.param("id"), c.req.param("roleId"), {
        name: body.name,
        flags: body.flags,
        ownOnly: body.ownOnly,
        visibility: body.visibility,
      });
      return c.json({ role }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/projects/:id/roles/:roleId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteRole(user.id, c.req.param("id"), c.req.param("roleId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
