import { createHash, randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type MediaGatewayConfig } from "../../media-gateway/src/config.js";
import { pixelDecoderSha256 } from "../../media-gateway/src/decoder.js";
import { createMediaGatewayServer } from "../../media-gateway/src/server.js";
import { MediaStore } from "../../media-gateway/src/store.js";
import { MediaRetentionDatabase } from "../src/database.js";
import { MediaRetentionGatewayClient } from "../src/gateway.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_RETENTION_TEST_DATABASE_URL;
const integrationDescribe = databaseUrl ? describe : describe.skip;

integrationDescribe("real PostgreSQL and protected-media gateway retention recovery", () => {
  const requesterId = randomUUID();
  const reviewerId = randomUUID();
  const blobId = randomUUID();
  const cleanupRequestId = randomUUID();
  const uploadId = randomUUID();
  const workerIds = [randomUUID(), randomUUID()] as const;
  const bytes = Buffer.from(`retained-object-${randomUUID()}`, "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const objectKey = `sha256/${sha256.slice(0, 2)}/${sha256}`;
  const reviewSha256 = createHash("sha256").update(cleanupRequestId).digest("hex");
  const retentionToken = "retention-integration-token-xxxxxxxxxxxxxxxx";
  const rootPromise = mkdtemp(join(tmpdir(), "topomare-retention-pg-gateway-"));
  let pool: InstanceType<typeof Pool>;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER'), ($2, 'USER')`,
        [requesterId, reviewerId],
      );
      await client.query(
        `
          INSERT INTO iam.users (id, status, display_name)
          VALUES ($1, 'ACTIVE', 'Retention concurrency requester'),
                 ($2, 'ACTIVE', 'Retention concurrency reviewer')
        `,
        [requesterId, reviewerId],
      );
      await client.query(
        `
          INSERT INTO rockdev.media_blobs (
            id, object_key, sha256, byte_size, mime_type, width, height, verified_at
          ) VALUES ($1, $2, $3, $4, 'image/png', 2, 2, clock_timestamp())
        `,
        [blobId, objectKey, sha256, bytes.length],
      );
      await client.query(
        `
          INSERT INTO rockdev.media_cleanup_requests (
            id, target_kind, blob_id, storage_key, expected_sha256,
            expected_byte_size, expected_mime_type, expected_width, expected_height,
            expected_verified_at, target_binding_sha256, state, requested_by,
            request_reason, minimum_retention, requested_at, reviewed_by,
            reviewed_at, review_reason, review_retention, review_request_sha256,
            not_before
          )
          SELECT
            $1, 'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
            blob.byte_size, blob.mime_type, blob.width, blob.height,
            blob.verified_at,
            rockdev.compute_media_cleanup_target_binding_sha256(
              'PROTECTED_OBJECT', blob.id, blob.object_key, blob.sha256,
              blob.byte_size, blob.mime_type, blob.width, blob.height,
              blob.verified_at, NULL, NULL, NULL, NULL
            ),
            'APPROVED', $2, 'Real PostgreSQL and gateway crash replay',
            interval '1 day', clock_timestamp() - interval '4 days', $3,
            clock_timestamp() - interval '3 days', 'Independent exact review',
            interval '1 day', $4, clock_timestamp() - interval '2 days'
          FROM rockdev.media_blobs AS blob
          WHERE blob.id = $5
        `,
        [cleanupRequestId, requesterId, reviewerId, reviewSha256, blobId],
      );
      const binding = await client.query<{ target_binding_sha256: string }>(
        `
          SELECT target_binding_sha256
          FROM rockdev.media_cleanup_requests
          WHERE id = $1
        `,
        [cleanupRequestId],
      );
      const targetBindingSha256 = binding.rows[0]?.target_binding_sha256;
      if (!targetBindingSha256) throw new Error("cleanup binding was not seeded");
      await client.query(
        `
          SELECT rockdev.record_media_cleanup_evidence(
            $1, 'REQUESTED', $2, NULL, NULL, NULL,
            jsonb_build_object(
              'schemaVersion', 1,
              'cleanupRequestId', $1::uuid,
              'targetKind', 'PROTECTED_OBJECT',
              'blobId', $3::uuid,
              'targetBindingSha256', $4::text,
              'minimumRetentionSeconds', 86400
            )
          )
        `,
        [cleanupRequestId, requesterId, blobId, targetBindingSha256],
      );
      await client.query(
        `
          SELECT rockdev.record_media_cleanup_evidence(
            $1, 'APPROVED', $2, NULL, NULL, NULL,
            jsonb_build_object(
              'schemaVersion', 1,
              'cleanupRequestId', $1::uuid,
              'targetKind', 'PROTECTED_OBJECT',
              'targetBindingSha256', $3::text,
              'decision', 'APPROVED',
              'reviewRequestSha256', $4::text,
              'notBefore', clock_timestamp() - interval '2 days'
            )
          )
        `,
        [cleanupRequestId, reviewerId, targetBindingSha256, reviewSha256],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await pool?.end();
    await rm(await rootPromise, { recursive: true, force: true });
  });

  it("claims once under concurrency and completes an old receipt after worker and gateway restart", async () => {
    const database = new MediaRetentionDatabase(pool);
    const claims = await Promise.all(
      workerIds.map((workerInstanceId) => database.claim(workerInstanceId, 90)),
    );
    const claim = claims.find((candidate) => candidate !== undefined);
    expect(claim).toBeDefined();
    expect(claims.filter((candidate) => candidate !== undefined)).toHaveLength(1);
    if (!claim || claim.target.kind !== "PROTECTED_OBJECT") {
      throw new Error("protected-object claim was not returned");
    }
    const reclaimWorkerId = workerIds.find((candidate) => candidate !== claim.workerInstanceId);
    if (!reclaimWorkerId) throw new Error("independent reclaim worker is missing");

    const root = await rootPromise;
    const store = new MediaStore(root, 1_000_000);
    await store.initialize();
    await store.saveAuthorization({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      expectedSha256: sha256,
      expectedByteSize: bytes.length,
      expectedMimeType: "image/png",
      expectedWidth: 2,
      expectedHeight: 2,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await store.putStaged(uploadId, bytes);
    await store.promote(
      await store.readAuthorization(uploadId),
      {
        schemaVersion: 1,
        objectKey,
        sha256,
        byteSize: bytes.length,
        mimeType: "image/png",
        width: 2,
        height: 2,
        canonicalPixelSha256: "a".repeat(64),
        pixelDecoderSha256: pixelDecoderSha256(),
        verifiedAt: claim.target.verifiedAt,
      },
    );

    const config: MediaGatewayConfig = {
      httpHost: "127.0.0.1",
      httpPort: 1,
      publicOrigin: "http://127.0.0.1:1",
      rockdevOrigin: "http://localhost:2",
      dataRoot: root,
      serviceToken: "api-integration-token-xxxxxxxxxxxxxxxxxxxxxx",
      retentionServiceToken: retentionToken,
      merginImportToken: "mergin-import-token-that-is-at-least-thirty-two-bytes",
      merginProtectedPromotionToken:
        "mergin-promotion-token-that-is-at-least-thirty-two-bytes",
      drawpileExportWriteToken: "drawpile-export-token-that-is-at-least-thirty-two-bytes",
      catalogSourceReadToken: "catalog-source-token-that-is-at-least-thirty-two-bytes",
      capabilityHmacKey: Buffer.alloc(32, 1),
      pixelDecoderSha256: pixelDecoderSha256(),
      maxUploadBytes: 1_000_000,
      maxPixels: 1_000_000,
      maxUploadAuthorizationSeconds: 900,
      readAuthorizationSeconds: 300,
      maxConcurrentFinalizations: 1,
      maxConcurrentUploads: 1,
      maxConcurrentReads: 1,
      maxConcurrentSourceWrites: 1,
      maxConcurrentSourceReads: 1,
    };

    const firstServer = await createMediaGatewayServer({ config, store });
    const firstOrigin = await firstServer.listen({ host: "127.0.0.1", port: 0 });
    const firstGateway = new MediaRetentionGatewayClient(firstOrigin, retentionToken, 5_000);
    const retainedReceipt = await firstGateway.purge(claim);
    await firstServer.close();

    // Model a worker crash after the gateway durably deleted and acknowledged
    // the object but before the database completion transaction was attempted.
    await pool.query(
      `
        UPDATE rockdev.media_cleanup_requests
        SET lease_expires_at = clock_timestamp() - interval '1 second'
        WHERE id = $1
      `,
      [cleanupRequestId],
    );
    const reclaimedClaim = await database.claim(reclaimWorkerId, 90);
    expect(reclaimedClaim).toMatchObject({ cleanupRequestId });
    expect(reclaimedClaim?.leaseToken).not.toBe(claim.leaseToken);

    const restartedStore = new MediaStore(root, 1_000_000);
    const restartedServer = await createMediaGatewayServer({ config, store: restartedStore });
    const restartedOrigin = await restartedServer.listen({ host: "127.0.0.1", port: 0 });
    try {
      const replayedReceipt = await new MediaRetentionGatewayClient(
        restartedOrigin,
        retentionToken,
        5_000,
      ).purge(reclaimedClaim!);
      expect(replayedReceipt).toEqual(retainedReceipt);
      expect(replayedReceipt.leaseToken).toBe(claim.leaseToken);
      expect(replayedReceipt.workerInstanceId).toBe(claim.workerInstanceId);
      await database.complete(reclaimedClaim!, replayedReceipt);
    } finally {
      await restartedServer.close();
    }

    const state = await pool.query<{
      state: string;
      completion_disposition: string;
      completion_lease_token: string;
      purged_at: Date | null;
      claim_events: string;
    }>(
      `
        SELECT request.state,
               request.completion_disposition,
               request.completion_lease_token,
               blob.purged_at,
               count(*) FILTER (
                 WHERE event.event_kind IN ('CLAIMED', 'LEASE_RECLAIMED')
               )::text AS claim_events
        FROM rockdev.media_cleanup_requests AS request
        JOIN rockdev.media_blobs AS blob ON blob.id = request.blob_id
        JOIN rockdev.media_cleanup_events AS event ON event.request_id = request.id
        WHERE request.id = $1
        GROUP BY request.id, blob.id
      `,
      [cleanupRequestId],
    );
    expect(state.rows[0]).toMatchObject({
      state: "COMPLETED",
      completion_disposition: "LATE_RECONCILED",
      completion_lease_token: claim.leaseToken,
      claim_events: "2",
    });
    expect(state.rows[0]?.purged_at).toBeInstanceOf(Date);
    await expect(access(join(root, "objects", "sha256", sha256.slice(0, 2), sha256)))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(join(root, "cleanup-receipts", `${cleanupRequestId}.json`)))
      .resolves.toBeUndefined();
  });
});
