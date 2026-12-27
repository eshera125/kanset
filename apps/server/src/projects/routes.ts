import type { Hono } from "hono";
import { PROJECT_WALLPAPER_MAX_SIZE_BYTES } from "@kanset/shared";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { ProjectError, type ProjectService } from "./service";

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
      throw new ProjectError("invalid_input", 400);
    }
    if (buffer.byteLength > maxBytes) {
      throw new ProjectError("wallpaper_too_large", 413);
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
        throw new ProjectError("invalid_input", 400);
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ProjectError("wallpaper_too_large", 413);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ProjectError) {
      throw error;
    }
    throw new ProjectError("invalid_input", 400);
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

  app.post("/api/projects/:projectId/wallpaper", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const projectId = c.req.param("projectId");
      service.assertCanManageWallpaper(user.id, projectId);
      const contentLength = c.req.header("content-length");
      if (contentLength !== undefined && contentLength.trim().length > 0) {
        const parsed = Number(contentLength);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new ProjectError("invalid_input", 400);
        }
        if (parsed > PROJECT_WALLPAPER_MAX_SIZE_BYTES) {
          throw new ProjectError("wallpaper_too_large", 413);
        }
      }
      const bytes = await readBodyWithLimit(c.req.raw, PROJECT_WALLPAPER_MAX_SIZE_BYTES);
      const result = service.uploadWallpaper(user.id, projectId, {
        contentType: c.req.header("content-type") ?? null,
        bytes,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/wallpaper", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const wallpaper = requireService().getWallpaper(user.id, c.req.param("projectId"));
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

  app.delete("/api/projects/:projectId/wallpaper", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const project = requireService().deleteWallpaper(user.id, c.req.param("projectId"));
      return c.json({ project }, 200);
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
