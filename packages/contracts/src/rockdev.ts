import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const RockdevSiteStateSchema = z.enum([
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
]);
export type RockdevSiteState = z.infer<typeof RockdevSiteStateSchema>;

export const MerginEntityKindSchema = z.enum([
  "AREA",
  "SITE",
  "BOULDER",
  "PHOTO_SUBMISSION",
]);
export type MerginEntityKind = z.infer<typeof MerginEntityKindSchema>;

export const MerginAreaPayloadSchema = z
  .object({
    parentAreaFeatureId: UuidSchema.optional(),
    name: z.string().trim().min(1).max(240),
    observedAt: IsoDateTimeSchema,
  })
  .strict();
export type MerginAreaPayload = z.infer<typeof MerginAreaPayloadSchema>;

export const MerginSitePayloadSchema = z
  .object({
    areaFeatureId: UuidSchema.optional(),
    name: z.string().trim().min(1).max(240),
    location: GeoJsonPointSchema,
    state: RockdevSiteStateSchema,
    potential: z.number().int().min(1).max(3).optional(),
    transitionReason: z.string().trim().min(1).max(2_000).optional(),
    observedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((site, context) => {
    if (site.state === "SCOUTED" && site.potential === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "scouted sites require potential from 1 to 3",
      });
    }
    if (site.state !== "SCOUTED" && site.potential !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "potential is recorded on scouting observations only",
      });
    }
  });
export type MerginSitePayload = z.infer<typeof MerginSitePayloadSchema>;

export const MerginBoulderPayloadSchema = z
  .object({
    siteFeatureId: UuidSchema,
    name: z.string().trim().min(1).max(240),
    notes: z.string().trim().max(10_000).optional(),
    observedAt: IsoDateTimeSchema,
  })
  .strict();
export type MerginBoulderPayload = z.infer<typeof MerginBoulderPayloadSchema>;

export const MerginPhotoPayloadSchema = z
  .object({
    boulderFeatureId: UuidSchema,
    relativePath: z
      .string()
      .trim()
      .min(1)
      .max(1_000)
      .refine(
        (path) =>
          !path.startsWith("/") &&
          !path.includes("\\") &&
          path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."),
        "expected a normalized project-relative attachment path",
      ),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive(),
    mimeType: z.string().trim().min(1).max(255),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    capturedAt: IsoDateTimeSchema,
  })
  .strict();
export type MerginPhotoPayload = z.infer<typeof MerginPhotoPayloadSchema>;

export const MerginAreaUpsertSchema = z
  .object({
    operation: z.literal("UPSERT"),
    entityKind: z.literal("AREA"),
    featureId: UuidSchema,
    payload: MerginAreaPayloadSchema,
  })
  .strict();
export type MerginAreaUpsert = z.infer<typeof MerginAreaUpsertSchema>;
export const MerginSiteUpsertSchema = z
  .object({
    operation: z.literal("UPSERT"),
    entityKind: z.literal("SITE"),
    featureId: UuidSchema,
    payload: MerginSitePayloadSchema,
  })
  .strict();
export type MerginSiteUpsert = z.infer<typeof MerginSiteUpsertSchema>;
export const MerginBoulderUpsertSchema = z
  .object({
    operation: z.literal("UPSERT"),
    entityKind: z.literal("BOULDER"),
    featureId: UuidSchema,
    payload: MerginBoulderPayloadSchema,
  })
  .strict();
export type MerginBoulderUpsert = z.infer<typeof MerginBoulderUpsertSchema>;
export const MerginPhotoUpsertSchema = z
  .object({
    operation: z.literal("UPSERT"),
    entityKind: z.literal("PHOTO_SUBMISSION"),
    featureId: UuidSchema,
    payload: MerginPhotoPayloadSchema,
  })
  .strict();
export type MerginPhotoUpsert = z.infer<typeof MerginPhotoUpsertSchema>;

export const MerginUpsertChangeSchema = z.union([
  MerginAreaUpsertSchema,
  MerginSiteUpsertSchema,
  MerginBoulderUpsertSchema,
  MerginPhotoUpsertSchema,
]);
export type MerginUpsertChange = z.infer<typeof MerginUpsertChangeSchema>;

export const MerginDeleteChangeSchema = z
  .object({
    operation: z.literal("DELETE"),
    entityKind: MerginEntityKindSchema,
    featureId: UuidSchema,
  })
  .strict();
export type MerginDeleteChange = z.infer<typeof MerginDeleteChangeSchema>;

export const MerginFeatureChangeSchema = z.union([
  MerginUpsertChangeSchema,
  MerginDeleteChangeSchema,
]);
export type MerginFeatureChange = z.infer<typeof MerginFeatureChangeSchema>;

export const MerginChangesetEnvelopeV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: NonEmptyIdentifierSchema,
    projectVersion: z.number().int().nonnegative(),
    fieldSchemaVersion: NonEmptyIdentifierSchema,
    changesetSha256: Sha256Schema,
    merginAuthor: NonEmptyIdentifierSchema,
    changes: z.array(MerginFeatureChangeSchema).max(10_000),
  })
  .strict()
  .superRefine((envelope, context) => {
    const seen = new Set<string>();
    for (const [index, change] of envelope.changes.entries()) {
      const key = `${change.entityKind}:${change.featureId}`;
      if (seen.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["changes", index, "featureId"],
          message: "only one operation is allowed per entity kind and feature ID",
        });
      }
      seen.add(key);
    }
  });
export type MerginChangesetEnvelopeV1 = z.infer<typeof MerginChangesetEnvelopeV1Schema>;

export const RockdevPhotoUploadIntentRequestSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    byteSize: z.number().int().positive(),
    mimeType: z.string().trim().min(1).max(255),
    sha256: Sha256Schema,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    capturedAt: IsoDateTimeSchema,
  })
  .strict();
export type RockdevPhotoUploadIntentRequest = z.infer<
  typeof RockdevPhotoUploadIntentRequestSchema
>;

export const RockdevPhotoUploadIntentResponseSchema = z
  .object({
    uploadId: UuidSchema,
    stagedObjectKey: NonEmptyIdentifierSchema,
    uploadUrl: z.string().url(),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type RockdevPhotoUploadIntentResponse = z.infer<
  typeof RockdevPhotoUploadIntentResponseSchema
>;

export const RockdevPhotoUploadCompletionRequestSchema = z.object({}).strict();
export type RockdevPhotoUploadCompletionRequest = z.infer<
  typeof RockdevPhotoUploadCompletionRequestSchema
>;

export const RockdevPhotoUploadCompletionResponseSchema = z
  .object({
    uploadId: UuidSchema,
    photoId: UuidSchema,
    blobSha256: Sha256Schema,
    completedAt: IsoDateTimeSchema,
  })
  .strict();
export type RockdevPhotoUploadCompletionResponse = z.infer<
  typeof RockdevPhotoUploadCompletionResponseSchema
>;

export const RockdevPhotoDeleteRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(2_000) })
  .strict();
export type RockdevPhotoDeleteRequest = z.infer<typeof RockdevPhotoDeleteRequestSchema>;

export const RockdevTopoStartRequestSchema = z
  .object({ expectedBackgroundPixelSha256: Sha256Schema })
  .strict();
export type RockdevTopoStartRequest = z.infer<typeof RockdevTopoStartRequestSchema>;

export const DrawpileProvisioningContractV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    drawingDocumentId: UuidSchema,
    photoId: UuidSchema,
    backgroundBlobId: UuidSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    sessionAlias: z.string().regex(/^topo-[0-9a-f]{19}$/u),
    adminDescription: z.string().min(1).max(2_000),
    adminDescriptionSha256: Sha256Schema,
    resetThreshold: z.literal(0),
    photoLayer: z
      .object({
        role: z.literal("PHOTO"),
        position: z.literal("BOTTOM"),
        writePolicy: z.literal("OPERATOR_ONLY"),
      })
      .strict(),
    routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    annotationPolicy: z.literal("REJECT_AT_EXPORT"),
    putImagePolicy: z.literal("OPERATOR_ONLY"),
  })
  .strict();
export type DrawpileProvisioningContractV1 = z.infer<
  typeof DrawpileProvisioningContractV1Schema
>;

export const DrawpileHistoryIndexSchema = z
  .object({
    sessionUlid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
    resetStartId: z.number().int().min(0).max(4_294_967_295),
    historyPosition: z.number().int().min(0).max(4_294_967_295),
  })
  .strict();
export type DrawpileHistoryIndex = z.infer<typeof DrawpileHistoryIndexSchema>;

export const RockdevTopoStartResponseSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    photoBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    provisioningIdempotencyKey: NonEmptyIdentifierSchema,
    bootstrapContract: DrawpileProvisioningContractV1Schema,
    bootstrapContractSha256: Sha256Schema,
    state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
  })
  .strict();
export type RockdevTopoStartResponse = z.infer<typeof RockdevTopoStartResponseSchema>;

export const RockdevLineCreateRequestSchema = z
  .object({
    label: z.string().trim().min(1).max(120),
    problemName: z.string().trim().min(1).max(240),
    gradeSystem: z.string().trim().min(1).max(50).optional(),
    gradeValue: z.string().trim().min(1).max(50).optional(),
    description: z.string().trim().max(10_000).optional(),
    targetCatalogEntityId: UuidSchema.optional(),
    baseCatalogVersion: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((line, context) => {
    if ((line.targetCatalogEntityId === undefined) !== (line.baseCatalogVersion === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "targetCatalogEntityId and baseCatalogVersion must be supplied together",
      });
    }
  });
export type RockdevLineCreateRequest = z.infer<typeof RockdevLineCreateRequestSchema>;

export const RockdevLineCreateResponseSchema = z
  .object({
    lineId: UuidSchema,
    stableCode: NonEmptyIdentifierSchema,
    semanticLayerId: UuidSchema,
  })
  .strict();
export type RockdevLineCreateResponse = z.infer<typeof RockdevLineCreateResponseSchema>;

export const RockdevDrawingExportRequestSchema = z.object({}).strict();
export type RockdevDrawingExportRequest = z.infer<typeof RockdevDrawingExportRequestSchema>;

export const RockdevDrawingExportResponseSchema = z
  .object({
    exportJobId: UuidSchema,
    state: z.enum(["QUEUED", "RUNNING", "VERIFYING", "SUCCEEDED", "FAILED", "CANCELLED"]),
  })
  .strict();
export type RockdevDrawingExportResponse = z.infer<typeof RockdevDrawingExportResponseSchema>;

export const RockdevPromotionBlockerCodeSchema = z.enum([
  "SITE_BUSTED",
  "SITE_STATE_NOT_DEVELOPMENT",
  "NO_BOULDERS",
  "INVALID_HIERARCHY",
  "INVALID_KIND_MAPPING",
  "DELETED_MEDIA_INCLUDED",
  "TOPO_EXPORT_UNVERIFIED",
  "LINE_METADATA_INCOMPLETE",
]);

export const RockdevPromotionReadinessResponseSchema = z
  .object({
    siteId: UuidSchema,
    aggregateRevision: z.number().int().positive(),
    ready: z.boolean(),
    blockers: z
      .array(
        z
          .object({
            code: RockdevPromotionBlockerCodeSchema,
            entityId: UuidSchema.optional(),
            detail: z.string().trim().min(1).max(2_000),
          })
          .strict(),
      )
      .max(1_000),
  })
  .strict()
  .superRefine((readiness, context) => {
    if (readiness.ready === (readiness.blockers.length > 0)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["blockers"],
        message: "ready must be true exactly when there are no blockers",
      });
    }
  });
export type RockdevPromotionReadinessResponse = z.infer<
  typeof RockdevPromotionReadinessResponseSchema
>;

export const RockdevCatalogProposalRequestSchema = z
  .object({
    expectedAggregateRevision: z.number().int().positive(),
    visibility: z.enum(["PRIVATE", "MEMBERS", "PUBLIC"]),
  })
  .strict();
export type RockdevCatalogProposalRequest = z.infer<
  typeof RockdevCatalogProposalRequestSchema
>;

export const RockdevCatalogProposalResponseSchema = z
  .object({
    snapshotId: UuidSchema,
    snapshotSha256: Sha256Schema,
    aggregateRevision: z.number().int().positive(),
    catalogProposalId: UuidSchema,
    idempotencyKey: NonEmptyIdentifierSchema,
    promotionState: z.enum(["SUBMITTED", "CHANGES_REQUESTED", "PUBLISHED"]),
  })
  .strict();
export type RockdevCatalogProposalResponse = z.infer<
  typeof RockdevCatalogProposalResponseSchema
>;

export const RockdevSiteSourceSchema = z.enum(["DIRECT", "MERGIN"]);
export type RockdevSiteSource = z.infer<typeof RockdevSiteSourceSchema>;

export const RockdevSiteRecordSchema = z
  .object({
    id: UuidSchema,
    name: z.string().trim().min(1).max(240),
    location: GeoJsonPointSchema,
    state: RockdevSiteStateSchema,
    potential: z.number().int().min(1).max(3).optional(),
    stateVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    aggregateRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    source: RockdevSiteSourceSchema,
    acceptsNewBoulderMedia: z.boolean(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((site, context) => {
    if ((site.state === "SCOUTED") !== (site.potential !== undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "potential is present exactly for scouted sites",
      });
    }
    if (site.acceptsNewBoulderMedia !== (site.state !== "BUSTED")) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["acceptsNewBoulderMedia"],
        message: "busted sites cannot accept new boulder media",
      });
    }
  });
export type RockdevSiteRecord = z.infer<typeof RockdevSiteRecordSchema>;

export const RockdevSiteBoundsSchema = z
  .object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-90).max(90),
    east: z.number().min(-180).max(180),
    north: z.number().min(-90).max(90),
  })
  .strict()
  .superRefine((bounds, context) => {
    if (bounds.west >= bounds.east) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["east"],
        message: "east must be greater than west",
      });
    }
    if (bounds.south >= bounds.north) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["north"],
        message: "north must be greater than south",
      });
    }
  });
export type RockdevSiteBounds = z.infer<typeof RockdevSiteBoundsSchema>;

export const RockdevSiteListRequestSchema = z
  .object({
    query: z.string().trim().max(240).default(""),
    state: RockdevSiteStateSchema.optional(),
    bounds: RockdevSiteBoundsSchema.optional(),
    limit: z.number().int().min(1).max(200).default(100),
    offset: z.number().int().min(0).max(100_000).default(0),
  })
  .strict();
export type RockdevSiteListRequest = z.infer<typeof RockdevSiteListRequestSchema>;

export const RockdevSiteCapabilitiesSchema = z
  .object({
    canCreate: z.boolean(),
    canTransition: z.boolean(),
  })
  .strict();
export type RockdevSiteCapabilities = z.infer<typeof RockdevSiteCapabilitiesSchema>;

export const RockdevSiteListResponseSchema = z
  .object({
    sites: z.array(RockdevSiteRecordSchema).max(200),
    total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    limit: z.number().int().min(1).max(200),
    offset: z.number().int().min(0).max(100_000),
    capabilities: RockdevSiteCapabilitiesSchema,
  })
  .strict();
export type RockdevSiteListResponse = z.infer<typeof RockdevSiteListResponseSchema>;

export const RockdevSiteCreateRequestSchema = z
  .object({
    mutationId: UuidSchema,
    name: z.string().trim().min(1).max(240),
    location: GeoJsonPointSchema,
  })
  .strict();
export type RockdevSiteCreateRequest = z.infer<typeof RockdevSiteCreateRequestSchema>;

export const RockdevSiteTransitionRequestSchema = z
  .object({
    mutationId: UuidSchema,
    expectedStateVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    state: RockdevSiteStateSchema,
    potential: z.number().int().min(1).max(3).optional(),
    reason: z.string().trim().min(1).max(2_000),
    observedAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((transition, context) => {
    if (transition.state === "SCOUTED" && transition.potential === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "scouted transitions require potential from 1 to 3",
      });
    }
    if (transition.state !== "SCOUTED" && transition.potential !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["potential"],
        message: "potential applies only to scouted transitions",
      });
    }
  });
export type RockdevSiteTransitionRequest = z.infer<
  typeof RockdevSiteTransitionRequestSchema
>;

export const RockdevSiteMutationResponseSchema = z
  .object({
    site: RockdevSiteRecordSchema,
    replayed: z.boolean(),
  })
  .strict();
export type RockdevSiteMutationResponse = z.infer<
  typeof RockdevSiteMutationResponseSchema
>;
