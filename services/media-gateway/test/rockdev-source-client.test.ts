import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  type CatalogMediaCopyRequestV1,
  type RockdevCatalogSourceReceiptV1,
} from "@topomare/rockdb-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  HttpRockdevSourceClient,
  RockdevSourceError,
} from "../src/rockdev-source-client.js";

const TOKEN = "rockdev-source-token-that-is-at-least-thirty-two-bytes";
const BYTES = Buffer.from("immutable-drawpile-export", "utf8");
const DIGEST = sha256(BYTES);
const REQUEST: CatalogMediaCopyRequestV1 = {
  schemaVersion: 1,
  requestId: randomUUID(),
  proposalId: randomUUID(),
  topoLocalRef: "topo-source-test",
  source: {
    kind: "DRAWPILE_TOPO_PNG",
    drawingDocumentId: randomUUID(),
    drawingExportBundleId: randomUUID(),
    exportArtifactId: randomUUID(),
    objectKey: `sha256/${DIGEST.slice(0, 2)}/${DIGEST}`,
    sha256: DIGEST,
    byteSize: BYTES.length,
    mimeType: "image/png",
    exportBundleSha256: "1".repeat(64),
    exportManifestSha256: "2".repeat(64),
    lineMappingSha256: "3".repeat(64),
  },
};

describe("Rockdev source provider client", () => {
  it("accepts only an exact length, digest, request, and receipt binding", async () => {
    const receipt = sourceReceipt();
    const fetchImplementation = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe(
        `http://rockdev-provider:3300/internal/v1/catalog-source/${REQUEST.requestId}`,
      );
      expect(init).toMatchObject({
        method: "POST",
        headers: expect.objectContaining({ authorization: `Bearer ${TOKEN}` }),
      });
      return sourceResponse(receipt, BYTES);
    });
    const client = new HttpRockdevSourceClient(
      "http://rockdev-provider:3300",
      TOKEN,
      1_000,
      1_048_576,
      fetchImplementation,
      () => new Date("2026-08-20T12:00:00.000Z"),
    );
    await expect(client.fetch(REQUEST)).resolves.toMatchObject({
      bytes: BYTES,
      mimeType: "image/png",
      width: 20,
      height: 10,
    });
  });

  it("fails closed before buffering a response without the exact declared length", async () => {
    const receipt = sourceReceipt();
    const client = new HttpRockdevSourceClient(
      "http://rockdev-provider:3300",
      TOKEN,
      1_000,
      1_048_576,
      async () => new Response(BYTES, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "x-topomare-rockdev-source-receipt": encodeReceipt(receipt),
        },
      }),
      () => new Date("2026-08-20T12:00:00.000Z"),
    );
    await expect(client.fetch(REQUEST)).rejects.toMatchObject<Partial<RockdevSourceError>>({
      code: "conflict",
    });
  });
});

function sourceReceipt(): RockdevCatalogSourceReceiptV1 {
  const body = {
    schemaVersion: 1 as const,
    contract: "topomare.rockdev.catalog-source.v1" as const,
    requestId: REQUEST.requestId,
    copyRequestSha256: sha256(canonicalJson(REQUEST)),
    sourceObjectKey: REQUEST.source.objectKey,
    sha256: DIGEST,
    byteSize: BYTES.length,
    mimeType: "image/png" as const,
    width: 20,
    height: 10,
    canonicalPixelSha256: "4".repeat(64),
    pixelDecoderSha256: "5".repeat(64),
    servedAt: "2026-08-20T12:00:00.000Z",
  };
  return { ...body, receiptSha256: sha256(canonicalJson(body)) };
}

function sourceResponse(receipt: RockdevCatalogSourceReceiptV1, bytes: Buffer): Response {
  return new Response(bytes, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(bytes.length),
      "x-topomare-rockdev-source-receipt": encodeReceipt(receipt),
    },
  });
}

function encodeReceipt(receipt: RockdevCatalogSourceReceiptV1): string {
  return Buffer.from(JSON.stringify(receipt), "utf8").toString("base64url");
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
