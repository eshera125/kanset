import type { Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { WorkspaceError, type WorkspaceService } from "./service";

export interface WorkspaceRoutesOptions {
  readonly authService: AuthService | null;
  readonly workspaceService: WorkspaceService | null;
}

export const registerWorkspaceRoutes = (app: Hono, options: WorkspaceRoutesOptions): void => {
  const { authService, workspaceService } = options;

  const requireService = (): WorkspaceService => {
    if (!workspaceService) {
      throw new WorkspaceError("service_unavailable", 503);
    }
    return workspaceService;
  };

  app.get("/api/workspaces", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspaces = requireService().listWorkspaces(user.id);
      return c.json({ workspaces }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const workspace = service.createWorkspace(user.id, {
        name: body.name,
        color: body.color,
        icon: body.icon,
      });
      return c.json({ workspace }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspace = requireService().getWorkspace(user.id, c.req.param("id"));
      return c.json({ workspace }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/workspaces/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const workspace = service.updateWorkspace(user.id, c.req.param("id"), {
        name: body.name,
        color: body.color,
        icon: body.icon,
      });
      return c.json({ workspace }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteWorkspace(user.id, c.req.param("id"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id/members", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const members = requireService().listMembers(user.id, c.req.param("id"));
      return c.json({ members }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:id/members", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const member = service.addMember(user.id, c.req.param("id"), {
        userId: body.userId,
        role: body.role,
      });
      return c.json({ member }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/workspaces/:id/members/:userId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const member = service.updateMemberRole(user.id, c.req.param("id"), c.req.param("userId"), {
        role: body.role,
      });
      return c.json({ member }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:id/members/:userId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().removeMember(user.id, c.req.param("id"), c.req.param("userId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id/groups", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const groups = requireService().listGroups(user.id, c.req.param("id"));
      return c.json({ groups }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:id/groups", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const group = service.createGroup(user.id, c.req.param("id"), { name: body.name });
      return c.json({ group }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/workspaces/:id/groups/:groupId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const group = service.updateGroup(user.id, c.req.param("id"), c.req.param("groupId"), {
        name: body.name,
      });
      return c.json({ group }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:id/groups/:groupId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteGroup(user.id, c.req.param("id"), c.req.param("groupId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id/groups/:groupId/members", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const members = requireService().listGroupMembers(
        user.id,
        c.req.param("id"),
        c.req.param("groupId"),
      );
      return c.json({ members }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:id/groups/:groupId/members", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const body = await parseJsonBody(c);
      const member = service.addGroupMember(user.id, c.req.param("id"), c.req.param("groupId"), {
        userId: body.userId,
      });
      return c.json({ member }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:id/groups/:groupId/members/:userId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().removeGroupMember(
        user.id,
        c.req.param("id"),
        c.req.param("groupId"),
        c.req.param("userId"),
      );
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:id/invites", async (c) => {
    try {
      const { auth, user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const invite = auth.createInvite({
        userId: user.id,
        workspaceId: c.req.param("id"),
        role: body.role,
        expiresInHours: body.expiresInHours,
      });
      return c.json(invite, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id/invites", (c) => {
    try {
      const { auth, user } = requireUser(c, authService);
      const invites = auth.listInvites({ userId: user.id, workspaceId: c.req.param("id") });
      return c.json({ invites }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:id/invites/:inviteId", (c) => {
    try {
      const { auth, user } = requireUser(c, authService);
      const invite = auth.revokeInvite({
        userId: user.id,
        workspaceId: c.req.param("id"),
        inviteId: c.req.param("inviteId"),
      });
      return c.json({ invite }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
