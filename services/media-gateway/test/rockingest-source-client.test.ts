import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, CatalogMediaCopyRequestV1Schema, type RockingestCatalogSourceReceiptV1 } from "@topomare/rockdb-contracts";
import { describe, expect, it, vi } from "vitest";
import { HttpRockingestSourceClient, sourceClientByProvider } from "../src/rockingest-source-client.js";
import { CatalogMediaStore } from "../src/catalog-media-store.js";
import { catalogCopyFixture } from "./fixtures/catalog-copy.js";

const token = "isolated-rockingest-source-token-0000000000";
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
async function fixture() {
  const base = await catalogCopyFixture(), subjectId = randomUUID(), assetId = randomUUID(), digest = sha(base.source.bytes);
  const request = CatalogMediaCopyRequestV1Schema.parse({ schemaVersion: 1, requestId: randomUUID(), proposalId: randomUUID(), topoLocalRef: `subject:${subjectId}`,
    source: { kind: "ROCKINGEST_RASTER", assetId, assetStampId: randomUUID(), snapshotId: randomUUID(), subjectId, interpretationStampId: randomUUID(),
      proposalPayloadSha256: "1".repeat(64), sealedEvidenceSha256: "2".repeat(64), sha256: digest, byteSize: base.source.bytes.length,
      objectKey: `source-assets/${assetId}/${digest}`, mimeType: base.source.mimeType, width: base.source.width, height: base.source.height,
      canonicalPixelSha256: base.source.canonicalPixelSha256, pixelDecoderSha256: base.source.pixelDecoderSha256 } });
  if (request.source.kind !== "ROCKINGEST_RASTER") throw new Error();
  const { kind: _kind, objectKey, ...source } = request.source;
  const body = { schemaVersion: 1 as const, contract: "topomare.rockingest.catalog-source.v1" as const, ...source,
    requestId: request.requestId, proposalId: request.proposalId, copyRequestSha256: sha(canonicalJson(request)),
    sourceObjectKey: objectKey, servedAt: "2026-09-15T00:00:00.000Z" };
  const receipt: RockingestCatalogSourceReceiptV1 = { ...body, receiptSha256: sha(canonicalJson(body)) };
  return { request, receipt, bytes: base.source.bytes };
}
describe("reviewed Rockingest source transfer", () => {
  it("uses the fixed provider route, verifies native pixels and persists an exact immutable Catalog copy", async () => {
    const { request, receipt, bytes } = await fixture(), directory = await mkdtemp(join(tmpdir(), "source-copy-"));
    const client = new HttpRockingestSourceClient("https://source.example.invalid", token, 1000, 1_048_576, async (url, init) => {
      expect(url).toBe("https://source.example.invalid/internal/v1/catalog-source");
      expect(init?.headers).toMatchObject({ authorization: `Bearer ${token}` });
      expect(JSON.parse(String(init?.body))).toEqual({ schemaVersion: 1, contract: "topomare.rockingest.catalog-source.v1", copyRequest: request });
      return new Response(bytes, { headers: { "content-length": String(bytes.length), "content-type": "image/png",
        "x-topomare-rockingest-source-receipt": Buffer.from(JSON.stringify(receipt)).toString("base64url") } });
    }, () => new Date(receipt.servedAt));
    try {
      const source = await client.fetch(request), store = new CatalogMediaStore(directory, 1_048_576, 100);
      await store.initialize(); await store.prepareRequest(request);
      const copied = await store.copyPrepared(request, source, "isolated-native-source-verifier");
      expect(copied.sha256).toBe(request.source.sha256);
      expect(copied.pixelDecoderSha256).toBe(receipt.pixelDecoderSha256);
      expect(await store.replayPrepared(request, "isolated-native-source-verifier")).toEqual(copied);
      expect(await store.inspectObject(copied.sha256)).toMatchObject({ state: "PRESENT", bytes });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("rejects tampered receipts, changed bytes, missing length and uncommissioned providers without fallback", async () => {
    const { request, receipt, bytes } = await fixture();
    for (const mode of ["receipt", "bytes", "length"] as const) {
      const changed = mode === "receipt" ? { ...receipt, interpretationStampId: randomUUID() } : receipt;
      const client = new HttpRockingestSourceClient("https://source.example.invalid", token, 1000, 1_048_576,
        async () => new Response(mode === "bytes" ? Buffer.alloc(bytes.length) : bytes, { headers: {
          ...(mode === "length" ? {} : { "content-length": String(bytes.length) }), "content-type": "image/png",
          "x-topomare-rockingest-source-receipt": Buffer.from(JSON.stringify(changed)).toString("base64url") } }), () => new Date(receipt.servedAt));
      await expect(client.fetch(request)).rejects.toMatchObject({ code: "conflict" });
    }
    const rockdev = { fetch: vi.fn() };
    expect(() => sourceClientByProvider(rockdev).fetch(request)).toThrow("not commissioned");
    expect(rockdev.fetch).not.toHaveBeenCalled();
  });
});
