import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import {
  APP_NAME,
  APP_VERSION,
  MCP_BATCH_MAX_SIZE,
  MCP_BODY_MAX_BYTES,
  MCP_PROTOCOL_VERSION,
  type McpAuditListResponse,
  type McpSettingsResponse,
  type McpTokenListResponse,
  type RevokeMcpTokenResponse,
} from "@kanset/shared";
import { handleApiError, parseJsonBody, SESSION_COOKIE_NAME } from "../auth/http";
import type { AuthService } from "../auth/service";
import {
  mapJsonRpcMethodToAuditAction,
  McpError,
  writeDisabledReasonForToken,
  type AuthenticatedMcpToken,
  type McpService,
} from "./service";
import { executeMcpTool, isKnownMcpTool, isWriteMcpTool, listMcpToolsForToken } from "./tools";

export interface McpRoutesOptions {
  readonly authService: AuthService | null;
  readonly mcpService: McpService | null;
}

type McpRequestId = string | number;
type JsonRpcErrorResponseId = McpRequestId | null;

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

// Management routes strictly require browser session cookies and never accept Bearer tokens.
const requireCookieUser = (c: Context, authService: AuthService | null) => {
  if (!authService) {
    throw new McpError("service_unavailable", 503);
  }
  const sessionToken = getCookie(c, SESSION_COOKIE_NAME);
  if (!sessionToken) {
    throw new McpError("unauthorized", 401);
  }
  const user = authService.getUserBySessionToken(sessionToken);
  if (!user) {
    throw new McpError("unauthorized", 401);
  }
  return { user };
};

const extractBearerOnly = (header: string | undefined): string | null => {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

// MCP 2025-03-26 RequestId = string | number (integer), never null or fractional.
const isValidMcpRequestId = (value: unknown): value is McpRequestId =>
  typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value));

const isOriginAllowed = (c: Context, allowedOrigins: readonly string[]): boolean => {
  const originHeader = c.req.header("origin");
  if (originHeader === undefined) {
    return true;
  }
  const trimmed = originHeader.trim();
  if (trimmed.length === 0) {
    return false;
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmed);
  } catch {
    return false;
  }
  if (
    (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") ||
    parsedOrigin.hostname.length === 0 ||
    parsedOrigin.username.length > 0 ||
    parsedOrigin.password.length > 0 ||
    parsedOrigin.pathname !== "/" ||
    parsedOrigin.search.length > 0 ||
    parsedOrigin.hash.length > 0 ||
    parsedOrigin.origin !== trimmed
  ) {
    return false;
  }
  if (allowedOrigins.includes(parsedOrigin.origin)) {
    return true;
  }
  try {
    const requestOrigin = new URL(c.req.url).origin;
    return parsedOrigin.origin === requestOrigin;
  } catch {
    return false;
  }
};

const makeJsonRpcSuccessObj = (
  id: McpRequestId,
  result: Record<string, unknown>,
): Record<string, unknown> => ({
  jsonrpc: "2.0",
  id,
  result,
});

const makeJsonRpcErrorObj = (
  id: JsonRpcErrorResponseId,
  code: number,
  message: string,
  data?: Record<string, unknown>,
): Record<string, unknown> => ({
  jsonrpc: "2.0",
  id,
  error: {
    code,
    message,
    ...(data !== undefined ? { data } : {}),
  },
});

const jsonRpcError = (
  c: Context,
  id: JsonRpcErrorResponseId,
  code: number,
  message: string,
  status: 200 | 400 | 429 = 200,
  data?: Record<string, unknown>,
) => c.json(makeJsonRpcErrorObj(id, code, message, data), status);

type BodyReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: "too_large" | "timeout" };

const readBodyStreamWithLimitAndTimeout = async (
  c: Context,
  maxBytes: number,
  timeoutMs: number,
): Promise<BodyReadResult> => {
  const contentLength = c.req.header("content-length");
  if (contentLength !== undefined) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      return { ok: false, reason: "too_large" };
    }
  }

  const body = c.req.raw.body;
  if (!body) {
    return { ok: true, text: "" };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const deadline = Date.now() + timeoutMs;

  try {
    for (;;) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "timeout" };
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const readResult = await Promise.race([
        reader.read().then((chunk) => ({ timedOut: false as const, chunk })),
        new Promise<{ timedOut: true }>((resolve) => {
          timer = setTimeout(() => resolve({ timedOut: true }), remainingMs);
        }),
      ]);
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (readResult.timedOut) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "timeout" };
      }
      const { done, value } = readResult.chunk;
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "too_large" };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
};

const isValidInitializeParams = (params: Record<string, unknown>): boolean => {
  if (typeof params.protocolVersion !== "string" || params.protocolVersion.trim().length === 0) {
    return false;
  }
  if (!isPlainObject(params.capabilities)) {
    return false;
  }
  if (!isPlainObject(params.clientInfo)) {
    return false;
  }
  const clientName = params.clientInfo.name;
  const clientVersion = params.clientInfo.version;
  if (
    typeof clientName !== "string" ||
    clientName.trim().length === 0 ||
    typeof clientVersion !== "string" ||
    clientVersion.trim().length === 0
  ) {
    return false;
  }
  return true;
};

interface ProcessMessageOutcome {
  readonly response: Record<string, unknown> | null;
  readonly httpStatus: 200 | 202 | 400 | 429;
  readonly retryAfterSeconds?: number;
}

const processJsonRpcMessage = (
  service: McpService,
  token: AuthenticatedMcpToken,
  rawMessage: unknown,
  options: { readonly inBatch: boolean },
): ProcessMessageOutcome => {
  if (!isPlainObject(rawMessage)) {
    return {
      response: makeJsonRpcErrorObj(null, JSON_RPC_INVALID_REQUEST, "Invalid Request"),
      httpStatus: 400,
    };
  }

  const hasId = Object.prototype.hasOwnProperty.call(rawMessage, "id");
  const rawId = rawMessage.id;
  if (hasId && !isValidMcpRequestId(rawId)) {
    return {
      response: makeJsonRpcErrorObj(null, JSON_RPC_INVALID_REQUEST, "Invalid Request"),
      httpStatus: 400,
    };
  }
  const id: McpRequestId | undefined = hasId ? (rawId as McpRequestId) : undefined;

  if (
    rawMessage.jsonrpc !== "2.0" ||
    typeof rawMessage.method !== "string" ||
    rawMessage.method.length === 0
  ) {
    return {
      response: makeJsonRpcErrorObj(id ?? null, JSON_RPC_INVALID_REQUEST, "Invalid Request"),
      httpStatus: 400,
    };
  }

  // Per JSON-RPC 2.0 / MCP 2025-03-26, notifications (no id) NEVER receive a response body,
  // even when params are invalid or method is unknown.
  if (id === undefined) {
    return { response: null, httpStatus: 202 };
  }

  const method = rawMessage.method;
  const rawParams = rawMessage.params;
  if (rawParams !== undefined && !isPlainObject(rawParams)) {
    return {
      response: makeJsonRpcErrorObj(id, JSON_RPC_INVALID_PARAMS, "Invalid params"),
      httpStatus: 200,
    };
  }
  const params = rawParams ?? {};

  if (method === "initialize") {
    if (options.inBatch) {
      return {
        response: makeJsonRpcErrorObj(id, JSON_RPC_INVALID_REQUEST, "Invalid Request", {
          code: "initialize_not_allowed_in_batch",
        }),
        httpStatus: 400,
      };
    }
    if (!isValidInitializeParams(params)) {
      return {
        response: makeJsonRpcErrorObj(id, JSON_RPC_INVALID_PARAMS, "Invalid params", {
          code: "invalid_initialize_params",
        }),
        httpStatus: 200,
      };
    }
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
    return {
      response: makeJsonRpcSuccessObj(id, {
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
      }),
      httpStatus: 200,
    };
  }

  if (method === "ping") {
    return { response: makeJsonRpcSuccessObj(id, {}), httpStatus: 200 };
  }

  if (method === "tools/list") {
    const freshToken = service.reverifyTokenById(token.id);
    const tools = listMcpToolsForToken(freshToken);
    service.recordAuditEvent({
      userId: freshToken.userId,
      tokenId: freshToken.id,
      action: "rpc:tools/list",
      outcome: "allowed",
      metadata: {
        toolCount: tools.length,
        effectiveWriteEnabled: freshToken.effectiveWriteEnabled,
      },
    });
    return { response: makeJsonRpcSuccessObj(id, { tools }), httpStatus: 200 };
  }

  if (method === "tools/call") {
    const toolName = params.name;
    if (typeof toolName !== "string" || toolName.trim().length === 0) {
      return {
        response: makeJsonRpcErrorObj(id, JSON_RPC_INVALID_PARAMS, "Invalid params", {
          code: "invalid_tool_name",
        }),
        httpStatus: 200,
      };
    }
    const rawArgs = params.arguments;
    if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
      return {
        response: makeJsonRpcErrorObj(id, JSON_RPC_INVALID_PARAMS, "Invalid params", {
          code: "invalid_arguments",
        }),
        httpStatus: 200,
      };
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
      return {
        response: makeJsonRpcErrorObj(id, JSON_RPC_INVALID_PARAMS, "Unknown tool", {
          code: "unknown_tool",
        }),
        httpStatus: 200,
      };
    }

    const freshToken = service.reverifyTokenById(token.id);

    if (isWriteMcpTool(toolName)) {
      if (!freshToken.effectiveWriteEnabled) {
        const reason = writeDisabledReasonForToken(freshToken);
        service.recordAuditEvent({
          userId: freshToken.userId,
          tokenId: freshToken.id,
          action: `tool:${toolName}`,
          outcome: "denied",
          errorCode: "write_disabled",
          metadata: { reason },
        });
        return {
          response: makeJsonRpcErrorObj(id, JSON_RPC_WRITE_DISABLED, "write_disabled", {
            code: "write_disabled",
            reason,
          }),
          httpStatus: 200,
        };
      }

      try {
        service.consumeWriteRateLimit(freshToken, `tool:${toolName}`);
      } catch (error) {
        if (error instanceof McpError && error.status === 429) {
          const retryAfter = error.retryAfterSeconds ?? 1;
          return {
            response: makeJsonRpcErrorObj(id, JSON_RPC_RATE_LIMITED, "rate_limited", {
              code: "rate_limited",
              retryAfterSeconds: retryAfter,
            }),
            httpStatus: 429,
            retryAfterSeconds: retryAfter,
          };
        }
        throw error;
      }
    }

    try {
      const result = executeMcpTool(service, freshToken, toolName, toolArgs);
      return {
        response: makeJsonRpcSuccessObj(id, result as unknown as Record<string, unknown>),
        httpStatus: 200,
      };
    } catch (error) {
      if (error instanceof McpError && error.code === "write_disabled") {
        const reason = error.reason ?? writeDisabledReasonForToken(freshToken);
        service.recordAuditEvent({
          userId: freshToken.userId,
          tokenId: freshToken.id,
          action: `tool:${toolName}`,
          outcome: "denied",
          errorCode: "write_disabled",
          metadata: { reason },
        });
        return {
          response: makeJsonRpcErrorObj(id, JSON_RPC_WRITE_DISABLED, "write_disabled", {
            code: "write_disabled",
            reason,
          }),
          httpStatus: 200,
        };
      }
      throw error;
    }
  }

  return {
    response: makeJsonRpcErrorObj(id, JSON_RPC_METHOD_NOT_FOUND, "Method not found"),
    httpStatus: 200,
  };
};

export const registerMcpRoutes = (
  app: Hono,
  { authService, mcpService }: McpRoutesOptions,
): void => {
  app.get("/api/mcp/settings", (c) => {
    try {
      const { user } = requireCookieUser(c, authService);
      const service = requireService(mcpService);
      const body: McpSettingsResponse = {
        settings: service.getSettings(user.id),
      };
      c.header("Cache-Control", "no-store");
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/mcp/settings", async (c) => {
    try {
      const { user } = requireCookieUser(c, authService);
      const service = requireService(mcpService);
      const payload = await parseJsonBody(c);
      const body: McpSettingsResponse = {
        settings: service.updateSettings(user.id, payload),
      };
      c.header("Cache-Control", "no-store");
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/mcp/tokens", (c) => {
    try {
      const { user } = requireCookieUser(c, authService);
      const service = requireService(mcpService);
      const body: McpTokenListResponse = {
        tokens: service.listTokens(user.id),
      };
      c.header("Cache-Control", "no-store");
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/mcp/tokens", async (c) => {
    try {
      const { user } = requireCookieUser(c, authService);
      const service = requireService(mcpService);
      const payload = await parseJsonBody(c);
      const created = service.createToken(user.id, payload);
      c.header("Cache-Control", "no-store");
      return c.json(created, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/mcp/tokens/:id", (c) => {
    try {
      const { user } = requireCookieUser(c, authService);
      const service = requireService(mcpService);
      const tokenId = c.req.param("id");
      const body: RevokeMcpTokenResponse = {
        token: service.revokeToken(user.id, tokenId),
      };
      c.header("Cache-Control", "no-store");
      return c.json(body);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/mcp/audit", (c) => {
    try {
      const { user } = requireCookieUser(c, authService);
      const service = requireService(mcpService);
      const body: McpAuditListResponse = service.listAuditEvents(user.id, {
        tokenId: c.req.query("tokenId"),
        outcome: c.req.query("outcome"),
        limit: c.req.query("limit"),
        offset: c.req.query("offset"),
      });
      c.header("Cache-Control", "no-store");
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

    // 1. Validate Origin header before reading body or touching token state (DNS rebinding guard).
    if (!isOriginAllowed(c, service.getConfig().allowedOrigins)) {
      return c.json({ error: "origin_not_allowed" }, 403);
    }

    // 2. Verify bearer token without updating last_used_at yet.
    let initialToken: AuthenticatedMcpToken;
    try {
      initialToken = service.verifyBearerToken(extractBearerOnly(c.req.header("authorization")));
    } catch {
      c.header("WWW-Authenticate", 'Bearer realm="kanset-mcp"');
      return c.json({ error: "unauthorized" }, 401);
    }

    // 3. Reject already rate-limited tokens before streaming/parsing the body.
    const preBodyLimit = service.peekRequestRateLimit(initialToken, 1);
    if (!preBodyLimit.allowed) {
      service.recordAuditEvent({
        userId: initialToken.userId,
        tokenId: initialToken.id,
        action: "rpc:unknown",
        outcome: "rate_limited",
        errorCode: "rate_limited",
        metadata: {
          bucket: "requests",
          limit: preBodyLimit.limit,
          retryAfterSeconds: preBodyLimit.retryAfterSeconds,
        },
      });
      c.header("Retry-After", String(preBodyLimit.retryAfterSeconds));
      return jsonRpcError(c, null, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
        code: "rate_limited",
        retryAfterSeconds: preBodyLimit.retryAfterSeconds,
      });
    }

    // 4. Stream request body with hard byte cap and read timeout.
    const bodyRead = await readBodyStreamWithLimitAndTimeout(
      c,
      MCP_BODY_MAX_BYTES,
      service.getConfig().bodyReadTimeoutMs,
    );
    if (!bodyRead.ok) {
      if (bodyRead.reason === "timeout") {
        return c.json({ error: "request_timeout" }, 408);
      }
      return c.json({ error: "payload_too_large" }, 413);
    }

    // 5. Re-verify token state after async body read (catches mid-flight revoke/expiry/disable).
    let token: AuthenticatedMcpToken;
    try {
      token = service.reverifyTokenById(initialToken.id);
    } catch {
      c.header("WWW-Authenticate", 'Bearer realm="kanset-mcp"');
      return c.json({ error: "unauthorized" }, 401);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      try {
        service.consumeRequestRateLimit(token, "rpc:invalid", 1);
      } catch (error) {
        if (error instanceof McpError && error.status === 429) {
          const retryAfter = error.retryAfterSeconds ?? 1;
          c.header("Retry-After", String(retryAfter));
          return jsonRpcError(c, null, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
            code: "rate_limited",
            retryAfterSeconds: retryAfter,
          });
        }
        throw error;
      }
      return jsonRpcError(c, null, JSON_RPC_PARSE_ERROR, "Parse error", 400);
    }

    // 6. Handle JSON-RPC 2.0 batch arrays per MCP 2025-03-26.
    if (Array.isArray(parsed)) {
      if (parsed.length === 0 || parsed.length > MCP_BATCH_MAX_SIZE) {
        try {
          service.consumeRequestRateLimit(token, "rpc:batch", 1);
        } catch (error) {
          if (error instanceof McpError && error.status === 429) {
            const retryAfter = error.retryAfterSeconds ?? 1;
            c.header("Retry-After", String(retryAfter));
            return jsonRpcError(c, null, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
              code: "rate_limited",
              retryAfterSeconds: retryAfter,
            });
          }
          throw error;
        }
        return jsonRpcError(c, null, JSON_RPC_INVALID_REQUEST, "Invalid Request", 400);
      }

      if (parsed.some((item) => isPlainObject(item) && item.method === "initialize")) {
        try {
          service.consumeRequestRateLimit(token, "rpc:batch", 1);
        } catch (error) {
          if (error instanceof McpError && error.status === 429) {
            const retryAfter = error.retryAfterSeconds ?? 1;
            c.header("Retry-After", String(retryAfter));
            return jsonRpcError(c, null, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
              code: "rate_limited",
              retryAfterSeconds: retryAfter,
            });
          }
          throw error;
        }
        return jsonRpcError(c, null, JSON_RPC_INVALID_REQUEST, "Invalid Request", 400, {
          code: "initialize_not_allowed_in_batch",
        });
      }

      try {
        service.consumeRequestRateLimit(token, "rpc:batch", parsed.length);
      } catch (error) {
        if (error instanceof McpError && error.status === 429) {
          const retryAfter = error.retryAfterSeconds ?? 1;
          c.header("Retry-After", String(retryAfter));
          return jsonRpcError(c, null, JSON_RPC_RATE_LIMITED, "rate_limited", 429, {
            code: "rate_limited",
            retryAfterSeconds: retryAfter,
          });
        }
        throw error;
      }

      service.touchTokenLastUsed(token.id);
      const responses: Record<string, unknown>[] = [];
      let maxRetryAfter: number | undefined;
      for (const item of parsed) {
        let outcome: ProcessMessageOutcome;
        try {
          outcome = processJsonRpcMessage(service, token, item, { inBatch: true });
        } catch (error) {
          if (error instanceof McpError && error.code === "unauthorized") {
            c.header("WWW-Authenticate", 'Bearer realm="kanset-mcp"');
            return c.json({ error: "unauthorized" }, 401);
          }
          throw error;
        }
        if (outcome.retryAfterSeconds !== undefined) {
          maxRetryAfter = Math.max(maxRetryAfter ?? 0, outcome.retryAfterSeconds);
        }
        if (outcome.response !== null) {
          responses.push(outcome.response);
        }
      }
      if (maxRetryAfter !== undefined) {
        c.header("Retry-After", String(maxRetryAfter));
      }
      if (responses.length === 0) {
        return c.body(null, 202);
      }
      return c.json(responses, 200);
    }

    // 7. Handle single JSON-RPC 2.0 message.
    const peekId: JsonRpcErrorResponseId =
      isPlainObject(parsed) && isValidMcpRequestId(parsed.id) ? parsed.id : null;
    const peekMethod =
      isPlainObject(parsed) && typeof parsed.method === "string" && parsed.method.length > 0
        ? parsed.method
        : null;
    const rateLimitAction = mapJsonRpcMethodToAuditAction(peekMethod);

    try {
      service.consumeRequestRateLimit(token, rateLimitAction, 1);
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

    if (
      !isPlainObject(parsed) ||
      (Object.prototype.hasOwnProperty.call(parsed, "id") && !isValidMcpRequestId(parsed.id)) ||
      parsed.jsonrpc !== "2.0" ||
      typeof parsed.method !== "string" ||
      parsed.method.length === 0
    ) {
      return jsonRpcError(c, peekId, JSON_RPC_INVALID_REQUEST, "Invalid Request", 400);
    }

    // Only mark last_used_at once the request passes auth, Origin, size/timeout, rate limit, and framing.
    service.touchTokenLastUsed(token.id);

    let outcome: ProcessMessageOutcome;
    try {
      outcome = processJsonRpcMessage(service, token, parsed, { inBatch: false });
    } catch (error) {
      if (error instanceof McpError && error.code === "unauthorized") {
        c.header("WWW-Authenticate", 'Bearer realm="kanset-mcp"');
        return c.json({ error: "unauthorized" }, 401);
      }
      throw error;
    }

    if (outcome.httpStatus === 202 || outcome.response === null) {
      return c.body(null, 202);
    }
    if (outcome.retryAfterSeconds !== undefined) {
      c.header("Retry-After", String(outcome.retryAfterSeconds));
    }
    return c.json(outcome.response, outcome.httpStatus);
  });

  app.all("/api/mcp", (c) => {
    c.header("Allow", "POST");
    return c.json({ error: "method_not_allowed" }, 405);
  });
};
