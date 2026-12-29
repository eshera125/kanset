import type { MapsConfigDto } from "@kanset/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAP_ZOOM } from "../lib/places";
import { PlacesMap } from "./PlacesMap";

const enabledMapsConfig: MapsConfigDto = {
  enabled: true,
  geocoderEnabled: false,
  tilesUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
};

describe("PlacesMap zoom controls", () => {
  it("renders zoom buttons with icon-button class and without ghost button styling", () => {
    const html = renderToStaticMarkup(
      createElement(PlacesMap, {
        config: enabledMapsConfig,
        lat: 55.7558,
        lon: 37.6173,
      }),
    );
    expect(html).not.toContain("places-map-placeholder");
    expect(html).toContain(
      '<button type="button" class="icon-button" aria-label="Уменьшить масштаб">−</button>',
    );
    expect(html).toContain(
      '<button type="button" class="icon-button" aria-label="Увеличить масштаб">+</button>',
    );
    expect(html).toContain(`>z${DEFAULT_MAP_ZOOM}</span>`);
    expect(html).not.toContain("ghost small");
  });

  it("preserves icon-button class and disabled attribute when disabled", () => {
    const html = renderToStaticMarkup(
      createElement(PlacesMap, {
        config: enabledMapsConfig,
        lat: 55.7558,
        lon: 37.6173,
        disabled: true,
      }),
    );
    expect(html).toContain(
      '<button type="button" class="icon-button" aria-label="Уменьшить масштаб" disabled="">−</button>',
    );
    expect(html).toContain(
      '<button type="button" class="icon-button" aria-label="Увеличить масштаб" disabled="">+</button>',
    );
  });

  it("renders placeholder when maps are disabled or coordinates are missing", () => {
    const disabledHtml = renderToStaticMarkup(
      createElement(PlacesMap, {
        config: { ...enabledMapsConfig, enabled: false },
        lat: 55.7558,
        lon: 37.6173,
      }),
    );
    expect(disabledHtml).toContain("places-map-placeholder");
    expect(disabledHtml).not.toContain("places-map-zoom");

    const noCoordsHtml = renderToStaticMarkup(
      createElement(PlacesMap, {
        config: enabledMapsConfig,
        lat: null,
        lon: null,
      }),
    );
    expect(noCoordsHtml).toContain("places-map-placeholder");
    expect(noCoordsHtml).not.toContain("places-map-zoom");
  });
});
