import { createHash } from "node:crypto";
import {
  DrawpileDocumentProvisionAgentRequestSchema,
  DrawpileLayerIdSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileSessionUlidSchema,
  drawpileRouteLayerName,
} from "@topomare/contracts";
import { decodeCanonicalImage } from "@topomare/pixel-decoder";
import { postgresJsonbText, sha256Hex, verifyCommandIdentity } from "./identity.js";
import {
  NativeProbeEnvelopeSchema,
  NativeProvisionEnvelopeSchema,
  NativeRouteLayerEnvelopeSchema,
  buildNativeProbeEnvelope,
  buildNativeProvisionEnvelope,
  buildNativeRouteLayerEnvelope,
} from "./native-contract.js";

export const NATIVE_KNOWN_ANSWER_OPAQUE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);

export const NATIVE_KNOWN_ANSWER_EXAMPLE_SESSION_ULID =
  "01j5a7b8c9d0e1f2g3h4jkmnpq";

const drawingDocumentId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21";
const backgroundBlobId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22";
const lineId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d23";
const semanticLayerId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d24";

export interface NativeContractKnownAnswerOptions {
  drawpileSessionUlid?: string;
  photoLayerId?: number;
  routeLayerId?: number;
}

export interface NativeContractKnownAnswer {
  schemaVersion: 1;
  contract: "topomare-drawpile-native-private-envelope-v1";
  centralIdentity: {
    adminDescription: string;
    adminDescriptionSha256: string;
    backgroundBlobSha256: string;
    backgroundPixelSha256: string;
    bootstrapContractJsonbText: string;
    bootstrapContractSha256: string;
    provisionOutboxJsonbText: string;
    provisionPayloadSha256: string;
    routeOutboxJsonbText: string;
    routePayloadSha256: string;
  };
  probe: {
    argv: ["probe"];
    fd3Utf8: string;
    fd3Sha256: string;
    exampleNativeSuccessUtf8: string;
  };
  provision: {
    argv: ["provision"];
    fd3Utf8: string;
    fd3Sha256: string;
    fd6Base64: string;
    fd6ByteLength: number;
    fd6Sha256: string;
    exampleNativeSuccessUtf8: string;
  };
  routeLayer: {
    argv: ["route-layer"];
    fd3Utf8: string;
    fd3Sha256: string;
    exampleNativeSuccessUtf8: string;
  };
}

export async function createNativeContractKnownAnswer(
  options: NativeContractKnownAnswerOptions = {},
): Promise<NativeContractKnownAnswer> {
  const drawpileSessionUlid = DrawpileSessionUlidSchema.parse(
    options.drawpileSessionUlid ?? NATIVE_KNOWN_ANSWER_EXAMPLE_SESSION_ULID,
  );
  const photoLayerId = DrawpileLayerIdSchema.parse(options.photoLayerId ?? 1);
  const routeLayerId = DrawpileLayerIdSchema.parse(options.routeLayerId ?? 2);
  const decoded = await decodeCanonicalImage(Buffer.from(NATIVE_KNOWN_ANSWER_OPAQUE_PNG), 100);
  const backgroundBlobSha256 = createHash("sha256")
    .update(NATIVE_KNOWN_ANSWER_OPAQUE_PNG)
    .digest("hex");
  const adminDescription =
    `topomare-topo-v2 document=${drawingDocumentId} photo=${photoId} ` +
    `backgroundPixelSha256=${decoded.canonicalPixelSha256} resetThreshold=0 lockedBackground=true`;
  const bootstrapContract = {
    schemaVersion: 2 as const,
    drawingDocumentId,
    photoId,
    backgroundBlobId,
    backgroundBlobSha256,
    backgroundPixelSha256: decoded.canonicalPixelSha256,
    sessionAlias: "topo-0000000000000000001",
    adminDescription,
    adminDescriptionSha256: sha256Hex(adminDescription),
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
  const bootstrapContractJsonbText = postgresJsonbText(bootstrapContract);
  const bootstrapContractSha256 = sha256Hex(bootstrapContractJsonbText);
  const provisionIdempotencyKey = `drawpile-provision:${drawingDocumentId}`;
  const provisionOutboxPayload = {
    drawingDocumentId,
    photoId,
    backgroundBlobId,
    backgroundBlobSha256,
    backgroundPixelSha256: decoded.canonicalPixelSha256,
    idempotencyKey: provisionIdempotencyKey,
    bootstrapContract,
    bootstrapContractSha256,
  };
  const provisionOutboxJsonbText = postgresJsonbText(provisionOutboxPayload);
  const provisionRequest = DrawpileDocumentProvisionAgentRequestSchema.parse({
    schemaVersion: 1,
    commandTopic: "drawpile.document.provision",
    idempotencyKey: provisionIdempotencyKey,
    payloadSha256: sha256Hex(provisionOutboxJsonbText),
    drawingDocumentId,
    bootstrapContract,
    bootstrapContractSha256,
    backgroundReadAuthorization: {
      photoId,
      objectKey: `sha256/${backgroundBlobSha256.slice(0, 2)}/${backgroundBlobSha256}`,
      sha256: backgroundBlobSha256,
      url: `https://media.invalid/v1/objects/${backgroundBlobSha256}?cap=not-forwarded`,
      expiresAt: "2099-01-01T00:00:00.000Z",
    },
  });
  verifyCommandIdentity(provisionRequest);
  const provisionEnvelope = buildNativeProvisionEnvelope(provisionRequest, decoded);
  NativeProvisionEnvelopeSchema.parse(provisionEnvelope);
  const provisionEvidence = {
    sessionAlias: bootstrapContract.sessionAlias,
    photoLayerId,
    backgroundPixelSha256: bootstrapContract.backgroundPixelSha256,
    adminDescriptionSha256: bootstrapContract.adminDescriptionSha256,
    bootstrapContractSha256,
  };

  const stableCode = "R000001";
  const label = "North arête";
  const layerName = drawpileRouteLayerName(stableCode, label);
  const routeIdempotencyKey = `drawpile-layer:${lineId}`;
  const routeOutboxPayload = {
    drawingDocumentId,
    lineId,
    stableCode,
    semanticLayerId,
    label,
    layerName,
    brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
    idempotencyKey: routeIdempotencyKey,
  };
  const routeOutboxJsonbText = postgresJsonbText(routeOutboxPayload);
  const routeRequest = DrawpileRouteLayerAgentRequestSchema.parse({
    schemaVersion: 1,
    commandTopic: "drawpile.route_layer.create",
    idempotencyKey: routeIdempotencyKey,
    payloadSha256: sha256Hex(routeOutboxJsonbText),
    drawingDocumentId,
    drawpileSessionUlid,
    lineId,
    semanticLayerId,
    stableCode,
    label,
    layerName,
    brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
  });
  verifyCommandIdentity(routeRequest);
  const routeEnvelope = buildNativeRouteLayerEnvelope(routeRequest, provisionEvidence);
  NativeRouteLayerEnvelopeSchema.parse(routeEnvelope);

  const probeEnvelope = buildNativeProbeEnvelope();
  NativeProbeEnvelopeSchema.parse(probeEnvelope);
  const probeFd3 = JSON.stringify(probeEnvelope);
  const provisionFd3 = JSON.stringify(provisionEnvelope);
  const routeFd3 = JSON.stringify(routeEnvelope);
  return {
    schemaVersion: 1,
    contract: "topomare-drawpile-native-private-envelope-v1",
    centralIdentity: {
      adminDescription,
      adminDescriptionSha256: bootstrapContract.adminDescriptionSha256,
      backgroundBlobSha256,
      backgroundPixelSha256: decoded.canonicalPixelSha256,
      bootstrapContractJsonbText,
      bootstrapContractSha256,
      provisionOutboxJsonbText,
      provisionPayloadSha256: provisionRequest.payloadSha256,
      routeOutboxJsonbText,
      routePayloadSha256: routeRequest.payloadSha256,
    },
    probe: {
      argv: ["probe"],
      fd3Utf8: probeFd3,
      fd3Sha256: sha256Hex(probeFd3),
      exampleNativeSuccessUtf8: JSON.stringify({
        schemaVersion: 1,
        operation: "probe",
        status: "succeeded",
        serverCapability: "topomare-durable-sync-v1",
      }),
    },
    provision: {
      argv: ["provision"],
      fd3Utf8: provisionFd3,
      fd3Sha256: sha256Hex(provisionFd3),
      fd6Base64: decoded.pixels.toString("base64"),
      fd6ByteLength: decoded.pixels.length,
      fd6Sha256: sha256Hex(decoded.pixels),
      exampleNativeSuccessUtf8: JSON.stringify({
        schemaVersion: 1,
        operation: "provision",
        status: "succeeded",
        drawpileSessionUlid,
        photoLayerId,
      }),
    },
    routeLayer: {
      argv: ["route-layer"],
      fd3Utf8: routeFd3,
      fd3Sha256: sha256Hex(routeFd3),
      exampleNativeSuccessUtf8: JSON.stringify({
        schemaVersion: 1,
        operation: "route-layer",
        status: "succeeded",
        drawpileLayerId: routeLayerId,
      }),
    },
  };
}
