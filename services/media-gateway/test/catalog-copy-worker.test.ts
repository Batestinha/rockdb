import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { copyRetryDelayMs } from "../src/catalog-copy-attempt.js";
import { runCatalogCopyBatch } from "../src/catalog-copy-worker.js";
import { RockdevSourceError } from "../src/rockdev-source-client.js";
import { catalogCopyFixture } from "./fixtures/catalog-copy.js";

describe("queued catalog copy batch", () => {
  it("defers a transient failure and still decodes and copies the next request", async () => {
    const { request, source } = await catalogCopyFixture();
    const next = { ...request, requestId: randomUUID() };
    const store = {
      listPendingRequests: vi.fn().mockResolvedValue([request, next]),
      readLatestAttempt: vi.fn().mockResolvedValue(undefined),
      recordFailedAttempt: vi.fn().mockResolvedValue(undefined),
      copyPrepared: vi.fn().mockResolvedValue({}),
    };
    const sourceClient = { fetch: vi.fn()
      .mockRejectedValueOnce(new RockdevSourceError("unavailable", "temporary failure"))
      .mockResolvedValueOnce(source) };
    const result = await runCatalogCopyBatch({ store, sourceClient, verifierId: "test",
      maxPixels: 100, now: () => new Date("2026-09-08T12:00:00.000Z") });
    expect(result).toMatchObject({ examined: 2, copied: 1, failed: 1, status: "completed_with_failures" });
    expect(store.copyPrepared).toHaveBeenCalledExactlyOnceWith(next, source, "test", expect.any(Function));
    expect(store.recordFailedAttempt).toHaveBeenCalledWith(request, expect.objectContaining({
      attempt: 1, status: "retryable_failure", retryAfter: "2026-09-08T12:00:30.000Z",
      errorCode: "source_unavailable",
    }));
  });

  it("retains a terminal decode conflict before writing any catalog object", async () => {
    const { request, source } = await catalogCopyFixture();
    const store = {
      listPendingRequests: vi.fn().mockResolvedValue([request]),
      readLatestAttempt: vi.fn().mockResolvedValue({ attempt: 3 }),
      recordFailedAttempt: vi.fn().mockResolvedValue(undefined),
      copyPrepared: vi.fn().mockResolvedValue({}),
    };
    await runCatalogCopyBatch({ store, sourceClient: { fetch: vi.fn().mockResolvedValue({ ...source, width: 99 }) },
      verifierId: "test", maxPixels: 100 });
    expect(store.copyPrepared).not.toHaveBeenCalled();
    expect(store.recordFailedAttempt).toHaveBeenCalledWith(request, expect.objectContaining({
      attempt: 4, status: "terminal_failure", retryAfter: null, errorCode: "source_conflict",
    }));
    expect(copyRetryDelayMs(1)).toBe(30_000);
    expect(copyRetryDelayMs(2)).toBe(60_000);
    expect(copyRetryDelayMs(20)).toBe(3_600_000);
  });
});
