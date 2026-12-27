import type { ValidationResult } from "./auth";
import type { TaskDto } from "./tasks";

export const PLACE_NAME_MAX_LENGTH = 200;
export const PLACE_ADDRESS_MAX_LENGTH = 500;
export const PLACE_ID_MAX_LENGTH = 100;
export const PLACE_LIST_DEFAULT_LIMIT = 50;
export const PLACE_LIST_MAX_LIMIT = 100;
export const LATITUDE_MIN = -90;
export const LATITUDE_MAX = 90;
export const LONGITUDE_MIN = -180;
export const LONGITUDE_MAX = 180;
export const GEOCODE_QUERY_MAX_LENGTH = 200;
export const GEOCODE_LIMIT_DEFAULT = 5;
export const GEOCODE_LIMIT_MAX = 20;

export interface PlaceDto {
  id: string;
  workspaceId: string;
  name: string;
  address: string | null;
  lat: number | null;
  lon: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePlaceRequest {
  name: string;
  address?: string | null;
  lat?: number | null;
  lon?: number | null;
}

export interface UpdatePlaceRequest {
  name?: string;
  address?: string | null;
  lat?: number | null;
  lon?: number | null;
}

export interface PlaceListResponse {
  places: PlaceDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface PlaceResponse {
  place: PlaceDto;
}

export interface PlaceTasksResponse {
  tasks: TaskDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface MapsConfigDto {
  enabled: boolean;
  geocoderEnabled: boolean;
  tilesUrl: string | null;
}

export type MapsConfigResponse = MapsConfigDto;

export interface GeocodeResultDto {
  name: string;
  address: string | null;
  lat: number;
  lon: number;
}

export interface GeocodeSearchResponse {
  results: GeocodeResultDto[];
}

export interface GeocodeReverseResponse {
  result: GeocodeResultDto | null;
}

export function validatePlaceName(name: unknown): ValidationResult<string> {
  if (typeof name !== "string") {
    return { ok: false, error: "place_name_required" };
  }
  const value = name.trim();
  if (value.length === 0) {
    return { ok: false, error: "place_name_required" };
  }
  if (value.length > PLACE_NAME_MAX_LENGTH) {
    return { ok: false, error: "place_name_too_long" };
  }
  return { ok: true, value };
}

export function validatePlaceAddress(address: unknown): ValidationResult<string | null> {
  if (address === undefined || address === null) {
    return { ok: true, value: null };
  }
  if (typeof address !== "string") {
    return { ok: false, error: "place_address_invalid" };
  }
  const value = address.trim();
  if (value.length === 0) {
    return { ok: true, value: null };
  }
  if (value.length > PLACE_ADDRESS_MAX_LENGTH) {
    return { ok: false, error: "place_address_too_long" };
  }
  return { ok: true, value };
}

export function validateLatitude(value: unknown): ValidationResult<number | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < LATITUDE_MIN ||
    value > LATITUDE_MAX
  ) {
    return { ok: false, error: "latitude_invalid" };
  }
  return { ok: true, value };
}

export function validateLongitude(value: unknown): ValidationResult<number | null> {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < LONGITUDE_MIN ||
    value > LONGITUDE_MAX
  ) {
    return { ok: false, error: "longitude_invalid" };
  }
  return { ok: true, value };
}

export function validateCoordinatePair(
  latitude: number | null,
  longitude: number | null,
): ValidationResult<null> {
  if ((latitude === null) !== (longitude === null)) {
    return { ok: false, error: "coordinates_incomplete" };
  }
  return { ok: true, value: null };
}

export function validatePlaceCoordinates(
  lat: unknown,
  lon: unknown,
): ValidationResult<{ lat: number | null; lon: number | null }> {
  const latitude = validateLatitude(lat);
  if (!latitude.ok) {
    return latitude;
  }
  const longitude = validateLongitude(lon);
  if (!longitude.ok) {
    return longitude;
  }
  const pair = validateCoordinatePair(latitude.value, longitude.value);
  if (!pair.ok) {
    return pair;
  }
  return { ok: true, value: { lat: latitude.value, lon: longitude.value } };
}

export function validatePlaceId(value: unknown): ValidationResult<string> {
  if (typeof value !== "string") {
    return { ok: false, error: "place_id_required" };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "place_id_required" };
  }
  if (trimmed.length > PLACE_ID_MAX_LENGTH) {
    return { ok: false, error: "place_id_too_long" };
  }
  return { ok: true, value: trimmed };
}

const parseCoordinateNumber = (value: unknown): number | undefined => {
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

export function validateGeocodeLatitude(value: unknown): ValidationResult<number> {
  const parsed = parseCoordinateNumber(value);
  if (parsed === undefined || parsed < LATITUDE_MIN || parsed > LATITUDE_MAX) {
    return { ok: false, error: "latitude_invalid" };
  }
  return { ok: true, value: parsed };
}

export function validateGeocodeLongitude(value: unknown): ValidationResult<number> {
  const parsed = parseCoordinateNumber(value);
  if (parsed === undefined || parsed < LONGITUDE_MIN || parsed > LONGITUDE_MAX) {
    return { ok: false, error: "longitude_invalid" };
  }
  return { ok: true, value: parsed };
}

export function validateGeocodeQuery(q: unknown): ValidationResult<string> {
  if (typeof q !== "string") {
    return { ok: false, error: "geocode_query_required" };
  }
  const value = q.trim();
  if (value.length === 0) {
    return { ok: false, error: "geocode_query_required" };
  }
  if (value.length > GEOCODE_QUERY_MAX_LENGTH) {
    return { ok: false, error: "geocode_query_too_long" };
  }
  return { ok: true, value };
}

export function validateGeocodeLimit(value: unknown): ValidationResult<number> {
  if (value === undefined || value === null || value === "") {
    return { ok: true, value: GEOCODE_LIMIT_DEFAULT };
  }
  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    return { ok: false, error: "geocode_limit_invalid" };
  }
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > GEOCODE_LIMIT_MAX) {
    return { ok: false, error: "geocode_limit_invalid" };
  }
  return { ok: true, value: parsed };
}
