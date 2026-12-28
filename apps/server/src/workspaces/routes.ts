import type { Hono } from "hono";
import { WORKSPACE_WALLPAPER_MAX_SIZE_BYTES } from "@kanset/shared";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { WorkspaceError, type WorkspaceService } from "./service";

const readBodyWithLimit = async (request: Request, maxBytes: number): Promise<Uint8Array> => {
  const body = request.body;
  if (!body) {
    return new Uint8Array(0);
  }
  if (typeof body.getReader !== "function") {
    let buffer: ArrayBuffer;
    try {
      buffer = await request.arrayBuffer();
    } catch {
      throw new WorkspaceError("invalid_input", 400);
    }
    if (buffer.byteLength > maxBytes) {
      throw new WorkspaceError("wallpaper_too_large", 413);
    }
    return new Uint8Array(buffer);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!(value instanceof Uint8Array)) {
        await reader.cancel().catch(() => undefined);
        throw new WorkspaceError("invalid_input", 400);
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new WorkspaceError("wallpaper_too_large", 413);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof WorkspaceError) {
      throw error;
    }
    throw new WorkspaceError("invalid_input", 400);
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
};

const etagMatches = (header: string, etag: string): boolean =>
  header.split(",").some((raw) => {
    const candidate = raw.trim();
    return candidate === "*" || candidate === etag || candidate === `W/${etag}`;
  });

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
        background: body.background,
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

  app.post("/api/workspaces/:id/wallpaper", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const workspaceId = c.req.param("id");
      service.assertCanManageWallpaper(user.id, workspaceId);
      const contentLength = c.req.header("content-length");
      if (contentLength !== undefined && contentLength.trim().length > 0) {
        const parsed = Number(contentLength);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new WorkspaceError("invalid_input", 400);
        }
        if (parsed > WORKSPACE_WALLPAPER_MAX_SIZE_BYTES) {
          throw new WorkspaceError("wallpaper_too_large", 413);
        }
      }
      const bytes = await readBodyWithLimit(c.req.raw, WORKSPACE_WALLPAPER_MAX_SIZE_BYTES);
      const result = service.uploadWallpaper(user.id, workspaceId, {
        contentType: c.req.header("content-type") ?? null,
        bytes,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id/wallpaper", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const wallpaper = requireService().getWallpaper(user.id, c.req.param("id"));
      const etag = `"${wallpaper.checksum}"`;
      const cacheHeaders: Record<string, string> = {
        "Cache-Control": "private, no-cache",
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
      };
      const ifNoneMatch = c.req.header("if-none-match");
      if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
        return c.body(null, 304, cacheHeaders);
      }
      const bytes = wallpaper.bytes;
      const body = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      return c.body(body, 200, {
        ...cacheHeaders,
        "Content-Type": wallpaper.mime,
        "Content-Length": String(bytes.byteLength),
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:id/wallpaper", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspace = requireService().deleteWallpaper(user.id, c.req.param("id"));
      return c.json({ workspace }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:id/access-matrix", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const matrix = requireService().getAccessMatrix(user.id, c.req.param("id"));
      return c.json(matrix, 200);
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
        projectId: body.projectId,
        projectRoleId: body.projectRoleId,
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
