import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { APP_VERSION } from "@kanset/shared";

export const CALENDAR_FETCH_TIMEOUT_MS = 5000;
export const CALENDAR_MAX_RESPONSE_BYTES = 2_000_000;
export const CALENDAR_MAX_REDIRECTS = 5;

export type CalendarFetchErrorCode =
  | "invalid_url"
  | "blocked_host"
  | "dns_failed"
  | "too_many_redirects"
  | "upstream_error"
  | "timeout"
  | "response_too_large";

export class CalendarFetchError extends Error {
  readonly code: CalendarFetchErrorCode;

  constructor(code: CalendarFetchErrorCode) {
    super(code);
    this.name = "CalendarFetchError";
    this.code = code;
  }
}

export interface LookupAddress {
  readonly address: string;
  readonly family: number;
}

export type LookupLike = (
  hostname: string,
  options: { all: true; verbatim: boolean },
) => Promise<LookupAddress[]>;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type CalendarRequestLike = (
  options: HttpsRequestOptions,
  callback: (res: IncomingMessage) => void,
) => ClientRequest;

export interface CalendarFetchOptions {
  readonly fetchImpl?: FetchLike;
  readonly requestImpl?: CalendarRequestLike;
  readonly lookupImpl?: LookupLike;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
}

const defaultLookup: LookupLike = async (hostname, options) => {
  const result = await dnsLookup(hostname, options);
  return Array.isArray(result) ? (result as LookupAddress[]) : [];
};

const defaultRequestImpl: CalendarRequestLike = (options, callback) => {
  if (options.protocol === "https:") {
    return httpsRequest(options, callback);
  }
  return httpRequest(options, callback);
};

const parseIpv4 = (address: string): number[] | null => {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value < 0 || value > 255) {
      return null;
    }
    bytes.push(value);
  }
  return bytes;
};

const parseIpv6 = (input: string): number[] | null => {
  let address = input.trim().toLowerCase();
  if (address.startsWith("[") && address.endsWith("]")) {
    address = address.slice(1, -1);
  }
  const zoneIndex = address.indexOf("%");
  if (zoneIndex >= 0) {
    address = address.slice(0, zoneIndex);
  }
  if (address.length === 0) {
    return null;
  }
  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    if (lastColon < 0) {
      return null;
    }
    const ipv4 = parseIpv4(address.slice(lastColon + 1));
    if (!ipv4) {
      return null;
    }
    const [v4a = 0, v4b = 0, v4c = 0, v4d = 0] = ipv4;
    const high = ((v4a << 8) | v4b).toString(16);
    const low = ((v4c << 8) | v4d).toString(16);
    address = `${address.slice(0, lastColon)}:${high}:${low}`;
  }
  const doubleColonParts = address.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }
  const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
  const rightPart = doubleColonParts.length === 2 ? doubleColonParts[1] : undefined;
  const right = rightPart ? rightPart.split(":") : [];
  const total = left.length + right.length;
  if (doubleColonParts.length === 1 ? total !== 8 : total > 7) {
    return null;
  }
  const missing = 8 - total;
  const groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      return null;
    }
    const value = Number.parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
};

const isBlockedIpv4Bytes = (bytes: readonly number[]): boolean => {
  const [a = 0, b = 0, c = 0] = bytes;
  if (a === 0) {
    return true;
  }
  if (a === 10) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 0 && (c === 0 || c === 2)) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true;
  }
  if (a === 198 && b === 51 && c === 100) {
    return true;
  }
  if (a === 203 && b === 0 && c === 113) {
    return true;
  }
  if (a >= 224) {
    return true;
  }
  return false;
};

const isBlockedIpv6Bytes = (bytes: readonly number[]): boolean => {
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0] = bytes;
  const mappedPrefix = bytes.slice(0, 10).every((byte) => byte === 0);
  if (mappedPrefix && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4Bytes(bytes.slice(12));
  }
  if (bytes.every((byte) => byte === 0)) {
    return true;
  }
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) {
    return true;
  }
  if ((b0 & 0xfe) === 0xfc) {
    return true;
  }
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) {
    return true;
  }
  if (b0 === 0xff) {
    return true;
  }
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) {
    return true;
  }
  if (bytes.slice(0, 12).every((byte) => byte === 0)) {
    return isBlockedIpv4Bytes(bytes.slice(12));
  }
  if (b0 === 0x00 && b1 === 0x64 && b2 === 0xff && b3 === 0x9b) {
    if (bytes.slice(4, 12).every((byte) => byte === 0)) {
      return isBlockedIpv4Bytes(bytes.slice(12));
    }
  }
  if (b0 === 0x20 && b1 === 0x02) {
    return isBlockedIpv4Bytes(bytes.slice(2, 6));
  }
  return false;
};

export function isBlockedCalendarIp(address: string): boolean {
  let normalized = address.trim();
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex >= 0) {
    normalized = normalized.slice(0, zoneIndex);
  }
  const family = isIP(normalized);
  if (family === 4) {
    const bytes = parseIpv4(normalized);
    return bytes ? isBlockedIpv4Bytes(bytes) : true;
  }
  if (family === 6) {
    const bytes = parseIpv6(normalized);
    return bytes ? isBlockedIpv6Bytes(bytes) : true;
  }
  return true;
}

export function isBlockedCalendarHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (normalized.length === 0) {
    return true;
  }
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return true;
  }
  if (normalized === "metadata" || normalized === "metadata.google.internal") {
    return true;
  }
  if (normalized.endsWith(".local") || normalized.endsWith(".internal")) {
    return true;
  }
  if (!normalized.includes(".")) {
    return true;
  }
  return false;
}

const stripIpv6Brackets = (hostname: string): string =>
  hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;

const raceWithDeadline = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) {
    return Promise.reject(new CalendarFetchError("timeout"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new CalendarFetchError("timeout"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
};

const assertUrlAllowed = async (
  url: URL,
  lookupImpl: LookupLike,
  signal: AbortSignal,
): Promise<LookupAddress[] | null> => {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new CalendarFetchError("invalid_url");
  }
  const hostname = stripIpv6Brackets(url.hostname);
  if (hostname.length === 0) {
    throw new CalendarFetchError("invalid_url");
  }
  const family = isIP(hostname);
  if (family !== 0) {
    if (isBlockedCalendarIp(hostname)) {
      throw new CalendarFetchError("blocked_host");
    }
    return null;
  }
  if (isBlockedCalendarHostname(hostname)) {
    throw new CalendarFetchError("blocked_host");
  }
  let addresses: LookupAddress[];
  try {
    addresses = await raceWithDeadline(lookupImpl(hostname, { all: true, verbatim: true }), signal);
  } catch (error) {
    if (error instanceof CalendarFetchError) {
      throw error;
    }
    throw new CalendarFetchError("dns_failed");
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new CalendarFetchError("dns_failed");
  }
  const validated: LookupAddress[] = [];
  for (const entry of addresses) {
    if (!entry || typeof entry.address !== "string" || isBlockedCalendarIp(entry.address)) {
      throw new CalendarFetchError("blocked_host");
    }
    const address = entry.address.trim();
    const resolvedFamily = isIP(address);
    if (resolvedFamily !== 4 && resolvedFamily !== 6) {
      throw new CalendarFetchError("blocked_host");
    }
    validated.push({ address, family: resolvedFamily });
  }
  return validated;
};

const createPinnedLookup = (addresses: readonly LookupAddress[]): LookupFunction => {
  return (_hostname, lookupOptions, callback) => {
    const requestedFamily =
      lookupOptions.family === 4 || lookupOptions.family === 6 ? lookupOptions.family : 0;
    const filtered =
      requestedFamily === 0
        ? [...addresses]
        : addresses.filter((entry) => entry.family === requestedFamily);
    const chosen = filtered[0];
    if (!chosen) {
      const error: NodeJS.ErrnoException = new Error("ENOTFOUND");
      error.code = "ENOTFOUND";
      callback(error, "");
      return;
    }
    if (lookupOptions.all) {
      callback(null, filtered);
      return;
    }
    callback(null, chosen.address, chosen.family);
  };
};

const destroyIncomingMessage = (res: IncomingMessage): void => {
  res.on("error", () => undefined);
  res.resume();
  res.destroy();
};

const getIncomingHeader = (headers: IncomingMessage["headers"], name: string): string | null => {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return typeof value === "string" ? value : null;
};

const readIncomingMessageWithLimit = (
  res: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    const finishError = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      destroyIncomingMessage(res);
      reject(error);
    };
    const onAbort = () => {
      finishError(new CalendarFetchError("timeout"));
    };
    if (signal.aborted) {
      finishError(new CalendarFetchError("timeout"));
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    res.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        finishError(new CalendarFetchError("response_too_large"));
        return;
      }
      chunks.push(buf);
    });
    res.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(Buffer.concat(chunks, totalBytes).toString("utf8"));
    });
    res.on("error", () => {
      finishError(new CalendarFetchError("upstream_error"));
    });
    res.on("aborted", () => {
      finishError(
        signal.aborted
          ? new CalendarFetchError("timeout")
          : new CalendarFetchError("upstream_error"),
      );
    });
  });

const performPinnedRequest = (
  url: URL,
  pinnedAddresses: readonly LookupAddress[] | null,
  signal: AbortSignal,
  requestImpl: CalendarRequestLike,
): Promise<IncomingMessage> =>
  new Promise<IncomingMessage>((resolve, reject) => {
    if (signal.aborted) {
      reject(new CalendarFetchError("timeout"));
      return;
    }
    const hostname = stripIpv6Brackets(url.hostname);
    const isIpLiteral = isIP(hostname) !== 0;
    const requestOptions: HttpsRequestOptions = {
      protocol: url.protocol,
      hostname,
      ...(url.port ? { port: Number(url.port) } : {}),
      path: `${url.pathname}${url.search}`,
      method: "GET",
      agent: false,
      headers: {
        Host: url.host,
        Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1",
        "User-Agent": `KanSet/${APP_VERSION}`,
      },
      signal,
      ...(pinnedAddresses ? { lookup: createPinnedLookup(pinnedAddresses) } : {}),
      ...(url.protocol === "https:" && !isIpLiteral ? { servername: hostname } : {}),
    };
    let settled = false;
    let req: ClientRequest | undefined;
    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      req?.destroy();
      reject(new CalendarFetchError("timeout"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      req = requestImpl(requestOptions, (res) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          destroyIncomingMessage(res);
          return;
        }
        settled = true;
        resolve(res);
      });
      req.on("error", (error) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          return;
        }
        settled = true;
        reject(error);
      });
      req.end();
    } catch (error) {
      signal.removeEventListener("abort", onAbort);
      if (!settled) {
        settled = true;
        reject(error);
      }
    }
  });

const readBodyWithLimit = async (response: Response, maxBytes: number): Promise<string> => {
  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new CalendarFetchError("response_too_large");
    }
    return text;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!(value instanceof Uint8Array)) {
        await reader.cancel().catch(() => undefined);
        throw new CalendarFetchError("upstream_error");
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new CalendarFetchError("response_too_large");
      }
      chunks.push(value);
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
  return new TextDecoder("utf-8").decode(merged);
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const cancelBody = async (response: Response): Promise<void> => {
  try {
    await response.body?.cancel();
  } catch {
    return;
  }
};

export async function safeFetchCalendar(
  rawUrl: string,
  options: CalendarFetchOptions = {},
): Promise<string> {
  let initialUrl: URL;
  try {
    initialUrl = new URL(rawUrl);
  } catch {
    throw new CalendarFetchError("invalid_url");
  }
  const fetchImpl = options.fetchImpl;
  const requestImpl = options.requestImpl ?? defaultRequestImpl;
  const lookupImpl = options.lookupImpl ?? defaultLookup;
  const timeoutMs =
    options.timeoutMs !== undefined && options.timeoutMs > 0
      ? options.timeoutMs
      : CALENDAR_FETCH_TIMEOUT_MS;
  const maxBytes =
    options.maxBytes !== undefined && options.maxBytes > 0
      ? options.maxBytes
      : CALENDAR_MAX_RESPONSE_BYTES;
  const maxRedirects =
    options.maxRedirects !== undefined && options.maxRedirects >= 0
      ? options.maxRedirects
      : CALENDAR_MAX_REDIRECTS;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    let currentUrl = initialUrl;
    let redirectCount = 0;
    for (;;) {
      const pinnedAddresses = await assertUrlAllowed(currentUrl, lookupImpl, controller.signal);
      let status: number;
      let ok: boolean;
      let location: string | null;
      let contentLength: string | null;
      let cancelResponse: () => Promise<void>;
      let readResponse: () => Promise<string>;
      if (fetchImpl) {
        const response = await raceWithDeadline(
          fetchImpl(currentUrl.toString(), {
            method: "GET",
            redirect: "manual",
            headers: {
              Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1",
              "User-Agent": `KanSet/${APP_VERSION}`,
            },
            signal: controller.signal,
          }),
          controller.signal,
        );
        status = response.status;
        ok = response.ok;
        location = response.headers?.get("location") ?? null;
        contentLength = response.headers?.get("content-length") ?? null;
        cancelResponse = () => cancelBody(response);
        readResponse = () =>
          raceWithDeadline(readBodyWithLimit(response, maxBytes), controller.signal);
      } else {
        const response = await performPinnedRequest(
          currentUrl,
          pinnedAddresses,
          controller.signal,
          requestImpl,
        );
        status = response.statusCode ?? 0;
        ok = status >= 200 && status < 300;
        location = getIncomingHeader(response.headers, "location");
        contentLength = getIncomingHeader(response.headers, "content-length");
        cancelResponse = async () => {
          destroyIncomingMessage(response);
        };
        readResponse = () => readIncomingMessageWithLimit(response, maxBytes, controller.signal);
      }
      if (REDIRECT_STATUSES.has(status)) {
        await cancelResponse();
        if (!location) {
          throw new CalendarFetchError("upstream_error");
        }
        redirectCount += 1;
        if (redirectCount > maxRedirects) {
          throw new CalendarFetchError("too_many_redirects");
        }
        try {
          currentUrl = new URL(location, currentUrl);
        } catch {
          throw new CalendarFetchError("invalid_url");
        }
        continue;
      }
      if (!ok) {
        await cancelResponse();
        throw new CalendarFetchError("upstream_error");
      }
      if (contentLength !== null) {
        const parsedLength = Number(contentLength);
        if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
          await cancelResponse();
          throw new CalendarFetchError("response_too_large");
        }
      }
      return await readResponse();
    }
  } catch (error) {
    if (error instanceof CalendarFetchError) {
      throw error;
    }
    if (timedOut) {
      throw new CalendarFetchError("timeout");
    }
    const name = error instanceof Error ? error.name : "";
    if (name === "AbortError") {
      throw new CalendarFetchError("timeout");
    }
    throw new CalendarFetchError("upstream_error");
  } finally {
    clearTimeout(timer);
  }
}
