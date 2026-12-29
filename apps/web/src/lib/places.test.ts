import { describe, expect, it } from "vitest";
import type { GeocodeResultDto, MapsConfigDto, PlaceDto } from "@kanset/shared";
import { ApiError } from "./errors";
import {
  applyGeocodeResultToDraft,
  applyGeocodeResultToTaskLocationDraft,
  applyPlaceSearchDraft,
  applyReverseGeocodeToDraft,
  buildCreatePlacePayload,
  buildPlacesQuery,
  buildTaskLocationPayload,
  buildTileGrid,
  buildTileUrl,
  buildUpdatePlacePayload,
  canApplyReverseGeocode,
  canEditPlace,
  clampMapZoom,
  emptyPlaceFormDraft,
  emptyTaskLocationDraft,
  fetchAllPaginatedPlaces,
  filterPlaces,
  findPlacePageOffset,
  formatCoordinateValue,
  formatCoordinates,
  formatPlaceCoordinates,
  geocodeEmptyMessage,
  geocodeErrorMessage,
  geocodeResultLabel,
  geocodeTaskAddress,
  hasMorePlaces,
  latLonToTile,
  normalizeGeocodeResult,
  normalizeGeocodeResults,
  normalizePlaceSearchQuery,
  normalizeReverseResult,
  paginateFilteredPlaces,
  parseCoordinatesInput,
  parseLatitudeInput,
  parseLongitudeInput,
  placeFormFromPlace,
  placeSummary,
  resolveMapAvailability,
  resolveSelectedPlace,
  roundCoordinate,
  shouldLoadPlaceTasks,
  taskLocationDraftFromTask,
  tileCenterCoordinates,
  tilePointCoordinates,
  validateGeocodeSearchInput,
  validatePlaceFormDraft,
  validateTaskLocationDraft,
  validateTileTemplate,
} from "./places";

const makePlace = (overrides: Partial<PlaceDto> = {}): PlaceDto => ({
  id: "place-1",
  workspaceId: "ws-1",
  name: "Офис",
  address: "ул. Тестовая, 1",
  lat: 55.7558,
  lon: 37.6173,
  createdBy: "u-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("coordinate parsing and formatting", () => {
  it("parses, validates and rounds latitude and longitude", () => {
    expect(parseLatitudeInput("")).toEqual({ ok: true, value: null });
    expect(parseLatitudeInput("   ")).toEqual({ ok: true, value: null });
    expect(parseLatitudeInput("55.7558004")).toEqual({ ok: true, value: 55.7558 });
    expect(parseLatitudeInput("-33.8688")).toEqual({ ok: true, value: -33.8688 });
    expect(parseLatitudeInput("12.123456789")).toEqual({ ok: true, value: 12.123457 });
    expect(parseLatitudeInput("90")).toEqual({ ok: true, value: 90 });
    expect(parseLatitudeInput("-90")).toEqual({ ok: true, value: -90 });
    expect(parseLatitudeInput("90.0001")).toEqual({ ok: false, error: "latitude_invalid" });
    expect(parseLatitudeInput("-90.1")).toEqual({ ok: false, error: "latitude_invalid" });
    expect(parseLatitudeInput("abc")).toEqual({ ok: false, error: "latitude_invalid" });
    expect(parseLatitudeInput("1e1")).toEqual({ ok: false, error: "latitude_invalid" });
    expect(parseLongitudeInput("180")).toEqual({ ok: true, value: 180 });
    expect(parseLongitudeInput("-180")).toEqual({ ok: true, value: -180 });
    expect(parseLongitudeInput("180.001")).toEqual({ ok: false, error: "longitude_invalid" });
    expect(parseLongitudeInput("0.0000009")).toEqual({ ok: true, value: 0.000001 });
  });

  it("validates coordinate pairs and handles negative values", () => {
    expect(parseCoordinatesInput("", "")).toEqual({ ok: true, value: null });
    expect(parseCoordinatesInput("-33.8688", "-151.2093")).toEqual({
      ok: true,
      value: { lat: -33.8688, lon: -151.2093 },
    });
    expect(parseCoordinatesInput("55.75", "")).toEqual({
      ok: false,
      error: "coordinates_incomplete",
      field: "lon",
    });
    expect(parseCoordinatesInput("", "37.61")).toEqual({
      ok: false,
      error: "coordinates_incomplete",
      field: "lat",
    });
    expect(parseCoordinatesInput("91", "37.61")).toEqual({
      ok: false,
      error: "latitude_invalid",
      field: "lat",
    });
    expect(parseCoordinatesInput("-90", "-181")).toEqual({
      ok: false,
      error: "longitude_invalid",
      field: "lon",
    });
  });

  it("formats coordinates and avoids negative zero", () => {
    expect(roundCoordinate(-0.0000001)).toBe(0);
    expect(formatCoordinateValue(55.7558004)).toBe("55.7558");
    expect(formatCoordinateValue(-33.8688)).toBe("-33.8688");
    expect(formatCoordinateValue(Number.NaN)).toBe("");
    expect(formatCoordinates(55.7558, 37.6173)).toBe("55.7558, 37.6173");
    expect(formatCoordinates(-33.8688, -151.2093)).toBe("-33.8688, -151.2093");
    expect(formatCoordinates(null, null)).toBe("—");
    expect(formatCoordinates(91, 0)).toBe("—");
    expect(formatPlaceCoordinates(makePlace({ lat: null, lon: null }))).toBe("—");
    expect(formatPlaceCoordinates(null)).toBe("—");
  });
});

describe("tile templates and tile URLs", () => {
  it("rejects empty and unsafe templates", () => {
    expect(validateTileTemplate("")).toEqual({ ok: false, error: "tiles_url_empty" });
    expect(validateTileTemplate(null)).toEqual({ ok: false, error: "tiles_url_empty" });
    expect(validateTileTemplate("javascript:alert(1)")).toEqual({
      ok: false,
      error: "tiles_url_scheme",
    });
    expect(validateTileTemplate("data:text/html,<script>alert(1)</script>")).toEqual({
      ok: false,
      error: "tiles_url_scheme",
    });
    expect(validateTileTemplate("//tiles.example/{z}/{x}/{y}.png")).toEqual({
      ok: false,
      error: "tiles_url_scheme",
    });
    expect(validateTileTemplate("https://tiles.example/{z}/{x}.png")).toEqual({
      ok: false,
      error: "tiles_url_missing_placeholder",
    });
    expect(validateTileTemplate("https://tiles.example/{z}/{x}/{y}/{q}.png")).toEqual({
      ok: false,
      error: "tiles_url_unknown_placeholder",
    });
    expect(validateTileTemplate("https://tiles.example/{z}/{x}/{{y}}.png")).toEqual({
      ok: false,
      error: "tiles_url_unknown_placeholder",
    });
    expect(validateTileTemplate("https://tiles.example/{z}/{x}/{y}.png bad")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https://user:pass@tiles.example/{z}/{x}/{y}.png")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https:///{z}/{x}/{y}")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("http:///{z}/{x}/{y}.png")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https://?z={z}&x={x}&y={y}")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https://:8080/{z}/{x}/{y}.png")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https://[]/{z}/{x}/{y}.png")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https://[::1/{z}/{x}/{y}.png")).toEqual({
      ok: false,
      error: "tiles_url_invalid",
    });
    expect(validateTileTemplate("https://example.org/#{z}/{x}/{y}")).toEqual({
      ok: false,
      error: "tiles_url_missing_placeholder",
    });
    expect(validateTileTemplate("https://example.org/{z}/{x}/#{y}")).toEqual({
      ok: false,
      error: "tiles_url_missing_placeholder",
    });
    expect(validateTileTemplate("https://tiles.example/{z}/{x}/{y}.png#v=1")).toMatchObject({
      ok: true,
      value: { usesSubdomain: false, subdomains: ["a", "b", "c"] },
    });
    expect(validateTileTemplate("https://tiles.example/tile?z={z}&x={x}&y={y}#{s}")).toMatchObject({
      ok: true,
      value: { usesSubdomain: false, subdomains: ["a", "b", "c"] },
    });
    expect(validateTileTemplate("https://tiles.example/tile?z={z}&x={x}&y={y}")).toMatchObject({
      ok: true,
      value: { usesSubdomain: false, subdomains: ["a", "b", "c"] },
    });
    expect(validateTileTemplate("https://tiles.example/{z}/{x}/{y}.png")).toMatchObject({
      ok: true,
      value: { usesSubdomain: false, subdomains: ["a", "b", "c"] },
    });
    expect(validateTileTemplate("https://{s}.tiles.example/{z}/{x}/{y}.png")).toMatchObject({
      ok: true,
      value: { usesSubdomain: true },
    });
  });

  it("builds tile URLs with subdomains and rejects invalid requests", () => {
    const template = "https://{s}.tiles.example/{z}/{x}/{y}.png";
    expect(buildTileUrl(template, { x: 0, y: 0, z: 2 })).toBe("https://a.tiles.example/2/0/0.png");
    expect(buildTileUrl(template, { x: 1, y: 0, z: 2 })).toBe("https://b.tiles.example/2/1/0.png");
    expect(buildTileUrl(template, { x: 2, y: 0, z: 2 })).toBe("https://c.tiles.example/2/2/0.png");
    expect(buildTileUrl(template, { x: 3, y: 0, z: 2 })).toBe("https://a.tiles.example/2/3/0.png");
    expect(buildTileUrl("", { x: 0, y: 0, z: 2 })).toBeNull();
    expect(buildTileUrl(null, { x: 0, y: 0, z: 2 })).toBeNull();
    expect(buildTileUrl(template, { x: 4, y: 0, z: 2 })).toBeNull();
    expect(buildTileUrl(template, { x: -1, y: 0, z: 2 })).toBeNull();
    expect(buildTileUrl(template, { x: 0, y: 0, z: 0 })).toBeNull();
    expect(buildTileUrl(template, { x: 0, y: 0, z: 20 })).toBeNull();
    expect(buildTileUrl("https://example.org/#{z}/{x}/{y}", { x: 0, y: 0, z: 2 })).toBeNull();
    expect(buildTileUrl("https://tiles.example/{z}/{x}.png", { x: 0, y: 0, z: 2 })).toBeNull();
  });

  it("converts coordinates to tiles including poles, meridian and negative values", () => {
    expect(latLonToTile(0, 0, 2)).toEqual({ x: 2, y: 2, z: 2 });
    expect(latLonToTile(90, 0, 2)?.y).toBe(0);
    expect(latLonToTile(-90, 0, 2)?.y).toBe(3);
    expect(latLonToTile(0, -180, 2)?.x).toBe(0);
    expect(latLonToTile(0, 180, 2)?.x).toBe(3);
    expect(latLonToTile(-33.8688, -151.2093, 4)).toEqual({ x: 1, y: 9, z: 4 });
    expect(latLonToTile(91, 0, 2)).toBeNull();
    expect(latLonToTile(0, 181, 2)).toBeNull();
    expect(latLonToTile(0, 0, 0)).toBeNull();
  });

  it("computes tile centers that round-trip back to the tile", () => {
    const center = tileCenterCoordinates(1, 1, 2);
    expect(center).not.toBeNull();
    if (!center) {
      return;
    }
    expect(center.lon).toBe(-45);
    expect(latLonToTile(center.lat, center.lon, 2)).toEqual({ x: 1, y: 1, z: 2 });
    expect(tileCenterCoordinates(-1, 0, 2)).toBeNull();
    expect(tileCenterCoordinates(4, 0, 2)).toBeNull();
    expect(tileCenterCoordinates(0, 0, 0)).toBeNull();
  });

  it("computes pointer click coordinates inside a tile and clamps offsets", () => {
    const center = tileCenterCoordinates(1, 1, 2);
    expect(tilePointCoordinates(1, 1, 2, 0.5, 0.5)).toEqual(center);
    expect(tilePointCoordinates(2, 2, 2, 0, 0)).toEqual({ lat: 0, lon: 0 });
    expect(tilePointCoordinates(1, 1, 2, 1, 1)).toEqual({ lat: 0, lon: 0 });
    const topLeft = tilePointCoordinates(1, 1, 2, 0.25, 0.25);
    const bottomRight = tilePointCoordinates(1, 1, 2, 0.75, 0.75);
    expect(topLeft).not.toEqual(center);
    expect(bottomRight).not.toEqual(center);
    expect(topLeft).not.toEqual(bottomRight);
    if (!topLeft || !bottomRight) {
      return;
    }
    expect(topLeft.lat).toBeGreaterThan(bottomRight.lat);
    expect(topLeft.lon).toBeLessThan(bottomRight.lon);
    expect(latLonToTile(topLeft.lat, topLeft.lon, 2)).toEqual({ x: 1, y: 1, z: 2 });
    expect(latLonToTile(bottomRight.lat, bottomRight.lon, 2)).toEqual({ x: 1, y: 1, z: 2 });
    expect(tilePointCoordinates(1, 1, 2, -0.5, 1.5)).toEqual(tilePointCoordinates(1, 1, 2, 0, 1));
    expect(tilePointCoordinates(1, 1, 2, Number.NaN, 0.5)).toBeNull();
    expect(tilePointCoordinates(1, 1, 2, 0.5, Number.POSITIVE_INFINITY)).toBeNull();
    expect(tilePointCoordinates(-1, 0, 2, 0.5, 0.5)).toBeNull();
    expect(tilePointCoordinates(0, 0, 0, 0.5, 0.5)).toBeNull();
  });

  it("builds 3x3 and 5x5 grids and supports clamping at the edges", () => {
    const template = "https://{s}.tiles.example/{z}/{x}/{y}.png";
    const grid = buildTileGrid(template, 55.7558, 37.6173, { zoom: 12 });
    expect(grid.available).toBe(true);
    expect(grid.rows).toBe(3);
    expect(grid.columns).toBe(3);
    expect(grid.tiles).toHaveLength(9);
    expect(new Set(grid.tiles.map((tile) => tile.key)).size).toBe(9);
    expect(grid.tiles.every((tile) => tile.url.startsWith("https://"))).toBe(true);
    const large = buildTileGrid(template, 55.7558, 37.6173, { zoom: 12, gridSize: 5 });
    expect(large.tiles).toHaveLength(25);
    const pole = buildTileGrid(template, 90, 180, { zoom: 1, gridSize: 3 });
    expect(pole.available).toBe(true);
    expect(pole.tiles).toHaveLength(9);
    expect(pole.tiles.every((tile) => tile.y >= 0)).toBe(true);
    expect(pole.tiles.every((tile) => tile.x >= 0 && tile.x < 2)).toBe(true);
  });

  it("does not produce tiles for empty or invalid tilesUrl and invalid coordinates", () => {
    expect(buildTileGrid("", 55.75, 37.61).available).toBe(false);
    expect(buildTileGrid("", 55.75, 37.61).tiles).toEqual([]);
    expect(buildTileGrid(null, 55.75, 37.61).available).toBe(false);
    expect(buildTileGrid("javascript:alert(1)", 55.75, 37.61).available).toBe(false);
    expect(buildTileGrid("https://tiles.example/{z}/{x}/{y}.png", null, null).reason).toBe(
      "coordinates_required",
    );
    expect(buildTileGrid("https://tiles.example/{z}/{x}/{y}.png", 95, 0).available).toBe(false);
    expect(buildTileGrid("https://tiles.example/{z}/{x}/{y}.png", 0, 0, { zoom: 99 }).zoom).toBe(
      19,
    );
    expect(clampMapZoom(Number.NaN)).toBe(12);
  });

  it("resolves map availability from maps config", () => {
    const enabledConfig: MapsConfigDto = {
      enabled: true,
      geocoderEnabled: false,
      tilesUrl: "https://tiles.example/{z}/{x}/{y}.png",
    };
    expect(resolveMapAvailability(null)).toEqual({
      available: false,
      enabled: false,
      template: null,
      reason: "config_unavailable",
    });
    expect(
      resolveMapAvailability({ ...enabledConfig, enabled: false, tilesUrl: "https://x/{z}" }),
    ).toEqual({
      available: false,
      enabled: false,
      template: null,
      reason: "maps_disabled",
    });
    expect(resolveMapAvailability({ ...enabledConfig, tilesUrl: "" })).toEqual({
      available: false,
      enabled: true,
      template: null,
      reason: "tiles_url_empty",
    });
    expect(resolveMapAvailability(enabledConfig)).toMatchObject({
      available: true,
      enabled: true,
      reason: null,
    });
  });
});

describe("place forms and payloads", () => {
  it("validates place form fields", () => {
    expect(validatePlaceFormDraft(emptyPlaceFormDraft())).toEqual({
      ok: false,
      error: "place_name_required",
      field: "name",
    });
    expect(validatePlaceFormDraft({ ...emptyPlaceFormDraft(), name: "x".repeat(201) })).toEqual({
      ok: false,
      error: "place_name_too_long",
      field: "name",
    });
    expect(
      validatePlaceFormDraft({
        name: "Офис",
        address: "x".repeat(501),
        lat: "",
        lon: "",
      }),
    ).toEqual({ ok: false, error: "place_address_too_long", field: "address" });
    expect(validatePlaceFormDraft({ name: "Офис", address: "", lat: "55.75", lon: "" })).toEqual({
      ok: false,
      error: "coordinates_incomplete",
      field: "lon",
    });
    expect(validatePlaceFormDraft({ name: "Офис", address: "", lat: "91", lon: "0" })).toEqual({
      ok: false,
      error: "latitude_invalid",
      field: "lat",
    });
    expect(
      validatePlaceFormDraft({
        name: " Офис ",
        address: " ул. Тестовая, 1 ",
        lat: "55.7558004",
        lon: "37.6173004",
      }),
    ).toEqual({
      ok: true,
      value: {
        name: "Офис",
        address: "ул. Тестовая, 1",
        lat: 55.7558,
        lon: 37.6173,
      },
    });
    expect(validatePlaceFormDraft({ name: "Офис", address: "   ", lat: "", lon: "" })).toEqual({
      ok: true,
      value: { name: "Офис", address: null, lat: null, lon: null },
    });
  });

  it("builds create and minimal update payloads", () => {
    const validated = {
      name: "Офис",
      address: "ул. Тестовая, 1",
      lat: 55.7558,
      lon: 37.6173,
    };
    expect(buildCreatePlacePayload(validated)).toEqual(validated);
    const place = makePlace();
    expect(buildUpdatePlacePayload(place, validated)).toEqual({});
    expect(buildUpdatePlacePayload(place, { ...validated, name: "Новый офис" })).toEqual({
      name: "Новый офис",
    });
    expect(buildUpdatePlacePayload(place, { ...validated, address: null })).toEqual({
      address: null,
    });
    expect(buildUpdatePlacePayload(place, { ...validated, lat: 0, lon: 0 })).toEqual({
      lat: 0,
      lon: 0,
    });
    expect(
      buildUpdatePlacePayload(makePlace({ lat: null, lon: null }), {
        ...validated,
        lat: 0,
        lon: 0,
      }),
    ).toEqual({ lat: 0, lon: 0 });
    expect(placeFormFromPlace(place)).toEqual({
      name: "Офис",
      address: "ул. Тестовая, 1",
      lat: "55.7558",
      lon: "37.6173",
    });
    expect(placeFormFromPlace(makePlace({ address: null, lat: null, lon: null }))).toEqual({
      name: "Офис",
      address: "",
      lat: "",
      lon: "",
    });
    const highPrecisionPlace = makePlace({ lat: 55.75581234, lon: 37.61739876 });
    const highPrecisionDraft = placeFormFromPlace(highPrecisionPlace);
    expect(highPrecisionDraft).toEqual({
      name: "Офис",
      address: "ул. Тестовая, 1",
      lat: "55.75581234",
      lon: "37.61739876",
    });
    const renamed = validatePlaceFormDraft({ ...highPrecisionDraft, name: "Переименовано" });
    expect(renamed.ok).toBe(true);
    if (renamed.ok) {
      expect(buildUpdatePlacePayload(highPrecisionPlace, renamed.value)).toEqual({
        name: "Переименовано",
      });
      expect(
        buildUpdatePlacePayload(highPrecisionPlace, renamed.value, highPrecisionDraft),
      ).toEqual({
        name: "Переименовано",
      });
      expect(
        buildUpdatePlacePayload(highPrecisionPlace, renamed.value, {
          lat: "55.755812",
          lon: "37.61739876",
        }),
      ).toEqual({
        name: "Переименовано",
        lat: 55.755812,
      });
    }
    const tinyPlace = makePlace({ lat: 0.0000001, lon: -0.0000002 });
    const tinyDraft = placeFormFromPlace(tinyPlace);
    expect(tinyDraft.lat).toBe("0.0000001");
    expect(tinyDraft.lon).toBe("-0.0000002");
    const tinyValidated = validatePlaceFormDraft({ ...tinyDraft, name: "Микро" });
    expect(tinyValidated.ok).toBe(true);
    if (tinyValidated.ok) {
      expect(buildUpdatePlacePayload(tinyPlace, tinyValidated.value, tinyDraft)).toEqual({
        name: "Микро",
      });
    }
    const ultraSmallPlace = makePlace({ lat: 1e-21, lon: -1.5e-20 });
    const ultraSmallDraft = placeFormFromPlace(ultraSmallPlace);
    expect(ultraSmallDraft.lat).toBe("0.000000000000000000001");
    expect(ultraSmallDraft.lon).toBe("-0.000000000000000000015");
    const ultraSmallValidated = validatePlaceFormDraft({ ...ultraSmallDraft, name: "Нано" });
    expect(ultraSmallValidated.ok).toBe(true);
    if (ultraSmallValidated.ok) {
      expect(
        buildUpdatePlacePayload(ultraSmallPlace, ultraSmallValidated.value, ultraSmallDraft),
      ).toEqual({
        name: "Нано",
      });
      expect(
        buildUpdatePlacePayload(ultraSmallPlace, ultraSmallValidated.value, {
          lat: "0",
          lon: ultraSmallDraft.lon,
        }),
      ).toEqual({
        name: "Нано",
        lat: 0,
      });
    }
    const largeCoordDraft = placeFormFromPlace(makePlace({ lat: 1e21, lon: -1e21 }));
    expect(largeCoordDraft.lat).toBe("1000000000000000000000");
    expect(largeCoordDraft.lon).toBe("-1000000000000000000000");
  });

  it("validates task location drafts and formats payloads", () => {
    expect(
      taskLocationDraftFromTask({
        placeId: null,
        address: null,
        latitude: null,
        longitude: null,
      }),
    ).toEqual({
      placeId: "",
      address: "",
      latitude: "",
      longitude: "",
    });
    expect(
      taskLocationDraftFromTask({
        placeId: "p-1",
        address: "Адрес",
        latitude: -33.8688,
        longitude: 151.2093,
      }),
    ).toEqual({
      placeId: "p-1",
      address: "Адрес",
      latitude: "-33.8688",
      longitude: "151.2093",
    });
    expect(validateTaskLocationDraft(emptyTaskLocationDraft())).toEqual({
      ok: true,
      value: { placeId: null, address: null, latitude: null, longitude: null },
    });
    expect(
      validateTaskLocationDraft({
        placeId: " p-1 ",
        address: " ул. Ленина ",
        latitude: "55.75",
        longitude: "37.61",
      }),
    ).toEqual({
      ok: true,
      value: {
        placeId: "p-1",
        address: "ул. Ленина",
        latitude: 55.75,
        longitude: 37.61,
      },
    });
    expect(
      validateTaskLocationDraft({
        placeId: "",
        address: "",
        latitude: "55.75",
        longitude: "",
      }),
    ).toEqual({ ok: false, error: "coordinates_incomplete", field: "longitude" });
    expect(
      validateTaskLocationDraft({
        placeId: "",
        address: "",
        latitude: "-91",
        longitude: "0",
      }),
    ).toEqual({ ok: false, error: "latitude_invalid", field: "latitude" });
    const emptyValidated = { placeId: null, address: null, latitude: null, longitude: null };
    expect(buildTaskLocationPayload(emptyValidated)).toEqual(emptyValidated);

    const highPrecisionTask = {
      placeId: "p-1",
      address: "Адрес",
      latitude: 55.75581234,
      longitude: 37.61739876,
    };
    const taskDraft = taskLocationDraftFromTask(highPrecisionTask);
    expect(taskDraft).toEqual({
      placeId: "p-1",
      address: "Адрес",
      latitude: "55.75581234",
      longitude: "37.61739876",
    });
    const unchangedLocation = validateTaskLocationDraft(taskDraft);
    expect(unchangedLocation.ok).toBe(true);
    if (unchangedLocation.ok) {
      expect(buildTaskLocationPayload(unchangedLocation.value, highPrecisionTask)).toEqual({});
      expect(
        buildTaskLocationPayload(unchangedLocation.value, highPrecisionTask, taskDraft),
      ).toEqual({});
      expect(
        buildTaskLocationPayload(unchangedLocation.value, highPrecisionTask, {
          latitude: "55.755812",
          longitude: "37.61739876",
        }),
      ).toEqual({
        latitude: 55.755812,
      });
    }
    const ultraSmallTask = {
      placeId: "p-1",
      address: "Адрес",
      latitude: 1e-21,
      longitude: -1.5e-20,
    };
    const ultraSmallTaskDraft = taskLocationDraftFromTask(ultraSmallTask);
    expect(ultraSmallTaskDraft).toEqual({
      placeId: "p-1",
      address: "Адрес",
      latitude: "0.000000000000000000001",
      longitude: "-0.000000000000000000015",
    });
    const ultraSmallTaskValidated = validateTaskLocationDraft(ultraSmallTaskDraft);
    expect(ultraSmallTaskValidated.ok).toBe(true);
    if (ultraSmallTaskValidated.ok) {
      expect(
        buildTaskLocationPayload(
          ultraSmallTaskValidated.value,
          ultraSmallTask,
          ultraSmallTaskDraft,
        ),
      ).toEqual({});
      expect(
        buildTaskLocationPayload(ultraSmallTaskValidated.value, ultraSmallTask, {
          latitude: "0",
          longitude: ultraSmallTaskDraft.longitude,
        }),
      ).toEqual({
        latitude: 0,
      });
    }
    const clearedLocation = validateTaskLocationDraft(emptyTaskLocationDraft());
    expect(clearedLocation.ok).toBe(true);
    if (clearedLocation.ok) {
      expect(
        buildTaskLocationPayload(clearedLocation.value, highPrecisionTask, {
          latitude: "",
          longitude: "",
        }),
      ).toEqual({
        placeId: null,
        address: null,
        latitude: null,
        longitude: null,
      });
    }
  });
});

describe("geocoder results", () => {
  const result: GeocodeResultDto = {
    name: "Москва",
    address: "Москва, Россия",
    lat: 55.7558,
    lon: 37.6173,
  };

  it("normalizes search and reverse payloads and drops malformed entries", () => {
    expect(normalizeGeocodeResult({ name: " ", lat: 0, lon: 0 })).toBeNull();
    expect(normalizeGeocodeResult({ name: "A", lat: 91, lon: 0 })).toBeNull();
    expect(normalizeGeocodeResult({ name: "A", lat: "bad", lon: 0 })).toBeNull();
    expect(
      normalizeGeocodeResult({ name: " Москва ", address: " ", lat: 55.75, lon: 37.61 }),
    ).toEqual({
      name: "Москва",
      address: null,
      lat: 55.75,
      lon: 37.61,
    });
    const results = normalizeGeocodeResults({
      results: [
        { name: "Москва", address: "Москва, Россия", lat: 55.7558, lon: 37.6173 },
        { name: "Москва", address: "Дубль", lat: 55.7558, lon: 37.6173 },
        { name: "", lat: 0, lon: 0 },
        { name: "Плохая", lat: 100, lon: 0 },
      ],
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.name).toBe("Москва");
    expect(normalizeGeocodeResults([result])).toHaveLength(1);
    expect(normalizeGeocodeResults({})).toEqual([]);
    expect(normalizeGeocodeResults(null)).toEqual([]);
    expect(normalizeReverseResult({ result })).toEqual(result);
    expect(normalizeReverseResult(result)).toEqual(result);
    expect(normalizeReverseResult({ result: null })).toBeNull();
    expect(normalizeReverseResult({ result: { name: "A", lat: "no", lon: 0 } })).toBeNull();
    expect(normalizeReverseResult(null)).toBeNull();
  });

  it("applies geocoder results to place and task drafts", () => {
    const draft = emptyPlaceFormDraft();
    expect(applyGeocodeResultToDraft(draft, result)).toEqual({
      name: "Москва",
      address: "Москва, Россия",
      lat: "55.7558",
      lon: "37.6173",
    });
    expect(
      applyGeocodeResultToDraft({ ...draft, address: "Старый" }, { ...result, address: null }),
    ).toEqual({
      name: "Москва",
      address: "Москва",
      lat: "55.7558",
      lon: "37.6173",
    });
    expect(
      applyGeocodeResultToDraft(
        { ...draft, name: "Старое место", address: "Старый адрес" },
        { name: "Кремль", address: null, lat: 55.752, lon: 37.6175 },
      ),
    ).toEqual({
      name: "Кремль",
      address: "Кремль",
      lat: "55.752",
      lon: "37.6175",
    });
    expect(
      applyReverseGeocodeToDraft({ ...draft, name: "Мой офис" }, { ...result, address: null }),
    ).toEqual({
      name: "Мой офис",
      address: "Москва",
      lat: "55.7558",
      lon: "37.6173",
    });
    expect(applyReverseGeocodeToDraft(draft, result).name).toBe("Москва");
    expect(
      applyGeocodeResultToTaskLocationDraft(
        { placeId: "p-1", address: "", latitude: "", longitude: "" },
        result,
      ),
    ).toEqual({
      placeId: "p-1",
      address: "Москва, Россия",
      latitude: "55.7558",
      longitude: "37.6173",
    });
    expect(
      applyGeocodeResultToTaskLocationDraft(emptyTaskLocationDraft(), {
        ...result,
        address: null,
      }),
    ).toMatchObject({ address: "Москва" });
    // Simulates a late reverse-geocode update after the user detached placeId without changing coords.
    const latestTaskDraft = {
      title: "Доставка",
      placeId: "",
      address: "Старый адрес",
      latitude: "55.7558",
      longitude: "37.6173",
    };
    expect(applyGeocodeResultToTaskLocationDraft(latestTaskDraft, result)).toEqual({
      title: "Доставка",
      placeId: "",
      address: "Москва, Россия",
      latitude: "55.7558",
      longitude: "37.6173",
    });
  });

  it("validates search input and formats errors and labels", () => {
    expect(validateGeocodeSearchInput("  ")).toEqual({
      ok: false,
      error: "geocode_query_required",
    });
    expect(validateGeocodeSearchInput(" Москва ", 10)).toEqual({
      ok: true,
      q: "Москва",
      limit: 10,
    });
    expect(validateGeocodeSearchInput("Москва")).toEqual({ ok: true, q: "Москва", limit: 5 });
    expect(validateGeocodeSearchInput("Москва", 21)).toEqual({
      ok: false,
      error: "geocode_limit_invalid",
    });
    expect(geocodeErrorMessage(new ApiError(503, "maps_disabled"))).toContain("геокодер");
    expect(geocodeErrorMessage(new ApiError(502, "geocoder_unavailable"))).toContain("недоступен");
    expect(geocodeErrorMessage(new ApiError(400, "invalid_input"))).toBe(
      "Проверьте введённые данные.",
    );
    expect(geocodeResultLabel(result)).toBe("Москва — Москва, Россия");
    expect(geocodeResultLabel({ ...result, address: null })).toBe("Москва");
    expect(geocodeTaskAddress(result)).toBe("Москва, Россия");
    expect(geocodeTaskAddress({ ...result, address: null })).toBe("Москва");
    expect(geocodeEmptyMessage.length).toBeGreaterThan(0);
  });

  it("rejects stale or invalidated reverse-geocode responses", () => {
    const requested = { lat: 55.7558, lon: 37.6173 };
    const base = {
      requestId: 2,
      activeRequestId: 2,
      mounted: true,
      disabled: false,
      geocoderAvailable: true,
      requested,
      current: requested,
    };
    expect(canApplyReverseGeocode(base)).toBe(true);
    expect(canApplyReverseGeocode({ ...base, activeRequestId: 3 })).toBe(false);
    expect(canApplyReverseGeocode({ ...base, mounted: false })).toBe(false);
    expect(canApplyReverseGeocode({ ...base, disabled: true })).toBe(false);
    expect(canApplyReverseGeocode({ ...base, geocoderAvailable: false })).toBe(false);
    expect(canApplyReverseGeocode({ ...base, current: null })).toBe(false);
    expect(canApplyReverseGeocode({ ...base, current: { lat: 59.93, lon: 30.33 } })).toBe(false);
    expect(canApplyReverseGeocode({ ...base, current: { lat: 55.7558, lon: 37.6174 } })).toBe(
      false,
    );
  });
});

describe("place list helpers", () => {
  const places = [
    makePlace({ id: "1", name: "Офис", address: "ул. Тверская, 1" }),
    makePlace({
      id: "2",
      name: "Склад",
      address: "Московская область, Химки",
      lat: null,
      lon: null,
    }),
  ];

  it("filters places locally by name and address", () => {
    expect(filterPlaces(places, "")).toHaveLength(2);
    expect(filterPlaces(places, "офис").map((place) => place.id)).toEqual(["1"]);
    expect(filterPlaces(places, "ХИМКИ").map((place) => place.id)).toEqual(["2"]);
    expect(filterPlaces(places, "нет такого")).toEqual([]);
  });

  it("reconciles selected place with filtered and paginated results", () => {
    const dataset = [
      makePlace({ id: "1", name: "Офис 1", address: "ул. Тверская, 1" }),
      makePlace({ id: "2", name: "Офис 2", address: "ул. Тверская, 2" }),
      makePlace({ id: "3", name: "Склад", address: "Химки" }),
    ];
    const page1 = paginateFilteredPlaces(dataset, "офис", 0, 1);
    expect(page1.filtered.map((place) => place.id)).toEqual(["1", "2"]);
    expect(page1.visible.map((place) => place.id)).toEqual(["1"]);
    expect(resolveSelectedPlace(dataset[0] ?? null, page1.visible)?.id).toBe("1");

    const page2 = paginateFilteredPlaces(dataset, "офис", 1, 1);
    expect(page2.visible.map((place) => place.id)).toEqual(["2"]);
    expect(resolveSelectedPlace(dataset[0] ?? null, page2.visible)?.id).toBe("2");

    const outOfRange = paginateFilteredPlaces(dataset, "офис", 10, 1);
    expect(outOfRange.offset).toBe(1);
    expect(outOfRange.visible.map((place) => place.id)).toEqual(["2"]);

    const narrowed = paginateFilteredPlaces(dataset, "склад", 0, 1);
    expect(resolveSelectedPlace(dataset[0] ?? null, narrowed.visible)?.id).toBe("3");

    const empty = paginateFilteredPlaces(dataset, "не найдено", 0, 20);
    expect(empty.offset).toBe(0);
    expect(empty.visible).toEqual([]);
    expect(resolveSelectedPlace(dataset[0] ?? null, empty.visible)).toBeNull();
  });

  it("builds list queries and summaries", () => {
    expect(buildPlacesQuery({ limit: 20, offset: 40 }).toString()).toBe("limit=20&offset=40");
    expect(buildPlacesQuery().toString()).toBe("limit=50");
    expect(hasMorePlaces(20, 21)).toBe(true);
    expect(hasMorePlaces(20, 20)).toBe(false);
    expect(placeSummary(makePlace())).toBe("ул. Тестовая, 1 · 55.7558, 37.6173");
    expect(placeSummary(makePlace({ lat: null, lon: null }))).toBe("ул. Тестовая, 1");
    expect(placeSummary(makePlace({ address: null }))).toBe("55.7558, 37.6173");
    expect(placeSummary(makePlace({ address: null, lat: null, lon: null }))).toBe(
      "Адрес и координаты не указаны",
    );
    expect(placeSummary(makePlace({ address: null, lat: 91, lon: 0 }))).toBe(
      "Адрес и координаты не указаны",
    );
    expect(placeSummary(makePlace({ lat: 91, lon: 0 }))).toBe("ул. Тестовая, 1");
    expect(canEditPlace(makePlace({ createdBy: "u-1" }), "u-1", "member")).toBe(true);
    expect(canEditPlace(makePlace({ createdBy: "u-2" }), "u-1", "member")).toBe(false);
    expect(canEditPlace(makePlace({ createdBy: "u-2" }), "u-1", "admin")).toBe(true);
    expect(canEditPlace(makePlace({ createdBy: "u-2" }), "u-1", "owner")).toBe(true);
    expect(canEditPlace(makePlace({ createdBy: "u-1" }), "u-1", "guest")).toBe(false);
    expect(canEditPlace(makePlace({ createdBy: "u-2" }), "u-1", null)).toBe(false);
  });

  it("normalizes explicit search submission and resets pagination", () => {
    expect(normalizePlaceSearchQuery("  Офис  ")).toBe("Офис");
    expect(normalizePlaceSearchQuery("   ")).toBe("");
    expect(normalizePlaceSearchQuery("")).toBe("");
    expect(applyPlaceSearchDraft("  Офис  ")).toEqual({ search: "Офис", offset: 0 });
    expect(applyPlaceSearchDraft("   ")).toEqual({ search: "", offset: 0 });
  });

  it("loads place tasks for the active place without waiting for explicit selection", () => {
    expect(shouldLoadPlaceTasks("p-1", "p-1")).toBe(true);
    expect(shouldLoadPlaceTasks("p-1", null)).toBe(true);
    expect(shouldLoadPlaceTasks("p-1", "p-2")).toBe(true);
    expect(shouldLoadPlaceTasks(null, null)).toBe(false);
    expect(shouldLoadPlaceTasks(null, "p-1")).toBe(false);
  });

  it("computes the page offset containing a newly created place", () => {
    const created = makePlace({ id: "p-45", name: "Место 45" });
    const dataset = [
      ...Array.from({ length: 44 }, (_, index) =>
        makePlace({ id: `p-${index + 1}`, name: `Место ${index + 1}` }),
      ),
      created,
    ];
    expect(findPlacePageOffset(dataset, "p-1", 20)).toBe(0);
    expect(findPlacePageOffset(dataset, "p-20", 20)).toBe(0);
    expect(findPlacePageOffset(dataset, "p-21", 20)).toBe(20);
    const offset = findPlacePageOffset(dataset, created.id, 20);
    expect(offset).toBe(40);
    const view = paginateFilteredPlaces(dataset, "", offset, 20);
    expect(view.offset).toBe(40);
    expect(view.visible.map((place) => place.id)).toContain(created.id);
    expect(resolveSelectedPlace(created, view.visible)?.id).toBe(created.id);
    expect(findPlacePageOffset(dataset, "missing", 20)).toBe(0);
  });

  it("fetches all paginated places beyond the single-page limit and deduplicates", async () => {
    const calls: Array<{ limit: number; offset: number }> = [];
    const dataset = Array.from({ length: 105 }, (_, index) =>
      makePlace({ id: `p-${index + 1}`, name: `Место ${index + 1}` }),
    );
    const loaded = await fetchAllPaginatedPlaces(async (limit, offset) => {
      calls.push({ limit, offset });
      if (offset === 100) {
        return {
          places: dataset.slice(99),
          total: dataset.length,
        };
      }
      return {
        places: dataset.slice(offset, offset + limit),
        total: dataset.length,
      };
    });
    expect(calls).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(loaded).toHaveLength(105);
    expect(loaded[104]?.id).toBe("p-105");
  });

  it("stops fetching places on empty page and clamps page size", async () => {
    const calls: Array<{ limit: number; offset: number }> = [];
    const loaded = await fetchAllPaginatedPlaces(async (limit, offset) => {
      calls.push({ limit, offset });
      return { places: [], total: 10 };
    }, 500);
    expect(calls).toEqual([{ limit: 100, offset: 0 }]);
    expect(loaded).toEqual([]);
  });
});
