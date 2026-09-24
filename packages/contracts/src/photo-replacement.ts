import { z } from "zod";
import { CatalogRockdevPhotoCopySourceSchema, CatalogDrawpileRevisionCopySourceSchema } from "./catalog.js";
import { CatalogCharacteristicV3Schema } from "./catalog-v3.js";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";

export const CATALOG_PHOTO_REPLACEMENT_V1_CONTRACT = "topomare.rockdb.photo-replacement.v1" as const;
export const ROCKDEV_PHOTO_REPLACEMENT_EVIDENCE_V1_CONTRACT = "topomare.rockdev.photo-replacement-evidence.v1" as const;
const Version = z.number().int().positive().safe();

export const CatalogPhotoReplacementRequestSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal(CATALOG_PHOTO_REPLACEMENT_V1_CONTRACT),
  replacementId: UuidSchema, linkId: UuidSchema, idempotencyKey: UuidSchema,
  sourcePhotoId: UuidSchema, candidatePhotoId: UuidSchema,
  sourceDrawingDocumentId: UuidSchema, candidateDrawingDocumentId: UuidSchema,
  sourceSnapshotSha256: Sha256Schema, expectedTopoVersion: Version,
  drawingRevisionId: UuidSchema,
}).strict().superRefine((value, context) => {
  if (value.sourcePhotoId === value.candidatePhotoId ||
      value.sourceDrawingDocumentId === value.candidateDrawingDocumentId) context.addIssue({
    code: "custom", message: "replacement must use a new photo and drawing" });
});
export type CatalogPhotoReplacementRequest = z.infer<typeof CatalogPhotoReplacementRequestSchema>;

const ProblemEvidenceSchema = z.object({
  sourceProblemId: UuidSchema, candidateProblemId: UuidSchema,
  stableCode: z.string().regex(/^R[0-9]{3,}$/u),
  semanticLayerId: UuidSchema, drawpileLayerId: z.string().regex(/^[1-9][0-9]{0,7}$/u),
  catalogEntityId: UuidSchema, expectedCatalogVersion: Version,
  problemName: z.string().trim().min(1).max(240).nullable(),
  grade: z.object({ system: z.string().min(1).max(50), value: z.string().min(1).max(50) }).strict().nullable(),
  description: z.string().trim().min(1).max(10_000),
  characteristics: z.array(CatalogCharacteristicV3Schema).max(3),
  verifiedPixelCount: z.number().int().positive().safe(),
}).strict();
export const RockdevPhotoReplacementEvidenceSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal(ROCKDEV_PHOTO_REPLACEMENT_EVIDENCE_V1_CONTRACT),
  requestId: UuidSchema, replacementId: UuidSchema, requestSha256: Sha256Schema,
  sourceSnapshotSha256: Sha256Schema, sourcePhotoId: UuidSchema,
  candidatePhotoId: UuidSchema, sourceDrawingDocumentId: UuidSchema,
  candidateDrawingDocumentId: UuidSchema,
  photo: CatalogRockdevPhotoCopySourceSchema,
  render: z.object({ drawingRevisionId: UuidSchema, revisionNumber: Version,
    verifiedAt: IsoDateTimeSchema, source: CatalogDrawpileRevisionCopySourceSchema }).strict(),
  problems: z.array(ProblemEvidenceSchema).min(1).max(500),
  generatedAt: IsoDateTimeSchema, expiresAt: IsoDateTimeSchema, evidenceSha256: Sha256Schema,
}).strict().superRefine((value, context) => {
  if (value.photo.protectedPhotoId !== value.candidatePhotoId ||
      value.render.drawingRevisionId !== value.render.source.drawingRevisionId ||
      value.render.source.drawingDocumentId !== value.candidateDrawingDocumentId ||
      value.problems.length !== new Set(value.problems.map((item) => item.sourceProblemId)).size ||
      value.problems.length !== new Set(value.problems.map((item) => item.candidateProblemId)).size ||
      value.problems.length !== new Set(value.problems.map((item) => item.catalogEntityId)).size ||
      value.problems.length !== new Set(value.problems.map((item) => item.stableCode)).size) context.addIssue({
    code: "custom", message: "photo replacement evidence has inconsistent identities" });
});
export type RockdevPhotoReplacementEvidence = z.infer<typeof RockdevPhotoReplacementEvidenceSchema>;

export const CatalogPhotoReplacementReceiptSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal(CATALOG_PHOTO_REPLACEMENT_V1_CONTRACT),
  replacementId: UuidSchema, linkId: UuidSchema, requestSha256: Sha256Schema,
  topoEntityId: UuidSchema, topoVersion: Version, sourcePhotoId: UuidSchema,
  candidatePhotoId: UuidSchema, candidateDrawingDocumentId: UuidSchema,
  drawingRevisionId: UuidSchema, photoAssetId: UuidSchema, renderAssetId: UuidSchema,
  photoCopyReceiptSha256: Sha256Schema, renderCopyReceiptSha256: Sha256Schema,
  problems: z.array(z.object({ sourceProblemId: UuidSchema, candidateProblemId: UuidSchema,
    catalogEntityId: UuidSchema, catalogVersion: Version, stableCode: z.string().regex(/^R[0-9]{3,}$/u) }).strict()).min(1).max(500),
  publishedAt: IsoDateTimeSchema, replayed: z.boolean(),
}).strict();
export type CatalogPhotoReplacementReceipt = z.infer<typeof CatalogPhotoReplacementReceiptSchema>;
