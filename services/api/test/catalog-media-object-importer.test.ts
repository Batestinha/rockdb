import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  type CatalogMediaCopyRequestV1,
} from "@topomare/rockdb-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  CatalogMediaObjectImporterError,
  HttpCatalogMediaObjectImporter,
} from "../src/catalog-media-object-importer.js";

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const request: CatalogMediaCopyRequestV1 = {
  schemaVersion: 1,
  requestId: randomUUID(),
  proposalId: randomUUID(),
  topoLocalRef: "http-importer",
  source: {
    kind: "ROCKDEV_PHOTO",
    protectedPhotoId: randomUUID(),
    blobId: randomUUID(),
    sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: randomUUID() },
    objectKey: `sha256/${"a".repeat(64).slice(0, 2)}/${"a".repeat(64)}`,
    sha256: "a".repeat(64),
    byteSize: 123,
    mimeType: "image/png",
    width: 9,
    height: 7,
    canonicalPixelSha256: "b".repeat(64),
    pixelDecoderSha256: "c".repeat(64),
  },
};

function receipt() {
  const body = {
    schemaVersion: 1 as const,
    requestId: request.requestId,
    requestSha256: digest(canonicalJson(request)),
    catalogObjectKey:
      `catalog/sha256/${request.source.sha256.slice(0, 2)}/${request.source.sha256}`,
    sha256: request.source.sha256,
    byteSize: request.source.byteSize,
    mimeType: request.source.mimeType,
    width: request.source.kind === "ROCKDEV_PHOTO" ? request.source.width : 1,
    height: request.source.kind === "ROCKDEV_PHOTO" ? request.source.height : 1,
    canonicalPixelSha256:
      request.source.kind === "ROCKDEV_PHOTO"
        ? request.source.canonicalPixelSha256
        : "d".repeat(64),
    pixelDecoderSha256:
      request.source.kind === "ROCKDEV_PHOTO"
        ? request.source.pixelDecoderSha256
        : "e".repeat(64),
    verifierId: "media-gateway-catalog-copy-test-v1",
    verifiedAt: "2026-08-18T14:00:00.000Z",
  };
  return CatalogMediaCopyReceiptV1Schema.parse({
    ...body,
    receiptSha256: digest(canonicalJson(body)),
  });
}

describe("HTTP Catalog media object importer", () => {
  it("polls only the internal pending response and preserves the successful receipt contract", async () => {
    const expected = receipt();
    const fetchImplementation = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "catalog_copy_pending" }), {
        status: 503, headers: { "content-type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(expected), {
        status: 200, headers: { "content-type": "application/json" },
      }));
    const importer = new HttpCatalogMediaObjectImporter("http://media-gateway:59090",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes", 1_500, fetchImplementation);
    await expect(importer.copy(request)).resolves.toEqual(expected);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(fetchImplementation.mock.calls[0]?.[1]?.signal).toBe(fetchImplementation.mock.calls[1]?.[1]?.signal);
  });

  it("bounds pending retries by one overall deadline", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ error: "catalog_copy_pending" }),
      { status: 503, headers: { "content-type": "application/json" } },
    ));
    const importer = new HttpCatalogMediaObjectImporter("http://media-gateway:59090",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes", 1_000, fetchImplementation);
    await expect(importer.copy(request)).rejects.toBeInstanceOf(CatalogMediaObjectImporterError);
    expect(fetchImplementation.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("uses only the Catalog-copy credential and accepts one exactly bound receipt", async () => {
    const expected = receipt();
    const fetchImplementation = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe(
        `http://media-gateway:59090/v1/catalog-media/copies/${request.requestId}`,
      );
      expect(init).toMatchObject({
        method: "POST",
        redirect: "error",
        headers: {
          authorization:
            "Bearer catalog-copy-token-that-is-at-least-thirty-two-bytes",
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(request),
      });
      return new Response(JSON.stringify(expected), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const importer = new HttpCatalogMediaObjectImporter(
      "http://media-gateway:59090",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes",
      1_500,
      fetchImplementation,
    );
    await expect(importer.copy(request)).resolves.toEqual(expected);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it("rejects unsafe configuration, transport failures, and unbound receipts", async () => {
    expect(() => new HttpCatalogMediaObjectImporter(
      "http://media.test.invalid",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes",
    )).toThrow(/service origin/u);
    expect(() => new HttpCatalogMediaObjectImporter(
      "http://media-gateway:59090/path",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes",
    )).toThrow(/origin/u);
    expect(() => new HttpCatalogMediaObjectImporter(
      "http://media-gateway:59090",
      "short",
    )).toThrow();
    expect(() => new HttpCatalogMediaObjectImporter(
      "http://media-gateway:59090",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes",
      300_001,
    )).toThrow(/1000 to 300000/u);

    const failed = new HttpCatalogMediaObjectImporter(
      "http://media-gateway:59090",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes",
      1_000,
      async () => new Response("unavailable", { status: 503 }),
    );
    await expect(failed.copy(request)).rejects.toBeInstanceOf(CatalogMediaObjectImporterError);

    const unbound = receipt();
    unbound.requestSha256 = "f".repeat(64);
    const invalid = new HttpCatalogMediaObjectImporter(
      "http://media-gateway:59090",
      "catalog-copy-token-that-is-at-least-thirty-two-bytes",
      1_000,
      async () => new Response(JSON.stringify(unbound), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(invalid.copy(request)).rejects.toBeInstanceOf(
      CatalogMediaObjectImporterError,
    );
  });
});
