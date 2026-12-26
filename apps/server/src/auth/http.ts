import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { UserDto } from "@kanset/shared";
import { HttpError } from "../errors";
import { AuthError, SESSION_TTL_MS, type AuthService } from "./service";

export const SESSION_COOKIE_NAME = "kanset_session";

export const parseJsonBody = async (c: Context): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await c.req.json();
    if (body !== null && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // fall through to error
  }
  throw new AuthError("invalid_input", 400);
};

const extractBearerToken = (header: string | undefined): string | null => {
  if (!header) {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
};

export const extractSessionToken = (c: Context): string | null =>
  getCookie(c, SESSION_COOKIE_NAME) || extractBearerToken(c.req.header("authorization"));

export const setSessionCookie = (c: Context, token: string, secure: boolean): void => {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    secure,
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
};

export const clearSessionCookie = (c: Context, secure: boolean): void => {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: "/", secure, sameSite: "Lax", httpOnly: true });
};

export interface AuthRequestContext {
  readonly auth: AuthService;
  readonly user: UserDto;
  readonly token: string | null;
}

export const requireUser = (c: Context, service: AuthService | null): AuthRequestContext => {
  if (!service) {
    throw new AuthError("service_unavailable", 503);
  }
  const token = extractSessionToken(c);
  const user = service.getUserBySessionToken(token);
  if (!user) {
    throw new AuthError("unauthorized", 401);
  }
  return { auth: service, user, token };
};

export const handleApiError = (c: Context, error: unknown) => {
  if (error instanceof HttpError) {
    return c.json({ error: error.code }, error.status as 400);
  }
  return c.json({ error: "internal_error" }, 500);
};
