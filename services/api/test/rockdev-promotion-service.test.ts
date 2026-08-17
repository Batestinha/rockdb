import { describe, expect, it } from "vitest";
import {
  RockdevPromotionError,
  derivePromotionSnapshot,
} from "../src/rockdev/promotion-service.js";

const ids = {
  actor: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
  snapshot: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02",
  site: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03",
  boulder: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04",
  submission: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d05",
  photo: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d06",
  blob: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d07",
  drawing: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d08",
  line: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d09",
  semanticLayer: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d0a",
  bundle: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d0b",
};

function aggregate() {
  const observed = new Date("2026-08-17T12:00:00.000Z");
  return {
    site: {
      id: ids.site,
      area_id: null,
      name: "Verified topo crag",
      location: { type: "Point", coordinates: [-9.14, 38.72] },
      current_state: "DEVELOPMENT_ADVANCED" as const,
      aggregate_revision: "42",
      source_kind: "DIRECT" as const,
      source_project_id: null,
      source_feature_id: null,
      current_source_version: null,
      updated_at: observed,
      archived_at: null,
    },
    areas: [],
    boulders: [{
      id: ids.boulder,
      name: "Export Block",
      notes: null,
      source_kind: "DIRECT" as const,
      source_project_id: null,
      source_feature_id: null,
      current_source_version: null,
      updated_at: observed,
    }],
    photos: [{
      submission_id: ids.submission,
      boulder_id: ids.boulder,
      source_kind: "DIRECT" as const,
      source_project_id: null,
      source_feature_id: null,
      source_version: null,
      captured_at: observed,
      protected_photo_id: ids.photo,
      blob_id: ids.blob,
      blob_sha256: "1".repeat(64),
      canonical_pixel_sha256: "2".repeat(64),
      deleted_at: null,
      purged_at: null,
    }],
    drawings: [{ id: ids.drawing, photo_id: ids.photo, state: "ACTIVE" as const }],
    lines: [{
      id: ids.line,
      drawing_document_id: ids.drawing,
      semantic_layer_id: ids.semanticLayer,
      drawpile_layer_id: "2",
      label: "Orange arete",
      problem_name: "Evening Light",
      grade_system: "Font",
      grade_value: "6B",
      description: "Start low and follow the arete.",
      target_catalog_entity_id: null,
      base_catalog_version: null,
      state: "ACTIVE" as const,
    }],
    exports: [{
      id: ids.bundle,
      drawing_document_id: ids.drawing,
      manifest_sha256: "3".repeat(64),
      bundle_sha256: "4".repeat(64),
      background_pixel_sha256: "2".repeat(64),
      verified_at: observed,
      usable: true,
    }],
    mappings: [{
      bundle_id: ids.bundle,
      line_id: ids.line,
      semantic_layer_id: ids.semanticLayer,
      drawpile_layer_id: "2",
    }],
  };
}

describe("Rockdev promotion snapshot derivation", () => {
  it("derives one Catalog problem and topo from one verified semantic layer", () => {
    const snapshot = derivePromotionSnapshot({
      snapshotId: ids.snapshot,
      actorUserId: ids.actor,
      visibility: "MEMBERS",
      aggregate: aggregate(),
    });
    expect(snapshot.evidence).toMatchObject({
      photos: [{ id: ids.photo, blobId: ids.blob, drawingDocumentId: ids.drawing }],
      exports: [{ id: ids.bundle, lineIds: [ids.line] }],
    });
    expect(snapshot.envelope.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        entityKind: "PROBLEM",
        localRef: `line:${ids.line}:problem`,
        boulder: { kind: "SOURCE", localRef: `boulder:${ids.boulder}` },
      }),
      expect.objectContaining({
        entityKind: "TOPO",
        drawingDocumentId: ids.drawing,
        drawingExportBundleId: ids.bundle,
        lines: [{
          problem: { kind: "SOURCE", localRef: `line:${ids.line}:problem` },
          layerId: ids.semanticLayer,
          label: "Orange arete",
        }],
      }),
    ]));
  });

  it("refuses a nominal export whose line-to-layer mapping is not exact", () => {
    const invalid = aggregate();
    invalid.mappings = [];
    expect(() =>
      derivePromotionSnapshot({
        snapshotId: ids.snapshot,
        actorUserId: ids.actor,
        visibility: "MEMBERS",
        aggregate: invalid,
      }),
    ).toThrowError(RockdevPromotionError);
  });
});
