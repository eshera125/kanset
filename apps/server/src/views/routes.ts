import type { Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { taskListFilterInputFromQuery } from "./query";
import { ViewError, type ViewsService } from "./service";

export interface ViewsRoutesOptions {
  readonly authService: AuthService | null;
  readonly viewsService: ViewsService | null;
}

export const registerViewRoutes = (app: Hono, options: ViewsRoutesOptions): void => {
  const { authService, viewsService } = options;

  const requireService = (): ViewsService => {
    if (!viewsService) {
      throw new ViewError("service_unavailable", 503);
    }
    return viewsService;
  };

  app.get("/api/projects/:projectId/board", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const board = requireService().getBoard(user.id, c.req.param("projectId"), {
        groupBy: c.req.query("groupBy") ?? c.req.query("group") ?? c.req.query("field"),
        archived: c.req.query("archived"),
        includeArchived: c.req.query("includeArchived"),
      });
      return c.json({ board }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/board/move", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const task = requireService().moveTask(user.id, c.req.param("projectId"), {
        taskId: body.taskId,
        groupBy: body.groupBy,
        columnId: body.columnId,
        status: body.status,
        priority: body.priority,
        assigneeId: body.assigneeId,
        assigneeIds: body.assigneeIds,
        assignees: body.assignees,
        tagId: body.tagId,
        tagIds: body.tagIds,
        tags: body.tags,
        responsible: body.responsible,
        responsibleUserId: body.responsibleUserId,
        from: body.from,
        to: body.to,
        position: body.position,
        mode: body.mode,
        idempotencyKey: c.req.header("idempotency-key"),
      });
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/views", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const views = requireService().listProjectViews(user.id, c.req.param("projectId"));
      return c.json({ views }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/views", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const view = requireService().createProjectView(user.id, c.req.param("projectId"), {
        name: body.name,
        kind: body.kind,
        scopeKind: body.scopeKind,
        scopeProjectIds: body.scopeProjectIds,
        groupingField: body.groupingField,
        filters: body.filters,
        sort: body.sort,
        hiddenColumns: body.hiddenColumns,
        columnOrder: body.columnOrder,
        pinned: body.pinned,
      });
      return c.json({ view }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/views", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const views = requireService().listWorkspaceViews(user.id, c.req.param("workspaceId"));
      return c.json({ views }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/views", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const view = requireService().createWorkspaceView(user.id, c.req.param("workspaceId"), {
        name: body.name,
        kind: body.kind,
        scopeKind: body.scopeKind,
        scopeProjectIds: body.scopeProjectIds,
        groupingField: body.groupingField,
        filters: body.filters,
        sort: body.sort,
        hiddenColumns: body.hiddenColumns,
        columnOrder: body.columnOrder,
        pinned: body.pinned,
      });
      return c.json({ view }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/summary-board", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const board = requireService().getSummaryBoard(user.id, c.req.param("workspaceId"), {
        archived: c.req.query("archived"),
        includeArchived: c.req.query("includeArchived"),
      });
      return c.json({ board }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/tasks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listWorkspaceTasks(
        user.id,
        c.req.param("workspaceId"),
        taskListFilterInputFromQuery(c),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/me/tasks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().myTasks(user.id, {
        ...taskListFilterInputFromQuery(c),
        workspaceId: c.req.query("workspaceId"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/views/my-tasks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().myTasks(user.id, {
        ...taskListFilterInputFromQuery(c),
        workspaceId: c.req.query("workspaceId"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/views/:id/tasks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().getViewTasks(user.id, c.req.param("id"), {
        limit: c.req.query("limit"),
        offset: c.req.query("offset"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/views/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const view = requireService().getView(user.id, c.req.param("id"));
      return c.json({ view }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/views/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const view = requireService().updateView(user.id, c.req.param("id"), {
        name: body.name,
        kind: body.kind,
        scopeKind: body.scopeKind,
        scopeProjectIds: body.scopeProjectIds,
        groupingField: body.groupingField,
        filters: body.filters,
        sort: body.sort,
        hiddenColumns: body.hiddenColumns,
        columnOrder: body.columnOrder,
        pinned: body.pinned,
      });
      return c.json({ view }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/views/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteView(user.id, c.req.param("id"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
