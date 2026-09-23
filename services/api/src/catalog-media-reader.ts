import { createHash } from "node:crypto";
import { CatalogMediaPresentationAssetSchema, RockdbServiceOriginSchema } from "@topomare/rockdb-contracts";
import { z } from "zod";
import { readBoundedResponseBytes } from "./bounded-response.js";

export type CatalogReadableAsset = z.infer<typeof CatalogMediaPresentationAssetSchema>;
export interface CatalogMediaReader { read(asset: CatalogReadableAsset): Promise<Buffer>; }
export class CatalogMediaReadError extends Error {}

export class HttpCatalogMediaReader implements CatalogMediaReader {
  readonly #origin: string;
  readonly #authorization: string;
  constructor(origin: string, token: string, private readonly timeoutMs = 30_000,
    private readonly fetchImplementation: typeof fetch = fetch) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#authorization = `Bearer ${z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse(token)}`;
  }
  async read(input: CatalogReadableAsset): Promise<Buffer> {
    const asset = CatalogMediaPresentationAssetSchema.parse(input);
    if (asset.byteSize > 67_108_864) throw new CatalogMediaReadError("source raster exceeds the reviewed read bound");
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}/v1/catalog-media/objects/${asset.sha256}`, {
        method: "GET", redirect: "error", headers: { authorization: this.#authorization, accept: "application/octet-stream" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch { throw new CatalogMediaReadError("Catalog media is unavailable"); }
    if (!response.ok || response.headers.get("content-length") !== String(asset.byteSize) ||
        response.headers.get("x-topomare-catalog-sha256") !== asset.sha256) {
      throw new CatalogMediaReadError("Catalog media response does not match the published asset");
    }
    let bytes: Buffer;
    try { bytes = Buffer.from(await readBoundedResponseBytes(response, asset.byteSize)); }
    catch { throw new CatalogMediaReadError("Catalog media exceeded its declared bound"); }
    if (bytes.length !== asset.byteSize || createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
      throw new CatalogMediaReadError("Catalog media digest failed");
    }
    return bytes;
  }
}
