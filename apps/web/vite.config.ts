import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

export const PUBLIC_ASSETS = [
  "/favicon-white.svg",
  "/manifest.webmanifest",
  "/icons/cat-white-192.png",
  "/icons/cat-white-512.png",
  "/icons/cat-white-maskable-512.png",
];

export interface PrecacheHashEntry {
  readonly key: string;
  readonly content: string | Uint8Array;
}

export const computePrecacheVersion = (
  urls: readonly string[],
  bundleEntries: readonly PrecacheHashEntry[],
  publicEntries: readonly PrecacheHashEntry[],
): string => {
  const hasher = createHash("sha256");
  hasher.update(JSON.stringify(urls));
  const hashEntry = (namespace: string, entry: PrecacheHashEntry): void => {
    const bytes =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf8")
        : Buffer.from(entry.content);
    hasher.update(`${namespace}:${entry.key}:${bytes.byteLength}:`);
    hasher.update(bytes);
  };
  const sortedBundle = [...bundleEntries].sort((left, right) => left.key.localeCompare(right.key));
  for (const entry of sortedBundle) {
    hashEntry("bundle", entry);
  }
  const sortedPublic = [...publicEntries].sort((left, right) => left.key.localeCompare(right.key));
  for (const entry of sortedPublic) {
    hashEntry("public", entry);
  }
  return hasher.digest("hex").slice(0, 12);
};

export const readPublicAssetEntries = (
  publicDir: string,
  assets: readonly string[] = PUBLIC_ASSETS,
): PrecacheHashEntry[] => {
  if (!publicDir) {
    throw new Error("PUBLIC_ASSETS cannot be hashed because Vite publicDir is disabled.");
  }
  return assets.map((assetUrl) => ({
    key: assetUrl,
    content: readFileSync(resolve(publicDir, assetUrl.replace(/^\/+/, ""))),
  }));
};

export const PRECACHE_PREFIX = "kanset-precache-";

export const buildServiceWorkerSource = (precache: readonly string[], version: string): string => {
  return `const CACHE_PREFIX = "${PRECACHE_PREFIX}";
const CACHE_NAME = "${PRECACHE_PREFIX}${version}";
const PRECACHE_URLS = ${JSON.stringify(precache, null, 2)};
const OFFLINE_FALLBACK = "/index.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)));
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (data === "SKIP_WAITING" || (data && data.type === "SKIP_WAITING")) {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return;
  }
  if (url.pathname === "/sync" || url.pathname.startsWith("/sync/")) {
    return;
  }
  if (request.headers.has("range")) {
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .catch(() =>
          caches
            .open(CACHE_NAME)
            .then((cache) =>
              cache.match(OFFLINE_FALLBACK).then((cached) => cached || cache.match("/")),
            )
            .then((response) => response || Response.error()),
        )
        .then((response) => response || Response.error()),
    );
    return;
  }
  event.respondWith(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.match(request))
      .then((cached) => {
        if (cached) {
          return cached;
        }
        return fetch(request);
      }),
  );
});
`;
};

const serviceWorkerPlugin = (): Plugin => {
  let publicDir = resolve(process.cwd(), "public");
  return {
    name: "kanset-service-worker",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    generateBundle(_options, bundle) {
      const precache = new Set<string>(["/", "/index.html", ...PUBLIC_ASSETS]);
      const bundleEntries: PrecacheHashEntry[] = [];
      for (const output of Object.values(bundle)) {
        if (output.fileName.endsWith(".map")) {
          continue;
        }
        precache.add(`/${output.fileName}`);
        bundleEntries.push({
          key: output.fileName,
          content: output.type === "chunk" ? output.code : output.source,
        });
      }
      const urls = [...precache].sort();
      const publicEntries = readPublicAssetEntries(publicDir, PUBLIC_ASSETS);
      const version = computePrecacheVersion(urls, bundleEntries, publicEntries);
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: buildServiceWorkerSource(urls, version),
      });
    },
  };
};

export default defineConfig({
  plugins: [react(), serviceWorkerPlugin()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: false,
      },
      "/sync": {
        target: "ws://localhost:3000",
        ws: true,
      },
    },
  },
});
