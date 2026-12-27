import type { Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { AutomationError, type AutomationsService } from "./service";

export interface AutomationRoutesOptions {
  readonly authService: AuthService | null;
  readonly automationsService: AutomationsService | null;
}

const unwrapSingleKey = (body: Record<string, unknown>, key: string): Record<string, unknown> => {
  const keys = Object.keys(body);
  if (keys.length === 1 && keys[0] === key && body[key] !== null) {
    const value = body[key];
    if (typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  }
  return body;
};

export const registerAutomationRoutes = (app: Hono, options: AutomationRoutesOptions): void => {
  const { authService, automationsService } = options;

  const requireService = (): AutomationsService => {
    if (!automationsService) {
      throw new AutomationError("service_unavailable", 503);
    }
    return automationsService;
  };

  app.get("/api/projects/:projectId/automations/settings", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const settings = requireService().getSettings(user.id, c.req.param("projectId"));
      return c.json({ settings }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/projects/:projectId/automations/settings", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const settings = requireService().putSettings(
        user.id,
        c.req.param("projectId"),
        unwrapSingleKey(body, "settings"),
      );
      return c.json({ settings }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:projectId/automations/settings", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const settings = requireService().patchSettings(
        user.id,
        c.req.param("projectId"),
        unwrapSingleKey(body, "settings"),
      );
      return c.json({ settings }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/automations/transfer-rules", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const rules = requireService().listTransferRules(user.id, c.req.param("projectId"));
      return c.json({ rules }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/automations/transfer-rules", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const rule = requireService().createTransferRule(
        user.id,
        c.req.param("projectId"),
        unwrapSingleKey(body, "rule"),
      );
      return c.json({ rule }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:projectId/automations/transfer-rules/:ruleId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const rule = requireService().updateTransferRule(
        user.id,
        c.req.param("projectId"),
        c.req.param("ruleId"),
        unwrapSingleKey(body, "rule"),
      );
      return c.json({ rule }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/projects/:projectId/automations/transfer-rules/:ruleId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteTransferRule(user.id, c.req.param("projectId"), c.req.param("ruleId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/automations/on-drop-rules", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const rules = requireService().listOnDropRules(user.id, c.req.param("projectId"));
      return c.json({ rules }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/automations/on-drop-rules", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const rule = requireService().createOnDropRule(
        user.id,
        c.req.param("projectId"),
        unwrapSingleKey(body, "rule"),
      );
      return c.json({ rule }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:projectId/automations/on-drop-rules/:ruleId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const rule = requireService().updateOnDropRule(
        user.id,
        c.req.param("projectId"),
        c.req.param("ruleId"),
        unwrapSingleKey(body, "rule"),
      );
      return c.json({ rule }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/projects/:projectId/automations/on-drop-rules/:ruleId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteOnDropRule(user.id, c.req.param("projectId"), c.req.param("ruleId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/automations/runs", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listRuns(user.id, c.req.param("projectId"), {
        taskId: c.req.query("taskId"),
        ruleKind: c.req.query("ruleKind"),
        status: c.req.query("status"),
        limit: c.req.query("limit"),
        offset: c.req.query("offset"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
