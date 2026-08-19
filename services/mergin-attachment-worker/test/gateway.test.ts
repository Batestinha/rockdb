import { createHash } from "node:crypto";
import {
  canonicalJson,
  type MerginProtectedPromotionIntentV1,
  type MerginProtectedPromotionReceiptV1,
  type SourceImageReceiptV1,
} from "@topomare/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  buildMerginSourceImageRequest,
  MerginSourceImageGatewayClient,
  type MerginAttachmentDerivedEvidence,
  type MerginAttachmentImportClaim,
  type MerginHistoricalAttachment,
} from "../src/index.js";

const bytes = Buffer.from("gateway-test-bytes");
const evidence: MerginAttachmentDerivedEvidence = {
  schemaVersion: 1,
  versionCreatedAt: "2026-08-19T10:00:00.000Z",
  manifestFileChangeKind: "UPDATED",
  previousManifestFileSha1: "0".repeat(40),
  manifestFileSha1: createHash("sha1").update(bytes).digest("hex"),
  manifestFileByteSize: bytes.length,
  observedSha256: createHash("sha256").update(bytes).digest("hex"),
  observedByteSize: bytes.length,
  mimeType: "image/png",
  width: 2,
  height: 2,
  canonicalPixelSha256: "8".repeat(64),
  pixelDecoderSha256: "9".repeat(64),
};
const claim = {
  schemaVersion: 1,
  importId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
  requestId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
  photoSubmissionId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d32",
  sourceIntakeBatchId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d33",
  sourceAcceptedEventId: 51,
  sourceFeatureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d34",
  sourceBoulderId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d37",
  sourceBoulderFeatureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d38",
  uploaderUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d35",
  workerInstanceId: "attachment.test-1",
  leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d36",
  leaseExpiresAt: "2026-08-19T10:05:00.000Z",
  attempt: 1,
  capturedAt: "2026-08-19T10:00:00.000Z",
  source: {
    providerNamespace: "topomare-ce",
    localProjectId: "project-1",
    upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30",
    projectPath: "field/rockdev",
    projectVersion: 4,
    versionManifestSha256: "7".repeat(64),
    merginAuthor: "field-scout",
    relativePath: "photos/gateway.png",
  },
  hints: { sha256: null, byteSize: null, mimeType: null, width: null, height: null },
  stagedRequest: null,
  sourceReceipt: null,
  promotionIntent: null,
  protectedReceipt: null,
  promotionRejection: null,
} satisfies MerginAttachmentImportClaim;
const historical = {
  schemaVersion: 1,
  providerNamespace: claim.source.providerNamespace,
  upstreamProjectId: claim.source.upstreamProjectId,
  projectPath: claim.source.projectPath,
  projectVersion: claim.source.projectVersion,
  versionManifestSha256: claim.source.versionManifestSha256,
  merginAuthor: claim.source.merginAuthor,
  versionCreatedAt: evidence.versionCreatedAt,
  relativePath: claim.source.relativePath,
  manifestFileChangeKind: evidence.manifestFileChangeKind,
  previousManifestFileSha1: evidence.previousManifestFileSha1,
  manifestFileSha1: evidence.manifestFileSha1,
  manifestFileByteSize: bytes.length,
  bytes: new Uint8Array(bytes),
} satisfies MerginHistoricalAttachment;
const request = buildMerginSourceImageRequest(claim, historical, evidence);
const sourceToken = "mergin-import-token-cccccccccccccccccccccccccccccccc";
const promotionToken = "mergin-promotion-token-dddddddddddddddddddddddddddd";

function receipt(width = evidence.width): SourceImageReceiptV1 {
  const body = {
    schemaVersion: 1 as const,
    authority: "MERGIN_IMPORT" as const,
    requestId: request.requestId,
    requestSha256: createHash("sha256").update(canonicalJson(request)).digest("hex"),
    sourceBindingSha256: createHash("sha256")
      .update(canonicalJson(request.sourceBinding))
      .digest("hex"),
    object: {
      schemaVersion: 1 as const,
      objectKey: `sha256/${evidence.observedSha256.slice(0, 2)}/${evidence.observedSha256}`,
      sha256: evidence.observedSha256,
      byteSize: evidence.observedByteSize,
      mimeType: evidence.mimeType,
      width,
      height: evidence.height,
      canonicalPixelSha256: evidence.canonicalPixelSha256,
      pixelDecoderSha256: evidence.pixelDecoderSha256,
      verifiedAt: "2026-08-19T10:00:01.000Z",
    },
  };
  return {
    ...body,
    receiptSha256: createHash("sha256").update(canonicalJson(body)).digest("hex"),
  };
}

function promotionIntent(sourceReceipt: SourceImageReceiptV1): MerginProtectedPromotionIntentV1 {
  return {
    schemaVersion: 1,
    authority: "MERGIN_PROTECTED_PROMOTION",
    requestId: request.requestId,
    sourceRequestSha256: sourceReceipt.requestSha256,
    sourceBindingSha256: sourceReceipt.sourceBindingSha256,
    sourceReceiptSha256: sourceReceipt.receiptSha256,
    sourceObjectSha256: sourceReceipt.object.sha256,
    sourceObjectByteSize: sourceReceipt.object.byteSize,
  };
}

function protectedReceipt(
  intent: MerginProtectedPromotionIntentV1,
  sourceReceipt: SourceImageReceiptV1,
): MerginProtectedPromotionReceiptV1 {
  const body = {
    schemaVersion: 1 as const,
    authority: "MERGIN_PROTECTED_PROMOTION" as const,
    outcome: "PROMOTED" as const,
    requestId: intent.requestId,
    promotionIntentSha256: createHash("sha256").update(canonicalJson(intent)).digest("hex"),
    sourceRequestSha256: intent.sourceRequestSha256,
    sourceBindingSha256: intent.sourceBindingSha256,
    sourceReceiptSha256: intent.sourceReceiptSha256,
    object: { ...sourceReceipt.object, verifiedAt: "2026-08-19T09:59:59.000Z" },
  };
  return {
    ...body,
    receiptSha256: createHash("sha256").update(canonicalJson(body)).digest("hex"),
  };
}

describe("MERGIN_IMPORT source-image gateway client", () => {
  it("sends raw bytes under the exact canonical request and verifies the stable receipt", async () => {
    expect(request.sourceBinding).toMatchObject({
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: "0".repeat(40),
      manifestFileSha1: evidence.manifestFileSha1,
    });
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bearer ${sourceToken}`,
      );
      expect(new Headers(init?.headers).get("x-topomare-source-request")).toBe(
        Buffer.from(canonicalJson(request)).toString("base64url"),
      );
      expect(Buffer.from(init?.body as Uint8Array)).toEqual(bytes);
      return new Response(JSON.stringify(receipt()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const client = new MerginSourceImageGatewayClient(
      "http://127.0.0.1:5001",
      sourceToken,
      promotionToken,
      1_000,
      fetchMock,
    );
    await expect(client.publish(request, bytes, evidence)).resolves.toEqual({
      request,
      receipt: receipt(),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects a self-consistent receipt that changes a derived image fact", async () => {
    const client = new MerginSourceImageGatewayClient(
      "http://127.0.0.1:5001",
      sourceToken,
      promotionToken,
      1_000,
      async () => new Response(JSON.stringify(receipt(3)), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(client.publish(request, bytes, evidence)).rejects.toMatchObject({
      failureCode: "gateway_response_invalid",
    });
  });

  it("rejects a gateway receipt body before reading beyond its byte boundary", async () => {
    const client = new MerginSourceImageGatewayClient(
      "http://127.0.0.1:5001",
      sourceToken,
      promotionToken,
      1_000,
      async () => new Response("x".repeat(65_537), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(client.publish(request, bytes, evidence)).rejects.toMatchObject({
      failureCode: "gateway_response_invalid",
    });
  });

  it("reconciles a committed source receipt without sending bytes", async () => {
    const expectedReceipt = receipt();
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify(expectedReceipt), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    const client = new MerginSourceImageGatewayClient(
      "http://127.0.0.1:5001",
      sourceToken,
      promotionToken,
      1_000,
      fetchMock,
    );
    await expect(client.reconcileSourceReceipt(request)).resolves.toEqual(expectedReceipt);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url).endsWith(`/${request.requestId}/reconcile`)).toBe(true);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${sourceToken}`);
  });

  it("uses only the distinct promotion token and accepts stable primary evidence", async () => {
    const sourceReceipt = receipt();
    const intent = promotionIntent(sourceReceipt);
    const outcome = protectedReceipt(intent, sourceReceipt);
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify(outcome), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    const client = new MerginSourceImageGatewayClient(
      "http://127.0.0.1:5001",
      sourceToken,
      promotionToken,
      1_000,
      fetchMock,
    );
    await expect(client.promote(intent, sourceReceipt)).resolves.toEqual(outcome);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url).endsWith(`/${request.requestId}/promote`)).toBe(true);
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${promotionToken}`,
    );
    expect(new Headers(init?.headers).get("authorization")).not.toBe(
      `Bearer ${sourceToken}`,
    );
  });
});
