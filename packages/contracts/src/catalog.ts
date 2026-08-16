import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const CatalogProposalSourceSchema = z.enum(["CLIMBING_INGEST", "ROCKDEV"]);
export const CatalogPlaceKindSchema = z.enum([
  "REGION",
  "AREA",
  "CRAG",
  "SECTOR",
  "BOULDER",
]);
export const CatalogVisibilitySchema = z.enum(["PRIVATE", "MEMBERS", "PUBLIC"]);

const CatalogEntityReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("SOURCE"), localRef: NonEmptyIdentifierSchema }).strict(),
  z.object({ kind: z.literal("CATALOG"), catalogEntityId: UuidSchema }).strict(),
]);

const PlaceChangeSchema = z
  .object({
    entityKind: z.literal("PLACE"),
    localRef: NonEmptyIdentifierSchema,
    targetCatalogEntityId: UuidSchema.optional(),
    baseCatalogVersion: z.number().int().positive().optional(),
    placeKind: CatalogPlaceKindSchema,
    parent: CatalogEntityReferenceSchema.optional(),
    name: z.string().trim().min(1).max(240),
    aliases: z.array(z.string().trim().min(1).max(240)).max(50).default([]),
    location: GeoJsonPointSchema.optional(),
    visibility: CatalogVisibilitySchema,
  })
  .strict()
  .superRefine((change, context) => {
    if ((change.targetCatalogEntityId === undefined) !== (change.baseCatalogVersion === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "targetCatalogEntityId and baseCatalogVersion must be supplied together",
      });
    }
  });

const ProblemChangeSchema = z
  .object({
    entityKind: z.literal("PROBLEM"),
    localRef: NonEmptyIdentifierSchema,
    targetCatalogEntityId: UuidSchema.optional(),
    baseCatalogVersion: z.number().int().positive().optional(),
    boulder: CatalogEntityReferenceSchema,
    name: z.string().trim().min(1).max(240),
    gradeSystem: z.string().trim().min(1).max(50).optional(),
    gradeValue: z.string().trim().min(1).max(50).optional(),
    description: z.string().trim().max(10_000).optional(),
    visibility: CatalogVisibilitySchema,
  })
  .strict()
  .superRefine((change, context) => {
    if ((change.targetCatalogEntityId === undefined) !== (change.baseCatalogVersion === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "targetCatalogEntityId and baseCatalogVersion must be supplied together",
      });
    }
  });

const TopoChangeSchema = z
  .object({
    entityKind: z.literal("TOPO"),
    localRef: NonEmptyIdentifierSchema,
    targetCatalogEntityId: UuidSchema.optional(),
    baseCatalogVersion: z.number().int().positive().optional(),
    photoBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    exportBundleSha256: Sha256Schema,
    drawingDocumentId: UuidSchema,
    drawingExportBundleId: UuidSchema,
    lines: z
      .array(
        z
          .object({
            problem: CatalogEntityReferenceSchema,
            layerId: NonEmptyIdentifierSchema,
            label: z.string().trim().min(1).max(120),
          })
          .strict(),
      )
      .min(1),
  })
  .strict()
  .superRefine((change, context) => {
    if ((change.targetCatalogEntityId === undefined) !== (change.baseCatalogVersion === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "targetCatalogEntityId and baseCatalogVersion must be supplied together",
      });
    }
  });

export const CatalogProposalChangeSchema = z.union([
  PlaceChangeSchema,
  ProblemChangeSchema,
  TopoChangeSchema,
]);

export const CatalogProvenanceSchema = z
  .object({
    kind: z.enum(["SOURCE_DOCUMENT", "FIELD_OBSERVATION", "DRAWING_EXPORT"]),
    reference: NonEmptyIdentifierSchema,
    citation: z.string().trim().min(1).max(2_000).optional(),
    observedAt: IsoDateTimeSchema.optional(),
  })
  .strict();

export const CatalogProposalEnvelopeV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    sourceSystem: CatalogProposalSourceSchema,
    sourceRecordId: NonEmptyIdentifierSchema,
    sourceVersion: NonEmptyIdentifierSchema,
    idempotencyKey: NonEmptyIdentifierSchema,
    submittedByUserId: UuidSchema,
    changes: z.array(CatalogProposalChangeSchema).min(1).max(1_000),
    provenance: z.array(CatalogProvenanceSchema).min(1).max(1_000),
  })
  .strict();
export type CatalogProposalEnvelopeV1 = z.infer<typeof CatalogProposalEnvelopeV1Schema>;

export const CatalogSearchResultSchema = z
  .object({
    id: UuidSchema,
    entityKind: z.enum(["PLACE", "PROBLEM"]),
    placeKind: CatalogPlaceKindSchema.optional(),
    name: z.string().min(1),
    parentId: UuidSchema.optional(),
    visibility: CatalogVisibilitySchema,
    version: z.number().int().positive(),
    rank: z.number(),
  })
  .strict();
export type CatalogSearchResult = z.infer<typeof CatalogSearchResultSchema>;

export const CatalogTreeNodeSchema = z
  .object({
    id: UuidSchema,
    placeKind: CatalogPlaceKindSchema,
    name: z.string().min(1),
    parentId: UuidSchema.optional(),
    visibility: CatalogVisibilitySchema,
    version: z.number().int().positive(),
    hasChildren: z.boolean(),
  })
  .strict();
export type CatalogTreeNode = z.infer<typeof CatalogTreeNodeSchema>;
