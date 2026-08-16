import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import { CatalogProposalService, ProposalConflictError } from "../src/catalog-proposal-service.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const userId = randomUUID();
const otherUserId = randomUUID();

async function createUser(id: string, displayName: string): Promise<void> {
  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [id]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [id, displayName],
  );
}

beforeAll(async () => {
  await createUser(userId, "Integration Curator");
  await createUser(otherUserId, "Integration Contributor");
  await pool.query(
    `
      UPDATE iam.applications
      SET enabled = true,
          launch_url = CASE key
            WHEN 'rockdev' THEN 'https://rockdev.test.invalid'
            WHEN 'catalog' THEN 'https://catalog.test.invalid'
            ELSE 'https://' || key || '.test.invalid'
          END
    `,
  );
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, roles.id, 'integration-test', $1
      FROM iam.roles AS roles
      WHERE (roles.application_key, roles.key) IN (
        ('rockdev', 'curator'),
        ('catalog', 'curator')
      )
    `,
    [userId],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("effective access", () => {
  it("defaults to deny and lets an explicit deny override a role grant", async () => {
    const access = new AccessService(pool);
    expect(
      await access.check({
        userId: otherUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.view",
      }),
    ).toMatchObject({ allowed: false, reason: "DEFAULT_DENY" });

    expect(
      await access.check({
        userId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.view",
      }),
    ).toMatchObject({ allowed: true, reason: "ALLOWED" });

    await pool.query(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES ($1, 'rockdev', 'rockdev.view', 'DENY', 'integration-test', $1)
      `,
      [userId],
    );

    expect(
      await access.check({
        userId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.view",
      }),
    ).toMatchObject({ allowed: false, reason: "EXPLICIT_DENY" });
  });
});

describe("catalog proposals", () => {
  it("is idempotent and rejects key reuse with a different payload", async () => {
    const service = new CatalogProposalService(pool);
    const recordId = randomUUID();
    const envelope = {
      schemaVersion: 1 as const,
      sourceSystem: "ROCKDEV" as const,
      sourceRecordId: recordId,
      sourceVersion: "mergin:1",
      idempotencyKey: `rockdev:${recordId}:1`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PLACE" as const,
          localRef: recordId,
          placeKind: "AREA" as const,
          name: "Integration Area",
          aliases: [],
          visibility: "MEMBERS" as const,
        },
      ],
      provenance: [{ kind: "FIELD_OBSERVATION" as const, reference: "mergin:test:1" }],
    };

    const created = await service.submit(envelope);
    const replayed = await service.submit(envelope);
    expect(created.created).toBe(true);
    expect(replayed).toMatchObject({ id: created.id, created: false });

    await expect(
      service.submit({
        ...envelope,
        changes: [{ ...envelope.changes[0], name: "Different Area" }],
      }),
    ).rejects.toBeInstanceOf(ProposalConflictError);
  });
});

describe("protected photo policy", () => {
  it("allows uploader deletion before freeze and only admin deletion after Start topo", async () => {
    const batchId = randomUUID();
    const siteId = randomUUID();
    const boulderId = randomUUID();

    await pool.query(
      `
        INSERT INTO rockdev.intake_batches (
          id, project_id, project_version, changeset_sha256, mergin_author, actor_user_id, payload
        ) VALUES ($1, 'rockdev-field', 1, $2, 'integration-user', $3, '{}')
      `,
      [batchId, "a".repeat(64), userId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.development_sites (
          id, name, location, current_state, current_version, source_feature_id,
          current_source_version, created_by
        ) VALUES (
          $1, 'Integration Site', ST_SetSRID(ST_Point(-9.14, 38.72), 4326),
          'SCOUTED', 1, $1, 1, $2
        )
      `,
      [siteId, userId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.site_state_events (
          site_id, event_version, to_state, potential, actor_user_id, intake_batch_id, occurred_at
        ) VALUES ($1, 1, 'SCOUTED', 2, $2, $3, clock_timestamp())
      `,
      [siteId, userId, batchId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.boulders (
          id, site_id, name, source_feature_id, current_source_version, created_by
        ) VALUES ($1, $2, 'Integration Boulder', $1, 1, $3)
      `,
      [boulderId, siteId, userId],
    );

    const createPhoto = async (version: number, shaCharacter: string) => {
      const submissionId = randomUUID();
      const photoId = randomUUID();
      const sha256 = shaCharacter.repeat(64);
      await pool.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, relative_path, submitted_sha256, uploader_user_id,
            source_feature_id, source_version, captured_at
          ) VALUES ($1, $2, $3, $4, $5, $1, $6, clock_timestamp())
        `,
        [submissionId, boulderId, `photos/${submissionId}.jpg`, sha256, otherUserId, version],
      );
      await pool.query(
        `
          INSERT INTO rockdev.protected_photos (
            id, submission_id, object_key, sha256, byte_size, mime_type,
            width, height, uploader_user_id
          ) VALUES ($1, $2, $3, $4, 100, 'image/jpeg', 10, 10, $5)
        `,
        [photoId, submissionId, `sha256/${sha256}`, sha256, otherUserId],
      );
      return { photoId, sha256 };
    };

    const unfrozen = await createPhoto(1, "b");
    await pool.query("SELECT rockdev.soft_delete_protected_photo($1, $2, false, 'uploader cleanup')", [
      unfrozen.photoId,
      otherUserId,
    ]);
    expect(
      (await pool.query<{ deleted: boolean }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM rockdev.protected_photos WHERE id = $1",
        [unfrozen.photoId],
      )).rows[0]?.deleted,
    ).toBe(true);

    const frozen = await createPhoto(2, "c");
    const document = await pool.query<{ id: string }>("SELECT rockdev.start_topo($1, $2, $3) AS id", [
      frozen.photoId,
      userId,
      frozen.sha256,
    ]);
    expect(document.rows[0]?.id).toMatch(/^[a-f0-9-]{36}$/u);

    await expect(
      pool.query("SELECT rockdev.soft_delete_protected_photo($1, $2, false, 'uploader cleanup')", [
        frozen.photoId,
        otherUserId,
      ]),
    ).rejects.toThrow(/not permitted/u);

    await pool.query("SELECT rockdev.soft_delete_protected_photo($1, $2, true, 'admin removal')", [
      frozen.photoId,
      userId,
    ]);
    expect(
      (await pool.query<{ deleted: boolean }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM rockdev.protected_photos WHERE id = $1",
        [frozen.photoId],
      )).rows[0]?.deleted,
    ).toBe(true);
  });
});

