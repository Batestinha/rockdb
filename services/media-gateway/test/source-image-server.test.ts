import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  type MediaCleanupPurgeRequest,
  type MerginProtectedPromotionIntentV1,
  type MerginProtectedPromotionOutcomeV1,
  type MerginProtectedPromotionRejectionV1,
  type MerginProtectedPromotionReceiptV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import type { MediaGatewayConfig } from "../src/config.js";
import { decodeImageEvidence, pixelDecoderSha256 } from "../src/decoder.js";
import { createMediaGatewayServer } from "../src/server.js";
import { SourceImageStore } from "../src/source-image-store.js";
import {
  MediaStore,
  MediaStoreError,
  type FinalizedUploadRecord,
  type ObjectMetadata,
  type ProtectedObjectTombstoneEvidence,
  type UploadAuthorizationRecord,
} from "../src/store.js";

const temporaryDirectories: string[] = [];
const requestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const tokens = {
  api: "api-service-token-that-is-at-least-thirty-two-bytes",
  retention: "retention-token-that-is-at-least-thirty-two-bytes",
  mergin: "mergin-import-token-that-is-at-least-thirty-two-bytes",
  promotion: "mergin-promotion-token-that-is-at-least-thirty-two-bytes",
  drawpile: "drawpile-export-token-that-is-at-least-thirty-two-bytes",
  catalog: "catalog-source-read-token-that-is-at-least-thirty-two-bytes",
  catalogCopy: "catalog-copy-token-that-is-at-least-thirty-two-bytes",
} as const;

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture(options?: {
  protectedStoreFactory?: (dataRoot: string) => MediaStore;
}) {
  const dataRoot = await mkdtemp(join(tmpdir(), "topomare-source-server-"));
  temporaryDirectories.push(dataRoot);
  const bytes = await sharp({
    create: { width: 6, height: 4, channels: 3, background: { r: 80, g: 120, b: 160 } },
  }).png().toBuffer();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const request: SourceImageWriteRequestV1 = {
    schemaVersion: 1,
    authority: "MERGIN_IMPORT",
    requestId,
    sourceBinding: {
      schemaVersion: 1,
      kind: "MERGIN_ATTACHMENT",
      providerNamespace: "mergin-primary",
      upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
      projectPath: "field/rockdev",
      projectVersion: 9,
      versionManifestSha256: "a".repeat(64),
      relativePath: "photos/west-wall.png",
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: "0".repeat(40),
      manifestFileSha1: createHash("sha1").update(bytes).digest("hex"),
      manifestFileByteSize: bytes.length,
    },
    expectedSha256: sha256,
    expectedByteSize: bytes.length,
  };
  const config: MediaGatewayConfig = {
    httpHost: "127.0.0.1",
    httpPort: 59090,
    publicOrigin: "https://media.test.invalid",
    rockdevOrigin: "https://rockdev.test.invalid",
    dataRoot,
    serviceToken: tokens.api,
    retentionServiceToken: tokens.retention,
    merginImportToken: tokens.mergin,
    merginProtectedPromotionToken: tokens.promotion,
    drawpileExportWriteToken: tokens.drawpile,
    catalogSourceReadToken: tokens.catalog,
    catalogCopyToken: tokens.catalogCopy,
    catalogCopyVerifierId: "media-gateway-catalog-copy-test-v1",
    capabilityHmacKey: Buffer.alloc(32, 7),
    pixelDecoderSha256: pixelDecoderSha256(),
    maxUploadBytes: 1_000_000,
    maxPixels: 1_000,
    maxUploadAuthorizationSeconds: 900,
    readAuthorizationSeconds: 300,
    maxConcurrentFinalizations: 2,
    maxConcurrentUploads: 4,
    maxConcurrentReads: 8,
    maxConcurrentSourceWrites: 2,
    maxConcurrentSourceReads: 4,
    maxConcurrentCatalogCopies: 2,
  };
  const operationalErrors: string[] = [];
  const protectedStore = options?.protectedStoreFactory?.(dataRoot) ??
    new MediaStore(dataRoot, config.maxUploadBytes);
  const sourceImageStore = new SourceImageStore(dataRoot, config.maxUploadBytes);
  const server = await createMediaGatewayServer({
    config,
    store: protectedStore,
    sourceImageStore,
    now: () => new Date("2026-08-18T12:00:00.000Z"),
    reportOperationalError: (code) => operationalErrors.push(code),
  });
  return {
    server,
    config,
    dataRoot,
    bytes,
    sha256,
    request,
    protectedStore,
    sourceImageStore,
    operationalErrors,
  };
}

function encoded(request: SourceImageWriteRequestV1): string {
  return Buffer.from(canonicalJson(request), "utf8").toString("base64url");
}

function writeHeaders(token: string, request: SourceImageWriteRequestV1) {
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/octet-stream",
    "x-topomare-source-request": encoded(request),
  };
}

function promotionIntent(receipt: SourceImageReceiptV1): MerginProtectedPromotionIntentV1 {
  return {
    schemaVersion: 1,
    authority: "MERGIN_PROTECTED_PROMOTION",
    requestId: receipt.requestId,
    sourceRequestSha256: receipt.requestSha256,
    sourceBindingSha256: receipt.sourceBindingSha256,
    sourceReceiptSha256: receipt.receiptSha256,
    sourceObjectSha256: receipt.object.sha256,
    sourceObjectByteSize: receipt.object.byteSize,
  };
}

function promotionHeaders(token: string, intent: MerginProtectedPromotionIntentV1) {
  return {
    authorization: `Bearer ${token}`,
    "x-topomare-promotion-intent": Buffer.from(canonicalJson(intent), "utf8")
      .toString("base64url"),
  };
}

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function protectedPromotionReceipt(
  intent: MerginProtectedPromotionIntentV1,
  object: ObjectMetadata,
): MerginProtectedPromotionReceiptV1 {
  const body = {
    schemaVersion: 1 as const,
    authority: "MERGIN_PROTECTED_PROMOTION" as const,
    outcome: "PROMOTED" as const,
    requestId: intent.requestId,
    promotionIntentSha256: canonicalSha256(intent),
    sourceRequestSha256: intent.sourceRequestSha256,
    sourceBindingSha256: intent.sourceBindingSha256,
    sourceReceiptSha256: intent.sourceReceiptSha256,
    object,
  };
  return { ...body, receiptSha256: canonicalSha256(body) };
}

function protectedCleanupRequest(
  object: ObjectMetadata,
  cleanupRequestId: string,
  blobId: string,
): MediaCleanupPurgeRequest {
  return {
    schemaVersion: 1,
    cleanupRequestId,
    leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f1501e",
    workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f1501f",
    leaseExpiresAt: "2026-08-18T12:05:00.000Z",
    targetBindingSha256: "e".repeat(64),
    target: {
      kind: "PROTECTED_OBJECT",
      blobId,
      storageKey: object.objectKey,
      sha256: object.sha256,
      byteSize: object.byteSize,
      mimeType: object.mimeType,
      width: object.width,
      height: object.height,
      verifiedAt: object.verifiedAt,
    },
  };
}

async function retainSourceWithPriorDecoder(
  sourceImageStore: SourceImageStore,
  request: SourceImageWriteRequestV1,
  bytes: Buffer,
): Promise<SourceImageReceiptV1> {
  const evidence = await decodeImageEvidence(bytes, 1_000);
  return sourceImageStore.put(request, bytes, {
    ...evidence,
    pixelDecoderSha256: "f".repeat(64),
  }, () => new Date("2026-08-17T12:00:00.000Z"));
}

async function damageRetainedSourceObject(
  dataRoot: string,
  receipt: SourceImageReceiptV1,
  failure: "missing" | "corrupt",
): Promise<void> {
  const path = join(
    dataRoot,
    "source-images",
    "objects",
    "sha256",
    receipt.object.sha256.slice(0, 2),
    receipt.object.sha256,
  );
  if (failure === "missing") {
    await rm(path);
  } else {
    await writeFile(path, Buffer.alloc(receipt.object.byteSize, 0x41), { mode: 0o600 });
  }
}

function sourceFinalizationAuthorization(
  receipt: SourceImageReceiptV1,
  uploadId = receipt.requestId,
): UploadAuthorizationRecord {
  return {
    schemaVersion: 1,
    uploadId,
    stagedObjectKey: `staged/rockdev/${uploadId}`,
    expectedSha256: receipt.object.sha256,
    expectedByteSize: receipt.object.byteSize,
    expectedMimeType: receipt.object.mimeType,
    expectedWidth: receipt.object.width,
    expectedHeight: receipt.object.height,
    expiresAt: receipt.object.verifiedAt,
  };
}

class FailFirstPromotionOutcomeStore extends MediaStore {
  #failPromotedOutcome = true;

  override async saveMerginProtectedPromotionOutcome(
    outcome: MerginProtectedPromotionOutcomeV1,
  ): Promise<MerginProtectedPromotionOutcomeV1> {
    if (this.#failPromotedOutcome && outcome.outcome === "PROMOTED") {
      this.#failPromotedOutcome = false;
      throw new Error("simulated crash after finalization");
    }
    return super.saveMerginProtectedPromotionOutcome(outcome);
  }
}

class NoSourceFinalizationStore extends MediaStore {
  sourceFinalizationCalls = 0;

  override async ensureSourceObjectFinalized(
    _authorization: UploadAuthorizationRecord,
    _object: ObjectMetadata,
    _sourceBytes: Buffer,
  ): Promise<FinalizedUploadRecord> {
    this.sourceFinalizationCalls += 1;
    throw new Error("a retained finalized checkpoint must not be rewritten");
  }
}

class SyntheticTombstoneStore extends MediaStore {
  tombstoneObject: ObjectMetadata | undefined;

  override async ensureSourceObjectFinalized(
    _authorization: UploadAuthorizationRecord,
    _object: ObjectMetadata,
    _sourceBytes: Buffer,
  ): Promise<FinalizedUploadRecord> {
    throw new MediaStoreError("tombstoned");
  }

  override async readProtectedObjectTombstoneEvidence(
    _sha256: string,
  ): Promise<ProtectedObjectTombstoneEvidence | undefined> {
    return this.tombstoneObject
      ? {
          cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f1508a",
          targetBindingSha256: "d".repeat(64),
          object: this.tombstoneObject,
        }
      : undefined;
  }
}

function readRequest(receipt: SourceImageReceiptV1) {
  return {
    schemaVersion: 1 as const,
    authority: receipt.authority,
    requestId: receipt.requestId,
    requestSha256: receipt.requestSha256,
    sourceBindingSha256: receipt.sourceBindingSha256,
    objectKey: receipt.object.objectKey,
    sha256: receipt.object.sha256,
    receiptSha256: receipt.receiptSha256,
  };
}

describe("private source image routes", () => {
  it("keeps Mergin PUT source-only, then independently promotes and reads it", async () => {
    const { server, bytes, sha256, request, protectedStore } = await fixture();
    const write = {
      method: "PUT" as const,
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    };
    const first = await server.inject(write);
    expect(first.statusCode).toBe(200);
    const receipt = first.json<SourceImageReceiptV1>();
    expect(receipt).toMatchObject({
      authority: "MERGIN_IMPORT",
      requestId,
      object: {
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 6,
        height: 4,
        pixelDecoderSha256: pixelDecoderSha256(),
      },
    });
    expect((await server.inject(write)).json()).toEqual(receipt);
    await expect(protectedStore.readFinalized(requestId)).resolves.toBeUndefined();
    await expect(protectedStore.readVerifiedObject(sha256))
      .rejects.toMatchObject({ code: "not_found" });

    const intent = promotionIntent(receipt);
    const promoted = await server.inject({
      method: "POST",
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    });
    expect(promoted.statusCode).toBe(200);
    const promotionReceipt = promoted.json<MerginProtectedPromotionReceiptV1>();
    expect(promotionReceipt).toMatchObject({
      authority: "MERGIN_PROTECTED_PROMOTION",
      outcome: "PROMOTED",
      requestId,
      sourceReceiptSha256: receipt.receiptSha256,
      object: receipt.object,
    });
    await expect(protectedStore.readVerifiedFinalized(requestId)).resolves.toMatchObject({
      uploadId: requestId,
      stagedObjectKey: `staged/rockdev/${requestId}`,
      object: {
        objectKey: promotionReceipt.object.objectKey,
        sha256: promotionReceipt.object.sha256,
        byteSize: promotionReceipt.object.byteSize,
        mimeType: promotionReceipt.object.mimeType,
        width: promotionReceipt.object.width,
        height: promotionReceipt.object.height,
        canonicalPixelSha256: promotionReceipt.object.canonicalPixelSha256,
      },
    });

    const protectedAuthorization = await server.inject({
      method: "POST",
      url: `/v1/photos/${requestId}/read-authorizations`,
      headers: { authorization: `Bearer ${tokens.api}` },
      payload: {
        schemaVersion: 1,
        photoId: requestId,
        objectKey: receipt.object.objectKey,
        sha256: receipt.object.sha256,
      },
    });
    expect(protectedAuthorization.statusCode).toBe(200);
    const protectedUrl = new URL(protectedAuthorization.json<{ url: string }>().url);
    const protectedRead = await server.inject({
      method: "GET",
      url: `${protectedUrl.pathname}${protectedUrl.search}`,
    });
    expect(protectedRead.statusCode).toBe(200);
    expect(protectedRead.rawPayload).toEqual(bytes);

    const drawpileRequest: SourceImageWriteRequestV1 = {
      ...request,
      authority: "DRAWPILE_EXPORT_WRITE",
      sourceBinding: {
        schemaVersion: 1,
        kind: "DRAWPILE_EXPORT",
        drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
        drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
        exportArtifactId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
        artifactRole: "TOPO_PNG",
        sessionUlid: "01hzy3n8w4x6m2j7q9v5t0k1bc",
        resetStartId: 4,
        historyPosition: 88,
        exportBundleSha256: "b".repeat(64),
        exportManifestSha256: "c".repeat(64),
        lineMappingSha256: "d".repeat(64),
      },
    };
    const drawpile = await server.inject({
      method: "PUT",
      url: `/v1/source-images/drawpile-export/${requestId}`,
      headers: writeHeaders(tokens.drawpile, drawpileRequest),
      payload: bytes,
    });
    expect(drawpile.statusCode).toBe(200);
    expect(drawpile.json<SourceImageReceiptV1>()).toMatchObject({
      authority: "DRAWPILE_EXPORT_WRITE",
      requestId,
      object: receipt.object,
    });

    const read = await server.inject({
      method: "POST",
      url: "/v1/source-images/read",
      headers: { authorization: `Bearer ${tokens.catalog}` },
      payload: readRequest(receipt),
    });
    expect(read.statusCode).toBe(200);
    expect(read.rawPayload).toEqual(bytes);
    expect(read.headers["x-topomare-source-receipt-sha256"]).toBe(receipt.receiptSha256);

    const inventory = await server.inject({
      method: "POST",
      url: "/v1/source-images/inventory",
      headers: { authorization: `Bearer ${tokens.catalog}` },
      payload: {
        schemaVersion: 1,
        checks: [
          { kind: "REQUEST", authority: "MERGIN_IMPORT", requestId },
          { kind: "RECEIPT", authority: "MERGIN_IMPORT", requestId },
          { kind: "OBJECT", sha256 },
          { kind: "OBJECT", sha256: "f".repeat(64) },
        ],
      },
    });
    expect(inventory.statusCode).toBe(200);
    expect(inventory.json<{ results: Array<{ state: string }> }>().results.map(({ state }) => state))
      .toEqual(["PRESENT", "PRESENT", "VERIFIED", "ABSENT"]);
    await server.close();
  });

  it("keeps Drawpile source-only when no protected object already exists", async () => {
    const { server, bytes, sha256, request, protectedStore } = await fixture();
    const drawpileRequestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3b";
    const drawpileRequest: SourceImageWriteRequestV1 = {
      ...request,
      authority: "DRAWPILE_EXPORT_WRITE",
      requestId: drawpileRequestId,
      sourceBinding: {
        schemaVersion: 1,
        kind: "DRAWPILE_EXPORT",
        drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3c",
        drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3d",
        exportArtifactId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3e",
        artifactRole: "TOPO_PNG",
        sessionUlid: "01hzy3n8w4x6m2j7q9v5t0k1bc",
        resetStartId: 4,
        historyPosition: 88,
        exportBundleSha256: "b".repeat(64),
        exportManifestSha256: "c".repeat(64),
        lineMappingSha256: "d".repeat(64),
      },
    };
    const write = await server.inject({
      method: "PUT",
      url: `/v1/source-images/drawpile-export/${drawpileRequestId}`,
      headers: writeHeaders(tokens.drawpile, drawpileRequest),
      payload: bytes,
    });
    expect(write.statusCode).toBe(200);
    await expect(protectedStore.readFinalized(drawpileRequestId)).resolves.toBeUndefined();
    await expect(protectedStore.readVerifiedObject(sha256))
      .rejects.toMatchObject({ code: "not_found" });

    const protectedRead = await server.inject({
      method: "POST",
      url: `/v1/photos/${drawpileRequestId}/read-authorizations`,
      headers: { authorization: `Bearer ${tokens.api}` },
      payload: {
        schemaVersion: 1,
        photoId: drawpileRequestId,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
      },
    });
    expect(protectedRead.statusCode).toBe(404);
    await server.close();
  });

  it("accepts same-byte protected dedupe while retaining each verifier provenance", async () => {
    const { server, bytes, request, protectedStore } = await fixture();
    const priorUploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d4a";
    const evidence = await decodeImageEvidence(bytes, 1_000);
    const priorObject: ObjectMetadata = {
      schemaVersion: 1,
      objectKey: `sha256/${request.expectedSha256.slice(0, 2)}/${request.expectedSha256}`,
      sha256: request.expectedSha256,
      byteSize: bytes.length,
      mimeType: evidence.mimeType,
      width: evidence.width,
      height: evidence.height,
      canonicalPixelSha256: evidence.canonicalPixelSha256,
      pixelDecoderSha256: "f".repeat(64),
      verifiedAt: "2026-08-17T12:00:00.000Z",
    };
    await protectedStore.putStaged(priorUploadId, bytes);
    await protectedStore.promote({
      schemaVersion: 1,
      uploadId: priorUploadId,
      stagedObjectKey: `staged/rockdev/${priorUploadId}`,
      expectedSha256: request.expectedSha256,
      expectedByteSize: bytes.length,
      expectedMimeType: evidence.mimeType,
      expectedWidth: evidence.width,
      expectedHeight: evidence.height,
      expiresAt: "2026-08-17T12:00:00.000Z",
    }, priorObject);

    const response = await server.inject({
      method: "PUT",
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    });
    expect(response.statusCode).toBe(200);
    const sourceReceipt = response.json<SourceImageReceiptV1>();
    expect(sourceReceipt.object.pixelDecoderSha256).toBe(pixelDecoderSha256());
    expect(sourceReceipt.object.verifiedAt).toBe("2026-08-18T12:00:00.000Z");
    await expect(protectedStore.readFinalized(requestId)).resolves.toBeUndefined();

    const intent = promotionIntent(sourceReceipt);
    const promoted = await server.inject({
      method: "POST",
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    });
    expect(promoted.statusCode).toBe(200);
    const protectedReceipt = promoted.json<MerginProtectedPromotionReceiptV1>();
    expect(protectedReceipt.object.pixelDecoderSha256).toBe("f".repeat(64));
    expect(protectedReceipt.object.verifiedAt).toBe("2026-08-17T12:00:00.000Z");
    const finalized = await protectedStore.readVerifiedFinalized(requestId);
    expect(finalized?.object.pixelDecoderSha256).toBe("f".repeat(64));
    expect(finalized?.object.verifiedAt).toBe("2026-08-17T12:00:00.000Z");
    expect(finalized?.object.canonicalPixelSha256)
      .toBe(sourceReceipt.object.canonicalPixelSha256);
    await server.close();
  });

  it("reconciles a lost source response after restart, then promotes idempotently", async () => {
    const { server, config, bytes, request, protectedStore } = await fixture();
    const write = {
      method: "PUT" as const,
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    };
    const retainedReceipt = (await server.inject(write)).json<SourceImageReceiptV1>();
    await expect(protectedStore.readFinalized(requestId)).resolves.toBeUndefined();
    await server.close();

    const restartedProtectedStore = new MediaStore(config.dataRoot, config.maxUploadBytes);
    const restartedSourceStore = new SourceImageStore(config.dataRoot, config.maxUploadBytes);
    const restarted = await createMediaGatewayServer({
      config,
      store: restartedProtectedStore,
      sourceImageStore: restartedSourceStore,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const reconciled = await restarted.inject({
      method: "POST",
      url: `/v1/source-images/mergin-import/${requestId}/reconcile`,
      headers: {
        authorization: `Bearer ${tokens.mergin}`,
        "x-topomare-source-request": encoded(request),
      },
    });
    expect(reconciled.statusCode).toBe(200);
    expect(reconciled.json()).toEqual(retainedReceipt);
    await expect(restartedProtectedStore.readFinalized(requestId)).resolves.toBeUndefined();

    const intent = promotionIntent(retainedReceipt);
    const promoteRequest = {
      method: "POST" as const,
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    };
    const firstPromotion = await restarted.inject(promoteRequest);
    expect(firstPromotion.statusCode).toBe(200);
    const promotionReceipt = firstPromotion.json<MerginProtectedPromotionReceiptV1>();
    expect((await restarted.inject(promoteRequest)).json()).toEqual(promotionReceipt);
    await expect(restartedProtectedStore.readVerifiedFinalized(requestId))
      .resolves.toMatchObject({ object: promotionReceipt.object });
    await restarted.close();
  });

  it("first-promotes an intact prior-decoder source receipt without re-decoding", async () => {
    const {
      server,
      bytes,
      request,
      protectedStore,
      sourceImageStore,
    } = await fixture();
    const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
    expect(sourceReceipt.object.pixelDecoderSha256).not.toBe(pixelDecoderSha256());
    await expect(protectedStore.readFinalized(requestId)).resolves.toBeUndefined();
    await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
      .resolves.toBeUndefined();
    await expect(protectedStore.readProtectedObjectTombstoneEvidence(sourceReceipt.object.sha256))
      .resolves.toBeUndefined();
    const intent = promotionIntent(sourceReceipt);
    const promoteRequest = {
      method: "POST" as const,
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    };
    const promoted = await server.inject(promoteRequest);
    expect(promoted.statusCode).toBe(200);
    const outcome = promoted.json<MerginProtectedPromotionReceiptV1>();
    expect(outcome).toMatchObject({
      outcome: "PROMOTED",
      requestId,
      sourceReceiptSha256: sourceReceipt.receiptSha256,
      object: sourceReceipt.object,
    });
    expect(outcome.object.pixelDecoderSha256).toBe("f".repeat(64));
    await expect(protectedStore.readVerifiedFinalized(requestId)).resolves.toMatchObject({
      uploadId: requestId,
      object: sourceReceipt.object,
    });
    expect((await server.inject(promoteRequest)).json()).toEqual(outcome);
    await server.close();
  });

  it("reconstructs a durable outcome after finalization survived the first response crash", async () => {
    let crashingStore: FailFirstPromotionOutcomeStore | undefined;
    const {
      server,
      config,
      bytes,
      request,
      operationalErrors,
    } = await fixture({
      protectedStoreFactory: (dataRoot) => {
        crashingStore = new FailFirstPromotionOutcomeStore(dataRoot, 1_000_000);
        return crashingStore;
      },
    });
    const sourceReceipt = (await server.inject({
      method: "PUT",
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    })).json<SourceImageReceiptV1>();
    const intent = promotionIntent(sourceReceipt);
    const promoteRequest = {
      method: "POST" as const,
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    };
    const interrupted = await server.inject(promoteRequest);
    expect(interrupted.statusCode).toBe(500);
    expect(interrupted.json()).toEqual({ error: "internal_error" });
    expect(operationalErrors).toEqual(["unhandled_request_failure"]);
    await expect(crashingStore?.readVerifiedFinalized(requestId)).resolves.toMatchObject({
      uploadId: requestId,
      object: sourceReceipt.object,
    });
    await expect(crashingStore?.readMerginProtectedPromotionOutcome(requestId))
      .resolves.toBeUndefined();
    await server.close();

    const restartedStore = new NoSourceFinalizationStore(config.dataRoot, config.maxUploadBytes);
    const restarted = await createMediaGatewayServer({
      config,
      store: restartedStore,
      sourceImageStore: new SourceImageStore(config.dataRoot, config.maxUploadBytes),
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const recovered = await restarted.inject(promoteRequest);
    expect(recovered.statusCode).toBe(200);
    const outcome = recovered.json<MerginProtectedPromotionReceiptV1>();
    expect(outcome).toMatchObject({
      outcome: "PROMOTED",
      requestId,
      sourceReceiptSha256: sourceReceipt.receiptSha256,
      object: sourceReceipt.object,
    });
    expect(restartedStore.sourceFinalizationCalls).toBe(0);
    await expect(restartedStore.readMerginProtectedPromotionOutcome(requestId))
      .resolves.toEqual(outcome);
    await restarted.close();
  });

  it("replays a durable promoted outcome after decoder drift and protected cleanup", async () => {
    const {
      server,
      config,
      bytes,
      request,
      protectedStore,
      sourceImageStore,
    } = await fixture();
    const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
    expect(sourceReceipt.object.pixelDecoderSha256).not.toBe(pixelDecoderSha256());
    const intent = promotionIntent(sourceReceipt);
    const finalized = await protectedStore.ensureSourceObjectFinalized(
      sourceFinalizationAuthorization(sourceReceipt),
      sourceReceipt.object,
      bytes,
    );
    const retainedOutcome = protectedPromotionReceipt(intent, finalized.object);
    await protectedStore.saveMerginProtectedPromotionOutcome(retainedOutcome);
    const cleanupRequest = protectedCleanupRequest(
      finalized.object,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f1502a",
      "018fd3dd-7f55-7c33-b2c7-66c6f7f1502b",
    );
    await expect(
      protectedStore.purgeCleanupTarget(
        cleanupRequest,
        () => new Date("2026-08-18T12:00:00.000Z"),
      ),
    ).resolves.toMatchObject({ outcome: "DELETED" });
    await server.close();

    const restartedStore = new NoSourceFinalizationStore(config.dataRoot, config.maxUploadBytes);
    const restarted = await createMediaGatewayServer({
      config,
      store: restartedStore,
      sourceImageStore: new SourceImageStore(config.dataRoot, config.maxUploadBytes),
    });
    const replay = await restarted.inject({
      method: "POST",
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(retainedOutcome);
    expect(restartedStore.sourceFinalizationCalls).toBe(0);
    await expect(restartedStore.readVerifiedObject(sourceReceipt.object.sha256))
      .rejects.toMatchObject({ code: "not_found" });
    await restarted.close();
  });

  it("replays a durable promoted outcome with intact primary evidence without re-decoding", async () => {
    const {
      server,
      config,
      bytes,
      request,
      protectedStore,
      sourceImageStore,
    } = await fixture();
    const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
    const intent = promotionIntent(sourceReceipt);
    const finalized = await protectedStore.ensureSourceObjectFinalized(
      sourceFinalizationAuthorization(sourceReceipt),
      sourceReceipt.object,
      bytes,
    );
    const retainedOutcome = protectedPromotionReceipt(intent, finalized.object);
    await protectedStore.saveMerginProtectedPromotionOutcome(retainedOutcome);
    await server.close();

    const restartedStore = new NoSourceFinalizationStore(config.dataRoot, config.maxUploadBytes);
    const restarted = await createMediaGatewayServer({
      config,
      store: restartedStore,
      sourceImageStore: new SourceImageStore(config.dataRoot, config.maxUploadBytes),
    });
    const replay = await restarted.inject({
      method: "POST",
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(retainedOutcome);
    expect(restartedStore.sourceFinalizationCalls).toBe(0);
    await restarted.close();
  });

  it.each(["missing", "corrupt"] as const)(
    "does not replay a durable promoted outcome with %s source CAS bytes",
    async (failure) => {
      const {
        server,
        dataRoot,
        bytes,
        request,
        protectedStore,
        sourceImageStore,
        operationalErrors,
      } = await fixture();
      const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
      const intent = promotionIntent(sourceReceipt);
      const finalized = await protectedStore.ensureSourceObjectFinalized(
        sourceFinalizationAuthorization(sourceReceipt),
        sourceReceipt.object,
        bytes,
      );
      const retainedOutcome = protectedPromotionReceipt(intent, finalized.object);
      await protectedStore.saveMerginProtectedPromotionOutcome(retainedOutcome);
      await damageRetainedSourceObject(dataRoot, sourceReceipt, failure);

      const replay = await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, intent),
      });
      expect(replay.statusCode).toBe(503);
      expect(replay.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toEqual(retainedOutcome);
      await server.close();
    },
  );

  it.each(["missing-bytes", "corrupt-metadata"])(
    "preserves but does not replay a durable outcome with %s and no tombstone",
    async (failure) => {
      const {
        server,
        dataRoot,
        bytes,
        request,
        protectedStore,
        sourceImageStore,
        operationalErrors,
      } = await fixture();
      const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
      const intent = promotionIntent(sourceReceipt);
      const finalized = await protectedStore.ensureSourceObjectFinalized(
        sourceFinalizationAuthorization(sourceReceipt),
        sourceReceipt.object,
        bytes,
      );
      const retainedOutcome = protectedPromotionReceipt(intent, finalized.object);
      await protectedStore.saveMerginProtectedPromotionOutcome(retainedOutcome);
      const objectPath = join(
        dataRoot,
        "objects",
        "sha256",
        sourceReceipt.object.sha256.slice(0, 2),
        sourceReceipt.object.sha256,
      );
      const metadataPath = join(
        dataRoot,
        "object-metadata",
        "sha256",
        sourceReceipt.object.sha256.slice(0, 2),
        `${sourceReceipt.object.sha256}.json`,
      );
      if (failure === "missing-bytes") {
        await rm(objectPath);
      } else {
        await writeFile(
          metadataPath,
          `${canonicalJson({
            ...sourceReceipt.object,
            pixelDecoderSha256: "e".repeat(64),
          })}\n`,
          { mode: 0o600 },
        );
      }
      const replay = await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, intent),
      });
      expect(replay.statusCode).toBe(503);
      expect(replay.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toEqual(retainedOutcome);
      await server.close();
    },
  );

  it.each(["missing-finalized", "corrupt-finalized", "misbound-finalized"])(
    "preserves but does not replay a tombstoned durable outcome with %s",
    async (failure) => {
      const {
        server,
        dataRoot,
        bytes,
        request,
        protectedStore,
        sourceImageStore,
        operationalErrors,
      } = await fixture();
      const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
      const intent = promotionIntent(sourceReceipt);
      const finalized = await protectedStore.ensureSourceObjectFinalized(
        sourceFinalizationAuthorization(sourceReceipt),
        sourceReceipt.object,
        bytes,
      );
      const retainedOutcome = protectedPromotionReceipt(intent, finalized.object);
      await protectedStore.saveMerginProtectedPromotionOutcome(retainedOutcome);
      await protectedStore.purgeCleanupTarget(
        protectedCleanupRequest(
          finalized.object,
          "018fd3dd-7f55-7c33-b2c7-66c6f7f1507a",
          "018fd3dd-7f55-7c33-b2c7-66c6f7f1507b",
        ),
        () => new Date("2026-08-18T12:00:00.000Z"),
      );
      const finalizedPath = join(dataRoot, "finalized-uploads", `${requestId}.json`);
      if (failure === "missing-finalized") {
        await rm(finalizedPath);
      } else if (failure === "corrupt-finalized") {
        await writeFile(
          finalizedPath,
          `${canonicalJson({
            ...finalized,
            object: {
              ...finalized.object,
              pixelDecoderSha256: "e".repeat(64),
            },
          })}\n`,
          { mode: 0o600 },
        );
      } else {
        const otherUploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f1507c";
        await writeFile(
          finalizedPath,
          `${canonicalJson({
            ...finalized,
            uploadId: otherUploadId,
            stagedObjectKey: `staged/rockdev/${otherUploadId}`,
          })}\n`,
          { mode: 0o600 },
        );
      }

      const replay = await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, intent),
      });
      expect(replay.statusCode).toBe(503);
      expect(replay.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toEqual(retainedOutcome);
      await server.close();
    },
  );

  it("reconstructs a promoted outcome from an intact finalized checkpoint without re-decoding", async () => {
    const {
      server,
      config,
      bytes,
      request,
      protectedStore,
      sourceImageStore,
    } = await fixture();
    const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
    const intent = promotionIntent(sourceReceipt);
    const finalized = await protectedStore.ensureSourceObjectFinalized(
      sourceFinalizationAuthorization(sourceReceipt),
      sourceReceipt.object,
      bytes,
    );
    await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
      .resolves.toBeUndefined();
    await server.close();

    const restartedStore = new NoSourceFinalizationStore(config.dataRoot, config.maxUploadBytes);
    const restarted = await createMediaGatewayServer({
      config,
      store: restartedStore,
      sourceImageStore: new SourceImageStore(config.dataRoot, config.maxUploadBytes),
    });
    const recovered = await restarted.inject({
      method: "POST",
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    });
    expect(recovered.statusCode).toBe(200);
    const outcome = recovered.json<MerginProtectedPromotionReceiptV1>();
    expect(outcome).toMatchObject({ outcome: "PROMOTED", object: finalized.object });
    expect(outcome.object.pixelDecoderSha256).toBe("f".repeat(64));
    expect(restartedStore.sourceFinalizationCalls).toBe(0);
    await expect(restartedStore.readMerginProtectedPromotionOutcome(requestId))
      .resolves.toEqual(outcome);
    await restarted.close();
  });

  it.each(["missing-bytes", "corrupt-metadata"])(
    "does not mint a promoted outcome from a %s finalized checkpoint",
    async (failure) => {
      const {
        server,
        dataRoot,
        bytes,
        request,
        protectedStore,
        sourceImageStore,
        operationalErrors,
      } = await fixture();
      const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
      await protectedStore.ensureSourceObjectFinalized(
        sourceFinalizationAuthorization(sourceReceipt),
        sourceReceipt.object,
        bytes,
      );
      const objectPath = join(
        dataRoot,
        "objects",
        "sha256",
        sourceReceipt.object.sha256.slice(0, 2),
        sourceReceipt.object.sha256,
      );
      const metadataPath = join(
        dataRoot,
        "object-metadata",
        "sha256",
        sourceReceipt.object.sha256.slice(0, 2),
        `${sourceReceipt.object.sha256}.json`,
      );
      if (failure === "missing-bytes") {
        await rm(objectPath);
      } else {
        await writeFile(
          metadataPath,
          `${canonicalJson({
            ...sourceReceipt.object,
            pixelDecoderSha256: "e".repeat(64),
          })}\n`,
          { mode: 0o600 },
        );
      }
      const response = await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, promotionIntent(sourceReceipt)),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toBeUndefined();
      await server.close();
    },
  );

  it("turns a tombstoned finalized checkpoint into one stable rejection", async () => {
    const {
      server,
      config,
      bytes,
      request,
      protectedStore,
      sourceImageStore,
    } = await fixture();
    const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
    const intent = promotionIntent(sourceReceipt);
    const finalized = await protectedStore.ensureSourceObjectFinalized(
      sourceFinalizationAuthorization(sourceReceipt),
      sourceReceipt.object,
      bytes,
    );
    const cleanupRequest = protectedCleanupRequest(
      finalized.object,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f1503a",
      "018fd3dd-7f55-7c33-b2c7-66c6f7f1503b",
    );
    await protectedStore.purgeCleanupTarget(
      cleanupRequest,
      () => new Date("2026-08-18T12:00:00.000Z"),
    );
    const promoteRequest = {
      method: "POST" as const,
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    };
    const first = await server.inject(promoteRequest);
    expect(first.statusCode).toBe(409);
    const rejection = first.json<MerginProtectedPromotionRejectionV1>();
    expect(rejection).toMatchObject({
      outcome: "REJECTED",
      rejectionCode: "PROTECTED_DIGEST_TOMBSTONED",
      cleanupRequestId: cleanupRequest.cleanupRequestId,
      targetBindingSha256: cleanupRequest.targetBindingSha256,
    });
    expect((await server.inject(promoteRequest)).json()).toEqual(rejection);
    await server.close();

    const restartedStore = new NoSourceFinalizationStore(config.dataRoot, config.maxUploadBytes);
    const restarted = await createMediaGatewayServer({
      config,
      store: restartedStore,
      sourceImageStore: new SourceImageStore(config.dataRoot, config.maxUploadBytes),
    });
    const replay = await restarted.inject(promoteRequest);
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toEqual(rejection);
    expect(restartedStore.sourceFinalizationCalls).toBe(0);
    await restarted.close();
  });

  it.each([
    "object-key",
    "byte-size",
    "mime-type",
    "width",
    "height",
    "canonical-pixels",
  ] as const)(
    "does not reject from same-digest tombstone evidence with mismatched %s",
    async (mismatch) => {
      const fixtureResult = await fixture({
        protectedStoreFactory: (dataRoot) => new SyntheticTombstoneStore(dataRoot, 1_000_000),
      });
      const {
        server,
        bytes,
        request,
        protectedStore,
        operationalErrors,
      } = fixtureResult;
      const syntheticStore = protectedStore as SyntheticTombstoneStore;
      const sourceReceipt = (await server.inject({
        method: "PUT",
        url: `/v1/source-images/mergin-import/${requestId}`,
        headers: writeHeaders(tokens.mergin, request),
        payload: bytes,
      })).json<SourceImageReceiptV1>();
      const tombstoneObject: ObjectMetadata = { ...sourceReceipt.object };
      if (mismatch === "object-key") {
        const wrongPrefix = sourceReceipt.object.sha256.startsWith("ff") ? "ee" : "ff";
        tombstoneObject.objectKey = `sha256/${wrongPrefix}/${sourceReceipt.object.sha256}`;
      } else if (mismatch === "byte-size") {
        tombstoneObject.byteSize += 1;
      } else if (mismatch === "mime-type") {
        tombstoneObject.mimeType = "image/jpeg";
      } else if (mismatch === "width") {
        tombstoneObject.width += 1;
      } else if (mismatch === "height") {
        tombstoneObject.height += 1;
      } else {
        tombstoneObject.canonicalPixelSha256 = "e".repeat(64);
      }
      syntheticStore.tombstoneObject = tombstoneObject;

      const response = await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, promotionIntent(sourceReceipt)),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toBeUndefined();
      await server.close();
    },
  );

  it("stably rejects same-object tombstone evidence from an older verifier", async () => {
    const fixtureResult = await fixture({
      protectedStoreFactory: (dataRoot) => new SyntheticTombstoneStore(dataRoot, 1_000_000),
    });
    const {
      server,
      bytes,
      request,
      protectedStore,
      sourceImageStore,
    } = fixtureResult;
    const syntheticStore = protectedStore as SyntheticTombstoneStore;
    const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
    expect(sourceReceipt.object.pixelDecoderSha256).not.toBe(pixelDecoderSha256());
    syntheticStore.tombstoneObject = {
      ...sourceReceipt.object,
      pixelDecoderSha256: "e".repeat(64),
      verifiedAt: "2026-08-17T12:00:00.000Z",
    };
    const promoteRequest = {
      method: "POST" as const,
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, promotionIntent(sourceReceipt)),
    };
    const first = await server.inject(promoteRequest);
    expect(first.statusCode).toBe(409);
    const rejection = first.json<MerginProtectedPromotionRejectionV1>();
    expect(rejection).toMatchObject({
      outcome: "REJECTED",
      rejectionCode: "PROTECTED_DIGEST_TOMBSTONED",
      cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f1508a",
    });
    const replay = await server.inject(promoteRequest);
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toEqual(rejection);
    await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
      .resolves.toEqual(rejection);
    await server.close();
  });

  it.each(["missing", "corrupt"] as const)(
    "does not replay a durable tombstone rejection with %s source CAS bytes",
    async (failure) => {
      const fixtureResult = await fixture({
        protectedStoreFactory: (dataRoot) => new SyntheticTombstoneStore(dataRoot, 1_000_000),
      });
      const {
        server,
        dataRoot,
        bytes,
        request,
        protectedStore,
        sourceImageStore,
        operationalErrors,
      } = fixtureResult;
      const syntheticStore = protectedStore as SyntheticTombstoneStore;
      const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
      syntheticStore.tombstoneObject = {
        ...sourceReceipt.object,
        pixelDecoderSha256: "e".repeat(64),
        verifiedAt: "2026-08-17T12:00:00.000Z",
      };
      const promoteRequest = {
        method: "POST" as const,
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, promotionIntent(sourceReceipt)),
      };
      const first = await server.inject(promoteRequest);
      expect(first.statusCode).toBe(409);
      const retainedRejection = first.json<MerginProtectedPromotionRejectionV1>();
      await damageRetainedSourceObject(dataRoot, sourceReceipt, failure);

      const replay = await server.inject(promoteRequest);
      expect(replay.statusCode).toBe(503);
      expect(replay.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toEqual(retainedRejection);
      await server.close();
    },
  );

  it.each([false, true])(
    "rejects a finalized ledger stored under the wrong request path (tombstone: %s)",
    async (withTombstone) => {
      const {
        server,
        dataRoot,
        bytes,
        request,
        protectedStore,
        sourceImageStore,
        operationalErrors,
      } = await fixture();
      const sourceReceipt = await retainSourceWithPriorDecoder(sourceImageStore, request, bytes);
      const otherUploadId = withTombstone
        ? "018fd3dd-7f55-7c33-b2c7-66c6f7f1505a"
        : "018fd3dd-7f55-7c33-b2c7-66c6f7f1506a";
      const otherFinalized = await protectedStore.ensureSourceObjectFinalized(
        sourceFinalizationAuthorization(sourceReceipt, otherUploadId),
        sourceReceipt.object,
        bytes,
      );
      await writeFile(
        join(dataRoot, "finalized-uploads", `${requestId}.json`),
        `${canonicalJson(otherFinalized)}\n`,
        { mode: 0o600 },
      );
      if (withTombstone) {
        await protectedStore.purgeCleanupTarget(
          protectedCleanupRequest(
            otherFinalized.object,
            "018fd3dd-7f55-7c33-b2c7-66c6f7f1505b",
            "018fd3dd-7f55-7c33-b2c7-66c6f7f1505c",
          ),
          () => new Date("2026-08-18T12:00:00.000Z"),
        );
      }

      const response = await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(tokens.promotion, promotionIntent(sourceReceipt)),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "storage_unavailable" });
      expect(operationalErrors).toEqual(["storage_integrity_failure"]);
      await expect(protectedStore.readMerginProtectedPromotionOutcome(requestId))
        .resolves.toBeUndefined();
      await server.close();
    },
  );

  it("rejects and replays promotion when another upload already tombstoned the digest", async () => {
    const {
      server,
      config,
      bytes,
      request,
      protectedStore,
    } = await fixture();
    const sourceReceipt = (await server.inject({
      method: "PUT",
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    })).json<SourceImageReceiptV1>();
    const priorUploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f1504a";
    const prior = await protectedStore.ensureSourceObjectFinalized(
      sourceFinalizationAuthorization(sourceReceipt, priorUploadId),
      sourceReceipt.object,
      bytes,
    );
    const cleanupRequest = protectedCleanupRequest(
      prior.object,
      "018fd3dd-7f55-7c33-b2c7-66c6f7f1504b",
      "018fd3dd-7f55-7c33-b2c7-66c6f7f1504c",
    );
    await protectedStore.purgeCleanupTarget(
      cleanupRequest,
      () => new Date("2026-08-18T12:00:00.000Z"),
    );
    await expect(protectedStore.readFinalized(requestId)).resolves.toBeUndefined();
    const intent = promotionIntent(sourceReceipt);
    const promoteRequest = {
      method: "POST" as const,
      url: `/v1/source-images/mergin-import/${requestId}/promote`,
      headers: promotionHeaders(tokens.promotion, intent),
    };
    const first = await server.inject(promoteRequest);
    expect(first.statusCode).toBe(409);
    const rejection = first.json<MerginProtectedPromotionRejectionV1>();
    expect(rejection).toMatchObject({
      outcome: "REJECTED",
      rejectionCode: "PROTECTED_DIGEST_TOMBSTONED",
      cleanupRequestId: cleanupRequest.cleanupRequestId,
    });
    expect((await server.inject(promoteRequest)).json()).toEqual(rejection);
    await server.close();

    const restarted = await createMediaGatewayServer({ config });
    const replay = await restarted.inject(promoteRequest);
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toEqual(rejection);
    await restarted.close();
  });

  it("keeps Mergin write, Drawpile write, and Catalog read credentials disjoint", async () => {
    const { server, bytes, request } = await fixture();
    for (const token of [
      tokens.promotion,
      tokens.drawpile,
      tokens.catalog,
      tokens.api,
      tokens.retention,
    ]) {
      const response = await server.inject({
        method: "PUT",
        url: `/v1/source-images/mergin-import/${requestId}`,
        headers: writeHeaders(token, request),
        payload: bytes,
      });
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain(token);
    }
    for (const token of [
      tokens.mergin,
      tokens.promotion,
      tokens.drawpile,
      tokens.api,
      tokens.retention,
    ]) {
      expect((await server.inject({
        method: "POST",
        url: "/v1/source-images/inventory",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          schemaVersion: 1,
          checks: [{ kind: "OBJECT", sha256: "f".repeat(64) }],
        },
      })).statusCode).toBe(401);
    }
    const receipt = (await server.inject({
      method: "PUT",
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    })).json<SourceImageReceiptV1>();
    const intent = promotionIntent(receipt);
    for (const token of [
      tokens.mergin,
      tokens.drawpile,
      tokens.catalog,
      tokens.api,
      tokens.retention,
    ]) {
      expect((await server.inject({
        method: "POST",
        url: `/v1/source-images/mergin-import/${requestId}/promote`,
        headers: promotionHeaders(token, intent),
      })).statusCode).toBe(401);
    }
    await server.close();
  });

  it("conflicts on changed binding or bytes and rejects noncanonical/traversing requests", async () => {
    const { server, bytes, request } = await fixture();
    const url = `/v1/source-images/mergin-import/${requestId}`;
    expect((await server.inject({
      method: "PUT",
      url,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    })).statusCode).toBe(200);
    const changedBinding = {
      ...request,
      sourceBinding: { ...request.sourceBinding, relativePath: "photos/changed.png" },
    } as SourceImageWriteRequestV1;
    expect((await server.inject({
      method: "PUT",
      url,
      headers: writeHeaders(tokens.mergin, changedBinding),
      payload: bytes,
    })).statusCode).toBe(409);
    expect((await server.inject({
      method: "PUT",
      url,
      headers: writeHeaders(tokens.mergin, request),
      payload: Buffer.from(bytes.subarray(0, bytes.length - 1)),
    })).statusCode).toBe(409);

    const traversal = {
      ...request,
      requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d3a",
      sourceBinding: { ...request.sourceBinding, relativePath: "../outside.png" },
    };
    expect((await server.inject({
      method: "PUT",
      url: `/v1/source-images/mergin-import/${traversal.requestId}`,
      headers: {
        authorization: `Bearer ${tokens.mergin}`,
        "content-type": "application/octet-stream",
        "x-topomare-source-request": Buffer.from(canonicalJson(traversal)).toString("base64url"),
      },
      payload: bytes,
    })).statusCode).toBe(400);

    const noncanonical = JSON.stringify(request);
    expect(noncanonical).not.toBe(canonicalJson(request));
    const rejected = await server.inject({
      method: "PUT",
      url,
      headers: {
        authorization: `Bearer ${tokens.mergin}`,
        "content-type": "application/octet-stream",
        "x-topomare-source-request": Buffer.from(noncanonical).toString("base64url"),
      },
      payload: bytes,
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toEqual({ error: "noncanonical_source_request_header" });
    await server.close();
  });

  it("reverifies the retained object on restart replay and fails closed on corruption", async () => {
    const { server, config, dataRoot, bytes, sha256, request } = await fixture();
    const write = {
      method: "PUT" as const,
      url: `/v1/source-images/mergin-import/${requestId}`,
      headers: writeHeaders(tokens.mergin, request),
      payload: bytes,
    };
    const receipt = (await server.inject(write)).json<SourceImageReceiptV1>();
    await server.close();
    const restarted = await createMediaGatewayServer({ config });
    expect((await restarted.inject(write)).json()).toEqual(receipt);
    await restarted.close();

    const objectPath = join(
      dataRoot,
      "source-images",
      "objects",
      "sha256",
      sha256.slice(0, 2),
      sha256,
    );
    await chmod(objectPath, 0o600);
    await writeFile(objectPath, Buffer.alloc(bytes.length, 0x41), { mode: 0o600 });
    const errors: string[] = [];
    const corrupt = await createMediaGatewayServer({
      config,
      reportOperationalError: (code) => errors.push(code),
    });
    const response = await corrupt.inject(write);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: "storage_unavailable" });
    expect(errors).toEqual(["storage_integrity_failure"]);
    await corrupt.close();
  });
});
