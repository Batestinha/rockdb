import { describe, expect, it } from "vitest";
import {
  configuredDrawpileClientUrl,
  configuredCatalogReviewUrl,
  configuredMerginProjectUrl,
  configuredRockdevMapTiles,
  drawpileSessionUrl,
} from "../src/config.js";

describe("Rockdev browser configuration", () => {
  it("accepts only a credential-free HTTPS Mergin project URL", () => {
    expect(
      configuredMerginProjectUrl("https://mergin.topomare.test/projects/topomare/rockdev"),
    ).toBe("https://mergin.topomare.test/projects/topomare/rockdev");
    expect(configuredMerginProjectUrl(undefined)).toBeUndefined();
    expect(() => configuredMerginProjectUrl("javascript:alert(1)")).toThrow(/HTTPS/u);
    expect(() =>
      configuredMerginProjectUrl("https://user:secret@mergin.topomare.test/project"),
    ).toThrow(/without credentials/u);
  });
});

describe("Rockdev Drawpile client configuration", () => {
  it("uses one exact self-hosted HTTPS origin and native session ULID", () => {
    expect(configuredDrawpileClientUrl("https://drawpile.topomare.test/")).toBe(
      "https://drawpile.topomare.test",
    );
    expect(
      drawpileSessionUrl(
        "https://drawpile.topomare.test",
        "01j5a7b8c9d0e1f2g3h4jkmnpq",
      ),
    ).toBe(
      "https://drawpile.topomare.test/?session=01j5a7b8c9d0e1f2g3h4jkmnpq",
    );
    expect(() => configuredDrawpileClientUrl("https://drawpile.topomare.test/client"))
      .toThrow(/without credentials, path/u);
    expect(() =>
      drawpileSessionUrl("https://drawpile.topomare.test", "photo-not-a-native-session"),
    ).toThrow(/identifier/u);
  });
});

describe("Rockdev map tile configuration", () => {
  it("requires an exact credential-free HTTPS XYZ template and plain attribution", () => {
    expect(
      configuredRockdevMapTiles(
        "https://tiles.example.invalid/{z}/{x}/{y}.png",
        "Example map data",
      ),
    ).toEqual({
      urlTemplate: "https://tiles.example.invalid/{z}/{x}/{y}.png",
      attribution: "Example map data",
    });
    expect(configuredRockdevMapTiles(undefined, undefined)).toBeUndefined();
    expect(() =>
      configuredRockdevMapTiles(
        "https://tiles.example.invalid/{z}/{x}/{y}.png",
        undefined,
      ),
    ).toThrow(/configured together/u);
    expect(() =>
      configuredRockdevMapTiles(
        "https://token:secret@tiles.example.invalid/{z}/{x}/{y}.png",
        "Example",
      ),
    ).toThrow(/without credentials/u);
    expect(() =>
      configuredRockdevMapTiles("https://tiles.example.invalid/{z}/{x}.png", "Example"),
    ).toThrow(/\{y\}/u);
  });
});

describe("Rockdev Catalog review link configuration", () => {
  it("substitutes one exact proposal ID into a credential-free HTTPS template", () => {
    const proposalId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
    expect(
      configuredCatalogReviewUrl(
        "https://catalog.example.invalid/review/proposals/{proposalId}",
        proposalId,
      ),
    ).toBe(`https://catalog.example.invalid/review/proposals/${proposalId}`);
    expect(configuredCatalogReviewUrl(undefined, proposalId)).toBeUndefined();
    expect(() =>
      configuredCatalogReviewUrl("https://catalog.example.invalid/review", proposalId),
    ).toThrow(/\{proposalId\}/u);
    expect(() =>
      configuredCatalogReviewUrl(
        "https://user:secret@catalog.example.invalid/{proposalId}",
        proposalId,
      ),
    ).toThrow(/without credentials/u);
  });
});
