import { CatalogCopyAttemptSchema, copyRetryDelayMs } from "./catalog-copy-attempt.js";
import { CatalogMediaStore, catalogMediaCopyRequestSha256 } from "./catalog-media-store.js";
import { CatalogStoreError } from "./catalog-store-error.js";
import { decodeImageEvidence } from "./decoder.js";
import { RockdevSourceError, type RockdevSourceClient } from "./rockdev-source-client.js";

type WorkerStore = Pick<CatalogMediaStore,
  "listPendingRequests" | "readLatestAttempt" | "recordFailedAttempt" | "copyPrepared">;

export async function runCatalogCopyBatch(options: {
  store: WorkerStore;
  sourceClient: RockdevSourceClient;
  verifierId: string;
  maxPixels: number;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const pending = await options.store.listPendingRequests(100, now);
  let copied = 0;
  let failed = 0;
  for (const request of pending) {
    try {
      const source = await options.sourceClient.fetch(request);
      let decoded;
      try {
        decoded = await decodeImageEvidence(source.bytes, options.maxPixels);
      } catch {
        throw new RockdevSourceError("invalid", "source image cannot be decoded");
      }
      if (decoded.mimeType !== source.mimeType || decoded.width !== source.width ||
          decoded.height !== source.height || decoded.canonicalPixelSha256 !== source.canonicalPixelSha256 ||
          decoded.pixelDecoderSha256 !== source.pixelDecoderSha256) {
        throw new RockdevSourceError("conflict", "source decoding conflicts with provider evidence");
      }
      await options.store.copyPrepared(request, source, options.verifierId, now);
      copied += 1;
    } catch (error) {
      const latest = await options.store.readLatestAttempt(request);
      const attempt = (latest?.attempt ?? 0) + 1;
      const attemptedAt = now();
      const retryable = error instanceof RockdevSourceError ? error.code === "unavailable"
        : !(error instanceof CatalogStoreError);
      const errorCode = error instanceof RockdevSourceError ? `source_${error.code}`
        : error instanceof CatalogStoreError ? `store_${error.code}` : "copy_failed";
      await options.store.recordFailedAttempt(request, CatalogCopyAttemptSchema.parse({
        schemaVersion: "topomare.rockdb.media-copy-attempt.v1",
        requestId: request.requestId,
        requestSha256: catalogMediaCopyRequestSha256(request),
        attempt,
        attemptedAt: attemptedAt.toISOString(),
        status: retryable ? "retryable_failure" : "terminal_failure",
        retryAfter: retryable ? new Date(attemptedAt.getTime() + copyRetryDelayMs(attempt)).toISOString() : null,
        errorCode,
      }));
      failed += 1;
    }
  }
  return {
    schemaVersion: "topomare.rockdb.media-copy-result.v1" as const,
    examined: pending.length,
    copied,
    failed,
    status: failed === 0 ? "completed" as const : "completed_with_failures" as const,
  };
}
