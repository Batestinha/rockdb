import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";

export const DrawpileSessionUlidSchema = z
  .string()
  .regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u);

export const DrawpileLayerIdSchema = z.number().int().min(1).max(8_388_607);

export const DrawpileSessionAliasSchema = z
  .string()
  .regex(/^topo-[0-9a-f]{19}$/u);

export const DrawpileCommandIdempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(
    /^drawpile-(?:provision|layer):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );

export const DrawpileStableCodeSchema = z.string().min(4).max(24).regex(/^R[0-9]{3,}$/u);
export const DrawpileRouteLabelSchema = z.string().trim().min(1).max(120);
export const DrawpileLayerNameSchema = z.string().min(1).max(160);

export function drawpileRouteLayerName(stableCodeValue: string, labelValue: string): string {
  const stableCode = DrawpileStableCodeSchema.parse(stableCodeValue);
  const label = DrawpileRouteLabelSchema.parse(labelValue);
  const normalized = label
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) return stableCode;

  let result = `${stableCode} `;
  for (const codePoint of normalized) {
    if (`${result}${codePoint}`.length > 160) break;
    result += codePoint;
  }
  return DrawpileLayerNameSchema.parse(result.trimEnd());
}

const HttpsReadUrlSchema = z.string().url().max(4_096).superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "protected-media read URL is invalid",
    });
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "protected-media read URL must be credential-free HTTPS without a fragment",
    });
  }
});

export const DrawpileBootstrapContractSchema = z
  .object({
    schemaVersion: z.literal(2),
    drawingDocumentId: UuidSchema,
    photoId: UuidSchema,
    backgroundBlobId: UuidSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    sessionAlias: DrawpileSessionAliasSchema,
    adminDescription: z.string().min(1).max(2_000),
    adminDescriptionSha256: Sha256Schema,
    resetThreshold: z.literal(0),
    photoLayer: z
      .object({
        role: z.literal("PHOTO"),
        position: z.literal("BOTTOM"),
        writePolicy: z.literal("OPERATOR_ONLY"),
        locked: z.literal(true),
      })
      .strict(),
    routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    annotationPolicy: z.literal("REJECT_AT_EXPORT"),
    putImagePolicy: z.literal("OPERATOR_ONLY"),
  })
  .strict();

export const DrawpileDocumentProvisionOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    photoId: UuidSchema,
    backgroundBlobId: UuidSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
    bootstrapContract: DrawpileBootstrapContractSchema,
    bootstrapContractSha256: Sha256Schema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-provision:${value.drawingDocumentId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "provisioning idempotency key must be derived from the document ID",
      });
    }
  });

export const DrawpileRouteLayerOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    lineId: UuidSchema,
    stableCode: DrawpileStableCodeSchema,
    semanticLayerId: UuidSchema,
    label: DrawpileRouteLabelSchema,
    layerName: DrawpileLayerNameSchema,
    brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-layer:${value.lineId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "route-layer idempotency key must be derived from the line ID",
      });
    }
    if (value.layerName !== drawpileRouteLayerName(value.stableCode, value.label)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layerName"],
        message: "route-layer name must be the canonical durable name",
      });
    }
  });

const CommandEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  payloadSha256: Sha256Schema,
});

export const DrawpileDocumentProvisionAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.document.provision"),
  drawingDocumentId: UuidSchema,
  bootstrapContract: DrawpileBootstrapContractSchema,
  bootstrapContractSha256: Sha256Schema,
  backgroundReadAuthorization: z
    .object({
      photoId: UuidSchema,
      objectKey: z.string().min(1).max(1_000),
      sha256: Sha256Schema,
      url: HttpsReadUrlSchema,
      expiresAt: IsoDateTimeSchema,
    })
    .strict(),
})
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-provision:${value.drawingDocumentId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "provisioning idempotency key must be derived from the document ID",
      });
    }
  });
export type DrawpileDocumentProvisionAgentRequest = z.infer<
  typeof DrawpileDocumentProvisionAgentRequestSchema
>;

export const DrawpileRouteLayerAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.route_layer.create"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  lineId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  label: DrawpileRouteLabelSchema,
  layerName: DrawpileLayerNameSchema,
  brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
})
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-layer:${value.lineId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "route-layer idempotency key must be derived from the line ID",
      });
    }
    if (value.layerName !== drawpileRouteLayerName(value.stableCode, value.label)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layerName"],
        message: "route-layer name must be derived from the original label",
      });
    }
  });
export type DrawpileRouteLayerAgentRequest = z.infer<
  typeof DrawpileRouteLayerAgentRequestSchema
>;

const CommandSuccessEnvelopeSchema = CommandEnvelopeSchema.extend({
  status: z.literal("succeeded"),
});

export const DrawpileDocumentProvisionAgentResponseSchema =
  CommandSuccessEnvelopeSchema.extend({
    commandTopic: z.literal("drawpile.document.provision"),
    drawingDocumentId: UuidSchema,
    sessionAlias: DrawpileSessionAliasSchema,
    drawpileSessionUlid: DrawpileSessionUlidSchema,
    photoLayerId: DrawpileLayerIdSchema,
    bootstrapContractSha256: Sha256Schema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    adminDescriptionSha256: Sha256Schema,
    resetThreshold: z.literal(0),
    verification: z
      .object({
        serverRelease: z.literal("2.3.0"),
        protocolVersion: z.literal("25.1"),
        sessionHosted: z.literal(true),
        photoLayerName: z.literal("PHOTO"),
        photoLayerBottom: z.literal(true),
        photoLayerLocked: z.literal(true),
        photoLayerWritePolicy: z.literal("OPERATOR_ONLY"),
        routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
        automaticHistoryReset: z.literal(false),
      })
      .strict(),
  }).strict();
export type DrawpileDocumentProvisionAgentResponse = z.infer<
  typeof DrawpileDocumentProvisionAgentResponseSchema
>;

export const DrawpileRouteLayerAgentResponseSchema = CommandSuccessEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.route_layer.create"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  lineId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  layerName: DrawpileLayerNameSchema,
  drawpileLayerId: DrawpileLayerIdSchema,
  verification: z
    .object({
      serverRelease: z.literal("2.3.0"),
      protocolVersion: z.literal("25.1"),
      layerIdUnique: z.literal(true),
      photoLayerUnchanged: z.literal(true),
      brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
      structuralWritesOperatorOnly: z.literal(true),
      automaticHistoryReset: z.literal(false),
    })
    .strict(),
}).strict();
export type DrawpileRouteLayerAgentResponse = z.infer<
  typeof DrawpileRouteLayerAgentResponseSchema
>;

export const DrawpileCommandAgentRejectionCodeSchema = z.enum([
  "background_unavailable",
  "background_digest_mismatch",
  "session_alias_conflict",
  "session_contract_mismatch",
  "layer_identity_conflict",
  "document_unavailable",
]);
export type DrawpileCommandAgentRejectionCode = z.infer<
  typeof DrawpileCommandAgentRejectionCodeSchema
>;

export const DrawpileCommandAgentRejectionSchema = z.discriminatedUnion("commandTopic", [
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.document.provision"),
    code: z.enum([
      "background_unavailable",
      "background_digest_mismatch",
      "session_alias_conflict",
      "session_contract_mismatch",
      "document_unavailable",
    ]),
  }).strict(),
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.route_layer.create"),
    code: z.enum([
      "layer_identity_conflict",
      "session_contract_mismatch",
      "document_unavailable",
    ]),
  }).strict(),
]);

export const DrawpileCommandAgentContractSchema = z
  .object({
    schemaVersion: z.literal(1),
    service: z.literal("topomare-drawpile-command-agent"),
    drawpileRelease: z.literal("2.3.0"),
    protocolVersion: z.literal("25.1"),
    commands: z.tuple([
      z.literal("drawpile.document.provision"),
      z.literal("drawpile.route_layer.create"),
    ]),
    commandMethod: z.literal("PUT"),
    commandPathTemplate: z.literal("/v1/commands/{idempotencyKey}"),
    idempotencyMode: z.literal("immutable-key-and-payload-sha256"),
    authorizationPersistence: z.literal("ephemeral-not-command-identity"),
    maximumBackgroundReadAuthorizationSeconds: z.literal(300),
    authenticationMode: z.literal("bearer-service-token"),
    sessionCreationMode: z.literal("native-protocol-companion"),
    automaticHistoryReset: z.literal(false),
    photoLayerWritePolicy: z.literal("OPERATOR_ONLY"),
    routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
  })
  .strict();
