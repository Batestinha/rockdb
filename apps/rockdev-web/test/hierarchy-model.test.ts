import type { RockdevBoulderRecord } from "@topomare/contracts";
import { describe, expect, it } from "vitest";
import { arrangeBoulders } from "../src/hierarchy-model.js";

const boulders: RockdevBoulderRecord[] = [
  {
    id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
    siteId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    name: "Quiet Block",
    source: "DIRECT",
    createdAt: "2026-08-15T10:00:00.000Z",
    photos: [],
  },
  {
    id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
    siteId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    name: "Sunset Block",
    source: "MERGIN",
    createdAt: "2026-08-16T10:00:00.000Z",
    photos: [{
      id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
      source: "DIRECT",
      blobSha256: "a".repeat(64),
      canonicalPixelSha256: "b".repeat(64),
      mimeType: "image/jpeg",
      width: 800,
      height: 600,
      capturedAt: "2026-08-17T10:00:00.000Z",
      frozen: true,
      uploadedByCurrentUser: true,
      canDelete: false,
      canStartTopo: false,
      drawing: {
        id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
        state: "ACTIVE",
        lines: [{
          id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",
          stableCode: "R000001",
          semanticLayerId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30",
          drawpileLayerId: 2,
          label: "Orange arete",
          problemName: "Evening Light",
          gradeSystem: "Font",
          gradeValue: "6B",
          state: "ACTIVE",
        }],
      },
    }],
  },
];

describe("Rockdev local hierarchy model", () => {
  it("searches line metadata without flattening working records into Catalog entities", () => {
    expect(
      arrangeBoulders(boulders, {
        query: "evening light",
        filter: "LINE",
        sort: "NAME",
        direction: "ASC",
      }).map((boulder) => boulder.name),
    ).toEqual(["Sunset Block"]);
  });

  it("sorts large loaded pages by local content count deterministically", () => {
    expect(
      arrangeBoulders(boulders, {
        query: "",
        filter: "ALL",
        sort: "CONTENT",
        direction: "DESC",
      }).map((boulder) => boulder.name),
    ).toEqual(["Sunset Block", "Quiet Block"]);
  });

  it("filters loaded branches by content kind even without a search phrase", () => {
    expect(
      arrangeBoulders(boulders, {
        query: "",
        filter: "PHOTO",
        sort: "NAME",
        direction: "ASC",
      }).map((boulder) => boulder.name),
    ).toEqual(["Sunset Block"]);
  });
});
