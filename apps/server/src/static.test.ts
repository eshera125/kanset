import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const createWebDist = (): { root: string; dist: string } => {
  const root = makeTempDir("kanset-static-");
  const dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(dist, "icons"), { recursive: true });
  writeFileSync(join(root, "secret.txt"), "outside-secret");
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>KanSet Shell</title>");
  writeFileSync(join(dist, "sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(join(dist, "manifest.webmanifest"), '{"name":"KanSet"}');
  writeFileSync(join(dist, "favicon.svg"), "<svg></svg>");
  writeFileSync(join(dist, "favicon.ico"), Buffer.from([0, 0, 1, 0]));
  writeFileSync(join(dist, "data.json"), '{"ok":true}');
  writeFileSync(join(dist, "font.woff2"), Buffer.from([0x77, 0x4f]));
  writeFileSync(join(dist, "assets", "app-abc.js"), "console.log('app');");
  writeFileSync(join(dist, "assets", "app-abc.css"), "body{}");
  writeFileSync(join(dist, "assets", "app-abc.js.map"), "{}");
  writeFileSync(join(dist, "icons", "icon-192.png"), Buffer.from([0x89, 0x50]));
  return { root, dist };
};

describe("static web asset serving", () => {
  it("serves index.html and assets with cache and security headers", async () => {
    const { dist } = createWebDist();
    const app = createApp({ webDistDir: dist });

    const root = await app.request("/");
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(root.headers.get("cache-control")).toBe("no-cache");
    expect(root.headers.get("x-content-type-options")).toBe("nosniff");
    expect(root.headers.get("referrer-policy")).toBe("same-origin");
    expect(await root.text()).toContain("KanSet Shell");

    const asset = await app.request("/assets/app-abc.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await asset.text()).toBe("console.log('app');");

    const head = await app.request("/assets/app-abc.js", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("19");
    expect(head.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await head.text()).toBe("");
  });

  it("sets no-cache for service worker, manifest and index.html", async () => {
    const { dist } = createWebDist();
    const app = createApp({ webDistDir: dist });

    for (const path of ["/index.html", "/sw.js", "/manifest.webmanifest"]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe(
        path === "/index.html" ? "same-origin" : "no-referrer",
      );
    }
  });

  it("serves the required MIME types", async () => {
    const { dist } = createWebDist();
    const app = createApp({ webDistDir: dist });
    const cases: Array<[string, string]> = [
      ["/index.html", "text/html; charset=utf-8"],
      ["/assets/app-abc.js", "text/javascript; charset=utf-8"],
      ["/assets/app-abc.css", "text/css; charset=utf-8"],
      ["/assets/app-abc.js.map", "application/json; charset=utf-8"],
      ["/favicon.svg", "image/svg+xml"],
      ["/icons/icon-192.png", "image/png"],
      ["/manifest.webmanifest", "application/manifest+json"],
      ["/data.json", "application/json; charset=utf-8"],
      ["/favicon.ico", "image/x-icon"],
      ["/font.woff2", "font/woff2"],
    ];
    for (const [path, expectedType] of cases) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(expectedType);
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("falls back to index.html for non-file routes but not missing files", async () => {
    const { dist } = createWebDist();
    const app = createApp({ webDistDir: dist });

    const route = await app.request("/projects/abc?tab=board");
    expect(route.status).toBe(200);
    expect(route.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(route.headers.get("cache-control")).toBe("no-cache");
    expect(route.headers.get("referrer-policy")).toBe("same-origin");
    expect(await route.text()).toContain("KanSet Shell");

    const missingAsset = await app.request("/assets/missing.js");
    expect(missingAsset.status).toBe(404);
    expect(await missingAsset.text()).not.toContain("KanSet Shell");

    const missingFile = await app.request("/missing.png");
    expect(missingFile.status).toBe(404);
    expect(await missingFile.text()).not.toContain("KanSet Shell");
  });

  it("never serves index.html for /api/* or /sync", async () => {
    const { dist } = createWebDist();
    const app = createApp({ webDistDir: dist });

    const unknownApi = await app.request("/api/unknown/route");
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get("content-type")).toContain("application/json");
    expect(await unknownApi.json()).toEqual({ error: "not_found" });

    const sync = await app.request("/sync");
    expect(sync.status).not.toBe(200);
    expect(await sync.text()).not.toContain("KanSet Shell");
  });

  it("blocks traversal, encoded traversal, null bytes and symlink escapes", async () => {
    const { root, dist } = createWebDist();
    const app = createApp({ webDistDir: dist });

    for (const path of [
      "/%2e%2e%2fsecret.txt",
      "/..%2fsecret.txt",
      "/foo/%2e%2e%2f%2e%2e%2fsecret.txt",
      "/%252e%252e%252fsecret.txt",
      "/index.html%00",
      "/%2e%2e%5csecret.txt",
    ]) {
      const response = await app.request(path);
      expect([400, 404]).toContain(response.status);
      expect(await response.text()).not.toContain("outside-secret");
    }

    const normalizedTraversal = await app.request("/%2e%2e/%2e%2e/secret.txt");
    expect(await normalizedTraversal.text()).not.toContain("outside-secret");

    const outsideDir = join(root, "outside");
    mkdirSync(outsideDir);
    writeFileSync(join(outsideDir, "secret.txt"), "symlink-secret");
    symlinkSync(outsideDir, join(dist, "escaped"));
    symlinkSync(join(root, "secret.txt"), join(dist, "leak.txt"));

    const escapedDir = await app.request("/escaped/secret.txt");
    expect(escapedDir.status).toBe(404);
    expect(await escapedDir.text()).not.toContain("symlink-secret");

    const escapedFile = await app.request("/leak.txt");
    expect(escapedFile.status).toBe(404);
    expect(await escapedFile.text()).not.toContain("outside-secret");
  });

  it("keeps the legacy root response when webDistDir is unset or has no index", async () => {
    const defaultApp = createApp();
    const root = await defaultApp.request("/");
    expect(root.status).toBe(200);
    expect(await root.text()).toBe("KanSet server — pre-alpha");

    const emptyDist = join(makeTempDir("kanset-static-empty-"), "dist");
    mkdirSync(emptyDist, { recursive: true });
    const appWithoutIndex = createApp({ webDistDir: emptyDist });
    const fallbackRoot = await appWithoutIndex.request("/");
    expect(fallbackRoot.status).toBe(200);
    expect(await fallbackRoot.text()).toBe("KanSet server — pre-alpha");
  });
});
