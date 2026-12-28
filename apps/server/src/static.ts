import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const NO_CACHE_CONTROL = "no-cache";
const DEFAULT_CACHE_CONTROL = "public, max-age=3600";

export const getStaticContentType = (filePath: string): string =>
  CONTENT_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";

const cacheControlFor = (relativePath: string): string => {
  if (
    relativePath === "index.html" ||
    relativePath === "sw.js" ||
    relativePath === "manifest.webmanifest"
  ) {
    return NO_CACHE_CONTROL;
  }
  if (relativePath.startsWith("assets/")) {
    return IMMUTABLE_CACHE_CONTROL;
  }
  return DEFAULT_CACHE_CONTROL;
};

const isInsideRoot = (rootReal: string, candidateReal: string): boolean =>
  candidateReal === rootReal || candidateReal.startsWith(`${rootReal}${sep}`);

const notFoundResponse = (c: Context): Response =>
  c.body("Not Found", 404, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });

const badRequestResponse = (c: Context): Response =>
  c.body("Bad Request", 400, {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });

const isMissingPathError = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

const decodeRequestSegments = (rawPathname: string): string[] | null => {
  if (rawPathname.includes("\0") || rawPathname.includes("\\")) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(decoded) ||
    /%(?:2e|2f|5c|00)/i.test(decoded)
  ) {
    return null;
  }
  const segments = decoded.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return null;
  }
  return segments;
};

const serveFile = (
  c: Context,
  method: string,
  filePath: string,
  relativePath: string,
): Response => {
  const bytes = readFileSync(filePath);
  const headers: Record<string, string> = {
    "Content-Type": getStaticContentType(filePath),
    "Content-Length": String(bytes.byteLength),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": cacheControlFor(relativePath),
  };
  if (method === "HEAD") {
    return c.body(null, 200, headers);
  }
  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return c.body(body, 200, headers);
};

export const hasStaticWebAssets = (distDir: string): boolean => {
  try {
    const rootReal = realpathSync(resolve(distDir));
    const indexReal = realpathSync(resolve(rootReal, "index.html"));
    if (!isInsideRoot(rootReal, indexReal)) {
      return false;
    }
    return statSync(indexReal).isFile();
  } catch {
    return false;
  }
};

export const createStaticAssetHandler = (distDir: string): ((c: Context) => Response) => {
  const rootDir = resolve(distDir);

  const serveIndex = (c: Context, method: string, rootReal: string): Response => {
    try {
      const indexReal = realpathSync(resolve(rootReal, "index.html"));
      if (!isInsideRoot(rootReal, indexReal)) {
        return notFoundResponse(c);
      }
      if (!statSync(indexReal).isFile()) {
        return notFoundResponse(c);
      }
      return serveFile(c, method, indexReal, "index.html");
    } catch {
      return notFoundResponse(c);
    }
  };

  return (c: Context): Response => {
    const method = c.req.method.toUpperCase();
    const pathname = new URL(c.req.url).pathname;

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return c.json({ error: "not_found" }, 404);
    }
    if (pathname === "/sync" || pathname.startsWith("/sync/")) {
      return notFoundResponse(c);
    }

    const segments = decodeRequestSegments(pathname);
    if (segments === null) {
      return badRequestResponse(c);
    }

    let rootReal: string;
    try {
      rootReal = realpathSync(rootDir);
    } catch {
      return notFoundResponse(c);
    }

    const candidate = resolve(rootReal, ...segments);
    if (!isInsideRoot(rootReal, candidate)) {
      return badRequestResponse(c);
    }

    const isFileRequest =
      segments.length > 0 &&
      (segments[0] === "assets" || (segments[segments.length - 1]?.includes(".") ?? false));

    let candidateReal: string;
    try {
      candidateReal = realpathSync(candidate);
    } catch (error) {
      if (isMissingPathError(error)) {
        return isFileRequest ? notFoundResponse(c) : serveIndex(c, method, rootReal);
      }
      return notFoundResponse(c);
    }

    if (!isInsideRoot(rootReal, candidateReal)) {
      return notFoundResponse(c);
    }

    let isFile = false;
    let isDirectory = false;
    try {
      const stats = statSync(candidateReal);
      isFile = stats.isFile();
      isDirectory = stats.isDirectory();
    } catch {
      return notFoundResponse(c);
    }

    if (isFile) {
      if (method !== "GET" && method !== "HEAD") {
        return c.body(null, 405, { Allow: "GET, HEAD" });
      }
      return serveFile(c, method, candidateReal, segments.join("/"));
    }
    if (isDirectory) {
      return isFileRequest ? notFoundResponse(c) : serveIndex(c, method, rootReal);
    }
    return notFoundResponse(c);
  };
};

export const registerStaticAssetRoutes = (app: Hono, distDir: string): boolean => {
  if (!hasStaticWebAssets(distDir)) {
    return false;
  }
  app.on(["GET", "HEAD"], "/*", createStaticAssetHandler(distDir));
  return true;
};
