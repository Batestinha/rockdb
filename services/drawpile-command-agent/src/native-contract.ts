import {
  DrawpileBootstrapContractSchema,
  DrawpileCommandIdempotencyKeySchema,
  DrawpileLayerIdSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileSessionUlidSchema,
  Sha256Schema,
  UuidSchema,
  type DrawpileDocumentProvisionAgentRequest,
  type DrawpileRouteLayerAgentRequest,
} from "@topomare/contracts";
import type { DecodedCanonicalImage } from "@topomare/pixel-decoder";
import { z } from "zod";
import { verifyCommandIdentity } from "./identity.js";

export const DRAWPILE_SERVER_URL = "drawpile://drawpile-srv:27750" as const;
export const DRAWPILE_AGENT_ACCOUNT = "topomare-agent" as const;
export const REQUIRED_DRAWPILE_SERVER_CAPABILITY =
  "topomare-durable-sync-v1" as const;

const NativeServerSchema = z
  .object({
    url: z.literal(DRAWPILE_SERVER_URL),
    accountUsername: z.literal(DRAWPILE_AGENT_ACCOUNT),
  })
  .strict();

export const NativeProbeEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("probe"),
    server: NativeServerSchema,
    requiredServerCapability: z.literal(REQUIRED_DRAWPILE_SERVER_CAPABILITY),
  })
  .strict();

export const NativeProbeResultSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("probe"),
    status: z.literal("succeeded"),
    serverCapability: z.literal(REQUIRED_DRAWPILE_SERVER_CAPABILITY),
  })
  .strict();

export const NativeProvisionRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    commandTopic: z.literal("drawpile.document.provision"),
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
    payloadSha256: Sha256Schema,
    drawingDocumentId: UuidSchema,
    bootstrapContract: DrawpileBootstrapContractSchema,
    bootstrapContractSha256: Sha256Schema,
  })
  .strict();

export const NativeProvisionEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("provision"),
    server: NativeServerSchema,
    request: NativeProvisionRequestSchema,
    background: z
      .object({
        width: z.number().int().min(1).max(100_000_000),
        height: z.number().int().min(1).max(100_000_000),
        rgbaByteLength: z.number().int().min(4).max(400_000_000),
        canonicalPixelSha256: Sha256Schema,
      })
      .strict(),
  })
  .strict();

export const ProvisionEvidenceSchema = z
  .object({
    sessionAlias: z.string().regex(/^topo-[0-9a-f]{19}$/u),
    photoLayerId: z.number().int().min(1).max(8_388_607),
    backgroundPixelSha256: Sha256Schema,
    adminDescriptionSha256: Sha256Schema,
    bootstrapContractSha256: Sha256Schema,
  })
  .strict();

export const NativeRouteLayerEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("route-layer"),
    server: NativeServerSchema,
    request: DrawpileRouteLayerAgentRequestSchema,
    provisionEvidence: ProvisionEvidenceSchema,
  })
  .strict();

export const NativeProvisionResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("provision"),
      status: z.literal("succeeded"),
      drawpileSessionUlid: DrawpileSessionUlidSchema,
      photoLayerId: DrawpileLayerIdSchema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("provision"),
      status: z.literal("rejected"),
      code: z.enum([
        "background_unavailable",
        "background_digest_mismatch",
        "session_alias_conflict",
        "session_contract_mismatch",
        "document_unavailable",
      ]),
    })
    .strict(),
]);

export const NativeRouteLayerResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("route-layer"),
      status: z.literal("succeeded"),
      drawpileLayerId: DrawpileLayerIdSchema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("route-layer"),
      status: z.literal("rejected"),
      code: z.enum([
        "layer_identity_conflict",
        "session_contract_mismatch",
        "document_unavailable",
      ]),
    })
    .strict(),
]);

export type NativeProvisionEnvelope = z.infer<typeof NativeProvisionEnvelopeSchema>;
export type NativeRouteLayerEnvelope = z.infer<typeof NativeRouteLayerEnvelopeSchema>;
export type NativeProbeEnvelope = z.infer<typeof NativeProbeEnvelopeSchema>;
export type ProvisionEvidence = z.infer<typeof ProvisionEvidenceSchema>;
export type NativeProvisionResult = z.infer<typeof NativeProvisionResultSchema>;
export type NativeRouteLayerResult = z.infer<typeof NativeRouteLayerResultSchema>;

export function buildNativeProbeEnvelope(): NativeProbeEnvelope {
  return NativeProbeEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "probe",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    requiredServerCapability: REQUIRED_DRAWPILE_SERVER_CAPABILITY,
  });
}

export function buildNativeProvisionEnvelope(
  request: DrawpileDocumentProvisionAgentRequest,
  background: Pick<
    DecodedCanonicalImage,
    "width" | "height" | "pixels" | "canonicalPixelSha256"
  >,
): NativeProvisionEnvelope {
  const verified = verifyCommandIdentity(request);
  if (
    verified.request.commandTopic !== "drawpile.document.provision" ||
    background.canonicalPixelSha256 !==
      verified.request.bootstrapContract.backgroundPixelSha256 ||
    background.pixels.length !== background.width * background.height * 4
  ) {
    throw new Error("native provision input differs from the verified command");
  }
  const { backgroundReadAuthorization: _authorization, ...nativeRequest } = verified.request;
  return NativeProvisionEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "provision",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    request: nativeRequest,
    background: {
      width: background.width,
      height: background.height,
      rgbaByteLength: background.pixels.length,
      canonicalPixelSha256: background.canonicalPixelSha256,
    },
  });
}

export function buildNativeRouteLayerEnvelope(
  request: DrawpileRouteLayerAgentRequest,
  provisionEvidence: ProvisionEvidence,
): NativeRouteLayerEnvelope {
  const verified = verifyCommandIdentity(request);
  if (verified.request.commandTopic !== "drawpile.route_layer.create") {
    throw new Error("native route input differs from the verified command");
  }
  return NativeRouteLayerEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "route-layer",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    request: verified.request,
    provisionEvidence,
  });
}
