import type { Context, Hono } from "hono";
import { E2EE_BODY_MAX_BYTES } from "@kanset/shared";
import { handleApiError, requireUser, type AuthService } from "../auth";
import { E2eeError, type E2eeService } from "./service";

export interface E2eeRoutesOptions {
  readonly authService: AuthService | null;
  readonly e2eeService: E2eeService | null;
}

const invalidBody = (): never => {
  throw new E2eeError("invalid_input", 400);
};

const readUtf8BodyWithLimit = async (request: Request, maxBytes: number): Promise<string> => {
  const body = request.body;
  if (!body) {
    return invalidBody();
  }
  if (typeof body.getReader !== "function") {
    let buffer: ArrayBuffer;
    try {
      buffer = await request.arrayBuffer();
    } catch {
      return invalidBody();
    }
    if (buffer.byteLength > maxBytes) {
      return invalidBody();
    }
    return Buffer.from(buffer).toString("utf8");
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
        return invalidBody();
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return invalidBody();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof E2eeError) {
      throw error;
    }
    return invalidBody();
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
};

const parseE2eeJsonBody = async (c: Context): Promise<Record<string, unknown>> => {
  const contentLength = c.req.header("content-length");
  if (contentLength !== undefined && contentLength.trim().length > 0) {
    const trimmed = contentLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return invalidBody();
    }
    const declaredLength = Number(trimmed);
    if (!Number.isSafeInteger(declaredLength) || declaredLength > E2EE_BODY_MAX_BYTES) {
      return invalidBody();
    }
  }
  const text = await readUtf8BodyWithLimit(c.req.raw, E2EE_BODY_MAX_BYTES);
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return invalidBody();
  }
  return invalidBody();
};

export const registerE2eeRoutes = (app: Hono, options: E2eeRoutesOptions): void => {
  const { authService, e2eeService } = options;

  const requireService = (): E2eeService => {
    if (!e2eeService) {
      throw new E2eeError("service_unavailable", 503);
    }
    return e2eeService;
  };

  app.get("/api/me/e2ee/key", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const keyRecord = requireService().getKeyRecord(user.id);
      return c.json({ keyRecord }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/me/e2ee/key", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseE2eeJsonBody(c);
      const keyRecord = requireService().createKeyRecord(user.id, body);
      return c.json({ keyRecord }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/me/e2ee/key", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseE2eeJsonBody(c);
      const keyRecord = requireService().updateKeyRecord(user.id, body);
      return c.json({ keyRecord }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/e2ee/documents", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listDocuments(user.id, c.req.param("workspaceId"));
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/workspaces/:workspaceId/e2ee/documents/:docName", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().deleteDocument(
        user.id,
        c.req.param("workspaceId"),
        c.req.param("docName"),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/e2ee/documents/:docName", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().getDocument(
        user.id,
        c.req.param("workspaceId"),
        c.req.param("docName"),
        {
          sinceSeq: c.req.query("sinceSeq"),
          limit: c.req.query("limit"),
        },
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/e2ee/documents/:docName/updates", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspaceId = c.req.param("workspaceId");
      const service = requireService();
      service.assertPersonalWorkspace(user.id, workspaceId);
      const body = await parseE2eeJsonBody(c);
      const result = service.createUpdate(user.id, workspaceId, c.req.param("docName"), body);
      return c.json(result, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.put("/api/workspaces/:workspaceId/e2ee/documents/:docName/snapshot", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspaceId = c.req.param("workspaceId");
      const service = requireService();
      service.assertPersonalWorkspace(user.id, workspaceId);
      const body = await parseE2eeJsonBody(c);
      const result = service.putSnapshot(user.id, workspaceId, c.req.param("docName"), body);
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
