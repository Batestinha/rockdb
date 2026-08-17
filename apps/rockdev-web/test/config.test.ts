import { describe, expect, it } from "vitest";
import {
  configuredMerginProjectUrl,
  configuredRockdevMapTiles,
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
