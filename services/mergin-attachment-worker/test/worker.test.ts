import { createHash } from "node:crypto";
import type { SourceImageReceiptV1 } from "@topomare/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  MerginAttachmentWorker,
  type MerginAttachmentImportClaim,
} from "../src/index.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);
const sha256 = createHash("sha256").update(png).digest("hex");
const sha1 = createHash("sha1").update(png).digest("hex");

const claim: MerginAttachmentImportClaim = {
  schemaVersion: 1,
  importId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21",
  requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21",
  photoSubmissionId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22",
  sourceIntakeBatchId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d23",
  sourceAcceptedEventId: 42,
  sourceFeatureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d24",
  sourceBoulderId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d27",
  sourceBoulderFeatureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d28",
  uploaderUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d25",
  workerInstanceId: "attachment.test-1",
  leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d26",
  leaseExpiresAt: "2026-08-19T12:05:00.000Z",
  attempt: 1,
  capturedAt: "2026-08-19T10:00:00.000Z",
  source: {
    providerNamespace: "topomare-ce",
    localProjectId: "project-1",
    upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
    projectPath: "field/rockdev",
    projectVersion: 4,
    versionManifestSha256: "1".repeat(64),
    merginAuthor: "field-scout",
    relativePath: "photos/site/photo.png",
  },
  hints: { sha256: null, byteSize: null, mimeType: null, width: null, height: null },
  stagedRequest: null,
};

const historical = {
  schemaVersion: 1 as const,
  providerNamespace: claim.source.providerNamespace,
  upstreamProjectId: claim.source.upstreamProjectId,
  projectPath: claim.source.projectPath,
  projectVersion: claim.source.projectVersion,
  versionManifestSha256: claim.source.versionManifestSha256,
  merginAuthor: claim.source.merginAuthor,
  versionCreatedAt: "2026-08-19T10:00:00.000Z",
  relativePath: claim.source.relativePath,
  manifestFileSha1: sha1,
  manifestFileByteSize: png.length,
  bytes: new Uint8Array(png),
};

const receipt: SourceImageReceiptV1 = {
  schemaVersion: 1,
  authority: "MERGIN_IMPORT",
  requestId: claim.requestId,
  requestSha256: "2".repeat(64),
  sourceBindingSha256: "3".repeat(64),
  object: {
    schemaVersion: 1,
    objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
    sha256,
    byteSize: png.length,
    mimeType: "image/png",
    width: 2,
    height: 2,
    canonicalPixelSha256:
      "cbf6bf51fff5d3809d7df963af5c55f605980451d9114cfb83761b88cf6d1ec4",
    pixelDecoderSha256:
      "b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264",
    verifiedAt: "2026-08-19T10:00:01.000Z",
  },
  receiptSha256: "4".repeat(64),
};

function harness(input?: {
  claimed?: MerginAttachmentImportClaim;
  read?: () => Promise<unknown>;
  bind?: () => Promise<void>;
}) {
  const order: string[] = [];
  const database = {
    claim: vi.fn(async () => input?.claimed ?? claim),
    stage: vi.fn(async () => { order.push("stage"); return true; }),
    fail: vi.fn(async () => { order.push("fail"); }),
    quarantine: vi.fn(async () => { order.push("quarantine"); }),
    bindReceipt: vi.fn(async () => {
      order.push("bind-receipt");
      await input?.bind?.();
      return true;
    }),
    complete: vi.fn(async () => { order.push("complete"); }),
  };
  const transport = {
    readHistoricalAttachment: vi.fn(input?.read ?? (async () => historical)),
  };
  const gateway = {
    publish: vi.fn(async () => {
      order.push("publish");
      return { request: {} as never, receipt };
    }),
  };
  return {
    order,
    database,
    transport,
    gateway,
    worker: new MerginAttachmentWorker(database, transport, gateway, {
      workerInstanceId: "attachment.test-1",
      leaseSeconds: 300,
      maximumPixels: 100,
    }),
  };
}

describe("Mergin historical attachment worker", () => {
  it("derives evidence, stages before publish, binds the receipt, then completes", async () => {
    const subject = harness();
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.order).toEqual(["stage", "publish", "bind-receipt", "complete"]);
    expect(subject.database.stage).toHaveBeenCalledWith(
      claim,
      expect.objectContaining({
        observedSha256: sha256,
        observedByteSize: png.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
      }),
      expect.objectContaining({
        authority: "MERGIN_IMPORT",
        requestId: claim.requestId,
        expectedSha256: sha256,
      }),
    );
    expect(subject.database.bindReceipt).toHaveBeenCalledWith(claim, receipt);
  });

  it("treats nullable declarations as hints and quarantines only a present mismatch", async () => {
    const mismatched: MerginAttachmentImportClaim = {
      ...claim,
      hints: { ...claim.hints, width: 3 },
    };
    const subject = harness({ claimed: mismatched });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.database.quarantine).toHaveBeenCalledWith(
      mismatched,
      "declared_hint_mismatch",
      expect.objectContaining({ mismatchedFields: ["width"] }),
    );
    expect(subject.database.stage).not.toHaveBeenCalled();
    expect(subject.gateway.publish).not.toHaveBeenCalled();
  });

  it("maps a transient upstream timeout to a leased retry without leaking details", async () => {
    const error = Object.assign(new Error("secret response body"), {
      code: "upstream_timeout",
    });
    const subject = harness({ read: async () => { throw error; } });
    await expect(subject.worker.runOnce()).resolves.toBe(true);
    expect(subject.database.fail).toHaveBeenCalledWith(claim, "upstream_timeout");
    expect(subject.database.quarantine).not.toHaveBeenCalled();
  });

  it("does not convert a post-publish database outage into a retry result", async () => {
    const subject = harness({ bind: async () => { throw new Error("database unavailable"); } });
    await expect(subject.worker.runOnce()).rejects.toThrow("database unavailable");
    expect(subject.order).toEqual(["stage", "publish", "bind-receipt"]);
    expect(subject.database.fail).not.toHaveBeenCalled();
    expect(subject.database.complete).not.toHaveBeenCalled();
  });

  it("returns false when no durable claim is available", async () => {
    const subject = harness();
    subject.database.claim.mockResolvedValueOnce(undefined);
    await expect(subject.worker.runOnce()).resolves.toBe(false);
    expect(subject.transport.readHistoricalAttachment).not.toHaveBeenCalled();
  });
});
