import {
  APP_VERSION,
  validateGeocodeLatitude,
  validateGeocodeLimit,
  validateGeocodeLongitude,
  validateGeocodeQuery,
  validateLatitude,
  validateLongitude,
  type GeocodeResultDto,
  type GeocodeReverseResponse,
  type GeocodeSearchResponse,
  type MapsConfigDto,
  type ValidationResult,
} from "@kanset/shared";
import type { MapsConfig } from "../config";
import { PlaceError } from "./service";

export const GEOCODER_MAX_RESPONSE_BYTES = 1_000_000;

export interface GeocoderServiceOptions {
  readonly config: MapsConfig;
  readonly now?: () => number;
}

interface CacheEntry {
  readonly value: unknown;
  readonly expiresAt: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const unwrap = <T>(result: ValidationResult<T>): T => {
  if (!result.ok) {
    throw new PlaceError("invalid_input", 400);
  }
  return result.value;
};

const parseProviderNumber = (value: unknown): number | undefined => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const validCoordinates = (
  rawLat: unknown,
  rawLon: unknown,
): { readonly lat: number; readonly lon: number } | null => {
  const latValue = parseProviderNumber(rawLat);
  const lonValue = parseProviderNumber(rawLon);
  const lat = validateLatitude(latValue);
  const lon = validateLongitude(lonValue);
  if (!lat.ok || !lon.ok || lat.value === null || lon.value === null) {
    return null;
  }
  return { lat: lat.value, lon: lon.value };
};

const normalizePhotonFeature = (raw: unknown): GeocodeResultDto | null => {
  if (!isRecord(raw)) {
    return null;
  }
  const geometry = isRecord(raw.geometry) ? raw.geometry : null;
  const coordinates = geometry && Array.isArray(geometry.coordinates) ? geometry.coordinates : null;
  if (!coordinates || coordinates.length < 2) {
    return null;
  }
  const point = validCoordinates(coordinates[1], coordinates[0]);
  if (!point) {
    return null;
  }
  const props = isRecord(raw.properties) ? raw.properties : {};
  const street = nonEmptyString(props.street);
  const housenumber = nonEmptyString(props.housenumber);
  let line1 = street;
  if (street && housenumber) {
    line1 = `${housenumber} ${street}`;
  } else if (!street) {
    line1 = housenumber;
  }
  const name =
    nonEmptyString(props.name) ??
    line1 ??
    nonEmptyString(props.city) ??
    nonEmptyString(props.country);
  if (!name) {
    return null;
  }
  const postcode = nonEmptyString(props.postcode);
  const city = nonEmptyString(props.city);
  let cityLine = city;
  if (postcode) {
    cityLine = city ? `${postcode} ${city}` : postcode;
  }
  const parts = [
    line1,
    cityLine,
    nonEmptyString(props.state),
    nonEmptyString(props.country),
  ].filter((part): part is string => part !== undefined);
  return {
    name,
    address: parts.length > 0 ? parts.join(", ") : null,
    lat: point.lat,
    lon: point.lon,
  };
};

const normalizeNominatimItem = (raw: unknown): GeocodeResultDto | null => {
  if (!isRecord(raw)) {
    return null;
  }
  const point = validCoordinates(raw.lat, raw.lon);
  if (!point) {
    return null;
  }
  const displayName = nonEmptyString(raw.display_name);
  const addressRecord = isRecord(raw.address) ? raw.address : null;
  const firstDisplaySegment = displayName ? nonEmptyString(displayName.split(",")[0]) : undefined;
  const name =
    nonEmptyString(raw.name) ??
    firstDisplaySegment ??
    (addressRecord ? nonEmptyString(addressRecord.road) : undefined) ??
    (addressRecord ? nonEmptyString(addressRecord.city) : undefined);
  if (!name) {
    return null;
  }
  let address = displayName;
  if (!address && addressRecord) {
    const parts = [
      addressRecord.road,
      addressRecord.house_number,
      addressRecord.city,
      addressRecord.state,
      addressRecord.country,
    ]
      .map((part) => nonEmptyString(part))
      .filter((part): part is string => part !== undefined);
    address = parts.length > 0 ? parts.join(", ") : undefined;
  }
  return {
    name,
    address: address ?? null,
    lat: point.lat,
    lon: point.lon,
  };
};

const readBodyWithLimit = async (response: Response, maxBytes: number): Promise<string> => {
  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new PlaceError("geocoder_unavailable", 502);
    }
    return text;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!(value instanceof Uint8Array)) {
        await reader.cancel().catch(() => undefined);
        throw new PlaceError("geocoder_unavailable", 502);
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PlaceError("geocoder_unavailable", 502);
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

export class GeocoderService {
  private readonly config: MapsConfig;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor({ config, now }: GeocoderServiceOptions) {
    this.config = config;
    this.now = now ?? (() => Date.now());
  }

  getConfigDto(): MapsConfigDto {
    return {
      enabled: this.config.enabled,
      geocoderEnabled: this.config.geocoderEnabled,
      tilesUrl: this.config.enabled ? this.config.tilesUrl : null,
    };
  }

  private getCached<T>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return undefined;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value as T;
  }

  private setCached(key: string, value: unknown): void {
    const ttl = this.config.geocoderCacheTtlMs;
    const maxEntries = this.config.geocoderCacheMaxEntries;
    if (ttl <= 0 || maxEntries <= 0) {
      return;
    }
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    if (this.cache.size >= maxEntries) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
    this.cache.set(key, { value, expiresAt: this.now() + ttl });
  }

  private buildUrl(kind: "search" | "reverse", params: Record<string, string>): URL {
    const base = (this.config.geocoderUrl ?? "").replace(/\/+$/, "");
    let path: string;
    if (this.config.geocoderProvider === "photon") {
      if (kind === "search") {
        path = base.endsWith("/api") ? `${base}/` : `${base}/api/`;
      } else {
        const root = base.endsWith("/api") ? base.slice(0, -4) : base;
        path = `${root}/reverse`;
      }
    } else {
      path = `${base}/${kind === "search" ? "search" : "reverse"}`;
    }
    return new URL(`${path}?${new URLSearchParams(params).toString()}`);
  }

  private async fetchJson(url: URL): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.geocoderTimeoutMs);
    try {
      const response = await globalThis.fetch(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": `KanSet/${APP_VERSION}`,
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new PlaceError("geocoder_unavailable", 502);
      }
      const contentLength = response.headers?.get("content-length");
      if (contentLength !== null && contentLength !== undefined) {
        const parsedLength = Number(contentLength);
        if (Number.isFinite(parsedLength) && parsedLength > GEOCODER_MAX_RESPONSE_BYTES) {
          await response.body?.cancel().catch(() => undefined);
          throw new PlaceError("geocoder_unavailable", 502);
        }
      }
      const text = await readBodyWithLimit(response, GEOCODER_MAX_RESPONSE_BYTES);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new PlaceError("geocoder_unavailable", 502);
      }
    } catch (error) {
      if (error instanceof PlaceError) {
        throw error;
      }
      throw new PlaceError("geocoder_unavailable", 502);
    } finally {
      clearTimeout(timer);
    }
  }

  private normalizeSearchResults(payload: unknown, limit: number): GeocodeResultDto[] {
    const results: GeocodeResultDto[] = [];
    if (this.config.geocoderProvider === "photon") {
      const features =
        isRecord(payload) && Array.isArray(payload.features) ? payload.features : null;
      if (!features) {
        throw new PlaceError("geocoder_unavailable", 502);
      }
      for (const feature of features) {
        const result = normalizePhotonFeature(feature);
        if (result) {
          results.push(result);
        }
        if (results.length >= limit) {
          break;
        }
      }
      if (features.length > 0 && results.length === 0) {
        throw new PlaceError("geocoder_unavailable", 502);
      }
      return results;
    }
    if (!Array.isArray(payload)) {
      throw new PlaceError("geocoder_unavailable", 502);
    }
    for (const item of payload) {
      const result = normalizeNominatimItem(item);
      if (result) {
        results.push(result);
      }
      if (results.length >= limit) {
        break;
      }
    }
    if (payload.length > 0 && results.length === 0) {
      throw new PlaceError("geocoder_unavailable", 502);
    }
    return results;
  }

  private normalizeReverseResult(payload: unknown): GeocodeResultDto | null {
    if (this.config.geocoderProvider === "photon") {
      const features =
        isRecord(payload) && Array.isArray(payload.features) ? payload.features : null;
      if (!features) {
        throw new PlaceError("geocoder_unavailable", 502);
      }
      for (const feature of features) {
        const result = normalizePhotonFeature(feature);
        if (result) {
          return result;
        }
      }
      if (features.length > 0) {
        throw new PlaceError("geocoder_unavailable", 502);
      }
      return null;
    }
    if (Array.isArray(payload)) {
      for (const item of payload) {
        const result = normalizeNominatimItem(item);
        if (result) {
          return result;
        }
      }
      if (payload.length > 0) {
        throw new PlaceError("geocoder_unavailable", 502);
      }
      return null;
    }
    if (!isRecord(payload)) {
      throw new PlaceError("geocoder_unavailable", 502);
    }
    if (payload.error !== undefined) {
      throw new PlaceError("geocoder_unavailable", 502);
    }
    const result = normalizeNominatimItem(payload);
    if (result) {
      return result;
    }
    throw new PlaceError("geocoder_unavailable", 502);
  }

  async search(
    input: { readonly q?: unknown; readonly limit?: unknown } = {},
  ): Promise<GeocodeSearchResponse> {
    if (!this.config.geocoderEnabled) {
      throw new PlaceError("maps_disabled", 503);
    }
    const q = unwrap(validateGeocodeQuery(input.q));
    const limit = unwrap(validateGeocodeLimit(input.limit));
    const cacheKey = `search:${this.config.geocoderProvider}:${q}:${limit}`;
    const cached = this.getCached<GeocodeSearchResponse>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const params: Record<string, string> =
      this.config.geocoderProvider === "photon"
        ? { q, limit: String(limit) }
        : { q, limit: String(limit), format: "jsonv2", addressdetails: "1" };
    const payload = await this.fetchJson(this.buildUrl("search", params));
    const response: GeocodeSearchResponse = {
      results: this.normalizeSearchResults(payload, limit),
    };
    this.setCached(cacheKey, response);
    return response;
  }

  async reverse(
    input: { readonly lat?: unknown; readonly lon?: unknown } = {},
  ): Promise<GeocodeReverseResponse> {
    if (!this.config.geocoderEnabled) {
      throw new PlaceError("maps_disabled", 503);
    }
    const lat = unwrap(validateGeocodeLatitude(input.lat));
    const lon = unwrap(validateGeocodeLongitude(input.lon));
    const cacheKey = `reverse:${this.config.geocoderProvider}:${lat}:${lon}`;
    const cached = this.getCached<GeocodeReverseResponse>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const params: Record<string, string> =
      this.config.geocoderProvider === "photon"
        ? { lat: String(lat), lon: String(lon) }
        : { lat: String(lat), lon: String(lon), format: "jsonv2", addressdetails: "1" };
    const payload = await this.fetchJson(this.buildUrl("reverse", params));
    const response: GeocodeReverseResponse = {
      result: this.normalizeReverseResult(payload),
    };
    this.setCached(cacheKey, response);
    return response;
  }
}
