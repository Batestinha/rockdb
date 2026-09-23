import { createHash, randomUUID } from "node:crypto";
import type { CatalogSourceRasterV2 } from "@topomare/rockdb-contracts";
import { describe, expect, it, vi } from "vitest";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@topomare/rockdb-web-ui", () => ({ apiRequest: request }));
import { fetchSourceRaster } from "../src/source-raster.js";

const bytes = Buffer.from("reviewed bounded image bytes");
const raster: CatalogSourceRasterV2 = { assetId: randomUUID(), assetStampId: randomUUID(), sha256: createHash("sha256").update(bytes).digest("hex"),
  byteSize: bytes.length, mimeType: "image/png", width: 2, height: 2, canonicalPixelSha256: "a".repeat(64), pixelDecoderSha256: "b".repeat(64) };
const response = () => new Response(bytes, { headers: { "content-length": String(bytes.length), "content-type": "image/png" } });
describe("member source raster requests", () => {
  it("queues visible images through the shared API client and verifies exact bytes", async () => {
    let complete!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { complete = resolve; });
    request.mockReset().mockReturnValueOnce(pending).mockImplementationOnce(response);
    const signal = new AbortController().signal;
    const first = fetchSourceRaster("/v2/catalog/source-evidence/first/raster", raster, signal);
    const second = fetchSourceRaster("/v2/catalog/source-evidence/second/raster", raster, signal);
    await Promise.resolve(); expect(request).toHaveBeenCalledTimes(1);
    complete(response());
    expect(Buffer.from(await (await first).arrayBuffer())).toEqual(bytes);
    expect(Buffer.from(await (await second).arrayBuffer())).toEqual(bytes);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith("/v2/catalog/source-evidence/first/raster", expect.objectContaining({ signal, cache: "no-store", redirect: "error" }));
  });
  it("rejects unbounded and changed images without breaking the queue", async () => {
    request.mockReset().mockResolvedValueOnce(new Response(bytes, { headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(new Response(Buffer.alloc(bytes.length), { headers: { "content-type": "image/png", "content-length": String(bytes.length) } }))
      .mockImplementationOnce(response);
    await expect(fetchSourceRaster("/v2/catalog/source-evidence/image/raster", raster, new AbortController().signal)).rejects.toThrow("unavailable");
    await expect(fetchSourceRaster("/v2/catalog/source-evidence/image/raster", raster, new AbortController().signal)).rejects.toThrow("digest");
    await expect(fetchSourceRaster("/v2/catalog/source-evidence/image/raster", raster, new AbortController().signal)).resolves.toBeInstanceOf(Blob);
  });
});
