import { describe, expect, it, vi } from "vitest";
import {
  DrawpileCommandAgentContractError,
  DrawpileCommandAgentRejectedError,
  DrawpileCommandAgentUnavailableError,
  HttpDrawpileCommandAgent,
  HttpProtectedMediaReadAuthorizer,
  ProtectedMediaReadAuthorizerUnavailableError,
} from "../src/rockdev/drawpile-command-agent.js";

const token = "test-service-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const drawingDocumentId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21";
const blobId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22";
const idempotencyKey = `drawpile-provision:${drawingDocumentId}`;
const payloadSha256 = "1".repeat(64);
const blobSha256 = "2".repeat(64);
const pixelSha256 = "3".repeat(64);
const contractSha256 = "4".repeat(64);
const descriptionSha256 = "5".repeat(64);
const readCapability = "A".repeat(43);

const bootstrapContract = {
  schemaVersion: 2 as const,
  drawingDocumentId,
  photoId,
  backgroundBlobId: blobId,
  backgroundBlobSha256: blobSha256,
  backgroundPixelSha256: pixelSha256,
  sessionAlias: "topo-0000000000000000001",
  adminDescription: "topomare-topo-v2 exact test contract",
  adminDescriptionSha256: descriptionSha256,
  resetThreshold: 0 as const,
  photoLayer: {
    role: "PHOTO" as const,
    position: "BOTTOM" as const,
    writePolicy: "OPERATOR_ONLY" as const,
    locked: true as const,
  },
  routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
  annotationPolicy: "REJECT_AT_EXPORT" as const,
  putImagePolicy: "OPERATOR_ONLY" as const,
};

const provisionRequest = {
  schemaVersion: 1 as const,
  commandTopic: "drawpile.document.provision" as const,
  idempotencyKey,
  payloadSha256,
  drawingDocumentId,
  bootstrapContract,
  bootstrapContractSha256: contractSha256,
  backgroundReadAuthorization: {
    photoId,
    objectKey: `sha256/${blobSha256.slice(0, 2)}/${blobSha256}`,
    sha256: blobSha256,
    url: `https://objects.topomare.test/v1/objects/${blobSha256}?photoId=${photoId}&expiresAt=2026-08-17T20%3A05%3A00.000Z&cap=${readCapability}`,
    expiresAt: "2026-08-17T20:05:00.000Z",
  },
};

const provisionResponse = {
  schemaVersion: 1 as const,
  status: "succeeded" as const,
  commandTopic: "drawpile.document.provision" as const,
  idempotencyKey,
  payloadSha256,
  drawingDocumentId,
  sessionAlias: bootstrapContract.sessionAlias,
  drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
  photoLayerId: 1,
  bootstrapContractSha256: contractSha256,
  backgroundBlobSha256: blobSha256,
  backgroundPixelSha256: pixelSha256,
  adminDescriptionSha256: descriptionSha256,
  resetThreshold: 0 as const,
  verification: {
    serverRelease: "2.3.0" as const,
    protocolVersion: "25.1" as const,
    sessionHosted: true as const,
    photoLayerName: "PHOTO" as const,
    photoLayerBottom: true as const,
    photoLayerLocked: true as const,
    photoLayerWritePolicy: "OPERATOR_ONLY" as const,
    routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
    automaticHistoryReset: false as const,
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Drawpile command-agent HTTP boundary", () => {
  it("checks the exact pinned companion contract and immutable command echoes", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          schemaVersion: 1,
          service: "topomare-drawpile-command-agent",
          drawpileRelease: "2.3.0",
          protocolVersion: "25.1",
          commands: ["drawpile.document.provision", "drawpile.route_layer.create"],
          commandMethod: "PUT",
          commandPathTemplate: "/v1/commands/{idempotencyKey}",
          idempotencyMode: "immutable-key-and-payload-sha256",
          authorizationPersistence: "ephemeral-not-command-identity",
          maximumBackgroundReadAuthorizationSeconds: 300,
          authenticationMode: "bearer-service-token",
          sessionCreationMode: "native-protocol-companion",
          automaticHistoryReset: false,
          photoLayerWritePolicy: "OPERATOR_ONLY",
          routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        }),
      )
      .mockResolvedValueOnce(jsonResponse(provisionResponse));
    const agent = new HttpDrawpileCommandAgent(
      "https://drawpile-agent.topomare.test",
      token,
      1_000,
      fetchMock,
    );

    await expect(agent.assertContract()).resolves.toBeUndefined();
    await expect(agent.provisionDocument(provisionRequest)).resolves.toEqual(
      provisionResponse,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe(
      `https://drawpile-agent.topomare.test/v1/commands/${encodeURIComponent(idempotencyKey)}`,
    );
    expect(init).toMatchObject({ method: "PUT", redirect: "error" });
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
    expect(new Headers(init?.headers).get("idempotency-key")).toBe(idempotencyKey);
    expect(JSON.parse(String(init?.body))).toEqual(provisionRequest);
  });

  it("rejects extra response fields, echo drift, and exact upstream rejections", async () => {
    const extraFieldAgent = new HttpDrawpileCommandAgent(
      "https://drawpile-agent.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ ...provisionResponse, legacySessionId: "forbidden" }),
      ),
    );
    await expect(extraFieldAgent.provisionDocument(provisionRequest)).rejects.toBeInstanceOf(
      DrawpileCommandAgentContractError,
    );

    const driftAgent = new HttpDrawpileCommandAgent(
      "https://drawpile-agent.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ ...provisionResponse, payloadSha256: "f".repeat(64) }),
      ),
    );
    await expect(driftAgent.provisionDocument(provisionRequest)).rejects.toBeInstanceOf(
      DrawpileCommandAgentContractError,
    );

    const rejectionAgent = new HttpDrawpileCommandAgent(
      "https://drawpile-agent.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            schemaVersion: 1,
            status: "rejected",
            commandTopic: provisionRequest.commandTopic,
            idempotencyKey,
            payloadSha256,
            code: "background_digest_mismatch",
          },
          409,
        ),
      ),
    );
    await expect(rejectionAgent.provisionDocument(provisionRequest)).rejects.toMatchObject<
      Partial<DrawpileCommandAgentRejectedError>
    >({ code: "background_digest_mismatch" });
  });

  it("bounds protected-media responses and validates their immutable echoes", async () => {
    const objectKey = `sha256/${blobSha256.slice(0, 2)}/${blobSha256}`;
    const authorizer = new HttpProtectedMediaReadAuthorizer(
      "https://media.topomare.test",
      "https://objects.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({
          schemaVersion: 1,
          photoId,
          objectKey,
          sha256: blobSha256,
          url: `https://objects.topomare.test/v1/objects/${blobSha256}?photoId=${photoId}&expiresAt=2026-08-17T20%3A05%3A00.000Z&cap=${readCapability}`,
          expiresAt: "2026-08-17T20:05:00.000Z",
        }),
      ),
    );
    await expect(authorizer.authorizeRead({ photoId, objectKey, sha256: blobSha256 }))
      .resolves.toMatchObject({ photoId, objectKey, sha256: blobSha256 });

    for (const invalidUrl of [
      `https://objects.topomare.test/v1/objects/${blobSha256}?photoId=${photoId}&expiresAt=2026-08-17T20%3A05%3A00.000Z&cap=${readCapability}&extra=1`,
      `https://objects.topomare.test/v1/objects/${"f".repeat(64)}?photoId=${photoId}&expiresAt=2026-08-17T20%3A05%3A00.000Z&cap=${readCapability}`,
      `https://objects.topomare.test/v1/objects/${blobSha256}?photoId=${drawingDocumentId}&expiresAt=2026-08-17T20%3A05%3A00.000Z&cap=${readCapability}`,
      `https://objects.topomare.test/v1/objects/${blobSha256}?photoId=${photoId}&expiresAt=2026-08-17T20%3A06%3A00.000Z&cap=${readCapability}`,
      `https://objects.topomare.test/read/${blobSha256}?photoId=${photoId}&expiresAt=2026-08-17T20%3A05%3A00.000Z&cap=${readCapability}`,
    ]) {
      const invalidAuthorizer = new HttpProtectedMediaReadAuthorizer(
        "https://media.topomare.test",
        "https://objects.topomare.test",
        token,
        1_000,
        vi.fn<typeof fetch>().mockResolvedValue(
          jsonResponse({
            schemaVersion: 1,
            photoId,
            objectKey,
            sha256: blobSha256,
            url: invalidUrl,
            expiresAt: "2026-08-17T20:05:00.000Z",
          }),
        ),
      );
      await expect(
        invalidAuthorizer.authorizeRead({ photoId, objectKey, sha256: blobSha256 }),
      ).rejects.toBeInstanceOf(ProtectedMediaReadAuthorizerUnavailableError);
    }

    const oversized = new HttpProtectedMediaReadAuthorizer(
      "https://media.topomare.test",
      "https://objects.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({ padding: "x".repeat(70_000) }),
      ),
    );
    await expect(
      oversized.authorizeRead({ photoId, objectKey, sha256: blobSha256 }),
    ).rejects.toBeInstanceOf(ProtectedMediaReadAuthorizerUnavailableError);
  });

  it("classifies a response stream transport failure as transient", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"schemaVersion":1,'));
        controller.error(new Error("socket reset after response headers"));
      },
    });
    const agent = new HttpDrawpileCommandAgent(
      "https://drawpile-agent.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(body, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    await expect(agent.provisionDocument(provisionRequest)).rejects.toBeInstanceOf(
      DrawpileCommandAgentUnavailableError,
    );
  });

  it("rejects a semantically impossible topic/code pair", async () => {
    const lineId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d23";
    const routeAgent = new HttpDrawpileCommandAgent(
      "https://drawpile-agent.topomare.test",
      token,
      1_000,
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            schemaVersion: 1,
            status: "rejected",
            commandTopic: "drawpile.route_layer.create",
            idempotencyKey: `drawpile-layer:${lineId}`,
            payloadSha256,
            code: "background_digest_mismatch",
          },
          409,
        ),
      ),
    );
    await expect(
      routeAgent.createRouteLayer({
        schemaVersion: 1,
        commandTopic: "drawpile.route_layer.create",
        idempotencyKey: `drawpile-layer:${lineId}`,
        payloadSha256,
        drawingDocumentId,
        drawpileSessionUlid: provisionResponse.drawpileSessionUlid,
        lineId,
        semanticLayerId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d24",
        stableCode: "R000001",
        label: "North Arete",
        layerName: "R000001 North Arete",
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      }),
    ).rejects.toBeInstanceOf(DrawpileCommandAgentContractError);
  });
});
