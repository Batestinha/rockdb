import { describe, expect, it } from "vitest";
import {
  CatalogMediaCopyReceiptV1Schema,
  CatalogMediaCopyRequestV1Schema,
  CatalogProposalDispositionRequestSchema,
  CatalogProposalEnvelopeV1Schema,
  CatalogPublicationBodySchema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogSearchPageSchema,
  CatalogTreeNodeSchema,
  PlatformAuthorizationRequestV1Schema,
  PlatformAuthorizationResponseV1Schema,
  PlatformResourceScopeV1Schema,
  RockdevCatalogEvidenceResponseV1Schema,
  RockdevCatalogSourceReceiptV1Schema,
} from "../src/index.js";

const USER_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const ENTITY_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const PROPOSAL_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
const REQUEST_ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";

describe("RockDB catalog proposal contracts", () => {
  it("accepts a versioned source proposal with opaque Topomare identity", () => {
    const proposal = basePlaceProposal();
    expect(CatalogProposalEnvelopeV1Schema.parse(proposal)).toEqual(proposal);
    expect(CatalogProposalEnvelopeV1Schema.safeParse({
      ...proposal,
      submittedByEmail: "identity-is-not-an-email@example.invalid",
    }).success).toBe(false);
  });

  it("requires catalog target and observed base version as one pair", () => {
    const proposal = basePlaceProposal();
    expect(CatalogProposalEnvelopeV1Schema.safeParse({
      ...proposal,
      changes: [{ ...proposal.changes[0], targetCatalogEntityId: ENTITY_ID }],
    }).success).toBe(false);
    expect(CatalogProposalEnvelopeV1Schema.safeParse({
      ...proposal,
      changes: [{
        ...proposal.changes[0],
        targetCatalogEntityId: ENTITY_ID,
        baseCatalogVersion: 4,
      }],
    }).success).toBe(true);
  });

  it("rejects duplicate proposal refs, publication decisions, and media rights", () => {
    const proposal = basePlaceProposal();
    expect(CatalogProposalEnvelopeV1Schema.safeParse({
      ...proposal,
      changes: [proposal.changes[0], proposal.changes[0]],
    }).success).toBe(false);
    expect(CatalogPublicationBodySchema.safeParse({
      reason: "reviewed",
      decisions: [
        { localRef: "place-1", action: "CREATE" },
        { localRef: "place-1", action: "CREATE" },
      ],
    }).success).toBe(false);
    const declaration = {
      localRef: "topo-1",
      photoRightsStatement: "Contributor grants publication rights.",
      exportRightsStatement: "Reviewed export may be published.",
    };
    expect(CatalogRockdevMediaImportRequestV1Schema.safeParse({
      schemaVersion: 1,
      idempotencyKey: "media-import-1",
      topos: [declaration, declaration],
    }).success).toBe(false);
  });

  it("keeps acceptance inside explicit publication, not review disposition", () => {
    expect(CatalogProposalDispositionRequestSchema.safeParse({
      decision: "REQUEST_CHANGES",
      reason: "source page is missing",
      idempotencyKey: "review-1",
    }).success).toBe(true);
    expect(CatalogProposalDispositionRequestSchema.safeParse({
      decision: "ACCEPT",
      reason: "would bypass typed publication decisions",
      idempotencyKey: "review-2",
    }).success).toBe(false);
  });

  it("bounds synchronous topo proposals and imports to an executable batch", () => {
    const base = basePlaceProposal();
    const boulder = {
      ...base.changes[0],
      localRef: "boulder-1",
      placeKind: "BOULDER" as const,
    };
    const problem = {
      entityKind: "PROBLEM" as const,
      localRef: "problem-1",
      boulder: { kind: "SOURCE" as const, localRef: boulder.localRef },
      name: "Problem 1",
      visibility: "PUBLIC" as const,
    };
    const topos = Array.from({ length: 5 }, (_, index) => ({
      entityKind: "TOPO" as const,
      localRef: `topo-${index}`,
      photoBlobSha256: "a".repeat(64),
      backgroundPixelSha256: "b".repeat(64),
      exportBundleSha256: "c".repeat(64),
      drawingDocumentId: USER_ID,
      drawingExportBundleId: ENTITY_ID,
      visibility: "PUBLIC" as const,
      lines: [{
        problem: { kind: "SOURCE" as const, localRef: problem.localRef },
        layerId: `line-${index}`,
        label: "Problem 1",
      }],
    }));
    expect(CatalogProposalEnvelopeV1Schema.safeParse({
      ...base,
      changes: [boulder, problem, ...topos],
    }).success).toBe(false);
    expect(CatalogRockdevMediaImportRequestV1Schema.safeParse({
      schemaVersion: 1,
      idempotencyKey: "bounded-topo-import",
      topos: topos.map((topo) => ({
        localRef: topo.localRef,
        photoRightsStatement: "Photo rights reviewed.",
        exportRightsStatement: "Export rights reviewed.",
      })),
    }).success).toBe(false);
  });
});

describe("RockDB catalog media contracts", () => {
  it("binds Rockdev photos to one explicit source locator", () => {
    const request = photoCopyRequest();
    expect(CatalogMediaCopyRequestV1Schema.safeParse(request).success).toBe(true);
    expect(CatalogMediaCopyRequestV1Schema.safeParse({
      ...request,
      source: {
        ...request.source,
        sourceLocator: { kind: "MERGIN_IMPORT", requestId: "not-a-uuid" },
      },
    }).success).toBe(false);
  });

  it("requires Drawpile source and Catalog destination keys to be digest-derived", () => {
    const digest = "a".repeat(64);
    const request = {
      schemaVersion: 1 as const,
      requestId: REQUEST_ID,
      proposalId: PROPOSAL_ID,
      topoLocalRef: "topo-1",
      source: {
        kind: "DRAWPILE_TOPO_PNG" as const,
        drawingDocumentId: USER_ID,
        drawingExportBundleId: ENTITY_ID,
        exportArtifactId: PROPOSAL_ID,
        objectKey: `sha256/aa/${digest}`,
        sha256: digest,
        byteSize: 100,
        mimeType: "image/png" as const,
        exportBundleSha256: "b".repeat(64),
        exportManifestSha256: "c".repeat(64),
        lineMappingSha256: "d".repeat(64),
      },
    };
    expect(CatalogMediaCopyRequestV1Schema.safeParse(request).success).toBe(true);
    expect(CatalogMediaCopyRequestV1Schema.safeParse({
      ...request,
      source: { ...request.source, objectKey: "exports/topo.png" },
    }).success).toBe(false);
    const receipt = copyReceipt(request.source.sha256, request.source.mimeType);
    expect(CatalogMediaCopyReceiptV1Schema.safeParse(receipt).success).toBe(true);
    expect(CatalogMediaCopyReceiptV1Schema.safeParse({
      ...receipt,
      catalogObjectKey: `catalog/sha256/ff/${digest}`,
    }).success).toBe(false);
  });

  it("requires strict, digest-bearing Rockdev source receipts", () => {
    const request = photoCopyRequest();
    const receipt = {
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-source.v1",
      requestId: request.requestId,
      copyRequestSha256: "1".repeat(64),
      sourceObjectKey: request.source.objectKey,
      sha256: request.source.sha256,
      byteSize: request.source.byteSize,
      mimeType: request.source.mimeType,
      width: request.source.width,
      height: request.source.height,
      canonicalPixelSha256: request.source.canonicalPixelSha256,
      pixelDecoderSha256: request.source.pixelDecoderSha256,
      servedAt: "2026-08-20T12:00:00.000Z",
      receiptSha256: "2".repeat(64),
    };
    expect(RockdevCatalogSourceReceiptV1Schema.safeParse(receipt).success).toBe(true);
    expect(RockdevCatalogSourceReceiptV1Schema.safeParse({ ...receipt, localPath: "/tmp/x" }).success)
      .toBe(false);
  });
});

describe("external provider contracts", () => {
  it("requires a paired resource target and separates list scopes", () => {
    const request = {
      schemaVersion: 1,
      contract: "topomare.platform.request-authorization.v1",
      requestId: REQUEST_ID,
      method: "GET",
      path: "/v1/catalog/review/proposals",
      credential: { kind: "BEARER", authorization: "Bearer opaque-token" },
      permissionKey: "catalog.review",
      requestResourceScope: true,
    };
    expect(PlatformAuthorizationRequestV1Schema.safeParse(request).success).toBe(true);
    expect(PlatformAuthorizationRequestV1Schema.safeParse({
      ...request,
      resourceType: "catalog.proposal",
    }).success).toBe(false);
    expect(PlatformAuthorizationRequestV1Schema.safeParse({
      ...request,
      resourceType: "catalog.proposal",
      resourceId: PROPOSAL_ID,
    }).success).toBe(false);
  });

  it("makes deny/allow scopes unambiguous and visibilities unique", () => {
    expect(PlatformResourceScopeV1Schema.safeParse({
      resourceType: "catalog.proposal",
      allowAll: false,
      allowedResourceIds: [PROPOSAL_ID],
      deniedResourceIds: [PROPOSAL_ID],
    }).success).toBe(false);
    expect(PlatformResourceScopeV1Schema.safeParse({
      resourceType: "catalog.proposal",
      allowAll: false,
      allowedResourceIds: Array.from({ length: 1_001 }, (_, index) =>
        `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`),
      deniedResourceIds: [],
    }).success).toBe(false);
    expect(PlatformResourceScopeV1Schema.safeParse({
      resourceType: "catalog.proposal",
      allowAll: true,
      allowedResourceIds: [PROPOSAL_ID],
      deniedResourceIds: [],
    }).success).toBe(false);
    expect(PlatformAuthorizationResponseV1Schema.safeParse({
      schemaVersion: 1,
      contract: "topomare.platform.request-authorization.v1",
      requestId: REQUEST_ID,
      allowed: true,
      actor: { topomareUserId: USER_ID, displayName: "Curator", credentialKind: "BEARER" },
      catalogVisibilities: ["PUBLIC", "PUBLIC"],
      evidence: decisionEvidence(),
    }).success).toBe(false);
  });

  it("requires expiring unique Rockdev proposal evidence", () => {
    const topo = {
      localRef: "topo-1",
      sourceSnapshotId: USER_ID,
      photoSource: photoCopyRequest().source,
      exportSource: drawpileSource(),
      lines: [{
        rockdevLineId: ENTITY_ID,
        semanticLayerId: "line-1",
        drawpileLayerId: 1,
        problem: { kind: "SOURCE", localRef: "problem-1" },
        label: "Problem 1",
        sortOrder: 0,
      }],
      lineMappingSha256: "8".repeat(64),
    };
    const response = {
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-evidence.v1",
      requestId: REQUEST_ID,
      proposalId: PROPOSAL_ID,
      proposalPayloadSha256: "9".repeat(64),
      generatedAt: "2026-08-20T12:00:00.000Z",
      expiresAt: "2026-08-20T12:05:00.000Z",
      topos: [topo],
      evidenceSha256: "a".repeat(64),
    };
    expect(RockdevCatalogEvidenceResponseV1Schema.safeParse(response).success).toBe(true);
    expect(RockdevCatalogEvidenceResponseV1Schema.safeParse({
      ...response,
      expiresAt: response.generatedAt,
    }).success).toBe(false);
    expect(RockdevCatalogEvidenceResponseV1Schema.safeParse({
      ...response,
      topos: [topo, topo],
    }).success).toBe(false);
  });
});

describe("catalog read contracts", () => {
  it("models paged ancestry and explicit hierarchy child counts", () => {
    expect(CatalogSearchPageSchema.parse({
      results: [{
        id: ENTITY_ID,
        entityKind: "PROBLEM",
        name: "North Ridge",
        parentId: USER_ID,
        ancestors: [{ id: USER_ID, placeKind: "BOULDER", name: "North Block" }],
        gradeSystem: "Font",
        gradeValue: "6A",
        visibility: "MEMBERS",
        version: 2,
        updatedAt: "2026-08-20T12:00:00.000Z",
        rank: 0.91,
      }],
      total: 1,
      limit: 25,
      offset: 0,
    }).total).toBe(1);
    expect(CatalogTreeNodeSchema.parse({
      id: ENTITY_ID,
      entityKind: "PLACE",
      placeKind: "AREA",
      name: "Test Area",
      visibility: "PUBLIC",
      version: 1,
      updatedAt: "2026-08-20T12:00:00.000Z",
      childCount: 3,
    }).childCount).toBe(3);
  });

  it("requires canonical media evidence on every discoverable topo", () => {
    const mediaAsset = {
      assetId: USER_ID,
      objectKey: `catalog/sha256/aa/${"a".repeat(64)}`,
      sha256: "a".repeat(64),
      mimeType: "image/png" as const,
      byteSize: 100,
      width: 10,
      height: 20,
      canonicalPixelSha256: "b".repeat(64),
      pixelDecoderSha256: "c".repeat(64),
    };
    const topo = {
      id: ENTITY_ID,
      entityKind: "TOPO" as const,
      name: "North Block topo",
      ancestors: [],
      summary: "3 lines",
      topoMedia: {
        checkpointId: PROPOSAL_ID,
        photo: mediaAsset,
        export: { ...mediaAsset, assetId: REQUEST_ID },
      },
      visibility: "PUBLIC" as const,
      version: 1,
      updatedAt: "2026-08-20T12:00:00.000Z",
      rank: 0.8,
    };
    expect(CatalogSearchPageSchema.safeParse({
      results: [topo], total: 1, limit: 25, offset: 0,
    }).success).toBe(true);
    const { topoMedia: _media, ...missingMedia } = topo;
    expect(CatalogSearchPageSchema.safeParse({
      results: [missingMedia], total: 1, limit: 25, offset: 0,
    }).success).toBe(false);
  });
});

function basePlaceProposal() {
  return {
    schemaVersion: 1 as const,
    sourceSystem: "ROCKDEV" as const,
    sourceRecordId: "site-1",
    sourceVersion: "aggregate-1",
    idempotencyKey: "rockdev-site-1-aggregate-1",
    submittedByUserId: USER_ID,
    changes: [{
      entityKind: "PLACE" as const,
      localRef: "place-1",
      placeKind: "AREA" as const,
      name: "Test Area",
      aliases: [],
      location: { type: "Point" as const, coordinates: [-9.14, 38.72] as [number, number] },
      visibility: "MEMBERS" as const,
    }],
    provenance: [{ kind: "FIELD_OBSERVATION" as const, reference: "rockdev-observation-1" }],
  };
}

function photoCopyRequest() {
  const digest = "a".repeat(64);
  return {
    schemaVersion: 1 as const,
    requestId: REQUEST_ID,
    proposalId: PROPOSAL_ID,
    topoLocalRef: "topo-1",
    source: {
      kind: "ROCKDEV_PHOTO" as const,
      protectedPhotoId: USER_ID,
      blobId: ENTITY_ID,
      sourceLocator: { kind: "MERGIN_IMPORT" as const, requestId: USER_ID },
      objectKey: `protected/sha256/aa/${digest}`,
      sha256: digest,
      byteSize: 100,
      mimeType: "image/jpeg" as const,
      width: 10,
      height: 20,
      canonicalPixelSha256: "b".repeat(64),
      pixelDecoderSha256: "c".repeat(64),
    },
  };
}

function drawpileSource() {
  const digest = "d".repeat(64);
  return {
    kind: "DRAWPILE_TOPO_PNG" as const,
    drawingDocumentId: USER_ID,
    drawingExportBundleId: ENTITY_ID,
    exportArtifactId: PROPOSAL_ID,
    objectKey: `sha256/dd/${digest}`,
    sha256: digest,
    byteSize: 200,
    mimeType: "image/png" as const,
    exportBundleSha256: "e".repeat(64),
    exportManifestSha256: "f".repeat(64),
    lineMappingSha256: "8".repeat(64),
  };
}

function copyReceipt(digest: string, mimeType: "image/jpeg" | "image/png" | "image/webp") {
  return {
    schemaVersion: 1,
    requestId: REQUEST_ID,
    requestSha256: "1".repeat(64),
    catalogObjectKey: `catalog/sha256/${digest.slice(0, 2)}/${digest}`,
    sha256: digest,
    byteSize: 100,
    mimeType,
    width: 10,
    height: 20,
    canonicalPixelSha256: "2".repeat(64),
    pixelDecoderSha256: "3".repeat(64),
    verifierId: "rockdb-media-test",
    verifiedAt: "2026-08-20T12:00:00.000Z",
    receiptSha256: "4".repeat(64),
  };
}

function decisionEvidence() {
  return {
    decisionId: ENTITY_ID,
    issuedAt: "2026-08-20T12:00:00.000Z",
    expiresAt: "2026-08-20T12:05:00.000Z",
    decisionSha256: "a".repeat(64),
  };
}
