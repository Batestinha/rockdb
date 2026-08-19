import { describe, expect, it } from "vitest";
import {
  MerginProtectedPromotionIntentV1Schema,
  MerginProtectedPromotionOutcomeV1Schema,
  MerginProtectedPromotionRejectionV1Schema,
  MerginProtectedPromotionReceiptV1Schema,
  SourceImageInventoryRequestV1Schema,
  SourceImageInventoryResponseV1Schema,
  SourceImageObjectEvidenceV1Schema,
  SourceImageReadRequestV1Schema,
  SourceImageWriteRequestV1Schema,
} from "../src/index.js";

const requestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const merginRequest = {
  schemaVersion: 1,
  authority: "MERGIN_IMPORT",
  requestId,
  sourceBinding: {
    schemaVersion: 1,
    kind: "MERGIN_ATTACHMENT",
    providerNamespace: "mergin-primary",
    upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    projectPath: "field/rockdev",
    projectVersion: 4,
    versionManifestSha256: "a".repeat(64),
    relativePath: "photos/east-face.webp",
    manifestFileChangeKind: "UPDATED",
    previousManifestFileSha1: "d".repeat(40),
    manifestFileSha1: "b".repeat(40),
    manifestFileByteSize: 4_096,
  },
  expectedSha256: "c".repeat(64),
  expectedByteSize: 4_096,
} as const;

describe("source image contracts", () => {
  it("accepts exact Mergin and Drawpile immutable source bindings", () => {
    expect(SourceImageWriteRequestV1Schema.parse(merginRequest)).toEqual(merginRequest);
    expect(SourceImageWriteRequestV1Schema.safeParse({
      schemaVersion: 1,
      authority: "DRAWPILE_EXPORT_WRITE",
      requestId,
      sourceBinding: {
        schemaVersion: 1,
        kind: "DRAWPILE_EXPORT",
        drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
        drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
        exportArtifactId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
        artifactRole: "TOPO_PNG",
        sessionUlid: "01hzy3n8w4x6m2j7q9v5t0k1bc",
        resetStartId: 1,
        historyPosition: 200,
        exportBundleSha256: "d".repeat(64),
        exportManifestSha256: "e".repeat(64),
        lineMappingSha256: "f".repeat(64),
      },
      expectedSha256: "1".repeat(64),
      expectedByteSize: 8_192,
    }).success).toBe(true);
  });

  it("rejects cross-authority bindings, traversal, mutable byte declarations, and extras", () => {
    expect(SourceImageWriteRequestV1Schema.safeParse({
      ...merginRequest,
      authority: "DRAWPILE_EXPORT_WRITE",
    }).success).toBe(false);
    expect(SourceImageWriteRequestV1Schema.safeParse({
      ...merginRequest,
      sourceBinding: { ...merginRequest.sourceBinding, relativePath: "../secret.png" },
    }).success).toBe(false);
    expect(SourceImageWriteRequestV1Schema.safeParse({
      ...merginRequest,
      expectedByteSize: 4_095,
    }).success).toBe(false);
    expect(SourceImageWriteRequestV1Schema.safeParse({
      ...merginRequest,
      requestId: requestId.toUpperCase(),
    }).success).toBe(false);
    expect(SourceImageWriteRequestV1Schema.safeParse({
      ...merginRequest,
      callerChosenMimeType: "image/png",
    }).success).toBe(false);
  });

  it("requires exact Mergin added/updated prior-manifest semantics", () => {
    expect(SourceImageWriteRequestV1Schema.safeParse({
      ...merginRequest,
      sourceBinding: {
        ...merginRequest.sourceBinding,
        manifestFileChangeKind: "ADDED",
        previousManifestFileSha1: null,
      },
    }).success).toBe(true);
    for (const sourceBinding of [
      {
        ...merginRequest.sourceBinding,
        manifestFileChangeKind: "ADDED",
        previousManifestFileSha1: "d".repeat(40),
      },
      {
        ...merginRequest.sourceBinding,
        manifestFileChangeKind: "UPDATED",
        previousManifestFileSha1: null,
      },
      {
        ...merginRequest.sourceBinding,
        manifestFileChangeKind: "UPDATED",
        previousManifestFileSha1: merginRequest.sourceBinding.manifestFileSha1,
      },
    ] as const) {
      expect(SourceImageWriteRequestV1Schema.safeParse({
        ...merginRequest,
        sourceBinding,
      }).success).toBe(false);
    }
  });

  it("binds content-addressed object/read identities and caps inventory batches", () => {
    const object = {
      schemaVersion: 1,
      objectKey: `sha256/${"c".repeat(2)}/${"c".repeat(64)}`,
      sha256: "c".repeat(64),
      byteSize: 4_096,
      mimeType: "image/webp",
      width: 320,
      height: 240,
      canonicalPixelSha256: "d".repeat(64),
      pixelDecoderSha256: "e".repeat(64),
      verifiedAt: "2026-08-18T12:00:00.000Z",
    } as const;
    expect(SourceImageObjectEvidenceV1Schema.safeParse(object).success).toBe(true);
    expect(SourceImageObjectEvidenceV1Schema.safeParse({
      ...object,
      objectKey: `sha256/00/${"c".repeat(64)}`,
    }).success).toBe(false);
    expect(SourceImageReadRequestV1Schema.safeParse({
      schemaVersion: 1,
      authority: "MERGIN_IMPORT",
      requestId,
      requestSha256: "1".repeat(64),
      sourceBindingSha256: "2".repeat(64),
      objectKey: object.objectKey,
      sha256: object.sha256,
      receiptSha256: "3".repeat(64),
    }).success).toBe(true);
    expect(SourceImageInventoryRequestV1Schema.safeParse({
      schemaVersion: 1,
      checks: Array.from({ length: 26 }, () => ({ kind: "OBJECT", sha256: "f".repeat(64) })),
    }).success).toBe(false);
    expect(SourceImageInventoryResponseV1Schema.safeParse({
      schemaVersion: 1,
      results: [{
        kind: "OBJECT",
        sha256: "f".repeat(64),
        state: "BYTES_ONLY",
        object: null,
      }],
    }).success).toBe(true);
    expect(SourceImageInventoryResponseV1Schema.safeParse({
      schemaVersion: 1,
      results: [{
        kind: "OBJECT",
        sha256: "f".repeat(64),
        state: "VERIFIED",
        object,
      }],
    }).success).toBe(false);
  });

  it("binds protected Mergin promotion receipts to both durable checkpoints", () => {
    const intent = {
      schemaVersion: 1,
      authority: "MERGIN_PROTECTED_PROMOTION",
      requestId,
      sourceRequestSha256: "1".repeat(64),
      sourceBindingSha256: "2".repeat(64),
      sourceReceiptSha256: "3".repeat(64),
      sourceObjectSha256: "4".repeat(64),
      sourceObjectByteSize: 4_096,
    } as const;
    expect(MerginProtectedPromotionIntentV1Schema.parse(intent)).toEqual(intent);
    const receipt = {
      schemaVersion: 1,
      authority: "MERGIN_PROTECTED_PROMOTION",
      outcome: "PROMOTED",
      requestId,
      promotionIntentSha256: "5".repeat(64),
      sourceRequestSha256: intent.sourceRequestSha256,
      sourceBindingSha256: intent.sourceBindingSha256,
      sourceReceiptSha256: intent.sourceReceiptSha256,
      object: {
        schemaVersion: 1,
        objectKey: `sha256/44/${intent.sourceObjectSha256}`,
        sha256: intent.sourceObjectSha256,
        byteSize: intent.sourceObjectByteSize,
        mimeType: "image/png",
        width: 2,
        height: 3,
        canonicalPixelSha256: "6".repeat(64),
        pixelDecoderSha256: "7".repeat(64),
        verifiedAt: "2026-08-19T12:00:00.000Z",
      },
      receiptSha256: "8".repeat(64),
    } as const;
    expect(MerginProtectedPromotionReceiptV1Schema.parse(receipt)).toEqual(receipt);
    expect(MerginProtectedPromotionReceiptV1Schema.safeParse({
      ...receipt,
      extra: true,
    }).success).toBe(false);
    const rejection = {
      schemaVersion: 1,
      authority: "MERGIN_PROTECTED_PROMOTION",
      outcome: "REJECTED",
      rejectionCode: "PROTECTED_DIGEST_TOMBSTONED",
      requestId,
      promotionIntentSha256: "5".repeat(64),
      sourceRequestSha256: intent.sourceRequestSha256,
      sourceBindingSha256: intent.sourceBindingSha256,
      sourceReceiptSha256: intent.sourceReceiptSha256,
      sourceObjectSha256: intent.sourceObjectSha256,
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",
      targetBindingSha256: "9".repeat(64),
      receiptSha256: "a".repeat(64),
    } as const;
    expect(MerginProtectedPromotionRejectionV1Schema.parse(rejection)).toEqual(rejection);
    expect(MerginProtectedPromotionOutcomeV1Schema.parse(rejection)).toEqual(rejection);
    expect(MerginProtectedPromotionRejectionV1Schema.safeParse({
      ...rejection,
      cleanupRequestId: rejection.cleanupRequestId.toUpperCase(),
    }).success).toBe(false);
  });
});
