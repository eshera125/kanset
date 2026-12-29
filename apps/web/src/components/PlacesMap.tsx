import { useState } from "react";
import type { MapsConfigDto } from "@kanset/shared";
import {
  DEFAULT_MAP_ZOOM,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  buildTileGrid,
  clampMapZoom,
  formatCoordinates,
  resolveMapAvailability,
  tileCenterCoordinates,
  tilePointCoordinates,
} from "../lib/places";

interface PlacesMapProps {
  config: MapsConfigDto | null;
  lat: number | null;
  lon: number | null;
  onPickCoordinates?: (coordinates: { readonly lat: number; readonly lon: number }) => void;
  compact?: boolean;
  disabled?: boolean;
  label?: string;
}

const mapUnavailableMessage = (config: MapsConfigDto | null): string => {
  if (!config) {
    return "Настройки карты недоступны.";
  }
  if (!config.enabled) {
    return "Карта отключена на сервере.";
  }
  return "Карта недоступна: шаблон тайлов не настроен или некорректен.";
};

export function PlacesMap({
  config,
  lat,
  lon,
  onPickCoordinates,
  compact = false,
  disabled = false,
  label = "Карта места",
}: PlacesMapProps) {
  const [zoom, setZoom] = useState(DEFAULT_MAP_ZOOM);
  const availability = resolveMapAvailability(config);
  const grid = availability.available
    ? buildTileGrid(availability.template, lat, lon, { zoom, gridSize: 3 })
    : null;
  const centerLabel = formatCoordinates(lat, lon);
  const gridAvailable = grid?.available === true;

  return (
    <div
      className={`places-map ${compact ? "places-map-compact" : ""}`}
      role="group"
      aria-label={label}
    >
      {!gridAvailable ? (
        <div className="places-map-placeholder" role="status">
          <p className="muted small">
            {!availability.available
              ? mapUnavailableMessage(config)
              : grid?.reason === "coordinates_required"
                ? "Укажите координаты, чтобы показать карту."
                : grid?.reason === "coordinates_invalid"
                  ? "Координаты вне допустимого диапазона."
                  : "Карта недоступна."}
          </p>
          {centerLabel !== "—" ? (
            <span className="chip place-coordinate-chip">{centerLabel}</span>
          ) : null}
        </div>
      ) : (
        <>
          <div className="places-map-toolbar">
            <span className="chip place-coordinate-chip">Центр: {centerLabel}</span>
            <div className="places-map-zoom" role="group" aria-label="Масштаб карты">
              <button
                type="button"
                className="icon-button"
                aria-label="Уменьшить масштаб"
                disabled={disabled || zoom <= MIN_MAP_ZOOM}
                onClick={() => setZoom((value) => clampMapZoom(value - 1))}
              >
                −
              </button>
              <span className="muted small" aria-live="polite">
                z{zoom}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label="Увеличить масштаб"
                disabled={disabled || zoom >= MAX_MAP_ZOOM}
                onClick={() => setZoom((value) => clampMapZoom(value + 1))}
              >
                +
              </button>
            </div>
          </div>
          <div
            className="places-map-grid"
            style={{ gridTemplateColumns: `repeat(${grid?.columns ?? 3}, minmax(0, 1fr))` }}
          >
            {grid?.tiles.map((tile) => {
              const image = (
                <img
                  src={tile.url}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  referrerPolicy="no-referrer"
                />
              );
              if (!onPickCoordinates) {
                return (
                  <div key={tile.key} className="places-map-tile" aria-hidden="true">
                    {image}
                  </div>
                );
              }
              return (
                <button
                  key={tile.key}
                  type="button"
                  className="places-map-tile"
                  aria-label={`Выбрать координаты на тайле ${tile.z}/${tile.x}/${tile.y}`}
                  disabled={disabled}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    const hasPointerPosition =
                      event.detail !== 0 && rect.width > 0 && rect.height > 0;
                    const coordinates = hasPointerPosition
                      ? tilePointCoordinates(
                          tile.x,
                          tile.y,
                          tile.z,
                          (event.clientX - rect.left) / rect.width,
                          (event.clientY - rect.top) / rect.height,
                        )
                      : tileCenterCoordinates(tile.x, tile.y, tile.z);
                    if (coordinates) {
                      onPickCoordinates(coordinates);
                    }
                  }}
                >
                  {image}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
