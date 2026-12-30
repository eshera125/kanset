import type { Hono } from "hono";
import { TASK_COVER_MAX_SIZE_BYTES, type ArchiveDoneColumnSource } from "@kanset/shared";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { taskListFilterInputFromQuery } from "../views/query";
import { TaskError, type TaskService } from "./service";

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
      throw new TaskError("invalid_input", 400);
    }
    if (buffer.byteLength > maxBytes) {
      throw new TaskError("cover_too_large", 413);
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
        throw new TaskError("invalid_input", 400);
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new TaskError("cover_too_large", 413);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof TaskError) {
      throw error;
    }
    throw new TaskError("invalid_input", 400);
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

export interface TaskRoutesOptions {
  readonly authService: AuthService | null;
  readonly taskService: TaskService | null;
}

export const registerTaskRoutes = (app: Hono, options: TaskRoutesOptions): void => {
  const { authService, taskService } = options;

  const requireService = (): TaskService => {
    if (!taskService) {
      throw new TaskError("service_unavailable", 503);
    }
    return taskService;
  };

  app.get("/api/projects/:projectId/columns", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const columns = requireService().listColumns(user.id, c.req.param("projectId"));
      return c.json({ columns }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/columns", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const column = requireService().createColumn(user.id, c.req.param("projectId"), {
        name: body.name,
        color: body.color,
        position: body.position,
        isDoneColumn: body.isDoneColumn,
        hidden: body.hidden,
      });
      return c.json({ column }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/columns/reorder", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const columns = requireService().reorderColumns(user.id, c.req.param("projectId"), {
        columnIds: body.columnIds,
      });
      return c.json({ columns }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/projects/:projectId/columns/:columnId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const column = requireService().updateColumn(
        user.id,
        c.req.param("projectId"),
        c.req.param("columnId"),
        {
          name: body.name,
          color: body.color,
          position: body.position,
          isDoneColumn: body.isDoneColumn,
          hidden: body.hidden,
        },
      );
      return c.json({ column }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/projects/:projectId/columns/:columnId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteColumn(user.id, c.req.param("projectId"), c.req.param("columnId"), {
        moveTo: c.req.query("moveTo") ?? c.req.query("moveToColumnId"),
      });
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/tags", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const tags = requireService().listTags(user.id, c.req.param("workspaceId"));
      return c.json({ tags }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/tags", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const tag = requireService().createTag(user.id, c.req.param("workspaceId"), {
        name: body.name,
        color: body.color,
      });
      return c.json({ tag }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/workspaces/:workspaceId/tags/:tagId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const tag = requireService().updateTag(
        user.id,
        c.req.param("workspaceId"),
        c.req.param("tagId"),
        {
          name: body.name,
          color: body.color,
        },
      );
      return c.json({ tag }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:workspaceId/tags/:tagId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteTag(user.id, c.req.param("workspaceId"), c.req.param("tagId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/columns/:columnId/archive-done", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().archiveDoneColumn(
        user.id,
        c.req.param("projectId"),
        c.req.param("columnId"),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/archive-done", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      if (!Array.isArray(body.sources)) {
        throw new TaskError("invalid_input", 400);
      }
      const sources: ArchiveDoneColumnSource[] = [];
      for (const item of body.sources) {
        if (typeof item !== "object" || item === null) {
          throw new TaskError("invalid_input", 400);
        }
        const candidate = item as Record<string, unknown>;
        if (typeof candidate.projectId !== "string" || typeof candidate.columnId !== "string") {
          throw new TaskError("invalid_input", 400);
        }
        if (candidate.projectId.length === 0 || candidate.columnId.length === 0) {
          throw new TaskError("invalid_input", 400);
        }
        sources.push({ projectId: candidate.projectId, columnId: candidate.columnId });
      }
      const result = requireService().archiveDoneColumns(user.id, sources);
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/tasks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listTasks(
        user.id,
        c.req.param("projectId"),
        taskListFilterInputFromQuery(c),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/tasks", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const task = requireService().createTask(user.id, c.req.param("projectId"), {
        title: body.title,
        description: body.description,
        status: body.status,
        columnId: body.columnId,
        priority: body.priority,
        color: body.color,
        pinned: body.pinned,
        dueDate: body.dueDate,
        dueTime: body.dueTime,
        assignees: body.assignees,
        assigneeIds: body.assigneeIds,
        responsible: body.responsible,
        responsibleUserId: body.responsibleUserId,
        parentId: body.parentId,
        placeId: body.placeId,
        address: body.address,
        latitude: body.latitude,
        longitude: body.longitude,
        tags: body.tags,
        tagIds: body.tagIds,
        position: body.position,
        fieldValues: body.fieldValues,
      });
      return c.json({ task }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().getTask(user.id, c.req.param("id"));
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/tasks/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const task = requireService().updateTask(
        user.id,
        c.req.param("id"),
        {
          title: body.title,
          description: body.description,
          status: body.status,
          columnId: body.columnId,
          priority: body.priority,
          color: body.color,
          pinned: body.pinned,
          dueDate: body.dueDate,
          dueTime: body.dueTime,
          assignees: body.assignees,
          assigneeIds: body.assigneeIds,
          responsible: body.responsible,
          responsibleUserId: body.responsibleUserId,
          parentId: body.parentId,
          placeId: body.placeId,
          address: body.address,
          latitude: body.latitude,
          longitude: body.longitude,
          tags: body.tags,
          tagIds: body.tagIds,
          position: body.position,
          archived: body.archived,
        },
        { idempotencyKey: c.req.header("idempotency-key") },
      );
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/tasks/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const mode = c.req.query("mode");
      const hard =
        c.req.query("hard") ?? c.req.query("permanent") ?? (mode === "hard" ? "true" : undefined);
      requireService().deleteTask(user.id, c.req.param("id"), { hard });
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/complete", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().completeTask(user.id, c.req.param("id"), {
        idempotencyKey: c.req.header("idempotency-key"),
      });
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/uncomplete", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().uncompleteTask(user.id, c.req.param("id"), {
        idempotencyKey: c.req.header("idempotency-key"),
      });
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/archive", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().archiveTask(user.id, c.req.param("id"));
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/unarchive", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().unarchiveTask(user.id, c.req.param("id"));
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/unarchive-tree", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().unarchiveTaskTree(user.id, c.req.param("id"));
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/duplicate", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().duplicateTask(user.id, c.req.param("id"));
      return c.json({ task }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/mirror", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const task = requireService().createMirror(user.id, c.req.param("id"), {
        projectId: body.projectId,
        columnId: body.columnId,
      });
      return c.json({ task }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/tasks/:id/cover", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService();
      const taskId = c.req.param("id");
      service.assertCanEditTask(user.id, taskId);
      const contentLength = c.req.header("content-length");
      if (contentLength !== undefined && contentLength.trim().length > 0) {
        const parsed = Number(contentLength);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          throw new TaskError("invalid_input", 400);
        }
        if (parsed > TASK_COVER_MAX_SIZE_BYTES) {
          throw new TaskError("cover_too_large", 413);
        }
      }
      const bytes = await readBodyWithLimit(c.req.raw, TASK_COVER_MAX_SIZE_BYTES);
      const result = service.uploadCover(user.id, taskId, {
        contentType: c.req.header("content-type") ?? null,
        bytes,
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/cover", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const cover = requireService().getCover(user.id, c.req.param("id"));
      const etag = `"${cover.checksum}"`;
      const cacheHeaders: Record<string, string> = {
        "Cache-Control": "private, no-cache",
        ETag: etag,
        "X-Content-Type-Options": "nosniff",
      };
      const ifNoneMatch = c.req.header("if-none-match");
      if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
        return c.body(null, 304, cacheHeaders);
      }
      const bytes = cover.bytes;
      const body = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      return c.body(body, 200, {
        ...cacheHeaders,
        "Content-Type": cover.mime,
        "Content-Length": String(bytes.byteLength),
      });
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/tasks/:id/cover", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const task = requireService().deleteCover(user.id, c.req.param("id"));
      return c.json({ task }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/checklists", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const checklists = requireService().listChecklists(user.id, c.req.param("id"));
      return c.json({ checklists }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/checklists", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const checklist = requireService().createChecklist(user.id, c.req.param("id"), {
        title: body.title,
        position: body.position,
      });
      return c.json({ checklist }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/checklists/:checklistId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const checklist = requireService().getChecklist(
        user.id,
        c.req.param("id"),
        c.req.param("checklistId"),
      );
      return c.json({ checklist }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/tasks/:id/checklists/:checklistId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const checklist = requireService().updateChecklist(
        user.id,
        c.req.param("id"),
        c.req.param("checklistId"),
        {
          title: body.title,
          position: body.position,
        },
      );
      return c.json({ checklist }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/tasks/:id/checklists/:checklistId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteChecklist(user.id, c.req.param("id"), c.req.param("checklistId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/checklists/:checklistId/items", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const items = requireService().listChecklistItems(
        user.id,
        c.req.param("id"),
        c.req.param("checklistId"),
      );
      return c.json({ items }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/checklists/:checklistId/items", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const item = requireService().createChecklistItem(
        user.id,
        c.req.param("id"),
        c.req.param("checklistId"),
        {
          title: body.title,
          done: body.done,
          position: body.position,
        },
      );
      return c.json({ item }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/tasks/:id/checklists/:checklistId/items/:itemId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const item = requireService().updateChecklistItem(
        user.id,
        c.req.param("id"),
        c.req.param("checklistId"),
        c.req.param("itemId"),
        {
          title: body.title,
          done: body.done,
          position: body.position,
        },
      );
      return c.json({ item }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/tasks/:id/checklists/:checklistId/items/:itemId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteChecklistItem(
        user.id,
        c.req.param("id"),
        c.req.param("checklistId"),
        c.req.param("itemId"),
      );
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/comments", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const comments = requireService().listComments(user.id, c.req.param("id"));
      return c.json({ comments }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/tasks/:id/comments", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const comment = requireService().createComment(user.id, c.req.param("id"), {
        body: body.body,
        mentions: body.mentions,
      });
      return c.json({ comment }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/tasks/:id/comments/:commentId", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const comment = requireService().updateComment(
        user.id,
        c.req.param("id"),
        c.req.param("commentId"),
        {
          body: body.body,
          mentions: body.mentions,
        },
      );
      return c.json({ comment }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/tasks/:id/comments/:commentId", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteComment(user.id, c.req.param("id"), c.req.param("commentId"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/activity", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const activity = requireService().listTaskActivity(user.id, c.req.param("id"));
      return c.json({ activity, events: activity }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:id/history", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const activity = requireService().listTaskActivity(user.id, c.req.param("id"));
      return c.json({ activity, events: activity }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
