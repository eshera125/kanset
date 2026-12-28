import type { Context, Hono } from "hono";
import type { TeamReseedAuditListResponse, TeamReseedResponse } from "@kanset/shared";
import { handleApiError, requireUser, type AuthService } from "../auth";
import { RESEED_BODY_MAX_BYTES, ReseedError, type ReseedService } from "./service";

export interface ReseedRoutesOptions {
  readonly authService: AuthService | null;
  readonly reseedService: ReseedService | null;
  readonly maxBodyBytes?: number;
}

const invalidBody = (): never => {
  throw new ReseedError("invalid_input", 400);
};

const payloadTooLarge = (): never => {
  throw new ReseedError("payload_too_large", 413);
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
      return payloadTooLarge();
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
        return payloadTooLarge();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ReseedError) {
      throw error;
    }
    return invalidBody();
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
};

const parseReseedJsonBody = async (
  c: Context,
  maxBytes: number,
): Promise<Record<string, unknown>> => {
  const contentLength = c.req.header("content-length");
  if (contentLength !== undefined && contentLength.trim().length > 0) {
    const trimmed = contentLength.trim();
    if (!/^\d+$/.test(trimmed)) {
      return invalidBody();
    }
    const declaredLength = Number(trimmed);
    if (!Number.isSafeInteger(declaredLength)) {
      return invalidBody();
    }
    if (declaredLength > maxBytes) {
      return payloadTooLarge();
    }
  }
  const text = await readUtf8BodyWithLimit(c.req.raw, maxBytes);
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

export const registerReseedRoutes = (app: Hono, options: ReseedRoutesOptions): void => {
  const { authService, reseedService } = options;
  const maxBodyBytes = options.maxBodyBytes ?? RESEED_BODY_MAX_BYTES;

  const requireService = (): ReseedService => {
    if (!reseedService) {
      throw new ReseedError("service_unavailable", 503);
    }
    return reseedService;
  };

  app.post("/api/workspaces/:workspaceId/reseed", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspaceId = c.req.param("workspaceId");
      const service = requireService();
      service.assertTeamOwner(user.id, workspaceId);
      const body = await parseReseedJsonBody(c, maxBodyBytes);
      const result = service.reseedWorkspace(user.id, workspaceId, body);
      const response: TeamReseedResponse = { operation: result.operation };
      return c.json(response, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/workspaces/:workspaceId/reseed/audit", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const workspaceId = c.req.param("workspaceId");
      const result: TeamReseedAuditListResponse = requireService().listAudit(user.id, workspaceId, {
        limit: c.req.query("limit"),
        offset: c.req.query("offset"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
