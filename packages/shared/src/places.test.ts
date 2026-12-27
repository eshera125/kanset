import { describe, expect, it } from "vitest";
import {
  GEOCODE_LIMIT_DEFAULT,
  GEOCODE_LIMIT_MAX,
  PLACE_ADDRESS_MAX_LENGTH,
  PLACE_NAME_MAX_LENGTH,
  validateCoordinatePair,
  validateGeocodeLatitude,
  validateGeocodeLimit,
  validateGeocodeLongitude,
  validateGeocodeQuery,
  validateLatitude,
  validateLongitude,
  validatePlaceAddress,
  validatePlaceCoordinates,
  validatePlaceId,
  validatePlaceName,
  type GeocodeResultDto,
  type MapsConfigDto,
  type PlaceDto,
} from "./places";
import { validateTaskAddress, validateTaskCoordinates, validateTaskPlaceId } from "./tasks";
import { validateViewFilters } from "./views";

describe("place validators", () => {
  it("validates names, addresses and ids", () => {
    expect(validatePlaceName("  Office  ")).toEqual({ ok: true, value: "Office" });
    expect(validatePlaceName("   ").ok).toBe(false);
    expect(validatePlaceName(42).ok).toBe(false);
    expect(validatePlaceName("a".repeat(PLACE_NAME_MAX_LENGTH + 1)).ok).toBe(false);
    expect(validatePlaceAddress(undefined)).toEqual({ ok: true, value: null });
    expect(validatePlaceAddress("  Main st 1 ")).toEqual({ ok: true, value: "Main st 1" });
    expect(validatePlaceAddress("   ")).toEqual({ ok: true, value: null });
    expect(validatePlaceAddress("a".repeat(PLACE_ADDRESS_MAX_LENGTH + 1)).ok).toBe(false);
    expect(validatePlaceAddress(12).ok).toBe(false);
    expect(validatePlaceId("  pl1 ")).toEqual({ ok: true, value: "pl1" });
    expect(validatePlaceId("").ok).toBe(false);
    expect(validatePlaceId("a".repeat(101)).ok).toBe(false);
  });

  it("validates coordinates, pairs and geocoder inputs", () => {
    expect(validateLatitude(55.75)).toEqual({ ok: true, value: 55.75 });
    expect(validateLatitude(null)).toEqual({ ok: true, value: null });
    expect(validateLatitude(-90)).toEqual({ ok: true, value: -90 });
    expect(validateLatitude(90.1).ok).toBe(false);
    expect(validateLatitude(Number.NaN).ok).toBe(false);
    expect(validateLatitude("55").ok).toBe(false);
    expect(validateLongitude(37.62)).toEqual({ ok: true, value: 37.62 });
    expect(validateLongitude(181).ok).toBe(false);
    expect(validateCoordinatePair(null, null).ok).toBe(true);
    expect(validateCoordinatePair(10, null).ok).toBe(false);
    expect(validateCoordinatePair(null, 20).ok).toBe(false);
    expect(validatePlaceCoordinates(55.75, 37.62)).toEqual({
      ok: true,
      value: { lat: 55.75, lon: 37.62 },
    });
    expect(validatePlaceCoordinates(undefined, undefined)).toEqual({
      ok: true,
      value: { lat: null, lon: null },
    });
    expect(validatePlaceCoordinates(55.75, null).ok).toBe(false);
    expect(validateGeocodeQuery("  Red Square ")).toEqual({ ok: true, value: "Red Square" });
    expect(validateGeocodeQuery("").ok).toBe(false);
    expect(validateGeocodeQuery("a".repeat(201)).ok).toBe(false);
    expect(validateGeocodeLimit(undefined)).toEqual({ ok: true, value: GEOCODE_LIMIT_DEFAULT });
    expect(validateGeocodeLimit("10")).toEqual({ ok: true, value: 10 });
    expect(validateGeocodeLimit(0).ok).toBe(false);
    expect(validateGeocodeLimit(GEOCODE_LIMIT_MAX + 1).ok).toBe(false);
    expect(validateGeocodeLimit("abc").ok).toBe(false);
    expect(validateGeocodeLatitude("55.75")).toEqual({ ok: true, value: 55.75 });
    expect(validateGeocodeLatitude("91").ok).toBe(false);
    expect(validateGeocodeLongitude("-37.5")).toEqual({ ok: true, value: -37.5 });
    expect(validateGeocodeLongitude("181").ok).toBe(false);
  });

  it("extends task validators for placeId, address and coordinates", () => {
    expect(validateTaskPlaceId(undefined)).toEqual({ ok: true, value: null });
    expect(validateTaskPlaceId("  ")).toEqual({ ok: true, value: null });
    expect(validateTaskPlaceId(" pl1 ")).toEqual({ ok: true, value: "pl1" });
    expect(validateTaskPlaceId(12).ok).toBe(false);
    expect(validateTaskAddress(undefined)).toEqual({ ok: true, value: null });
    expect(validateTaskAddress("  ")).toEqual({ ok: true, value: null });
    expect(validateTaskAddress("Main 1")).toEqual({ ok: true, value: "Main 1" });
    expect(validateTaskCoordinates(55.75, 37.62)).toEqual({
      ok: true,
      value: { latitude: 55.75, longitude: 37.62 },
    });
    expect(validateTaskCoordinates(null, null).ok).toBe(true);
    expect(validateTaskCoordinates(55.75, null).ok).toBe(false);
  });

  it("accepts placeId filters in saved view filters", () => {
    const result = validateViewFilters({ placeId: "pl1", title: "ignored" });
    expect(result.ok).toBe(false);
    expect(validateViewFilters({ placeId: "pl1" })).toEqual({
      ok: true,
      value: { placeId: "pl1" },
    });
  });

  it("models place, map config and geocode DTO types", () => {
    const place: PlaceDto = {
      id: "pl1",
      workspaceId: "w1",
      name: "Office",
      address: "Main 1",
      lat: 55.75,
      lon: 37.62,
      createdBy: "u1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const maps: MapsConfigDto = { enabled: true, geocoderEnabled: true, tilesUrl: null };
    const result: GeocodeResultDto = {
      name: "Office",
      address: "Main 1",
      lat: place.lat ?? 0,
      lon: place.lon ?? 0,
    };
    expect(maps.enabled).toBe(true);
    expect(result.name).toBe(place.name);
  });
});
