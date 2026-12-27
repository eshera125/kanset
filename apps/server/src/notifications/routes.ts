import type { Context, Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { NotificationError, type NotificationService } from "./service";

export interface NotificationRoutesOptions {
  readonly authService: AuthService | null;
  readonly notificationsService: NotificationService | null;
}

const unwrapPreferencesBody = (body: Record<string, unknown>): Record<string, unknown> => {
  const keys = Object.keys(body);
  if (
    keys.length === 1 &&
    keys[0] === "preferences" &&
    body.preferences !== null &&
    typeof body.preferences === "object" &&
    !Array.isArray(body.preferences)
  ) {
    return body.preferences as Record<string, unknown>;
  }
  return body;
};

const listQuery = (c: Context) => ({
  unreadOnly: c.req.query("unreadOnly"),
  limit: c.req.query("limit"),
  offset: c.req.query("offset"),
});

export const registerNotificationRoutes = (app: Hono, options: NotificationRoutesOptions): void => {
  const { authService, notificationsService } = options;

  const requireService = (): NotificationService => {
    if (!notificationsService) {
      throw new NotificationError("service_unavailable", 503);
    }
    return notificationsService;
  };

  app.get("/api/me/notifications/preferences", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const preferences = requireService().getPreferences(user.id);
      return c.json({ preferences }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/me/notifications/preferences", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const preferences = requireService().putPreferences(user.id, unwrapPreferencesBody(body));
      return c.json({ preferences }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/me/notifications/preferences", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const preferences = requireService().patchPreferences(user.id, unwrapPreferencesBody(body));
      return c.json({ preferences }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/me/notifications", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listNotifications(user.id, listQuery(c));
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/me/notifications/read-all", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().markAllRead(user.id);
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/me/notifications/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const result = requireService().updateNotification(user.id, c.req.param("id"), body);
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
