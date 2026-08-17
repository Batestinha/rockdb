import type { MediaCleanupClaim, MediaCleanupGatewayReceipt } from "@topomare/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  MediaRetentionGatewayClient,
  MediaRetentionGatewayError,
} from "../src/gateway.js";

const claim: MediaCleanupClaim = {
  schemaVersion: 1,
  cleanupRequestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
  leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
  workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
  leaseExpiresAt: "2026-08-17T20:05:00.000Z",
  targetBindingSha256: "a".repeat(64),
  target: {
    kind: "PROTECTED_OBJECT",
    blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
    storageKey: `sha256/${"b".repeat(2)}/${"b".repeat(64)}`,
    sha256: "b".repeat(64),
    byteSize: 123,
    mimeType: "image/png",
    width: 4,
    height: 3,
    verifiedAt: "2026-08-17T19:00:00.000Z",
  },
};

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("media retention gateway client", () => {
  it("sends the exact lease and worker binding while accepting an exact older replay receipt", async () => {
    const replayReceipt: MediaCleanupGatewayReceipt = {
      schemaVersion: 1,
      cleanupRequestId: claim.cleanupRequestId,
      leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30",
      workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
      targetBindingSha256: claim.targetBindingSha256,
      targetKind: claim.target.kind,
      storageKey: claim.target.storageKey,
      sha256: claim.target.sha256,
      byteSize: claim.target.byteSize,
      outcome: "DELETED",
      preparedAt: "2026-08-17T20:00:01.000Z",
      completedAt: "2026-08-17T20:00:02.000Z",
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(replayReceipt));
    const client = new MediaRetentionGatewayClient(
      "https://media-internal.test.invalid",
      "R".repeat(48),
      10_000,
      fetchMock,
    );

    await expect(client.purge(claim)).resolves.toEqual(replayReceipt);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://media-internal.test.invalid/v1/media-cleanup/${claim.cleanupRequestId}/purge`,
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${"R".repeat(48)}`);
    expect(JSON.parse(String(init?.body))).toEqual({
      schemaVersion: 1,
      cleanupRequestId: claim.cleanupRequestId,
      leaseToken: claim.leaseToken,
      workerInstanceId: claim.workerInstanceId,
      leaseExpiresAt: claim.leaseExpiresAt,
      targetBindingSha256: claim.targetBindingSha256,
      target: claim.target,
    });
  });

  it("fails closed on a receipt with an unreviewed target echo", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      schemaVersion: 1,
      cleanupRequestId: claim.cleanupRequestId,
      leaseToken: claim.leaseToken,
      workerInstanceId: claim.workerInstanceId,
      targetBindingSha256: claim.targetBindingSha256,
      targetKind: claim.target.kind,
      storageKey: claim.target.storageKey,
      sha256: "c".repeat(64),
      byteSize: claim.target.byteSize,
      outcome: "DELETED",
      preparedAt: "2026-08-17T20:00:01.000Z",
      completedAt: "2026-08-17T20:00:02.000Z",
    }));
    const client = new MediaRetentionGatewayClient(
      "https://media-internal.test.invalid",
      "R".repeat(48),
      10_000,
      fetchMock,
    );
    await expect(client.purge(claim)).rejects.toMatchObject<Partial<MediaRetentionGatewayError>>({
      failureCode: "gateway_response_invalid",
    });
  });
});
