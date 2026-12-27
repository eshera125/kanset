import type { Context, Hono } from "hono";
import {
  APP_NAME,
  APP_VERSION,
  MCP_BODY_MAX_BYTES,
  MCP_PROTOCOL_VERSION,
  type CreateMcpTokenRequest,
  type McpAuditListResponse,
  type McpSettingsResponse,
  type McpTokenListResponse,
  type RevokeMcpTokenResponse,
} from "@kanset/shared";
import { handleApiError, parseJsonBody, requireUser } from "../auth/http";
import type { AuthService } from "../auth/service";
import { McpError, type AuthenticatedMcpToken, type McpService } from "./service";
import { executeMcpTool, isKnownMcpTool, isWriteMcpTool, listMcpToolsForToken } from "./tools";

export interface McpRoutesOptions {
  readonly authService: AuthService | null;
  readonly mcpService: McpService | null;
}

type JsonRpcId = string | number | null;

const JSON_RPC_PARSE_ERROR = -32700;
const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_WRITE_DISABLED = -32003;
const JSON_RPC_RATE_LIMITED = -32029;

const requireService = (service: McpService | null): McpService => {
  if (!service) {
    throw new McpError("service_unavailable", 503);
  }
  return service;
};

const extractBearerOnly = (header: string | undefined): string | null => {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isValidJsonRpcId = (value: unknown): value is JsonRpcId =>
  value === null ||
  typeof value === "string" ||
  (typeof value === "number" && Number.isFinite(value));

const jsonRpcSuccess = (c: Context, id: JsonRpcId, result: Record<string, unknown>) =>
  c.json({ jsonrpc: "2.0", id, result }, 200);

const jsonRpcError = (
  c: Context,
  id: JsonRpcId,
  code: number,
  message: string,
  status: 200 | 400 | 429 = 200,
  data?: Record<string, unknown>,
) =>
  c.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    },
    status,
  );

const writeDisabledReason = (token: AuthenticatedMcpToken): string => {
  if (!token.instanceWriteEnabled) {
    return "instance_write_disabled";
  }
  if (!token.userWriteEnabled) {
    return "user_write_disabled";
  }
  return "token_scope_read_only";
};

const readBodyWithLimit = async (
  c: Context,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> => {
  const contentLength = c.req.header("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      return { ok: false };
    }
  }
  const buffer = await c.req.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return { ok: false };
  }
  return { ok: true, text: new TextDecoder().decode(buffer) };
};

export const registerMcpRoutes = (
  app: Hono,
  { authService, mcpService }: McpRoutesOptions,
): void => {
  app.get("/api/mcp/settings", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService(mcpService);
      const body: McpSettingsResponse = {
        settings: service.getSettings(user.id),
      };
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/mcp/settings", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService(mcpService);
      const payload = await parseJsonBody(c);
      const body: McpSettingsResponse = {
        settings: service.updateSettings(user.id, payload),
      };
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/mcp/tokens", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService(mcpService);
      const body: McpTokenListResponse = {
        tokens: service.listTokens(user.id),
      };
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mcp/tokens", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService(mcpService);
      const payload = await parseJsonBody(c);
      const created = service.createToken(user.id, payload as CreateMcpTokenRequest);
      return c.json(created, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/mcp/tokens/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService(mcpService);
      const tokenId = c.req.param("id");
      const body: RevokeMcpTokenResponse = {
        token: service.revokeToken(user.id, tokenId),
      };
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/mcp/audit", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const service = requireService(mcpService);
      const body: McpAuditListResponse = service.listAuditEvents(user.id, {
        tokenId: c.req.query("tokenId"),
        outcome: c.req.query("outcome"),
        limit: c.req.query("limit"),
        offset: c.req.query("offset"),
      });
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mcp", async (c) => {
    let service: McpService;
    try {
      service = requireService(mcpService);
    } catch (error) {
      return handleApiError(c, error);
    }

    let token: AuthenticatedMcpToken;
    try {
      token = service.authenticateBearerToken(extractBearerOnly(c.req.header("authorization")));
    } catch {
      c.header("WWW-Authenticate", 'Bearer realm="kanset-mcp"');
      return c.json({ error: "unauthorized" }, 401);
    }

    const bodyRead = await readBodyWithLimit(c, MCP_BODY_MAX_BYTES);
    if (!bodyRead.ok) {
      return c.json({ error: "payload_too_large" }, 413);
    }

    let parsed: unknown;
    let parseFailed = false;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      parseFailed = true;
    }

    const peekId: JsonRpcId | null =
      !parseFailed && isPlainObject(parsed) && isValidJsonRpcId(parsed.id) ? parsed.id : null;
    const peekMethod =
      !parseFailed &&
      isPlainObject(parsed) &&
      typeof parsed.method === "string" &&
      parsed.method.length > 0
        ? parsed.method
        : null;

    try {
      service.consumeRequestRateLimit(token, peekMethod ? `rpc:${peekMethod}` : "rpc:invalid");
    } catch (error) {
      if (error instanceof McpError && error.status === 429) {
        const retryAfter = error.retryAfterSeconds ?? 1;
        c.header("Retry-After", String(retryAfter));
        return jsonRpcError(c, peekId, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
          code: "rate_limited",
          retryAfterSeconds: retryAfter,
        });
      }
      throw error;
    }

    if (parseFailed) {
      return jsonRpcError(c, null, JSON_RPC_PARSE_ERROR, "Parse error", 400);
    }

    if (!isPlainObject(parsed)) {
      return jsonRpcError(c, null, JSON_RPC_INVALID_REQUEST, "Invalid Request", 400);
    }

    const hasId = Object.prototype.hasOwnProperty.call(parsed, "id");
    const rawId = parsed.id;
    if (hasId && !isValidJsonRpcId(rawId)) {
      return jsonRpcError(c, null, JSON_RPC_INVALID_REQUEST, "Invalid Request", 400);
    }
    const id: JsonRpcId | undefined = hasId ? (rawId as JsonRpcId) : undefined;

    if (
      parsed.jsonrpc !== "2.0" ||
      typeof parsed.method !== "string" ||
      parsed.method.length === 0
    ) {
      return jsonRpcError(c, id ?? null, JSON_RPC_INVALID_REQUEST, "Invalid Request", 400);
    }

    const method = parsed.method;
    const rawParams = parsed.params;
    if (rawParams !== undefined && !isPlainObject(rawParams)) {
      return jsonRpcError(c, id ?? null, JSON_RPC_INVALID_PARAMS, "Invalid params", 200);
    }
    const params = rawParams ?? {};

    // JSON-RPC notifications (no id) require no response payload.
    if (id === undefined) {
      if (method === "notifications/initialized" || method === "notifications/cancelled") {
        return c.body(null, 202);
      }
      return c.body(null, 202);
    }

    if (method === "initialize") {
      service.recordAuditEvent({
        userId: token.userId,
        tokenId: token.id,
        action: "rpc:initialize",
        outcome: "allowed",
        metadata: {
          scope: token.scope,
          effectiveWriteEnabled: token.effectiveWriteEnabled,
        },
      });
      return jsonRpcSuccess(c, id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: APP_NAME,
          version: APP_VERSION,
        },
        instructions: token.effectiveWriteEnabled
          ? "KanSet MCP server (team workspaces only; read and opt-in task write tools enabled)."
          : "KanSet MCP server (team workspaces only; read-only mode).",
      });
    }

    if (method === "ping") {
      return jsonRpcSuccess(c, id, {});
    }

    if (method === "tools/list") {
      const tools = listMcpToolsForToken(token);
      service.recordAuditEvent({
        userId: token.userId,
        tokenId: token.id,
        action: "rpc:tools/list",
        outcome: "allowed",
        metadata: {
          toolCount: tools.length,
          effectiveWriteEnabled: token.effectiveWriteEnabled,
        },
      });
      return jsonRpcSuccess(c, id, { tools });
    }

    if (method === "tools/call") {
      const toolName = params.name;
      if (typeof toolName !== "string" || toolName.trim().length === 0) {
        return jsonRpcError(c, id, JSON_RPC_INVALID_PARAMS, "Invalid params", 200, {
          code: "invalid_tool_name",
        });
      }
      const rawArgs = params.arguments;
      if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
        return jsonRpcError(c, id, JSON_RPC_INVALID_PARAMS, "Invalid params", 200, {
          code: "invalid_arguments",
        });
      }
      const toolArgs = rawArgs ?? {};

      if (!isKnownMcpTool(toolName)) {
        service.recordAuditEvent({
          userId: token.userId,
          tokenId: token.id,
          action: "rpc:tools/call",
          outcome: "error",
          errorCode: "unknown_tool",
        });
        return jsonRpcError(c, id, JSON_RPC_INVALID_PARAMS, "Unknown tool", 200, {
          code: "unknown_tool",
        });
      }

      if (isWriteMcpTool(toolName)) {
        if (!token.effectiveWriteEnabled) {
          const reason = writeDisabledReason(token);
          service.recordAuditEvent({
            userId: token.userId,
            tokenId: token.id,
            action: `tool:${toolName}`,
            outcome: "denied",
            errorCode: "write_disabled",
            metadata: { reason },
          });
          return jsonRpcError(c, id, JSON_RPC_WRITE_DISABLED, "write_disabled", 200, {
            code: "write_disabled",
            reason,
          });
        }

        try {
          service.consumeWriteRateLimit(token, `tool:${toolName}`);
        } catch (error) {
          if (error instanceof McpError && error.status === 429) {
            const retryAfter = error.retryAfterSeconds ?? 1;
            c.header("Retry-After", String(retryAfter));
            return jsonRpcError(c, id, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
              code: "rate_limited",
              retryAfterSeconds: retryAfter,
            });
          }
          throw error;
        }
      }

      const result = executeMcpTool(service, token, toolName, toolArgs);
      return jsonRpcSuccess(c, id, result as unknown as Record<string, unknown>);
    }

    return jsonRpcError(c, id, JSON_RPC_METHOD_NOT_FOUND, "Method not found", 200);
  });

  app.all("/api/mcp", (c) => {
    c.header("Allow", "POST");
    return c.json({ error: "method_not_allowed" }, 405);
  });
};
