import { randomUUID } from "node:crypto";
import type { CatalogProposalEnvelopeV1 } from "@topomare/contracts";
import pg, { type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import { CatalogProposalService } from "../src/catalog-proposal-service.js";
import { RockdevCatalogProposalBoundary } from "../src/rockdev/catalog-proposal-boundary.js";
import { RockdevPhotoService } from "../src/rockdev/photo-service.js";
import {
  RockdevPromotionError,
  RockdevPromotionService,
} from "../src/rockdev/promotion-service.js";
import { RockdevSiteService } from "../src/rockdev/site-service.js";
import { createServer } from "../src/server.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required");

const pool = new Pool({ connectionString: databaseUrl });
const curatorId = randomUUID();
const otherCuratorId = randomUUID();
const noAccessId = randomUUID();
const oidcIssuer = "https://identity.rockdev-promotion.test.invalid/realms/topomare";
const oidcSubject = "rockdev-promotion-curator";

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

async function grantCurator(userId: string): Promise<void> {
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role.id, 'rockdev-promotion-service-integration', $1
      FROM iam.roles AS role
      WHERE role.application_key = 'rockdev' AND role.key = 'curator'
    `,
    [userId],
  );
}

async function createDevelopingSite(name: string) {
  const access = new AccessService(pool);
  const sites = new RockdevSiteService(pool, access);
  const photos = new RockdevPhotoService(pool, access);
  const created = await sites.create(curatorId, {
    mutationId: randomUUID(),
    name,
    location: { type: "Point", coordinates: [-9.14, 38.72] },
  });
  const developing = await sites.transition(curatorId, created.site.id, {
    mutationId: randomUUID(),
    expectedStateVersion: created.site.stateVersion,
    state: "DEVELOPMENT_STARTED",
    reason: "Curator confirmed development work",
    observedAt: "2026-08-17T12:00:00.000Z",
  });
  return { sites, photos, site: developing.site };
}

class FailAfterCatalogInsert extends RockdevCatalogProposalBoundary {
  override async submitSealedSnapshot(
    client: PoolClient,
    snapshotId: string,
    expectedPayloadSha256: string,
  ) {
    await super.submitSealedSnapshot(client, snapshotId, expectedPayloadSha256);
    throw new Error("simulated failure after Catalog proposal insert");
  }
}

beforeAll(async () => {
  await Promise.all([
    createUser(curatorId, "Rockdev promotion curator"),
    createUser(otherCuratorId, "Other Rockdev promotion curator"),
    createUser(noAccessId, "Rockdev promotion no access"),
  ]);
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await Promise.all([grantCurator(curatorId), grantCurator(otherCuratorId)]);
  await pool.query(
    `
      INSERT INTO iam.external_identities (
        user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, 'keycloak', $2, $3, clock_timestamp())
    `,
    [curatorId, oidcIssuer, oidcSubject],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("Rockdev immutable catalog promotion", () => {
  it("rejects caller-authored Rockdev envelopes at the generic proposal route", async () => {
    const sourceRecordId = randomUUID();
    const server = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: {
        async verify() {
          return { issuer: oidcIssuer, subject: oidcSubject };
        },
      },
    });
    try {
      const response = await server.inject({
        method: "POST",
        url: "/v1/catalog/proposals",
        headers: { authorization: "Bearer integration-test" },
        payload: {
          schemaVersion: 1,
          sourceSystem: "ROCKDEV",
          sourceRecordId,
          sourceVersion: "caller-authored:1",
          idempotencyKey: `rockdev:${sourceRecordId}:caller-authored`,
          submittedByUserId: curatorId,
          changes: [{
            entityKind: "PLACE",
            localRef: `site:${sourceRecordId}`,
            placeKind: "CRAG",
            name: "Bypass attempt",
            aliases: [],
            visibility: "PRIVATE",
          }],
          provenance: [{
            kind: "FIELD_OBSERVATION",
            reference: `rockdev:site:${sourceRecordId}`,
          }],
        },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: "rockdev_snapshot_submission_required",
        message: "Rockdev proposals are submitted only from immutable curator snapshots",
      });
      expect(
        (
          await pool.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM catalog.publication_proposals WHERE source_record_id = $1",
            [sourceRecordId],
          )
        ).rows[0]?.count,
      ).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("checks curator permission before readiness queries and reports blockers", async () => {
    const { site } = await createDevelopingSite("Promotion readiness site");
    const service = new RockdevPromotionService(pool, new AccessService(pool));

    await expect(service.readiness(noAccessId, site.id)).rejects.toMatchObject<
      Partial<RockdevPromotionError>
    >({ code: "permission_denied", accessReason: "DEFAULT_DENY" });
    await expect(service.readiness(curatorId, site.id)).resolves.toMatchObject({
      siteId: site.id,
      ready: false,
      blockers: [{ code: "NO_BOULDERS", entityId: site.id }],
    });
  });

  it("reviews, snapshots, and submits one exact aggregate transactionally and idempotently", async () => {
    const { photos, site } = await createDevelopingSite("Promotion submission site");
    await photos.createBoulder(curatorId, site.id, {
      mutationId: randomUUID(),
      name: "Promotion Block",
      notes: "Working Rockdev record, not a published Catalog boulder",
    });
    const access = new AccessService(pool);
    const service = new RockdevPromotionService(pool, access);
    const readiness = await service.readiness(curatorId, site.id);
    expect(readiness).toMatchObject({ ready: true, blockers: [] });

    const snapshot = await service.createSnapshot(curatorId, site.id, {
      expectedAggregateRevision: readiness.aggregateRevision,
      visibility: "MEMBERS",
    });
    expect(snapshot).toMatchObject({
      created: true,
      aggregateRevision: readiness.aggregateRevision,
      visibility: "MEMBERS",
      promotionState: "READY_FOR_REVIEW",
      counts: { areas: 0, boulders: 1, photos: 0, topos: 0, lines: 0 },
    });
    expect(
      await service.createSnapshot(curatorId, site.id, {
        expectedAggregateRevision: readiness.aggregateRevision,
        visibility: "MEMBERS",
      }),
    ).toEqual({ ...snapshot, created: false });
    await expect(
      service.createSnapshot(otherCuratorId, site.id, {
        expectedAggregateRevision: readiness.aggregateRevision,
        visibility: "MEMBERS",
      }),
    ).rejects.toMatchObject<Partial<RockdevPromotionError>>({
      code: "snapshot_reviewer_mismatch",
    });

    const storedSnapshot = (
      await pool.query<{
        canonical_payload: {
          envelope: CatalogProposalEnvelopeV1;
          evidence: { boulders: unknown[] };
        };
      }>(
        "SELECT canonical_payload FROM rockdev.promotion_snapshots WHERE id = $1",
        [snapshot.snapshotId],
      )
    ).rows[0]?.canonical_payload;
    expect(storedSnapshot?.envelope).toMatchObject({
      sourceSystem: "ROCKDEV",
      sourceRecordId: `site:${site.id}`,
      submittedByUserId: curatorId,
      changes: [
        { entityKind: "PLACE", localRef: `site:${site.id}`, placeKind: "CRAG" },
        { entityKind: "PLACE", placeKind: "BOULDER" },
      ],
    });
    expect(storedSnapshot?.evidence.boulders).toHaveLength(1);
    expect(
      (
        await pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM catalog.publication_proposals WHERE source_record_id = $1",
          [`site:${site.id}`],
        )
      ).rows[0]?.count,
    ).toBe(0);

    await expect(
      service.submitSnapshot(curatorId, snapshot.snapshotId, {
        expectedSnapshotSha256: "0".repeat(64),
        expectedAggregateRevision: readiness.aggregateRevision,
        visibility: "MEMBERS",
      }),
    ).rejects.toMatchObject<Partial<RockdevPromotionError>>({
      code: "snapshot_review_mismatch",
    });

    const submitted = await service.submitSnapshot(curatorId, snapshot.snapshotId, {
      expectedSnapshotSha256: snapshot.snapshotSha256,
      expectedAggregateRevision: readiness.aggregateRevision,
      visibility: "MEMBERS",
    });
    expect(submitted).toMatchObject({
      snapshotId: snapshot.snapshotId,
      snapshotSha256: snapshot.snapshotSha256,
      catalogState: "SUBMITTED",
      promotionState: "SUBMITTED",
      replayed: false,
    });
    expect(
      await service.submitSnapshot(curatorId, snapshot.snapshotId, {
        expectedSnapshotSha256: snapshot.snapshotSha256,
        expectedAggregateRevision: readiness.aggregateRevision,
        visibility: "MEMBERS",
      }),
    ).toEqual({ ...submitted, replayed: true });
    await expect(service.status(curatorId, snapshot.snapshotId)).resolves.toMatchObject({
      promotionState: "SUBMITTED",
      catalogProposal: { id: submitted.catalogProposalId, state: "SUBMITTED" },
    });

    const boundary = (
      await pool.query<{
        proposal_count: number;
        submission_count: number;
        event_count: number;
        audit_count: number;
        outbox_count: number;
      }>(
        `
          SELECT
            (SELECT count(*)::int FROM catalog.publication_proposals
             WHERE id = $1) AS proposal_count,
            (SELECT count(*)::int FROM rockdev.catalog_submissions
             WHERE snapshot_id = $2) AS submission_count,
            (SELECT count(*)::int FROM rockdev.promotion_state_events
             WHERE snapshot_id = $2) AS event_count,
            (SELECT count(*)::int FROM audit.events
             WHERE target_type = 'rockdev.promotion_snapshot'
               AND target_id = $2::text) AS audit_count,
            (SELECT count(*)::int FROM rockdev.outbox
             WHERE aggregate_id = $2) AS outbox_count
        `,
        [submitted.catalogProposalId, snapshot.snapshotId],
      )
    ).rows[0];
    expect(boundary).toEqual({
      proposal_count: 1,
      submission_count: 1,
      event_count: 2,
      audit_count: 2,
      outbox_count: 2,
    });
  });

  it("rolls the Catalog proposal back when Rockdev boundary recording cannot finish", async () => {
    const { photos, site } = await createDevelopingSite("Promotion rollback site");
    await photos.createBoulder(curatorId, site.id, {
      mutationId: randomUUID(),
      name: "Rollback Block",
    });
    const access = new AccessService(pool);
    const service = new RockdevPromotionService(
      pool,
      access,
      new FailAfterCatalogInsert(),
    );
    const readiness = await service.readiness(curatorId, site.id);
    const snapshot = await service.createSnapshot(curatorId, site.id, {
      expectedAggregateRevision: readiness.aggregateRevision,
      visibility: "PRIVATE",
    });

    await expect(
      service.submitSnapshot(curatorId, snapshot.snapshotId, {
        expectedSnapshotSha256: snapshot.snapshotSha256,
        expectedAggregateRevision: snapshot.aggregateRevision,
        visibility: "PRIVATE",
      }),
    ).rejects.toThrow(/simulated failure/u);
    expect(
      (
        await pool.query<{ proposals: number; submissions: number }>(
          `
            SELECT
              (SELECT count(*)::int FROM catalog.publication_proposals
               WHERE source_record_id = $1) AS proposals,
              (SELECT count(*)::int FROM rockdev.catalog_submissions
               WHERE snapshot_id = $2) AS submissions
          `,
          [`site:${site.id}`, snapshot.snapshotId],
        )
      ).rows[0],
    ).toEqual({ proposals: 0, submissions: 0 });
  });

  it("refuses to adopt an already-advanced Catalog proposal without a Rockdev receipt", async () => {
    const { photos, site } = await createDevelopingSite("Promotion orphan proposal site");
    await photos.createBoulder(curatorId, site.id, {
      mutationId: randomUUID(),
      name: "Orphan Proposal Block",
    });
    const service = new RockdevPromotionService(pool, new AccessService(pool));
    const readiness = await service.readiness(curatorId, site.id);
    const snapshot = await service.createSnapshot(curatorId, site.id, {
      expectedAggregateRevision: readiness.aggregateRevision,
      visibility: "MEMBERS",
    });
    const payload = (
      await pool.query<{ canonical_payload: { envelope: CatalogProposalEnvelopeV1 } }>(
        "SELECT canonical_payload FROM rockdev.promotion_snapshots WHERE id = $1",
        [snapshot.snapshotId],
      )
    ).rows[0]?.canonical_payload;
    if (!payload) throw new Error("stored promotion snapshot is missing");
    const orphan = await new CatalogProposalService(pool).submit(payload.envelope);
    await pool.query(
      "UPDATE catalog.publication_proposals SET state = 'IN_REVIEW' WHERE id = $1",
      [orphan.id],
    );

    await expect(
      service.submitSnapshot(curatorId, snapshot.snapshotId, {
        expectedSnapshotSha256: snapshot.snapshotSha256,
        expectedAggregateRevision: snapshot.aggregateRevision,
        visibility: "MEMBERS",
      }),
    ).rejects.toMatchObject<Partial<RockdevPromotionError>>({
      code: "idempotency_conflict",
    });
    expect(
      (
        await pool.query<{ submissions: number; promotion_state: string }>(
          `
            SELECT
              (SELECT count(*)::int FROM rockdev.catalog_submissions
               WHERE snapshot_id = $1) AS submissions,
              (SELECT promotion_state::text FROM rockdev.development_sites
               WHERE id = $2) AS promotion_state
          `,
          [snapshot.snapshotId, site.id],
        )
      ).rows[0],
    ).toEqual({ submissions: 0, promotion_state: "READY_FOR_REVIEW" });
  });

  it("refuses to submit a stale reviewed aggregate", async () => {
    const { photos, site } = await createDevelopingSite("Promotion stale review site");
    await photos.createBoulder(curatorId, site.id, {
      mutationId: randomUUID(),
      name: "First Block",
    });
    const service = new RockdevPromotionService(pool, new AccessService(pool));
    const readiness = await service.readiness(curatorId, site.id);
    const snapshot = await service.createSnapshot(curatorId, site.id, {
      expectedAggregateRevision: readiness.aggregateRevision,
      visibility: "PUBLIC",
    });
    await photos.createBoulder(curatorId, site.id, {
      mutationId: randomUUID(),
      name: "Changed After Review",
    });

    await expect(
      service.submitSnapshot(curatorId, snapshot.snapshotId, {
        expectedSnapshotSha256: snapshot.snapshotSha256,
        expectedAggregateRevision: snapshot.aggregateRevision,
        visibility: "PUBLIC",
      }),
    ).rejects.toMatchObject<Partial<RockdevPromotionError>>({
      code: "aggregate_revision_conflict",
    });
    expect(
      (
        await pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM catalog.publication_proposals WHERE source_record_id = $1",
          [`site:${site.id}`],
        )
      ).rows[0]?.count,
    ).toBe(0);
  });
});
