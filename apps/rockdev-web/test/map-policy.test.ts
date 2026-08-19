import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MapAttribution } from "../src/MapAttribution.js";
import {
  OPENSTREETMAP_COPYRIGHT_URL,
  ROCKDEV_TILE_LAYER_OPTIONS,
} from "../src/map-policy.js";

describe("Rockdev OpenStreetMap presentation policy", () => {
  it("links the exact visible credit to the OpenStreetMap copyright page", () => {
    const markup = renderToStaticMarkup(
      createElement(MapAttribution, { credit: "© OpenStreetMap contributors" }),
    );

    expect(markup).toContain(`href="${OPENSTREETMAP_COPYRIGHT_URL}"`);
    expect(markup).toContain("© OpenStreetMap contributors");
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
  });

  it("never requests tiles beyond OpenStreetMap native zoom 19", () => {
    expect(ROCKDEV_TILE_LAYER_OPTIONS).toEqual({
      maxNativeZoom: 19,
      maxZoom: 19,
    });
  });
});
