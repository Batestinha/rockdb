import { createHash } from "node:crypto";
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
    capabilityHmacKey: Buffer.alloc(32, 7),
    pixelDecoderSha256: pixelDecoderSha256(),
    maxUploadBytes: 1_000_000,
    maxPixels: 1_000,
    maxUploadAuthorizationSeconds: 900,
    readAuthorizationSeconds: 300,
    maxConcurrentFinalizations: 2,
    maxConcurrentUploads: 4,
    maxConcurrentReads: 8,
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
    expect(finalized.map((response) => response.json())).toEqual([
      { error: "image_decode_rejected" },
      { error: "image_decode_rejected" },
    ]);
    expect((await server.inject(finalizeRequest)).json())
      .toEqual({ error: "image_decode_rejected" });
    await expect(access(join(dataRoot, "staged", uploadId))).resolves.toBeUndefined();
    await expect(access(join(dataRoot, "authorizations", `${uploadId}.json`)))
      .rejects.toMatchObject({ code: "ENOENT" });
    await server.close();
    const restarted = await createMediaGatewayServer({ config, now: () => now });
    expect((await restarted.inject(finalizeRequest)).json())
      .toEqual({ error: "image_decode_rejected" });
    await restarted.close();
  });
});
