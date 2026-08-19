import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/contracts";
import { access, mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import type { MediaGatewayConfig } from "../src/config.js";
import { pixelDecoderSha256 } from "../src/decoder.js";
import { createMediaGatewayServer } from "../src/server.js";

const temporaryDirectories: string[] = [];
const serviceToken = "service-token-that-is-at-least-thirty-two-bytes";
const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const now = new Date("2026-08-17T18:00:00.000Z");

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "topomare-media-store-"));
  temporaryDirectories.push(dataRoot);
  const bytes = await sharp({
    create: { width: 4, height: 3, channels: 3, background: { r: 150, g: 20, b: 60 } },
  }).png().toBuffer();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const config: MediaGatewayConfig = {
    httpHost: "127.0.0.1",
    httpPort: 59090,
    publicOrigin: "https://media.test.invalid",
    rockdevOrigin: "https://rockdev.test.invalid",
    dataRoot,
    serviceToken,
    retentionServiceToken: "retention-service-token-that-is-at-least-thirty-two-bytes",
    merginImportToken: "mergin-import-token-that-is-at-least-thirty-two-bytes",
    merginProtectedPromotionToken:
      "mergin-promotion-token-that-is-at-least-thirty-two-bytes",
    drawpileExportWriteToken: "drawpile-export-token-that-is-at-least-thirty-two-bytes",
    catalogSourceReadToken: "catalog-source-token-that-is-at-least-thirty-two-bytes",
    catalogCopyToken: "catalog-copy-token-that-is-at-least-thirty-two-bytes",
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
  const server = await createMediaGatewayServer({ config, now: () => now });
  return { server, config, bytes, sha256, dataRoot };
}

function bearerHeaders() {
  return { authorization: `Bearer ${serviceToken}` };
}

describe("protected media gateway", () => {
  it("authorizes, stores, verifies, promotes, replays, and reads exact image bytes", async () => {
    const { server, bytes, sha256 } = await fixture();
    const expiresAt = "2026-08-17T18:10:00.000Z";
    const authorization = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt,
      },
    });
    expect(authorization.statusCode).toBe(200);
    const authorized = authorization.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);

    const preflight = await server.inject({
      method: "OPTIONS",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        "access-control-request-method": "PUT",
        "access-control-request-headers":
          "content-type,x-topomare-content-sha256,x-topomare-upload-id",
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("https://rockdev.test.invalid");

    const uploaded = await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        ...authorized.requiredHeaders,
        "content-length": String(bytes.length),
      },
      payload: bytes,
    });
    expect(uploaded.statusCode).toBe(204);

    const completeRequest = {
      method: "POST" as const,
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    };
    const completed = await server.inject(completeRequest);
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
      sha256,
      byteSize: bytes.length,
      mimeType: "image/png",
      width: 4,
      height: 3,
      pixelDecoderSha256: pixelDecoderSha256(),
    });
    expect((await server.inject(completeRequest)).json()).toEqual(completed.json());
    const terminalPut = await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        ...authorized.requiredHeaders,
      },
      payload: bytes,
    });
    expect(terminalPut.statusCode).toBe(404);
    expect(terminalPut.headers["access-control-allow-origin"])
      .toBe("https://rockdev.test.invalid");

    const readAuthorization = await server.inject({
      method: "POST",
      url: `/v1/photos/${photoId}/read-authorizations`,
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        photoId,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
      },
    });
    expect(readAuthorization.statusCode).toBe(200);
    const readUrl = new URL(readAuthorization.json<{ url: string }>().url);
    const read = await server.inject({ url: `${readUrl.pathname}${readUrl.search}` });
    expect(read.statusCode).toBe(200);
    expect(read.headers["content-type"]).toBe("image/png");
    expect(read.rawPayload).toEqual(bytes);
    readUrl.searchParams.set("cap", "A".repeat(43));
    expect((await server.inject({ url: `${readUrl.pathname}${readUrl.search}` })).statusCode)
      .toBe(403);
    await server.close();
  });

  it("persists exact replay evidence across a service restart", async () => {
    const { server, config, bytes, sha256, dataRoot } = await fixture();
    const expiresAt = "2026-08-17T18:10:00.000Z";
    const authorizedResponse = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt,
      },
    });
    const authorized = authorizedResponse.json<{ uploadUrl: string; requiredHeaders: Record<string, string> }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: { origin: config.rockdevOrigin, ...authorized.requiredHeaders },
      payload: bytes,
    });
    const request = {
      method: "POST" as const,
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    };
    const first = await server.inject(request);
    await server.close();
    const restarted = await createMediaGatewayServer({ config, now: () => now });
    expect((await restarted.inject(request)).json()).toEqual(first.json());
    await restarted.close();
    await unlink(join(dataRoot, "objects", "sha256", sha256.slice(0, 2), sha256));
    const operationalErrors: string[] = [];
    const corrupt = await createMediaGatewayServer({
      config,
      now: () => now,
      reportOperationalError: (code) => operationalErrors.push(code),
    });
    const corruptReplay = await corrupt.inject(request);
    expect(corruptReplay.statusCode).toBe(503);
    expect(corruptReplay.json()).toEqual({ error: "storage_unavailable" });
    expect(operationalErrors).toEqual(["storage_integrity_failure"]);
    await corrupt.close();
  });

  it("fails closed on bearer, origin, capability, declaration, and byte mismatches", async () => {
    const { server, bytes, sha256 } = await fixture();
    expect((await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      payload: {},
    })).statusCode).toBe(401);
    expect((await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: { "content-type": "application/json" },
      payload: Buffer.alloc(100_000, 0x20),
    })).statusCode).toBe(401);
    const response = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt: "2026-08-17T18:10:00.000Z",
      },
    });
    const url = new URL(response.json<{ uploadUrl: string }>().uploadUrl);
    const rejectedCapability = await server.inject({
      method: "PUT",
      url: `${url.pathname}${url.search}`,
      headers: {
        origin: "https://hostile.test.invalid",
        "content-type": "image/png",
        "x-topomare-content-sha256": sha256,
        "x-topomare-upload-id": uploadId,
      },
      payload: bytes,
    });
    expect(rejectedCapability.statusCode).toBe(403);
    expect(rejectedCapability.headers["access-control-allow-origin"]).toBeUndefined();
    url.searchParams.set("cap", "A".repeat(43));
    const rejectedExactOrigin = await server.inject({
      method: "PUT",
      url: `${url.pathname}${url.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        "content-type": "image/png",
        "x-topomare-content-sha256": sha256,
        "x-topomare-upload-id": uploadId,
      },
      payload: bytes,
    });
    expect(rejectedExactOrigin.statusCode).toBe(403);
    expect(rejectedExactOrigin.headers["access-control-allow-origin"])
      .toBe("https://rockdev.test.invalid");
    await server.close();
  });

  it("never promotes bytes that do not decode as their declared raster type", async () => {
    const { server, config, dataRoot } = await fixture();
    const bytes = Buffer.from("not a PNG", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const authorization = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt: "2026-08-17T18:10:00.000Z",
      },
    });
    const authorized = authorization.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    expect((await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: { origin: "https://rockdev.test.invalid", ...authorized.requiredHeaders },
      payload: bytes,
    })).statusCode).toBe(204);
    const finalizeRequest = {
      method: "POST",
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    } as const;
    const finalized = await Promise.all([
      server.inject(finalizeRequest),
      server.inject(finalizeRequest),
    ]);
    expect(finalized.map((response) => response.statusCode)).toEqual([422, 422]);
    const rejectionBodies = finalized.map((response) => response.json<{
      error: string;
      rejectionReceipt: Record<string, unknown>;
      rejectionReceiptSha256: string;
    }>());
    expect(rejectionBodies[0]).toEqual(rejectionBodies[1]);
    expect(rejectionBodies[0]).toMatchObject({
      error: "image_decode_rejected",
      rejectionReceipt: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        observedSha256: sha256,
        observedByteSize: bytes.length,
        reason: "image_decode_rejected",
      },
    });
    expect(rejectionBodies[0]!.rejectionReceiptSha256).toBe(
      createHash("sha256")
        .update(canonicalJson(rejectionBodies[0]!.rejectionReceipt), "utf8")
        .digest("hex"),
    );
    expect((await server.inject(finalizeRequest)).json()).toEqual(rejectionBodies[0]);
    await expect(access(join(dataRoot, "staged", uploadId))).resolves.toBeUndefined();
    await expect(access(join(dataRoot, "authorizations", `${uploadId}.json`)))
      .rejects.toMatchObject({ code: "ENOENT" });
    await server.close();
    const restarted = await createMediaGatewayServer({ config, now: () => now });
    expect((await restarted.inject(finalizeRequest)).json()).toEqual(rejectionBodies[0]);
    await restarted.close();
  });

  it("purges only an exact reviewed target through the dedicated retention credential", async () => {
    const { server, bytes, sha256 } = await fixture();
    const authorization = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt: "2026-08-17T18:10:00.000Z",
      },
    });
    const authorized = authorization.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: { origin: "https://rockdev.test.invalid", ...authorized.requiredHeaders },
      payload: bytes,
    });
    const finalized = await server.inject({
      method: "POST",
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    });
    const object = finalized.json<{
      objectKey: string;
      byteSize: number;
      mimeType: "image/png";
      width: number;
      height: number;
      verifiedAt: string;
    }>();
    const cleanupRequestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
    const payload = {
      schemaVersion: 1,
      cleanupRequestId,
      leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
      workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",
      leaseExpiresAt: "2026-08-17T18:05:00.000Z",
      targetBindingSha256: "a".repeat(64),
      target: {
        kind: "PROTECTED_OBJECT",
        blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
        storageKey: object.objectKey,
        sha256,
        byteSize: object.byteSize,
        mimeType: object.mimeType,
        width: object.width,
        height: object.height,
        verifiedAt: object.verifiedAt,
      },
    };
    expect((await server.inject({
      method: "POST",
      url: `/v1/media-cleanup/${cleanupRequestId}/purge`,
      headers: bearerHeaders(),
      payload,
    })).statusCode).toBe(401);
    const purgeRequest = {
      method: "POST" as const,
      url: `/v1/media-cleanup/${cleanupRequestId}/purge`,
      headers: {
        authorization:
          "Bearer retention-service-token-that-is-at-least-thirty-two-bytes",
      },
      payload,
    };
    const purged = await server.inject(purgeRequest);
    expect(purged.statusCode).toBe(200);
    expect(purged.json()).toMatchObject({
      cleanupRequestId,
      targetBindingSha256: "a".repeat(64),
      outcome: "DELETED",
      sha256,
    });
    expect((await server.inject(purgeRequest)).json()).toEqual(purged.json());
    const mismatched = await server.inject({
      ...purgeRequest,
      payload: { ...payload, targetBindingSha256: "b".repeat(64) },
    });
    expect(mismatched.statusCode).toBe(409);
    await server.close();
  });
});
