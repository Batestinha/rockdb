import { describe, expect, it } from "vitest";
import {
  CatalogProposalEnvelopeV1Schema,
  CatalogProposalDispositionRequestSchema,
  CatalogProposalReviewDetailSchema,
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  CatalogPublicationBodySchema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogSearchPageSchema,
  CatalogTreeNodeSchema,
  DrawpileAuthenticateMessageSchema,
  DrawpileExternalAuthContractSchema,
  DrawpileExternalAuthRequestSchema,
  DrawpileIdentityResponseSchema,
  DrawpileHistoryIndexSchema,
  DrawpileProvisioningContractV2Schema,
  IdentityLedgerImportExpectationsV1Schema,
  IdentityLedgerImportReportV1Schema,
  IdentityMigrationLedgerV2Schema,
  MerginChangesetEnvelopeV1Schema,
  MerginPhotoPayloadSchema,
  ProjectRelativeAttachmentPathSchema,
  RockdevLineCreateRequestSchema,
  RockdevDrawingExportRequestSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevPromotionSnapshotPayloadV1Schema,
  RockdevCatalogProposalRequestSchema,
  RockdevSiteCreateRequestSchema,
  RockdevSiteRecordSchema,
  RockdevSiteTransitionRequestSchema,
  ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
} from "../src/index.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const siteId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";

describe("catalog proposal contract", () => {
  it("accepts a versioned Rockdev place proposal", () => {
    const parsed = CatalogProposalEnvelopeV1Schema.parse({
      schemaVersion: 1,
      sourceSystem: "ROCKDEV",
      sourceRecordId: siteId,
      sourceVersion: "mergin:42",
      idempotencyKey: `rockdev:${siteId}:42`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PLACE",
          localRef: siteId,
          placeKind: "AREA",
          name: "Test Area",
          aliases: [],
          location: { type: "Point", coordinates: [-9.14, 38.72] },
          visibility: "MEMBERS",
        },
      ],
      provenance: [
        {
          kind: "FIELD_OBSERVATION",
          reference: `mergin:rockdev-field:42:${siteId}`,
        },
      ],
    });

    expect(parsed.sourceSystem).toBe("ROCKDEV");
  });

  it("requires a base version when targeting an existing catalog entity", () => {
    const result = CatalogProposalEnvelopeV1Schema.safeParse({
      schemaVersion: 1,
      sourceSystem: "ROCKDEV",
      sourceRecordId: siteId,
      sourceVersion: "mergin:43",
      idempotencyKey: `rockdev:${siteId}:43`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PLACE",
          localRef: siteId,
          targetCatalogEntityId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
          placeKind: "AREA",
          name: "Test Area",
          aliases: [],
          visibility: "MEMBERS",
        },
      ],
      provenance: [{ kind: "FIELD_OBSERVATION", reference: "mergin:43" }],
    });

    expect(result.success).toBe(false);
  });

  it("requires explicit topo visibility and exact per-topo media rights", () => {
    const topo = {
      entityKind: "TOPO" as const,
      localRef: "drawing:018fd3dd-7f55-7c33-b2c7-66c6f7f14d31:topo",
      photoBlobSha256: "1".repeat(64),
      backgroundPixelSha256: "2".repeat(64),
      exportBundleSha256: "3".repeat(64),
      drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
      drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d32",
      visibility: "MEMBERS" as const,
      lines: [{
        problem: { kind: "SOURCE" as const, localRef: "line:one:problem" },
        layerId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d33",
        label: "Orange arete",
      }],
    };
    const envelope = {
      schemaVersion: 1 as const,
      sourceSystem: "ROCKDEV" as const,
      sourceRecordId: "site:one",
      sourceVersion: "aggregate:1",
      idempotencyKey: "rockdev-promotion:one",
      submittedByUserId: userId,
      changes: [topo],
      provenance: [{ kind: "DRAWING_EXPORT" as const, reference: "export:one" }],
    };
    expect(CatalogProposalEnvelopeV1Schema.safeParse(envelope).success).toBe(true);
    expect(
      CatalogProposalEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{ ...topo, visibility: undefined }],
      }).success,
    ).toBe(false);
    expect(
      CatalogProposalEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{ ...topo, lines: [topo.lines[0], topo.lines[0]] }],
      }).success,
    ).toBe(false);
    expect(
      CatalogProposalEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{
          ...topo,
          lines: [
            topo.lines[0],
            { ...topo.lines[0], layerId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d39" },
          ],
        }],
      }).success,
    ).toBe(false);

    const rights = {
      schemaVersion: 1 as const,
      idempotencyKey: "media-import:one",
      topos: [{
        localRef: topo.localRef,
        photoRightsStatement: "Contributor granted publication rights.",
        exportRightsStatement: "Catalog may publish the reviewed topo rendering.",
      }],
    };
    expect(CatalogRockdevMediaImportRequestV1Schema.safeParse(rights).success).toBe(true);
    expect(
      CatalogRockdevMediaImportRequestV1Schema.safeParse({
        ...rights,
        topos: [...rights.topos, rights.topos[0]],
      }).success,
    ).toBe(false);
  });

  it("binds media copy receipts to exact content-addressed Catalog keys", () => {
    const request = CatalogMediaCopyRequestV1Schema.parse({
      schemaVersion: 1,
      requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d34",
      proposalId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d35",
      topoLocalRef: "drawing:one:topo",
      source: {
        kind: "ROCKDEV_PHOTO",
        protectedPhotoId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d36",
        blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d37",
        sourceLocator: {
          kind: "MERGIN_IMPORT",
          requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d36",
        },
        objectKey: `sha256/${"a".repeat(2)}/${"a".repeat(64)}`,
        sha256: "a".repeat(64),
        byteSize: 100,
        mimeType: "image/jpeg",
        width: 10,
        height: 20,
        canonicalPixelSha256: "b".repeat(64),
        pixelDecoderSha256: "c".repeat(64),
      },
    });
    expect(request.source.kind).toBe("ROCKDEV_PHOTO");
    expect(
      CatalogMediaCopyRequestV1Schema.safeParse({
        ...request,
        source: {
          ...request.source,
          sourceLocator: {
            kind: "MERGIN_IMPORT",
            requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d38",
          },
        },
      }).success,
    ).toBe(false);
    expect(
      CatalogMediaCopyRequestV1Schema.safeParse({
        ...request,
        source: {
          ...request.source,
          sourceLocator: {
            kind: "DIRECT_PROTECTED_UPLOAD",
            uploadId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d38",
          },
        },
      }).success,
    ).toBe(true);
    expect(
      CatalogMediaCopyRequestV1Schema.safeParse({
        ...request,
        source: { ...request.source, objectKey: `${request.source.objectKey}/` },
      }).success,
    ).toBe(false);
    expect(
      CatalogMediaCopyRequestV1Schema.safeParse({
        ...request,
        source: { ...request.source, objectKey: "exports//topo.png" },
      }).success,
    ).toBe(false);
    const drawpileRequest = {
      schemaVersion: 1 as const,
      requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d38",
      proposalId: request.proposalId,
      topoLocalRef: request.topoLocalRef,
      source: {
        kind: "DRAWPILE_TOPO_PNG" as const,
        drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d39",
        drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3a",
        exportArtifactId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3b",
        objectKey: `sha256/aa/${"a".repeat(64)}`,
        sha256: "a".repeat(64),
        byteSize: 100,
        mimeType: "image/png" as const,
        exportBundleSha256: "b".repeat(64),
        exportManifestSha256: "c".repeat(64),
        lineMappingSha256: "d".repeat(64),
      },
    };
    expect(CatalogMediaCopyRequestV1Schema.safeParse(drawpileRequest).success).toBe(true);
    expect(CatalogMediaCopyRequestV1Schema.safeParse({
      ...drawpileRequest,
      requestId: "018fd3dd-7f55-8c33-b2c7-66c6f7f14d38",
    }).success).toBe(true);
    for (const objectKey of [
      "exports/topo.png",
      `sha256/ff/${"a".repeat(64)}`,
    ]) {
      expect(CatalogMediaCopyRequestV1Schema.safeParse({
        ...drawpileRequest,
        source: { ...drawpileRequest.source, objectKey },
      }).success).toBe(false);
    }
    for (const requestId of [
      "018FD3DD-7F55-7C33-B2C7-66C6F7F14D38",
      "00000000-0000-0000-0000-000000000000",
      "018fd3dd-7f55-9c33-b2c7-66c6f7f14d38",
    ]) {
      expect(CatalogMediaCopyRequestV1Schema.safeParse({
        ...drawpileRequest,
        requestId,
      }).success).toBe(false);
    }
    const receipt = {
      schemaVersion: 1 as const,
      requestId: request.requestId,
      requestSha256: "d".repeat(64),
      catalogObjectKey: `catalog/sha256/aa/${"a".repeat(64)}`,
      sha256: "a".repeat(64),
      byteSize: 100,
      mimeType: "image/jpeg" as const,
      width: 10,
      height: 20,
      canonicalPixelSha256: "b".repeat(64),
      pixelDecoderSha256: "c".repeat(64),
      verifierId: "catalog-store-v1",
      verifiedAt: "2026-08-17T12:00:00.000Z",
      receiptSha256: "e".repeat(64),
    };
    expect(CatalogMediaCopyReceiptV1Schema.safeParse(receipt).success).toBe(true);
    expect(
      CatalogMediaCopyReceiptV1Schema.safeParse({
        ...receipt,
        catalogObjectKey: `catalog/sha256/ff/${"a".repeat(64)}`,
      }).success,
    ).toBe(false);
  });

  it("models typed curator review evidence without a raw editing surface", () => {
    const proposalId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30";
    const payloadSha256 = "a".repeat(64);
    const detail = CatalogProposalReviewDetailSchema.parse({
      proposal: {
        id: proposalId,
        sourceSystem: "CLIMBING_INGEST",
        sourceRecordId: "candidate:ridge-one",
        sourceVersion: "review:3",
        state: "SUBMITTED",
        title: "Ridge One",
        payloadSha256,
        submittedBy: { userId, displayName: "Ingest reviewer" },
        submittedAt: "2026-08-17T10:00:00.000Z",
        updatedAt: "2026-08-17T10:00:00.000Z",
        changes: { total: 1, places: 1, problems: 0, topos: 0 },
        evidenceCount: 1,
      },
      envelope: {
        schemaVersion: 1,
        sourceSystem: "CLIMBING_INGEST",
        sourceRecordId: "candidate:ridge-one",
        sourceVersion: "review:3",
        idempotencyKey: "ingest:candidate:ridge-one:review:3",
        submittedByUserId: userId,
        changes: [{
          entityKind: "PLACE",
          localRef: "ridge-one",
          placeKind: "BOULDER",
          name: "Ridge One",
          aliases: [],
          visibility: "MEMBERS",
        }],
        provenance: [{
          kind: "SOURCE_DOCUMENT",
          reference: "document:ridge-guide:page:12",
          citation: "Ridge guide, page 12",
        }],
      },
      referencedCatalogEntities: [],
      decisions: [],
    });
    expect(detail.envelope.provenance[0]).toMatchObject({ kind: "SOURCE_DOCUMENT" });
  });

  it("requires one typed publication action per local reference and strict dispositions", () => {
    expect(
      CatalogPublicationBodySchema.safeParse({
        reason: "Reviewed",
        decisions: [
          { localRef: "ridge-one", action: "CREATE" },
          { localRef: "ridge-one", action: "CREATE" },
        ],
      }).success,
    ).toBe(false);
    expect(
      CatalogProposalDispositionRequestSchema.parse({
        decision: "REQUEST_CHANGES",
        reason: "Cite the source page for the proposed grade.",
        idempotencyKey: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
      }).decision,
    ).toBe("REQUEST_CHANGES");
    expect(
      CatalogProposalDispositionRequestSchema.safeParse({
        decision: "ACCEPT",
        reason: "Would bypass publication decisions",
        idempotencyKey: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
      }).success,
    ).toBe(false);
  });
});

describe("Rockdev immutable promotion contract", () => {
  it("binds submission to the exact reviewed snapshot digest, revision, and visibility", () => {
    expect(
      RockdevCatalogProposalRequestSchema.parse({
        expectedSnapshotSha256: "a".repeat(64),
        expectedAggregateRevision: 17,
        visibility: "MEMBERS",
      }),
    ).toEqual({
      expectedSnapshotSha256: "a".repeat(64),
      expectedAggregateRevision: 17,
      visibility: "MEMBERS",
    });
    expect(
      RockdevCatalogProposalRequestSchema.safeParse({
        expectedSnapshotSha256: "a".repeat(64),
        expectedAggregateRevision: 17,
        visibility: "MEMBERS",
        envelope: {},
      }).success,
    ).toBe(false);
  });

  it("allows only an embedded Rockdev envelope owned by the reviewing curator", () => {
    const snapshotId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31";
    const snapshot = {
      schemaVersion: 1 as const,
      kind: "ROCKDEV_CATALOG_PROMOTION" as const,
      snapshotId,
      siteId,
      aggregateRevision: 17,
      visibility: "MEMBERS" as const,
      reviewedByUserId: userId,
      evidence: {
        areaIds: [],
        boulders: [{ id: siteId, photoIds: [] }],
        photos: [],
        exports: [],
      },
      envelope: {
        schemaVersion: 1 as const,
        sourceSystem: "ROCKDEV" as const,
        sourceRecordId: `site:${siteId}`,
        sourceVersion: "aggregate:17:visibility:MEMBERS",
        idempotencyKey: `rockdev-promotion:${snapshotId}`,
        submittedByUserId: userId,
        changes: [{
          entityKind: "PLACE" as const,
          localRef: `site:${siteId}`,
          placeKind: "CRAG" as const,
          name: "Reviewed crag",
          aliases: [],
          visibility: "MEMBERS" as const,
        }],
        provenance: [{ kind: "FIELD_OBSERVATION" as const, reference: `rockdev:site:${siteId}` }],
      },
    };
    expect(RockdevPromotionSnapshotPayloadV1Schema.parse(snapshot).snapshotId).toBe(snapshotId);
    expect(
      RockdevPromotionSnapshotPayloadV1Schema.safeParse({
        ...snapshot,
        envelope: { ...snapshot.envelope, submittedByUserId: snapshotId },
      }).success,
    ).toBe(false);
  });
});

describe("catalog read contract", () => {
  it("models paged search ancestry and problem grades", () => {
    const parsed = CatalogSearchPageSchema.parse({
      results: [{
        id: siteId,
        entityKind: "PROBLEM",
        name: "North Ridge",
        parentId: userId,
        ancestors: [{ id: userId, placeKind: "BOULDER", name: "North Block" }],
        gradeSystem: "Font",
        gradeValue: "6A",
        summary: "A technical ridge.",
        visibility: "MEMBERS",
        version: 2,
        updatedAt: "2026-08-16T10:00:00.000Z",
        rank: 0.91,
      }],
      total: 1,
      limit: 25,
      offset: 0,
    });

    expect(parsed.results[0]).toMatchObject({
      entityKind: "PROBLEM",
      ancestors: [{ placeKind: "BOULDER" }],
      gradeValue: "6A",
    });
  });

  it("requires explicit entity type and child counts in hierarchy nodes", () => {
    expect(
      CatalogTreeNodeSchema.parse({
        id: siteId,
        entityKind: "PLACE",
        placeKind: "AREA",
        name: "Test Area",
        visibility: "PUBLIC",
        version: 1,
        updatedAt: "2026-08-16T10:00:00.000Z",
        childCount: 3,
      }),
    ).toMatchObject({ entityKind: "PLACE", placeKind: "AREA", childCount: 3 });
  });
});

describe("Mergin intake contract", () => {
  const siteChange = {
    operation: "UPSERT" as const,
    entityKind: "SITE" as const,
    featureId: siteId,
    payload: {
      name: "Scouted site",
      location: { type: "Point" as const, coordinates: [-9.14, 38.72] as [number, number] },
      state: "SCOUTED" as const,
      potential: 2,
      observedAt: "2026-08-16T10:00:00+00:00",
    },
  };
  const envelope = {
    schemaVersion: 1 as const,
    projectId: "rockdev-field",
    projectVersion: 1,
    fieldSchemaVersion: "rockdev-qgis-v1",
    changesetSha256: "a".repeat(64),
    merginAuthor: "scout-one",
    changes: [siteChange],
  };

  it("accepts an empty sequential project version", () => {
    expect(MerginChangesetEnvelopeV1Schema.parse({ ...envelope, changes: [] }).changes).toEqual([]);
  });

  it("rejects an asserted Topomare actor", () => {
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({ ...envelope, topomareUserId: userId }).success,
    ).toBe(false);
  });

  it("requires potential for a scouted observation and rejects it for every other state", () => {
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{ ...siteChange, payload: { ...siteChange.payload, potential: undefined } }],
      }).success,
    ).toBe(false);

    for (const state of [
      "POTENTIAL_UNVISITED",
      "BUSTED",
      "DEVELOPMENT_STARTED",
      "DEVELOPMENT_ADVANCED",
    ] as const) {
      expect(
        MerginChangesetEnvelopeV1Schema.safeParse({
          ...envelope,
          changes: [{ ...siteChange, payload: { ...siteChange.payload, state } }],
        }).success,
      ).toBe(false);
    }
  });

  it("rejects duplicate operations for one project-scoped feature", () => {
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [
          siteChange,
          { operation: "DELETE", entityKind: "SITE", featureId: siteId },
        ],
      }).success,
    ).toBe(false);
  });

  it("accepts a reference-only DELETE and rejects a fabricated payload", () => {
    const deletion = { operation: "DELETE", entityKind: "SITE", featureId: siteId };
    expect(MerginChangesetEnvelopeV1Schema.safeParse({ ...envelope, changes: [deletion] }).success).toBe(
      true,
    );
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...envelope,
        changes: [{ ...deletion, payload: siteChange.payload }],
      }).success,
    ).toBe(false);
  });

  it("accepts AREA hierarchy input and rejects caller-minted internal IDs", () => {
    const areaFeatureId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
    const areaEnvelope = {
      ...envelope,
      changes: [
        {
          operation: "UPSERT" as const,
          entityKind: "AREA" as const,
          featureId: areaFeatureId,
          payload: {
            name: "Sintra",
            observedAt: "2026-08-16T10:00:00+00:00",
          },
        },
      ],
    };

    expect(MerginChangesetEnvelopeV1Schema.safeParse(areaEnvelope).success).toBe(true);
    expect(
      MerginChangesetEnvelopeV1Schema.safeParse({
        ...areaEnvelope,
        changes: [
          {
            ...areaEnvelope.changes[0],
            payload: { ...areaEnvelope.changes[0]?.payload, id: areaFeatureId },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("accepts the stock-client photo core while keeping declarations optional", () => {
    const payload = {
      boulderFeatureId: siteId,
      relativePath: "photos/018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b.jpg",
      capturedAt: "2026-08-16T10:00:00+00:00",
    };

    expect(MerginPhotoPayloadSchema.parse(payload)).toEqual(payload);
    expect(
      MerginPhotoPayloadSchema.parse({ ...payload, mimeType: "image/jpeg" }),
    ).toEqual({ ...payload, mimeType: "image/jpeg" });
    expect(
      MerginPhotoPayloadSchema.safeParse({
        ...payload,
        sha256: "a".repeat(64),
        byteSize: 12_345,
        mimeType: "image/jpeg",
        width: 1600,
        height: 1200,
      }).success,
    ).toBe(true);
  });

  it.each([
    " photos/image.jpg",
    "photos/image.jpg ",
    "/photos/image.jpg",
    "\\\\server\\share\\image.jpg",
    "photos\\image.jpg",
    "photos//image.jpg",
    "./photos/image.jpg",
    "photos/./image.jpg",
    "../photos/image.jpg",
    "photos/../image.jpg",
    "file:/tmp/image.jpg",
    "https://example.test/image.jpg",
    "C:/photos/image.jpg",
    "C:photos/image.jpg",
    "photos/image:variant.jpg",
    "photos/%2e%2e/image.jpg",
    "photos/%2Fetc/image.jpg",
    "photos/%5cwindows/image.jpg",
    "photos/%252e%252e/image.jpg",
    "photos/image.jpg?download=1",
    "photos/image.jpg#fragment",
    "photos/image\u0000.jpg",
    "photos/image\u0085.jpg",
  ])("rejects unsafe or non-normalized attachment path %j", (relativePath) => {
    expect(ProjectRelativeAttachmentPathSchema.safeParse(relativePath).success).toBe(false);
  });
});

describe("Rockdev direct site contract", () => {
  it("creates only a named coordinate proposal with no caller-asserted state", () => {
    const request = {
      mutationId: userId,
      name: "  South ridge prospect  ",
      location: { type: "Point" as const, coordinates: [-9.14, 38.72] as [number, number] },
    };
    expect(RockdevSiteCreateRequestSchema.parse(request).name).toBe("South ridge prospect");
    expect(
      RockdevSiteCreateRequestSchema.safeParse({
        ...request,
        state: "DEVELOPMENT_ADVANCED",
      }).success,
    ).toBe(false);
    expect(
      RockdevSiteCreateRequestSchema.safeParse({
        ...request,
        location: { type: "Point", coordinates: [-181, 38.72] },
      }).success,
    ).toBe(false);
  });

  it("requires potential exactly when transitioning to scouted", () => {
    const request = {
      mutationId: userId,
      expectedStateVersion: 1,
      state: "SCOUTED" as const,
      potential: 3,
      reason: "Visited the location in person",
      observedAt: "2026-08-17T12:00:00+00:00",
    };
    expect(RockdevSiteTransitionRequestSchema.parse(request).potential).toBe(3);
    expect(
      RockdevSiteTransitionRequestSchema.safeParse({ ...request, potential: undefined }).success,
    ).toBe(false);
    expect(
      RockdevSiteTransitionRequestSchema.safeParse({
        ...request,
        state: "BUSTED",
      }).success,
    ).toBe(false);
    expect(
      RockdevSiteTransitionRequestSchema.safeParse({ ...request, reason: " " }).success,
    ).toBe(false);
  });

  it("exposes the busted-media restriction as an exact response invariant", () => {
    const record = {
      id: siteId,
      name: "No legal access",
      location: { type: "Point" as const, coordinates: [-9.14, 38.72] as [number, number] },
      state: "BUSTED" as const,
      stateVersion: 2,
      aggregateRevision: 2,
      source: "DIRECT" as const,
      acceptsNewBoulderMedia: false,
      updatedAt: "2026-08-17T12:00:00+00:00",
    };
    expect(RockdevSiteRecordSchema.parse(record).acceptsNewBoulderMedia).toBe(false);
    expect(
      RockdevSiteRecordSchema.safeParse({
        ...record,
        acceptsNewBoulderMedia: true,
      }).success,
    ).toBe(false);
  });
});

describe("Rockdev mutation contracts", () => {
  it("accepts only the protected-media gateway's three raster formats", () => {
    expect(
      RockdevPhotoUploadIntentRequestSchema.safeParse({
        mutationId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
        fileName: "unsafe.svg",
        byteSize: 100,
        mimeType: "image/svg+xml",
        sha256: "a".repeat(64),
        width: 10,
        height: 10,
        capturedAt: "2026-08-17T12:00:00.000Z",
      }).success,
    ).toBe(false);
  });

  it("never accepts an actor or an admin assertion from request JSON", () => {
    expect(
      RockdevPhotoDeleteRequestSchema.safeParse({
        reason: "duplicate photo",
        actorIsAdmin: true,
      }).success,
    ).toBe(false);
    expect(
      RockdevPhotoUploadIntentRequestSchema.safeParse({
        mutationId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
        fileName: "boulder.jpg",
        byteSize: 100,
        mimeType: "image/jpeg",
        sha256: "f".repeat(64),
        width: 10,
        height: 10,
        capturedAt: "2026-08-16T10:00:00+00:00",
        uploaderUserId: userId,
      }).success,
    ).toBe(false);
  });

  it("requires catalog target and observed base version as a pair for a line", () => {
    expect(
      RockdevLineCreateRequestSchema.safeParse({
        mutationId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
        label: "1",
        problemName: "Slab",
        targetCatalogEntityId: siteId,
      }).success,
    ).toBe(false);
  });

  it("does not let a user choose a Drawpile export cutoff", () => {
    expect(RockdevDrawingExportRequestSchema.safeParse({ cutIndex: 42 }).success).toBe(false);
    expect(
      DrawpileHistoryIndexSchema.parse({
        sessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
        resetStartId: 100,
        historyPosition: 0,
      }),
    ).toMatchObject({ resetStartId: 100, historyPosition: 0 });
  });

  it("uses revocable authenticated route layers instead of sticky TRUSTED grants", () => {
    const contract = {
      schemaVersion: 2,
      drawingDocumentId: userId,
      photoId: siteId,
      backgroundBlobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
      backgroundBlobSha256: "a".repeat(64),
      backgroundPixelSha256: "b".repeat(64),
      sessionAlias: "topo-0000000000000000001",
      adminDescription: "topomare-topo-v2",
      adminDescriptionSha256: "c".repeat(64),
      resetThreshold: 0,
      photoLayer: {
        role: "PHOTO",
        position: "BOTTOM",
        writePolicy: "OPERATOR_ONLY",
        locked: true,
      },
      routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      annotationPolicy: "REJECT_AT_EXPORT",
      putImagePolicy: "OPERATOR_ONLY",
    };
    expect(DrawpileProvisioningContractV2Schema.safeParse(contract).success).toBe(true);
    expect(
      DrawpileProvisioningContractV2Schema.safeParse({
        ...contract,
        routeLayerPolicy: "TRUSTED_ROUTE_BRUSH_ONLY",
      }).success,
    ).toBe(false);
  });
});

describe("Drawpile browser handoff contract", () => {
  const drawpileAlias = "tm_alias_test_00000001";

  it("keeps the Drawpile session ID client-side and rejects password/avatar fields", () => {
    expect(
      DrawpileAuthenticateMessageSchema.parse({
        type: "auth-authenticate",
        args: { nonce: "123456789abcdef", s: "42", group: "topomare-rockdev" },
      }).args.s,
    ).toBe("42");
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        nonce: "123456789abcdef",
        group: "topomare-rockdev",
        s: "42",
      }).success,
    ).toBe(false);
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        password: "must-not-cross-this-boundary",
        nonce: "123456789abcdef",
        group: "topomare-rockdev",
      }).success,
    ).toBe(false);
  });

  it("accepts only a stored lower-case, case-fold-unique provider alias", () => {
    expect(DrawpileIdentityResponseSchema.parse({ username: drawpileAlias })).toEqual({
      username: drawpileAlias,
    });
    expect(
      DrawpileIdentityResponseSchema.safeParse({ username: drawpileAlias.toUpperCase() }).success,
    ).toBe(false);
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        nonce: "f",
        group: "topomare-rockdev",
      }).success,
    ).toBe(true);
    expect(
      DrawpileExternalAuthRequestSchema.safeParse({
        username: drawpileAlias,
        nonce: "0000000000000000",
        group: "topomare-rockdev",
      }).success,
    ).toBe(false);
  });

  it("pins the public signer contract without exposing signing material", () => {
    expect(
      DrawpileExternalAuthContractSchema.parse({
        schemaVersion: 1,
        service: "topomare-drawpile-extauth",
        route: "/v1/drawpile/auth",
        origin: ROCKDEV_DRAWPILE_CANONICAL_ORIGIN,
        group: "topomare-rockdev",
        keyId: "drawpile-2026-01",
        publicKeySha256: "a".repeat(64),
        credentialMode: "same-origin-session",
        csrfProtected: true,
        tokenVersion: 1,
        tokenFlags: ["WEB"],
        requestFields: ["username", "nonce", "group"],
      }),
    ).not.toHaveProperty("privateKey");
  });
});

describe("identity migration ledger", () => {
  const captureEpochSha256 = "9".repeat(64);
  const waIdentityId = "cm4waidentity0001abcdefghij";
  const wabpScopeId = "cm4scope0001abcdefghijklmno";
  const oidcNamespace = "https://accounts.topomare.test/realms/topomare";
  const piwigoNamespace = "topomare-piwigo-production";
  const wabpNamespace = "topomare-wabp-production";
  const baseLedger = {
    version: 2 as const,
    issuer: oidcNamespace,
    providerNamespaces: {
      oidc: oidcNamespace,
      piwigo: piwigoNamespace,
      wabp: wabpNamespace,
    },
    generatedAt: "2026-08-16T10:00:00+00:00",
    operatorConsoleOwnerTopomareUserId: userId,
    evidenceDigests: {
      oidcEnrollment: "c".repeat(64),
      piwigo: "d".repeat(64),
      wabp: "e".repeat(64),
    },
    composition: {
      captureEpochSha256,
      operatorMappingSha256: "f".repeat(64),
      reconciliationReportSha256: "0".repeat(64),
      joinToken: {
        algorithm: "HMAC-SHA-256" as const,
        domain: "topomare.identity-migration.wabp-piwigo-join.v1" as const,
      },
    },
    rows: [
      {
        topomareUserId: userId,
        displayName: "Test Climber",
        locale: "pt-PT",
        accountState: "ACTIVE" as const,
        oidcIdentity: {
          providerNamespace: oidcNamespace,
          providerSubject: "keycloak-subject-one",
        },
        piwigoIdentity: {
          providerNamespace: piwigoNamespace,
          providerSubject: 2,
        },
        wabpIdentities: [{
          providerNamespace: wabpNamespace,
          providerSubject: waIdentityId,
        }],
        wabpScopeLinks: [{
          wabpProviderNamespace: wabpNamespace,
          wabpProviderSubject: waIdentityId,
          scopeId: wabpScopeId,
          piwigoProviderNamespace: piwigoNamespace,
          piwigoProviderSubject: 2,
        }],
        grants: [
          { applicationKey: "gallery", roleKey: "viewer" },
          { applicationKey: "operator-console", roleKey: "platform-operator" },
        ],
      },
    ],
  };

  it("accepts complete, explicitly namespaced stable mappings", () => {
    expect(IdentityMigrationLedgerV2Schema.parse(baseLedger).rows[0]).toMatchObject({
      displayName: "Test Climber",
      wabpIdentities: [{ providerSubject: waIdentityId }],
      wabpScopeLinks: [{ wabpProviderSubject: waIdentityId, scopeId: wabpScopeId }],
    });
  });

  it("accepts WABP CUID anchors but rejects malformed stable subjects", () => {
    expect(IdentityMigrationLedgerV2Schema.safeParse(baseLedger).success).toBe(true);
    expect(
      IdentityMigrationLedgerV2Schema.safeParse({
        ...baseLedger,
        rows: [{
          ...baseLedger.rows[0],
          wabpIdentities: [{
            providerNamespace: wabpNamespace,
            providerSubject: "invalid identity with spaces",
          }],
        }],
      }).success,
    ).toBe(false);
  });

  it("rejects credentials, inferred identity fields, and the retired v1 shape", () => {
    for (const forbidden of ["password", "email", "whatsappJid"]) {
      const result = IdentityMigrationLedgerV2Schema.safeParse({
        ...baseLedger,
        rows: [{ ...baseLedger.rows[0], [forbidden]: "must-not-be-present" }],
      });
      expect(result.success).toBe(false);
    }
    expect(IdentityMigrationLedgerV2Schema.safeParse({ ...baseLedger, version: 1 }).success)
      .toBe(false);
  });

  it("rejects a WABP identity linked to multiple central users", () => {
    const result = IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [
        baseLedger.rows[0],
        {
          ...baseLedger.rows[0],
          topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
          oidcIdentity: {
            providerNamespace: oidcNamespace,
            providerSubject: "keycloak-subject-two",
          },
          piwigoIdentity: {
            providerNamespace: piwigoNamespace,
            providerSubject: 3,
          },
          wabpScopeLinks: [],
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("rejects scope links that disagree with the explicit row mappings", () => {
    const wrongWaIdentity = "cm4waidentity9999zyxwvutsrq";
    const result = IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [
        {
          ...baseLedger.rows[0],
          wabpScopeLinks: [
            {
              wabpProviderNamespace: wabpNamespace,
              wabpProviderSubject: wrongWaIdentity,
              scopeId: wabpScopeId,
              piwigoProviderNamespace: piwigoNamespace,
              piwigoProviderSubject: 3,
            },
          ],
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("requires exact operator expectations and emits versioned reports", () => {
    expect(IdentityLedgerImportExpectationsV1Schema.parse({
      schemaVersion: 1,
      expectedIssuer: oidcNamespace,
      expectedKeyId: "cutover-2026-08",
      expectedPublicKeySpkiSha256: "c".repeat(64),
      expectedEvidenceDigests: baseLedger.evidenceDigests,
      expectedProviderNamespaces: {
        piwigo: piwigoNamespace,
        wabp: wabpNamespace,
      },
      expectedComposition: {
        operatorConsoleOwnerTopomareUserId: userId,
        ...baseLedger.composition,
      },
    })).toMatchObject({ expectedIssuer: oidcNamespace });

    expect(IdentityLedgerImportReportV1Schema.safeParse({
      schemaVersion: 1,
      mode: "dry-run",
      outcome: "planned",
      issuer: oidcNamespace,
      ledgerGeneratedAt: baseLedger.generatedAt,
      ledgerContentSha256: "a".repeat(64),
      planSha256: "b".repeat(64),
      signature: {
        algorithm: "Ed25519",
        keyId: "cutover-2026-08",
        publicKeySpkiSha256: "c".repeat(64),
      },
      evidenceDigests: baseLedger.evidenceDigests,
      providerNamespaces: { piwigo: piwigoNamespace, wabp: wabpNamespace },
      composition: {
        operatorConsoleOwnerTopomareUserId: userId,
        ...baseLedger.composition,
      },
      totals: {
        usersDesired: 1,
        usersCreate: 1,
        usersUnchanged: 0,
        oidcIdentitiesCreate: 1,
        oidcIdentitiesUnchanged: 0,
        piwigoLinksCreate: 1,
        piwigoLinksUnchanged: 0,
        wabpLinksCreate: 1,
        wabpLinksUnchanged: 0,
        grantsCreate: 2,
        grantsUnchanged: 0,
      },
    }).success).toBe(true);
  });

  it("requires one canonical credential-free HTTPS Keycloak realm and subject syntax", () => {
    for (const invalidIssuer of [
      "http://accounts.topomare.test/realms/topomare",
      "https://operator:secret@accounts.topomare.test/realms/topomare",
      "https://accounts.topomare.test:443/realms/topomare",
      "https://accounts.topomare.test/realms/../realms/topomare",
      "https://accounts.topomare.test/realms/topomare/",
    ]) {
      expect(IdentityMigrationLedgerV2Schema.safeParse({
        ...baseLedger,
        issuer: invalidIssuer,
        providerNamespaces: { ...baseLedger.providerNamespaces, oidc: invalidIssuer },
        rows: [{
          ...baseLedger.rows[0],
          oidcIdentity: {
            ...baseLedger.rows[0].oidcIdentity,
            providerNamespace: invalidIssuer,
          },
        }],
      }).success).toBe(false);
    }

    expect(IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [{
        ...baseLedger.rows[0],
        oidcIdentity: {
          ...baseLedger.rows[0].oidcIdentity,
          providerSubject: "subject with spaces",
        },
      }],
    }).success).toBe(false);
  });

  it("requires exact stable namespaces, safe Piwigo IDs, and signing key IDs", () => {
    for (const invalidNamespace of [" bad", "bad namespace", `a${"b".repeat(255)}`]) {
      expect(IdentityMigrationLedgerV2Schema.safeParse({
        ...baseLedger,
        providerNamespaces: {
          ...baseLedger.providerNamespaces,
          piwigo: invalidNamespace,
        },
      }).success).toBe(false);
    }
    expect(IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [{
        ...baseLedger.rows[0],
        piwigoIdentity: {
          ...baseLedger.rows[0].piwigoIdentity,
          providerSubject: Number.MAX_SAFE_INTEGER + 1,
        },
      }],
    }).success).toBe(false);
    expect(IdentityLedgerImportExpectationsV1Schema.safeParse({
      schemaVersion: 1,
      expectedIssuer: oidcNamespace,
      expectedKeyId: " key with spaces ",
      expectedPublicKeySpkiSha256: "c".repeat(64),
      expectedEvidenceDigests: baseLedger.evidenceDigests,
      expectedProviderNamespaces: {
        piwigo: piwigoNamespace,
        wabp: wabpNamespace,
      },
      expectedComposition: {
        operatorConsoleOwnerTopomareUserId: userId,
        ...baseLedger.composition,
      },
    }).success).toBe(false);
  });

  it("requires one active global console owner and one global gallery role per user", () => {
    expect(IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [{
        ...baseLedger.rows[0],
        grants: [{ applicationKey: "gallery", roleKey: "viewer" }],
      }],
    }).success).toBe(false);
    expect(IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [{
        ...baseLedger.rows[0],
        accountState: "SUSPENDED",
      }],
    }).success).toBe(false);
    expect(IdentityMigrationLedgerV2Schema.safeParse({
      ...baseLedger,
      rows: [{
        ...baseLedger.rows[0],
        grants: [
          ...baseLedger.rows[0].grants,
          { applicationKey: "gallery", roleKey: "contributor" },
        ],
      }],
    }).success).toBe(false);
  });
});
