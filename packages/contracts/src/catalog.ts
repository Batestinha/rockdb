import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const CatalogProposalSourceSchema = z.enum(["CLIMBING_INGEST", "ROCKDEV"]);
export type CatalogProposalSource = z.infer<typeof CatalogProposalSourceSchema>;
export const CatalogProposalStateSchema = z.enum([
  "SUBMITTED",
  "IN_REVIEW",
  "CHANGES_REQUESTED",
  "ACCEPTED",
  "REJECTED",
  "WITHDRAWN",
]);
export type CatalogProposalState = z.infer<typeof CatalogProposalStateSchema>;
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

export const CatalogPublicationEntityDecisionSchema = z.discriminatedUnion("action", [
  z.object({ localRef: NonEmptyIdentifierSchema, action: z.literal("CREATE") }).strict(),
  z
    .object({
      localRef: NonEmptyIdentifierSchema,
      action: z.enum(["UPDATE", "MERGE"]),
      targetEntityId: UuidSchema,
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
]);

const CatalogPublicationBodyFields = {
  reason: z.string().trim().min(1).max(10_000),
  decisions: z.array(CatalogPublicationEntityDecisionSchema).min(1).max(1_000),
} as const;

function requireUniqueCatalogPublicationDecisionRefs(
  request: { decisions: Array<{ localRef: string }> },
  context: z.RefinementCtx,
): void {
  const localRefs = new Set<string>();
  request.decisions.forEach((decision, index) => {
    if (localRefs.has(decision.localRef)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["decisions", index, "localRef"],
        message: "each proposal localRef must have exactly one publication decision",
      });
    }
    localRefs.add(decision.localRef);
  });
}

export const CatalogPublicationBodySchema = z
  .object(CatalogPublicationBodyFields)
  .strict()
  .superRefine(requireUniqueCatalogPublicationDecisionRefs);
export type CatalogPublicationBody = z.infer<typeof CatalogPublicationBodySchema>;

export const CatalogPublicationRequestSchema = z
  .object({ proposalId: UuidSchema, ...CatalogPublicationBodyFields })
  .strict()
  .superRefine(requireUniqueCatalogPublicationDecisionRefs);
export type CatalogPublicationRequest = z.infer<typeof CatalogPublicationRequestSchema>;

export const CatalogPublicationResponseSchema = z
  .object({
    proposalId: UuidSchema,
    created: z.boolean(),
    entities: z
      .array(
        z
          .object({
            localRef: NonEmptyIdentifierSchema,
            entityId: UuidSchema,
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(1_000),
  })
  .strict();
export type CatalogPublicationResponse = z.infer<typeof CatalogPublicationResponseSchema>;

export const CatalogProposalReviewSortSchema = z.enum([
  "SUBMITTED",
  "UPDATED",
  "SOURCE",
  "STATE",
]);
export type CatalogProposalReviewSort = z.infer<typeof CatalogProposalReviewSortSchema>;

export const CatalogProposalChangeCountsSchema = z
  .object({
    total: z.number().int().positive().max(1_000),
    places: z.number().int().nonnegative().max(1_000),
    problems: z.number().int().nonnegative().max(1_000),
    topos: z.number().int().nonnegative().max(1_000),
  })
  .strict()
  .superRefine((counts, context) => {
    if (counts.places + counts.problems + counts.topos !== counts.total) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "typed proposal change counts must equal the total",
      });
    }
  });
export type CatalogProposalChangeCounts = z.infer<typeof CatalogProposalChangeCountsSchema>;

export const CatalogProposalReviewSummarySchema = z
  .object({
    id: UuidSchema,
    sourceSystem: CatalogProposalSourceSchema,
    sourceRecordId: NonEmptyIdentifierSchema,
    sourceVersion: NonEmptyIdentifierSchema,
    state: CatalogProposalStateSchema,
    title: z.string().trim().min(1).max(240),
    payloadSha256: Sha256Schema,
    submittedBy: z
      .object({ userId: UuidSchema, displayName: z.string().trim().min(1).max(240) })
      .strict(),
    submittedAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    changes: CatalogProposalChangeCountsSchema,
    evidenceCount: z.number().int().positive().max(1_000),
  })
  .strict();
export type CatalogProposalReviewSummary = z.infer<typeof CatalogProposalReviewSummarySchema>;

export const CatalogProposalReviewPageSchema = z
  .object({
    proposals: z.array(CatalogProposalReviewSummarySchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(100),
    offset: z.number().int().nonnegative(),
  })
  .strict();
export type CatalogProposalReviewPage = z.infer<typeof CatalogProposalReviewPageSchema>;

export const CatalogProposalDecisionKindSchema = z.enum([
  "CREATE",
  "UPDATE",
  "MERGE",
  "REQUEST_CHANGES",
  "REJECT",
]);

export const CatalogProposalReviewDecisionSchema = z
  .object({
    id: UuidSchema,
    decision: CatalogProposalDecisionKindSchema,
    decidedBy: z
      .object({ userId: UuidSchema, displayName: z.string().trim().min(1).max(240) })
      .strict(),
    reason: z.string().trim().min(1).max(10_000),
    decidedAt: IsoDateTimeSchema,
    localRef: NonEmptyIdentifierSchema.optional(),
    catalogEntityId: UuidSchema.optional(),
    catalogVersion: z.number().int().positive().optional(),
    requestSha256: Sha256Schema.optional(),
    idempotencyKey: NonEmptyIdentifierSchema.optional(),
  })
  .strict();
export type CatalogProposalReviewDecision = z.infer<
  typeof CatalogProposalReviewDecisionSchema
>;

export const CatalogProposalReferencedEntitySchema = z
  .object({
    id: UuidSchema,
    entityKind: z.enum(["PLACE", "PROBLEM", "TOPO"]),
    placeKind: CatalogPlaceKindSchema.optional(),
    name: z.string().trim().min(1).max(240).optional(),
    visibility: CatalogVisibilitySchema,
    state: z.enum(["PUBLISHED", "RETIRED"]),
    currentVersion: z.number().int().positive(),
  })
  .strict();
export type CatalogProposalReferencedEntity = z.infer<
  typeof CatalogProposalReferencedEntitySchema
>;

export const CatalogProposalPublicationResultSchema = z
  .object({
    requestSha256: Sha256Schema,
    resultSha256: Sha256Schema,
    publishedBy: z
      .object({ userId: UuidSchema, displayName: z.string().trim().min(1).max(240) })
      .strict(),
    publishedAt: IsoDateTimeSchema,
    entities: z
      .array(
        z
          .object({
            localRef: NonEmptyIdentifierSchema,
            entityId: UuidSchema,
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(1_000),
  })
  .strict();
export type CatalogProposalPublicationResult = z.infer<
  typeof CatalogProposalPublicationResultSchema
>;

export const CatalogProposalReviewDetailSchema = z
  .object({
    proposal: CatalogProposalReviewSummarySchema,
    envelope: CatalogProposalEnvelopeV1Schema,
    referencedCatalogEntities: z.array(CatalogProposalReferencedEntitySchema).max(3_000),
    decisions: z.array(CatalogProposalReviewDecisionSchema).max(2_000),
    publication: CatalogProposalPublicationResultSchema.optional(),
  })
  .strict();
export type CatalogProposalReviewDetail = z.infer<typeof CatalogProposalReviewDetailSchema>;

export const CatalogProposalDispositionRequestSchema = z
  .object({
    decision: z.enum(["REQUEST_CHANGES", "REJECT"]),
    reason: z.string().trim().min(1).max(10_000),
    idempotencyKey: NonEmptyIdentifierSchema,
  })
  .strict();
export type CatalogProposalDispositionRequest = z.infer<
  typeof CatalogProposalDispositionRequestSchema
>;

export const CatalogProposalDispositionResponseSchema = z
  .object({
    proposalId: UuidSchema,
    state: z.enum(["CHANGES_REQUESTED", "REJECTED"]),
    decisionId: UuidSchema,
    requestSha256: Sha256Schema,
    created: z.boolean(),
  })
  .strict();
export type CatalogProposalDispositionResponse = z.infer<
  typeof CatalogProposalDispositionResponseSchema
>;

export const CatalogReadEntityKindSchema = z.enum(["PLACE", "PROBLEM"]);
export const CatalogSearchSortSchema = z.enum(["RELEVANCE", "NAME", "KIND", "GRADE", "UPDATED"]);
export const CatalogSortDirectionSchema = z.enum(["ASC", "DESC"]);
export type CatalogReadEntityKind = z.infer<typeof CatalogReadEntityKindSchema>;
export type CatalogSearchSort = z.infer<typeof CatalogSearchSortSchema>;
export type CatalogSortDirection = z.infer<typeof CatalogSortDirectionSchema>;

export const CatalogBreadcrumbSchema = z
  .object({
    id: UuidSchema,
    placeKind: CatalogPlaceKindSchema,
    name: z.string().min(1),
  })
  .strict();
export type CatalogBreadcrumb = z.infer<typeof CatalogBreadcrumbSchema>;

export const CatalogSearchResultSchema = z
  .object({
    id: UuidSchema,
    entityKind: CatalogReadEntityKindSchema,
    placeKind: CatalogPlaceKindSchema.optional(),
    name: z.string().min(1),
    parentId: UuidSchema.optional(),
    ancestors: z.array(CatalogBreadcrumbSchema),
    gradeSystem: z.string().min(1).optional(),
    gradeValue: z.string().min(1).optional(),
    summary: z.string().min(1).optional(),
    visibility: CatalogVisibilitySchema,
    version: z.number().int().positive(),
    updatedAt: IsoDateTimeSchema,
    rank: z.number().nonnegative(),
  })
  .strict();
export type CatalogSearchResult = z.infer<typeof CatalogSearchResultSchema>;

export const CatalogSearchPageSchema = z
  .object({
    results: z.array(CatalogSearchResultSchema),
    total: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
  })
  .strict();
export type CatalogSearchPage = z.infer<typeof CatalogSearchPageSchema>;

export const CatalogTreeNodeSchema = z
  .object({
    id: UuidSchema,
    entityKind: CatalogReadEntityKindSchema,
    placeKind: CatalogPlaceKindSchema.optional(),
    name: z.string().min(1),
    parentId: UuidSchema.optional(),
    gradeSystem: z.string().min(1).optional(),
    gradeValue: z.string().min(1).optional(),
    visibility: CatalogVisibilitySchema,
    version: z.number().int().positive(),
    updatedAt: IsoDateTimeSchema,
    childCount: z.number().int().nonnegative(),
  })
  .strict();
export type CatalogTreeNode = z.infer<typeof CatalogTreeNodeSchema>;
