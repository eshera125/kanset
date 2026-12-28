/// <reference types="node" />
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  default as viteConfig,
  buildServiceWorkerSource,
  computePrecacheVersion,
  PRECACHE_PREFIX,
  PUBLIC_ASSETS,
  readPublicAssetEntries,
} from "../../vite.config";

const tempDirs: string[] = [];

describe("development API proxy", () => {
  it("preserves the browser Host for the REST Origin guard", () => {
    expect(viteConfig.server?.proxy?.["/api"]).toEqual({
      target: "http://localhost:3000",
      changeOrigin: false,
    });
  });
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("precache version hashing", () => {
  it("is deterministic regardless of entry order", () => {
    const urls = ["/", "/assets/app.js", "/icons/icon-192.png", "/manifest.webmanifest"];
    const first = computePrecacheVersion(
      urls,
      [
        { key: "assets/b.css", content: "body{}" },
        { key: "assets/a.js", content: "console.log(1)" },
      ],
      [
        { key: "/manifest.webmanifest", content: '{"name":"KanSet"}' },
        { key: "/icons/icon-192.png", content: new Uint8Array([1, 2, 3]) },
      ],
    );
    const second = computePrecacheVersion(
      urls,
      [
        { key: "assets/a.js", content: "console.log(1)" },
        { key: "assets/b.css", content: "body{}" },
      ],
      [
        { key: "/icons/icon-192.png", content: new Uint8Array([1, 2, 3]) },
        { key: "/manifest.webmanifest", content: '{"name":"KanSet"}' },
      ],
    );
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{12}$/);
  });

  it("changes hash when public asset contents change without renaming", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "kanset-precache-"));
    tempDirs.push(tempDir);
    const manifestPath = join(tempDir, "manifest.webmanifest");
    const iconPath = join(tempDir, "icon.png");
    const assets = ["/manifest.webmanifest", "/icon.png"];
    const urls = ["/", "/index.html", ...assets];
    const bundle = [{ key: "assets/app.js", content: "console.log(1)" }];

    writeFileSync(manifestPath, '{"name":"KanSet v1"}');
    writeFileSync(iconPath, Buffer.from([137, 80, 78, 71, 1]));
    const v1 = computePrecacheVersion(urls, bundle, readPublicAssetEntries(tempDir, assets));

    writeFileSync(manifestPath, '{"name":"KanSet v2"}');
    const v2 = computePrecacheVersion(urls, bundle, readPublicAssetEntries(tempDir, assets));
    expect(v2).not.toBe(v1);

    writeFileSync(iconPath, Buffer.from([137, 80, 78, 71, 2]));
    const v3 = computePrecacheVersion(urls, bundle, readPublicAssetEntries(tempDir, assets));
    expect(v3).not.toBe(v2);
  });

  it("changes hash when bundle output changes", () => {
    const urls = ["/", "/assets/app.js"];
    const publicEntries = [{ key: "/manifest.webmanifest", content: '{"name":"KanSet"}' }];
    const v1 = computePrecacheVersion(
      urls,
      [{ key: "assets/app.js", content: "v1" }],
      publicEntries,
    );
    const v2 = computePrecacheVersion(
      urls,
      [{ key: "assets/app.js", content: "v2" }],
      publicEntries,
    );
    expect(v2).not.toBe(v1);
  });

  it("reads all configured PUBLIC_ASSETS and rejects disabled publicDir", () => {
    const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
    const entries = readPublicAssetEntries(publicDir, PUBLIC_ASSETS);
    expect(entries.map((entry) => entry.key)).toEqual(PUBLIC_ASSETS);
    for (const entry of entries) {
      expect(entry.content.length).toBeGreaterThan(0);
    }
    expect(() => readPublicAssetEntries("", PUBLIC_ASSETS)).toThrow(/publicDir/);
  });

  it("waits for SKIP_WAITING message instead of skipping waiting during install", () => {
    const source = buildServiceWorkerSource(["/", "/index.html"], "abc123def456");
    const installStart = source.indexOf('self.addEventListener("install"');
    const messageStart = source.indexOf('self.addEventListener("message"');
    const activateStart = source.indexOf('self.addEventListener("activate"');
    expect(installStart).toBeGreaterThan(-1);
    expect(messageStart).toBeGreaterThan(installStart);
    expect(activateStart).toBeGreaterThan(messageStart);
    const installBlock = source.slice(installStart, messageStart);
    expect(installBlock).not.toContain("skipWaiting");
    expect(installBlock).toContain("cache.addAll(PRECACHE_URLS)");
    const messageBlock = source.slice(messageStart, activateStart);
    expect(messageBlock).toContain("SKIP_WAITING");
    expect(messageBlock).toContain("self.skipWaiting()");
    expect(source.split("self.skipWaiting()")).toHaveLength(2);
    expect(source).toContain("self.clients.claim()");
    expect(source).toContain('url.pathname.startsWith("/api/")');
    expect(source).toContain('url.pathname.startsWith("/sync/")');
    expect(source).toContain("cache.match(OFFLINE_FALLBACK)");
  });

  it("scopes SW cache cleanup to PRECACHE_PREFIX and lookups to current CACHE_NAME", () => {
    const source = buildServiceWorkerSource(["/", "/index.html"], "abc123def456");
    expect(source).toContain(`const CACHE_PREFIX = "${PRECACHE_PREFIX}";`);
    expect(source).toContain(`const CACHE_NAME = "${PRECACHE_PREFIX}abc123def456";`);
    expect(source).toContain("key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME");
    expect(source).not.toContain('key.startsWith("kanset-")');
    expect(source).not.toContain("caches.match(");
    expect(source.match(/caches\s*\.open\(CACHE_NAME\)/g)).toHaveLength(3);
    expect(source).toContain("cache.match(OFFLINE_FALLBACK)");
    expect(source).toContain('cache.match("/")');
    expect(source).toContain("cache.match(request)");
  });
});
