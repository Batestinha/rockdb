import type {
  MediaCleanupClaim,
  MediaCleanupGatewayReceipt,
} from "@topomare/contracts";
import { describe, expect, it, vi } from "vitest";
import { MediaRetentionGatewayError } from "../src/gateway.js";
import { MediaRetentionWorker } from "../src/worker.js";

const claim: MediaCleanupClaim = {
  schemaVersion: 1,
  cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
  leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
  workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
  leaseExpiresAt: "2026-08-17T20:05:00.000Z",
  targetBindingSha256: "a".repeat(64),
  target: {
    kind: "PROTECTED_OBJECT",
    blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
    storageKey: `sha256/${"b".repeat(2)}/${"b".repeat(64)}`,
    sha256: "b".repeat(64),
    byteSize: 123,
    mimeType: "image/png",
    width: 4,
    height: 3,
    verifiedAt: "2026-08-17T19:00:00.000Z",
  },
};

const receipt: MediaCleanupGatewayReceipt = {
  schemaVersion: 1,
  cleanupRequestId: claim.cleanupRequestId,
  leaseToken: claim.leaseToken,
  workerInstanceId: claim.workerInstanceId,
  targetBindingSha256: claim.targetBindingSha256,
  targetKind: "PROTECTED_OBJECT",
  storageKey: claim.target.storageKey,
  sha256: claim.target.sha256,
  byteSize: claim.target.byteSize,
  outcome: "DELETED",
  preparedAt: "2026-08-17T20:00:01.000Z",
  completedAt: "2026-08-17T20:00:02.000Z",
};

function worker(database: {
  claim: ReturnType<typeof vi.fn>;
  complete: ReturnType<typeof vi.fn>;
  fail: ReturnType<typeof vi.fn>;
}, gateway: { purge: ReturnType<typeof vi.fn> }) {
  return new MediaRetentionWorker(database, gateway, {
    workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
    leaseSeconds: 300,
  });
}

describe("media retention worker", () => {
  it("does nothing when the reviewed database queue has no claim", async () => {
    const database = {
      claim: vi.fn().mockResolvedValue(undefined),
      complete: vi.fn(),
      fail: vi.fn(),
    };
    const gateway = { purge: vi.fn() };
    await expect(worker(database, gateway).runOnce()).resolves.toBe(false);
    expect(gateway.purge).not.toHaveBeenCalled();
  });

  it("records only an allowlisted failure code and lets the database own backoff", async () => {
    const database = {
      claim: vi.fn().mockResolvedValue(claim),
      complete: vi.fn(),
      fail: vi.fn().mockResolvedValue(undefined),
    };
    const gateway = {
      purge: vi.fn().mockRejectedValue(
        new MediaRetentionGatewayError("storage_integrity_failure"),
      ),
    };
    await expect(worker(database, gateway).runOnce()).resolves.toBe(true);
    expect(database.fail).toHaveBeenCalledWith(claim, "storage_integrity_failure");
    expect(database.complete).not.toHaveBeenCalled();
  });

  it("never marks a durable gateway deletion failed when database completion is unavailable", async () => {
    const database = {
      claim: vi.fn().mockResolvedValue(claim),
      complete: vi.fn().mockRejectedValue(new Error("database unavailable")),
      fail: vi.fn(),
    };
    const gateway = { purge: vi.fn().mockResolvedValue(receipt) };
    await expect(worker(database, gateway).runOnce()).rejects.toThrow(/database unavailable/u);
    expect(database.fail).not.toHaveBeenCalled();
  });
});
