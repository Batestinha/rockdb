import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HttpRockdevMediaGateway } from "../../api/src/rockdev/media-gateway.js";
import type { MediaGatewayConfig } from "../src/config.js";
import { pixelDecoderSha256 } from "../src/decoder.js";
import { createMediaGatewayServer } from "../src/server.js";
import { KNOWN_ANSWER_PNG_BASE64 } from "./fixtures/decoder-fixtures.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function reserveLoopbackPort(): Promise<number> {
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("loopback port reservation failed");
  await new Promise<void>((resolve, reject) => reservation.close((error) => {
    if (error) reject(error);
    else resolve();
  }));
  return address.port;
}

describe("Rockdev API client to protected-media gateway contract", () => {
  it("round-trips exact service requests and browser capabilities over HTTP", async () => {
    const root = await mkdtemp(join(tmpdir(), "topomare-media-contract-"));
    temporaryDirectories.push(root);
    const port = await reserveLoopbackPort();
    const controlOrigin = "http://127.0.0.1:59090";
    const actualControlOrigin = `http://127.0.0.1:${port}`;
    const publicOrigin = "https://rockdevphotos.topomare.de";
    const serviceToken = "service-token-that-is-at-least-thirty-two-bytes";
    const config: MediaGatewayConfig = {
      httpHost: "127.0.0.1",
      httpPort: port,
      publicOrigin,
      rockdevOrigin: "https://rockdev.test.invalid",
      dataRoot: root,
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
      maxPixels: 100,
      maxUploadAuthorizationSeconds: 900,
      readAuthorizationSeconds: 300,
      maxConcurrentFinalizations: 2,
      maxConcurrentUploads: 4,
      maxConcurrentReads: 8,
      maxConcurrentSourceWrites: 2,
      maxConcurrentSourceReads: 4,
      maxConcurrentCatalogCopies: 2,
    };
    const now = new Date("2026-08-17T18:00:00.000Z");
    const server = await createMediaGatewayServer({ config, now: () => now });
    await server.listen({ host: "127.0.0.1", port });
    try {
      const client = new HttpRockdevMediaGateway(
        controlOrigin,
        publicOrigin,
        serviceToken,
        5_000,
        async (input, init) => {
          const requestedUrl = new URL(
            input instanceof Request ? input.url : input.toString(),
          );
          expect(requestedUrl.origin).toBe(controlOrigin);
          return fetch(
            `${actualControlOrigin}${requestedUrl.pathname}${requestedUrl.search}`,
            init,
          );
        },
      );
      const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
      const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
      const bytes = Buffer.from(KNOWN_ANSWER_PNG_BASE64, "base64");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const stagedObjectKey = `staged/rockdev/${uploadId}`;
      const authorization = await client.authorizeUpload({
        uploadId,
        stagedObjectKey,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 2,
        expectedHeight: 2,
        expiresAt: "2026-08-17T18:10:00.000Z",
      });
      expect(new URL(authorization.uploadUrl).origin).toBe(publicOrigin);
      const uploadUrl = new URL(authorization.uploadUrl);
      const uploaded = await fetch(
        `${actualControlOrigin}${uploadUrl.pathname}${uploadUrl.search}`,
        {
          method: authorization.uploadMethod,
          headers: {
            origin: config.rockdevOrigin,
            ...authorization.requiredHeaders,
          },
          body: bytes,
        },
      );
      expect(uploaded.status).toBe(204);

      const finalized = await client.finalizeUpload({ uploadId, stagedObjectKey });
      expect(finalized).toMatchObject({
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
      });
      const readAuthorization = await client.authorizeRead({
        photoId,
        objectKey: finalized.objectKey,
        sha256,
      });
      expect(new URL(readAuthorization.url).origin).toBe(publicOrigin);
      const readUrl = new URL(readAuthorization.url);
      const read = await fetch(`${actualControlOrigin}${readUrl.pathname}${readUrl.search}`);
      expect(read.status).toBe(200);
      expect(Buffer.from(await read.arrayBuffer())).toEqual(bytes);
    } finally {
      await server.close();
    }
  });
});
