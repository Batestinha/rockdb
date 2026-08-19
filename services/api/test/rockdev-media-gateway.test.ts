import { describe, expect, it, vi } from "vitest";
import {
  HttpRockdevMediaGateway,
  RockdevMediaGatewayError,
} from "../src/rockdev/media-gateway.js";
import { RockdevMediaGatewayRejection } from "../src/rockdev/photo-service.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Rockdev protected-media HTTP gateway", () => {
  const controlOrigin = "http://media-gateway:59090";
  const publicOrigin = "https://rockdevphotos.topomare.de";
  const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
  const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
  const sha256 = "a".repeat(64);
  const stagedObjectKey = `staged/rockdev/${uploadId}`;

  it("uses one bearer-authenticated strict request and validates immutable echoes", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        schemaVersion: 1,
        uploadId,
        stagedObjectKey,
        uploadUrl: `${publicOrigin}/v1/uploads/${uploadId}/content?cap=test-capability`,
        uploadMethod: "PUT",
        requiredHeaders: { "x-content-sha256": sha256 },
        expiresAt: "2026-08-17T12:15:00.000Z",
      }),
    );
    const gateway = new HttpRockdevMediaGateway(
      controlOrigin,
      publicOrigin,
      "test-service-token",
      1_000,
      fetchMock,
    );
    await expect(
      gateway.authorizeUpload({
        uploadId,
        stagedObjectKey,
        expectedSha256: sha256,
        expectedByteSize: 100,
        expectedMimeType: "image/jpeg",
        expectedWidth: 10,
        expectedHeight: 10,
        expiresAt: "2026-08-17T12:15:00.000Z",
      }),
    ).resolves.toEqual({
      uploadUrl: `${publicOrigin}/v1/uploads/${uploadId}/content?cap=test-capability`,
      uploadMethod: "PUT",
      requiredHeaders: { "x-content-sha256": sha256 },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://media-gateway:59090/v1/upload-authorizations");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-service-token");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey,
      expectedSha256: sha256,
    });
  });

  it("accepts only exact finalized content-addressed and read echoes", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          uploadId,
          stagedObjectKey,
          objectKey: `sha256/aa/${sha256}`,
          sha256,
          byteSize: 100,
          mimeType: "image/jpeg",
          width: 10,
          height: 10,
          canonicalPixelSha256: "b".repeat(64),
          pixelDecoderSha256: "c".repeat(64),
          verifiedAt: "2026-08-17T12:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          photoId,
          objectKey: `sha256/aa/${sha256}`,
          sha256,
          url: `${publicOrigin}/v1/objects/${sha256}?photoId=${photoId}&cap=test-capability`,
          expiresAt: "2026-08-17T12:05:00.000Z",
        }),
      );
    const gateway = new HttpRockdevMediaGateway(
      controlOrigin,
      publicOrigin,
      "test-service-token",
      1_000,
      fetchMock,
    );
    await expect(gateway.finalizeUpload({ uploadId, stagedObjectKey })).resolves.toMatchObject({
      objectKey: `sha256/aa/${sha256}`,
      canonicalPixelSha256: "b".repeat(64),
    });
    await expect(
      gateway.authorizeRead({
        photoId,
        objectKey: `sha256/aa/${sha256}`,
        sha256,
      }),
    ).resolves.toEqual({
      url: `${publicOrigin}/v1/objects/${sha256}?photoId=${photoId}&cap=test-capability`,
      expiresAt: "2026-08-17T12:05:00.000Z",
    });
  });

  it("fails closed on extra fields, echo mismatch, plaintext, or upstream errors", async () => {
    expect(() => new HttpRockdevMediaGateway(
      "http://media.test.invalid:59090",
      publicOrigin,
      "token",
    )).toThrow(/dedicated service/u);
    expect(() => new HttpRockdevMediaGateway(
      `${controlOrigin}/path`,
      publicOrigin,
      "token",
    )).toThrow(/exact credential-free origin/u);
    expect(() => new HttpRockdevMediaGateway(
      controlOrigin,
      "https://media.test.invalid",
      "token",
    )).toThrow();
    const extraFieldGateway = new HttpRockdevMediaGateway(
      controlOrigin,
      publicOrigin,
      "token",
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({
          schemaVersion: 1,
          uploadId,
          stagedObjectKey,
          uploadUrl: `${publicOrigin}/upload`,
          uploadMethod: "PUT",
          requiredHeaders: {},
          expiresAt: "2026-08-17T12:15:00.000Z",
          legacySecret: "forbidden",
        }),
      ),
    );
    await expect(
      extraFieldGateway.authorizeUpload({
        uploadId,
        stagedObjectKey,
        expectedSha256: sha256,
        expectedByteSize: 100,
        expectedMimeType: "image/jpeg",
        expectedWidth: 10,
        expectedHeight: 10,
        expiresAt: "2026-08-17T12:15:00.000Z",
      }),
    ).rejects.toThrow();

    const rejectedGateway = new HttpRockdevMediaGateway(
      controlOrigin,
      publicOrigin,
      "token",
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: "denied" }, 403)),
    );
    await expect(
      rejectedGateway.finalizeUpload({ uploadId, stagedObjectKey }),
    ).rejects.toBeInstanceOf(RockdevMediaGatewayError);
  });

  it("rejects capability URLs from plaintext or any other HTTPS origin", async () => {
    for (const uploadUrl of [
      `http://rockdevphotos.topomare.de/v1/uploads/${uploadId}/content?cap=test`,
      `https://objects.test.invalid/v1/uploads/${uploadId}/content?cap=test`,
      "not-a-url",
    ]) {
      const gateway = new HttpRockdevMediaGateway(
        controlOrigin,
        publicOrigin,
        "token",
        1_000,
        vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
          schemaVersion: 1,
          uploadId,
          stagedObjectKey,
          uploadUrl,
          uploadMethod: "PUT",
          requiredHeaders: {},
          expiresAt: "2026-08-17T12:15:00.000Z",
        })),
      );
      await expect(gateway.authorizeUpload({
        uploadId,
        stagedObjectKey,
        expectedSha256: sha256,
        expectedByteSize: 100,
        expectedMimeType: "image/jpeg",
        expectedWidth: 10,
        expectedHeight: 10,
        expiresAt: "2026-08-17T12:15:00.000Z",
      })).rejects.toThrow();
    }
  });

  it("preserves only reviewed deterministic finalization rejections for domain handling", async () => {
    const expiredGateway = new HttpRockdevMediaGateway(
      controlOrigin,
      publicOrigin,
      "token",
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ error: "upload_not_finalizable" }, 409),
      ),
    );
    await expect(
      expiredGateway.finalizeUpload({ uploadId, stagedObjectKey }),
    ).rejects.toMatchObject<Partial<RockdevMediaGatewayRejection>>({
      gatewayCode: "upload_not_finalizable",
      statusCode: 409,
    });

    const unknownRejectionGateway = new HttpRockdevMediaGateway(
      controlOrigin,
      publicOrigin,
      "token",
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ error: "unreviewed_gateway_code" }, 409),
      ),
    );
    await expect(
      unknownRejectionGateway.finalizeUpload({ uploadId, stagedObjectKey }),
    ).rejects.toBeInstanceOf(RockdevMediaGatewayError);
  });
});
