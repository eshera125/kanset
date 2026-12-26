import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { AuthError, SESSION_TTL_MS, type AuthService } from "./service";

export const SESSION_COOKIE_NAME = "kanset_session";

export interface AuthRoutesOptions {
  readonly service: AuthService | null;
  readonly secureCookies: boolean;
}

const parseJsonBody = async (c: Context): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await c.req.json();
    if (body !== null && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // fall through to error
  }
  throw new AuthError("invalid_input", 400);
};

const extractBearerToken = (header: string | undefined): string | null => {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
};

const extractToken = (c: Context): string | null =>
  getCookie(c, SESSION_COOKIE_NAME) || extractBearerToken(c.req.header("authorization"));

const setSessionCookie = (c: Context, token: string, secure: boolean): void => {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure,
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
};

const clearSessionCookie = (c: Context, secure: boolean): void => {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/", secure, sameSite: "Lax", httpOnly: true });
};

const handleError = (c: Context, error: unknown) => {
  if (error instanceof AuthError) {
    return c.json({ error: error.code }, error.status as 400);
  }
  return c.json({ error: "internal_error" }, 500);
};

export const registerAuthRoutes = (app: Hono, options: AuthRoutesOptions): void => {
  const { service, secureCookies } = options;

  const requireService = (c: Context): AuthService => {
    if (!service) {
      throw new AuthError("service_unavailable", 503);
    }
    return service;
  };

  const requireUser = (c: Context) => {
    const auth = requireService(c);
    const user = auth.getUserBySessionToken(extractToken(c));
    if (!user) {
      throw new AuthError("unauthorized", 401);
    }
    return { auth, user, token: extractToken(c) };
  };

  app.post("/api/auth/register", async (c) => {
    try {
      const auth = requireService(c);
      const body = await parseJsonBody(c);
      const result = await auth.register({
        email: body.email,
        password: body.password,
        displayName: body.displayName,
      });
      setSessionCookie(c, result.token, secureCookies);
      return c.json(result, 201);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/api/auth/login", async (c) => {
    try {
      const auth = requireService(c);
      const body = await parseJsonBody(c);
      const result = await auth.login({ email: body.email, password: body.password });
      setSessionCookie(c, result.token, secureCookies);
      return c.json(result, 200);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/api/auth/logout", (c) => {
    try {
      const auth = requireService(c);
      auth.logout(extractToken(c));
      clearSessionCookie(c, secureCookies);
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get("/api/auth/me", (c) => {
    try {
      const { user } = requireUser(c);
      return c.json({ user }, 200);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/api/invites", async (c) => {
    try {
      const { auth, user } = requireUser(c);
      const body = await parseJsonBody(c);
      const invite = auth.createInvite({
        userId: user.id,
        workspaceId: body.workspaceId,
        role: body.role,
        expiresInHours: body.expiresInHours,
      });
      return c.json(invite, 201);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/api/invites/accept", async (c) => {
    try {
      const { auth, user } = requireUser(c);
      const body = await parseJsonBody(c);
      const result = auth.acceptInvite({ userId: user.id, token: body.token });
      return c.json(result, 200);
    } catch (error) {
      return handleError(c, error);
    }
  });
};
