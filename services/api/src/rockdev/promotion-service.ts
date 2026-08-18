import { createHash, randomUUID } from "node:crypto";
import {
  CatalogProposalStateSchema,
  CatalogVisibilitySchema,
  GeoJsonPointSchema,
  RockdevCatalogProposalRequestSchema,
  RockdevCatalogProposalResponseSchema,
  RockdevPromotionReadinessResponseSchema,
  RockdevPromotionSnapshotPayloadV1Schema,
  RockdevPromotionSnapshotRequestSchema,
  RockdevPromotionSnapshotResponseSchema,
  RockdevPromotionSnapshotStatusResponseSchema,
  RockdevPromotionSiteStatusResponseSchema,
  UuidSchema,
  canonicalJson,
  type CatalogProposalEnvelopeV1,
  type RockdevCatalogProposalRequest,
  type RockdevCatalogProposalResponse,
  type RockdevPromotionReadinessResponse,
  type RockdevPromotionSnapshotPayloadV1,
  type RockdevPromotionSnapshotRequest,
  type RockdevPromotionSnapshotResponse,
  type RockdevPromotionSnapshotStatusResponse,
  type RockdevPromotionSiteStatusResponse,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import {
  RockdevCatalogProposalBoundary,
  RockdevCatalogProposalConflictError,
  type RockdevCatalogProposalSubmitter,
} from "./catalog-proposal-boundary.js";

type Visibility = "PRIVATE" | "MEMBERS" | "PUBLIC";
type PromotionState = "READY_FOR_REVIEW" | "SUBMITTED" | "CHANGES_REQUESTED" | "PUBLISHED";

export type RockdevPromotionErrorCode =
  | "permission_denied"
  | "site_not_found"
  | "snapshot_not_found"
  | "snapshot_not_ready"
  | "snapshot_integrity_failed"
  | "snapshot_reviewer_mismatch"
  | "aggregate_revision_conflict"
  | "snapshot_review_mismatch"
  | "idempotency_conflict";

export class RockdevPromotionError extends Error {
  constructor(
    readonly code: RockdevPromotionErrorCode,
    message: string,
    readonly accessReason?: string,
  ) {
    super(message);
  }
}

interface SiteRow {
  id: string;
  area_id: string | null;
  name: string;
  location: unknown;
  current_state:
    | "POTENTIAL_UNVISITED"
    | "SCOUTED"
    | "BUSTED"
    | "DEVELOPMENT_STARTED"
    | "DEVELOPMENT_ADVANCED";
  aggregate_revision: string;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  current_source_version: string | null;
  updated_at: Date;
  archived_at: Date | null;
}

interface AreaRow {
  id: string;
  parent_id: string | null;
  name: string;
  source_project_id: string;
  source_feature_id: string;
  current_source_version: string;
  updated_at: Date;
  archived_at: Date | null;
  depth: number;
  cycle: boolean;
}

interface BoulderRow {
  id: string;
  name: string;
  notes: string | null;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  current_source_version: string | null;
  updated_at: Date;
}

interface PhotoRow {
  submission_id: string;
  boulder_id: string;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  source_version: string | null;
  captured_at: Date;
  protected_photo_id: string | null;
  blob_id: string | null;
  blob_sha256: string | null;
  canonical_pixel_sha256: string | null;
  deleted_at: Date | null;
  purged_at: Date | null;
}

interface DrawingRow {
  id: string;
  photo_id: string;
  state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
}

interface LineRow {
  id: string;
  drawing_document_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string | null;
  label: string;
  problem_name: string;
  grade_system: string | null;
  grade_value: string | null;
  description: string | null;
  target_catalog_entity_id: string | null;
  base_catalog_version: number | null;
  state: "ACTIVE" | "WITHDRAWN";
}

interface ExportRow {
  id: string;
  drawing_document_id: string;
  manifest_sha256: string;
  bundle_sha256: string;
  background_pixel_sha256: string;
  verified_at: Date;
  usable: boolean;
}

interface ExportMappingRow {
  bundle_id: string;
  line_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string;
}

interface PromotionAggregate {
  site: SiteRow;
  areas: AreaRow[];
  boulders: BoulderRow[];
  photos: PhotoRow[];
  drawings: DrawingRow[];
  lines: LineRow[];
  exports: ExportRow[];
  mappings: ExportMappingRow[];
}

interface SnapshotRow {
  id: string;
  site_id: string;
  site_aggregate_revision: string;
  canonical_payload: unknown;
  payload_sha256: string;
  created_by: string;
  visibility: Visibility;
  created_at: Date;
}

interface SubmissionRow {
  proposal_id: string;
  submitted_at: Date;
  state: string;
  receipt_result: unknown | null;
}

function safeInteger(value: string | number, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} exceeds the supported integer range`);
  }
  return parsed;
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function sourceReference(
  kind: "area" | "site" | "boulder" | "photo",
  row: {
    id: string;
  },
): string {
  return `rockdev:${kind}:${row.id}`;
}

function selectedExports(aggregate: PromotionAggregate): Map<string, ExportRow> {
  const selected = new Map<string, ExportRow>();
  for (const candidate of aggregate.exports) {
    if (candidate.usable && !selected.has(candidate.drawing_document_id)) {
      selected.set(candidate.drawing_document_id, candidate);
    }
  }
  return selected;
}

function analyze(aggregate: PromotionAggregate): RockdevPromotionReadinessResponse["blockers"] {
  const blockers: RockdevPromotionReadinessResponse["blockers"] = [];
  const add = (
    code: RockdevPromotionReadinessResponse["blockers"][number]["code"],
    detail: string,
    entityId?: string,
  ) => blockers.push({ code, detail, ...(entityId ? { entityId } : {}) });

  if (aggregate.site.current_state === "BUSTED") {
    add("SITE_BUSTED", "Busted locations cannot be proposed to the catalog", aggregate.site.id);
  } else if (
    aggregate.site.current_state !== "DEVELOPMENT_STARTED" &&
    aggregate.site.current_state !== "DEVELOPMENT_ADVANCED"
  ) {
    add(
      "SITE_STATE_NOT_DEVELOPMENT",
      "The location must be in development before curator review",
      aggregate.site.id,
    );
  }
  if (aggregate.boulders.length === 0) {
    add("NO_BOULDERS", "At least one active boulder is required", aggregate.site.id);
  }
  if (
    aggregate.areas.some((area) => area.cycle || area.archived_at !== null) ||
    (aggregate.areas.length > 0 && aggregate.areas[0]?.parent_id !== null) ||
    (aggregate.site.area_id !== null &&
      aggregate.areas.at(-1)?.id !== aggregate.site.area_id)
  ) {
    add(
      "INVALID_HIERARCHY",
      "The Rockdev area ancestry is cyclic, archived, or incomplete",
      aggregate.site.id,
    );
  }

  const drawingByPhoto = new Map(aggregate.drawings.map((drawing) => [drawing.photo_id, drawing]));
  const exportByDrawing = selectedExports(aggregate);
  const acceptedPhotos = aggregate.photos.filter(
    (photo) =>
      photo.protected_photo_id !== null &&
      photo.blob_id !== null &&
      photo.deleted_at === null &&
      photo.purged_at === null,
  );
  for (const photo of aggregate.photos) {
    if (photo.protected_photo_id === null || photo.blob_id === null) {
      add(
        "PHOTO_NOT_PROTECTED",
        "An accepted photo submission has not completed immutable media verification",
        photo.submission_id,
      );
      continue;
    }
    const drawing = drawingByPhoto.get(photo.protected_photo_id);
    if ((photo.deleted_at !== null || photo.purged_at !== null) && drawing) {
      add(
        "DELETED_MEDIA_INCLUDED",
        "A topo drawing still depends on deleted or purged media",
        photo.protected_photo_id,
      );
    }
  }

  for (const drawing of aggregate.drawings) {
    const lines = aggregate.lines.filter(
      (line) => line.drawing_document_id === drawing.id && line.state === "ACTIVE",
    );
    if (
      lines.length === 0 ||
      lines.some(
        (line) =>
          line.drawpile_layer_id === null ||
          (line.grade_system === null) !== (line.grade_value === null),
      )
    ) {
      add(
        "LINE_METADATA_INCOMPLETE",
        "Every topo needs at least one active line with one provisioned layer and complete grade metadata",
        drawing.id,
      );
    }
    const selected = exportByDrawing.get(drawing.id);
    if (!selected) {
      add(
        "TOPO_EXPORT_UNVERIFIED",
        "The drawing has no sealed export that passed replay, ACL, background, and one-line-per-layer checks",
        drawing.id,
      );
      continue;
    }
    const mappings = aggregate.mappings.filter((mapping) => mapping.bundle_id === selected.id);
    if (
      mappings.length !== lines.length ||
      lines.some(
        (line) =>
          !mappings.some(
            (mapping) =>
              mapping.line_id === line.id &&
              mapping.semantic_layer_id === line.semantic_layer_id &&
              mapping.drawpile_layer_id === line.drawpile_layer_id,
          ),
      )
    ) {
      add(
        "TOPO_EXPORT_UNVERIFIED",
        "The verified export does not contain exactly one mapping for every active semantic line",
        selected.id,
      );
    }
  }

  const activeLines = aggregate.lines.filter((line) => line.state === "ACTIVE").length;
  const estimatedChanges =
    aggregate.areas.length + aggregate.boulders.length + activeLines +
    exportByDrawing.size + 1;
  const estimatedProvenance =
    aggregate.areas.length + aggregate.boulders.length + acceptedPhotos.length +
    exportByDrawing.size + 1;
  if (estimatedChanges > 1_000 || estimatedProvenance > 1_000) {
    add(
      "PROPOSAL_TOO_LARGE",
      "The immutable catalog proposal contract permits at most 1,000 changes and 1,000 provenance entries",
      aggregate.site.id,
    );
  }
  return blockers;
}

export function derivePromotionSnapshot(input: {
  snapshotId: string;
  actorUserId: string;
  visibility: Visibility;
  aggregate: PromotionAggregate;
}): RockdevPromotionSnapshotPayloadV1 {
  const snapshotId = UuidSchema.parse(input.snapshotId);
  const actorUserId = UuidSchema.parse(input.actorUserId);
  const visibility = CatalogVisibilitySchema.parse(input.visibility);
  const blockers = analyze(input.aggregate);
  if (blockers.length > 0) {
    throw new RockdevPromotionError(
      "snapshot_not_ready",
      "Rockdev aggregate has unresolved promotion blockers",
    );
  }

  const { site, areas, boulders, photos, drawings, lines } = input.aggregate;
  const aggregateRevision = safeInteger(site.aggregate_revision, "site aggregate revision");
  const exportByDrawing = selectedExports(input.aggregate);
  const changes: CatalogProposalEnvelopeV1["changes"] = [];
  let previousAreaId: string | undefined;
  for (const area of areas) {
    changes.push({
      entityKind: "PLACE",
      localRef: `area:${area.id}`,
      placeKind: "AREA",
      ...(previousAreaId
        ? { parent: { kind: "SOURCE", localRef: `area:${previousAreaId}` } }
        : {}),
      name: area.name,
      aliases: [],
      visibility,
    });
    previousAreaId = area.id;
  }
  changes.push({
    entityKind: "PLACE",
    localRef: `site:${site.id}`,
    placeKind: "CRAG",
    ...(previousAreaId
      ? { parent: { kind: "SOURCE", localRef: `area:${previousAreaId}` } }
      : {}),
    name: site.name,
    aliases: [],
    location: GeoJsonPointSchema.parse(site.location),
    visibility,
  });

  for (const boulder of boulders) {
    changes.push({
      entityKind: "PLACE",
      localRef: `boulder:${boulder.id}`,
      placeKind: "BOULDER",
      parent: { kind: "SOURCE", localRef: `site:${site.id}` },
      name: boulder.name,
      aliases: [],
      visibility,
    });
  }

  for (const line of lines.filter((candidate) => candidate.state === "ACTIVE")) {
    const drawing = drawings.find((candidate) => candidate.id === line.drawing_document_id)!;
    const photo = photos.find((candidate) => candidate.protected_photo_id === drawing.photo_id)!;
    changes.push({
      entityKind: "PROBLEM",
      localRef: `line:${line.id}:problem`,
      ...(line.target_catalog_entity_id && line.base_catalog_version
        ? {
            targetCatalogEntityId: line.target_catalog_entity_id,
            baseCatalogVersion: line.base_catalog_version,
          }
        : {}),
      boulder: { kind: "SOURCE", localRef: `boulder:${photo.boulder_id}` },
      name: line.problem_name,
      ...(line.grade_system ? { gradeSystem: line.grade_system } : {}),
      ...(line.grade_value ? { gradeValue: line.grade_value } : {}),
      ...(line.description ? { description: line.description } : {}),
      visibility,
    });
  }

  for (const drawing of drawings) {
    const selected = exportByDrawing.get(drawing.id);
    if (!selected) continue;
    const photo = photos.find((candidate) => candidate.protected_photo_id === drawing.photo_id)!;
    const drawingLines = lines.filter(
      (line) => line.drawing_document_id === drawing.id && line.state === "ACTIVE",
    );
    changes.push({
      entityKind: "TOPO",
      localRef: `drawing:${drawing.id}:topo`,
      photoBlobSha256: photo.blob_sha256!,
      backgroundPixelSha256: photo.canonical_pixel_sha256!,
      exportBundleSha256: selected.bundle_sha256,
      drawingDocumentId: drawing.id,
      drawingExportBundleId: selected.id,
      visibility,
      lines: drawingLines.map((line) => ({
        problem: { kind: "SOURCE", localRef: `line:${line.id}:problem` },
        layerId: line.semantic_layer_id,
        label: line.label,
      })),
    });
  }

  const acceptedPhotos = photos.filter(
    (photo) =>
      photo.protected_photo_id !== null &&
      photo.blob_id !== null &&
      photo.blob_sha256 !== null &&
      photo.canonical_pixel_sha256 !== null &&
      photo.deleted_at === null &&
      photo.purged_at === null,
  );
  const provenance: CatalogProposalEnvelopeV1["provenance"] = [
    {
      kind: "FIELD_OBSERVATION",
      reference: sourceReference("site", { id: site.id }),
      observedAt: site.updated_at.toISOString(),
    },
    ...areas.map((area) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: sourceReference("area", { id: area.id }),
      observedAt: area.updated_at.toISOString(),
    })),
    ...boulders.map((boulder) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: sourceReference("boulder", { id: boulder.id }),
      observedAt: boulder.updated_at.toISOString(),
    })),
    ...acceptedPhotos.map((photo) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: sourceReference("photo", { id: photo.submission_id }),
      observedAt: photo.captured_at.toISOString(),
    })),
    ...[...exportByDrawing.values()].map((bundle) => ({
      kind: "DRAWING_EXPORT" as const,
      reference: `rockdev-export:${bundle.id}:${bundle.bundle_sha256}`,
      observedAt: bundle.verified_at.toISOString(),
    })),
  ];
  const envelope: CatalogProposalEnvelopeV1 = {
    schemaVersion: 1,
    sourceSystem: "ROCKDEV",
    sourceRecordId: `site:${site.id}`,
    sourceVersion: `aggregate:${aggregateRevision}:visibility:${visibility}`,
    idempotencyKey: `rockdev-promotion:${snapshotId}`,
    submittedByUserId: actorUserId,
    changes,
    provenance,
  };

  return RockdevPromotionSnapshotPayloadV1Schema.parse({
    schemaVersion: 1,
    kind: "ROCKDEV_CATALOG_PROMOTION",
    snapshotId,
    siteId: site.id,
    aggregateRevision,
    visibility,
    reviewedByUserId: actorUserId,
    evidence: {
      areaIds: areas.map((area) => area.id),
      boulders: boulders.map((boulder) => ({
        id: boulder.id,
        photoIds: acceptedPhotos
          .filter((photo) => photo.boulder_id === boulder.id)
          .map((photo) => photo.protected_photo_id!),
      })),
      photos: acceptedPhotos.map((photo) => {
        const drawing = drawings.find(
          (candidate) => candidate.photo_id === photo.protected_photo_id,
        );
        return {
          id: photo.protected_photo_id!,
          blobId: photo.blob_id!,
          blobSha256: photo.blob_sha256!,
          canonicalPixelSha256: photo.canonical_pixel_sha256!,
          ...(drawing ? { drawingDocumentId: drawing.id } : {}),
        };
      }),
      exports: [...exportByDrawing.values()].map((bundle) => ({
        id: bundle.id,
        drawingDocumentId: bundle.drawing_document_id,
        bundleSha256: bundle.bundle_sha256,
        manifestSha256: bundle.manifest_sha256,
        lineIds: lines
          .filter(
            (line) =>
              line.drawing_document_id === bundle.drawing_document_id &&
              line.state === "ACTIVE",
          )
          .map((line) => line.id),
      })),
    },
    envelope,
  });
}

export class RockdevPromotionService {
  readonly #access: AccessService;
  readonly #catalogProposals: RockdevCatalogProposalSubmitter;

  constructor(
    private readonly pool: DatabasePool,
    access?: AccessService,
    catalogProposals?: RockdevCatalogProposalSubmitter,
  ) {
    this.#access = access ?? new AccessService(pool);
    this.#catalogProposals = catalogProposals ?? new RockdevCatalogProposalBoundary();
  }

  async readiness(
    actorUserIdInput: string,
    siteIdInput: string,
  ): Promise<RockdevPromotionReadinessResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    await this.requireCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const aggregate = await this.loadAggregate(client, siteId, false);
      const blockers = analyze(aggregate);
      await client.query("COMMIT");
      return RockdevPromotionReadinessResponseSchema.parse({
        siteId,
        aggregateRevision: safeInteger(
          aggregate.site.aggregate_revision,
          "site aggregate revision",
        ),
        ready: blockers.length === 0,
        blockers,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createSnapshot(
    actorUserIdInput: string,
    siteIdInput: string,
    requestInput: RockdevPromotionSnapshotRequest,
  ): Promise<RockdevPromotionSnapshotResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    const request = RockdevPromotionSnapshotRequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const aggregate = await this.loadAggregate(client, siteId, true);
      const revision = safeInteger(aggregate.site.aggregate_revision, "site aggregate revision");
      if (revision !== request.expectedAggregateRevision) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "Rockdev content changed after curator readiness review",
        );
      }
      const existing = await client.query<SnapshotRow>(
        `
          SELECT id, site_id, site_aggregate_revision, canonical_payload,
                 payload_sha256, created_by, visibility, created_at
          FROM rockdev.promotion_snapshots
          WHERE site_id = $1
            AND site_aggregate_revision = $2
            AND visibility = $3
          FOR UPDATE
        `,
        [siteId, revision, request.visibility],
      );
      if (existing.rows[0]) {
        const replay = this.parseSnapshot(existing.rows[0]);
        if (replay.reviewedByUserId !== actorUserId) {
          throw new RockdevPromotionError(
            "snapshot_reviewer_mismatch",
            "This aggregate revision and visibility were reviewed by another curator",
          );
        }
        await client.query("COMMIT");
        return this.snapshotResponse(replay, existing.rows[0].payload_sha256, false);
      }

      const blockers = analyze(aggregate);
      if (blockers.length > 0) {
        throw new RockdevPromotionError(
          "snapshot_not_ready",
          "Rockdev aggregate has unresolved promotion blockers",
        );
      }
      const snapshotId = randomUUID();
      const snapshot = derivePromotionSnapshot({
        snapshotId,
        actorUserId,
        visibility: request.visibility,
        aggregate,
      });
      const payloadSha256 = digest(snapshot);
      await client.query(
        `
          INSERT INTO rockdev.promotion_snapshots (
            id, site_id, site_aggregate_revision, canonical_payload,
            payload_sha256, created_by, visibility
          ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
        `,
        [
          snapshotId,
          siteId,
          revision,
          canonicalJson(snapshot),
          payloadSha256,
          actorUserId,
          request.visibility,
        ],
      );
      for (const blobId of new Set(snapshot.evidence.photos.map((photo) => photo.blobId))) {
        await client.query(
          `
            INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
            VALUES ($1, $2)
          `,
          [snapshotId, blobId],
        );
      }
      for (const bundle of snapshot.evidence.exports) {
        await client.query(
          `
            INSERT INTO rockdev.promotion_snapshot_exports (
              snapshot_id, drawing_export_bundle_id
            ) VALUES ($1, $2)
          `,
          [snapshotId, bundle.id],
        );
      }
      await client.query(
        `
          INSERT INTO rockdev.promotion_state_events (
            snapshot_id, from_state, to_state, actor_user_id
          ) VALUES ($1, NULL, 'READY_FOR_REVIEW', $2)
        `,
        [snapshotId, actorUserId],
      );
      await client.query(
        "UPDATE rockdev.development_sites SET promotion_state = 'READY_FOR_REVIEW' WHERE id = $1",
        [siteId],
      );
      await this.audit(client, actorUserId, "rockdev.promotion.snapshot.created", snapshotId, {
        siteId,
        aggregateRevision: revision,
        visibility: request.visibility,
        payloadSha256,
      });
      await this.enqueue(client, "rockdev.promotion.snapshot.created", snapshotId, {
        snapshotId,
        siteId,
        aggregateRevision: revision,
        visibility: request.visibility,
        payloadSha256,
      });
      await client.query("COMMIT");
      return this.snapshotResponse(snapshot, payloadSha256, true);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async submitSnapshot(
    actorUserIdInput: string,
    snapshotIdInput: string,
    requestInput: RockdevCatalogProposalRequest,
  ): Promise<RockdevCatalogProposalResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const request = RockdevCatalogProposalRequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const snapshotResult = await client.query<SnapshotRow & { current_revision: string }>(
        `
          SELECT snapshot.id, snapshot.site_id, snapshot.site_aggregate_revision,
                 snapshot.canonical_payload, snapshot.payload_sha256,
                 snapshot.created_by, snapshot.visibility, snapshot.created_at,
                 site.aggregate_revision AS current_revision
          FROM rockdev.promotion_snapshots AS snapshot
          JOIN rockdev.development_sites AS site ON site.id = snapshot.site_id
          WHERE snapshot.id = $1
          FOR UPDATE OF snapshot, site
        `,
        [snapshotId],
      );
      const row = snapshotResult.rows[0];
      if (!row) {
        throw new RockdevPromotionError("snapshot_not_found", "Promotion snapshot was not found");
      }
      const snapshot = this.parseSnapshot(row);
      if (snapshot.reviewedByUserId !== actorUserId || row.created_by !== actorUserId) {
        throw new RockdevPromotionError(
          "snapshot_reviewer_mismatch",
          "Only the curator who reviewed this immutable snapshot may submit it",
        );
      }
      if (
        row.payload_sha256 !== request.expectedSnapshotSha256 ||
        snapshot.aggregateRevision !== request.expectedAggregateRevision ||
        snapshot.visibility !== request.visibility
      ) {
        throw new RockdevPromotionError(
          "snapshot_review_mismatch",
          "Submission must echo the exact reviewed snapshot digest, revision, and visibility",
        );
      }

      const existing = await this.readSubmission(client, snapshotId);
      if (existing) {
        await client.query("COMMIT");
        return this.submissionResponse(snapshot, row.payload_sha256, existing, true);
      }
      if (safeInteger(row.current_revision, "site aggregate revision") !== snapshot.aggregateRevision) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "Rockdev content changed after the immutable snapshot was reviewed",
        );
      }

      let stored;
      try {
        stored = await this.#catalogProposals.submitSealedSnapshot(
          client,
          snapshotId,
          digest(snapshot.envelope),
        );
      } catch (error) {
        if (error instanceof RockdevCatalogProposalConflictError) {
          throw new RockdevPromotionError(
            "idempotency_conflict",
            "Catalog proposal identity conflicts with another payload",
          );
        }
        throw error;
      }
      const catalogState = CatalogProposalStateSchema.parse(stored.state);
      if (catalogState !== "SUBMITTED") {
        throw new RockdevPromotionError(
          "idempotency_conflict",
          "Catalog proposal already advanced without a Rockdev submission receipt",
        );
      }
      await client.query(
        `
          INSERT INTO rockdev.catalog_submissions (
            snapshot_id, proposal_id, submitted_by
          ) VALUES ($1, $2, $3)
        `,
        [snapshotId, stored.id, actorUserId],
      );
      await client.query(
        `
          INSERT INTO rockdev.promotion_state_events (
            snapshot_id, from_state, to_state, catalog_proposal_id, actor_user_id
          ) VALUES ($1, 'READY_FOR_REVIEW', 'SUBMITTED', $2, $3)
        `,
        [snapshotId, stored.id, actorUserId],
      );
      await client.query(
        "UPDATE rockdev.development_sites SET promotion_state = 'SUBMITTED' WHERE id = $1",
        [snapshot.siteId],
      );
      await this.audit(client, actorUserId, "rockdev.promotion.catalog.submitted", snapshotId, {
        siteId: snapshot.siteId,
        catalogProposalId: stored.id,
        snapshotSha256: row.payload_sha256,
        aggregateRevision: snapshot.aggregateRevision,
        visibility: snapshot.visibility,
      });
      await this.enqueue(client, "rockdev.promotion.catalog.submitted", snapshotId, {
        snapshotId,
        siteId: snapshot.siteId,
        catalogProposalId: stored.id,
        snapshotSha256: row.payload_sha256,
        aggregateRevision: snapshot.aggregateRevision,
        visibility: snapshot.visibility,
      });
      await client.query("COMMIT");
      return RockdevCatalogProposalResponseSchema.parse({
        snapshotId,
        snapshotSha256: row.payload_sha256,
        aggregateRevision: snapshot.aggregateRevision,
        catalogProposalId: stored.id,
        idempotencyKey: snapshot.envelope.idempotencyKey,
        catalogState,
        promotionState: "SUBMITTED",
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async status(
    actorUserIdInput: string,
    snapshotIdInput: string,
  ): Promise<RockdevPromotionSnapshotStatusResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    await this.requireCurate(actorUserId);
    const result = await this.pool.query<SnapshotRow & {
      latest_state: PromotionState;
      proposal_id: string | null;
      proposal_state: string | null;
      submitted_at: Date | null;
      receipt_result: unknown | null;
    }>(
      `
        SELECT snapshot.id, snapshot.site_id, snapshot.site_aggregate_revision,
               snapshot.canonical_payload, snapshot.payload_sha256,
               snapshot.created_by, snapshot.visibility, snapshot.created_at,
               latest.to_state AS latest_state,
               submission.proposal_id,
               proposal.state AS proposal_state,
               submission.submitted_at,
               receipt.result AS receipt_result
        FROM rockdev.promotion_snapshots AS snapshot
        JOIN LATERAL (
          SELECT event.to_state
          FROM rockdev.promotion_state_events AS event
          WHERE event.snapshot_id = snapshot.id
          ORDER BY event.id DESC
          LIMIT 1
        ) AS latest ON true
        LEFT JOIN rockdev.catalog_submissions AS submission
          ON submission.snapshot_id = snapshot.id
        LEFT JOIN catalog.publication_proposals AS proposal
          ON proposal.id = submission.proposal_id
        LEFT JOIN catalog.publication_receipts AS receipt
          ON receipt.proposal_id = submission.proposal_id
        WHERE snapshot.id = $1
      `,
      [snapshotId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new RockdevPromotionError("snapshot_not_found", "Promotion snapshot was not found");
    }
    const snapshot = this.parseSnapshot(row);
    const proposalState = row.proposal_state
      ? CatalogProposalStateSchema.parse(row.proposal_state)
      : undefined;
    const promotionState: PromotionState =
      proposalState === "ACCEPTED"
        ? "PUBLISHED"
        : proposalState === "CHANGES_REQUESTED"
          ? "CHANGES_REQUESTED"
          : row.latest_state;
    return RockdevPromotionSnapshotStatusResponseSchema.parse({
      snapshotId,
      siteId: snapshot.siteId,
      snapshotSha256: row.payload_sha256,
      aggregateRevision: snapshot.aggregateRevision,
      visibility: snapshot.visibility,
      reviewedByUserId: snapshot.reviewedByUserId,
      promotionState,
      createdAt: row.created_at.toISOString(),
      ...(row.proposal_id && proposalState && row.submitted_at
        ? {
            catalogProposal: {
              id: row.proposal_id,
              state: proposalState,
              submittedAt: row.submitted_at.toISOString(),
              publishedEntityIds: this.publishedEntityIds(row.receipt_result),
            },
          }
        : {}),
    });
  }

  async latestStatus(
    actorUserIdInput: string,
    siteIdInput: string,
  ): Promise<RockdevPromotionSiteStatusResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    await this.requireCurate(actorUserId);
    const result = await this.pool.query<{ id: string }>(
      `
        SELECT id
        FROM rockdev.promotion_snapshots
        WHERE site_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `,
      [siteId],
    );
    const latest = result.rows[0];
    return RockdevPromotionSiteStatusResponseSchema.parse({
      ...(latest
        ? { latestSnapshot: await this.status(actorUserId, latest.id) }
        : {}),
    });
  }

  private async loadAggregate(
    client: PoolClient,
    siteId: string,
    lockSite: boolean,
  ): Promise<PromotionAggregate> {
    const siteResult = await client.query<SiteRow>(
      `
        SELECT site.id, site.area_id, site.name,
               ST_AsGeoJSON(site.location)::jsonb AS location,
               site.current_state, site.aggregate_revision, site.source_kind,
               site.source_project_id, site.source_feature_id,
               site.current_source_version, site.updated_at, site.archived_at
        FROM rockdev.development_sites AS site
        WHERE site.id = $1
        ${lockSite ? "FOR UPDATE" : ""}
      `,
      [siteId],
    );
    const site = siteResult.rows[0];
    if (!site || site.archived_at) {
      throw new RockdevPromotionError("site_not_found", "Rockdev site was not found");
    }

    const areas = site.area_id
      ? await client.query<AreaRow>(
          `
            WITH RECURSIVE ancestors AS (
              SELECT area.id, area.parent_id, area.name, area.source_project_id,
                     area.source_feature_id, area.current_source_version,
                     area.updated_at, area.archived_at, 0 AS depth,
                     ARRAY[area.id]::uuid[] AS path, false AS cycle
              FROM rockdev.areas AS area
              WHERE area.id = $1

              UNION ALL

              SELECT parent.id, parent.parent_id, parent.name,
                     parent.source_project_id, parent.source_feature_id,
                     parent.current_source_version, parent.updated_at,
                     parent.archived_at, child.depth + 1,
                     child.path || parent.id,
                     parent.id = ANY(child.path)
              FROM ancestors AS child
              JOIN rockdev.areas AS parent ON parent.id = child.parent_id
              WHERE NOT child.cycle AND child.depth < 99
            )
            SELECT id, parent_id, name, source_project_id, source_feature_id,
                   current_source_version, updated_at, archived_at, depth, cycle
            FROM ancestors
            ORDER BY depth DESC
          `,
          [site.area_id],
        )
      : { rows: [] as AreaRow[] };
    const boulders = await client.query<BoulderRow>(
      `
        SELECT id, name, notes, source_kind, source_project_id,
               source_feature_id, current_source_version, updated_at
        FROM rockdev.boulders
        WHERE site_id = $1 AND archived_at IS NULL
        ORDER BY id
      `,
      [siteId],
    );
    const boulderIds = boulders.rows.map((boulder) => boulder.id);
    const photos = boulderIds.length === 0
      ? { rows: [] as PhotoRow[] }
      : await client.query<PhotoRow>(
          `
            SELECT submission.id AS submission_id, submission.boulder_id,
                   submission.source_kind, submission.source_project_id,
                   submission.source_feature_id, submission.source_version,
                   submission.captured_at,
                   photo.id AS protected_photo_id, photo.blob_id,
                   blob.sha256 AS blob_sha256, photo.canonical_pixel_sha256,
                   photo.deleted_at, blob.purged_at
            FROM rockdev.photo_submissions AS submission
            LEFT JOIN rockdev.protected_photos AS photo
              ON photo.submission_id = submission.id
            LEFT JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
            WHERE submission.boulder_id = ANY($1::uuid[])
              AND submission.archived_at IS NULL
            ORDER BY submission.id
          `,
          [boulderIds],
        );
    const photoIds = photos.rows.flatMap((photo) =>
      photo.protected_photo_id ? [photo.protected_photo_id] : [],
    );
    const drawings = photoIds.length === 0
      ? { rows: [] as DrawingRow[] }
      : await client.query<DrawingRow>(
          `
            SELECT id, photo_id, state
            FROM rockdev.drawing_documents
            WHERE photo_id = ANY($1::uuid[])
            ORDER BY id
          `,
          [photoIds],
        );
    const drawingIds = drawings.rows.map((drawing) => drawing.id);
    const lines = drawingIds.length === 0
      ? { rows: [] as LineRow[] }
      : await client.query<LineRow>(
          `
            SELECT id, drawing_document_id, semantic_layer_id,
                   drawpile_layer_id, label, problem_name, grade_system,
                   grade_value, description, target_catalog_entity_id,
                   base_catalog_version, state
            FROM rockdev.topo_lines
            WHERE drawing_document_id = ANY($1::uuid[])
            ORDER BY id
          `,
          [drawingIds],
        );
    const exports = drawingIds.length === 0
      ? { rows: [] as ExportRow[] }
      : await client.query<ExportRow>(
          `
            SELECT bundle.id, bundle.drawing_document_id,
                   bundle.manifest_sha256, bundle.bundle_sha256,
                   bundle.background_pixel_sha256, bundle.verified_at,
                   rockdev.export_bundle_is_promotion_usable(bundle.id) AS usable
            FROM rockdev.drawing_export_bundles AS bundle
            WHERE bundle.drawing_document_id = ANY($1::uuid[])
            ORDER BY bundle.drawing_document_id, bundle.verified_at DESC, bundle.id DESC
          `,
          [drawingIds],
        );
    const exportIds = exports.rows.map((bundle) => bundle.id);
    const mappings = exportIds.length === 0
      ? { rows: [] as ExportMappingRow[] }
      : await client.query<ExportMappingRow>(
          `
            SELECT bundle_id, line_id, semantic_layer_id, drawpile_layer_id
            FROM rockdev.drawing_export_line_mappings
            WHERE bundle_id = ANY($1::uuid[])
            ORDER BY bundle_id, line_id
          `,
          [exportIds],
        );
    return {
      site,
      areas: areas.rows,
      boulders: boulders.rows,
      photos: photos.rows,
      drawings: drawings.rows,
      lines: lines.rows,
      exports: exports.rows,
      mappings: mappings.rows,
    };
  }

  private parseSnapshot(row: SnapshotRow): RockdevPromotionSnapshotPayloadV1 {
    const snapshot = RockdevPromotionSnapshotPayloadV1Schema.parse(row.canonical_payload);
    if (
      snapshot.snapshotId !== row.id ||
      snapshot.siteId !== row.site_id ||
      snapshot.aggregateRevision !== safeInteger(row.site_aggregate_revision, "snapshot revision") ||
      snapshot.visibility !== row.visibility ||
      snapshot.reviewedByUserId !== row.created_by ||
      digest(snapshot) !== row.payload_sha256
    ) {
      throw new RockdevPromotionError(
        "snapshot_integrity_failed",
        "Immutable promotion snapshot metadata or digest does not match its payload",
      );
    }
    return snapshot;
  }

  private snapshotResponse(
    snapshot: RockdevPromotionSnapshotPayloadV1,
    snapshotSha256: string,
    created: boolean,
  ): RockdevPromotionSnapshotResponse {
    return RockdevPromotionSnapshotResponseSchema.parse({
      snapshotId: snapshot.snapshotId,
      snapshotSha256,
      aggregateRevision: snapshot.aggregateRevision,
      visibility: snapshot.visibility,
      promotionState: "READY_FOR_REVIEW",
      counts: {
        areas: snapshot.evidence.areaIds.length,
        boulders: snapshot.evidence.boulders.length,
        photos: snapshot.evidence.photos.length,
        topos: snapshot.evidence.exports.length,
        lines: snapshot.evidence.exports.reduce(
          (total, bundle) => total + bundle.lineIds.length,
          0,
        ),
        proposalChanges: snapshot.envelope.changes.length,
      },
      created,
    });
  }

  private async readSubmission(
    client: PoolClient,
    snapshotId: string,
  ): Promise<SubmissionRow | undefined> {
    const result = await client.query<SubmissionRow>(
      `
        SELECT submission.proposal_id, submission.submitted_at,
               proposal.state, receipt.result AS receipt_result
        FROM rockdev.catalog_submissions AS submission
        JOIN catalog.publication_proposals AS proposal
          ON proposal.id = submission.proposal_id
        LEFT JOIN catalog.publication_receipts AS receipt
          ON receipt.proposal_id = submission.proposal_id
        WHERE submission.snapshot_id = $1
      `,
      [snapshotId],
    );
    return result.rows[0];
  }

  private submissionResponse(
    snapshot: RockdevPromotionSnapshotPayloadV1,
    snapshotSha256: string,
    submission: SubmissionRow,
    replayed: boolean,
  ): RockdevCatalogProposalResponse {
    return RockdevCatalogProposalResponseSchema.parse({
      snapshotId: snapshot.snapshotId,
      snapshotSha256,
      aggregateRevision: snapshot.aggregateRevision,
      catalogProposalId: submission.proposal_id,
      idempotencyKey: snapshot.envelope.idempotencyKey,
      catalogState: CatalogProposalStateSchema.parse(submission.state),
      promotionState: "SUBMITTED",
      replayed,
    });
  }

  private publishedEntityIds(value: unknown): string[] {
    if (!value || typeof value !== "object" || !("entities" in value)) return [];
    const entities = (value as { entities?: unknown }).entities;
    if (!Array.isArray(entities)) return [];
    return entities.flatMap((entity) => {
      if (!entity || typeof entity !== "object" || !("entityId" in entity)) return [];
      const parsed = UuidSchema.safeParse((entity as { entityId?: unknown }).entityId);
      return parsed.success ? [parsed.data] : [];
    });
  }

  private async requireCurate(actorUserId: string): Promise<void> {
    const decision = await this.#access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.curate",
    });
    if (!decision.allowed) {
      throw new RockdevPromotionError(
        "permission_denied",
        "Permission rockdev.curate is required",
        decision.reason,
      );
    }
  }

  private async audit(
    client: PoolClient,
    actorUserId: string,
    action: string,
    snapshotId: string,
    detail: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO audit.events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1, $2, 'rockdev.promotion_snapshot', $3, $4::jsonb)
      `,
      [actorUserId, action, snapshotId, JSON.stringify(detail)],
    );
  }

  private async enqueue(
    client: PoolClient,
    topic: "rockdev.promotion.snapshot.created" | "rockdev.promotion.catalog.submitted",
    snapshotId: string,
    payload: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ($1, $2, $3::jsonb)
      `,
      [topic, snapshotId, JSON.stringify(payload)],
    );
  }
}
