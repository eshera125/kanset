import type { Context, Hono } from "hono";
import { USER_WALLPAPER_MAX_SIZE_BYTES } from "@kanset/shared";
import {
  clearSessionCookie,
  extractSessionToken,
  handleApiError,
  parseJsonBody,
  requireUser,
  setSessionCookie,
} from "./http";
import { AuthError, type AuthService } from "./service";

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
      throw new AuthError("invalid_input", 400);
    }
    if (buffer.byteLength > maxBytes) {
      throw new AuthError("wallpaper_too_large", 413);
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
        throw new AuthError("invalid_input", 400);
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AuthError("wallpaper_too_large", 413);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    throw new AuthError("invalid_input", 400);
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

export { SESSION_COOKIE_NAME } from "./http";

export interface AuthRoutesOptions {
  readonly service: AuthService | null;
  readonly secureCookies: boolean;
}

export const registerAuthRoutes = (app: Hono, options: AuthRoutesOptions): void => {
  const { service, secureCookies } = options;

  const requireService = (): AuthService => {
    if (!service) {
      throw new AuthError("service_unavailable", 503);
    }
    return service;
  };

  app.post("/api/auth/register", async (c) => {
    try {
      const auth = requireService();
      const body = await parseJsonBody(c);
      const result = await auth.register({
        email: body.email,
        password: body.password,
        displayName: body.displayName,
      });
      setSessionCookie(c, result.token, secureCookies);
      return c.json(result, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/auth/login", async (c) => {
    try {
      const auth = requireService();
      const body = await parseJsonBody(c);
      const result = await auth.login({ email: body.email, password: body.password });
      setSessionCookie(c, result.token, secureCookies);
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/auth/logout", (c: Context) => {
    try {
      const auth = requireService();
      auth.logout(extractSessionToken(c));
      clearSessionCookie(c, secureCookies);
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/auth/me", (c) => {
    try {
      const { user } = requireUser(c, service);
      return c.json({ user }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/auth/profile", async (c) => {
    try {
      const { auth, user } = requireUser(c, service);
      const body = await parseJsonBody(c);
      const updated = auth.updateProfile({
        userId: user.id,
        displayName: body.displayName,
        email: body.email,
        background: body.background,
      });
      return c.json({ user: updated }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/auth/wallpaper", async (c) => {
    try {
      const { auth, user } = requireUser(c, service);
      const contentLength = c.req.header("content-length");
      if (contentLength !== undefined && contentLength.trim().length > 0) {
        const parsed = Number(contentLength);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new AuthError("invalid_input", 400);
        }
        if (parsed > USER_WALLPAPER_MAX_SIZE_BYTES) {
          throw new AuthError("wallpaper_too_large", 413);
        }
      }
      const bytes = await readBodyWithLimit(c.req.raw, USER_WALLPAPER_MAX_SIZE_BYTES);
      const result = auth.uploadWallpaper(user.id, {
        contentType: c.req.header("content-type") ?? null,
        bytes,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/auth/wallpaper", (c) => {
    try {
      const { auth, user } = requireUser(c, service);
      const wallpaper = auth.getWallpaper(user.id);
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

  app.delete("/api/auth/wallpaper", (c) => {
    try {
      const { auth, user } = requireUser(c, service);
      const updated = auth.deleteWallpaper(user.id);
      return c.json({ user: updated }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/auth/password", async (c) => {
    try {
      const { auth, user, token } = requireUser(c, service);
      const body = await parseJsonBody(c);
      await auth.changePassword({
        userId: user.id,
        currentSessionToken: token,
        currentPassword: body.currentPassword,
        newPassword: body.newPassword,
      });
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/invites/preview", async (c) => {
    try {
      const auth = requireService();
      const body = await parseJsonBody(c);
      const preview = auth.previewInvite({ token: body.token });
      return c.json(preview, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/invites", async (c) => {
    try {
      const { auth, user } = requireUser(c, service);
      const body = await parseJsonBody(c);
      const invite = auth.createInvite({
        userId: user.id,
        workspaceId: body.workspaceId,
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

  app.post("/api/invites/accept", async (c) => {
    try {
      const { auth, user } = requireUser(c, service);
      const body = await parseJsonBody(c);
      const result = auth.acceptInvite({ userId: user.id, token: body.token });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
