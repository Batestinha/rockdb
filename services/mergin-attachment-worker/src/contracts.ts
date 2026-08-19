import { createHash } from "node:crypto";
import {
  canonicalJson,
  IsoDateTimeSchema,
  MerginProtectedPromotionIntentV1Schema,
  MerginProtectedPromotionReceiptV1Schema,
  MerginProtectedPromotionRejectionV1Schema,
  NonEmptyIdentifierSchema,
  ProjectRelativeAttachmentPathSchema,
  Sha256Schema,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
  UuidSchema,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/contracts";
import { z } from "zod";

const Sha1Schema = z.string().regex(/^[a-f0-9]{40}$/u);
const ManifestFileChangeKindSchema = z.enum(["ADDED", "UPDATED"]);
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
    sourceReceipt: SourceImageReceiptV1Schema.nullable(),
    promotionIntent: MerginProtectedPromotionIntentV1Schema.nullable(),
    protectedReceipt: MerginProtectedPromotionReceiptV1Schema.nullable(),
    promotionRejection: MerginProtectedPromotionRejectionV1Schema.nullable(),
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
    const staged = claim.stagedRequest;
    if (staged !== null) {
      const binding = staged.sourceBinding;
      if (
        staged.authority !== "MERGIN_IMPORT" ||
        staged.requestId !== claim.requestId ||
        binding.kind !== "MERGIN_ATTACHMENT" ||
        (binding.kind === "MERGIN_ATTACHMENT" && (
          binding.providerNamespace !== claim.source.providerNamespace ||
          binding.upstreamProjectId !== claim.source.upstreamProjectId ||
          binding.projectPath !== claim.source.projectPath ||
          binding.projectVersion !== claim.source.projectVersion ||
          binding.versionManifestSha256 !== claim.source.versionManifestSha256 ||
          binding.relativePath !== claim.source.relativePath
        ))
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stagedRequest"],
          message: "staged gateway request must match the immutable Mergin claim",
        });
      }
    }
    if (claim.sourceReceipt !== null) {
      if (staged === null) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sourceReceipt"],
          message: "bound source receipt requires its durable staged request",
        });
        return;
      }
      const receipt = claim.sourceReceipt;
      const { receiptSha256: _receiptSha256, ...receiptBody } = receipt;
      if (
        receipt.authority !== "MERGIN_IMPORT" ||
        receipt.requestId !== claim.requestId ||
        receipt.requestSha256 !== canonicalSha256(staged) ||
        receipt.sourceBindingSha256 !== canonicalSha256(staged.sourceBinding) ||
        receipt.object.sha256 !== staged.expectedSha256 ||
        receipt.object.byteSize !== staged.expectedByteSize ||
        receipt.receiptSha256 !== canonicalSha256(receiptBody)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["sourceReceipt"],
          message: "bound source receipt must exactly match its durable staged request",
        });
      }
    }
    const intent = claim.promotionIntent;
    if (intent !== null) {
      const sourceReceipt = claim.sourceReceipt;
      if (
        staged === null ||
        sourceReceipt === null ||
        intent.requestId !== claim.requestId ||
        intent.sourceRequestSha256 !== canonicalSha256(staged) ||
        intent.sourceBindingSha256 !== canonicalSha256(staged.sourceBinding) ||
        intent.sourceReceiptSha256 !== sourceReceipt?.receiptSha256 ||
        intent.sourceObjectSha256 !== sourceReceipt?.object.sha256 ||
        intent.sourceObjectByteSize !== sourceReceipt?.object.byteSize
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["promotionIntent"],
          message: "promotion intent must exactly bind the durable source receipt",
        });
      }
    }
    if (claim.protectedReceipt !== null && claim.promotionRejection !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["promotionRejection"],
        message: "promotion success and rejection are mutually exclusive",
      });
    }
    if (claim.protectedReceipt !== null) {
      const sourceReceipt = claim.sourceReceipt;
      const receipt = claim.protectedReceipt;
      const { receiptSha256: _receiptSha256, ...receiptBody } = receipt;
      if (
        intent === null ||
        sourceReceipt === null ||
        receipt.requestId !== claim.requestId ||
        receipt.promotionIntentSha256 !== canonicalSha256(intent) ||
        receipt.sourceRequestSha256 !== intent.sourceRequestSha256 ||
        receipt.sourceBindingSha256 !== intent.sourceBindingSha256 ||
        receipt.sourceReceiptSha256 !== intent.sourceReceiptSha256 ||
        receipt.object.objectKey !== sourceReceipt.object.objectKey ||
        receipt.object.sha256 !== sourceReceipt.object.sha256 ||
        receipt.object.byteSize !== sourceReceipt.object.byteSize ||
        receipt.object.mimeType !== sourceReceipt.object.mimeType ||
        receipt.object.width !== sourceReceipt.object.width ||
        receipt.object.height !== sourceReceipt.object.height ||
        receipt.object.canonicalPixelSha256 !== sourceReceipt.object.canonicalPixelSha256 ||
        receipt.receiptSha256 !== canonicalSha256(receiptBody)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["protectedReceipt"],
          message: "protected receipt must exactly bind intent and stable primary evidence",
        });
      }
    }
    if (claim.promotionRejection !== null) {
      const rejection = claim.promotionRejection;
      const { receiptSha256: _receiptSha256, ...receiptBody } = rejection;
      if (
        intent === null ||
        rejection.requestId !== claim.requestId ||
        rejection.promotionIntentSha256 !== canonicalSha256(intent) ||
        rejection.sourceRequestSha256 !== intent.sourceRequestSha256 ||
        rejection.sourceBindingSha256 !== intent.sourceBindingSha256 ||
        rejection.sourceReceiptSha256 !== intent.sourceReceiptSha256 ||
        rejection.sourceObjectSha256 !== intent.sourceObjectSha256 ||
        rejection.receiptSha256 !== canonicalSha256(receiptBody)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["promotionRejection"],
          message: "promotion rejection must exactly bind intent and tombstone evidence",
        });
      }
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
    manifestFileChangeKind: ManifestFileChangeKindSchema,
    previousManifestFileSha1: Sha1Schema.nullable(),
    manifestFileSha1: Sha1Schema,
    manifestFileByteSize: SafeByteSizeSchema,
    bytes: z.instanceof(Uint8Array),
  })
  .strict()
  .superRefine((attachment, context) => {
    if (
      (attachment.manifestFileChangeKind === "ADDED" &&
        attachment.previousManifestFileSha1 !== null) ||
      (attachment.manifestFileChangeKind === "UPDATED" &&
        (attachment.previousManifestFileSha1 === null ||
          attachment.previousManifestFileSha1 === attachment.manifestFileSha1))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["previousManifestFileSha1"],
        message: "historical attachment path-change evidence is inconsistent",
      });
    }
  });
export type MerginHistoricalAttachment = z.infer<typeof MerginHistoricalAttachmentSchema>;

export const MerginAttachmentDerivedEvidenceSchema = z
  .object({
    schemaVersion: z.literal(1),
    versionCreatedAt: IsoDateTimeSchema,
    manifestFileChangeKind: ManifestFileChangeKindSchema,
    previousManifestFileSha1: Sha1Schema.nullable(),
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
  .strict()
  .superRefine((evidence, context) => {
    if (
      (evidence.manifestFileChangeKind === "ADDED" &&
        evidence.previousManifestFileSha1 !== null) ||
      (evidence.manifestFileChangeKind === "UPDATED" &&
        (evidence.previousManifestFileSha1 === null ||
          evidence.previousManifestFileSha1 === evidence.manifestFileSha1))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["previousManifestFileSha1"],
        message: "derived attachment path-change evidence is inconsistent",
      });
    }
  });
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

function canonicalSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
