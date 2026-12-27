import {
  GEOCODE_LIMIT_DEFAULT,
  GEOCODE_LIMIT_MAX,
  LATITUDE_MAX,
  LATITUDE_MIN,
  LONGITUDE_MAX,
  LONGITUDE_MIN,
  PLACE_LIST_DEFAULT_LIMIT,
  PLACE_LIST_MAX_LIMIT,
  validateGeocodeQuery,
  validatePlaceAddress,
  validatePlaceId,
  validatePlaceName,
  type CreatePlaceRequest,
  type GeocodeResultDto,
  type MapsConfigDto,
  type PlaceDto,
  type TaskDto,
  type UpdatePlaceRequest,
  type UpdateTaskRequest,
  type WorkspaceRole,
} from "@kanset/shared";
import { ApiError, describeApiError, errorMessage } from "./errors";

export const COORDINATE_DECIMALS = 6;
export const DEFAULT_MAP_ZOOM = 12;
export const MIN_MAP_ZOOM = 1;
export const MAX_MAP_ZOOM = 19;
export const DEFAULT_TILE_GRID_SIZE = 3;
export const MAX_TILE_GRID_SIZE = 7;
export const TILE_SUBDOMAINS = ["a", "b", "c"] as const;

export interface Coordinates {
  readonly lat: number;
  readonly lon: number;
}

export type CoordinateField = "lat" | "lon";

export type ParsedCoordinate =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly error: "latitude_invalid" | "longitude_invalid" };

export type CoordinateTextValidation =
  | { readonly ok: true; readonly value: Coordinates | null }
  | {
      readonly ok: false;
      readonly error: "latitude_invalid" | "longitude_invalid" | "coordinates_incomplete";
      readonly field: CoordinateField;
    };

export const roundCoordinate = (value: number, decimals = COORDINATE_DECIMALS): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const fixed = Number(value.toFixed(decimals));
  return Object.is(fixed, -0) ? 0 : fixed;
};

export const clampCoordinatePrecision = (value: number, decimals = COORDINATE_DECIMALS): number =>
  roundCoordinate(value, decimals);

export const formatCoordinateValue = (value: number, decimals = COORDINATE_DECIMALS): string => {
  if (!Number.isFinite(value)) {
    return "";
  }
  return String(roundCoordinate(value, decimals));
};

const NUMBER_TEXT_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

const parseCoordinateText = (
  raw: string,
  min: number,
  max: number,
  error: "latitude_invalid" | "longitude_invalid",
): ParsedCoordinate => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (!NUMBER_TEXT_PATTERN.test(trimmed)) {
    return { ok: false, error };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return { ok: false, error };
  }
  return { ok: true, value: roundCoordinate(parsed) };
};

export const parseLatitudeInput = (raw: string): ParsedCoordinate =>
  parseCoordinateText(raw, LATITUDE_MIN, LATITUDE_MAX, "latitude_invalid");

export const parseLongitudeInput = (raw: string): ParsedCoordinate =>
  parseCoordinateText(raw, LONGITUDE_MIN, LONGITUDE_MAX, "longitude_invalid");

export const parseCoordinatesInput = (latRaw: string, lonRaw: string): CoordinateTextValidation => {
  const lat = parseLatitudeInput(latRaw);
  if (!lat.ok) {
    return { ok: false, error: lat.error, field: "lat" };
  }
  const lon = parseLongitudeInput(lonRaw);
  if (!lon.ok) {
    return { ok: false, error: lon.error, field: "lon" };
  }
  if ((lat.value === null) !== (lon.value === null)) {
    return {
      ok: false,
      error: "coordinates_incomplete",
      field: lat.value === null ? "lat" : "lon",
    };
  }
  if (lat.value === null || lon.value === null) {
    return { ok: true, value: null };
  }
  return { ok: true, value: { lat: lat.value, lon: lon.value } };
};

export const isValidCoordinates = (coordinates: Coordinates | null | undefined): boolean => {
  if (!coordinates) {
    return false;
  }
  const { lat, lon } = coordinates;
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= LATITUDE_MIN &&
    lat <= LATITUDE_MAX &&
    lon >= LONGITUDE_MIN &&
    lon <= LONGITUDE_MAX
  );
};

export const formatCoordinates = (lat: number | null, lon: number | null): string => {
  if (
    lat === null ||
    lon === null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < LATITUDE_MIN ||
    lat > LATITUDE_MAX ||
    lon < LONGITUDE_MIN ||
    lon > LONGITUDE_MAX
  ) {
    return "—";
  }
  return `${formatCoordinateValue(lat)}, ${formatCoordinateValue(lon)}`;
};

export const formatPlaceCoordinates = (
  place: Pick<PlaceDto, "lat" | "lon"> | null | undefined,
): string => {
  if (!place) {
    return "—";
  }
  return formatCoordinates(place.lat, place.lon);
};

export interface TileTemplate {
  readonly urlTemplate: string;
  readonly usesSubdomain: boolean;
  readonly subdomains: readonly string[];
}

export type TileTemplateValidation =
  | { readonly ok: true; readonly value: TileTemplate }
  | { readonly ok: false; readonly error: string };

const PLACEHOLDER_PATTERN = /\{[^}]*\}/g;
const ALLOWED_PLACEHOLDER_PATTERN = /^\{(?:s|z|x|y)\}$/;
const CONTROL_OR_SPACE_PATTERN = /[\s\u0000-\u001f\u007f]/;
const AUTHORITY_TERMINATOR_PATTERN = /[/?#\\]/;

const normalizeSubdomains = (subdomains: readonly string[]): readonly string[] => {
  const cleaned = subdomains
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && /^[a-zA-Z0-9-]+$/.test(item));
  return cleaned.length > 0 ? cleaned : TILE_SUBDOMAINS;
};

export const validateTileTemplate = (
  tilesUrl: string | null | undefined,
  subdomains: readonly string[] = TILE_SUBDOMAINS,
): TileTemplateValidation => {
  const raw = typeof tilesUrl === "string" ? tilesUrl.trim() : "";
  if (raw.length === 0) {
    return { ok: false, error: "tiles_url_empty" };
  }
  if (CONTROL_OR_SPACE_PATTERN.test(raw)) {
    return { ok: false, error: "tiles_url_invalid" };
  }
  if (!/^https?:\/\//i.test(raw)) {
    return { ok: false, error: "tiles_url_scheme" };
  }
  const rest = raw.slice(raw.indexOf("://") + 3);
  const authority = rest.split(AUTHORITY_TERMINATOR_PATTERN, 1)[0] ?? "";
  const host = authority.startsWith("[")
    ? authority.slice(0, authority.indexOf("]") + 1)
    : (authority.split(":", 1)[0] ?? "");
  if (authority.length === 0 || authority.includes("@") || host.length === 0 || host === "[]") {
    return { ok: false, error: "tiles_url_invalid" };
  }
  const placeholderMatches: string[] = raw.match(PLACEHOLDER_PATTERN) ?? [];
  for (const placeholder of placeholderMatches) {
    if (!ALLOWED_PLACEHOLDER_PATTERN.test(placeholder)) {
      return { ok: false, error: "tiles_url_unknown_placeholder" };
    }
  }
  const stripped = raw.replace(PLACEHOLDER_PATTERN, "");
  if (stripped.includes("{") || stripped.includes("}")) {
    return { ok: false, error: "tiles_url_invalid" };
  }
  const hashIndex = raw.indexOf("#");
  const requestPart = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const requestPlaceholderMatches: string[] = requestPart.match(PLACEHOLDER_PATTERN) ?? [];
  const hasZ = requestPlaceholderMatches.includes("{z}");
  const hasX = requestPlaceholderMatches.includes("{x}");
  const hasY = requestPlaceholderMatches.includes("{y}");
  if (!hasZ || !hasX || !hasY) {
    return { ok: false, error: "tiles_url_missing_placeholder" };
  }
  const probe = raw
    .replace(/\{s\}/g, "a")
    .replace(/\{z\}/g, "1")
    .replace(/\{x\}/g, "0")
    .replace(/\{y\}/g, "0");
  let parsed: URL;
  try {
    parsed = new URL(probe);
  } catch {
    return { ok: false, error: "tiles_url_invalid" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "tiles_url_scheme" };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0 || parsed.hostname.length === 0) {
    return { ok: false, error: "tiles_url_invalid" };
  }
  return {
    ok: true,
    value: {
      urlTemplate: raw,
      usesSubdomain: requestPlaceholderMatches.includes("{s}"),
      subdomains: normalizeSubdomains(subdomains),
    },
  };
};

export const clampMapZoom = (value: number): number => {
  if (!Number.isFinite(value)) {
    return DEFAULT_MAP_ZOOM;
  }
  return Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, Math.round(value)));
};

export const normalizeMapZoom = (value: number | null | undefined): number => {
  if (value === null || value === undefined) {
    return DEFAULT_MAP_ZOOM;
  }
  return clampMapZoom(value);
};

const normalizeGridSize = (value: number): number => {
  if (!Number.isFinite(value)) {
    return DEFAULT_TILE_GRID_SIZE;
  }
  const rounded = Math.max(1, Math.min(MAX_TILE_GRID_SIZE, Math.round(value)));
  return rounded % 2 === 0 ? Math.min(MAX_TILE_GRID_SIZE, rounded + 1) : rounded;
};

export interface MapTilePosition {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const isIntegerZoom = (zoom: number): boolean =>
  Number.isInteger(zoom) && zoom >= MIN_MAP_ZOOM && zoom <= MAX_MAP_ZOOM;

const tileIndexForLongitude = (lon: number, zoom: number): number => {
  const count = 2 ** zoom;
  const raw = Math.floor(((lon + 180) / 360) * count);
  return Math.min(count - 1, Math.max(0, raw));
};

const MAX_MERCATOR_LATITUDE = 85.05112878;

const tileIndexForLatitude = (lat: number, zoom: number): number => {
  const count = 2 ** zoom;
  const clamped = Math.max(-MAX_MERCATOR_LATITUDE, Math.min(MAX_MERCATOR_LATITUDE, lat));
  const rad = (clamped * Math.PI) / 180;
  const raw = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * count);
  return Math.min(count - 1, Math.max(0, raw));
};

export const latLonToTile = (
  lat: number,
  lon: number,
  zoom = DEFAULT_MAP_ZOOM,
): MapTilePosition | null => {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < LATITUDE_MIN ||
    lat > LATITUDE_MAX ||
    lon < LONGITUDE_MIN ||
    lon > LONGITUDE_MAX ||
    !isIntegerZoom(zoom)
  ) {
    return null;
  }
  return {
    x: tileIndexForLongitude(lon, zoom),
    y: tileIndexForLatitude(lat, zoom),
    z: zoom,
  };
};

export const tilePointCoordinates = (
  x: number,
  y: number,
  zoom: number,
  offsetX: number,
  offsetY: number,
): Coordinates | null => {
  if (!isIntegerZoom(zoom)) {
    return null;
  }
  const count = 2 ** zoom;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= count || y >= count) {
    return null;
  }
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) {
    return null;
  }
  const clampedX = Math.min(1, Math.max(0, offsetX));
  const clampedY = Math.min(1, Math.max(0, offsetY));
  const lon = ((x + clampedX) / count) * 360 - 180;
  const latRadians = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + clampedY)) / count)));
  const lat = (latRadians * 180) / Math.PI;
  return {
    lat: roundCoordinate(lat),
    lon: roundCoordinate(lon),
  };
};

export const tileCenterCoordinates = (x: number, y: number, zoom: number): Coordinates | null =>
  tilePointCoordinates(x, y, zoom, 0.5, 0.5);

export const buildTileUrl = (
  templateInput: TileTemplate | string | null | undefined,
  tile: MapTilePosition,
  subdomains: readonly string[] = TILE_SUBDOMAINS,
): string | null => {
  const template: TileTemplateValidation | null =
    typeof templateInput === "string"
      ? validateTileTemplate(templateInput, subdomains)
      : templateInput
        ? { ok: true, value: templateInput }
        : null;
  if (!template || !template.ok) {
    return null;
  }
  const { x, y, z } = tile;
  if (!isIntegerZoom(z)) {
    return null;
  }
  const count = 2 ** z;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= count || y >= count) {
    return null;
  }
  const domains = normalizeSubdomains(template.value.subdomains);
  const subdomain =
    domains[(Math.abs(x) + Math.abs(y)) % domains.length] ?? domains[0] ?? TILE_SUBDOMAINS[0];
  const url = template.value.urlTemplate
    .replace(/\{s\}/g, encodeURIComponent(subdomain))
    .replace(/\{z\}/g, encodeURIComponent(String(z)))
    .replace(/\{x\}/g, encodeURIComponent(String(x)))
    .replace(/\{y\}/g, encodeURIComponent(String(y)));
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
};

export interface MapTile {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly url: string;
  readonly row: number;
  readonly col: number;
}

export interface MapTileGrid {
  readonly available: boolean;
  readonly reason: string | null;
  readonly template: TileTemplate | null;
  readonly zoom: number;
  readonly rows: number;
  readonly columns: number;
  readonly tiles: MapTile[];
  readonly center: Coordinates | null;
}

export interface BuildTileGridOptions {
  readonly zoom?: number;
  readonly gridSize?: number;
  readonly subdomains?: readonly string[];
}

const emptyGrid = (
  reason: string,
  zoom: number,
  gridSize: number,
  template: TileTemplate | null = null,
  center: Coordinates | null = null,
): MapTileGrid => ({
  available: false,
  reason,
  template,
  zoom,
  rows: gridSize,
  columns: gridSize,
  tiles: [],
  center,
});

export const buildTileGrid = (
  templateInput: TileTemplate | string | null | undefined,
  lat: number | null,
  lon: number | null,
  options: BuildTileGridOptions = {},
): MapTileGrid => {
  const zoom = normalizeMapZoom(options.zoom);
  const gridSize = normalizeGridSize(options.gridSize ?? DEFAULT_TILE_GRID_SIZE);
  const templateResult: TileTemplateValidation =
    typeof templateInput === "string"
      ? validateTileTemplate(templateInput, options.subdomains ?? TILE_SUBDOMAINS)
      : templateInput
        ? { ok: true, value: templateInput }
        : { ok: false, error: "tiles_url_empty" };
  if (!templateResult.ok) {
    return emptyGrid(templateResult.error, zoom, gridSize);
  }
  const template = templateResult.value;
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return emptyGrid("coordinates_required", zoom, gridSize, template);
  }
  if (lat < LATITUDE_MIN || lat > LATITUDE_MAX || lon < LONGITUDE_MIN || lon > LONGITUDE_MAX) {
    return emptyGrid("coordinates_invalid", zoom, gridSize, template);
  }
  const centerTile = latLonToTile(lat, lon, zoom);
  if (!centerTile) {
    return emptyGrid("coordinates_invalid", zoom, gridSize, template);
  }
  const count = 2 ** zoom;
  const radius = Math.floor(gridSize / 2);
  const tiles: MapTile[] = [];
  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      const offsetX = col - radius;
      const offsetY = row - radius;
      const x = (((centerTile.x + offsetX) % count) + count) % count;
      const y = Math.min(count - 1, Math.max(0, centerTile.y + offsetY));
      const url = buildTileUrl(template, { x, y, z: zoom }, template.subdomains);
      if (!url) {
        continue;
      }
      tiles.push({
        key: `${zoom}/${x}/${y}:${row}:${col}`,
        x,
        y,
        z: zoom,
        url,
        row,
        col,
      });
    }
  }
  if (tiles.length === 0) {
    return emptyGrid("tiles_url_invalid", zoom, gridSize, template, { lat, lon });
  }
  return {
    available: true,
    reason: null,
    template,
    zoom,
    rows: gridSize,
    columns: gridSize,
    tiles,
    center: { lat, lon },
  };
};

export interface MapAvailability {
  readonly available: boolean;
  readonly enabled: boolean;
  readonly template: TileTemplate | null;
  readonly reason: string | null;
}

export const resolveMapAvailability = (
  config: MapsConfigDto | null | undefined,
): MapAvailability => {
  if (!config) {
    return { available: false, enabled: false, template: null, reason: "config_unavailable" };
  }
  if (!config.enabled) {
    return { available: false, enabled: false, template: null, reason: "maps_disabled" };
  }
  const templateResult = validateTileTemplate(config.tilesUrl);
  if (!templateResult.ok) {
    return { available: false, enabled: true, template: null, reason: templateResult.error };
  }
  return {
    available: true,
    enabled: true,
    template: templateResult.value,
    reason: null,
  };
};

export interface PlaceFormDraft {
  readonly name: string;
  readonly address: string;
  readonly lat: string;
  readonly lon: string;
}

export type PlaceFormField = "name" | "address" | "lat" | "lon";

export interface ValidatedPlaceForm {
  readonly name: string;
  readonly address: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
}

export type PlaceFormValidation =
  | { readonly ok: true; readonly value: ValidatedPlaceForm }
  | { readonly ok: false; readonly error: string; readonly field: PlaceFormField };

export const emptyPlaceFormDraft = (): PlaceFormDraft => ({
  name: "",
  address: "",
  lat: "",
  lon: "",
});

const normalizeSignedZero = (value: number | null | undefined): number | null => {
  if (value === null || value === undefined) {
    return null;
  }
  return Object.is(value, -0) ? 0 : value;
};

const SCIENTIFIC_NUMBER_PATTERN = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/;

const formatRawCoordinate = (value: number): string => {
  if (!Number.isFinite(value)) {
    return "";
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  const text = String(normalized);
  const match = SCIENTIFIC_NUMBER_PATTERN.exec(text);
  if (!match) {
    return text;
  }
  const [, sign = "", intPart = "", fracPart = "", expPart = "0"] = match;
  const digits = intPart + fracPart;
  const decimalIndex = intPart.length + Number(expPart);
  if (decimalIndex <= 0) {
    return `${sign}0.${"0".repeat(-decimalIndex)}${digits}`;
  }
  if (decimalIndex >= digits.length) {
    return `${sign}${digits}${"0".repeat(decimalIndex - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
};

const parseRawCoordinate = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !NUMBER_TEXT_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  return Object.is(parsed, -0) ? 0 : parsed;
};

const isCoordinateUnchanged = (
  original: number | null | undefined,
  next: number | null,
  rawDraft?: string,
): boolean => {
  const orig = normalizeSignedZero(original);
  if (rawDraft !== undefined) {
    return parseRawCoordinate(rawDraft) === orig;
  }
  const candidate = normalizeSignedZero(next);
  if (candidate === orig) {
    return true;
  }
  return orig !== null && candidate !== null && roundCoordinate(orig) === candidate;
};

const formatOptionalCoordinate = (value: number | null | undefined): string =>
  value === null || value === undefined ? "" : formatRawCoordinate(value);

export const placeFormFromPlace = (place: PlaceDto): PlaceFormDraft => ({
  name: place.name,
  address: place.address ?? "",
  lat: formatOptionalCoordinate(place.lat),
  lon: formatOptionalCoordinate(place.lon),
});

export const validatePlaceFormDraft = (draft: PlaceFormDraft): PlaceFormValidation => {
  const name = validatePlaceName(draft.name);
  if (!name.ok) {
    return { ok: false, error: name.error, field: "name" };
  }
  const address = validatePlaceAddress(draft.address);
  if (!address.ok) {
    return { ok: false, error: address.error, field: "address" };
  }
  const coordinates = parseCoordinatesInput(draft.lat, draft.lon);
  if (!coordinates.ok) {
    return {
      ok: false,
      error: coordinates.error,
      field: coordinates.field === "lat" ? "lat" : "lon",
    };
  }
  return {
    ok: true,
    value: {
      name: name.value,
      address: address.value,
      lat: coordinates.value?.lat ?? null,
      lon: coordinates.value?.lon ?? null,
    },
  };
};

export const buildCreatePlacePayload = (value: ValidatedPlaceForm): CreatePlaceRequest => ({
  name: value.name,
  address: value.address,
  lat: value.lat,
  lon: value.lon,
});

export const buildUpdatePlacePayload = (
  place: Pick<PlaceDto, "name" | "address" | "lat" | "lon">,
  value: ValidatedPlaceForm,
  rawDraft?: Pick<PlaceFormDraft, "lat" | "lon">,
): UpdatePlaceRequest => {
  const payload: UpdatePlaceRequest = {};
  if (value.name !== place.name) {
    payload.name = value.name;
  }
  if (value.address !== place.address) {
    payload.address = value.address;
  }
  const latUnchanged = isCoordinateUnchanged(place.lat, value.lat, rawDraft?.lat);
  const lonUnchanged = isCoordinateUnchanged(place.lon, value.lon, rawDraft?.lon);
  if (!latUnchanged) {
    payload.lat = value.lat;
  }
  if (!lonUnchanged) {
    payload.lon = value.lon;
  }
  return payload;
};

export interface TaskLocationDraft {
  readonly placeId: string;
  readonly address: string;
  readonly latitude: string;
  readonly longitude: string;
}

export type TaskLocationField = "placeId" | "address" | "latitude" | "longitude";

export interface ValidatedTaskLocation {
  readonly placeId: string | null;
  readonly address: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
}

export type TaskLocationValidation =
  | { readonly ok: true; readonly value: ValidatedTaskLocation }
  | { readonly ok: false; readonly error: string; readonly field: TaskLocationField };

export const emptyTaskLocationDraft = (): TaskLocationDraft => ({
  placeId: "",
  address: "",
  latitude: "",
  longitude: "",
});

export const taskLocationDraftFromTask = (
  task: Pick<TaskDto, "placeId" | "address" | "latitude" | "longitude">,
): TaskLocationDraft => ({
  placeId: task.placeId ?? "",
  address: task.address ?? "",
  latitude: formatOptionalCoordinate(task.latitude),
  longitude: formatOptionalCoordinate(task.longitude),
});

export const validateTaskLocationDraft = (draft: TaskLocationDraft): TaskLocationValidation => {
  const placeIdText = draft.placeId.trim();
  let placeId: string | null = null;
  if (placeIdText.length > 0) {
    const validated = validatePlaceId(placeIdText);
    if (!validated.ok) {
      return { ok: false, error: validated.error, field: "placeId" };
    }
    placeId = validated.value;
  }
  const address = validatePlaceAddress(draft.address);
  if (!address.ok) {
    return { ok: false, error: address.error, field: "address" };
  }
  const coordinates = parseCoordinatesInput(draft.latitude, draft.longitude);
  if (!coordinates.ok) {
    return {
      ok: false,
      error: coordinates.error,
      field: coordinates.field === "lat" ? "latitude" : "longitude",
    };
  }
  return {
    ok: true,
    value: {
      placeId,
      address: address.value,
      latitude: coordinates.value?.lat ?? null,
      longitude: coordinates.value?.lon ?? null,
    },
  };
};

export const buildTaskLocationPayload = (
  value: ValidatedTaskLocation,
  original?: Pick<TaskDto, "placeId" | "address" | "latitude" | "longitude">,
  rawDraft?: Pick<TaskLocationDraft, "latitude" | "longitude">,
): Pick<UpdateTaskRequest, "placeId" | "address" | "latitude" | "longitude"> => {
  if (!original) {
    return {
      placeId: value.placeId,
      address: value.address,
      latitude: value.latitude,
      longitude: value.longitude,
    };
  }
  const payload: Pick<UpdateTaskRequest, "placeId" | "address" | "latitude" | "longitude"> = {};
  if (value.placeId !== (original.placeId ?? null)) {
    payload.placeId = value.placeId;
  }
  if (value.address !== (original.address ?? null)) {
    payload.address = value.address;
  }
  const latUnchanged = isCoordinateUnchanged(original.latitude, value.latitude, rawDraft?.latitude);
  const lonUnchanged = isCoordinateUnchanged(
    original.longitude,
    value.longitude,
    rawDraft?.longitude,
  );
  if (!latUnchanged) {
    payload.latitude = value.latitude;
  }
  if (!lonUnchanged) {
    payload.longitude = value.longitude;
  }
  return payload;
};

export const applyGeocodeResultToTaskLocationDraft = <T extends TaskLocationDraft>(
  draft: T,
  result: GeocodeResultDto,
): T => ({
  ...draft,
  address: geocodeTaskAddress(result),
  latitude: formatCoordinateValue(result.lat),
  longitude: formatCoordinateValue(result.lon),
});

const parseGeocodeNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

export const normalizeGeocodeResult = (raw: unknown): GeocodeResultDto | null => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (name.length === 0) {
    return null;
  }
  const lat = parseGeocodeNumber(record.lat);
  const lon = parseGeocodeNumber(record.lon);
  if (
    lat === null ||
    lon === null ||
    lat < LATITUDE_MIN ||
    lat > LATITUDE_MAX ||
    lon < LONGITUDE_MIN ||
    lon > LONGITUDE_MAX
  ) {
    return null;
  }
  const address =
    typeof record.address === "string" && record.address.trim().length > 0
      ? record.address.trim()
      : null;
  return {
    name,
    address,
    lat: roundCoordinate(lat),
    lon: roundCoordinate(lon),
  };
};

export const normalizeGeocodeResults = (payload: unknown): GeocodeResultDto[] => {
  let entries: unknown[];
  if (Array.isArray(payload)) {
    entries = payload;
  } else if (
    payload !== null &&
    typeof payload === "object" &&
    Array.isArray((payload as { results?: unknown }).results)
  ) {
    entries = (payload as { results: unknown[] }).results;
  } else {
    return [];
  }
  const seen = new Set<string>();
  const results: GeocodeResultDto[] = [];
  for (const entry of entries) {
    const normalized = normalizeGeocodeResult(entry);
    if (!normalized) {
      continue;
    }
    const key = `${normalized.name}|${normalized.lat}|${normalized.lon}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    results.push(normalized);
  }
  return results;
};

export const normalizeReverseResult = (payload: unknown): GeocodeResultDto | null => {
  if (payload === null || payload === undefined) {
    return null;
  }
  if (typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if ("result" in record) {
      return normalizeGeocodeResult(record.result);
    }
  }
  return normalizeGeocodeResult(payload);
};

export const applyGeocodeResultToDraft = (
  draft: PlaceFormDraft,
  result: GeocodeResultDto,
): PlaceFormDraft => ({
  ...draft,
  name: result.name.trim().length > 0 ? result.name.trim() : draft.name,
  address: result.address ?? result.name,
  lat: formatCoordinateValue(result.lat),
  lon: formatCoordinateValue(result.lon),
});

export const applyReverseGeocodeToDraft = (
  draft: PlaceFormDraft,
  result: GeocodeResultDto,
): PlaceFormDraft => ({
  ...draft,
  name: draft.name.trim().length > 0 ? draft.name : result.name.trim(),
  address: result.address ?? result.name,
  lat: formatCoordinateValue(result.lat),
  lon: formatCoordinateValue(result.lon),
});

export const geocodeResultLabel = (result: GeocodeResultDto): string =>
  result.address ? `${result.name} — ${result.address}` : result.name;

export const geocodeTaskAddress = (result: GeocodeResultDto): string =>
  result.address ?? result.name;

export type GeocodeSearchInputValidation =
  | { readonly ok: true; readonly q: string; readonly limit: number }
  | { readonly ok: false; readonly error: string };

export const validateGeocodeSearchInput = (
  query: string,
  limit?: number,
): GeocodeSearchInputValidation => {
  const q = validateGeocodeQuery(query.trim());
  if (!q.ok) {
    return { ok: false, error: q.error };
  }
  if (limit !== undefined) {
    if (!Number.isInteger(limit) || limit < 1 || limit > GEOCODE_LIMIT_MAX) {
      return { ok: false, error: "geocode_limit_invalid" };
    }
    return { ok: true, q: q.value, limit };
  }
  return { ok: true, q: q.value, limit: GEOCODE_LIMIT_DEFAULT };
};

export const geocodeEmptyMessage = "Ничего не найдено. Уточните запрос.";
export const reverseGeocodeEmptyMessage = "Не удалось определить адрес по координатам.";

export const geocodeErrorMessage = (error: unknown): string => {
  if (error instanceof ApiError) {
    if (error.code === "maps_disabled") {
      return "Поиск адреса недоступен: геокодер отключён на сервере.";
    }
    if (error.code === "geocoder_unavailable") {
      return "Геокодер временно недоступен. Попробуйте позже.";
    }
    return describeApiError(error.status, error.code);
  }
  return errorMessage(error);
};

export const placeMatchesSearch = (
  place: Pick<PlaceDto, "name" | "address">,
  search: string,
): boolean => {
  const needle = search.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  const name = place.name.toLowerCase();
  const address = (place.address ?? "").toLowerCase();
  return name.includes(needle) || address.includes(needle);
};

export const filterPlaces = (places: readonly PlaceDto[], search: string): PlaceDto[] => {
  if (search.trim().length === 0) {
    return [...places];
  }
  return places.filter((place) => placeMatchesSearch(place, search));
};

export interface PaginatedPlacesView {
  readonly filtered: PlaceDto[];
  readonly offset: number;
  readonly visible: PlaceDto[];
}

export const paginateFilteredPlaces = (
  places: readonly PlaceDto[],
  search: string,
  offset: number,
  pageSize: number,
): PaginatedPlacesView => {
  const filtered = filterPlaces(places, search);
  const safePageSize = Math.max(1, Math.trunc(pageSize));
  const safeOffset =
    offset > 0 && offset >= filtered.length
      ? Math.max(0, Math.floor((filtered.length - 1) / safePageSize) * safePageSize)
      : Math.max(0, offset);
  return {
    filtered,
    offset: safeOffset,
    visible: filtered.slice(safeOffset, safeOffset + safePageSize),
  };
};

export const normalizePlaceSearchQuery = (draft: string): string => draft.trim();

export interface PlaceSearchSubmission {
  readonly search: string;
  readonly offset: number;
}

export const applyPlaceSearchDraft = (draft: string): PlaceSearchSubmission => ({
  search: normalizePlaceSearchQuery(draft),
  offset: 0,
});

export const shouldLoadPlaceTasks = (
  activePlaceId: string | null,
  explicitPlaceId: string | null,
): boolean => activePlaceId !== null && activePlaceId === explicitPlaceId;

export const findPlacePageOffset = (
  places: readonly Pick<PlaceDto, "id">[],
  placeId: string,
  pageSize = PLACE_LIST_DEFAULT_LIMIT,
): number => {
  const safePageSize = Number.isFinite(pageSize)
    ? Math.max(1, Math.trunc(pageSize))
    : PLACE_LIST_DEFAULT_LIMIT;
  const index = places.findIndex((place) => place.id === placeId);
  if (index < 0) {
    return 0;
  }
  return Math.floor(index / safePageSize) * safePageSize;
};

export const resolveSelectedPlace = (
  current: PlaceDto | null,
  visiblePlaces: readonly PlaceDto[],
): PlaceDto | null => {
  if (current) {
    const match = visiblePlaces.find((place) => place.id === current.id);
    if (match) {
      return match;
    }
  }
  return visiblePlaces[0] ?? null;
};

export const buildPlacesQuery = ({
  limit = PLACE_LIST_DEFAULT_LIMIT,
  offset = 0,
}: { readonly limit?: number; readonly offset?: number } = {}): URLSearchParams => {
  const query = new URLSearchParams();
  query.set("limit", String(limit));
  if (offset > 0) {
    query.set("offset", String(offset));
  }
  return query;
};

export interface ReverseGeocodeGuard {
  readonly requestId: number;
  readonly activeRequestId: number;
  readonly mounted: boolean;
  readonly disabled: boolean;
  readonly geocoderAvailable: boolean;
  readonly requested: Coordinates;
  readonly current: Coordinates | null;
}

export const canApplyReverseGeocode = (state: ReverseGeocodeGuard): boolean =>
  state.mounted &&
  state.requestId === state.activeRequestId &&
  !state.disabled &&
  state.geocoderAvailable &&
  state.current !== null &&
  state.current.lat === state.requested.lat &&
  state.current.lon === state.requested.lon;

export const hasMorePlaces = (nextOffset: number, total: number): boolean => nextOffset < total;

export interface PaginatedPlacesResult {
  readonly places: PlaceDto[];
  readonly total: number;
}

export const fetchAllPaginatedPlaces = async (
  fetchPage: (limit: number, offset: number) => Promise<PaginatedPlacesResult>,
  pageSize = PLACE_LIST_MAX_LIMIT,
): Promise<PlaceDto[]> => {
  const safeSize = Number.isFinite(pageSize) ? pageSize : PLACE_LIST_MAX_LIMIT;
  const limit = Math.max(1, Math.min(PLACE_LIST_MAX_LIMIT, Math.trunc(safeSize)));
  const all: PlaceDto[] = [];
  const seen = new Set<string>();
  let offset = 0;
  while (true) {
    const page = await fetchPage(limit, offset);
    if (page.places.length === 0) {
      break;
    }
    for (const place of page.places) {
      if (!seen.has(place.id)) {
        seen.add(place.id);
        all.push(place);
      }
    }
    offset += page.places.length;
    if (offset >= page.total) {
      break;
    }
  }
  return all;
};

export const canEditPlace = (
  place: Pick<PlaceDto, "createdBy">,
  userId: string,
  role: WorkspaceRole | null | undefined,
): boolean => place.createdBy === userId || role === "owner" || role === "admin";

export const placeSummary = (place: Pick<PlaceDto, "address" | "lat" | "lon">): string => {
  const address = place.address?.trim() ?? "";
  const formattedCoordinates = formatCoordinates(place.lat, place.lon);
  const coordinates = formattedCoordinates === "—" ? "" : formattedCoordinates;
  if (address.length > 0 && coordinates.length > 0) {
    return `${address} · ${coordinates}`;
  }
  if (address.length > 0) {
    return address;
  }
  if (coordinates.length > 0) {
    return coordinates;
  }
  return "Адрес и координаты не указаны";
};
