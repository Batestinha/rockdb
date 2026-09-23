import { createHash } from "node:crypto";
import { canonicalJson, RockdbServiceOriginSchema, RockingestCatalogSourceReceiptV1Schema,
  RockingestCatalogSourceRequestV1Schema, type CatalogMediaCopyRequestV1,
  type RockingestCatalogSourceReceiptV1 } from "@topomare/rockdb-contracts";
import { z } from "zod";
import type { VerifiedCatalogSource } from "./catalog-media-store.js";
import { readExactResponseBytes, RockdevSourceError, type RockdevSourceClient } from "./rockdev-source-client.js";

const digest = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
export class HttpRockingestSourceClient implements RockdevSourceClient {
  readonly #origin: string;
  readonly #authorization: string;
  constructor(origin: string, token: string, private readonly timeoutMs: number,
    private readonly maximumObjectBytes: number, private readonly fetchImplementation: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date()) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#authorization = `Bearer ${z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse(token)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 120_000 ||
        !Number.isInteger(maximumObjectBytes) || maximumObjectBytes < 1_024 || maximumObjectBytes > 67_108_864) {
      throw new Error("Rockingest source transfer limits exceed the reviewed bounds");
    }
  }

  async fetch(copyRequest: CatalogMediaCopyRequestV1): Promise<VerifiedCatalogSource> {
    const request = RockingestCatalogSourceRequestV1Schema.parse({ schemaVersion: 1,
      contract: "topomare.rockingest.catalog-source.v1", copyRequest });
    const source = request.copyRequest.source;
    if (source.kind !== "ROCKINGEST_RASTER") throw new RockdevSourceError("invalid", "source provider mismatch");
    if (source.byteSize > this.maximumObjectBytes) throw new RockdevSourceError("invalid", "source raster exceeds transfer capacity");
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}/internal/v1/catalog-source`, {
        method: "POST", redirect: "error", headers: { authorization: this.#authorization,
          "content-type": "application/json", accept: source.mimeType }, body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch { throw new RockdevSourceError("unavailable", "Rockingest source provider failed"); }
    if (!response.ok) throw new RockdevSourceError(response.status === 409 ? "conflict" : "unavailable",
      `Rockingest source provider returned ${response.status}`);
    const encoded = response.headers.get("x-topomare-rockingest-source-receipt");
    let receipt: RockingestCatalogSourceReceiptV1;
    try {
      if (!encoded || encoded.length > 16_384 || !/^[A-Za-z0-9_-]+$/u.test(encoded)) throw new Error();
      receipt = RockingestCatalogSourceReceiptV1Schema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
    } catch { throw new RockdevSourceError("invalid", "Rockingest source receipt is invalid"); }
    const { receiptSha256, ...receiptBody } = receipt;
    if (receiptSha256 !== digest(canonicalJson(receiptBody)) ||
        receipt.requestId !== copyRequest.requestId || receipt.proposalId !== copyRequest.proposalId ||
        receipt.copyRequestSha256 !== digest(canonicalJson(request.copyRequest)) ||
        receipt.sourceObjectKey !== source.objectKey ||
        Math.abs(Date.parse(receipt.servedAt) - this.now().getTime()) > 300_000 ||
        response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== source.mimeType) {
      throw new RockdevSourceError("conflict", "Rockingest source receipt does not bind this exact copy request");
    }
    for (const key of ["snapshotId", "subjectId", "assetId", "assetStampId", "interpretationStampId",
      "proposalPayloadSha256", "sealedEvidenceSha256", "sha256", "byteSize", "mimeType", "width", "height",
      "canonicalPixelSha256", "pixelDecoderSha256"] as const) {
      if (receipt[key] !== source[key]) throw new RockdevSourceError("conflict", "Rockingest raster or review evidence changed");
    }
    let bytes: Buffer;
    try { bytes = await readExactResponseBytes(response, source.byteSize, this.maximumObjectBytes); }
    catch { throw new RockdevSourceError("conflict", "Rockingest source body exceeded its evidence"); }
    if (digest(bytes) !== source.sha256) throw new RockdevSourceError("conflict", "Rockingest source byte digest failed");
    return { bytes, mimeType: receipt.mimeType, width: receipt.width, height: receipt.height,
      canonicalPixelSha256: receipt.canonicalPixelSha256, pixelDecoderSha256: receipt.pixelDecoderSha256 };
  }
}

export function sourceClientByProvider(rockdev: RockdevSourceClient, rockingest?: RockdevSourceClient): RockdevSourceClient {
  return { fetch(request) {
    if (request.source.kind !== "ROCKINGEST_RASTER") return rockdev.fetch(request);
    if (!rockingest) throw new RockdevSourceError("unavailable", "Rockingest source provider is not commissioned");
    return rockingest.fetch(request);
  } };
}
