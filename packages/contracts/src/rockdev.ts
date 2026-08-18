import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import {
  CatalogProposalEnvelopeV1Schema,
  CatalogProposalStateSchema,
  CatalogVisibilitySchema,
} from "./catalog.js";

export const RockdevSiteStateSchema = z.enum([
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
]);
export type RockdevSiteState = z.infer<typeof RockdevSiteStateSchema>;

export const RockdevProtectedPhotoMimeTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
export type RockdevProtectedPhotoMimeType = z.infer<
  typeof RockdevProtectedPhotoMimeTypeSchema
>;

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

const PROJECT_RELATIVE_ATTACHMENT_PATH_MESSAGE =
  "expected a normalized project-relative attachment path";

export const ProjectRelativeAttachmentPathSchema = z
  .string()
  .min(1)
  .max(1_000)
  .refine(
    (path) =>
      path === path.trim() &&
      !/[\u0000-\u001f\u007f-\u009f]/u.test(path) &&
      !path.includes(":") &&
      !path.startsWith("/") &&
      !path.startsWith("\\") &&
      !path.includes("\\") &&
      !path.includes("?") &&
      !path.includes("#") &&
      !/%[0-9A-Fa-f]{2}/u.test(path) &&
      path
        .split("/")
        .every((segment) => segment !== "" && segment !== "." && segment !== ".."),
    PROJECT_RELATIVE_ATTACHMENT_PATH_MESSAGE,
  );
export type ProjectRelativeAttachmentPath = z.infer<
  typeof ProjectRelativeAttachmentPathSchema
>;

export const MerginPhotoPayloadSchema = z
  .object({
    boulderFeatureId: UuidSchema,
    relativePath: ProjectRelativeAttachmentPathSchema,
    sha256: Sha256Schema.optional(),
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    mimeType: RockdevProtectedPhotoMimeTypeSchema.optional(),
    width: z.number().int().positive().max(2_147_483_647).optional(),
    height: z.number().int().positive().max(2_147_483_647).optional(),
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
    mutationId: UuidSchema,
    fileName: z.string().trim().min(1).max(255),
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    sha256: Sha256Schema,
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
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
    uploadMethod: z.literal("PUT"),
    requiredHeaders: z.record(z.string().min(1).max(200), z.string().min(1).max(2_000)),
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

export const DrawpileProvisioningContractV2Schema = z
  .object({
    schemaVersion: z.literal(2),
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
        locked: z.literal(true),
      })
      .strict(),
    routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    annotationPolicy: z.literal("REJECT_AT_EXPORT"),
    putImagePolicy: z.literal("OPERATOR_ONLY"),
  })
  .strict();
export type DrawpileProvisioningContractV2 = z.infer<
  typeof DrawpileProvisioningContractV2Schema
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
    created: z.boolean(),
    photoBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    provisioningIdempotencyKey: NonEmptyIdentifierSchema,
    bootstrapContract: DrawpileProvisioningContractV2Schema,
    bootstrapContractSha256: Sha256Schema,
    state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
    drawpileSessionUlid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u).optional(),
  })
  .strict();
export type RockdevTopoStartResponse = z.infer<typeof RockdevTopoStartResponseSchema>;

export const RockdevLineCreateRequestSchema = z
  .object({
    mutationId: UuidSchema,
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
    replayed: z.boolean(),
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
  "PHOTO_NOT_PROTECTED",
  "TOPO_EXPORT_UNVERIFIED",
  "LINE_METADATA_INCOMPLETE",
  "PROPOSAL_TOO_LARGE",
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

export const RockdevPromotionSnapshotRequestSchema = z
  .object({
    expectedAggregateRevision: z.number().int().positive(),
    visibility: CatalogVisibilitySchema,
  })
  .strict();
export type RockdevPromotionSnapshotRequest = z.infer<
  typeof RockdevPromotionSnapshotRequestSchema
>;

const RockdevPromotionEvidenceSchema = z
  .object({
    areaIds: z.array(UuidSchema).max(100),
    boulders: z
      .array(
        z
          .object({
            id: UuidSchema,
            photoIds: z.array(UuidSchema).max(1_000),
          })
          .strict(),
      )
      .max(2_000),
    photos: z
      .array(
        z
          .object({
            id: UuidSchema,
            blobId: UuidSchema,
            blobSha256: Sha256Schema,
            canonicalPixelSha256: Sha256Schema,
            drawingDocumentId: UuidSchema.optional(),
          })
          .strict(),
      )
      .max(5_000),
    exports: z
      .array(
        z
          .object({
            id: UuidSchema,
            drawingDocumentId: UuidSchema,
            bundleSha256: Sha256Schema,
            manifestSha256: Sha256Schema,
            lineIds: z.array(UuidSchema).min(1).max(1_000),
          })
          .strict(),
      )
      .max(5_000),
  })
  .strict();

export const RockdevPromotionSnapshotPayloadV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("ROCKDEV_CATALOG_PROMOTION"),
    snapshotId: UuidSchema,
    siteId: UuidSchema,
    aggregateRevision: z.number().int().positive(),
    visibility: CatalogVisibilitySchema,
    reviewedByUserId: UuidSchema,
    evidence: RockdevPromotionEvidenceSchema,
    envelope: CatalogProposalEnvelopeV1Schema,
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (
      snapshot.envelope.sourceSystem !== "ROCKDEV" ||
      snapshot.envelope.submittedByUserId !== snapshot.reviewedByUserId ||
      snapshot.envelope.sourceRecordId !== `site:${snapshot.siteId}` ||
      snapshot.envelope.sourceVersion !==
        `aggregate:${snapshot.aggregateRevision}:visibility:${snapshot.visibility}` ||
      snapshot.envelope.idempotencyKey !== `rockdev-promotion:${snapshot.snapshotId}`
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["envelope"],
        message: "the embedded proposal identity must exactly match its reviewed Rockdev snapshot",
      });
    }
    if (
      snapshot.envelope.changes.some(
        (change) =>
          change.entityKind !== "TOPO" && change.visibility !== snapshot.visibility,
      )
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["envelope", "changes"],
        message: "every visibility-bearing change must match the reviewed visibility",
      });
    }
    for (const [path, values] of [
      ["areaIds", snapshot.evidence.areaIds],
      ["boulders", snapshot.evidence.boulders.map((boulder) => boulder.id)],
      ["photos", snapshot.evidence.photos.map((photo) => photo.id)],
      ["exports", snapshot.evidence.exports.map((bundle) => bundle.id)],
    ] as const) {
      if (new Set(values).size !== values.length) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["evidence", path],
          message: "promotion evidence identifiers must be unique",
        });
      }
    }
  });
export type RockdevPromotionSnapshotPayloadV1 = z.infer<
  typeof RockdevPromotionSnapshotPayloadV1Schema
>;

export const RockdevPromotionSnapshotResponseSchema = z
  .object({
    snapshotId: UuidSchema,
    snapshotSha256: Sha256Schema,
    aggregateRevision: z.number().int().positive(),
    visibility: CatalogVisibilitySchema,
    promotionState: z.literal("READY_FOR_REVIEW"),
    counts: z
      .object({
        areas: z.number().int().nonnegative(),
        boulders: z.number().int().nonnegative(),
        photos: z.number().int().nonnegative(),
        topos: z.number().int().nonnegative(),
        lines: z.number().int().nonnegative(),
        proposalChanges: z.number().int().positive(),
      })
      .strict(),
    created: z.boolean(),
  })
  .strict();
export type RockdevPromotionSnapshotResponse = z.infer<
  typeof RockdevPromotionSnapshotResponseSchema
>;

export const RockdevCatalogProposalRequestSchema = z
  .object({
    expectedSnapshotSha256: Sha256Schema,
    expectedAggregateRevision: z.number().int().positive(),
    visibility: CatalogVisibilitySchema,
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
    catalogState: CatalogProposalStateSchema,
    promotionState: z.literal("SUBMITTED"),
    replayed: z.boolean(),
  })
  .strict();
export type RockdevCatalogProposalResponse = z.infer<
  typeof RockdevCatalogProposalResponseSchema
>;

export const RockdevPromotionSnapshotStatusResponseSchema = z
  .object({
    snapshotId: UuidSchema,
    siteId: UuidSchema,
    snapshotSha256: Sha256Schema,
    aggregateRevision: z.number().int().positive(),
    visibility: CatalogVisibilitySchema,
    reviewedByUserId: UuidSchema,
    promotionState: z.enum([
      "READY_FOR_REVIEW",
      "SUBMITTED",
      "CHANGES_REQUESTED",
      "PUBLISHED",
    ]),
    createdAt: IsoDateTimeSchema,
    catalogProposal: z
      .object({
        id: UuidSchema,
        state: CatalogProposalStateSchema,
        submittedAt: IsoDateTimeSchema,
        publishedEntityIds: z.array(UuidSchema).max(1_000),
      })
      .strict()
      .optional(),
  })
  .strict();
export type RockdevPromotionSnapshotStatusResponse = z.infer<
  typeof RockdevPromotionSnapshotStatusResponseSchema
>;

export const RockdevPromotionSiteStatusResponseSchema = z
  .object({
    latestSnapshot: RockdevPromotionSnapshotStatusResponseSchema.optional(),
  })
  .strict();
export type RockdevPromotionSiteStatusResponse = z.infer<
  typeof RockdevPromotionSiteStatusResponseSchema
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
    canCurate: z.boolean(),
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

export const RockdevBoulderSourceSchema = z.enum(["DIRECT", "MERGIN"]);
export type RockdevBoulderSource = z.infer<typeof RockdevBoulderSourceSchema>;

export const RockdevPhotoSourceSchema = z.enum(["DIRECT", "MERGIN"]);
export type RockdevPhotoSource = z.infer<typeof RockdevPhotoSourceSchema>;

export const RockdevBoulderCreateRequestSchema = z
  .object({
    mutationId: UuidSchema,
    name: z.string().trim().min(1).max(240),
    notes: z.string().trim().max(10_000).optional(),
  })
  .strict();
export type RockdevBoulderCreateRequest = z.infer<
  typeof RockdevBoulderCreateRequestSchema
>;

export const RockdevTopoLineRecordSchema = z
  .object({
    id: UuidSchema,
    stableCode: z.string().regex(/^R[0-9]{3,}$/u),
    semanticLayerId: UuidSchema,
    drawpileLayerId: z.number().int().min(1).max(8_388_607).optional(),
    label: z.string().trim().min(1).max(120),
    problemName: z.string().trim().min(1).max(240),
    gradeSystem: z.string().trim().min(1).max(50).optional(),
    gradeValue: z.string().trim().min(1).max(50).optional(),
    description: z.string().trim().max(10_000).optional(),
    state: z.enum(["ACTIVE", "WITHDRAWN"]),
  })
  .strict();
export type RockdevTopoLineRecord = z.infer<typeof RockdevTopoLineRecordSchema>;

export const RockdevDrawingDocumentRecordSchema = z
  .object({
    id: UuidSchema,
    state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
    drawpileSessionUlid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u).optional(),
    lines: z.array(RockdevTopoLineRecordSchema).max(1_000),
  })
  .strict();
export type RockdevDrawingDocumentRecord = z.infer<
  typeof RockdevDrawingDocumentRecordSchema
>;

export const RockdevPhotoRecordSchema = z
  .object({
    id: UuidSchema,
    source: RockdevPhotoSourceSchema,
    blobSha256: Sha256Schema,
    canonicalPixelSha256: Sha256Schema,
    mimeType: RockdevProtectedPhotoMimeTypeSchema,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    capturedAt: IsoDateTimeSchema,
    frozen: z.boolean(),
    uploadedByCurrentUser: z.boolean(),
    canDelete: z.boolean(),
    canStartTopo: z.boolean(),
    drawing: RockdevDrawingDocumentRecordSchema.optional(),
  })
  .strict()
  .superRefine((photo, context) => {
    if (photo.drawing !== undefined && !photo.frozen) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["frozen"],
        message: "a photo with a drawing document must be frozen",
      });
    }
    if (photo.canStartTopo && photo.drawing !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["canStartTopo"],
        message: "an existing drawing document is opened rather than started again",
      });
    }
  });
export type RockdevPhotoRecord = z.infer<typeof RockdevPhotoRecordSchema>;

export const RockdevBoulderRecordSchema = z
  .object({
    id: UuidSchema,
    siteId: UuidSchema,
    name: z.string().trim().min(1).max(240),
    notes: z.string().trim().max(10_000).optional(),
    source: RockdevBoulderSourceSchema,
    createdAt: IsoDateTimeSchema,
    photos: z.array(RockdevPhotoRecordSchema).max(1_000),
  })
  .strict();
export type RockdevBoulderRecord = z.infer<typeof RockdevBoulderRecordSchema>;

export const RockdevBoulderCreateResponseSchema = z
  .object({
    boulder: RockdevBoulderRecordSchema,
    replayed: z.boolean(),
  })
  .strict();
export type RockdevBoulderCreateResponse = z.infer<
  typeof RockdevBoulderCreateResponseSchema
>;

export const RockdevSiteMediaCapabilitiesSchema = z
  .object({
    canAddBoulder: z.boolean(),
    canAddPhoto: z.boolean(),
    canDrawTopo: z.boolean(),
    isAdmin: z.boolean(),
  })
  .strict();

export const RockdevSiteMediaResponseSchema = z
  .object({
    siteId: UuidSchema,
    acceptsNewBoulderMedia: z.boolean(),
    boulders: z.array(RockdevBoulderRecordSchema).max(2_000),
    capabilities: RockdevSiteMediaCapabilitiesSchema,
  })
  .strict();
export type RockdevSiteMediaResponse = z.infer<
  typeof RockdevSiteMediaResponseSchema
>;

export const RockdevPhotoReadAuthorizationResponseSchema = z
  .object({
    url: z.string().url(),
    expiresAt: IsoDateTimeSchema,
    sha256: Sha256Schema,
  })
  .strict();
export type RockdevPhotoReadAuthorizationResponse = z.infer<
  typeof RockdevPhotoReadAuthorizationResponseSchema
>;

export const RockdevPhotoDeleteResponseSchema = z
  .object({
    photoId: UuidSchema,
    blobId: UuidSchema,
    created: z.boolean(),
    purgeRequestId: UuidSchema.optional(),
  })
  .strict();
export type RockdevPhotoDeleteResponse = z.infer<
  typeof RockdevPhotoDeleteResponseSchema
>;
