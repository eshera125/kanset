import type { Context, Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { CalendarError, type CalendarService } from "./service";

export interface CalendarRoutesOptions {
  readonly authService: AuthService | null;
  readonly calendarService: CalendarService | null;
}

const eventsQuery = (c: Context) => ({
  from: c.req.query("from"),
  to: c.req.query("to"),
  workspaceId: c.req.query("workspaceId"),
  projectIds: c.req.query("projectIds"),
  includeArchived: c.req.query("includeArchived"),
  refresh: c.req.query("refresh"),
});

export const registerCalendarRoutes = (app: Hono, options: CalendarRoutesOptions): void => {
  const { authService, calendarService } = options;

  const requireService = (): CalendarService => {
    if (!calendarService) {
      throw new CalendarError("service_unavailable", 503);
    }
    return calendarService;
  };

  const publicFeedHandler = (c: Context) => {
    try {
      const fileName = c.req.param("fileName") ?? "";
      const ics = requireService().getPublicFeedIcs(fileName, {
        includeArchived: c.req.query("includeArchived"),
      });
      if (ics === null) {
        return c.json({ error: "feed_not_found" }, 404);
      }
      return c.body(ics, 200, {
        "Content-Type": "text/calendar; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  };

  app.get("/api/calendar/feed/:fileName", publicFeedHandler);
  app.get("/api/calendar/feeds/:fileName", publicFeedHandler);

  app.get("/api/calendar/feed-tokens", (c) => {
    try {
      const { user } = requireUser(c, authService);
      return c.json(requireService().listFeedTokens(user.id), 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/calendar/feed-tokens", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const result = requireService().createFeedToken(user.id, {
        label: body.label,
        workspaceId: c.req.query("workspaceId"),
      });
      return c.json(result, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/calendar/feed-tokens/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().revokeFeedToken(
        user.id,
        c.req.param("id"),
        c.req.query("workspaceId"),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/calendar/subscriptions", (c) => {
    try {
      const { user } = requireUser(c, authService);
      return c.json(requireService().listSubscriptions(user.id), 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/calendar/subscriptions", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const subscription = requireService().createSubscription(user.id, {
        name: body.name,
        url: body.url,
        color: body.color,
        enabled: body.enabled,
        workspaceId: c.req.query("workspaceId"),
      });
      return c.json({ subscription }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/calendar/subscriptions/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const subscription = requireService().updateSubscription(user.id, c.req.param("id"), {
        name: body.name,
        url: body.url,
        color: body.color,
        enabled: body.enabled,
        workspaceId: c.req.query("workspaceId"),
      });
      return c.json({ subscription }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/calendar/subscriptions/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteSubscription(user.id, c.req.param("id"), c.req.query("workspaceId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/calendar/subscriptions/:id/refresh", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = await requireService().refreshSubscription(
        user.id,
        c.req.param("id"),
        c.req.query("workspaceId"),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/calendar/events", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = await requireService().listEvents(user.id, eventsQuery(c));
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
