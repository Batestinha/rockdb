import { createHash } from "node:crypto";
import {
  canonicalJson,
  type MerginProtectedPromotionIntentV1,
  type MerginProtectedPromotionOutcomeV1,
  type MerginProtectedPromotionRejectionV1,
  type MerginProtectedPromotionReceiptV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  MerginAttachmentDerivedEvidenceSchema,
  MerginAttachmentImportClaimSchema,
  MerginAttachmentWorker,
  MerginHistoricalAttachmentSchema,
  type MerginAttachmentImportClaim,
} from "../src/index.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);
const sha256 = createHash("sha256").update(png).digest("hex");
const sha1 = createHash("sha1").update(png).digest("hex");

const claim: MerginAttachmentImportClaim = {
  schemaVersion: 1,
  importId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21",
  requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21",
  photoSubmissionId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22",
  sourceIntakeBatchId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d23",
  sourceAcceptedEventId: 42,
  sourceFeatureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d24",
  sourceBoulderId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d27",
  sourceBoulderFeatureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d28",
  uploaderUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d25",
  workerInstanceId: "attachment.test-1",
  leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d26",
  leaseExpiresAt: "2026-08-19T12:05:00.000Z",
  attempt: 1,
  capturedAt: "2026-08-19T10:00:00.000Z",
  source: {
    providerNamespace: "topomare-ce",
    localProjectId: "project-1",
    upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
    projectPath: "field/rockdev",
    projectVersion: 4,
    versionManifestSha256: "1".repeat(64),
    merginAuthor: "field-scout",
    relativePath: "photos/site/photo.png",
  },
  hints: { sha256: null, byteSize: null, mimeType: null, width: null, height: null },
  stagedRequest: null,
  sourceReceipt: null,
  promotionIntent: null,
  protectedReceipt: null,
  promotionRejection: null,
};

const historical = {
  schemaVersion: 1 as const,
  providerNamespace: claim.source.providerNamespace,
  upstreamProjectId: claim.source.upstreamProjectId,
  projectPath: claim.source.projectPath,
  projectVersion: claim.source.projectVersion,
  versionManifestSha256: claim.source.versionManifestSha256,
  merginAuthor: claim.source.merginAuthor,
  versionCreatedAt: "2026-08-19T10:00:00.000Z",
  relativePath: claim.source.relativePath,
  manifestFileChangeKind: "UPDATED" as const,
  previousManifestFileSha1: "0".repeat(40),
  manifestFileSha1: sha1,
  manifestFileByteSize: png.length,
  bytes: new Uint8Array(png),
};

const stagedRequest: SourceImageWriteRequestV1 = {
  schemaVersion: 1,
  authority: "MERGIN_IMPORT",
  requestId: claim.requestId,
  sourceBinding: {
    schemaVersion: 1,
    kind: "MERGIN_ATTACHMENT",
    providerNamespace: claim.source.providerNamespace,
    upstreamProjectId: claim.source.upstreamProjectId,
    projectPath: claim.source.projectPath,
    projectVersion: claim.source.projectVersion,
    versionManifestSha256: claim.source.versionManifestSha256,
    relativePath: claim.source.relativePath,
    manifestFileChangeKind: historical.manifestFileChangeKind,
    previousManifestFileSha1: historical.previousManifestFileSha1,
    manifestFileSha1: sha1,
    manifestFileByteSize: png.length,
  },
  expectedSha256: sha256,
  expectedByteSize: png.length,
};
const receiptBody = {
  schemaVersion: 1 as const,
  authority: "MERGIN_IMPORT" as const,
  requestId: claim.requestId,
  requestSha256: createHash("sha256").update(canonicalJson(stagedRequest)).digest("hex"),
  sourceBindingSha256: createHash("sha256")
    .update(canonicalJson(stagedRequest.sourceBinding))
    .digest("hex"),
  object: {
    schemaVersion: 1 as const,
    objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
    sha256,
    byteSize: png.length,
    mimeType: "image/png",
    width: 2,
    height: 2,
    canonicalPixelSha256:
      "cbf6bf51fff5d3809d7df963af5c55f605980451d9114cfb83761b88cf6d1ec4",
    pixelDecoderSha256:
      "b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264",
    verifiedAt: "2026-08-19T10:00:01.000Z",
  },
};
const receipt: SourceImageReceiptV1 = {
  ...receiptBody,
  receiptSha256: createHash("sha256").update(canonicalJson(receiptBody)).digest("hex"),
};

const promotionIntent: MerginProtectedPromotionIntentV1 = {
  schemaVersion: 1,
  authority: "MERGIN_PROTECTED_PROMOTION",
  requestId: claim.requestId,
  sourceRequestSha256: receipt.requestSha256,
  sourceBindingSha256: receipt.sourceBindingSha256,
  sourceReceiptSha256: receipt.receiptSha256,
  sourceObjectSha256: receipt.object.sha256,
  sourceObjectByteSize: receipt.object.byteSize,
};
const protectedReceiptBody = {
  schemaVersion: 1 as const,
  authority: "MERGIN_PROTECTED_PROMOTION" as const,
  outcome: "PROMOTED" as const,
  requestId: claim.requestId,
  promotionIntentSha256: createHash("sha256")
    .update(canonicalJson(promotionIntent))
    .digest("hex"),
  sourceRequestSha256: promotionIntent.sourceRequestSha256,
  sourceBindingSha256: promotionIntent.sourceBindingSha256,
  sourceReceiptSha256: promotionIntent.sourceReceiptSha256,
  object: { ...receipt.object, verifiedAt: "2026-08-19T09:59:59.000Z" },
};
const protectedReceipt: MerginProtectedPromotionReceiptV1 = {
  ...protectedReceiptBody,
  receiptSha256: createHash("sha256")
    .update(canonicalJson(protectedReceiptBody))
    .digest("hex"),
};
const promotionRejectionBody = {
  schemaVersion: 1 as const,
  authority: "MERGIN_PROTECTED_PROMOTION" as const,
  outcome: "REJECTED" as const,
  rejectionCode: "PROTECTED_DIGEST_TOMBSTONED" as const,
  requestId: claim.requestId,
  promotionIntentSha256: createHash("sha256")
    .update(canonicalJson(promotionIntent))
    .digest("hex"),
  sourceRequestSha256: promotionIntent.sourceRequestSha256,
  sourceBindingSha256: promotionIntent.sourceBindingSha256,
  sourceReceiptSha256: promotionIntent.sourceReceiptSha256,
  sourceObjectSha256: promotionIntent.sourceObjectSha256,
  cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d29",
  targetBindingSha256: "a".repeat(64),
};
const promotionRejection: MerginProtectedPromotionRejectionV1 = {
  ...promotionRejectionBody,
  receiptSha256: createHash("sha256")
    .update(canonicalJson(promotionRejectionBody))
    .digest("hex"),
};

function harness(input?: {
  claimed?: MerginAttachmentImportClaim;
  read?: () => Promise<unknown>;
  bindSource?: () => Promise<void>;
  reconcile?: () => Promise<SourceImageReceiptV1 | undefined>;
  promote?: () => Promise<MerginProtectedPromotionOutcomeV1>;
}) {
  const order: string[] = [];
  const database = {
    claim: vi.fn(async () => input?.claimed ?? claim),
    stage: vi.fn(async () => { order.push("stage"); return true; }),
    fail: vi.fn(async () => { order.push("fail"); }),
    quarantine: vi.fn(async () => { order.push("quarantine"); }),
    bindSourceReceipt: vi.fn(async () => {
      order.push("bind-source");
      await input?.bindSource?.();
      return true;
    }),
    beginPromotion: vi.fn(async () => {
      order.push("begin-promotion");
      return promotionIntent;
    }),
    bindProtectedReceipt: vi.fn(async () => { order.push("bind-protected"); }),
    bindPromotionRejection: vi.fn(async () => { order.push("bind-rejection"); }),
    resolve: vi.fn(async () => { order.push("resolve"); }),
  };
  const transport = {
    readHistoricalAttachment: vi.fn(input?.read ?? (async () => historical)),
  };
  const gateway = {
    publish: vi.fn(async () => {
      order.push("publish");
      return { request: {} as never, receipt };
    }),
    reconcileSourceReceipt: vi.fn(input?.reconcile ?? (async () => {
      order.push("reconcile");
      return undefined;
    })),
    promote: vi.fn(async () => {
      order.push("promote");
      return input?.promote ? input.promote() : protectedReceipt;
    }),
  };
  return {
    order,
    database,
    transport,
    gateway,
    worker: new MerginAttachmentWorker(database, transport, gateway, {
      workerInstanceId: "attachment.test-1",
      leaseSeconds: 300,
      maximumPixels: 100,
    }),
  };
}

describe("Mergin historical attachment worker", () => {
  it("binds source evidence before beginning and resolving protected promotion", async () => {
    const subject = harness();
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.order).toEqual([
      "stage",
      "publish",
      "bind-source",
      "begin-promotion",
      "promote",
      "bind-protected",
      "resolve",
    ]);
    expect(subject.database.stage).toHaveBeenCalledWith(
      claim,
      expect.objectContaining({
        manifestFileChangeKind: "UPDATED",
        previousManifestFileSha1: "0".repeat(40),
        observedSha256: sha256,
        observedByteSize: png.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
      }),
      expect.objectContaining({
        authority: "MERGIN_IMPORT",
        requestId: claim.requestId,
        expectedSha256: sha256,
        sourceBinding: expect.objectContaining({
          manifestFileChangeKind: "UPDATED",
          previousManifestFileSha1: "0".repeat(40),
        }),
      }),
    );
    expect(subject.database.bindSourceReceipt).toHaveBeenCalledWith(claim, receipt);
    expect(subject.database.beginPromotion).toHaveBeenCalledWith(claim);
    expect(subject.gateway.promote).toHaveBeenCalledWith(promotionIntent, receipt);
    expect(subject.database.bindProtectedReceipt).toHaveBeenCalledWith(
      claim,
      protectedReceipt,
    );
  });

  it("treats nullable declarations as hints and quarantines only a present mismatch", async () => {
    const mismatched: MerginAttachmentImportClaim = {
      ...claim,
      hints: { ...claim.hints, width: 3 },
    };
    const subject = harness({ claimed: mismatched });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.database.quarantine).toHaveBeenCalledWith(
      mismatched,
      "declared_hint_mismatch",
      expect.objectContaining({ mismatchedFields: ["width"] }),
    );
    expect(subject.database.stage).not.toHaveBeenCalled();
    expect(subject.gateway.publish).not.toHaveBeenCalled();
  });

  it("maps a transient upstream timeout to a leased retry without leaking details", async () => {
    const error = Object.assign(new Error("secret response body"), {
      code: "upstream_timeout",
    });
    const subject = harness({ read: async () => { throw error; } });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.database.fail).toHaveBeenCalledWith(claim, "upstream_timeout");
    expect(subject.database.quarantine).not.toHaveBeenCalled();
  });

  it("does not convert a post-publish database outage into a retry result", async () => {
    const subject = harness({
      bindSource: async () => { throw new Error("database unavailable"); },
    });
    await expect(subject.worker.runOnce()).rejects.toThrow("database unavailable");
    expect(subject.order).toEqual(["stage", "publish", "bind-source"]);
    expect(subject.database.fail).not.toHaveBeenCalled();
    expect(subject.database.resolve).not.toHaveBeenCalled();
  });

  it("reconciles an attempt-10 lost source response without CE and continues promotion", async () => {
    const recoveryClaim = MerginAttachmentImportClaimSchema.parse({
      ...claim,
      attempt: 10,
      stagedRequest,
    });
    const subject = harness({
      claimed: recoveryClaim,
      read: async () => { throw new Error("CE unavailable"); },
      reconcile: async () => receipt,
    });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.database.bindSourceReceipt).toHaveBeenCalledWith(recoveryClaim, receipt);
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
    expect(subject.database.stage).not.toHaveBeenCalled();
    expect(subject.gateway.publish).not.toHaveBeenCalled();
    expect(subject.database.resolve).toHaveBeenCalledWith(recoveryClaim);
  });

  it.each([
    [
      "change kind",
      { manifestFileChangeKind: "ADDED" as const, previousManifestFileSha1: null },
    ],
    [
      "prior SHA1",
      { manifestFileChangeKind: "UPDATED" as const, previousManifestFileSha1: "2".repeat(40) },
    ],
  ])("quarantines a staged replay with changed $0 provenance", async (_label, change) => {
    const recoveryClaim = MerginAttachmentImportClaimSchema.parse({
      ...claim,
      stagedRequest,
    });
    const subject = harness({
      claimed: recoveryClaim,
      read: async () => ({ ...historical, ...change }),
    });

    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.database.quarantine).toHaveBeenCalledWith(
      recoveryClaim,
      "historical_identity_mismatch",
      expect.objectContaining({ errorCode: "worker_historical_echo_mismatch" }),
    );
    expect(subject.database.stage).not.toHaveBeenCalled();
    expect(subject.gateway.publish).not.toHaveBeenCalled();
  });

  it("rejects invalid ADDED/UPDATED provenance pairs in historical and derived evidence", () => {
    const invalidPairs = [
      { manifestFileChangeKind: "ADDED", previousManifestFileSha1: "0".repeat(40) },
      { manifestFileChangeKind: "UPDATED", previousManifestFileSha1: null },
      { manifestFileChangeKind: "UPDATED", previousManifestFileSha1: sha1 },
    ] as const;
    for (const invalidPair of invalidPairs) {
      expect(MerginHistoricalAttachmentSchema.safeParse({
        ...historical,
        ...invalidPair,
      }).success).toBe(false);
      expect(MerginAttachmentDerivedEvidenceSchema.safeParse({
        schemaVersion: 1,
        versionCreatedAt: historical.versionCreatedAt,
        manifestFileSha1: sha1,
        manifestFileByteSize: png.length,
        observedSha256: sha256,
        observedByteSize: png.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        canonicalPixelSha256: receipt.object.canonicalPixelSha256,
        pixelDecoderSha256: receipt.object.pixelDecoderSha256,
        ...invalidPair,
      }).success).toBe(false);
    }
  });

  it("promotes an exact bound source receipt without CE, decode, stage, or source replay", async () => {
    const boundClaim = MerginAttachmentImportClaimSchema.parse({
      ...claim,
      attempt: 10,
      stagedRequest,
      sourceReceipt: receipt,
    });
    const subject = harness({
      claimed: boundClaim,
      read: async () => { throw new Error("CE unavailable"); },
    });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.order).toEqual([
      "begin-promotion",
      "promote",
      "bind-protected",
      "resolve",
    ]);
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
    expect(subject.database.stage).not.toHaveBeenCalled();
    expect(subject.gateway.publish).not.toHaveBeenCalled();
    expect(subject.gateway.reconcileSourceReceipt).not.toHaveBeenCalled();
  });

  it("resolves an exact bound protected receipt without CE or gateway access", async () => {
    const boundClaim = MerginAttachmentImportClaimSchema.parse({
      ...claim,
      attempt: 10,
      stagedRequest,
      sourceReceipt: receipt,
      promotionIntent,
      protectedReceipt,
    });
    const subject = harness({
      claimed: boundClaim,
      read: async () => { throw new Error("CE unavailable"); },
    });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.order).toEqual(["resolve"]);
    expect(subject.database.resolve).toHaveBeenCalledWith(boundClaim);
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
    expect(subject.database.stage).not.toHaveBeenCalled();
    expect(subject.gateway.publish).not.toHaveBeenCalled();
    expect(subject.database.bindSourceReceipt).not.toHaveBeenCalled();
    expect(subject.database.beginPromotion).not.toHaveBeenCalled();
    expect(subject.gateway.promote).not.toHaveBeenCalled();
  });

  it("binds a durable tombstone rejection before database resolution", async () => {
    const intentClaim = MerginAttachmentImportClaimSchema.parse({
      ...claim,
      attempt: 10,
      stagedRequest,
      sourceReceipt: receipt,
      promotionIntent,
    });
    const subject = harness({
      claimed: intentClaim,
      read: async () => { throw new Error("CE unavailable"); },
      promote: async () => promotionRejection,
    });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.order).toEqual(["promote", "bind-rejection", "resolve"]);
    expect(subject.database.bindPromotionRejection).toHaveBeenCalledWith(
      intentClaim,
      promotionRejection,
    );
    expect(subject.database.bindProtectedReceipt).not.toHaveBeenCalled();
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
  });

  it("resolves a reclaimed bound tombstone rejection without CE or gateway access", async () => {
    const rejectedClaim = MerginAttachmentImportClaimSchema.parse({
      ...claim,
      attempt: 10,
      stagedRequest,
      sourceReceipt: receipt,
      promotionIntent,
      promotionRejection,
    });
    const subject = harness({
      claimed: rejectedClaim,
      read: async () => { throw new Error("CE unavailable"); },
    });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.order).toEqual(["resolve"]);
    expect(subject.database.resolve).toHaveBeenCalledWith(rejectedClaim);
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
    expect(subject.gateway.promote).not.toHaveBeenCalled();
    expect(subject.database.bindPromotionRejection).not.toHaveBeenCalled();
  });

  it("returns false when no durable claim is available", async () => {
    const subject = harness();
    subject.database.claim.mockResolvedValueOnce(undefined);
    await expect(subject.worker.runOnce()).resolves.toBe(false);
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
  });
});
