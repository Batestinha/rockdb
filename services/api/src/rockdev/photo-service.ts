import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  drawpileRouteLayerName,
  RockdevBoulderCreateRequestSchema,
  RockdevBoulderCreateResponseSchema,
  RockdevLineCreateRequestSchema,
  RockdevLineCreateResponseSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoDeleteResponseSchema,
  RockdevPhotoReadAuthorizationResponseSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadCompletionResponseSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevPhotoUploadIntentResponseSchema,
  RockdevSiteMediaResponseSchema,
  RockdevTopoStartRequestSchema,
  RockdevTopoStartResponseSchema,
  type UploadGatewayRejectionReceipt,
  UuidSchema,
  type RockdevBoulderCreateRequest,
  type RockdevBoulderCreateResponse,
  type RockdevLineCreateRequest,
  type RockdevLineCreateResponse,
  type RockdevPhotoDeleteResponse,
  type RockdevPhotoReadAuthorizationResponse,
  type RockdevPhotoUploadCompletionResponse,
  type RockdevPhotoUploadIntentRequest,
  type RockdevPhotoUploadIntentResponse,
  type RockdevSiteMediaResponse,
  type RockdevTopoStartRequest,
  type RockdevTopoStartResponse,
} from "@topomare/contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";

export interface RockdevMediaGateway {
  authorizeUpload(input: {
    uploadId: string;
    stagedObjectKey: string;
    expectedSha256: string;
    expectedByteSize: number;
    expectedMimeType: string;
    expectedWidth: number;
    expectedHeight: number;
    expiresAt: string;
  }): Promise<{
    uploadUrl: string;
    uploadMethod: "PUT";
    requiredHeaders: Record<string, string>;
  }>;
  finalizeUpload(input: {
    uploadId: string;
    stagedObjectKey: string;
  }): Promise<{
    objectKey: string;
    sha256: string;
    byteSize: number;
    mimeType: string;
    width: number;
    height: number;
    canonicalPixelSha256: string;
    pixelDecoderSha256: string;
    verifiedAt: string;
  }>;
  authorizeRead(input: {
    photoId: string;
    objectKey: string;
    sha256: string;
  }): Promise<{ url: string; expiresAt: string }>;
}

export type RockdevMediaGatewayRejectionCode =
  | "upload_not_finalizable"
  | "upload_bytes_rejected"
  | "image_decode_rejected"
  | "image_evidence_rejected"
  | "storage_not_found";

export class RockdevMediaGatewayRejection extends Error {
  constructor(
    readonly gatewayCode: RockdevMediaGatewayRejectionCode,
    readonly statusCode: number,
    readonly rejectionReceipt?: UploadGatewayRejectionReceipt,
    readonly rejectionReceiptSha256?: string,
  ) {
    super("Rockdev protected-media gateway rejected the request");
  }
}

type RockdevMediaPermission =
  | "rockdev.view"
  | "rockdev.boulder.add"
  | "rockdev.photo.add"
  | "rockdev.photo.delete-own-unfrozen"
  | "rockdev.topo.draw"
  | "rockdev.admin";

type MediaErrorCode =
  | "permission_denied"
  | "site_not_found"
  | "site_unavailable"
  | "boulder_not_found"
  | "boulder_unavailable"
  | "photo_not_found"
  | "photo_deleted"
  | "background_digest_mismatch"
  | "not_photo_uploader"
  | "photo_frozen"
  | "drawing_not_found"
  | "drawing_unavailable"
  | "idempotency_conflict"
  | "upload_not_found"
  | "upload_not_owned"
  | "upload_expired"
  | "upload_terminal"
  | "upload_verification_failed"
  | "media_gateway_unavailable";

export class RockdevPhotoPolicyError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    message: string,
    readonly permission?: RockdevMediaPermission,
    readonly accessReason?: string,
  ) {
    super(message);
  }
}

interface SiteAvailabilityRow {
  id: string;
  current_state: "POTENTIAL_UNVISITED" | "SCOUTED" | "BUSTED" | "DEVELOPMENT_STARTED" | "DEVELOPMENT_ADVANCED";
  archived_at: Date | null;
}

interface BoulderRow {
  id: string;
  site_id: string;
  name: string;
  notes: string | null;
  source_kind: "DIRECT" | "MERGIN";
  created_at: Date;
  archived_at: Date | null;
}

interface PhotoListRow {
  id: string;
  boulder_id: string;
  source_kind: "DIRECT" | "MERGIN";
  uploader_user_id: string;
  freeze_state: "AVAILABLE" | "FROZEN";
  canonical_pixel_sha256: string;
  captured_at: Date;
  blob_sha256: string;
  mime_type: string;
  width: number;
  height: number;
}

interface DrawingRow {
  id: string;
  photo_id: string;
  state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
  drawpile_session_ulid: string | null;
}

interface LineRow {
  id: string;
  drawing_document_id: string;
  stable_code: string;
  semantic_layer_id: string;
  drawpile_layer_id: string | null;
  label: string;
  problem_name: string;
  grade_system: string | null;
  grade_value: string | null;
  description: string | null;
  state: "ACTIVE" | "WITHDRAWN";
}

interface UploadIntentRow {
  id: string;
  boulder_id: string;
  uploader_user_id: string;
  mutation_id: string;
  request_sha256: string;
  original_file_name: string;
  staged_object_key: string;
  expected_sha256: string;
  expected_byte_size: string;
  expected_mime_type: string;
  expected_width: number;
  expected_height: number;
  captured_at: Date;
  state: "PENDING" | "COMPLETED" | "CANCELLED" | "EXPIRED";
  expires_at: Date;
  completed_at: Date | null;
}

interface ProtectedPhotoRow {
  id: string;
  blob_id: string;
  uploader_user_id: string;
  freeze_state: "AVAILABLE" | "FROZEN";
  deleted_at: Date | null;
}

type UploadExpiryResolution =
  | { state: "COMPLETED"; response: RockdevPhotoUploadCompletionResponse }
  | { state: "EXPIRED" }
  | { state: "TERMINAL" }
  | { state: "NOT_EXPIRED" };

export class RockdevPhotoService {
  readonly #access: AccessService;

  constructor(
    private readonly pool: DatabasePool,
    access?: AccessService,
    private readonly gateway?: RockdevMediaGateway,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#access = access ?? new AccessService(pool);
  }

  async listSiteMedia(actorUserIdInput: string, siteIdInput: string): Promise<RockdevSiteMediaResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    await this.requirePermission(actorUserId, "rockdev.view");
    const [site, boulders, decisions] = await Promise.all([
      this.siteAvailability(this.pool, siteId),
      this.pool.query<BoulderRow>(
        `
          SELECT id, site_id, name, notes, source_kind, created_at, archived_at
          FROM rockdev.boulders
          WHERE site_id = $1 AND archived_at IS NULL
          ORDER BY name, id
        `,
        [siteId],
      ),
      Promise.all([
        this.decision(actorUserId, "rockdev.boulder.add"),
        this.decision(actorUserId, "rockdev.photo.add"),
        this.decision(actorUserId, "rockdev.photo.delete-own-unfrozen"),
        this.decision(actorUserId, "rockdev.topo.draw"),
        this.decision(actorUserId, "rockdev.admin"),
      ]),
    ]);
    if (!site || site.archived_at) {
      throw new RockdevPhotoPolicyError("site_not_found", "Rockdev site was not found");
    }

    const boulderIds = boulders.rows.map((row) => row.id);
    const photos = boulderIds.length === 0
      ? { rows: [] as PhotoListRow[] }
      : await this.pool.query<PhotoListRow>(
          `
            SELECT photo.id, submission.boulder_id, submission.source_kind,
                   photo.uploader_user_id, photo.freeze_state,
                   photo.canonical_pixel_sha256, submission.captured_at,
                   blob.sha256 AS blob_sha256, blob.mime_type, blob.width, blob.height
            FROM rockdev.photo_submissions AS submission
            JOIN rockdev.protected_photos AS photo ON photo.submission_id = submission.id
            JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
            WHERE submission.boulder_id = ANY($1::uuid[])
              AND submission.archived_at IS NULL
              AND photo.deleted_at IS NULL
              AND blob.purged_at IS NULL
            ORDER BY submission.captured_at DESC, photo.id
          `,
          [boulderIds],
        );
    const photoIds = photos.rows.map((row) => row.id);
    const drawings = photoIds.length === 0
      ? { rows: [] as DrawingRow[] }
      : await this.pool.query<DrawingRow>(
          `
            SELECT id, photo_id, state, drawpile_session_ulid
            FROM rockdev.drawing_documents
            WHERE photo_id = ANY($1::uuid[])
          `,
          [photoIds],
        );
    const drawingIds = drawings.rows.map((row) => row.id);
    const lines = drawingIds.length === 0
      ? { rows: [] as LineRow[] }
      : await this.pool.query<LineRow>(
          `
            SELECT id, drawing_document_id, stable_code, semantic_layer_id,
                   drawpile_layer_id, label, problem_name, grade_system,
                   grade_value, description, state
            FROM rockdev.topo_lines
            WHERE drawing_document_id = ANY($1::uuid[])
            ORDER BY stable_code, id
          `,
          [drawingIds],
        );

    const [canAddBoulder, canAddPhoto, canDeleteOwn, canDrawTopo, isAdmin] = decisions;
    const siteAvailable = site.current_state !== "BUSTED";
    return RockdevSiteMediaResponseSchema.parse({
      siteId,
      acceptsNewBoulderMedia: siteAvailable,
      boulders: boulders.rows.map((boulder) => ({
        id: boulder.id,
        siteId: boulder.site_id,
        name: boulder.name,
        ...(boulder.notes ? { notes: boulder.notes } : {}),
        source: boulder.source_kind,
        createdAt: boulder.created_at.toISOString(),
        photos: photos.rows
          .filter((photo) => photo.boulder_id === boulder.id)
          .map((photo) => {
            const drawing = drawings.rows.find((row) => row.photo_id === photo.id);
            return {
              id: photo.id,
              source: photo.source_kind,
              blobSha256: photo.blob_sha256,
              canonicalPixelSha256: photo.canonical_pixel_sha256,
              mimeType: photo.mime_type,
              width: photo.width,
              height: photo.height,
              capturedAt: photo.captured_at.toISOString(),
              frozen: photo.freeze_state === "FROZEN",
              uploadedByCurrentUser: photo.uploader_user_id === actorUserId,
              canDelete:
                isAdmin ||
                (canDeleteOwn &&
                  photo.uploader_user_id === actorUserId &&
                  photo.freeze_state === "AVAILABLE"),
              canStartTopo: canDrawTopo && siteAvailable && drawing === undefined,
              ...(drawing
                ? {
                    drawing: {
                      id: drawing.id,
                      state: drawing.state,
                      ...(drawing.drawpile_session_ulid
                        ? { drawpileSessionUlid: drawing.drawpile_session_ulid }
                        : {}),
                      lines: lines.rows
                        .filter((line) => line.drawing_document_id === drawing.id)
                        .map((line) => ({
                          id: line.id,
                          stableCode: line.stable_code,
                          semanticLayerId: line.semantic_layer_id,
                          ...(line.drawpile_layer_id
                            ? { drawpileLayerId: this.safeInteger(line.drawpile_layer_id, "Drawpile layer ID") }
                            : {}),
                          label: line.label,
                          problemName: line.problem_name,
                          ...(line.grade_system ? { gradeSystem: line.grade_system } : {}),
                          ...(line.grade_value ? { gradeValue: line.grade_value } : {}),
                          ...(line.description ? { description: line.description } : {}),
                          state: line.state,
                        })),
                    },
                  }
                : {}),
            };
          }),
      })),
      capabilities: {
        canAddBoulder: canAddBoulder && siteAvailable,
        canAddPhoto: canAddPhoto && siteAvailable,
        canDrawTopo: canDrawTopo && siteAvailable,
        isAdmin,
      },
    });
  }

  async createBoulder(
    actorUserIdInput: string,
    siteIdInput: string,
    requestInput: RockdevBoulderCreateRequest,
  ): Promise<RockdevBoulderCreateResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    const request = RockdevBoulderCreateRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.boulder.add");
    const requestSha256 = this.requestDigest("BOULDER_CREATED", { siteId, ...request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const replay = await client.query<{ request_sha256: string; response_snapshot: unknown }>(
        `
          SELECT request_sha256, response_snapshot
          FROM rockdev.boulder_actions
          WHERE actor_user_id = $1 AND mutation_id = $2
        `,
        [actorUserId, request.mutationId],
      );
      const existing = replay.rows[0];
      if (existing) {
        if (existing.request_sha256 !== requestSha256) {
          throw new RockdevPhotoPolicyError(
            "idempotency_conflict",
            "Boulder mutation ID was already used for a different request",
          );
        }
        const response = RockdevBoulderCreateResponseSchema.parse(existing.response_snapshot);
        await client.query("COMMIT");
        return { ...response, replayed: true };
      }

      const site = await this.siteAvailability(client, siteId, true);
      if (!site || site.archived_at) {
        throw new RockdevPhotoPolicyError("site_not_found", "Rockdev site was not found");
      }
      if (site.current_state === "BUSTED") {
        throw new RockdevPhotoPolicyError(
          "site_unavailable",
          "Busted locations cannot accept boulders",
        );
      }

      const boulderId = randomUUID();
      const actionId = randomUUID();
      const inserted = await client.query<BoulderRow>(
        `
          INSERT INTO rockdev.boulders (
            id, site_id, name, notes, source_kind, created_by
          ) VALUES ($1, $2, $3, $4, 'DIRECT', $5)
          RETURNING id, site_id, name, notes, source_kind, created_at, archived_at
        `,
        [boulderId, siteId, request.name, request.notes ?? null, actorUserId],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error("direct boulder insert returned no row");
      const response = RockdevBoulderCreateResponseSchema.parse({
        boulder: {
          id: row.id,
          siteId: row.site_id,
          name: row.name,
          ...(row.notes ? { notes: row.notes } : {}),
          source: row.source_kind,
          createdAt: row.created_at.toISOString(),
          photos: [],
        },
        replayed: false,
      });
      await client.query(
        `
          INSERT INTO rockdev.boulder_actions (
            id, mutation_id, action_kind, target_boulder_id, target_site_id,
            actor_user_id, request_sha256, response_snapshot, occurred_at
          ) VALUES ($1, $2, 'BOULDER_CREATED', $3, $4, $5, $6, $7::jsonb, clock_timestamp())
        `,
        [actionId, request.mutationId, boulderId, siteId, actorUserId, requestSha256, JSON.stringify(response)],
      );
      await this.audit(client, actorUserId, "rockdev.boulder.direct.created", boulderId, {
        actionId,
        mutationId: request.mutationId,
        siteId,
      });
      await this.enqueue(client, "rockdev.boulder.direct.created", boulderId, {
        actionId,
        mutationId: request.mutationId,
        actorUserId,
        siteId,
        boulder: response.boulder,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createUploadIntent(
    actorUserIdInput: string,
    boulderIdInput: string,
    requestInput: RockdevPhotoUploadIntentRequest,
  ): Promise<RockdevPhotoUploadIntentResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const boulderId = UuidSchema.parse(boulderIdInput);
    const request = RockdevPhotoUploadIntentRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.photo.add");
    const gateway = this.requireGateway();
    const requestSha256 = this.requestDigest("PHOTO_UPLOAD_INTENT_CREATED", {
      boulderId,
      ...request,
    });
    const client = await this.pool.connect();
    let intent: UploadIntentRow;
    let expired = false;
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const existing = await client.query<UploadIntentRow>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at
          FROM rockdev.photo_upload_intents
          WHERE uploader_user_id = $1 AND mutation_id = $2
          FOR UPDATE
        `,
        [actorUserId, request.mutationId],
      );
      if (existing.rows[0]) {
        intent = existing.rows[0];
        if (intent.request_sha256 !== requestSha256) {
          throw new RockdevPhotoPolicyError(
            "idempotency_conflict",
            "Upload mutation ID was already used for a different request",
          );
        }
        if (intent.state !== "PENDING") {
          throw new RockdevPhotoPolicyError("upload_terminal", "Photo upload intent is already terminal");
        }
        if (this.uploadIntentExpired(intent)) {
          await this.recordUploadIntentExpired(client, intent, actorUserId);
          expired = true;
        }
      } else {
        const availability = await client.query<{
          boulder_archived_at: Date | null;
          site_state: SiteAvailabilityRow["current_state"];
          site_archived_at: Date | null;
        }>(
          `
            SELECT boulder.archived_at AS boulder_archived_at,
                   site.current_state AS site_state,
                   site.archived_at AS site_archived_at
            FROM rockdev.boulders AS boulder
            JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
            WHERE boulder.id = $1
            FOR UPDATE OF boulder, site
          `,
          [boulderId],
        );
        const target = availability.rows[0];
        if (!target) {
          throw new RockdevPhotoPolicyError("boulder_not_found", "Rockdev boulder was not found");
        }
        if (target.boulder_archived_at || target.site_archived_at || target.site_state === "BUSTED") {
          throw new RockdevPhotoPolicyError(
            "boulder_unavailable",
            "Busted or archived Rockdev records cannot accept photos",
          );
        }
        const uploadId = randomUUID();
        const expiresAt = new Date(this.now().getTime() + 15 * 60 * 1_000);
        const inserted = await client.query<UploadIntentRow>(
          `
            INSERT INTO rockdev.photo_upload_intents (
              id, boulder_id, uploader_user_id, mutation_id, request_sha256,
              original_file_name, staged_object_key, expected_sha256,
              expected_byte_size, expected_mime_type, expected_width,
              expected_height, captured_at, expires_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
            )
            RETURNING id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                      original_file_name, staged_object_key, expected_sha256,
                      expected_byte_size, expected_mime_type, expected_width,
                      expected_height, captured_at, state, expires_at, completed_at
          `,
          [
            uploadId,
            boulderId,
            actorUserId,
            request.mutationId,
            requestSha256,
            request.fileName,
            `staged/rockdev/${uploadId}`,
            request.sha256,
            request.byteSize,
            request.mimeType,
            request.width,
            request.height,
            request.capturedAt,
            expiresAt,
          ],
        );
        intent = inserted.rows[0]!;
        await this.audit(client, actorUserId, "rockdev.photo.upload_intent.created", uploadId, {
          mutationId: request.mutationId,
          boulderId,
          expectedSha256: request.sha256,
          expectedByteSize: request.byteSize,
        });
        await this.enqueue(client, "rockdev.photo.upload_intent.created", uploadId, {
          uploadId,
          mutationId: request.mutationId,
          boulderId,
          actorUserId,
          stagedObjectKey: intent.staged_object_key,
          expectedSha256: request.sha256,
          expectedByteSize: request.byteSize,
          expiresAt: expiresAt.toISOString(),
        });
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    if (expired) {
      throw new RockdevPhotoPolicyError("upload_expired", "Photo upload intent has expired");
    }

    return this.gatewayCall(async () => {
      const authorized = await gateway.authorizeUpload({
        uploadId: intent.id,
        stagedObjectKey: intent.staged_object_key,
        expectedSha256: intent.expected_sha256,
        expectedByteSize: this.safeInteger(intent.expected_byte_size, "expected byte size"),
        expectedMimeType: intent.expected_mime_type,
        expectedWidth: intent.expected_width,
        expectedHeight: intent.expected_height,
        expiresAt: intent.expires_at.toISOString(),
      });
      return RockdevPhotoUploadIntentResponseSchema.parse({
        uploadId: intent.id,
        stagedObjectKey: intent.staged_object_key,
        uploadUrl: authorized.uploadUrl,
        uploadMethod: authorized.uploadMethod,
        requiredHeaders: authorized.requiredHeaders,
        expiresAt: intent.expires_at.toISOString(),
      });
    });
  }

  async completeUpload(
    actorUserIdInput: string,
    uploadIdInput: string,
    requestInput: unknown,
  ): Promise<RockdevPhotoUploadCompletionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const uploadId = UuidSchema.parse(uploadIdInput);
    RockdevPhotoUploadCompletionRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.photo.add");
    const gateway = this.requireGateway();
    const initial = await this.readUploadIntent(uploadId);
    this.assertUploadFinalizeEligible(initial, actorUserId);
    if (initial.state === "COMPLETED") return this.completedUploadResponse(initial);

    let verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>;
    try {
      verified = await gateway.finalizeUpload({
        uploadId,
        stagedObjectKey: initial.staged_object_key,
      });
    } catch (error) {
      if (
        error instanceof RockdevMediaGatewayRejection &&
        (error.gatewayCode === "upload_not_finalizable" ||
          error.gatewayCode === "storage_not_found") &&
        this.uploadIntentExpired(initial)
      ) {
        const resolution = await this.resolveExpiredUpload(actorUserId, uploadId);
        if (resolution.state === "COMPLETED") return resolution.response;
        if (resolution.state === "EXPIRED") {
          throw new RockdevPhotoPolicyError("upload_expired", "Photo upload intent has expired");
        }
        if (resolution.state === "TERMINAL") {
          throw new RockdevPhotoPolicyError(
            "upload_terminal",
            "Photo upload intent is already terminal",
          );
        }
      }
      if (
        error instanceof RockdevMediaGatewayRejection &&
        (error.gatewayCode === "upload_bytes_rejected" ||
          error.gatewayCode === "image_decode_rejected" ||
          error.gatewayCode === "image_evidence_rejected")
      ) {
        const completed = await this.recordUploadIntentRejected(
          actorUserId,
          uploadId,
          error.gatewayCode,
          error.rejectionReceipt,
          error.rejectionReceiptSha256,
        );
        if (completed) return completed;
        throw new RockdevPhotoPolicyError(
          "upload_verification_failed",
          "Protected-media gateway rejected the staged object",
        );
      }
      throw this.gatewayUnavailable();
    }
    this.assertVerifiedUpload(initial, verified);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lockedResult = await client.query<UploadIntentRow>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at
          FROM rockdev.photo_upload_intents
          WHERE id = $1
          FOR UPDATE
        `,
        [uploadId],
      );
      const intent = lockedResult.rows[0];
      if (!intent) throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
      this.assertUploadFinalizeEligible(intent, actorUserId);
      if (intent.state === "COMPLETED") {
        const response = await this.completedUploadResponse(intent, client);
        await client.query("COMMIT");
        return response;
      }

      const blobResult = await client.query<{
        id: string;
        object_key: string;
        sha256: string;
        byte_size: string;
        mime_type: string;
        width: number;
        height: number;
      }>(
        `
          SELECT id, object_key, sha256, byte_size, mime_type, width, height
          FROM rockdev.media_blobs
          WHERE sha256 = $1
          FOR UPDATE
        `,
        [verified.sha256],
      );
      let blobId: string;
      const existingBlob = blobResult.rows[0];
      if (existingBlob) {
        if (
          existingBlob.object_key !== verified.objectKey ||
          this.safeInteger(existingBlob.byte_size, "stored blob byte size") !== verified.byteSize ||
          existingBlob.mime_type !== verified.mimeType ||
          existingBlob.width !== verified.width ||
          existingBlob.height !== verified.height
        ) {
          throw new RockdevPhotoPolicyError(
            "upload_verification_failed",
            "Verified object conflicts with existing content-addressed media",
          );
        }
        blobId = existingBlob.id;
      } else {
        blobId = randomUUID();
        await client.query(
          `
            INSERT INTO rockdev.media_blobs (
              id, object_key, sha256, byte_size, mime_type, width, height, verified_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          `,
          [
            blobId,
            verified.objectKey,
            verified.sha256,
            verified.byteSize,
            verified.mimeType,
            verified.width,
            verified.height,
            verified.verifiedAt,
          ],
        );
      }

      const submissionId = randomUUID();
      const photoId = randomUUID();
      await client.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, submitted_sha256, uploader_user_id,
            captured_at, source_kind, upload_intent_id
          ) VALUES ($1, $2, $3, $4, $5, 'DIRECT', $6)
        `,
        [submissionId, intent.boulder_id, verified.sha256, actorUserId, intent.captured_at, uploadId],
      );
      await client.query(
        `
          INSERT INTO rockdev.protected_photos (
            id, submission_id, blob_id, uploader_user_id,
            canonical_pixel_sha256, pixel_decoder_sha256
          ) VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [
          photoId,
          submissionId,
          blobId,
          actorUserId,
          verified.canonicalPixelSha256,
          verified.pixelDecoderSha256,
        ],
      );
      const completed = await client.query<{ completed_at: Date }>(
        `
          UPDATE rockdev.photo_upload_intents
          SET state = 'COMPLETED', completed_at = clock_timestamp()
          WHERE id = $1
          RETURNING completed_at
        `,
        [uploadId],
      );
      const completedAt = completed.rows[0]?.completed_at;
      if (!completedAt) throw new Error("completed upload returned no completion timestamp");
      await this.audit(client, actorUserId, "rockdev.photo.direct.accepted", photoId, {
        uploadId,
        mutationId: intent.mutation_id,
        boulderId: intent.boulder_id,
        blobId,
        blobSha256: verified.sha256,
        canonicalPixelSha256: verified.canonicalPixelSha256,
        pixelDecoderSha256: verified.pixelDecoderSha256,
      });
      await this.enqueue(client, "rockdev.photo.direct.accepted", photoId, {
        photoId,
        uploadId,
        mutationId: intent.mutation_id,
        boulderId: intent.boulder_id,
        actorUserId,
        blobId,
        objectKey: verified.objectKey,
        blobSha256: verified.sha256,
        canonicalPixelSha256: verified.canonicalPixelSha256,
        pixelDecoderSha256: verified.pixelDecoderSha256,
      });
      await client.query("COMMIT");
      return RockdevPhotoUploadCompletionResponseSchema.parse({
        uploadId,
        photoId,
        blobSha256: verified.sha256,
        completedAt: completedAt.toISOString(),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async authorizePhotoRead(
    actorUserIdInput: string,
    photoIdInput: string,
  ): Promise<RockdevPhotoReadAuthorizationResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const photoId = UuidSchema.parse(photoIdInput);
    await this.requirePermission(actorUserId, "rockdev.view");
    const gateway = this.requireGateway();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<{
        object_key: string;
        sha256: string;
      }>(
        `
          SELECT blob.object_key, blob.sha256
          FROM rockdev.protected_photos AS photo
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
          JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          WHERE photo.id = $1
            AND photo.deleted_at IS NULL
            AND submission.archived_at IS NULL
            AND boulder.archived_at IS NULL
            AND site.archived_at IS NULL
            AND blob.purged_at IS NULL
          FOR SHARE OF photo, submission, boulder, site, blob
        `,
        [photoId],
      );
      const row = result.rows[0];
      if (!row) {
        throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
      }
      const authorized = await gateway.authorizeRead({
        photoId,
        objectKey: row.object_key,
        sha256: row.sha256,
      });
      const response = RockdevPhotoReadAuthorizationResponseSchema.parse({
        url: authorized.url,
        expiresAt: authorized.expiresAt,
        sha256: row.sha256,
      });
      await this.audit(client, actorUserId, "rockdev.photo.read_authorization.issued", photoId, {
        blobSha256: row.sha256,
        expiresAt: response.expiresAt,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (error instanceof RockdevPhotoPolicyError) throw error;
      throw this.gatewayUnavailable();
    } finally {
      client.release();
    }
  }

  async startTopo(
    actorUserIdInput: string,
    photoIdInput: string,
    requestInput: RockdevTopoStartRequest,
  ): Promise<RockdevTopoStartResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const photoId = UuidSchema.parse(photoIdInput);
    const request = RockdevTopoStartRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.topo.draw");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const available = await client.query<{
        canonical_pixel_sha256: string;
        deleted_at: Date | null;
        purged_at: Date | null;
        boulder_archived_at: Date | null;
        site_archived_at: Date | null;
        site_state: SiteAvailabilityRow["current_state"];
      }>(
        `
          SELECT photo.canonical_pixel_sha256, photo.deleted_at, blob.purged_at,
                 boulder.archived_at AS boulder_archived_at,
                 site.archived_at AS site_archived_at,
                 site.current_state AS site_state
          FROM rockdev.protected_photos AS photo
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
          JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
          WHERE photo.id = $1
          FOR UPDATE OF photo, boulder, site
        `,
        [photoId],
      );
      const targetPhoto = available.rows[0];
      if (!targetPhoto) {
        throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
      }
      if (targetPhoto.deleted_at) {
        throw new RockdevPhotoPolicyError("photo_deleted", "Deleted photo cannot start a topo");
      }
      if (
        targetPhoto.purged_at ||
        targetPhoto.boulder_archived_at ||
        targetPhoto.site_archived_at ||
        targetPhoto.site_state === "BUSTED"
      ) {
        throw new RockdevPhotoPolicyError(
          "site_unavailable",
          "Unavailable sites or boulders cannot start topo work",
        );
      }
      if (targetPhoto.canonical_pixel_sha256 !== request.expectedBackgroundPixelSha256) {
        throw new RockdevPhotoPolicyError(
          "background_digest_mismatch",
          "Protected background pixel digest changed after the photo was loaded",
        );
      }
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM rockdev.drawing_documents WHERE photo_id = $1 FOR UPDATE",
        [photoId],
      );
      const created = existing.rows.length === 0;
      const started = await client.query<{ id: string }>(
        "SELECT rockdev.start_topo($1, $2, $3) AS id",
        [photoId, actorUserId, request.expectedBackgroundPixelSha256],
      );
      const drawingDocumentId = started.rows[0]?.id;
      if (!drawingDocumentId) throw new Error("topo start returned no drawing document ID");
      const document = await client.query<{
        id: string;
        photo_blob_sha256: string;
        background_pixel_sha256: string;
        provisioning_idempotency_key: string;
        bootstrap_contract: unknown;
        bootstrap_contract_sha256: string;
        state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
        drawpile_session_ulid: string | null;
      }>(
        `
          SELECT document.id, blob.sha256 AS photo_blob_sha256,
                 document.background_pixel_sha256,
                 document.provisioning_idempotency_key,
                 document.bootstrap_contract,
                 document.bootstrap_contract_sha256,
                 document.state,
                 document.drawpile_session_ulid
          FROM rockdev.drawing_documents AS document
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          WHERE document.id = $1
        `,
        [drawingDocumentId],
      );
      const row = document.rows[0];
      if (!row) throw new Error("created drawing document could not be read");
      const response = RockdevTopoStartResponseSchema.parse({
        drawingDocumentId: row.id,
        created,
        photoBlobSha256: row.photo_blob_sha256,
        backgroundPixelSha256: row.background_pixel_sha256,
        provisioningIdempotencyKey: row.provisioning_idempotency_key,
        bootstrapContract: row.bootstrap_contract,
        bootstrapContractSha256: row.bootstrap_contract_sha256,
        state: row.state,
        ...(row.drawpile_session_ulid ? { drawpileSessionUlid: row.drawpile_session_ulid } : {}),
      });
      if (created) {
        await this.audit(client, actorUserId, "rockdev.topo.started", drawingDocumentId, {
          photoId,
          photoBlobSha256: row.photo_blob_sha256,
          backgroundPixelSha256: row.background_pixel_sha256,
          provisioningIdempotencyKey: row.provisioning_idempotency_key,
          bootstrapContractSha256: row.bootstrap_contract_sha256,
        });
      }
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createLine(
    actorUserIdInput: string,
    drawingDocumentIdInput: string,
    requestInput: RockdevLineCreateRequest,
  ): Promise<RockdevLineCreateResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const drawingDocumentId = UuidSchema.parse(drawingDocumentIdInput);
    const request = RockdevLineCreateRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.topo.draw");
    const requestSha256 = this.requestDigest("TOPO_LINE_CREATED", {
      drawingDocumentId,
      ...request,
    });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const replay = await client.query<{
        id: string;
        stable_code: string;
        semantic_layer_id: string;
        request_sha256: string;
      }>(
        `
          SELECT id, stable_code, semantic_layer_id, request_sha256
          FROM rockdev.topo_lines
          WHERE created_by = $1 AND mutation_id = $2
        `,
        [actorUserId, request.mutationId],
      );
      const existing = replay.rows[0];
      if (existing) {
        if (existing.request_sha256 !== requestSha256) {
          throw new RockdevPhotoPolicyError(
            "idempotency_conflict",
            "Topo line mutation ID was already used for a different request",
          );
        }
        await client.query("COMMIT");
        return RockdevLineCreateResponseSchema.parse({
          lineId: existing.id,
          stableCode: existing.stable_code,
          semanticLayerId: existing.semantic_layer_id,
          replayed: true,
        });
      }
      const document = await client.query<{
        state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
        export_freeze_state: "EDITABLE" | "FREEZING" | "FROZEN";
        photo_deleted_at: Date | null;
        blob_purged_at: Date | null;
        boulder_archived_at: Date | null;
        site_archived_at: Date | null;
        site_state: SiteAvailabilityRow["current_state"];
      }>(
        `
          SELECT document.state, document.export_freeze_state,
                 photo.deleted_at AS photo_deleted_at,
                 blob.purged_at AS blob_purged_at,
                 boulder.archived_at AS boulder_archived_at,
                 site.archived_at AS site_archived_at,
                 site.current_state AS site_state
          FROM rockdev.drawing_documents AS document
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
          JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
          WHERE document.id = $1
          FOR UPDATE OF document, photo, boulder, site
        `,
        [drawingDocumentId],
      );
      const target = document.rows[0];
      if (!target) {
        throw new RockdevPhotoPolicyError("drawing_not_found", "Drawing document was not found");
      }
      if (
        (target.state !== "PENDING_PROVISION" && target.state !== "ACTIVE") ||
        target.export_freeze_state !== "EDITABLE" ||
        target.photo_deleted_at !== null ||
        target.blob_purged_at !== null ||
        target.boulder_archived_at !== null ||
        target.site_archived_at !== null ||
        target.site_state === "BUSTED"
      ) {
        throw new RockdevPhotoPolicyError(
          "drawing_unavailable",
          "Unavailable, deleted, busted, failed, or export-frozen drawings cannot accept lines",
        );
      }
      const inserted = await client.query<{
        id: string;
        stable_code: string;
        semantic_layer_id: string;
      }>(
        `
          INSERT INTO rockdev.topo_lines (
            drawing_document_id, mutation_id, request_sha256, label,
            problem_name, grade_system, grade_value, description,
            target_catalog_entity_id, base_catalog_version, created_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING id, stable_code, semantic_layer_id
        `,
        [
          drawingDocumentId,
          request.mutationId,
          requestSha256,
          request.label,
          request.problemName,
          request.gradeSystem ?? null,
          request.gradeValue ?? null,
          request.description ?? null,
          request.targetCatalogEntityId ?? null,
          request.baseCatalogVersion ?? null,
          actorUserId,
        ],
      );
      const line = inserted.rows[0];
      if (!line) throw new Error("topo line insert returned no row");
      const response = RockdevLineCreateResponseSchema.parse({
        lineId: line.id,
        stableCode: line.stable_code,
        semanticLayerId: line.semantic_layer_id,
        replayed: false,
      });
      await this.audit(client, actorUserId, "rockdev.topo.line.created", line.id, {
        drawingDocumentId,
        mutationId: request.mutationId,
        stableCode: line.stable_code,
        semanticLayerId: line.semantic_layer_id,
      });
      await this.enqueue(client, "drawpile.route_layer.create", drawingDocumentId, {
        drawingDocumentId,
        lineId: line.id,
        stableCode: line.stable_code,
        semanticLayerId: line.semantic_layer_id,
        label: request.label,
        layerName: drawpileRouteLayerName(line.stable_code, request.label),
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        idempotencyKey: `drawpile-layer:${line.id}`,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async deletePhoto(inputValue: {
    photoId: string;
    actorUserId: string;
    reason: string;
  }): Promise<RockdevPhotoDeleteResponse> {
    const photoId = UuidSchema.parse(inputValue.photoId);
    const actorUserId = UuidSchema.parse(inputValue.actorUserId);
    const { reason } = RockdevPhotoDeleteRequestSchema.parse({ reason: inputValue.reason });
    const [adminDecision, ownDecision] = await Promise.all([
      this.#access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.admin",
      }),
      this.#access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.photo.delete-own-unfrozen",
      }),
    ]);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const photoResult = await client.query<ProtectedPhotoRow>(
        `
          SELECT id, blob_id, uploader_user_id, freeze_state, deleted_at
          FROM rockdev.protected_photos
          WHERE id = $1
          FOR UPDATE
        `,
        [photoId],
      );
      const photo = photoResult.rows[0];
      if (!photo) {
        throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
      }
      const isAdmin = adminDecision.allowed;
      if (!isAdmin) {
        if (!ownDecision.allowed) {
          throw new RockdevPhotoPolicyError(
            "permission_denied",
            "Photo deletion permission is required",
            "rockdev.photo.delete-own-unfrozen",
            ownDecision.reason,
          );
        }
        if (photo.uploader_user_id !== actorUserId) {
          throw new RockdevPhotoPolicyError(
            "not_photo_uploader",
            "Only the uploader or a Rockdev administrator may delete this photo",
          );
        }
        if (photo.freeze_state === "FROZEN") {
          throw new RockdevPhotoPolicyError(
            "photo_frozen",
            "Only a Rockdev administrator may delete a photo after topo work begins",
          );
        }
      }

      if (photo.deleted_at) {
        await client.query("COMMIT");
        return RockdevPhotoDeleteResponseSchema.parse({
          photoId: photo.id,
          blobId: photo.blob_id,
          created: false,
        });
      }

      await client.query(
        `
          UPDATE rockdev.protected_photos
          SET deleted_at = clock_timestamp(), deleted_by = $2, deletion_reason = $3
          WHERE id = $1
        `,
        [photo.id, actorUserId, reason],
      );
      await this.audit(client, actorUserId, "rockdev.photo.deleted", photo.id, {
        blobId: photo.blob_id,
        reason,
        adminOverride: isAdmin,
        frozen: photo.freeze_state === "FROZEN",
      });
      await this.enqueue(client, "rockdev.photo.deleted", photo.id, {
        photoId: photo.id,
        blobId: photo.blob_id,
        adminOverride: isAdmin,
      });
      const purgeable = await client.query<{ purgeable: boolean }>(
        "SELECT rockdev.media_blob_is_purgeable($1) AS purgeable",
        [photo.blob_id],
      );
      let purgeRequestId: string | undefined;
      if (purgeable.rows[0]?.purgeable) {
        const purge = await client.query<{ id: string }>(
          "SELECT rockdev.schedule_media_blob_purge($1, $2, $3) AS id",
          [photo.blob_id, actorUserId, `Photo ${photo.id} deleted: ${reason}`],
        );
        purgeRequestId = purge.rows[0]?.id;
      }
      await client.query("COMMIT");
      return RockdevPhotoDeleteResponseSchema.parse({
        photoId: photo.id,
        blobId: photo.blob_id,
        created: true,
        ...(purgeRequestId ? { purgeRequestId } : {}),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async readUploadIntent(uploadId: string): Promise<UploadIntentRow> {
    const result = await this.pool.query<UploadIntentRow>(
      `
        SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
               original_file_name, staged_object_key, expected_sha256,
               expected_byte_size, expected_mime_type, expected_width,
               expected_height, captured_at, state, expires_at, completed_at
        FROM rockdev.photo_upload_intents
        WHERE id = $1
      `,
      [uploadId],
    );
    const intent = result.rows[0];
    if (!intent) throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
    return intent;
  }

  private uploadIntentExpired(intent: UploadIntentRow): boolean {
    return intent.expires_at.getTime() <= this.now().getTime();
  }

  private async recordUploadIntentRejected(
    actorUserId: string,
    uploadId: string,
    rejectionCode:
      | "upload_bytes_rejected"
      | "image_decode_rejected"
      | "image_evidence_rejected",
    rejectionReceipt: UploadGatewayRejectionReceipt | undefined,
    rejectionReceiptSha256: string | undefined,
  ): Promise<RockdevPhotoUploadCompletionResponse | undefined> {
    if (
      !rejectionReceipt ||
      !rejectionReceiptSha256 ||
      createHash("sha256").update(canonicalJson(rejectionReceipt), "utf8").digest("hex") !==
        rejectionReceiptSha256
    ) {
      throw this.gatewayUnavailable();
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<UploadIntentRow & {
        gateway_rejection_code: string | null;
        gateway_rejection_receipt: UploadGatewayRejectionReceipt | null;
        gateway_rejection_receipt_sha256: string | null;
      }>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at,
                 gateway_rejection_code, gateway_rejection_receipt,
                 gateway_rejection_receipt_sha256
          FROM rockdev.photo_upload_intents
          WHERE id = $1
          FOR UPDATE
        `,
        [uploadId],
      );
      const intent = locked.rows[0];
      if (!intent) {
        throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
      }
      if (intent.uploader_user_id !== actorUserId) {
        throw new RockdevPhotoPolicyError("upload_not_owned", "Photo upload belongs to another user");
      }
      if (intent.state === "COMPLETED") {
        const response = await this.completedUploadResponse(intent, client);
        await client.query("COMMIT");
        return response;
      }
      if (
        rejectionReceipt.uploadId !== intent.id ||
        rejectionReceipt.stagedObjectKey !== intent.staged_object_key ||
        rejectionReceipt.expectedSha256 !== intent.expected_sha256 ||
        rejectionReceipt.expectedByteSize !== this.safeInteger(
          intent.expected_byte_size,
          "expected byte size",
        ) ||
        rejectionReceipt.expectedMimeType !== intent.expected_mime_type ||
        rejectionReceipt.expectedWidth !== intent.expected_width ||
        rejectionReceipt.expectedHeight !== intent.expected_height ||
        rejectionReceipt.reason !== rejectionCode
      ) {
        throw this.gatewayUnavailable();
      }
      if (
        intent.state === "CANCELLED" &&
        intent.gateway_rejection_code === rejectionCode &&
        intent.gateway_rejection_receipt_sha256 === rejectionReceiptSha256 &&
        canonicalJson(intent.gateway_rejection_receipt) === canonicalJson(rejectionReceipt)
      ) {
        await client.query("COMMIT");
        return undefined;
      }
      if (intent.state !== "PENDING") {
        throw new RockdevPhotoPolicyError(
          "upload_terminal",
          "Photo upload intent is already terminal",
        );
      }
      const transitioned = await client.query(
        `
          UPDATE rockdev.photo_upload_intents
          SET state = 'CANCELLED', gateway_rejection_code = $2,
              gateway_rejection_receipt = $3::jsonb,
              gateway_rejection_receipt_sha256 = $4
          WHERE id = $1 AND state = 'PENDING'
          RETURNING id
        `,
        [uploadId, rejectionCode, JSON.stringify(rejectionReceipt), rejectionReceiptSha256],
      );
      if (transitioned.rowCount !== 1) {
        throw new Error("pending photo upload rejection transition did not update exactly one row");
      }
      const detail = {
        mutationId: intent.mutation_id,
        boulderId: intent.boulder_id,
        expectedSha256: intent.expected_sha256,
        rejectionCode,
        rejectionReceiptSha256,
        rejectionReceipt,
      };
      await this.audit(
        client,
        actorUserId,
        "rockdev.photo.upload_intent.rejected",
        intent.id,
        detail,
      );
      await this.enqueue(client, "rockdev.photo.upload_intent.rejected", intent.id, {
        uploadId: intent.id,
        actorUserId,
        ...detail,
      });
      await client.query("COMMIT");
      return undefined;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async recordUploadIntentExpired(
    client: PoolClient,
    intent: UploadIntentRow,
    actorUserId: string,
  ): Promise<void> {
    const transitioned = await client.query(
      `
        UPDATE rockdev.photo_upload_intents
        SET state = 'EXPIRED'
        WHERE id = $1 AND state = 'PENDING'
        RETURNING id
      `,
      [intent.id],
    );
    if (transitioned.rowCount !== 1) {
      throw new Error("pending photo upload expiry transition did not update exactly one row");
    }
    const detail = {
      mutationId: intent.mutation_id,
      boulderId: intent.boulder_id,
      expectedSha256: intent.expected_sha256,
      expiresAt: intent.expires_at.toISOString(),
    };
    await this.audit(
      client,
      actorUserId,
      "rockdev.photo.upload_intent.expired",
      intent.id,
      detail,
    );
    await this.enqueue(client, "rockdev.photo.upload_intent.expired", intent.id, {
      uploadId: intent.id,
      actorUserId,
      ...detail,
    });
  }

  private async resolveExpiredUpload(
    actorUserId: string,
    uploadId: string,
  ): Promise<UploadExpiryResolution> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<UploadIntentRow>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at
          FROM rockdev.photo_upload_intents
          WHERE id = $1
          FOR UPDATE
        `,
        [uploadId],
      );
      const intent = locked.rows[0];
      if (!intent) {
        throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
      }
      if (intent.uploader_user_id !== actorUserId) {
        throw new RockdevPhotoPolicyError("upload_not_owned", "Photo upload belongs to another user");
      }

      let resolution: UploadExpiryResolution;
      if (intent.state === "COMPLETED") {
        resolution = {
          state: "COMPLETED",
          response: await this.completedUploadResponse(intent, client),
        };
      } else if (intent.state === "EXPIRED") {
        resolution = { state: "EXPIRED" };
      } else if (intent.state !== "PENDING") {
        resolution = { state: "TERMINAL" };
      } else if (!this.uploadIntentExpired(intent)) {
        resolution = { state: "NOT_EXPIRED" };
      } else {
        await this.recordUploadIntentExpired(client, intent, actorUserId);
        resolution = { state: "EXPIRED" };
      }
      await client.query("COMMIT");
      return resolution;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private assertUploadFinalizeEligible(intent: UploadIntentRow, actorUserId: string): void {
    if (intent.uploader_user_id !== actorUserId) {
      throw new RockdevPhotoPolicyError("upload_not_owned", "Photo upload belongs to another user");
    }
    if (intent.state === "COMPLETED") return;
    if (intent.state !== "PENDING") {
      throw new RockdevPhotoPolicyError("upload_terminal", "Photo upload intent is already terminal");
    }
  }

  private assertVerifiedUpload(
    intent: UploadIntentRow,
    verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>,
  ): void {
    const expectedSize = this.safeInteger(intent.expected_byte_size, "expected byte size");
    const digestShape = /^[a-f0-9]{64}$/u;
    if (
      verified.sha256 !== intent.expected_sha256 ||
      verified.byteSize !== expectedSize ||
      verified.mimeType !== intent.expected_mime_type ||
      verified.width !== intent.expected_width ||
      verified.height !== intent.expected_height ||
      !digestShape.test(verified.canonicalPixelSha256) ||
      !digestShape.test(verified.pixelDecoderSha256) ||
      verified.objectKey !== `sha256/${verified.sha256.slice(0, 2)}/${verified.sha256}` ||
      !Number.isFinite(new Date(verified.verifiedAt).getTime()) ||
      new Date(verified.verifiedAt).getTime() > intent.expires_at.getTime()
    ) {
      throw new RockdevPhotoPolicyError(
        "upload_verification_failed",
        "Staged object does not match the immutable upload declaration",
      );
    }
  }

  private async completedUploadResponse(
    intent: UploadIntentRow,
    queryable: Pick<DatabasePool, "query"> = this.pool,
  ): Promise<RockdevPhotoUploadCompletionResponse> {
    const result = await queryable.query<{
      photo_id: string;
      blob_sha256: string;
      completed_at: Date;
    }>(
      `
        SELECT photo.id AS photo_id, blob.sha256 AS blob_sha256,
               intent.completed_at
        FROM rockdev.photo_upload_intents AS intent
        JOIN rockdev.photo_submissions AS submission ON submission.upload_intent_id = intent.id
        JOIN rockdev.protected_photos AS photo ON photo.submission_id = submission.id
        JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
        WHERE intent.id = $1 AND intent.state = 'COMPLETED'
      `,
      [intent.id],
    );
    const row = result.rows[0];
    if (!row) throw new Error("completed upload has no protected photo");
    return RockdevPhotoUploadCompletionResponseSchema.parse({
      uploadId: intent.id,
      photoId: row.photo_id,
      blobSha256: row.blob_sha256,
      completedAt: row.completed_at.toISOString(),
    });
  }

  private async siteAvailability(
    queryable: Pick<DatabasePool, "query">,
    siteId: string,
    lock = false,
  ): Promise<SiteAvailabilityRow | undefined> {
    const result = await queryable.query<SiteAvailabilityRow>(
      `
        SELECT id, current_state, archived_at
        FROM rockdev.development_sites
        WHERE id = $1
        ${lock ? "FOR UPDATE" : ""}
      `,
      [siteId],
    );
    return result.rows[0];
  }

  private async decision(actorUserId: string, permission: RockdevMediaPermission): Promise<boolean> {
    const decision = await this.#access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    return decision.allowed;
  }

  private async requirePermission(actorUserId: string, permission: RockdevMediaPermission): Promise<void> {
    const decision = await this.#access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    if (!decision.allowed) {
      throw new RockdevPhotoPolicyError(
        "permission_denied",
        `Permission ${permission} is required`,
        permission,
        decision.reason,
      );
    }
  }

  private requireGateway(): RockdevMediaGateway {
    if (!this.gateway) {
      throw new RockdevPhotoPolicyError(
        "media_gateway_unavailable",
        "Rockdev protected-media gateway is not configured",
      );
    }
    return this.gateway;
  }

  private async gatewayCall<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch {
      throw this.gatewayUnavailable();
    }
  }

  private gatewayUnavailable(): RockdevPhotoPolicyError {
    return new RockdevPhotoPolicyError(
      "media_gateway_unavailable",
      "Rockdev protected-media gateway could not complete the request",
    );
  }

  private requestDigest(kind: string, body: unknown): string {
    return createHash("sha256")
      .update(canonicalJson({ schemaVersion: 1, kind, body }))
      .digest("hex");
  }

  private async lockMutation(client: PoolClient, actorUserId: string, mutationId: string): Promise<void> {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`rockdev-media:${actorUserId}:${mutationId}`],
    );
  }

  private async audit(
    client: PoolClient,
    actorUserId: string,
    action: string,
    targetId: string,
    detail: unknown,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO audit.events (actor_user_id, action, target_type, target_id, detail)
        VALUES ($1, $2, 'rockdev.media_workflow', $3, $4::jsonb)
      `,
      [actorUserId, action, targetId, JSON.stringify(detail)],
    );
  }

  private async enqueue(
    client: PoolClient,
    topic: string,
    aggregateId: string,
    payload: unknown,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ($1, $2, $3::jsonb)
      `,
      [topic, aggregateId, JSON.stringify(payload)],
    );
  }

  private safeInteger(value: string, label: string): number {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(`${label} exceeds the safe integer range`);
    }
    return parsed;
  }
}
