import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  type PlatformAuthorizationRequestV1,
  type PlatformAuthorizationResponseV1,
  type RockdevCatalogEvidenceRequestV1,
  type RockdevCatalogEvidenceResponseV1,
} from "@topomare/rockdb-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  HttpPlatformAuthorizationProvider,
  PlatformAuthorizationError,
} from "../src/platform-authorization-provider.js";
import {
  HttpRockdevEvidenceProvider,
  RockdevEvidenceProviderError,
} from "../src/rockdev-evidence-provider.js";

const TOKEN = "provider-token-that-is-at-least-thirty-two-bytes";
const PLATFORM_ACCESS_TOKEN = `${"a".repeat(64)}.${"b".repeat(64)}.${"c".repeat(64)}`;
const NOW = new Date("2026-08-20T12:00:00.000Z");

function platformTokenProvider() {
  return { getToken: vi.fn(async () => PLATFORM_ACCESS_TOKEN) };
}

describe("Platform authorization provider boundary", () => {
  it("accepts only fresh request-bound decisions and projects opaque actor evidence", async () => {
    const actorId = randomUUID();
    const fetchImplementation = vi.fn<typeof fetch>(async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as PlatformAuthorizationRequestV1;
      const responseBody = {
        schemaVersion: 1 as const,
        contract: "topomare.platform.request-authorization.v1" as const,
        requestId: request.requestId,
        allowed: true as const,
        actor: {
          topomareUserId: actorId,
          displayName: "Catalog Curator",
          credentialKind: "BEARER" as const,
        },
        catalogVisibilities: ["PUBLIC", "PRIVATE"] as const,
        scope: {
          resourceType: "catalog.proposal" as const,
          allowAll: false,
          allowedResourceIds: [randomUUID()],
          deniedResourceIds: [],
        },
        evidence: {
          decisionId: randomUUID(),
          issuedAt: "2026-08-20T11:59:00.000Z",
          expiresAt: "2026-08-20T12:04:00.000Z",
        },
      };
      const response: PlatformAuthorizationResponseV1 = {
        ...responseBody,
        evidence: {
          ...responseBody.evidence,
          decisionSha256: sha256(canonicalJson({ request, response: responseBody })),
        },
      };
      return jsonResponse(response);
    });
    const provider = new HttpPlatformAuthorizationProvider(
      "http://platform-provider:3100",
      platformTokenProvider(),
      1_000,
      300_000,
      fetchImplementation,
      () => NOW,
    );
    const authorization = await provider.authorize({
      credential: { kind: "BEARER", authorization: "Bearer external-user-token" },
      method: "GET",
      path: "/v1/catalog/review/proposals",
      permissionKey: "catalog.review",
      requestResourceScope: true,
    });
    expect(authorization.actor).toMatchObject({ topomareUserId: actorId });
    expect(authorization.catalogVisibilities).toEqual(["PRIVATE", "PUBLIC"]);
    expect(authorization.scope?.allowedResourceIds).toHaveLength(1);
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it("fails closed for an unbound decision", async () => {
    const provider = new HttpPlatformAuthorizationProvider(
      "http://platform-provider:3100",
      platformTokenProvider(),
      1_000,
      300_000,
      async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as PlatformAuthorizationRequestV1;
        return jsonResponse({
          schemaVersion: 1,
          contract: "topomare.platform.request-authorization.v1",
          requestId: request.requestId,
          allowed: false,
          reason: "DEFAULT_DENY",
          evidence: {
            decisionId: randomUUID(),
            issuedAt: "2026-08-20T11:59:00.000Z",
            expiresAt: "2026-08-20T12:04:00.000Z",
            decisionSha256: "f".repeat(64),
          },
        });
      },
      () => NOW,
    );
    await expect(
      provider.authorize({
        credential: { kind: "BEARER", authorization: "Bearer external-user-token" },
        method: "POST",
        path: "/v1/catalog/proposals",
        permissionKey: "catalog.propose",
      }),
    ).rejects.toMatchObject<Partial<PlatformAuthorizationError>>({ code: "provider_invalid" });
  });

  it("rejects an allowed actor whose credential kind is not request-bound", async () => {
    const provider = new HttpPlatformAuthorizationProvider(
      "http://platform-provider:3100",
      platformTokenProvider(),
      1_000,
      300_000,
      async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as PlatformAuthorizationRequestV1;
        const body = {
          schemaVersion: 1 as const,
          contract: "topomare.platform.request-authorization.v1" as const,
          requestId: request.requestId,
          allowed: true as const,
          actor: {
            topomareUserId: randomUUID(),
            displayName: "Catalog Curator",
            credentialKind: "BEARER" as const,
          },
          catalogVisibilities: ["PUBLIC"] as const,
          evidence: {
            decisionId: randomUUID(),
            issuedAt: "2026-08-20T11:59:00.000Z",
            expiresAt: "2026-08-20T12:04:00.000Z",
          },
        };
        return jsonResponse({
          ...body,
          evidence: {
            ...body.evidence,
            decisionSha256: sha256(canonicalJson({ request, response: body })),
          },
        });
      },
      () => NOW,
    );
    await expect(provider.authorize({
      credential: {
        kind: "BROWSER_SESSION",
        cookie: "topomare_session=opaque",
        host: "catalog.example.invalid",
      },
      method: "GET",
      path: "/v1/catalog/search",
      permissionKey: "catalog.read",
    })).rejects.toMatchObject<Partial<PlatformAuthorizationError>>({ code: "provider_invalid" });
  });
});

describe("Rockdev catalog evidence provider boundary", () => {
  it("accepts fresh evidence bound to proposal payload and import request", async () => {
    const proposalId = randomUUID();
    const payloadSha256 = "1".repeat(64);
    const importRequest = {
      schemaVersion: 1 as const,
      idempotencyKey: "provider-test",
      topos: [
        {
          localRef: "topo-1",
          photoRightsStatement: "permission retained",
          exportRightsStatement: "permission retained",
        },
      ],
    };
    const fetchImplementation = vi.fn<typeof fetch>(async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as RockdevCatalogEvidenceRequestV1;
      const body = rockdevEvidenceBody(request);
      const response: RockdevCatalogEvidenceResponseV1 = {
        ...body,
        evidenceSha256: sha256(canonicalJson(body)),
      };
      return jsonResponse(response);
    });
    const provider = new HttpRockdevEvidenceProvider(
      "http://rockdev-provider:3300",
      TOKEN,
      1_000,
      300_000,
      fetchImplementation,
      () => NOW,
    );
    await expect(
      provider.load({ proposalId, proposalPayloadSha256: payloadSha256, importRequest }),
    ).resolves.toMatchObject({ proposalId, proposalPayloadSha256: payloadSha256 });
  });

  it("rejects tampered evidence digests", async () => {
    const provider = new HttpRockdevEvidenceProvider(
      "http://rockdev-provider:3300",
      TOKEN,
      1_000,
      300_000,
      async (_url, init) => {
        const request = JSON.parse(String(init?.body)) as RockdevCatalogEvidenceRequestV1;
        return jsonResponse({ ...rockdevEvidenceBody(request), evidenceSha256: "f".repeat(64) });
      },
      () => NOW,
    );
    await expect(
      provider.load({
        proposalId: randomUUID(),
        proposalPayloadSha256: "1".repeat(64),
        importRequest: {
          schemaVersion: 1,
          idempotencyKey: "tampered",
          topos: [{
            localRef: "topo-1",
            photoRightsStatement: "permission retained",
            exportRightsStatement: "permission retained",
          }],
        },
      }),
    ).rejects.toMatchObject<Partial<RockdevEvidenceProviderError>>({ code: "invalid" });
  });
});

function rockdevEvidenceBody(request: RockdevCatalogEvidenceRequestV1) {
  const photoDigest = "2".repeat(64);
  const exportDigest = "3".repeat(64);
  return {
    schemaVersion: 1 as const,
    contract: "topomare.rockdev.catalog-evidence.v1" as const,
    requestId: request.requestId,
    proposalId: request.proposalId,
    proposalPayloadSha256: request.proposalPayloadSha256,
    generatedAt: "2026-08-20T11:59:00.000Z",
    expiresAt: "2026-08-20T12:04:00.000Z",
    topos: [{
      localRef: "topo-1",
      sourceSnapshotId: randomUUID(),
      photoSource: {
        kind: "ROCKDEV_PHOTO" as const,
        protectedPhotoId: randomUUID(),
        blobId: randomUUID(),
        sourceLocator: { kind: "DIRECT_PROTECTED_UPLOAD" as const, uploadId: randomUUID() },
        objectKey: `protected/sha256/${photoDigest.slice(0, 2)}/${photoDigest}`,
        sha256: photoDigest,
        byteSize: 1024,
        mimeType: "image/png" as const,
        width: 20,
        height: 10,
        canonicalPixelSha256: "4".repeat(64),
        pixelDecoderSha256: "5".repeat(64),
      },
      exportSource: {
        kind: "DRAWPILE_TOPO_PNG" as const,
        drawingDocumentId: randomUUID(),
        drawingExportBundleId: randomUUID(),
        exportArtifactId: randomUUID(),
        objectKey: `sha256/${exportDigest.slice(0, 2)}/${exportDigest}`,
        sha256: exportDigest,
        byteSize: 2048,
        mimeType: "image/png" as const,
        exportBundleSha256: "6".repeat(64),
        exportManifestSha256: "7".repeat(64),
        lineMappingSha256: "8".repeat(64),
      },
      lines: [{
        rockdevLineId: randomUUID(),
        semanticLayerId: "line-1",
        drawpileLayerId: 1,
        problem: { kind: "SOURCE" as const, localRef: "problem-1" },
        label: "Problem 1",
        sortOrder: 0,
      }],
      lineMappingSha256: "8".repeat(64),
    }],
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
