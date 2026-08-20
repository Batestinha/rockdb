import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  CatalogMediaCopyReceiptV1Schema,
  CatalogProposalEnvelopeV1Schema,
  RockdevPromotionSnapshotPayloadV1Schema,
  type CatalogMediaCopyRequestV1,
} from "@topomare/contracts";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import {
  CatalogMediaImportError,
  CatalogMediaImportService,
  type CatalogMediaObjectImporter,
} from "../src/catalog-media-import-service.js";
import { CatalogProposalReviewService } from "../src/catalog-proposal-review-service.js";
import {
  CatalogPublicationError,
  CatalogPublicationService,
} from "../src/catalog-publication-service.js";
import {
  RockdevPhotoService,
  type RockdevMediaGateway,
} from "../src/rockdev/photo-service.js";
import { RockdevPromotionService } from "../src/rockdev/promotion-service.js";
import { RockdevSiteService } from "../src/rockdev/site-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");
const catalogDatabaseUrl = process.env.TOPOMARE_CATALOG_TEST_DATABASE_URL;

const pool = new Pool({ connectionString: databaseUrl });
const servicePool = catalogDatabaseUrl
  ? new Pool({ connectionString: catalogDatabaseUrl })
  : pool;
const curatorId = randomUUID();
const deniedId = randomUUID();

const digest = (value: string): string => createHash("sha256").update(value).digest("hex");

class VerifiedGateway implements RockdevMediaGateway {
  declarations = new Map<string, Parameters<RockdevMediaGateway["authorizeUpload"]>[0]>();

  async authorizeUpload(input: Parameters<RockdevMediaGateway["authorizeUpload"]>[0]) {
    this.declarations.set(input.uploadId, input);
    return {
      uploadUrl: `https://media.catalog-import.test.invalid/${input.uploadId}`,
      uploadMethod: "PUT" as const,
      requiredHeaders: {
        "content-type": input.expectedMimeType,
        "x-content-sha256": input.expectedSha256,
      },
    };
  }

  async finalizeUpload(input: Parameters<RockdevMediaGateway["finalizeUpload"]>[0]) {
    const declaration = this.declarations.get(input.uploadId);
    if (!declaration) throw new Error("missing upload declaration");
    return {
      objectKey: `sha256/${declaration.expectedSha256.slice(0, 2)}/${declaration.expectedSha256}`,
      sha256: declaration.expectedSha256,
      byteSize: declaration.expectedByteSize,
      mimeType: declaration.expectedMimeType,
      width: 1_024,
      height: 768,
      canonicalPixelSha256: digest(`photo-pixels:${declaration.expectedSha256}`),
      pixelDecoderSha256: digest("rockdev-pixel-decoder-v1"),
      verifiedAt: new Date().toISOString(),
    };
  }

  async authorizeRead() {
    throw new Error("read authorization is not used by this test");
  }
}

class VerifiedCatalogImporter implements CatalogMediaObjectImporter {
  calls: CatalogMediaCopyRequestV1[] = [];
  receipts = new Map<string, ReturnType<typeof CatalogMediaCopyReceiptV1Schema.parse>>();
  requests = new Map<string, string>();

  constructor(private readonly corrupt = false) {}

  async copy(request: CatalogMediaCopyRequestV1) {
    this.calls.push(request);
    const retainedRequest = this.requests.get(request.requestId);
    if (retainedRequest !== undefined) {
      if (retainedRequest !== canonicalJson(request)) throw new Error("copy request conflict");
      return this.receipts.get(request.requestId)!;
    }
    const source = request.source;
    const body = {
      schemaVersion: 1 as const,
      requestId: request.requestId,
      requestSha256: this.corrupt
        ? "0".repeat(64)
        : digest(canonicalJson(request)),
      catalogObjectKey: `catalog/sha256/${source.sha256.slice(0, 2)}/${source.sha256}`,
      sha256: source.sha256,
      byteSize: source.byteSize,
      mimeType: source.mimeType,
      width: source.kind === "ROCKDEV_PHOTO" ? source.width : 1_024,
      height: source.kind === "ROCKDEV_PHOTO" ? source.height : 768,
      canonicalPixelSha256: source.kind === "ROCKDEV_PHOTO"
        ? source.canonicalPixelSha256
        : digest(`photo-pixels:${source.sha256}`),
      pixelDecoderSha256: source.kind === "ROCKDEV_PHOTO"
        ? source.pixelDecoderSha256
        : digest("rockdev-pixel-decoder-v1"),
      verifierId: "catalog-test-copy-v1",
      verifiedAt: new Date().toISOString(),
    };
    const receipt = CatalogMediaCopyReceiptV1Schema.parse({
      ...body,
      receiptSha256: digest(canonicalJson(body)),
    });
    this.requests.set(request.requestId, canonicalJson(request));
    this.receipts.set(request.requestId, receipt);
    return receipt;
  }
}

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

async function grantRole(
  userId: string,
  applicationKey: "rockdev" | "catalog",
  roleKey: "curator",
): Promise<void> {
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role.id, $2, $1
      FROM iam.roles AS role
      WHERE role.application_key = $3 AND role.key = $4
    `,
    [userId, `catalog-media-import-test:${applicationKey}`, applicationKey, roleKey],
  );
}

beforeAll(async () => {
  await Promise.all([
    createUser(curatorId, "Catalog media curator"),
    createUser(deniedId, "Catalog media denied user"),
  ]);
  await pool.query(
    "UPDATE iam.applications SET enabled = true WHERE key IN ('rockdev', 'catalog')",
  );
  await grantRole(curatorId, "rockdev", "curator");
  await grantRole(curatorId, "catalog", "curator");
});

afterAll(async () => {
  if (servicePool !== pool) await servicePool.end();
  await pool.end();
});

async function createSubmittedTopoProposal() {
  const access = new AccessService(pool);
  const gateway = new VerifiedGateway();
  const sites = new RockdevSiteService(pool, access);
  const photos = new RockdevPhotoService(pool, access, gateway);
  const siteCreated = await sites.create(curatorId, {
    mutationId: randomUUID(),
    name: `Catalog media site ${randomUUID()}`,
    location: { type: "Point", coordinates: [-9.14, 38.72] },
  });
  await sites.transition(curatorId, siteCreated.site.id, {
    mutationId: randomUUID(),
    expectedStateVersion: siteCreated.site.stateVersion,
    state: "DEVELOPMENT_STARTED",
    reason: "Catalog media integration evidence is ready",
    observedAt: "2026-08-17T12:00:00.000Z",
  });
  const boulder = await photos.createBoulder(curatorId, siteCreated.site.id, {
    mutationId: randomUUID(),
    name: "Catalog Import Block",
  });
  const photoSha256 = digest(`photo:${randomUUID()}`);
  const upload = await photos.createUploadIntent(curatorId, boulder.boulder.id, {
    mutationId: randomUUID(),
    fileName: "catalog-import.png",
    byteSize: 4_096,
    mimeType: "image/png",
    sha256: photoSha256,
    width: 1_024,
    height: 768,
    capturedAt: "2026-08-17T11:30:00.000Z",
  });
  const completed = await photos.completeUpload(curatorId, upload.uploadId, {});
  const backgroundPixelSha256 = digest(`photo-pixels:${photoSha256}`);
  const drawing = await photos.startTopo(curatorId, completed.photoId, {
    expectedBackgroundPixelSha256: backgroundPixelSha256,
  });
  const line = await photos.createLine(curatorId, drawing.drawingDocumentId, {
    mutationId: randomUUID(),
    label: "Orange arete",
    problemName: "Catalog Orange Arete",
    gradeSystem: "Font",
    gradeValue: "6B",
  });
  const sessionUlid = `0${randomUUID().replaceAll("-", "").slice(0, 25)}`;
  await pool.query(
    `
      UPDATE rockdev.drawing_documents
      SET state = 'ACTIVE', provisioned_at = clock_timestamp(),
          drawpile_session_ulid = $2, drawpile_photo_layer_id = 1
      WHERE id = $1
    `,
    [drawing.drawingDocumentId, sessionUlid],
  );
  await pool.query(
    "UPDATE rockdev.topo_lines SET drawpile_layer_id = 2 WHERE id = $1",
    [line.lineId],
  );

  const exportJobId = randomUUID();
  const bundleId = randomUUID();
  const bundleSha256 = digest(`bundle:${bundleId}`);
  const manifestSha256 = digest(`manifest:${bundleId}`);
  const pngSha256 = photoSha256;
  const adminDescription = (
    await pool.query<{ expected_admin_description_sha256: string }>(
      "SELECT expected_admin_description_sha256 FROM rockdev.drawing_documents WHERE id = $1",
      [drawing.drawingDocumentId],
    )
  ).rows[0]!.expected_admin_description_sha256;
  await pool.query(
    `
      INSERT INTO rockdev.drawing_export_jobs (
        id, drawing_document_id, idempotency_key, requested_by
      ) VALUES ($1, $2, $3, $4)
    `,
    [exportJobId, drawing.drawingDocumentId, `catalog-import-export:${exportJobId}`, curatorId],
  );
  const outboxId = (
    await pool.query<{ id: string }>(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ('drawpile.export.freeze', $1, $2::jsonb)
        RETURNING id::text
      `,
      [drawing.drawingDocumentId, JSON.stringify({ exportJobId })],
    )
  ).rows[0]!.id;
  const executionKey = `catalog-import-cut:${exportJobId}`;
  await pool.query(
    `
      INSERT INTO rockdev.adapter_command_executions (
        idempotency_key, outbox_id, adapter_key, command_topic,
        aggregate_id, payload_sha256
      ) VALUES ($1, $2, 'drawpile', 'drawpile.export.freeze', $3, $4)
    `,
    [executionKey, outboxId, drawing.drawingDocumentId, digest(`cut:${exportJobId}`)],
  );
  await pool.query(
    `
      UPDATE rockdev.drawing_documents
      SET export_freeze_state = 'FREEZING', export_lease_job_id = $2,
          export_lease_expires_at = clock_timestamp() + interval '5 minutes'
      WHERE id = $1
    `,
    [drawing.drawingDocumentId, exportJobId],
  );
  await pool.query(
    `
      UPDATE rockdev.adapter_command_executions
      SET state = 'RUNNING', attempts = 1,
          first_attempted_at = clock_timestamp(), last_attempted_at = clock_timestamp()
      WHERE idempotency_key = $1
    `,
    [executionKey],
  );
  await pool.query(
    `
      UPDATE rockdev.drawing_export_jobs
      SET state = 'RUNNING', started_at = clock_timestamp(),
          adapter_cut_session_ulid = $2, adapter_cut_reset_start_id = 0,
          adapter_cut_history_position = 42, cut_assigned_at = clock_timestamp(),
          cut_assignment_execution_key = $3
      WHERE id = $1
    `,
    [exportJobId, sessionUlid, executionKey],
  );
  await pool.query(
    `
      UPDATE rockdev.drawing_documents
      SET export_freeze_state = 'FROZEN', frozen_cut_session_ulid = $2,
          frozen_cut_reset_start_id = 0, frozen_cut_history_position = 42
      WHERE id = $1
    `,
    [drawing.drawingDocumentId, sessionUlid],
  );
  await pool.query(
    `
      UPDATE rockdev.adapter_command_executions
      SET state = 'SUCCEEDED', completed_at = clock_timestamp(),
          result_payload = $2::jsonb
      WHERE idempotency_key = $1
    `,
    [
      executionKey,
      JSON.stringify({ historyIndex: { sessionUlid, resetStartId: 0, historyPosition: 42 } }),
    ],
  );
  await pool.query(
    "UPDATE rockdev.drawing_export_jobs SET state = 'VERIFYING' WHERE id = $1",
    [exportJobId],
  );
  const rawSha = digest(`raw:${bundleId}`);
  const filteredSha = digest(`filtered:${bundleId}`);
  const deniedAuditSha = digest(`denied:${bundleId}`);
  const manifest = {
    historyIndex: { sessionUlid, resetStartId: 0, historyPosition: 42 },
    rawHistorySha256: rawSha,
    filteredHistorySha256: filteredSha,
    backgroundPixelSha256,
    layers: ["PHOTO", line.semanticLayerId],
  };
  await pool.query(
    `
      INSERT INTO rockdev.drawing_export_bundles (
        id, export_job_id, drawing_document_id,
        cut_session_ulid, cut_reset_start_id, cut_history_position,
        manifest, manifest_sha256, bundle_sha256,
        background_blob_sha256, background_pixel_sha256,
        replayed_background_pixel_sha256, raw_history_sha256,
        filtered_history_sha256, denied_message_count,
        denied_message_audit_sha256, annotation_message_count,
        operator_put_image_count, untrusted_put_image_count,
        photo_drawpile_layer_id, photo_layer_bottom_verified,
        active_line_mapping_verified, route_brush_policy_verified,
        caught_up_index_echo_verified, observed_admin_description_sha256,
        raw_recording_seal_sha256, raw_recording_sealed_at,
        replay_tool_digest_sha256, protocol_digest_sha256,
        acl_verified, replay_verified, verifier_service_id,
        verifier_key_id, verification_signature, verified_at
      ) VALUES (
        $1, $2, $3, $4, 0, 42, $5::jsonb, $6, $7, $8, $9, $9,
        $10, $11, 0, $12, 0, 1, 0, 1, true, true, true, true, $13,
        $14, clock_timestamp(), $15, $16, true, true,
        'drawpile-export-verifier', 'catalog-import-key', $17, clock_timestamp()
      )
    `,
    [
      bundleId,
      exportJobId,
      drawing.drawingDocumentId,
      sessionUlid,
      JSON.stringify(manifest),
      manifestSha256,
      bundleSha256,
      photoSha256,
      backgroundPixelSha256,
      rawSha,
      filteredSha,
      deniedAuditSha,
      adminDescription,
      digest(`seal:${bundleId}`),
      digest("replay-tool-v1"),
      digest("drawpile-protocol-v1"),
      "S".repeat(64),
    ],
  );
  const pngArtifactId = randomUUID();
  await pool.query(
    `
      INSERT INTO rockdev.drawing_export_artifacts (
        id, bundle_id, kind, object_key, sha256, byte_size, mime_type
      ) VALUES
        ($1, $2, 'RAW_DPREC', $3, $4, 100, 'application/octet-stream'),
        ($5, $2, 'ACL_FILTERED_DPREC', $6, $7, 100, 'application/octet-stream'),
        ($8, $2, 'DENIED_MESSAGE_AUDIT', $9, $10, 100, 'application/json'),
        ($11, $2, 'PNG', $12, $13, 4096, 'image/png')
    `,
    [
      randomUUID(), bundleId, `exports/${bundleId}/raw.dprec`, rawSha,
      randomUUID(), `exports/${bundleId}/filtered.dprec`, filteredSha,
      randomUUID(), `exports/${bundleId}/denied.json`, deniedAuditSha,
      pngArtifactId, `sha256/${pngSha256.slice(0, 2)}/${pngSha256}`, pngSha256,
    ],
  );
  await pool.query(
    `
      INSERT INTO rockdev.drawing_export_line_mappings (
        bundle_id, line_id, semantic_layer_id, drawpile_layer_id
      ) VALUES ($1, $2, $3, 2)
    `,
    [bundleId, line.lineId, line.semanticLayerId],
  );
  await pool.query(
    `
      UPDATE rockdev.drawing_export_jobs
      SET state = 'SUCCEEDED', completed_at = clock_timestamp()
      WHERE id = $1
    `,
    [exportJobId],
  );
  await pool.query(
    `
      UPDATE rockdev.drawing_documents
      SET export_freeze_state = 'EDITABLE', export_lease_job_id = NULL,
          export_lease_expires_at = NULL, frozen_cut_session_ulid = NULL,
          frozen_cut_reset_start_id = NULL, frozen_cut_history_position = NULL
      WHERE id = $1
    `,
    [drawing.drawingDocumentId],
  );

  const promotions = new RockdevPromotionService(pool, access);
  const readiness = await promotions.readiness(curatorId, siteCreated.site.id);
  expect(readiness).toMatchObject({ ready: true, blockers: [] });
  const snapshot = await promotions.createSnapshot(curatorId, siteCreated.site.id, {
    expectedAggregateRevision: readiness.aggregateRevision,
    visibility: "MEMBERS",
  });
  const submitted = await promotions.submitSnapshot(curatorId, snapshot.snapshotId, {
    expectedSnapshotSha256: snapshot.snapshotSha256,
    expectedAggregateRevision: snapshot.aggregateRevision,
    visibility: "MEMBERS",
  });
  const envelope = (
    await pool.query<{ payload: { changes: Array<{ localRef: string; entityKind: string }> } }>(
      "SELECT payload FROM catalog.publication_proposals WHERE id = $1",
      [submitted.catalogProposalId],
    )
  ).rows[0]!.payload;
  const topoLocalRef = envelope.changes.find((change) => change.entityKind === "TOPO")!.localRef;
  return {
    proposalId: submitted.catalogProposalId,
    topoLocalRef,
    uploadId: upload.uploadId,
    photoSha256,
    backgroundPixelSha256,
    bundleSha256,
    pngSha256,
    drawingDocumentId: drawing.drawingDocumentId,
    bundleId,
    lineId: line.lineId,
    semanticLayerId: line.semanticLayerId,
  };
}

async function createResubmissionFromProposal(proposalId: string): Promise<string> {
  const original = (
    await pool.query<{
      snapshot_id: string;
      site_id: string;
      next_revision: string;
      visibility: "PRIVATE" | "MEMBERS" | "PUBLIC";
      canonical_payload: unknown;
      payload: unknown;
    }>(
      `
        SELECT snapshot.id AS snapshot_id, snapshot.site_id,
               (SELECT max(candidate.site_aggregate_revision) + 1
                FROM rockdev.promotion_snapshots AS candidate
                WHERE candidate.site_id = snapshot.site_id)::text AS next_revision,
               snapshot.visibility::text AS visibility,
               snapshot.canonical_payload, proposal.payload
        FROM rockdev.catalog_submissions AS submission
        JOIN rockdev.promotion_snapshots AS snapshot ON snapshot.id = submission.snapshot_id
        JOIN catalog.publication_proposals AS proposal ON proposal.id = submission.proposal_id
        WHERE proposal.id = $1
      `,
      [proposalId],
    )
  ).rows[0]!;
  const originalEnvelope = CatalogProposalEnvelopeV1Schema.parse(original.payload);
  const originalSnapshot = RockdevPromotionSnapshotPayloadV1Schema.parse(
    original.canonical_payload,
  );
  const snapshotId = randomUUID();
  const resubmittedProposalId = randomUUID();
  const aggregateRevision = Number(original.next_revision);
  const envelope = CatalogProposalEnvelopeV1Schema.parse({
    ...originalEnvelope,
    sourceVersion: `aggregate:${aggregateRevision}:visibility:${original.visibility}`,
    idempotencyKey: `rockdev-promotion:${snapshotId}`,
  });
  const snapshotPayload = RockdevPromotionSnapshotPayloadV1Schema.parse({
    ...originalSnapshot,
    snapshotId,
    aggregateRevision,
    envelope,
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `
        INSERT INTO rockdev.promotion_snapshots (
          id, site_id, site_aggregate_revision, canonical_payload,
          payload_sha256, created_by, visibility
        ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
      `,
      [
        snapshotId,
        original.site_id,
        aggregateRevision,
        canonicalJson(snapshotPayload),
        digest(canonicalJson(snapshotPayload)),
        curatorId,
        original.visibility,
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
        SELECT $1, blob_id
        FROM rockdev.promotion_snapshot_blobs
        WHERE snapshot_id = $2
      `,
      [snapshotId, original.snapshot_id],
    );
    await client.query(
      `
        INSERT INTO rockdev.promotion_snapshot_exports (
          snapshot_id, drawing_export_bundle_id
        )
        SELECT $1, drawing_export_bundle_id
        FROM rockdev.promotion_snapshot_exports
        WHERE snapshot_id = $2
      `,
      [snapshotId, original.snapshot_id],
    );
    await client.query(
      `
        INSERT INTO rockdev.promotion_state_events (
          snapshot_id, from_state, to_state, actor_user_id
        ) VALUES ($1, NULL, 'READY_FOR_REVIEW', $2)
      `,
      [snapshotId, curatorId],
    );
    await client.query(
      `
        INSERT INTO catalog.publication_proposals (
          id, source_system, source_record_id, source_version,
          idempotency_key, schema_version, submitted_by, payload, payload_sha256
        ) VALUES ($1, 'ROCKDEV', $2, $3, $4, 1, $5, $6::jsonb, $7)
      `,
      [
        resubmittedProposalId,
        envelope.sourceRecordId,
        envelope.sourceVersion,
        envelope.idempotencyKey,
        curatorId,
        canonicalJson(envelope),
        digest(canonicalJson(envelope)),
      ],
    );
    await client.query(
      `
        INSERT INTO rockdev.catalog_submissions (
          id, proposal_id, submitted_by, snapshot_id
        ) VALUES ($1, $2, $3, $4)
      `,
      [randomUUID(), resubmittedProposalId, curatorId, snapshotId],
    );
    await client.query(
      `
        INSERT INTO rockdev.promotion_state_events (
          snapshot_id, from_state, to_state, catalog_proposal_id, actor_user_id
        ) VALUES ($1, 'READY_FOR_REVIEW', 'SUBMITTED', $2, $3)
      `,
      [snapshotId, resubmittedProposalId, curatorId],
    );
    await client.query("COMMIT");
    return resubmittedProposalId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

describe("Catalog-owned Rockdev topo media import", () => {
  it("fails closed, checkpoints verified copies idempotently, then publishes the topo atomically", async () => {
    const canonicalVector = {
      checkpoints: [{ label: "Granit “blau”\nSão", count: 1 }],
      escaped: "quote=\" slash=\\ tab=\t control=\u0001",
      importedAt: "2026-08-17T12:34:56.789Z",
      largestContractInteger: Number.MAX_SAFE_INTEGER,
      source: { z: "last", a: [true, false, null] },
    };
    expect(
      (
        await pool.query<{ digest: string }>(
          "SELECT catalog.canonical_json_sha256($1::jsonb) AS digest",
          [canonicalJson(canonicalVector)],
        )
      ).rows[0]!.digest,
    ).toBe(digest(canonicalJson(canonicalVector)));

    const fixture = await createSubmittedTopoProposal();
    const decisions = (
      await pool.query<{ local_ref: string }>(
        `
          SELECT change->>'localRef' AS local_ref
          FROM catalog.publication_proposals AS proposal,
               jsonb_array_elements(proposal.payload->'changes') AS change
          WHERE proposal.id = $1
          ORDER BY change->>'localRef'
        `,
        [fixture.proposalId],
      )
    ).rows.map((row) => ({ localRef: row.local_ref, action: "CREATE" as const }));
    const publicationRequest = {
      proposalId: fixture.proposalId,
      reason: "Verified source evidence and Catalog-owned media copies",
      decisions,
    };
    await expect(
      new CatalogPublicationService(servicePool).publish(publicationRequest, curatorId),
    ).rejects.toMatchObject<Partial<CatalogPublicationError>>({ code: "topo_media_not_imported" });

    const deniedImporter = new VerifiedCatalogImporter();
    await expect(
      new CatalogMediaImportService(servicePool, deniedImporter).importRockdevProposal(
        deniedId,
        fixture.proposalId,
        {
          schemaVersion: 1,
          idempotencyKey: `media-import:${randomUUID()}`,
          topos: [{
            localRef: fixture.topoLocalRef,
            photoRightsStatement: "Contributor granted Catalog publication rights.",
            exportRightsStatement: "Curated rendering is approved for Catalog publication.",
          }],
        },
      ),
    ).rejects.toMatchObject<Partial<CatalogMediaImportError>>({ code: "permission_denied" });
    expect(deniedImporter.calls).toHaveLength(0);

    const importRequest = {
      schemaVersion: 1 as const,
      idempotencyKey: `media-import:${randomUUID()}`,
      topos: [{
        localRef: fixture.topoLocalRef,
        photoRightsStatement: "Contributor granted Catalog publication rights.",
        exportRightsStatement: "Curated rendering is approved for Catalog publication.",
      }],
    };
    const corruptImporter = new VerifiedCatalogImporter(true);
    await expect(
      new CatalogMediaImportService(servicePool, corruptImporter).importRockdevProposal(
        curatorId,
        fixture.proposalId,
        importRequest,
      ),
    ).rejects.toMatchObject<Partial<CatalogMediaImportError>>({ code: "copy_receipt_invalid" });
    expect(
      (
        await pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM catalog.media_import_receipts WHERE proposal_id = $1",
          [fixture.proposalId],
        )
      ).rows[0]!.count,
    ).toBe(0);

    const orphanedCopyImporter = new VerifiedCatalogImporter();
    await pool.query(`
      CREATE OR REPLACE FUNCTION catalog.test_reject_media_import_receipt()
      RETURNS trigger
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog
      AS $failure$
      BEGIN
        RAISE EXCEPTION 'forced failure after the external Catalog copies completed'
          USING ERRCODE = '40001';
      END;
      $failure$;
      CREATE TRIGGER test_reject_media_import_receipt
      BEFORE INSERT ON catalog.media_import_receipts
      FOR EACH ROW EXECUTE FUNCTION catalog.test_reject_media_import_receipt();
    `);
    try {
      await expect(
        new CatalogMediaImportService(servicePool, orphanedCopyImporter)
          .importRockdevProposal(curatorId, fixture.proposalId, importRequest),
      ).rejects.toMatchObject({ code: "40001" });
    } finally {
      await pool.query(`
        DROP TRIGGER IF EXISTS test_reject_media_import_receipt
          ON catalog.media_import_receipts;
        DROP FUNCTION IF EXISTS catalog.test_reject_media_import_receipt();
      `);
    }
    expect(orphanedCopyImporter.calls).toHaveLength(2);
    const orphanedRequests = [...orphanedCopyImporter.calls];
    const directPhotoRequest = orphanedRequests.find(
      (request) => request.source.kind === "ROCKDEV_PHOTO",
    );
    expect(directPhotoRequest?.source).toMatchObject({
      kind: "ROCKDEV_PHOTO",
      sourceLocator: {
        kind: "DIRECT_PROTECTED_UPLOAD",
        uploadId: fixture.uploadId,
      },
    });
    const orphanedReceipts = new Map(orphanedCopyImporter.receipts);
    expect(
      (
        await pool.query<{ receipts: number; assets: number }>(
          `
            SELECT
              (SELECT count(*)::int FROM catalog.media_import_receipts
               WHERE proposal_id = $1) AS receipts,
              (SELECT count(*)::int FROM catalog.media_assets) AS assets
          `,
          [fixture.proposalId],
        )
      ).rows[0],
    ).toEqual({ receipts: 0, assets: 0 });

    const importer = orphanedCopyImporter;
    const imports = new CatalogMediaImportService(servicePool, importer);
    const imported = await imports.importRockdevProposal(curatorId, fixture.proposalId, importRequest);
    expect(importer.calls).toHaveLength(4);
    expect(importer.calls.slice(2)).toEqual(orphanedRequests);
    expect(importer.receipts).toEqual(orphanedReceipts);
    expect(imported).toMatchObject({
      schemaVersion: 1,
      proposalId: fixture.proposalId,
      created: true,
      checkpoints: [{
        localRef: fixture.topoLocalRef,
        photoBlobSha256: fixture.photoSha256,
        backgroundPixelSha256: fixture.backgroundPixelSha256,
        drawingDocumentId: fixture.drawingDocumentId,
        drawingExportBundleId: fixture.bundleId,
        exportBundleSha256: fixture.bundleSha256,
        exportArtifactSha256: fixture.pngSha256,
        photoRightsStatement: importRequest.topos[0]!.photoRightsStatement,
        exportRightsStatement: importRequest.topos[0]!.exportRightsStatement,
      }],
    });
    expect(imported.checkpoints[0]!.photoAssetId).toBe(
      imported.checkpoints[0]!.exportAssetId,
    );
    expect(await imports.importRockdevProposal(curatorId, fixture.proposalId, importRequest)).toEqual({
      ...imported,
      created: false,
    });
    await expect(
      imports.importRockdevProposal(curatorId, fixture.proposalId, {
        ...importRequest,
        topos: [{
          ...importRequest.topos[0]!,
          photoRightsStatement: "Conflicting rights declaration",
        }],
      }),
    ).rejects.toMatchObject<Partial<CatalogMediaImportError>>({ code: "idempotency_conflict" });

    const evidence = (
      await pool.query<{
        asset_count: number;
        checkpoint_count: number;
        line_count: number;
        verification_count: number;
        verification_digest_count: number;
        outbox_count: number;
        audit_count: number;
        catalog_keys: string[];
      }>(
        `
          SELECT
            (SELECT count(*)::int FROM catalog.media_assets
             WHERE id IN ($2, $3)) AS asset_count,
            (SELECT count(*)::int FROM catalog.rockdev_topo_media_checkpoints
             WHERE proposal_id = $1) AS checkpoint_count,
            (SELECT count(*)::int FROM catalog.rockdev_topo_line_evidence AS line
             JOIN catalog.rockdev_topo_media_checkpoints AS checkpoint
               ON checkpoint.id = line.checkpoint_id
             WHERE checkpoint.proposal_id = $1) AS line_count,
            (SELECT count(*)::int
             FROM catalog.media_import_asset_verifications AS verification
             JOIN catalog.rockdev_topo_media_checkpoints AS checkpoint
               ON checkpoint.id = verification.checkpoint_id
             WHERE checkpoint.proposal_id = $1) AS verification_count,
            (SELECT count(DISTINCT verification.copy_receipt_sha256)::int
             FROM catalog.media_import_asset_verifications AS verification
             JOIN catalog.rockdev_topo_media_checkpoints AS checkpoint
               ON checkpoint.id = verification.checkpoint_id
             WHERE checkpoint.proposal_id = $1) AS verification_digest_count,
            (SELECT count(*)::int FROM catalog.outbox
             WHERE aggregate_id = $1 AND topic = 'catalog.media.imported') AS outbox_count,
            (SELECT count(*)::int FROM audit.events
             WHERE target_type = 'catalog.proposal' AND target_id = $1::text
               AND action = 'catalog.media.imported') AS audit_count,
            (SELECT array_agg(object_key ORDER BY object_key) FROM catalog.media_assets
             WHERE id IN ($2, $3)) AS catalog_keys
        `,
        [
          fixture.proposalId,
          imported.checkpoints[0]!.photoAssetId,
          imported.checkpoints[0]!.exportAssetId,
        ],
      )
    ).rows[0]!;
    expect(evidence).toMatchObject({
      asset_count: 1,
      checkpoint_count: 1,
      line_count: 1,
      verification_count: 2,
      verification_digest_count: 2,
      outbox_count: 1,
      audit_count: 1,
    });
    expect(evidence.catalog_keys.every((key) => /^catalog\/sha256\//u.test(key))).toBe(true);
    const operationalRecords = await pool.query<{ value: string }>(
      `
        SELECT payload::text AS value FROM catalog.outbox
        WHERE aggregate_id = $1 AND topic = 'catalog.media.imported'
        UNION ALL
        SELECT detail::text AS value FROM audit.events
        WHERE target_id = $1::text AND action = 'catalog.media.imported'
      `,
      [fixture.proposalId],
    );
    expect(operationalRecords.rows.map((row) => row.value).join(" ")).not.toContain("object_key");
    expect(operationalRecords.rows.map((row) => row.value).join(" ")).not.toContain("exports/");

    const review = await new CatalogProposalReviewService(servicePool).detail(
      curatorId,
      fixture.proposalId,
    );
    expect(review.mediaImport).toMatchObject({
      proposalId: fixture.proposalId,
      resultSha256: imported.resultSha256,
      checkpoints: [{ localRef: fixture.topoLocalRef }],
    });

    const published = await new CatalogPublicationService(servicePool).publish(
      publicationRequest,
      curatorId,
    );
    expect(published).toMatchObject({ created: true, proposalId: fixture.proposalId });
    const topoEntity = published.entities.find((entity) => entity.localRef === fixture.topoLocalRef)!;
    const publishedTopo = (
      await pool.query<{
        photo_asset_id: string;
        export_asset_id: string;
        media_checkpoint_id: string;
        background_sha256: string;
        drawing_document_id: string;
        layer_id: string;
        label: string;
      }>(
        `
          SELECT topo.photo_asset_id, topo.export_asset_id,
                 topo.media_checkpoint_id, topo.background_sha256,
                 topo.drawing_document_id, line.layer_id, line.label
          FROM catalog.topos AS topo
          JOIN catalog.topo_lines AS line ON line.topo_entity_id = topo.entity_id
          WHERE topo.entity_id = $1
        `,
        [topoEntity.entityId],
      )
    ).rows[0]!;
    expect(publishedTopo).toMatchObject({
      photo_asset_id: imported.checkpoints[0]!.photoAssetId,
      export_asset_id: imported.checkpoints[0]!.exportAssetId,
      media_checkpoint_id: imported.checkpoints[0]!.checkpointId,
      background_sha256: fixture.backgroundPixelSha256,
      drawing_document_id: fixture.drawingDocumentId,
      layer_id: fixture.semanticLayerId,
      label: "Orange arete",
    });
    expect(
      await new CatalogPublicationService(servicePool).publish(publicationRequest, curatorId),
    ).toEqual({ ...published, created: false });

    const resubmittedProposalId = await createResubmissionFromProposal(fixture.proposalId);
    const reusedRights = {
      schemaVersion: 1 as const,
      idempotencyKey: `media-import:${randomUUID()}`,
      topos: [{
        localRef: fixture.topoLocalRef,
        photoRightsStatement: "Contributor renewed photo rights — São Bento.",
        exportRightsStatement: "Catalog may publish the topo named “Orange”.",
      }],
    };
    const reuseImporter = new VerifiedCatalogImporter();
    await pool.query(`
      CREATE OR REPLACE FUNCTION catalog.test_pause_media_verification_insert()
      RETURNS trigger
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = pg_catalog
      AS $pause$
      BEGIN
        PERFORM pg_sleep(1.25);
        RETURN NEW;
      END;
      $pause$;
      CREATE TRIGGER zz_test_pause_media_verification_insert
      AFTER INSERT ON catalog.media_import_asset_verifications
      FOR EACH ROW EXECUTE FUNCTION catalog.test_pause_media_verification_insert();
    `);
    const reusePromise = new CatalogMediaImportService(servicePool, reuseImporter)
      .importRockdevProposal(curatorId, resubmittedProposalId, reusedRights);
    let reused: Awaited<typeof reusePromise>;
    try {
      let importIsPaused = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        importIsPaused = (
          await pool.query<{ paused: boolean }>(
            `
              SELECT EXISTS (
                SELECT 1
                FROM pg_stat_activity
                WHERE datname = current_database()
                  AND pid <> pg_backend_pid()
                  AND state = 'active'
                  AND query LIKE '%INSERT INTO catalog.media_import_asset_verifications%'
              ) AS paused
            `,
          )
        ).rows[0]!.paused;
        if (importIsPaused) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(importIsPaused).toBe(true);
      const lockedRows = (
        await pool.query<{
          blob_id: string;
          photo_id: string;
          artifact_id: string;
          line_id: string;
        }>(
          `
            SELECT checkpoint.photo_source_blob_id AS blob_id,
                   checkpoint.protected_photo_id AS photo_id,
                   checkpoint.drawing_export_artifact_id AS artifact_id,
                   line.rockdev_line_id AS line_id
            FROM catalog.rockdev_topo_media_checkpoints AS checkpoint
            JOIN catalog.rockdev_topo_line_evidence AS line
              ON line.checkpoint_id = checkpoint.id
            WHERE checkpoint.id = $1
          `,
          [imported.checkpoints[0]!.checkpointId],
        )
      ).rows[0]!;
      await Promise.all([
        ["rockdev.media_blobs", lockedRows.blob_id],
        ["rockdev.protected_photos", lockedRows.photo_id],
        ["rockdev.drawing_export_artifacts", lockedRows.artifact_id],
        ["rockdev.topo_lines", lockedRows.line_id],
      ].map(async ([table, id]) => {
        const competingClient = await pool.connect();
        try {
          await expect(
            competingClient.query(`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE NOWAIT`, [id]),
          ).rejects.toMatchObject({ code: "55P03" });
        } finally {
          competingClient.release();
        }
      }));
      reused = await reusePromise;
    } finally {
      await reusePromise.catch(() => undefined);
      await pool.query(`
        DROP TRIGGER IF EXISTS zz_test_pause_media_verification_insert
          ON catalog.media_import_asset_verifications;
        DROP FUNCTION IF EXISTS catalog.test_pause_media_verification_insert();
      `);
    }
    expect(reused).toMatchObject({
      created: true,
      proposalId: resubmittedProposalId,
      checkpoints: [{
        localRef: fixture.topoLocalRef,
        photoAssetId: imported.checkpoints[0]!.photoAssetId,
        exportAssetId: imported.checkpoints[0]!.exportAssetId,
        photoRightsStatement: reusedRights.topos[0]!.photoRightsStatement,
        exportRightsStatement: reusedRights.topos[0]!.exportRightsStatement,
      }],
    });
    expect(reuseImporter.calls).toHaveLength(2);
    expect(new Set(reuseImporter.calls.map((call) => call.source.sha256))).toEqual(
      new Set([fixture.photoSha256]),
    );
    const reuseEvidence = (
      await pool.query<{
        asset_count: number;
        verification_count: number;
        request_digest_count: number;
        receipt_digest_count: number;
      }>(
        `
          SELECT
            (SELECT count(*)::int FROM catalog.media_assets
             WHERE sha256 = $1) AS asset_count,
            (SELECT count(*)::int
             FROM catalog.media_import_asset_verifications
             WHERE asset_id = $2) AS verification_count,
            (SELECT count(DISTINCT copy_request_sha256)::int
             FROM catalog.media_import_asset_verifications
             WHERE asset_id = $2) AS request_digest_count,
            (SELECT count(DISTINCT copy_receipt_sha256)::int
             FROM catalog.media_import_asset_verifications
             WHERE asset_id = $2) AS receipt_digest_count
        `,
        [fixture.photoSha256, imported.checkpoints[0]!.photoAssetId],
      )
    ).rows[0]!;
    expect(reuseEvidence).toEqual({
      asset_count: 1,
      verification_count: 4,
      request_digest_count: 4,
      receipt_digest_count: 4,
    });

    const forgedProposalId = randomUUID();
    await servicePool.query(
      `
        INSERT INTO catalog.publication_proposals (
          id, source_system, source_record_id, source_version,
          idempotency_key, schema_version, submitted_by, payload, payload_sha256
        ) VALUES ($1, 'ROCKDEV', $2, 'aggregate:forged', $3, 1, $4, '{}'::jsonb, $5)
      `,
      [
        forgedProposalId,
        `site:forged:${forgedProposalId}`,
        `forged:${forgedProposalId}`,
        curatorId,
        "f".repeat(64),
      ],
    );
    const forgedAt = new Date().toISOString();
    const forgedResult = {
      schemaVersion: 1,
      proposalId: forgedProposalId,
      requestSha256: "d".repeat(64),
      importedByUserId: curatorId,
      importedAt: forgedAt,
      checkpoints: [{ checkpointId: randomUUID() }],
    };
    const forgeClient = await servicePool.connect();
    try {
      await forgeClient.query("BEGIN");
      await forgeClient.query(
        `
          INSERT INTO catalog.media_import_receipts (
            id, proposal_id, schema_version, idempotency_key,
            request_sha256, result, result_sha256, imported_by, imported_at
          ) VALUES ($1, $2, 1, $3, $4, $5::jsonb, $6, $7, $8)
        `,
        [
          randomUUID(),
          forgedProposalId,
          `forged-import:${forgedProposalId}`,
          forgedResult.requestSha256,
          canonicalJson(forgedResult),
          digest(canonicalJson(forgedResult)),
          curatorId,
          forgedAt,
        ],
      );
      await expect(
        forgeClient.query("SET CONSTRAINTS catalog.catalog_media_import_receipt_valid IMMEDIATE"),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "catalog_media_import_receipt_binding",
      });
    } finally {
      await forgeClient.query("ROLLBACK");
      forgeClient.release();
    }

    const verificationForgeryProposalId = await createResubmissionFromProposal(
      fixture.proposalId,
    );
    const forgedVerificationReceiptId = randomUUID();
    const forgedVerificationCheckpointId = randomUUID();
    const forgedVerificationAt = new Date().toISOString();
    const verificationForgeClient = await servicePool.connect();
    try {
      await verificationForgeClient.query("BEGIN");
      await verificationForgeClient.query(
        `
          INSERT INTO catalog.media_import_receipts (
            id, proposal_id, schema_version, idempotency_key,
            request_sha256, result, result_sha256, imported_by, imported_at
          ) VALUES ($1, $2, 1, $3, $4, '{}'::jsonb, $5, $6, $7)
        `,
        [
          forgedVerificationReceiptId,
          verificationForgeryProposalId,
          `forged-verification:${verificationForgeryProposalId}`,
          digest(`forged-import-request:${verificationForgeryProposalId}`),
          digest("forged-import-result"),
          curatorId,
          forgedVerificationAt,
        ],
      );
      await verificationForgeClient.query(
        `
          INSERT INTO catalog.rockdev_topo_media_checkpoints (
            id, import_receipt_id, proposal_id, topo_local_ref,
            source_snapshot_id, protected_photo_id, photo_source_blob_id,
            drawing_document_id, drawing_export_bundle_id,
            drawing_export_artifact_id, photo_asset_id, export_asset_id,
            photo_blob_sha256, background_pixel_sha256,
            export_bundle_sha256, export_manifest_sha256,
            export_artifact_sha256, line_mapping_sha256
          )
          SELECT $1, $2, $3, source.topo_local_ref,
                 submission.snapshot_id, source.protected_photo_id,
                 source.photo_source_blob_id, source.drawing_document_id,
                 source.drawing_export_bundle_id, source.drawing_export_artifact_id,
                 source.photo_asset_id, source.export_asset_id,
                 source.photo_blob_sha256, source.background_pixel_sha256,
                 source.export_bundle_sha256, source.export_manifest_sha256,
                 source.export_artifact_sha256, source.line_mapping_sha256
          FROM catalog.rockdev_topo_media_checkpoints AS source
          JOIN rockdev.catalog_submissions AS submission ON submission.proposal_id = $3
          WHERE source.id = $4
        `,
        [
          forgedVerificationCheckpointId,
          forgedVerificationReceiptId,
          verificationForgeryProposalId,
          imported.checkpoints[0]!.checkpointId,
        ],
      );
      await verificationForgeClient.query(
        `
          INSERT INTO catalog.rockdev_topo_line_evidence (
            checkpoint_id, rockdev_line_id, semantic_layer_id,
            drawpile_layer_id, problem_reference_kind,
            problem_source_local_ref, problem_catalog_entity_id,
            label, sort_order
          )
          SELECT $1, rockdev_line_id, semantic_layer_id,
                 drawpile_layer_id, problem_reference_kind,
                 problem_source_local_ref, problem_catalog_entity_id,
                 label, sort_order
          FROM catalog.rockdev_topo_line_evidence
          WHERE checkpoint_id = $2
        `,
        [forgedVerificationCheckpointId, imported.checkpoints[0]!.checkpointId],
      );
      await verificationForgeClient.query(
        `
          INSERT INTO catalog.media_import_asset_verifications (
            checkpoint_id, import_receipt_id, media_role, asset_id,
            schema_version, rights_statement,
            copy_request, copy_request_sha256,
            copy_receipt, copy_receipt_sha256,
            copy_verifier_id, verified_at, recorded_at
          ) VALUES (
            $1, $2, 'ROCKDEV_PHOTO', $3, 1, 'forged rights',
            '{}'::jsonb, $4, '{}'::jsonb, $5,
            'forged-verifier-v1', $6, $6
          )
        `,
        [
          forgedVerificationCheckpointId,
          forgedVerificationReceiptId,
          imported.checkpoints[0]!.photoAssetId,
          digest(`forged-copy-request:${verificationForgeryProposalId}`),
          digest(`forged-copy-receipt:${verificationForgeryProposalId}`),
          forgedVerificationAt,
        ],
      );
      await expect(
        verificationForgeClient.query(
          "SET CONSTRAINTS catalog.catalog_media_import_asset_verification_valid IMMEDIATE",
        ),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "catalog_media_import_asset_verification_binding",
      });
    } finally {
      await verificationForgeClient.query("ROLLBACK");
      verificationForgeClient.release();
    }
  }, 30_000);
});
