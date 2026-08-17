import { z } from "zod";
import { UuidSchema } from "./common.js";
import { RockdevProtectedPhotoMimeTypeSchema } from "./rockdev.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const IsoDateTimeSchema = z.string().datetime({ offset: true });

export const UploadGatewayRejectionCodeSchema = z.enum([
  "upload_bytes_rejected",
  "image_decode_rejected",
  "image_evidence_rejected",
]);

const RejectedImageEvidenceSchema = z
  .object({
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    canonicalPixelSha256: Sha256Schema,
  })
  .strict();

export const UploadGatewayRejectionReceiptSchema = z
  .object({
    schemaVersion: z.literal(1),
    uploadId: UuidSchema,
    stagedObjectKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
    expectedSha256: Sha256Schema,
    expectedByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedMimeType: RockdevProtectedPhotoMimeTypeSchema,
    expectedWidth: z.number().int().positive().max(2_147_483_647),
    expectedHeight: z.number().int().positive().max(2_147_483_647),
    observedSha256: Sha256Schema,
    observedByteSize: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    pixelDecoderSha256: Sha256Schema,
    observedImageEvidence: RejectedImageEvidenceSchema.nullable(),
    reason: UploadGatewayRejectionCodeSchema,
    rejectedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((receipt, context) => {
    if (receipt.stagedObjectKey !== `staged/rockdev/${receipt.uploadId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stagedObjectKey"],
        message: "staged storage key must match upload ID",
      });
    }
    const observedBytesMatch =
      receipt.observedSha256 === receipt.expectedSha256 &&
      receipt.observedByteSize === receipt.expectedByteSize;
    if (receipt.reason === "upload_bytes_rejected" && observedBytesMatch) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "byte rejection must bind mismatched observed bytes",
      });
    }
    if (receipt.reason !== "upload_bytes_rejected" && !observedBytesMatch) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["observedSha256"],
        message: "image rejection must bind the declared bytes",
      });
    }
    if (
      (receipt.reason === "image_evidence_rejected") !==
      (receipt.observedImageEvidence !== null)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["observedImageEvidence"],
        message: "decoded evidence is required only for an image-evidence rejection",
      });
    }
    if (
      receipt.reason === "image_evidence_rejected" &&
      receipt.observedImageEvidence !== null &&
      receipt.observedImageEvidence.mimeType === receipt.expectedMimeType &&
      receipt.observedImageEvidence.width === receipt.expectedWidth &&
      receipt.observedImageEvidence.height === receipt.expectedHeight
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["observedImageEvidence"],
        message: "image-evidence rejection must bind a declared evidence mismatch",
      });
    }
  });

export const MediaCleanupStagedTargetSchema = z
  .object({
    kind: z.literal("STAGED_UPLOAD"),
    uploadId: UuidSchema,
    storageKey: z.string().regex(/^staged\/rockdev\/[0-9a-f-]{36}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    expiresAt: IsoDateTimeSchema,
    terminalState: z.enum(["EXPIRED", "CANCELLED"]),
    gatewayRejectionCode: UploadGatewayRejectionCodeSchema.nullable(),
    gatewayRejectionReceipt: UploadGatewayRejectionReceiptSchema.nullable(),
    gatewayRejectionReceiptSha256: Sha256Schema.nullable(),
  })
  .strict()
  .superRefine((target, context) => {
    if (target.storageKey !== `staged/rockdev/${target.uploadId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["storageKey"],
        message: "staged storage key must match upload ID",
      });
    }
    if (
      (target.terminalState === "EXPIRED" &&
        (target.gatewayRejectionCode !== null ||
          target.gatewayRejectionReceipt !== null ||
          target.gatewayRejectionReceiptSha256 !== null)) ||
      (target.terminalState === "CANCELLED" &&
        (target.gatewayRejectionCode === null ||
          target.gatewayRejectionReceipt === null ||
          target.gatewayRejectionReceiptSha256 === null))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["gatewayRejectionCode"],
        message: "gateway rejection evidence must match terminal state",
      });
    }
    if (target.gatewayRejectionReceipt) {
      const receipt = target.gatewayRejectionReceipt;
      if (
        receipt.uploadId !== target.uploadId ||
        receipt.stagedObjectKey !== target.storageKey ||
        receipt.expectedSha256 !== target.sha256 ||
        receipt.expectedByteSize !== target.byteSize ||
        receipt.expectedMimeType !== target.mimeType ||
        receipt.expectedWidth !== target.width ||
        receipt.expectedHeight !== target.height ||
        receipt.reason !== target.gatewayRejectionCode
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["gatewayRejectionReceipt"],
          message: "gateway rejection receipt must match the staged cleanup target",
        });
      }
    }
  });

export const MediaCleanupObjectTargetSchema = z
  .object({
    kind: z.literal("PROTECTED_OBJECT"),
    blobId: UuidSchema,
    storageKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
    verifiedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((target, context) => {
    if (target.storageKey !== `sha256/${target.sha256.slice(0, 2)}/${target.sha256}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["storageKey"],
        message: "protected object key must match byte digest",
      });
    }
  });

export const MediaCleanupTargetSchema = z.union([
  MediaCleanupStagedTargetSchema,
  MediaCleanupObjectTargetSchema,
]);

export const MediaCleanupClaimSchema = z
  .object({
    schemaVersion: z.literal(1),
    cleanupRequestId: UuidSchema,
    leaseToken: UuidSchema,
    workerInstanceId: UuidSchema,
    leaseExpiresAt: IsoDateTimeSchema,
    targetBindingSha256: Sha256Schema,
    target: MediaCleanupTargetSchema,
  })
  .strict();

export const MediaCleanupPurgeRequestSchema = MediaCleanupClaimSchema.pick({
  schemaVersion: true,
  cleanupRequestId: true,
  leaseToken: true,
  workerInstanceId: true,
  leaseExpiresAt: true,
  targetBindingSha256: true,
  target: true,
}).strict();

export const MediaCleanupGatewayReceiptSchema = z
  .object({
    schemaVersion: z.literal(1),
    cleanupRequestId: UuidSchema,
    leaseToken: UuidSchema,
    workerInstanceId: UuidSchema,
    targetBindingSha256: Sha256Schema,
    targetKind: z.enum(["STAGED_UPLOAD", "PROTECTED_OBJECT"]),
    storageKey: z.string().min(1).max(1_000),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    outcome: z.enum(["DELETED", "ABSENT"]),
    preparedAt: IsoDateTimeSchema,
    completedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((receipt, context) => {
    if (Date.parse(receipt.preparedAt) > Date.parse(receipt.completedAt)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["completedAt"],
        message: "cleanup completion cannot predate durable preparation",
      });
    }
    if (receipt.targetKind === "PROTECTED_OBJECT" && receipt.outcome !== "DELETED") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["outcome"],
        message: "protected object cleanup must delete verified bytes",
      });
    }
  });

export type MediaCleanupClaim = z.infer<typeof MediaCleanupClaimSchema>;
export type MediaCleanupPurgeRequest = z.infer<typeof MediaCleanupPurgeRequestSchema>;
export type MediaCleanupGatewayReceipt = z.infer<typeof MediaCleanupGatewayReceiptSchema>;
export type MediaCleanupTarget = z.infer<typeof MediaCleanupTargetSchema>;
export type UploadGatewayRejectionCode = z.infer<typeof UploadGatewayRejectionCodeSchema>;
export type UploadGatewayRejectionReceipt = z.infer<typeof UploadGatewayRejectionReceiptSchema>;
