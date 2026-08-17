import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, type UploadGatewayRejectionReceipt } from "@topomare/contracts";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import {
  RockdevMediaGatewayRejection,
  RockdevPhotoPolicyError,
  RockdevPhotoService,
  type RockdevMediaGateway,
} from "../src/rockdev/photo-service.js";
import { RockdevSiteService } from "../src/rockdev/site-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl });
const contributorId = randomUUID();
const otherContributorId = randomUUID();
const administratorId = randomUUID();
const noAccessId = randomUUID();

class VerifiedMediaGateway implements RockdevMediaGateway {
  readonly declarations = new Map<string, {
    stagedObjectKey: string;
    sha256: string;
    byteSize: number;
    mimeType: string;
    width: number;
    height: number;
    expiresAt: string;
  }>();
  readonly finalized = new Map<
    string,
    Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>
  >();
  corruptNextFinalize = false;
  failNextRead = false;
  timeoutAfterNextFinalize = false;
  rejectNextFinalize:
    | "upload_bytes_rejected"
    | "image_decode_rejected"
    | "image_evidence_rejected"
    | undefined;
  finalizeCalls = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  async authorizeUpload(input: Parameters<RockdevMediaGateway["authorizeUpload"]>[0]) {
    this.declarations.set(input.uploadId, {
      stagedObjectKey: input.stagedObjectKey,
      sha256: input.expectedSha256,
      byteSize: input.expectedByteSize,
      mimeType: input.expectedMimeType,
      width: input.expectedWidth,
      height: input.expectedHeight,
      expiresAt: input.expiresAt,
    });
    return {
      uploadUrl: `https://media.test.invalid/uploads/${input.uploadId}`,
      uploadMethod: "PUT" as const,
      requiredHeaders: {
        "content-type": input.expectedMimeType,
        "x-content-sha256": input.expectedSha256,
      },
    };
  }

  async finalizeUpload(input: Parameters<RockdevMediaGateway["finalizeUpload"]>[0]) {
    this.finalizeCalls += 1;
    const replay = this.finalized.get(input.uploadId);
    if (replay) return replay;
    const declaration = this.declarations.get(input.uploadId);
    if (!declaration || declaration.stagedObjectKey !== input.stagedObjectKey) {
      throw new Error("missing test upload declaration");
    }
    if (this.rejectNextFinalize) {
      const code = this.rejectNextFinalize;
      this.rejectNextFinalize = undefined;
      const receipt: UploadGatewayRejectionReceipt = {
        schemaVersion: 1,
        uploadId: input.uploadId,
        stagedObjectKey: declaration.stagedObjectKey,
        expectedSha256: declaration.sha256,
        expectedByteSize: declaration.byteSize,
        expectedMimeType: declaration.mimeType as "image/jpeg" | "image/png" | "image/webp",
        expectedWidth: declaration.width,
        expectedHeight: declaration.height,
        observedSha256: code === "upload_bytes_rejected" ? "e".repeat(64) : declaration.sha256,
        observedByteSize: code === "upload_bytes_rejected"
          ? declaration.byteSize + 1
          : declaration.byteSize,
        pixelDecoderSha256: "d".repeat(64),
        observedImageEvidence: code === "image_evidence_rejected"
          ? {
              mimeType: declaration.mimeType as "image/jpeg" | "image/png" | "image/webp",
              width: declaration.width + 1,
              height: declaration.height,
              canonicalPixelSha256: "c".repeat(64),
            }
          : null,
        reason: code,
        rejectedAt: this.now().toISOString(),
      };
      throw new RockdevMediaGatewayRejection(
        code,
        422,
        receipt,
        createHash("sha256").update(canonicalJson(receipt), "utf8").digest("hex"),
      );
    }
    if (new Date(declaration.expiresAt).getTime() <= this.now().getTime()) {
      throw new RockdevMediaGatewayRejection("upload_not_finalizable", 409);
    }
    const sha256 = this.corruptNextFinalize ? "e".repeat(64) : declaration.sha256;
    this.corruptNextFinalize = false;
    const finalized = {
      objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
      sha256,
      byteSize: declaration.byteSize,
      mimeType: declaration.mimeType,
      width: 640,
      height: 480,
      canonicalPixelSha256: "c".repeat(64),
      pixelDecoderSha256: "d".repeat(64),
      verifiedAt: this.now().toISOString(),
    };
    this.finalized.set(input.uploadId, finalized);
    if (this.timeoutAfterNextFinalize) {
      this.timeoutAfterNextFinalize = false;
      throw new Error("simulated timeout after durable gateway finalization");
    }
    return finalized;
  }

  async authorizeRead(input: Parameters<RockdevMediaGateway["authorizeRead"]>[0]) {
    if (this.failNextRead) {
      this.failNextRead = false;
      throw new Error("simulated media gateway outage");
    }
    return {
      url: `https://media.test.invalid/read/${input.photoId}?digest=${input.sha256}`,
      expiresAt: "2026-08-17T12:05:00.000Z",
    };
  }
}

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

async function grantRole(userId: string, roleKey: "contributor" | "admin"): Promise<void> {
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role.id, 'rockdev-media-lifecycle-integration', $1
      FROM iam.roles AS role
      WHERE role.application_key = 'rockdev' AND role.key = $2
    `,
    [userId, roleKey],
  );
}

beforeAll(async () => {
  await Promise.all([
    createUser(contributorId, "Media contributor"),
    createUser(otherContributorId, "Other media contributor"),
    createUser(administratorId, "Media administrator"),
    createUser(noAccessId, "Media no access"),
  ]);
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await Promise.all([
    grantRole(contributorId, "contributor"),
    grantRole(otherContributorId, "contributor"),
    grantRole(administratorId, "admin"),
  ]);
});

afterAll(async () => {
  await pool.end();
});

describe("Rockdev direct boulder, protected-photo, and topo lifecycle", () => {
  it("enforces provenance, digest verification, freeze-time deletion, and one layer per line", async () => {
    const gateway = new VerifiedMediaGateway();
    const access = new AccessService(pool);
    const media = new RockdevPhotoService(pool, access, gateway);
    const sites = new RockdevSiteService(pool, access);
    const createdSite = await sites.create(contributorId, {
      mutationId: randomUUID(),
      name: "Lifecycle test prospect",
      location: { type: "Point", coordinates: [-9.1234, 38.7123] },
    });

    await expect(media.listSiteMedia(noAccessId, createdSite.site.id)).rejects.toMatchObject<
      Partial<RockdevPhotoPolicyError>
    >({ code: "permission_denied", permission: "rockdev.view" });

    const boulderMutationId = randomUUID();
    const boulderRequest = {
      mutationId: boulderMutationId,
      name: "Lifecycle Block",
      notes: "Web-created working boulder",
    };
    const boulder = await media.createBoulder(contributorId, createdSite.site.id, boulderRequest);
    expect(boulder).toMatchObject({
      replayed: false,
      boulder: { source: "DIRECT", photos: [] },
    });
    expect(await media.createBoulder(contributorId, createdSite.site.id, boulderRequest)).toEqual({
      ...boulder,
      replayed: true,
    });
    await expect(
      media.createBoulder(contributorId, createdSite.site.id, {
        ...boulderRequest,
        name: "Conflicting retry",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "idempotency_conflict" });
    expect(
      (
        await pool.query<{
          source_kind: string;
          source_project_id: string | null;
          source_feature_id: string | null;
        }>(
          `
            SELECT source_kind, source_project_id, source_feature_id
            FROM rockdev.boulders WHERE id = $1
          `,
          [boulder.boulder.id],
        )
      ).rows[0],
    ).toEqual({ source_kind: "DIRECT", source_project_id: null, source_feature_id: null });

    const upload = async (sha256: string) => {
      const intent = await media.createUploadIntent(contributorId, boulder.boulder.id, {
        mutationId: randomUUID(),
        fileName: `${sha256.slice(0, 4)}.jpg`,
        byteSize: 4_096,
        mimeType: "image/jpeg",
        sha256,
        width: 640,
        height: 480,
        capturedAt: "2026-08-17T11:30:00.000Z",
      });
      expect(intent.requiredHeaders["x-content-sha256"]).toBe(sha256);
      return media.completeUpload(contributorId, intent.uploadId, {});
    };
    const uniqueDigest = () =>
      `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;

    gateway.corruptNextFinalize = true;
    const rejectedIntent = await media.createUploadIntent(contributorId, boulder.boulder.id, {
      mutationId: randomUUID(),
      fileName: "corrupt.jpg",
      byteSize: 4_096,
      mimeType: "image/jpeg",
      sha256: "f".repeat(64),
      width: 640,
      height: 480,
      capturedAt: "2026-08-17T11:30:00.000Z",
    });
    await expect(media.completeUpload(contributorId, rejectedIntent.uploadId, {})).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "upload_verification_failed" });
    expect(
      (
        await pool.query<{ count: number }>(
          `
            SELECT count(*)::int AS count
            FROM rockdev.photo_submissions WHERE upload_intent_id = $1
          `,
          [rejectedIntent.uploadId],
        )
      ).rows[0]?.count,
    ).toBe(0);

    gateway.rejectNextFinalize = "image_decode_rejected";
    const gatewayRejectedIntent = await media.createUploadIntent(
      contributorId,
      boulder.boulder.id,
      {
        mutationId: randomUUID(),
        fileName: "decoder-rejected.jpg",
        byteSize: 4_096,
        mimeType: "image/jpeg",
        sha256: "9".repeat(64),
        width: 640,
        height: 480,
        capturedAt: "2026-08-17T11:30:00.000Z",
      },
    );
    await expect(
      media.completeUpload(contributorId, gatewayRejectedIntent.uploadId, {}),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({
      code: "upload_verification_failed",
    });
    expect((
      await pool.query<{
        state: string;
        gateway_rejection_code: string;
        terminal_at: Date;
        cleanup_count: number;
        cleanup_event_count: number;
      }>(
        `
          SELECT intent.state, intent.gateway_rejection_code, intent.terminal_at,
                 (SELECT count(*)::int
                  FROM rockdev.media_cleanup_requests AS request
                  WHERE request.upload_intent_id = intent.id
                    AND request.state = 'REQUESTED') AS cleanup_count,
                 (SELECT count(*)::int
                  FROM rockdev.media_cleanup_events AS event
                  JOIN rockdev.media_cleanup_requests AS request
                    ON request.id = event.request_id
                  WHERE request.upload_intent_id = intent.id
                    AND event.event_kind = 'REQUESTED') AS cleanup_event_count
          FROM rockdev.photo_upload_intents AS intent
          WHERE intent.id = $1
        `,
        [gatewayRejectedIntent.uploadId],
      )
    ).rows[0]).toMatchObject({
      state: "CANCELLED",
      gateway_rejection_code: "image_decode_rejected",
      terminal_at: expect.any(Date),
      cleanup_count: 1,
      cleanup_event_count: 1,
    });

    const deletableDigest = uniqueDigest();
    const routeDigest = uniqueDigest();
    const waitingDigest = uniqueDigest();
    const deletablePhoto = await upload(deletableDigest);
    await expect(
      media.deletePhoto({
        photoId: deletablePhoto.photoId,
        actorUserId: otherContributorId,
        reason: "Not my photo",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "not_photo_uploader" });
    const deleted = await media.deletePhoto({
      photoId: deletablePhoto.photoId,
      actorUserId: contributorId,
      reason: "Uploader rejected this angle",
    });
    expect(deleted).toMatchObject({ created: true, purgeRequestId: expect.any(String) });

    const routePhoto = await upload(routeDigest);
    const waitingPhoto = await upload(waitingDigest);
    gateway.failNextRead = true;
    await expect(media.authorizePhotoRead(contributorId, routePhoto.photoId)).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "media_gateway_unavailable" });
    expect(
      (
        await pool.query<{ count: number }>(
          `
            SELECT count(*)::int AS count
            FROM audit.events
            WHERE action = 'rockdev.photo.read_authorization.issued'
              AND target_id = $1::text
          `,
          [routePhoto.photoId],
        )
      ).rows[0]?.count,
    ).toBe(0);
    await expect(media.authorizePhotoRead(noAccessId, routePhoto.photoId)).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "permission_denied" });
    const readAuthorization = await media.authorizePhotoRead(contributorId, routePhoto.photoId);
    expect(readAuthorization).toMatchObject({ sha256: routeDigest });
    const readAudit = (
      await pool.query<{ detail: Record<string, unknown> }>(
        `
          SELECT detail
          FROM audit.events
          WHERE action = 'rockdev.photo.read_authorization.issued'
            AND target_id = $1::text
        `,
        [routePhoto.photoId],
      )
    ).rows;
    expect(readAudit).toEqual([{
      detail: {
        blobSha256: routeDigest,
        expiresAt: readAuthorization.expiresAt,
      },
    }]);
    expect(JSON.stringify(readAudit)).not.toMatch(/url|capability|cap\b/iu);
    const beforeTopo = await media.listSiteMedia(contributorId, createdSite.site.id);
    const listedRoutePhoto = beforeTopo.boulders[0]?.photos.find(
      (photo) => photo.id === routePhoto.photoId,
    );
    expect(listedRoutePhoto).toMatchObject({
      frozen: false,
      canStartTopo: true,
      uploadedByCurrentUser: true,
      canDelete: true,
    });

    const topo = await media.startTopo(contributorId, routePhoto.photoId, {
      expectedBackgroundPixelSha256: "c".repeat(64),
    });
    expect(topo).toMatchObject({
      created: true,
      state: "PENDING_PROVISION",
      photoBlobSha256: routeDigest,
      backgroundPixelSha256: "c".repeat(64),
      bootstrapContract: {
        schemaVersion: 2,
        photoLayer: {
          role: "PHOTO",
          position: "BOTTOM",
          writePolicy: "OPERATOR_ONLY",
          locked: true,
        },
      },
    });
    expect(
      await media.startTopo(contributorId, routePhoto.photoId, {
        expectedBackgroundPixelSha256: "c".repeat(64),
      }),
    ).toMatchObject({ drawingDocumentId: topo.drawingDocumentId, created: false });
    expect(
      (
        await pool.query<{ freeze_state: string; frozen_at: Date | null }>(
          "SELECT freeze_state, frozen_at FROM rockdev.protected_photos WHERE id = $1",
          [routePhoto.photoId],
        )
      ).rows[0],
    ).toMatchObject({ freeze_state: "FROZEN", frozen_at: expect.any(Date) });

    const lineMutationId = randomUUID();
    const firstLine = await media.createLine(contributorId, topo.drawingDocumentId, {
      mutationId: lineMutationId,
      label: "Orange arete",
      problemName: "Sunset Arete",
      gradeSystem: "Font",
      gradeValue: "6B",
    });
    expect(firstLine).toMatchObject({ replayed: false, stableCode: expect.stringMatching(/^R/u) });
    expect(
      await media.createLine(contributorId, topo.drawingDocumentId, {
        mutationId: lineMutationId,
        label: "Orange arete",
        problemName: "Sunset Arete",
        gradeSystem: "Font",
        gradeValue: "6B",
      }),
    ).toEqual({ ...firstLine, replayed: true });
    const secondLine = await media.createLine(contributorId, topo.drawingDocumentId, {
      mutationId: randomUUID(),
      label: "Blue face",
      problemName: "Evening Face",
    });
    expect(secondLine.semanticLayerId).not.toBe(firstLine.semanticLayerId);
    expect(
      (
        await pool.query<{ count: number; semantic_count: number }>(
          `
            SELECT count(*)::int AS count,
                   count(DISTINCT semantic_layer_id)::int AS semantic_count
            FROM rockdev.topo_lines WHERE drawing_document_id = $1
          `,
          [topo.drawingDocumentId],
        )
      ).rows[0],
    ).toEqual({ count: 2, semantic_count: 2 });

    await expect(
      media.deletePhoto({
        photoId: routePhoto.photoId,
        actorUserId: contributorId,
        reason: "Uploader tries after drawing started",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "photo_frozen" });
    await expect(
      pool.query(
        "UPDATE rockdev.drawing_documents SET background_pixel_sha256 = $2 WHERE id = $1",
        [topo.drawingDocumentId, "0".repeat(64)],
      ),
    ).rejects.toThrow(/background identity cannot be changed/u);

    const busted = await sites.transition(contributorId, createdSite.site.id, {
      mutationId: randomUUID(),
      expectedStateVersion: createdSite.site.stateVersion,
      state: "BUSTED",
      reason: "Access is no longer possible",
      observedAt: "2026-08-17T13:00:00.000Z",
    });
    expect(busted.site.acceptsNewBoulderMedia).toBe(false);
    await expect(
      media.createBoulder(contributorId, createdSite.site.id, {
        mutationId: randomUUID(),
        name: "Rejected on busted site",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "site_unavailable" });
    await expect(
      media.createUploadIntent(contributorId, boulder.boulder.id, {
        mutationId: randomUUID(),
        fileName: "rejected.jpg",
        byteSize: 100,
        mimeType: "image/jpeg",
        sha256: "8".repeat(64),
        width: 10,
        height: 10,
        capturedAt: "2026-08-17T13:01:00.000Z",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "boulder_unavailable" });
    await expect(
      media.startTopo(contributorId, waitingPhoto.photoId, {
        expectedBackgroundPixelSha256: "c".repeat(64),
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "site_unavailable" });
    await expect(
      media.createLine(contributorId, topo.drawingDocumentId, {
        mutationId: randomUUID(),
        label: "Rejected line",
        problemName: "No access",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "drawing_unavailable" });

    const adminDeletion = await media.deletePhoto({
      photoId: routePhoto.photoId,
      actorUserId: administratorId,
      reason: "Administrative removal after topo drafting",
    });
    expect(adminDeletion).toMatchObject({ created: true });
    expect(adminDeletion.purgeRequestId).toBeUndefined();
    const workflowCounts = (
      await pool.query<{ audit_count: number; outbox_count: number; idempotency_count: number }>(
        `
          SELECT
            (SELECT count(*)::int FROM audit.events
             WHERE target_type = 'rockdev.media_workflow'
               AND action IN ('rockdev.topo.started', 'rockdev.topo.line.created')
               AND (
                 target_id = $1::text
                 OR detail ->> 'drawingDocumentId' = $1::text
               )) AS audit_count,
            (SELECT count(*)::int FROM rockdev.outbox
             WHERE aggregate_id = $1::uuid
               AND topic IN ('drawpile.document.provision', 'drawpile.route_layer.create')) AS outbox_count,
            (SELECT count(DISTINCT payload ->> 'idempotencyKey')::int FROM rockdev.outbox
             WHERE aggregate_id = $1::uuid
               AND topic IN ('drawpile.document.provision', 'drawpile.route_layer.create')) AS idempotency_count
        `,
        [topo.drawingDocumentId],
      ),
    ).rows[0];
    expect(workflowCounts).toEqual({
      audit_count: 3,
      outbox_count: 3,
      idempotency_count: 3,
    });
  });

  it("recovers the exact durable gateway receipt after a finalize timeout and intent expiry", async () => {
    let nowMs = Date.now() + 60_000;
    const now = () => new Date(nowMs);
    const gateway = new VerifiedMediaGateway(now);
    const access = new AccessService(pool);
    const media = new RockdevPhotoService(pool, access, gateway, now);
    const sites = new RockdevSiteService(pool, access);
    const createdSite = await sites.create(contributorId, {
      mutationId: randomUUID(),
      name: `Finalize recovery ${randomUUID()}`,
      location: { type: "Point", coordinates: [-9.11, 38.7] },
    });
    const boulder = await media.createBoulder(contributorId, createdSite.site.id, {
      mutationId: randomUUID(),
      name: "Finalize recovery block",
    });
    const digest = `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
    const intent = await media.createUploadIntent(contributorId, boulder.boulder.id, {
      mutationId: randomUUID(),
      fileName: "recovery.jpg",
      byteSize: 4_096,
      mimeType: "image/jpeg",
      sha256: digest,
      width: 640,
      height: 480,
      capturedAt: now().toISOString(),
    });

    await expect(media.completeUpload(otherContributorId, intent.uploadId, {})).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "upload_not_owned" });
    expect(gateway.finalizeCalls).toBe(0);

    gateway.timeoutAfterNextFinalize = true;
    await expect(media.completeUpload(contributorId, intent.uploadId, {})).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "media_gateway_unavailable" });
    expect(gateway.finalizeCalls).toBe(1);
    expect(gateway.finalized.has(intent.uploadId)).toBe(true);
    expect(
      (
        await pool.query<{ state: string; submission_count: number }>(
          `
            SELECT intent.state,
                   (SELECT count(*)::int FROM rockdev.photo_submissions
                    WHERE upload_intent_id = intent.id) AS submission_count
            FROM rockdev.photo_upload_intents AS intent
            WHERE intent.id = $1
          `,
          [intent.uploadId],
        )
      ).rows[0],
    ).toEqual({ state: "PENDING", submission_count: 0 });

    nowMs += 16 * 60 * 1_000;
    const recovered = await media.completeUpload(contributorId, intent.uploadId, {});
    expect(recovered).toMatchObject({ uploadId: intent.uploadId, blobSha256: digest });
    expect(gateway.finalizeCalls).toBe(2);
    await expect(media.completeUpload(contributorId, intent.uploadId, {})).resolves.toEqual(recovered);
    expect(gateway.finalizeCalls).toBe(2);
    expect(
      (
        await pool.query<{ state: string; submission_count: number; accepted_count: number }>(
          `
            SELECT intent.state,
                   (SELECT count(*)::int FROM rockdev.photo_submissions
                    WHERE upload_intent_id = intent.id) AS submission_count,
                   (SELECT count(*)::int FROM audit.events
                    WHERE action = 'rockdev.photo.direct.accepted'
                      AND detail ->> 'uploadId' = intent.id::text) AS accepted_count
            FROM rockdev.photo_upload_intents AS intent
            WHERE intent.id = $1
          `,
          [intent.uploadId],
        )
      ).rows[0],
    ).toEqual({ state: "COMPLETED", submission_count: 1, accepted_count: 1 });
  });

  it("commits deterministic expired-finalization closure with audit and outbox evidence", async () => {
    let nowMs = Date.now() + 60_000;
    const now = () => new Date(nowMs);
    const gateway = new VerifiedMediaGateway(now);
    const access = new AccessService(pool);
    const media = new RockdevPhotoService(pool, access, gateway, now);
    const sites = new RockdevSiteService(pool, access);
    const createdSite = await sites.create(contributorId, {
      mutationId: randomUUID(),
      name: `Finalize expiry ${randomUUID()}`,
      location: { type: "Point", coordinates: [-9.1, 38.69] },
    });
    const boulder = await media.createBoulder(contributorId, createdSite.site.id, {
      mutationId: randomUUID(),
      name: "Finalize expiry block",
    });
    const intent = await media.createUploadIntent(contributorId, boulder.boulder.id, {
      mutationId: randomUUID(),
      fileName: "expired.jpg",
      byteSize: 4_096,
      mimeType: "image/jpeg",
      sha256: "7".repeat(64),
      width: 640,
      height: 480,
      capturedAt: now().toISOString(),
    });

    nowMs += 16 * 60 * 1_000;
    await expect(media.completeUpload(contributorId, intent.uploadId, {})).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "upload_expired" });
    expect(gateway.finalizeCalls).toBe(1);
    const evidence = (
      await pool.query<{
        state: string;
        audit_count: number;
        outbox_count: number;
        outbox_payload: Record<string, unknown>;
        submission_count: number;
      }>(
        `
          SELECT intent.state,
                 (SELECT count(*)::int FROM audit.events
                  WHERE action = 'rockdev.photo.upload_intent.expired'
                    AND target_id = intent.id::text) AS audit_count,
                 (SELECT count(*)::int FROM rockdev.outbox
                  WHERE topic = 'rockdev.photo.upload_intent.expired'
                    AND aggregate_id = intent.id) AS outbox_count,
                 (SELECT payload FROM rockdev.outbox
                  WHERE topic = 'rockdev.photo.upload_intent.expired'
                    AND aggregate_id = intent.id) AS outbox_payload,
                 (SELECT count(*)::int FROM rockdev.photo_submissions
                  WHERE upload_intent_id = intent.id) AS submission_count
          FROM rockdev.photo_upload_intents AS intent
          WHERE intent.id = $1
        `,
        [intent.uploadId],
      )
    ).rows[0];
    expect(evidence).toMatchObject({
      state: "EXPIRED",
      audit_count: 1,
      outbox_count: 1,
      submission_count: 0,
      outbox_payload: {
        uploadId: intent.uploadId,
        actorUserId: contributorId,
        expectedSha256: "7".repeat(64),
      },
    });
    expect(JSON.stringify(evidence?.outbox_payload)).not.toMatch(/delete|purge|objectKey|notBefore/iu);
    await expect(media.completeUpload(contributorId, intent.uploadId, {})).rejects
      .toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "upload_terminal" });
    expect(gateway.finalizeCalls).toBe(1);
  });

  it("commits replay-detected upload expiry before returning the domain error", async () => {
    let nowMs = Date.now() + 60_000;
    const now = () => new Date(nowMs);
    const gateway = new VerifiedMediaGateway(now);
    const access = new AccessService(pool);
    const media = new RockdevPhotoService(pool, access, gateway, now);
    const sites = new RockdevSiteService(pool, access);
    const createdSite = await sites.create(contributorId, {
      mutationId: randomUUID(),
      name: `Intent replay expiry ${randomUUID()}`,
      location: { type: "Point", coordinates: [-9.09, 38.68] },
    });
    const boulder = await media.createBoulder(contributorId, createdSite.site.id, {
      mutationId: randomUUID(),
      name: "Intent replay expiry block",
    });
    const request = {
      mutationId: randomUUID(),
      fileName: "expired-replay.jpg",
      byteSize: 4_096,
      mimeType: "image/jpeg",
      sha256: "6".repeat(64),
      width: 640,
      height: 480,
      capturedAt: now().toISOString(),
    };
    const intent = await media.createUploadIntent(
      contributorId,
      boulder.boulder.id,
      request,
    );

    nowMs += 16 * 60 * 1_000;
    await expect(
      media.createUploadIntent(contributorId, boulder.boulder.id, request),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "upload_expired" });
    expect(
      (
        await pool.query<{ state: string; audit_count: number; outbox_count: number }>(
          `
            SELECT intent.state,
                   (SELECT count(*)::int FROM audit.events
                    WHERE action = 'rockdev.photo.upload_intent.expired'
                      AND target_id = intent.id::text) AS audit_count,
                   (SELECT count(*)::int FROM rockdev.outbox
                    WHERE topic = 'rockdev.photo.upload_intent.expired'
                      AND aggregate_id = intent.id) AS outbox_count
            FROM rockdev.photo_upload_intents AS intent
            WHERE intent.id = $1
          `,
          [intent.uploadId],
        )
      ).rows[0],
    ).toEqual({ state: "EXPIRED", audit_count: 1, outbox_count: 1 });
  });
});
