import { apiRequest } from "@topomare/rockdb-web-ui";
import type { CatalogSourceRasterV2 } from "@topomare/rockdb-contracts";

// One visible raster at a time per browser; the private media service has its own
// global bound. API requests preserve the existing shared browser session path.
let queue: Promise<unknown> = Promise.resolve();
export function fetchSourceRaster(path: string, raster: CatalogSourceRasterV2, signal: AbortSignal): Promise<Blob> {
  const pending = queue.then(async () => {
    signal.throwIfAborted();
    const response = await apiRequest(path, { signal, cache: "no-store", redirect: "error" });
    if (!response.ok || response.headers.get("content-length") !== String(raster.byteSize) ||
      response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== raster.mimeType) {
      await response.body?.cancel();
      throw new Error(response.status === 429 || response.status === 503 ? "The verified media service is busy. Retry this image." : "Verified source image is unavailable.");
    }
    const reader = response.body?.getReader(); if (!reader) throw new Error("Verified source image is empty.");
    let size = 0; const chunks: Uint8Array<ArrayBuffer>[] = [];
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.length;
        if (size > raster.byteSize || size > 67_108_864) throw new Error("Source image exceeds its reviewed byte size.");
        chunks.push(Uint8Array.from(next.value));
      }
    } catch (error) { await reader.cancel().catch(() => undefined); throw error; } finally { reader.releaseLock(); }
    if (size !== raster.byteSize) throw new Error("Source image ended before its reviewed byte size.");
    const blob = new Blob(chunks, { type: raster.mimeType });
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), byte => byte.toString(16).padStart(2, "0")).join("");
    signal.throwIfAborted();
    if (digest !== raster.sha256) throw new Error("Source image differs from its reviewed byte digest.");
    return blob;
  });
  queue = pending.then(() => undefined, () => undefined);
  return pending;
}
