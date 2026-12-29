import type { Context, Hono } from "hono";
import {
  clearSessionCookie,
  extractSessionToken,
  handleApiError,
  parseJsonBody,
  requireUser,
  setSessionCookie,
} from "./http";
import { AuthError, type AuthService } from "./service";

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
      });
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
