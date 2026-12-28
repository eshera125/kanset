import { describe, expect, it } from "vitest";
import { createApp } from "./app";

describe("GET /api/health", () => {
  it("returns the expected health response without opening a port", async () => {
    const app = createApp();
    const response = await app.request("/api/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      name: "KanSet",
      version: "0.0.0",
      status: "ok",
    });
  });
});

describe("REST origin protection", () => {
  it("rejects cross-origin and malformed cookie requests before route handling", async () => {
    const app = createApp();
    for (const origin of ["https://evil.example", "null", "http://localhost/path"]) {
      const response = await app.request("/api/auth/logout", {
        method: "POST",
        headers: { origin, cookie: "kanset_session=example" },
      });
      expect(response.status).toBe(403);
    }
    const missingOrigin = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site", cookie: "kanset_session=example" },
    });
    expect(missingOrigin.status).toBe(403);
    const sibling = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { "sec-fetch-site": "same-site", cookie: "kanset_session=example" },
    });
    expect(sibling.status).toBe(403);
    const wrongPort = await app.request("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: { origin: "http://localhost:3001", cookie: "kanset_session=example" },
    });
    expect(wrongPort.status).toBe(403);
    expect(wrongPort.headers.get("x-content-type-options")).toBe("nosniff");
    expect(wrongPort.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("allows same-host proxy requests and originless clients, but not a Bearer bypass with cookies", async () => {
    const app = createApp();
    const sameHost = await app.request("http://internal/api/auth/logout", {
      method: "POST",
      headers: { host: "app.example", origin: "https://app.example" },
    });
    expect(sameHost.status).toBe(503);
    const originless = await app.request("/api/auth/logout", { method: "POST" });
    expect(originless.status).toBe(503);
    const mixed = await app.request("/api/auth/logout", {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        cookie: "kanset_session=example",
        authorization: "Bearer example",
      },
    });
    expect(mixed.status).toBe(403);
    const bearer = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { origin: "https://evil.example", authorization: "Bearer example" },
    });
    expect(bearer.status).toBe(503);
    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { origin: "https://evil.example", authorization: "Bearer example" },
    });
    expect(login.status).toBe(403);
    const register = await app.request("/api/auth/register", {
      method: "POST",
      headers: { origin: "https://evil.example", authorization: "Bearer example" },
    });
    expect(register.status).toBe(403);
  });

  it("sets security headers on API responses", async () => {
    const response = await createApp().request("/api/health");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
