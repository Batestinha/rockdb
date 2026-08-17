import { drawpileRouteLayerName } from "@topomare/contracts";
import { describe, expect, it } from "vitest";

describe("Drawpile route-layer naming", () => {
  it("normalizes controls and whitespace and enforces the protocol-facing bound", () => {
    expect(drawpileRouteLayerName("R000123", "  North\n\tArete\u200b  ")).toBe(
      "R000123 North Arete",
    );
    expect(drawpileRouteLayerName("R000123", "\u200b\u2060")).toBe("R000123");
    expect(drawpileRouteLayerName("R000123", "😀".repeat(60)).length).toBeLessThanOrEqual(
      160,
    );
  });
});
