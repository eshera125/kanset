import { useEffect, useRef, useState } from "react";
import {
  GEOCODE_LIMIT_DEFAULT,
  GEOCODE_QUERY_MAX_LENGTH,
  type GeocodeResultDto,
  type MapsConfigDto,
} from "@kanset/shared";
import { api } from "../api";
import { describeApiError } from "../lib/errors";
import {
  canApplyReverseGeocode,
  geocodeEmptyMessage,
  geocodeErrorMessage,
  geocodeResultLabel,
  isValidCoordinates,
  normalizeGeocodeResults,
  normalizeReverseResult,
  reverseGeocodeEmptyMessage,
  validateGeocodeSearchInput,
  type Coordinates,
} from "../lib/places";
import { PlacesMap } from "./PlacesMap";

interface PlaceLocationPickerProps {
  config: MapsConfigDto | null;
  configLoading: boolean;
  configError: string | null;
  coordinates: Coordinates | null;
  disabled?: boolean;
  compactMap?: boolean;
  onCoordinatesChange: (coordinates: Coordinates) => void;
  onGeocodeResult: (result: GeocodeResultDto, kind: "search" | "reverse") => void;
}

export function PlaceLocationPicker({
  config,
  configLoading,
  configError,
  coordinates,
  disabled = false,
  compactMap = false,
  onCoordinatesChange,
  onGeocodeResult,
}: PlaceLocationPickerProps) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<GeocodeResultDto[]>([]);
  const [resultMessage, setResultMessage] = useState<string | null>(null);
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseMessage, setReverseMessage] = useState<string | null>(null);
  const geocoderAvailable = config?.geocoderEnabled === true;
  const currentLat = coordinates?.lat ?? null;
  const currentLon = coordinates?.lon ?? null;
  const mountedRef = useRef(true);
  const reverseRequestIdRef = useRef(0);
  const latestCoordinatesRef = useRef<Coordinates | null>(coordinates);
  const latestDisabledRef = useRef(disabled);
  const latestGeocoderAvailableRef = useRef(geocoderAvailable);
  latestCoordinatesRef.current = coordinates;
  latestDisabledRef.current = disabled;
  latestGeocoderAvailableRef.current = geocoderAvailable;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reverseRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    reverseRequestIdRef.current += 1;
    setReverseBusy(false);
    setReverseMessage(null);
  }, [currentLat, currentLon, disabled, geocoderAvailable]);

  const runSearch = async () => {
    if (disabled || searching || !geocoderAvailable) {
      return;
    }
    const validated = validateGeocodeSearchInput(query, GEOCODE_LIMIT_DEFAULT);
    if (!validated.ok) {
      setSearchError(describeApiError(400, validated.error));
      return;
    }
    setSearching(true);
    setSearchError(null);
    setResultMessage(null);
    try {
      const raw = await api.geocodeSearch(validated.q, validated.limit);
      const normalized = normalizeGeocodeResults(raw);
      setResults(normalized);
      if (normalized.length === 0) {
        setResultMessage(geocodeEmptyMessage);
      }
    } catch (caught) {
      setResults([]);
      setSearchError(geocodeErrorMessage(caught));
    } finally {
      setSearching(false);
    }
  };

  const runReverse = async () => {
    if (disabled || reverseBusy || !geocoderAvailable) {
      return;
    }
    if (!coordinates || !isValidCoordinates(coordinates)) {
      setReverseMessage("Сначала укажите корректные координаты.");
      return;
    }
    const requested: Coordinates = { lat: coordinates.lat, lon: coordinates.lon };
    const requestId = reverseRequestIdRef.current + 1;
    reverseRequestIdRef.current = requestId;
    const isActive = (): boolean =>
      canApplyReverseGeocode({
        requestId,
        activeRequestId: reverseRequestIdRef.current,
        mounted: mountedRef.current,
        disabled: latestDisabledRef.current,
        geocoderAvailable: latestGeocoderAvailableRef.current,
        requested,
        current: latestCoordinatesRef.current,
      });
    setReverseBusy(true);
    setReverseMessage(null);
    try {
      const raw = await api.geocodeReverse(requested.lat, requested.lon);
      if (!isActive()) {
        return;
      }
      const result = normalizeReverseResult(raw);
      if (!result) {
        setReverseMessage(reverseGeocodeEmptyMessage);
        return;
      }
      onGeocodeResult(result, "reverse");
    } catch (caught) {
      if (isActive()) {
        setReverseMessage(geocodeErrorMessage(caught));
      }
    } finally {
      if (mountedRef.current && reverseRequestIdRef.current === requestId) {
        setReverseBusy(false);
      }
    }
  };

  const selectResult = (result: GeocodeResultDto) => {
    reverseRequestIdRef.current += 1;
    setReverseBusy(false);
    setReverseMessage(null);
    onGeocodeResult(result, "search");
    setResults([]);
    setResultMessage(null);
    setSearchError(null);
  };

  return (
    <div className="place-location-picker">
      {configError ? (
        <p className="banner warning" role="status">
          {configError}
        </p>
      ) : null}
      {configLoading ? (
        <p className="muted small">Загрузка настроек карты…</p>
      ) : geocoderAvailable ? (
        <div className="place-geocoder" role="group" aria-label="Поиск адреса">
          <div className="place-geocoder-search" role="search">
            <label className="field">
              <span>Поиск адреса</span>
              <input
                type="search"
                value={query}
                maxLength={GEOCODE_QUERY_MAX_LENGTH}
                placeholder="Город, улица, дом"
                aria-label="Поиск адреса через геокодер"
                disabled={disabled || searching}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void runSearch();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="primary small"
              disabled={disabled || searching || query.trim().length === 0}
              onClick={() => void runSearch()}
            >
              {searching ? "Поиск…" : "Найти"}
            </button>
          </div>
          {searchError ? (
            <p className="field-error small" role="alert">
              {searchError}
            </p>
          ) : null}
          {resultMessage ? (
            <p className="muted small" role="status">
              {resultMessage}
            </p>
          ) : null}
          {results.length > 0 ? (
            <ul className="places-geocode-results" aria-label="Найденные адреса">
              {results.map((result, index) => (
                <li key={`${result.name}:${result.lat}:${result.lon}:${index}`}>
                  <button
                    type="button"
                    className="place-geocode-result"
                    disabled={disabled}
                    onClick={() => selectResult(result)}
                  >
                    {geocodeResultLabel(result)}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="place-geocoder-actions">
            <button
              type="button"
              className="ghost small"
              disabled={disabled || reverseBusy}
              onClick={() => void runReverse()}
            >
              {reverseBusy ? "Определение…" : "Определить адрес по координатам"}
            </button>
          </div>
          {reverseMessage ? (
            <p className="muted small" role="status">
              {reverseMessage}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="muted small">Поиск адреса недоступен: геокодер отключён на сервере.</p>
      )}
      {!configLoading ? (
        <PlacesMap
          config={config}
          lat={coordinates?.lat ?? null}
          lon={coordinates?.lon ?? null}
          onPickCoordinates={(next) => {
            if (!disabled) {
              onCoordinatesChange(next);
            }
          }}
          compact={compactMap}
          disabled={disabled}
          label="Карта выбора координат"
        />
      ) : null}
    </div>
  );
}
