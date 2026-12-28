import type { Hono } from "hono";
import { handleApiError, requireUser, type AuthService } from "../auth";
import type { EntitlementsService } from "./service";

export const registerEntitlementsRoutes = (
  app: Hono,
  authService: AuthService | null,
  entitlements: EntitlementsService | null,
  initialize: () => Promise<void>,
): void => {
  app.get("/api/entitlements", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      requireUser(c, authService);
      if (!entitlements) throw new Error("Entitlements service unavailable");
      await initialize();
      return c.json(entitlements.getSummary(), 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
