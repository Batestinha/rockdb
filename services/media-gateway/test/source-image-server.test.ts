import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  canonicalJson,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import type { MediaGatewayConfig } from "../src/config.js";
import { pixelDecoderSha256 } from "../src/decoder.js";
import { createMediaGatewayServer } from "../src/server.js";

const temporaryDirectories: string[] = [];
const requestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const tokens = {
  api: "api-service-token-that-is-at-least-thirty-two-bytes",
  retention: "retention-token-that-is-at-least-thirty-two-bytes",
  mergin: "mergin-import-token-that-is-at-least-thirty-two-bytes",
  drawpile: "drawpile-export-token-that-is-at-least-thirty-two-bytes",
  catalog: "catalog-source-read-token-that-is-at-least-thirty-two-bytes",
  catalogCopy: "catalog-copy-token-that-is-at-least-thirty-two-bytes",
} as const;

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture() {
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
  const server = await createMediaGatewayServer({
    config,
    now: () => new Date("2026-08-18T12:00:00.000Z"),
    reportOperationalError: (code) => operationalErrors.push(code),
  });
  return { server, config, dataRoot, bytes, sha256, request, operationalErrors };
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
  it("writes, independently verifies, replays, reads, and inventories one Mergin source", async () => {
    const { server, bytes, sha256, request } = await fixture();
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

  it("keeps Mergin write, Drawpile write, and Catalog read credentials disjoint", async () => {
    const { server, bytes, request } = await fixture();
    for (const token of [tokens.drawpile, tokens.catalog, tokens.api, tokens.retention]) {
      const response = await server.inject({
        method: "PUT",
        url: `/v1/source-images/mergin-import/${requestId}`,
        headers: writeHeaders(token, request),
        payload: bytes,
      });
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain(token);
    }
    for (const token of [tokens.mergin, tokens.drawpile, tokens.api, tokens.retention]) {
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
