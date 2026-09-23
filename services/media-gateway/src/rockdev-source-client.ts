import { createHash } from "node:crypto";
import {
  canonicalJson,
  RockdbServiceOriginSchema,
  RockdevCatalogSourceReceiptV1Schema,
  RockdevCatalogSourceRequestV1Schema,
  type CatalogMediaCopyRequestV1,
  type RockdevCatalogSourceReceiptV1,
} from "@topomare/rockdb-contracts";
import { z } from "zod";
import type { VerifiedCatalogSource } from "./catalog-media-store.js";

const ProviderTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);

export class RockdevSourceError extends Error {
  constructor(readonly code: "unavailable" | "invalid" | "conflict", message: string) {
    super(message);
  }
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function receiptDigest(receipt: RockdevCatalogSourceReceiptV1): string {
  const { receiptSha256: _receiptSha256, ...body } = receipt;
  return sha256(canonicalJson(body));
}

export interface RockdevSourceClient {
  fetch(request: CatalogMediaCopyRequestV1): Promise<VerifiedCatalogSource>;
}

export class HttpRockdevSourceClient implements RockdevSourceClient {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    origin: string,
    token: string,
    private readonly timeoutMs: number,
    private readonly maximumObjectBytes: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#authorization = `Bearer ${ProviderTokenSchema.parse(token)}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 120_000) {
      throw new Error("Rockdev source timeout must be from 250 to 120000 milliseconds");
    }
    if (
      !Number.isInteger(maximumObjectBytes) ||
      maximumObjectBytes < 1_024 ||
      maximumObjectBytes > 1_073_741_824
    ) {
      throw new Error("Rockdev source maximum bytes is outside its safe range");
    }
  }

  async fetch(copyRequest: CatalogMediaCopyRequestV1): Promise<VerifiedCatalogSource> {
    if (copyRequest.source.kind === "ROCKINGEST_RASTER") {
      throw new RockdevSourceError("invalid", "Rockingest source rasters require the Rockingest provider");
    }
    const request = RockdevCatalogSourceRequestV1Schema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.catalog-source.v1",
      copyRequest,
    });
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.#origin}/internal/v1/catalog-source/${encodeURIComponent(copyRequest.requestId)}`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            "content-type": "application/json",
            accept: copyRequest.source.mimeType,
          },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new RockdevSourceError("unavailable", "Rockdev source provider failed");
    }
    if (!response.ok) {
      throw new RockdevSourceError(
        response.status === 409 ? "conflict" : "unavailable",
        `Rockdev source provider returned ${response.status}`,
      );
    }
    const encodedReceipt = response.headers.get("x-topomare-rockdev-source-receipt");
    if (!encodedReceipt || encodedReceipt.length > 16_384 || !/^[A-Za-z0-9_-]+$/u.test(encodedReceipt)) {
      throw new RockdevSourceError("invalid", "Rockdev source receipt header is missing");
    }
    let receipt: RockdevCatalogSourceReceiptV1;
    try {
      receipt = RockdevCatalogSourceReceiptV1Schema.parse(
        JSON.parse(Buffer.from(encodedReceipt, "base64url").toString("utf8")),
      );
    } catch {
      throw new RockdevSourceError("invalid", "Rockdev source receipt is invalid");
    }
    const source = copyRequest.source;
    const requestSha256 = sha256(canonicalJson(request.copyRequest));
    if (
      receipt.requestId !== copyRequest.requestId ||
      receipt.copyRequestSha256 !== requestSha256 ||
      receipt.sourceObjectKey !== source.objectKey ||
      receipt.sha256 !== source.sha256 ||
      receipt.byteSize !== source.byteSize ||
      receipt.mimeType !== source.mimeType ||
      receipt.receiptSha256 !== receiptDigest(receipt) ||
      Math.abs(Date.parse(receipt.servedAt) - this.now().getTime()) > 300_000 ||
      (source.kind === "ROCKDEV_PHOTO" && (
        receipt.width !== source.width ||
        receipt.height !== source.height ||
        receipt.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
        receipt.pixelDecoderSha256 !== source.pixelDecoderSha256
      ))
    ) {
      throw new RockdevSourceError("conflict", "Rockdev source receipt is not copy-request-bound");
    }
    if (
      source.byteSize > this.maximumObjectBytes ||
      response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== source.mimeType
    ) {
      throw new RockdevSourceError("conflict", "Rockdev source headers conflict with evidence");
    }
    let bytes: Buffer;
    try {
      bytes = await readExactResponseBytes(response, source.byteSize, this.maximumObjectBytes);
    } catch {
      throw new RockdevSourceError("conflict", "Rockdev source body exceeds its evidence");
    }
    if (
      bytes.length !== source.byteSize ||
      bytes.length > this.maximumObjectBytes ||
      sha256(bytes) !== source.sha256
    ) {
      throw new RockdevSourceError("conflict", "Rockdev source bytes conflict with evidence");
    }
    return {
      bytes,
      mimeType: receipt.mimeType,
      width: receipt.width,
      height: receipt.height,
      canonicalPixelSha256: receipt.canonicalPixelSha256,
      pixelDecoderSha256: receipt.pixelDecoderSha256,
    };
  }
}

export async function readExactResponseBytes(
  response: Response,
  expectedBytes: number,
  maximumBytes: number,
): Promise<Buffer> {
  const declared = response.headers.get("content-length");
  if (
    declared === null ||
    !/^[1-9][0-9]*$/u.test(declared) ||
    Number(declared) !== expectedBytes ||
    expectedBytes > maximumBytes ||
    !response.body
  ) {
    throw new Error("source response does not declare its exact bounded size");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > expectedBytes || size > maximumBytes) {
        throw new Error("source response exceeded its declared size");
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (size !== expectedBytes) throw new Error("source response was shorter than its evidence");
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size);
}
