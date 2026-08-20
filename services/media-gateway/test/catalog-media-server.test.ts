import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdtemp,
  mkdir,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  canonicalJson,
  type CatalogMediaCopyReceiptV1,
  type CatalogMediaCopyRequestV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import type { MediaGatewayConfig } from "../src/config.js";
import { pixelDecoderSha256 } from "../src/decoder.js";
import { createMediaGatewayServer } from "../src/server.js";

const temporaryDirectories: string[] = [];
const tokens = {
  api: "api-service-token-that-is-at-least-thirty-two-bytes",
  retention: "retention-token-that-is-at-least-thirty-two-bytes",
  mergin: "mergin-import-token-that-is-at-least-thirty-two-bytes",
  promotion: "mergin-promotion-token-that-is-at-least-thirty-two-bytes",
  drawpile: "drawpile-export-token-that-is-at-least-thirty-two-bytes",
  sourceRead: "catalog-source-read-token-that-is-at-least-thirty-two-bytes",
  catalogCopy: "catalog-copy-token-that-is-at-least-thirty-two-bytes",
} as const;

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "topomare-catalog-copy-"));
  temporaryDirectories.push(dataRoot);
  await chmod(dataRoot, 0o700);
  const bytes = await sharp({
    create: { width: 7, height: 5, channels: 3, background: { r: 44, g: 88, b: 132 } },
  }).png().toBuffer();
  const digest = createHash("sha256").update(bytes).digest("hex");
  const photoId = randomUUID();
  const sourceRequest: SourceImageWriteRequestV1 = {
    schemaVersion: 1,
    authority: "MERGIN_IMPORT",
    requestId: photoId,
    sourceBinding: {
      schemaVersion: 1,
      kind: "MERGIN_ATTACHMENT",
      providerNamespace: "mergin-primary",
      upstreamProjectId: randomUUID(),
      projectPath: "field/rockdev",
      projectVersion: 12,
      versionManifestSha256: "a".repeat(64),
      relativePath: "photos/north-wall.png",
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: "0".repeat(40),
      manifestFileSha1: createHash("sha1").update(bytes).digest("hex"),
      manifestFileByteSize: bytes.length,
    },
    expectedSha256: digest,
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
    catalogSourceReadToken: tokens.sourceRead,
    catalogCopyToken: tokens.catalogCopy,
    catalogCopyVerifierId: "media-gateway-catalog-copy-test-v1",
    capabilityHmacKey: Buffer.alloc(32, 9),
    pixelDecoderSha256: pixelDecoderSha256(),
    maxUploadBytes: 1_000_000,
    maxPixels: 10_000,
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
  const server = await createMediaGatewayServer({
    config,
    now: () => new Date("2026-08-18T14:00:00.000Z"),
    reportOperationalError: (code) => operationalErrors.push(code),
  });
  const sourceResponse = await server.inject({
    method: "PUT",
    url: `/v1/source-images/mergin-import/${photoId}`,
    headers: {
      authorization: `Bearer ${tokens.mergin}`,
      "content-type": "application/octet-stream",
      "x-topomare-source-request": Buffer.from(
        canonicalJson(sourceRequest),
        "utf8",
      ).toString("base64url"),
    },
    payload: bytes,
  });
  expect(sourceResponse.statusCode).toBe(200);
  const sourceReceipt = sourceResponse.json<{
    object: {
      canonicalPixelSha256: string;
      pixelDecoderSha256: string;
    };
  }>();
  const copyRequest: CatalogMediaCopyRequestV1 = {
    schemaVersion: 1,
    requestId: randomUUID(),
    proposalId: randomUUID(),
    topoLocalRef: "north-wall",
    source: {
      kind: "ROCKDEV_PHOTO",
      protectedPhotoId: photoId,
      blobId: randomUUID(),
      sourceLocator: { kind: "MERGIN_IMPORT", requestId: photoId },
      objectKey: `sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize: bytes.length,
      mimeType: "image/png",
      width: 7,
      height: 5,
      canonicalPixelSha256: sourceReceipt.object.canonicalPixelSha256,
      pixelDecoderSha256: sourceReceipt.object.pixelDecoderSha256,
    },
  };
  return { server, dataRoot, bytes, digest, copyRequest, operationalErrors };
}

function copyCall(request: CatalogMediaCopyRequestV1) {
  return {
    method: "POST" as const,
    url: `/v1/catalog-media/copies/${request.requestId}`,
    headers: { authorization: `Bearer ${tokens.catalogCopy}` },
    payload: request,
  };
}

describe("Catalog destination copy boundary", () => {
  it("rejects uppercase, nil, and v9 copy UUIDs before creating a request record", async () => {
    const { server, dataRoot, copyRequest } = await fixture();
    for (const requestId of [
      "018FD3DD-7F55-7C33-B2C7-66C6F7F14D30",
      "00000000-0000-0000-0000-000000000000",
      "018fd3dd-7f55-9c33-b2c7-66c6f7f14d30",
    ]) {
      const response = await server.inject({
        ...copyCall({ ...copyRequest, requestId }),
        url: `/v1/catalog-media/copies/${requestId}`,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: "invalid_request" });
    }
    await expect(readdir(join(dataRoot, "catalog", "copy-requests"))).resolves.toEqual([]);
  });

  it("persists, copies, verifies, replays after a DB-side failure, and inventories DB evidence", async () => {
    const { server, dataRoot, bytes, digest, copyRequest } = await fixture();
    expect((await server.inject({
      ...copyCall(copyRequest),
      headers: { authorization: `Bearer ${tokens.sourceRead}` },
    })).statusCode).toBe(401);
    expect((await server.inject({
      method: "POST",
      url: "/v1/source-images/inventory",
      headers: { authorization: `Bearer ${tokens.catalogCopy}` },
      payload: {
        schemaVersion: 1,
        checks: [{ kind: "OBJECT", sha256: digest }],
      },
    })).statusCode).toBe(401);
    const first = await server.inject(copyCall(copyRequest));
    expect(first.statusCode).toBe(200);
    const receipt = first.json<CatalogMediaCopyReceiptV1>();
    expect(receipt).toMatchObject({
      requestId: copyRequest.requestId,
      catalogObjectKey: `catalog/sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize: bytes.length,
      width: 7,
      height: 5,
      verifierId: "media-gateway-catalog-copy-test-v1",
      verifiedAt: "2026-08-18T14:00:00.000Z",
    });

    // This is the external state left when the following DB transaction fails.
    // The exact API retry must receive the original receipt, not create evidence.
    expect((await server.inject(copyCall(copyRequest))).json()).toEqual(receipt);
    const objectPath = join(dataRoot, "catalog", "sha256", digest.slice(0, 2), digest);
    expect((await stat(objectPath)).mode & 0o777).toBe(0o600);

    const withoutDatabase = await server.inject({
      method: "POST",
      url: "/v1/catalog-media/inventory",
      headers: { authorization: `Bearer ${tokens.catalogCopy}` },
      payload: { schemaVersion: 1, checks: [{ copyRequest }] },
    });
    expect(withoutDatabase.json()).toMatchObject({
      results: [{ classification: "DATABASE_UNKNOWN", physicalObject: "MATCH" }],
    });

    const unreferenced = await server.inject({
      method: "POST",
      url: "/v1/catalog-media/inventory",
      headers: { authorization: `Bearer ${tokens.catalogCopy}` },
      payload: {
        schemaVersion: 1,
        checks: [{
          copyRequest,
          databaseEvidence: { mediaAsset: null, mediaImportAssetVerification: null },
        }],
      },
    });
    expect(unreferenced.json()).toMatchObject({
      results: [{ classification: "UNREFERENCED_COPY" }],
    });

    const checkpointed = await server.inject({
      method: "POST",
      url: "/v1/catalog-media/inventory",
      headers: { authorization: `Bearer ${tokens.catalogCopy}` },
      payload: {
        schemaVersion: 1,
        checks: [{
          copyRequest,
          databaseEvidence: {
            mediaAsset: {
              objectKey: receipt.catalogObjectKey,
              sha256: receipt.sha256,
              byteSize: receipt.byteSize,
              mimeType: receipt.mimeType,
              width: receipt.width,
              height: receipt.height,
              canonicalPixelSha256: receipt.canonicalPixelSha256,
              pixelDecoderSha256: receipt.pixelDecoderSha256,
            },
            mediaImportAssetVerification: {
              copyRequest,
              copyRequestSha256: receipt.requestSha256,
              copyReceipt: receipt,
              copyReceiptSha256: receipt.receiptSha256,
            },
          },
        }],
      },
    });
    expect(checkpointed.json()).toMatchObject({
      results: [{ classification: "CHECKPOINTED" }],
    });

    const changed = structuredClone(copyRequest);
    changed.proposalId = randomUUID();
    const conflict = await server.inject(copyCall(changed));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "storage_conflict" });
  });

  it("copies an exact direct finalized upload without falling back to a Mergin receipt", async () => {
    const { server, bytes, copyRequest } = await fixture();
    const uploadId = randomUUID();
    const authorizedResponse = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: { authorization: `Bearer ${tokens.api}` },
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: copyRequest.source.sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 7,
        expectedHeight: 5,
        expiresAt: "2026-08-18T14:10:00.000Z",
      },
    });
    expect(authorizedResponse.statusCode).toBe(200);
    const authorized = authorizedResponse.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    expect((await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        ...authorized.requiredHeaders,
        "content-length": String(bytes.length),
      },
      payload: bytes,
    })).statusCode).toBe(204);
    const finalizedResponse = await server.inject({
      method: "POST",
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: { authorization: `Bearer ${tokens.api}` },
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
      },
    });
    expect(finalizedResponse.statusCode).toBe(200);

    if (copyRequest.source.kind !== "ROCKDEV_PHOTO") throw new Error("unexpected source kind");
    const directRequest: CatalogMediaCopyRequestV1 = {
      ...copyRequest,
      requestId: randomUUID(),
      source: {
        ...copyRequest.source,
        sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId },
      },
    };
    const copied = await server.inject(copyCall(directRequest));
    expect(copied.statusCode).toBe(200);
    expect(copied.json<CatalogMediaCopyReceiptV1>()).toMatchObject({
      requestId: directRequest.requestId,
      sha256: directRequest.source.sha256,
      width: 7,
      height: 5,
    });
    const inventory = await server.inject({
      method: "POST",
      url: "/v1/catalog-media/inventory",
      headers: { authorization: `Bearer ${tokens.catalogCopy}` },
      payload: { schemaVersion: 1, checks: [{ copyRequest: directRequest }] },
    });
    expect(inventory.json()).toMatchObject({
      results: [{
        sourceAuthority: "DIRECT_PROTECTED_UPLOAD",
        sourceRequestId: uploadId,
        sourceRequest: "MATCH",
        sourceReceipt: "MATCH",
        classification: "DATABASE_UNKNOWN",
      }],
    });

    const absentUpload = structuredClone(directRequest);
    absentUpload.requestId = randomUUID();
    absentUpload.source.sourceLocator = {
      kind: "DIRECT_PROTECTED_UPLOAD",
      uploadId: randomUUID(),
    };
    const noFallback = await server.inject(copyCall(absentUpload));
    expect(noFallback.statusCode).toBe(409);
    expect(noFallback.json()).toEqual({ error: "catalog_source_finalized_upload_required" });

    const changed = structuredClone(directRequest);
    changed.requestId = randomUUID();
    changed.source.canonicalPixelSha256 = "f".repeat(64);
    const conflict = await server.inject(copyCall(changed));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "catalog_source_receipt_conflict" });
  });

  it("persists request-only state and fails closed without a deterministic producer receipt", async () => {
    const { server, dataRoot, copyRequest } = await fixture();
    const absentPhotoId = randomUUID();
    const absentPhoto = { ...copyRequest, requestId: randomUUID(), source: {
      ...copyRequest.source,
      protectedPhotoId: absentPhotoId,
      sourceLocator: { kind: "MERGIN_IMPORT", requestId: absentPhotoId },
    } } as CatalogMediaCopyRequestV1;
    const response = await server.inject(copyCall(absentPhoto));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: "catalog_source_receipt_required" });
    await expect(stat(join(
      dataRoot,
      "catalog",
      "copy-requests",
      `${absentPhoto.requestId}.json`,
    ))).resolves.toBeDefined();

    const drawpileRequest: CatalogMediaCopyRequestV1 = {
      schemaVersion: 1,
      requestId: randomUUID(),
      proposalId: randomUUID(),
      topoLocalRef: "no-producer",
      source: {
        kind: "DRAWPILE_TOPO_PNG",
        drawingDocumentId: randomUUID(),
        drawingExportBundleId: randomUUID(),
        exportArtifactId: randomUUID(),
        objectKey: `sha256/${"b".repeat(64).slice(0, 2)}/${"b".repeat(64)}`,
        sha256: "b".repeat(64),
        byteSize: 100,
        mimeType: "image/png",
        exportBundleSha256: "c".repeat(64),
        exportManifestSha256: "d".repeat(64),
        lineMappingSha256: "e".repeat(64),
      },
    };
    expect((await server.inject(copyCall(drawpileRequest))).json()).toEqual({
      error: "catalog_source_receipt_required",
    });
  });

  it("copies an exactly bound Drawpile receipt and rejects changed export evidence", async () => {
    const { server, dataRoot, bytes, digest } = await fixture();
    const drawingDocumentId = randomUUID();
    const drawingExportBundleId = randomUUID();
    const exportArtifactId = randomUUID();
    const exportBundleSha256 = "b".repeat(64);
    const exportManifestSha256 = "c".repeat(64);
    const lineMappingSha256 = "d".repeat(64);
    const sourceRequest: SourceImageWriteRequestV1 = {
      schemaVersion: 1,
      authority: "DRAWPILE_EXPORT_WRITE",
      requestId: exportArtifactId,
      sourceBinding: {
        schemaVersion: 1,
        kind: "DRAWPILE_EXPORT",
        drawingDocumentId,
        drawingExportBundleId,
        exportArtifactId,
        artifactRole: "TOPO_PNG",
        sessionUlid: "01hzy3n8w4x6m2j7q9v5t0k1bc",
        resetStartId: 4,
        historyPosition: 88,
        exportBundleSha256,
        exportManifestSha256,
        lineMappingSha256,
      },
      expectedSha256: digest,
      expectedByteSize: bytes.length,
    };
    const sourceResponse = await server.inject({
      method: "PUT",
      url: `/v1/source-images/drawpile-export/${exportArtifactId}`,
      headers: {
        authorization: `Bearer ${tokens.drawpile}`,
        "content-type": "application/octet-stream",
        "x-topomare-source-request": Buffer.from(
          canonicalJson(sourceRequest),
          "utf8",
        ).toString("base64url"),
      },
      payload: bytes,
    });
    expect(sourceResponse.statusCode).toBe(200);

    const copyRequest: CatalogMediaCopyRequestV1 = {
      schemaVersion: 1,
      requestId: randomUUID(),
      proposalId: randomUUID(),
      topoLocalRef: "drawpile-boundary",
      source: {
        kind: "DRAWPILE_TOPO_PNG",
        drawingDocumentId,
        drawingExportBundleId,
        exportArtifactId,
        objectKey: `sha256/${digest.slice(0, 2)}/${digest}`,
        sha256: digest,
        byteSize: bytes.length,
        mimeType: "image/png",
        exportBundleSha256,
        exportManifestSha256,
        lineMappingSha256,
      },
    };
    const copyResponse = await server.inject(copyCall(copyRequest));
    expect(copyResponse.statusCode).toBe(200);
    expect(copyResponse.json<CatalogMediaCopyReceiptV1>()).toMatchObject({
      requestId: copyRequest.requestId,
      sha256: digest,
      mimeType: "image/png",
      width: 7,
      height: 5,
    });

    const changed = structuredClone(copyRequest);
    changed.requestId = randomUUID();
    if (changed.source.kind !== "DRAWPILE_TOPO_PNG") throw new Error("unexpected source kind");
    changed.source.lineMappingSha256 = "e".repeat(64);
    const conflict = await server.inject(copyCall(changed));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: "catalog_source_receipt_conflict" });
    const inventory = await server.inject({
      method: "POST",
      url: "/v1/catalog-media/inventory",
      headers: { authorization: `Bearer ${tokens.catalogCopy}` },
      payload: { schemaVersion: 1, checks: [{ copyRequest: changed }] },
    });
    expect(inventory.json()).toMatchObject({
      results: [{ sourceRequest: "CONFLICT", classification: "CONFLICT" }],
    });

    const noncanonical = structuredClone(copyRequest);
    noncanonical.requestId = randomUUID();
    if (noncanonical.source.kind !== "DRAWPILE_TOPO_PNG") {
      throw new Error("unexpected source kind");
    }
    noncanonical.source.objectKey = "exports/topo.png";
    const rejected = await server.inject(copyCall(noncanonical));
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toEqual({ error: "invalid_request" });
    await expect(stat(join(
      dataRoot,
      "catalog",
      "copy-requests",
      `${noncanonical.requestId}.json`,
    ))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses replay when the completed physical object is missing or corrupt", async () => {
    const { server, dataRoot, bytes, digest, copyRequest, operationalErrors } = await fixture();
    expect((await server.inject(copyCall(copyRequest))).statusCode).toBe(200);
    const objectPath = join(dataRoot, "catalog", "sha256", digest.slice(0, 2), digest);
    await unlink(objectPath);
    const missing = await server.inject(copyCall(copyRequest));
    expect(missing.statusCode).toBe(503);
    expect(missing.json()).toEqual({ error: "storage_unavailable" });

    await mkdir(dirname(objectPath), { recursive: true, mode: 0o700 });
    await writeFile(objectPath, Buffer.concat([bytes, Buffer.from([0])]), { mode: 0o600 });
    const corrupt = await server.inject(copyCall(copyRequest));
    expect(corrupt.statusCode).toBe(503);
    expect(corrupt.json()).toEqual({ error: "storage_unavailable" });
    expect(operationalErrors).toEqual([
      "storage_integrity_failure",
      "storage_integrity_failure",
    ]);
  });
});
