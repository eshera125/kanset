import type { Context, Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import { NoteError, type NotesService } from "./service";

export interface NoteRoutesOptions {
  readonly authService: AuthService | null;
  readonly notesService: NotesService | null;
}

const listQuery = (c: Context) => ({
  projectId: c.req.query("projectId"),
  q: c.req.query("q"),
  search: c.req.query("search"),
  pinned: c.req.query("pinned"),
  limit: c.req.query("limit"),
  offset: c.req.query("offset"),
});

export const registerNoteRoutes = (app: Hono, options: NoteRoutesOptions): void => {
  const { authService, notesService } = options;

  const requireService = (): NotesService => {
    if (!notesService) {
      throw new NoteError("service_unavailable", 503);
    }
    return notesService;
  };

  app.get("/api/workspaces/:workspaceId/notes", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listWorkspaceNotes(
        user.id,
        c.req.param("workspaceId"),
        listQuery(c),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/notes", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const note = requireService().createWorkspaceNote(user.id, c.req.param("workspaceId"), {
        title: body.title,
        body: body.body,
        pinned: body.pinned,
        projectId: body.projectId,
      });
      return c.json({ note }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/notes", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listProjectNotes(
        user.id,
        c.req.param("projectId"),
        listQuery(c),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/projects/:projectId/notes", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const note = requireService().createProjectNote(user.id, c.req.param("projectId"), {
        title: body.title,
        body: body.body,
        pinned: body.pinned,
        projectId: body.projectId,
      });
      return c.json({ note }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/notes/:id/links", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const links = requireService().listNoteLinks(user.id, c.req.param("id"));
      return c.json({ links }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/notes/:id/backlinks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const links = requireService().listNoteBacklinks(user.id, c.req.param("id"));
      return c.json({ links }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/notes/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const note = requireService().getNote(user.id, c.req.param("id"));
      return c.json({ note }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/notes/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const note = requireService().updateNote(user.id, c.req.param("id"), {
        title: body.title,
        body: body.body,
        pinned: body.pinned,
        projectId: body.projectId,
      });
      return c.json({ note }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/notes/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deleteNote(user.id, c.req.param("id"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/tasks/:taskId/backlinks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const links = requireService().listTaskBacklinks(user.id, c.req.param("taskId"));
      return c.json({ links }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/projects/:projectId/backlinks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const links = requireService().listProjectBacklinks(user.id, c.req.param("projectId"));
      return c.json({ links }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
