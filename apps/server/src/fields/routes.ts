import type { Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { FieldError, type FieldsService } from "./service";

export interface FieldRoutesOptions {
  readonly authService: AuthService | null;
  readonly fieldsService: FieldsService | null;
}

export const registerFieldRoutes = (app: Hono, options: FieldRoutesOptions): void => {
  const { authService, fieldsService } = options;

  const requireService = (): FieldsService => {
    if (!fieldsService) {
      throw new FieldError("service_unavailable", 503);
    }
    return fieldsService;
  };

  app.get("/api/workspaces/:workspaceId/fields", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const fields = requireService().listFields(user.id, c.req.param("workspaceId"), {
        archived: c.req.query("archived"),
        includeArchived: c.req.query("includeArchived"),
      });
      return c.json({ fields }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/fields", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const field = requireService().createField(user.id, c.req.param("workspaceId"), {
        name: body.name,
        type: body.type,
        options: body.options,
        color: body.color,
        icon: body.icon,
        projectId: body.projectId,
      });
      return c.json({ field }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/fields/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const field = requireService().updateField(user.id, c.req.param("id"), {
        name: body.name,
        options: body.options,
        color: body.color,
        icon: body.icon,
        archived: body.archived,
      });
      return c.json({ field }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/fields/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteField(user.id, c.req.param("id"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/fields/:id/duplicate", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const field = requireService().duplicateField(user.id, c.req.param("id"), {
        projectId: body.projectId,
      });
      return c.json({ field }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/fields", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const fields = requireService().listProjectFields(user.id, c.req.param("projectId"));
      return c.json({ fields }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/projects/:projectId/fields", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const fields = requireService().replaceProjectFields(user.id, c.req.param("projectId"), {
        fields: body.fields,
      });
      return c.json({ fields }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:projectId/fields", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const fields = requireService().patchProjectFields(user.id, c.req.param("projectId"), {
        fields: body.fields ?? body,
      });
      return c.json({ fields }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/task-fields/batch", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const fieldValuesByTask = requireService().getTaskFieldValuesBatch(user.id, body.taskIds);
      return c.json({ fieldValuesByTask }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:taskId/fields", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const fieldValues = requireService().getTaskFieldValues(user.id, c.req.param("taskId"));
      return c.json({ fieldValues }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/tasks/:taskId/fields", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const fieldValues = requireService().setTaskFieldValues(user.id, c.req.param("taskId"), body);
      return c.json({ fieldValues }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/tasks/:taskId/fields", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const fieldValues = requireService().patchTaskFieldValues(
        user.id,
        c.req.param("taskId"),
        body,
      );
      return c.json({ fieldValues }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
