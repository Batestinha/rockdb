import { z } from "zod";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { RockdevProtectedPhotoMimeTypeSchema } from "./rockdev.js";

const Sha1Schema = z.string().regex(/^[a-f0-9]{40}$/u, "expected lowercase SHA-1 hex");
const SafeByteSizeSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const RasterDimensionSchema = z.number().int().positive().max(2_147_483_647);
const CanonicalUuidSchema = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  "expected canonical lowercase UUID text",
);
const SourceRequestIdSchema = CanonicalUuidSchema;
const SourceObjectKeySchema = z
  .string()
  .regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u);
const NormalizedRelativePathSchema = z
  .string()
  .min(1)
  .max(1_000)
  .refine(
    (path) =>
      path === path.trim() &&
      !path.startsWith("/") &&
      !path.includes("\\") &&
      path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."),
    "expected a normalized relative path",
  );
const MerginProjectPathSchema = NormalizedRelativePathSchema.refine(
  (path) => path.split("/").length === 2,
  "expected one normalized Mergin namespace/project path",
);

export const SourceImageWriterAuthoritySchema = z.enum([
  "MERGIN_IMPORT",
  "DRAWPILE_EXPORT_WRITE",
]);
export type SourceImageWriterAuthority = z.infer<typeof SourceImageWriterAuthoritySchema>;

export const MerginAttachmentSourceBindingV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("MERGIN_ATTACHMENT"),
    providerNamespace: NonEmptyIdentifierSchema,
    upstreamProjectId: UuidSchema,
    projectPath: MerginProjectPathSchema,
    projectVersion: z.number().int().positive().safe(),
    versionManifestSha256: Sha256Schema,
    relativePath: NormalizedRelativePathSchema,
    manifestFileChangeKind: z.enum(["ADDED", "UPDATED"]),
    previousManifestFileSha1: Sha1Schema.nullable(),
    manifestFileSha1: Sha1Schema,
    manifestFileByteSize: SafeByteSizeSchema,
  })
  .strict()
  .superRefine((binding, context) => {
    if (
      (binding.manifestFileChangeKind === "ADDED" &&
        binding.previousManifestFileSha1 !== null) ||
      (binding.manifestFileChangeKind === "UPDATED" &&
        (binding.previousManifestFileSha1 === null ||
          binding.previousManifestFileSha1 === binding.manifestFileSha1))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["previousManifestFileSha1"],
        message: "Mergin path-change evidence must bind the prior manifest state",
      });
    }
  });
export type MerginAttachmentSourceBindingV1 = z.infer<
  typeof MerginAttachmentSourceBindingV1Schema
>;

export const DrawpileExportSourceBindingV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("DRAWPILE_EXPORT"),
    drawingDocumentId: UuidSchema,
    drawingExportBundleId: UuidSchema,
    exportArtifactId: UuidSchema,
    artifactRole: z.literal("TOPO_PNG"),
    sessionUlid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
    resetStartId: z.number().int().min(0).max(4_294_967_295),
    historyPosition: z.number().int().min(0).max(4_294_967_295),
    exportBundleSha256: Sha256Schema,
    exportManifestSha256: Sha256Schema,
    lineMappingSha256: Sha256Schema,
  })
  .strict();
export type DrawpileExportSourceBindingV1 = z.infer<
  typeof DrawpileExportSourceBindingV1Schema
>;

export const SourceImageBindingV1Schema = z.union([
  MerginAttachmentSourceBindingV1Schema,
  DrawpileExportSourceBindingV1Schema,
]);
export type SourceImageBindingV1 = z.infer<typeof SourceImageBindingV1Schema>;

export const SourceImageWriteRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: SourceImageWriterAuthoritySchema,
    requestId: SourceRequestIdSchema,
    sourceBinding: SourceImageBindingV1Schema,
    expectedSha256: Sha256Schema,
    expectedByteSize: SafeByteSizeSchema,
  })
  .strict()
  .superRefine((request, context) => {
    const expectedAuthority =
      request.sourceBinding.kind === "MERGIN_ATTACHMENT"
        ? "MERGIN_IMPORT"
        : "DRAWPILE_EXPORT_WRITE";
    if (request.authority !== expectedAuthority) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["authority"],
        message: "writer authority does not own this source-binding kind",
      });
    }
    if (
      request.sourceBinding.kind === "MERGIN_ATTACHMENT" &&
      request.expectedByteSize !== request.sourceBinding.manifestFileByteSize
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expectedByteSize"],
        message: "Mergin byte size must match the immutable version manifest",
      });
    }
  });
export type SourceImageWriteRequestV1 = z.infer<typeof SourceImageWriteRequestV1Schema>;

export const SourceImageObjectEvidenceV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    objectKey: SourceObjectKeySchema,
    sha256: Sha256Schema,
    byteSize: SafeByteSizeSchema,
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    width: RasterDimensionSchema,
    height: RasterDimensionSchema,
    canonicalPixelSha256: Sha256Schema,
    pixelDecoderSha256: Sha256Schema,
    verifiedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((object, context) => {
    if (object.objectKey !== `sha256/${object.sha256.slice(0, 2)}/${object.sha256}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objectKey"],
        message: "source object key must match its byte digest",
      });
    }
  });
export type SourceImageObjectEvidenceV1 = z.infer<
  typeof SourceImageObjectEvidenceV1Schema
>;

export const SourceImageReceiptV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: SourceImageWriterAuthoritySchema,
    requestId: SourceRequestIdSchema,
    requestSha256: Sha256Schema,
    sourceBindingSha256: Sha256Schema,
    object: SourceImageObjectEvidenceV1Schema,
    receiptSha256: Sha256Schema,
  })
  .strict();
export type SourceImageReceiptV1 = z.infer<typeof SourceImageReceiptV1Schema>;

export const MerginProtectedPromotionIntentV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: z.literal("MERGIN_PROTECTED_PROMOTION"),
    requestId: SourceRequestIdSchema,
    sourceRequestSha256: Sha256Schema,
    sourceBindingSha256: Sha256Schema,
    sourceReceiptSha256: Sha256Schema,
    sourceObjectSha256: Sha256Schema,
    sourceObjectByteSize: SafeByteSizeSchema,
  })
  .strict();
export type MerginProtectedPromotionIntentV1 = z.infer<
  typeof MerginProtectedPromotionIntentV1Schema
>;

export const MerginProtectedPromotionReceiptV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: z.literal("MERGIN_PROTECTED_PROMOTION"),
    outcome: z.literal("PROMOTED"),
    requestId: SourceRequestIdSchema,
    promotionIntentSha256: Sha256Schema,
    sourceRequestSha256: Sha256Schema,
    sourceBindingSha256: Sha256Schema,
    sourceReceiptSha256: Sha256Schema,
    object: SourceImageObjectEvidenceV1Schema,
    receiptSha256: Sha256Schema,
  })
  .strict();
export type MerginProtectedPromotionReceiptV1 = z.infer<
  typeof MerginProtectedPromotionReceiptV1Schema
>;

export const MerginProtectedPromotionRejectionV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: z.literal("MERGIN_PROTECTED_PROMOTION"),
    outcome: z.literal("REJECTED"),
    rejectionCode: z.literal("PROTECTED_DIGEST_TOMBSTONED"),
    requestId: SourceRequestIdSchema,
    promotionIntentSha256: Sha256Schema,
    sourceRequestSha256: Sha256Schema,
    sourceBindingSha256: Sha256Schema,
    sourceReceiptSha256: Sha256Schema,
    sourceObjectSha256: Sha256Schema,
    cleanupRequestId: CanonicalUuidSchema,
    targetBindingSha256: Sha256Schema,
    receiptSha256: Sha256Schema,
  })
  .strict();
export type MerginProtectedPromotionRejectionV1 = z.infer<
  typeof MerginProtectedPromotionRejectionV1Schema
>;

export const MerginProtectedPromotionOutcomeV1Schema = z.discriminatedUnion("outcome", [
  MerginProtectedPromotionReceiptV1Schema,
  MerginProtectedPromotionRejectionV1Schema,
]);
export type MerginProtectedPromotionOutcomeV1 = z.infer<
  typeof MerginProtectedPromotionOutcomeV1Schema
>;

export const SourceImageReadRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    authority: SourceImageWriterAuthoritySchema,
    requestId: SourceRequestIdSchema,
    requestSha256: Sha256Schema,
    sourceBindingSha256: Sha256Schema,
    objectKey: SourceObjectKeySchema,
    sha256: Sha256Schema,
    receiptSha256: Sha256Schema,
  })
  .strict()
  .superRefine((request, context) => {
    if (request.objectKey !== `sha256/${request.sha256.slice(0, 2)}/${request.sha256}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["objectKey"],
        message: "source object key must match its byte digest",
      });
    }
  });
export type SourceImageReadRequestV1 = z.infer<typeof SourceImageReadRequestV1Schema>;

const SourceImageInventoryCheckSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("REQUEST"),
      authority: SourceImageWriterAuthoritySchema,
      requestId: SourceRequestIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("RECEIPT"),
      authority: SourceImageWriterAuthoritySchema,
      requestId: SourceRequestIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("OBJECT"),
      sha256: Sha256Schema,
    })
    .strict(),
]);

export const SourceImageInventoryRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    checks: z.array(SourceImageInventoryCheckSchema).min(1).max(25),
  })
  .strict();
export type SourceImageInventoryRequestV1 = z.infer<
  typeof SourceImageInventoryRequestV1Schema
>;

const SourceImageInventoryResultSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("REQUEST"),
      authority: SourceImageWriterAuthoritySchema,
      requestId: SourceRequestIdSchema,
      state: z.enum(["ABSENT", "PRESENT"]),
      request: SourceImageWriteRequestV1Schema.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("RECEIPT"),
      authority: SourceImageWriterAuthoritySchema,
      requestId: SourceRequestIdSchema,
      state: z.enum(["ABSENT", "PRESENT"]),
      receipt: SourceImageReceiptV1Schema.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("OBJECT"),
      sha256: Sha256Schema,
      state: z.enum(["ABSENT", "BYTES_ONLY", "VERIFIED"]),
      object: SourceImageObjectEvidenceV1Schema.nullable(),
    })
    .strict(),
]);

export const SourceImageInventoryResponseV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    results: z.array(SourceImageInventoryResultSchema).min(1).max(25),
  })
  .strict()
  .superRefine((response, context) => {
    response.results.forEach((result, index) => {
      const evidence = result.kind === "REQUEST"
        ? result.request
        : result.kind === "RECEIPT"
          ? result.receipt
          : result.object;
      const evidenceMustBeNull = result.kind === "OBJECT"
        ? result.state !== "VERIFIED"
        : result.state === "ABSENT";
      if ((evidence === null) !== evidenceMustBeNull) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index, "state"],
          message: "inventory state and evidence must agree",
        });
      }
      if (
        result.kind === "REQUEST" &&
        result.request !== null &&
        (result.request.authority !== result.authority ||
          result.request.requestId !== result.requestId)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index, "request"],
          message: "inventory request evidence must match the checked identity",
        });
      }
      if (
        result.kind === "RECEIPT" &&
        result.receipt !== null &&
        (result.receipt.authority !== result.authority ||
          result.receipt.requestId !== result.requestId)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index, "receipt"],
          message: "inventory receipt evidence must match the checked identity",
        });
      }
      if (
        result.kind === "OBJECT" &&
        result.object !== null &&
        result.object.sha256 !== result.sha256
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["results", index, "object"],
          message: "inventory object evidence must match the checked digest",
        });
      }
    });
  });
export type SourceImageInventoryResponseV1 = z.infer<
  typeof SourceImageInventoryResponseV1Schema
>;
