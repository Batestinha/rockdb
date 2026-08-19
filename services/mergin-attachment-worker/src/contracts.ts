import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  ProjectRelativeAttachmentPathSchema,
  Sha256Schema,
  SourceImageWriteRequestV1Schema,
  UuidSchema,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import { z } from "zod";

const Sha1Schema = z.string().regex(/^[a-f0-9]{40}$/u);
const SafeByteSizeSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const WorkerInstanceIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u);

export const MerginAttachmentImportClaimSchema = z
  .object({
    schemaVersion: z.literal(1),
    importId: UuidSchema,
    requestId: UuidSchema,
    photoSubmissionId: UuidSchema,
    sourceIntakeBatchId: UuidSchema,
    sourceAcceptedEventId: z.number().int().positive().safe(),
    sourceFeatureId: UuidSchema,
    sourceBoulderId: UuidSchema,
    sourceBoulderFeatureId: UuidSchema,
    uploaderUserId: UuidSchema,
    workerInstanceId: WorkerInstanceIdSchema,
    leaseToken: UuidSchema,
    leaseExpiresAt: IsoDateTimeSchema,
    attempt: z.number().int().positive().max(10),
    capturedAt: IsoDateTimeSchema,
    source: z
      .object({
        providerNamespace: NonEmptyIdentifierSchema,
        localProjectId: NonEmptyIdentifierSchema,
        upstreamProjectId: UuidSchema,
        projectPath: z.string().min(3).max(500),
        projectVersion: z.number().int().positive().safe(),
        versionManifestSha256: Sha256Schema,
        merginAuthor: NonEmptyIdentifierSchema,
        relativePath: ProjectRelativeAttachmentPathSchema,
      })
      .strict(),
    hints: z
      .object({
        sha256: Sha256Schema.nullable(),
        byteSize: SafeByteSizeSchema.nullable(),
        mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).nullable(),
        width: z.number().int().positive().max(2_147_483_647).nullable(),
        height: z.number().int().positive().max(2_147_483_647).nullable(),
      })
      .strict(),
    stagedRequest: SourceImageWriteRequestV1Schema.nullable(),
  })
  .strict()
  .superRefine((claim, context) => {
    if (claim.importId !== claim.requestId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["requestId"],
        message: "Mergin import request ID must be the protected-photo import ID",
      });
    }
  });
export type MerginAttachmentImportClaim = z.infer<
  typeof MerginAttachmentImportClaimSchema
>;

export const MerginHistoricalAttachmentSchema = z
  .object({
    schemaVersion: z.literal(1),
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: z.string().min(3).max(500),
    projectVersion: z.number().int().positive().safe(),
    versionManifestSha256: Sha256Schema,
    merginAuthor: NonEmptyIdentifierSchema,
    versionCreatedAt: IsoDateTimeSchema,
    relativePath: ProjectRelativeAttachmentPathSchema,
    manifestFileSha1: Sha1Schema,
    manifestFileByteSize: SafeByteSizeSchema,
    bytes: z.instanceof(Uint8Array),
  })
  .strict();
export type MerginHistoricalAttachment = z.infer<typeof MerginHistoricalAttachmentSchema>;

export const MerginAttachmentDerivedEvidenceSchema = z
  .object({
    schemaVersion: z.literal(1),
    versionCreatedAt: IsoDateTimeSchema,
    manifestFileSha1: Sha1Schema,
    manifestFileByteSize: SafeByteSizeSchema,
    observedSha256: Sha256Schema,
    observedByteSize: SafeByteSizeSchema,
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
  })
  .strict();
export type MerginAttachmentDerivedEvidence = z.infer<
  typeof MerginAttachmentDerivedEvidenceSchema
>;

export const MerginAttachmentFailureCodeSchema = z.enum([
  "upstream_unavailable",
  "upstream_timeout",
  "upstream_authentication_failed",
  "gateway_unavailable",
  "gateway_response_invalid",
]);
export type MerginAttachmentFailureCode = z.infer<
  typeof MerginAttachmentFailureCodeSchema
>;

export const MerginAttachmentQuarantineCodeSchema = z.enum([
  "historical_identity_mismatch",
  "historical_attachment_missing",
  "manifest_integrity_failure",
  "attachment_too_large",
  "image_decode_rejected",
  "declared_hint_mismatch",
  "gateway_binding_rejected",
]);
export type MerginAttachmentQuarantineCode = z.infer<
  typeof MerginAttachmentQuarantineCodeSchema
>;

export interface MerginHistoricalAttachmentTransport {
  readHistoricalAttachment(input: {
    providerNamespace: string;
    expectedProjectId: string;
    projectPath: string;
    expectedVersion: number;
    expectedVersionManifestSha256: string;
    expectedMerginAuthor: string;
    relativePath: string;
  }): Promise<unknown>;
}

export interface PublishedMerginSourceImage {
  request: SourceImageWriteRequestV1;
  receipt: SourceImageReceiptV1;
}
