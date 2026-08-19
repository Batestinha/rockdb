import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccessService } from "../src/access-service.js";
import { CatalogProposalService, ProposalConflictError } from "../src/catalog-proposal-service.js";
import { createServer } from "../src/server.js";
import { CatalogReadService } from "../src/catalog-read-service.js";
import {
  CatalogPublicationError,
  CatalogPublicationService,
} from "../src/catalog-publication-service.js";
import { WebAuthService } from "../src/web-auth-service.js";
import {
  RockdevPhotoPolicyError,
  RockdevPhotoService,
} from "../src/rockdev/photo-service.js";
import { MerginProjectRegistrationService } from "../src/rockdev/mergin-project-registration-service.js";
import {
  finalizeMerginLedgerFixture,
  prepareActiveMerginLedgerFixture,
} from "./mergin-provisioning-ledger-fixture.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const userId = randomUUID();
const otherUserId = randomUUID();
const externalIdentityId = randomUUID();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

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
      INSERT INTO iam.external_identities (
        id, user_id, provider, provider_namespace, provider_subject, verified_at
      ) VALUES ($1, $2, 'keycloak', 'https://accounts.test.invalid/realms/topomare', 'subject-one', clock_timestamp())
    `,
    [externalIdentityId, userId],
  );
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

    const override = await pool.query<{ id: string }>(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key, effect, source, created_by
        ) VALUES ($1, 'rockdev', 'rockdev.view', 'DENY', 'integration-test', $1)
        RETURNING id
      `,
      [userId],
    );

    try {
      expect(
        await access.check({
          userId,
          applicationKey: "rockdev",
          permissionKey: "rockdev.view",
        }),
      ).toMatchObject({ allowed: false, reason: "EXPLICIT_DENY" });
    } finally {
      await pool.query("DELETE FROM iam.permission_overrides WHERE id = $1::uuid", [
        override.rows[0]!.id,
      ]);
    }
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

describe("catalog publication", () => {
  it("publishes a reviewed boulder and problem atomically with stable replay", async () => {
    const proposalService = new CatalogProposalService(pool);
    const sourceRecordId = randomUUID();
    const boulderRef = randomUUID();
    const problemRef = randomUUID();
    const proposal = await proposalService.submit({
      schemaVersion: 1,
      sourceSystem: "CLIMBING_INGEST",
      sourceRecordId,
      sourceVersion: "review:1",
      idempotencyKey: `ingest:${sourceRecordId}:1`,
      submittedByUserId: userId,
      changes: [
        {
          entityKind: "PROBLEM",
          localRef: problemRef,
          boulder: { kind: "SOURCE", localRef: boulderRef },
          name: "Integration Traverse",
          gradeSystem: "Font",
          gradeValue: "6A",
          description: "Reviewed source text",
          visibility: "MEMBERS",
        },
        {
          entityKind: "PLACE",
          localRef: boulderRef,
          placeKind: "BOULDER",
          name: "Integration Publication Boulder",
          aliases: ["Published Test Boulder"],
          location: { type: "Point", coordinates: [-9.14, 38.72] },
          visibility: "MEMBERS",
        },
      ],
      provenance: [{ kind: "SOURCE_DOCUMENT", reference: `candidate:${sourceRecordId}` }],
    });
    const publicationRequest = {
      proposalId: proposal.id,
      reason: "Reviewed against source evidence",
      decisions: [
        { localRef: problemRef, action: "CREATE" as const },
        { localRef: boulderRef, action: "CREATE" as const },
      ],
    };
    const publication = new CatalogPublicationService(pool);

    await expect(publication.publish(publicationRequest, otherUserId)).rejects.toMatchObject<
      Partial<CatalogPublicationError>
    >({ code: "permission_denied" });

    const created = await publication.publish(publicationRequest, userId);
    expect(created.created).toBe(true);
    expect(created.entities.map((entity) => entity.localRef)).toEqual(
      [...created.entities.map((entity) => entity.localRef)].sort(),
    );
    const boulder = created.entities.find((entity) => entity.localRef === boulderRef);
    const problem = created.entities.find((entity) => entity.localRef === problemRef);
    expect(boulder?.version).toBe(1);
    expect(problem?.version).toBe(1);

    expect(
      (
        await pool.query<{ state: string }>(
          "SELECT state FROM catalog.publication_proposals WHERE id = $1",
          [proposal.id],
        )
      ).rows[0]?.state,
    ).toBe("ACCEPTED");
    expect(
      (
        await pool.query<{ boulder_entity_id: string }>(
          "SELECT boulder_entity_id FROM catalog.problems WHERE entity_id = $1",
          [problem?.entityId],
        )
      ).rows[0]?.boulder_entity_id,
    ).toBe(boulder?.entityId);
    expect(
      (
        await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM catalog.entity_versions WHERE proposal_id = $1",
          [proposal.id],
        )
      ).rows[0]?.count,
    ).toBe("2");

    const replayed = await publication.publish(
      { ...publicationRequest, decisions: [...publicationRequest.decisions].reverse() },
      userId,
    );
    expect(replayed).toEqual({ ...created, created: false });
  });
});

describe("catalog hierarchy and search", () => {
  it("returns complete hierarchy contents and filtered fuzzy search pages", async () => {
    const areaId = randomUUID();
    const boulderId = randomUUID();
    const problemId = randomUUID();
    const catalogSetup = await pool.connect();
    try {
      await catalogSetup.query("BEGIN");
      await catalogSetup.query(
        `
        INSERT INTO catalog.entities (id, kind, visibility, current_version) VALUES
          ($1, 'PLACE', 'MEMBERS', 1),
          ($2, 'PLACE', 'MEMBERS', 1),
          ($3, 'PROBLEM', 'MEMBERS', 1)
        `,
        [areaId, boulderId, problemId],
      );
      await catalogSetup.query(
        `
        INSERT INTO catalog.places (
          entity_id, place_kind, parent_entity_id, canonical_name, aliases
        ) VALUES
          ($1, 'AREA', NULL, 'Integration Graníte', ARRAY['Test Granite']),
          ($2, 'BOULDER', $1, 'North Test Block', ARRAY[]::text[])
        `,
        [areaId, boulderId],
      );
      await catalogSetup.query(
        `
        INSERT INTO catalog.problems (
          entity_id, boulder_entity_id, canonical_name,
          grade_system, grade_value, description
        ) VALUES (
          $1, $2, 'Integration Ridge', 'Font', '6A',
          'A technical reviewed ridge problem.'
        )
        `,
        [problemId, boulderId],
      );
      await catalogSetup.query("COMMIT");
    } catch (error) {
      await catalogSetup.query("ROLLBACK");
      throw error;
    } finally {
      catalogSetup.release();
    }

    const catalog = new CatalogReadService(pool);
    expect(await catalog.tree({ sort: "NAME", direction: "ASC" })).toContainEqual(
      expect.objectContaining({
        id: areaId,
        name: "Integration Graníte",
        entityKind: "PLACE",
        placeKind: "AREA",
        childCount: 1,
      }),
    );
    expect(
      await catalog.tree({ parentId: areaId, sort: "KIND", direction: "ASC" }),
    ).toContainEqual(expect.objectContaining({ id: boulderId, childCount: 1 }));
    expect(
      await catalog.tree({ parentId: boulderId, sort: "NAME", direction: "ASC" }),
    ).toContainEqual(expect.objectContaining({
      id: problemId,
      entityKind: "PROBLEM",
      gradeSystem: "Font",
      gradeValue: "6A",
      childCount: 0,
    }));

    const fuzzy = await catalog.search({
      query: "Integraton Granite",
      sort: "RELEVANCE",
      direction: "DESC",
      limit: 10,
      offset: 0,
    });
    expect(fuzzy.results).toContainEqual(
      expect.objectContaining({ id: areaId, name: "Integration Graníte", entityKind: "PLACE" }),
    );
    expect(fuzzy.total).toBeGreaterThanOrEqual(1);

    const scopedProblems = await catalog.search({
      query: "ridge",
      entityKind: "PROBLEM",
      gradeSystem: "Font",
      ancestorId: areaId,
      sort: "GRADE",
      direction: "ASC",
      limit: 10,
      offset: 0,
    });
    expect(scopedProblems.results).toEqual([
      expect.objectContaining({
        id: problemId,
        ancestors: [
          expect.objectContaining({ id: areaId, name: "Integration Graníte" }),
          expect.objectContaining({ id: boulderId, name: "North Test Block" }),
        ],
        summary: "A technical reviewed ridge problem.",
      }),
    ]);
    expect(scopedProblems.total).toBe(1);
    expect(scopedProblems.limit).toBe(10);
    expect(scopedProblems.offset).toBe(0);
  });
});

describe("protected photo policy", () => {
  it("allows uploader deletion before freeze and only admin deletion after Start topo", async () => {
    const baselineBatchId = randomUUID();
    const batchId = randomUUID();
    const siteId = randomUUID();
    const boulderId = randomUUID();
    const merginUsername = `tm-${userId.replaceAll("-", "").toLowerCase()}`;
    const upstreamProjectId = randomUUID();
    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, role_row.id, 'photo-policy-registration', $1
        FROM iam.roles AS role_row
        WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin'
      `,
      [userId],
    );
    const ledger = await prepareActiveMerginLedgerFixture(pool, {
      providerNamespace: "mergin-ce-integration",
      workspaceName: "topomare",
      actorUserId: userId,
      accounts: [{
        userId,
        upstreamUserId: 17,
        credentialSecretRef: "secret://integration/mergin-user",
      }],
      projects: [{
        projectId: "rockdev-field",
        upstreamProjectId,
        projectPath: "topomare/rockdev-field",
        fieldSchemaVersion: "rockdev-field-v1",
        creatorUpstreamUserId: 17,
        memberships: [{ userId, upstreamUserId: 17, role: "writer" }],
      }],
    });
    await new MerginProjectRegistrationService(pool).register({
      projectId: "rockdev-field",
      providerNamespace: "mergin-ce-integration",
      upstreamProjectId,
      projectPath: "topomare/rockdev-field",
      fieldSchemaVersion: "rockdev-field-v1",
      registrarUserId: userId,
      provisioningOperationId: ledger.projectCreateOperations.get("rockdev-field"),
      enabled: false,
    });
    await pool.query(
      `SELECT rockdev.apply_mergin_account_projection(
         $1::uuid, 'mergin-ce-integration'::text, 17::bigint,
         'secret://integration/mergin-user'::text, $1::uuid, $2::bigint
       )`,
      [userId, ledger.accountCreateOperations.get(userId)],
    );
    await pool.query(
      `SELECT rockdev.apply_mergin_project_membership(
         'rockdev-field'::text, $1::uuid, 17::bigint, 'writer'::text, $1::uuid,
         $2::bigint
       )`,
      [userId, ledger.membershipGrantOperations.get(`rockdev-field:${userId}`)],
    );
    await finalizeMerginLedgerFixture(pool, ledger.runId, userId);
    await pool.query("SELECT rockdev.activate_mergin_project('rockdev-field', $1::uuid)", [
      userId,
    ]);
    await pool.query(
      `
        DELETE FROM iam.role_grants
        WHERE principal_id = $1 AND source = 'photo-policy-registration'
      `,
      [userId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.intake_batches (
          id, project_id, project_version, changeset_sha256, mergin_author,
          actor_user_id, payload, field_schema_version, outcome,
          provenance_kind, version_manifest_sha256,
          change_count, applied_count, quarantined_count, finalized_at
        ) VALUES (
          $1, 'rockdev-field', 0, $2::text, 'unlinked-upstream-creator', $3,
          jsonb_build_object(
            'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_EMPTY_V0',
            'providerNamespace', 'mergin-ce-integration',
            'upstreamProjectId', $4::text,
            'projectPath', 'topomare/rockdev-field', 'projectVersion', 0,
            'versionManifestSha256', $2::text,
            'merginAuthor', 'unlinked-upstream-creator', 'changes', '[]'::jsonb
          ),
          'rockdev-field-v1', 'APPLIED', 'MERGIN_NATIVE_EMPTY_V0', $2::text,
          0, 0, 0,
          clock_timestamp()
        )
      `,
      [baselineBatchId, "a".repeat(64), userId, upstreamProjectId],
    );
    await pool.query(
      `
        INSERT INTO rockdev.intake_batches (
          id, project_id, project_version, changeset_sha256, mergin_author,
          actor_user_id, payload, field_schema_version, outcome,
          provenance_kind, version_manifest_sha256,
          source_geopackage_path, source_geopackage_size,
          source_geopackage_sha1, source_geopackage_sha256,
          source_change_kind, native_changeset_sha256,
          change_count, applied_count, quarantined_count, finalized_at
        ) VALUES (
          $1, 'rockdev-field', 1, $2::text, $5::text, $3,
          jsonb_build_object(
            'schemaVersion', 1, 'provenanceKind', 'MERGIN_NATIVE_GPKG_V1',
            'providerNamespace', 'mergin-ce-integration',
            'upstreamProjectId', $4::text,
            'projectPath', 'topomare/rockdev-field', 'projectVersion', 1,
            'versionManifestSha256', $2::text,
            'fieldSchemaVersion', 'rockdev-field-v1',
            'sourceGeoPackagePath', 'rockdev.gpkg',
            'sourceGeoPackageSize', 4096,
            'sourceGeoPackageSha1', repeat('c', 40),
            'sourceGeoPackageSha256', repeat('d', 64),
            'sourceChangeKind', 'ADDED',
            'nativeChangesetSha256', NULL,
            'merginAuthor', $5::text, 'changes', '[]'::jsonb
          ),
          'rockdev-field-v1', 'APPLIED', 'MERGIN_NATIVE_GPKG_V1', $2::text,
          'rockdev.gpkg', 4096, repeat('c', 40), repeat('d', 64),
          'ADDED', NULL, 0, 0, 0,
          clock_timestamp()
        )
      `,
      [batchId, "b".repeat(64), userId, upstreamProjectId, merginUsername],
    );
    await pool.query(
      `
        INSERT INTO rockdev.development_sites (
          id, name, location, current_state, current_state_version, current_potential,
          source_kind, source_project_id, source_feature_id, current_source_version, created_by
        ) VALUES (
          $1, 'Integration Site', ST_SetSRID(ST_Point(-9.14, 38.72), 4326),
          'SCOUTED', 1, 2, 'MERGIN', 'rockdev-field', $1, 1, $2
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
          id, site_id, name, source_kind, source_project_id, source_feature_id,
          current_source_version, created_by
        ) VALUES ($1, $2, 'Integration Boulder', 'MERGIN', 'rockdev-field', $1, 1, $3)
      `,
      [boulderId, siteId, userId],
    );

    const createPhoto = async (version: number, shaCharacter: string, pixelCharacter: string) => {
      const submissionId = randomUUID();
      const photoId = randomUUID();
      const blobId = randomUUID();
      const blobSha256 = shaCharacter.repeat(64);
      const pixelSha256 = pixelCharacter.repeat(64);
      await pool.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, source_kind, source_project_id, relative_path,
            submitted_sha256, uploader_user_id, source_feature_id, source_version, captured_at
          ) VALUES (
            $1, $2, 'MERGIN', 'rockdev-field', $3, $4, $5, $1, $6, clock_timestamp()
          )
        `,
        [submissionId, boulderId, `photos/${submissionId}.jpg`, blobSha256, userId, version],
      );
      await pool.query(
        `
          INSERT INTO rockdev.media_blobs (
            id, object_key, sha256, byte_size, mime_type, width, height, verified_at
          ) VALUES ($1, $2, $3, 100, 'image/jpeg', 10, 10, clock_timestamp())
        `,
        [blobId, `sha256/${blobSha256.slice(0, 2)}/${blobSha256}`, blobSha256],
      );
      await pool.query(
        `
          INSERT INTO rockdev.protected_photos (
            id, submission_id, blob_id, uploader_user_id,
            canonical_pixel_sha256, pixel_decoder_sha256
          ) VALUES ($1, $2, $3, $4, $5, $6)
        `,
        [photoId, submissionId, blobId, userId, pixelSha256, "d".repeat(64)],
      );
      return { photoId, blobSha256, pixelSha256 };
    };

    const photos = new RockdevPhotoService(pool);
    const unfrozen = await createPhoto(1, "b", "e");
    const deleted = await photos.deletePhoto({
      photoId: unfrozen.photoId,
      actorUserId: userId,
      reason: "uploader cleanup",
    });
    expect(deleted.created).toBe(true);
    expect(
      (await pool.query<{ deleted: boolean }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM rockdev.protected_photos WHERE id = $1",
        [unfrozen.photoId],
      )).rows[0]?.deleted,
    ).toBe(true);

    const routePhoto = await createPhoto(2, "3", "4");
    const server = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: {
        verify: async () => ({
          issuer: "https://accounts.test.invalid/realms/topomare",
          subject: "subject-one",
        }),
      },
    });
    try {
      const invalidDeletion = await server.inject({
        method: "DELETE",
        url: `/v1/rockdev/photos/${routePhoto.photoId}`,
        headers: { authorization: "Bearer integration-user" },
        payload: {},
      });
      expect(invalidDeletion.statusCode).toBe(403);
      expect(invalidDeletion.json()).toMatchObject({ error: "browser_session_required" });

      const routeDeletion = await server.inject({
        method: "DELETE",
        url: `/v1/rockdev/photos/${routePhoto.photoId}`,
        headers: { authorization: "Bearer integration-user" },
        payload: { reason: "uploader cleanup through the API" },
      });
      expect(routeDeletion.statusCode).toBe(403);
      expect(routeDeletion.json()).toMatchObject({ error: "browser_session_required" });
    } finally {
      await server.close();
    }
    expect(
      await photos.deletePhoto({
        photoId: routePhoto.photoId,
        actorUserId: userId,
        reason: "uploader cleanup through the service boundary",
      }),
    ).toMatchObject({ photoId: routePhoto.photoId, created: true });

    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, roles.id, 'integration-photo-contributor', $2
        FROM iam.roles AS roles
        WHERE roles.application_key = 'rockdev' AND roles.key = 'contributor'
      `,
      [otherUserId, userId],
    );
    const ownedBySomeoneElse = await createPhoto(2, "c", "f");
    await expect(
      photos.deletePhoto({
        photoId: ownedBySomeoneElse.photoId,
        actorUserId: otherUserId,
        reason: "not my upload",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "not_photo_uploader" });

    const frozen = await createPhoto(3, "1", "2");
    const document = await pool.query<{ id: string }>("SELECT rockdev.start_topo($1, $2, $3) AS id", [
      frozen.photoId,
      userId,
      frozen.pixelSha256,
    ]);
    expect(document.rows[0]?.id).toMatch(/^[a-f0-9-]{36}$/u);

    await expect(
      photos.deletePhoto({
        photoId: frozen.photoId,
        actorUserId: userId,
        reason: "uploader cleanup",
      }),
    ).rejects.toMatchObject<Partial<RockdevPhotoPolicyError>>({ code: "photo_frozen" });

    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, roles.id, 'integration-photo-admin', $1
        FROM iam.roles AS roles
        WHERE roles.application_key = 'rockdev' AND roles.key = 'admin'
      `,
      [userId],
    );
    await photos.deletePhoto({
      photoId: frozen.photoId,
      actorUserId: userId,
      reason: "admin removal after drawing",
    });
    expect(
      (await pool.query<{ deleted: boolean }>(
        "SELECT deleted_at IS NOT NULL AS deleted FROM rockdev.protected_photos WHERE id = $1",
        [frozen.photoId],
      )).rows[0]?.deleted,
    ).toBe(true);
  });
});

describe("host-only browser sessions", () => {
  it("authenticates the exact app host and requires CSRF for logout", async () => {
    const sessionToken = "session-token-for-integration";
    const csrfToken = "csrf-token-for-integration";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'hub', 'http://hub.test.invalid',
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash(csrfToken), userId, externalIdentityId],
    );

    const server = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: "https://accounts.test.invalid/realms/topomare",
      webApplications: [
        {
          applicationKey: "hub",
          origin: "http://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });

    try {
      const me = await server.inject({
        method: "GET",
        url: "/v1/me",
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json()).toMatchObject({ id: userId });

      const noCsrf = await server.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(noCsrf.statusCode).toBe(403);

      const wrongHost = await server.inject({
        method: "GET",
        url: "/v1/me",
        headers: {
          host: "hub.test.invalid.evil.example",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(wrongHost.statusCode).toBe(401);

      const invalidParent = await server.inject({
        method: "GET",
        url: `/v1/catalog/tree?parentId=${"-".repeat(36)}`,
        headers: {
          host: "hub.test.invalid",
          cookie: `topomare_session=${sessionToken}`,
        },
      });
      expect(invalidParent.statusCode).toBe(400);

      const logout = await server.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          host: "hub.test.invalid",
          origin: "http://hub.test.invalid",
          cookie: `topomare_session=${sessionToken}; topomare_csrf=${csrfToken}`,
          "x-topomare-csrf": csrfToken,
        },
      });
      expect(logout.statusCode).toBe(204);
      expect(
        (
          await pool.query<{ count: string }>(
            `
              SELECT count(*)::text AS count
              FROM audit.events
              WHERE action = 'iam.session.revoked' AND target_id = $1
            `,
            [hash(sessionToken)],
          )
        ).rows[0]?.count,
      ).toBe("1");
    } finally {
      await server.close();
    }
  });

  it("binds an OIDC transaction to its initiating browser nonce", async () => {
    const state = "state-bound-to-browser";
    const browserNonce = "browser-one-nonce";
    await pool.query(
      `
        INSERT INTO iam.oidc_login_transactions (
          state_sha256, browser_nonce_sha256, application_key, request_origin,
          code_verifier, nonce, return_to, expires_at
        ) VALUES (
          $1, $2, 'hub', 'http://hub.test.invalid', $3, $4, '/',
          clock_timestamp() + interval '10 minutes'
        )
      `,
      [hash(state), hash(browserNonce), "v".repeat(43), "nonce-long-enough"],
    );

    const service = new WebAuthService(
      pool,
      "https://accounts.test.invalid/realms/topomare",
      [
        {
          applicationKey: "hub",
          origin: "http://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-for-a-rejected-transaction",
        },
      ],
      1_800,
      43_200,
    );

    await expect(
      service.completeLogin(
        {
          applicationKey: "hub",
          origin: "http://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-for-a-rejected-transaction",
        },
        new URL(`http://hub.test.invalid/api/v1/auth/callback?state=${state}&code=unused`),
        state,
        "different-browser-nonce",
      ),
    ).rejects.toThrow(/invalid, expired, or already used/u);

    expect(
      (
        await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM iam.oidc_login_transactions WHERE state_sha256 = $1",
          [hash(state)],
        )
      ).rows[0]?.count,
    ).toBe("1");
  });

  it("rejects a session after its external identity is relinked", async () => {
    const sessionToken = "session-invalid-after-relink";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'hub', 'https://hub.test.invalid',
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash("unused-csrf"), userId, externalIdentityId],
    );
    await pool.query("UPDATE iam.external_identities SET user_id = $1 WHERE id = $2", [
      otherUserId,
      externalIdentityId,
    ]);

    const server = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: "https://accounts.test.invalid/realms/topomare",
      webApplications: [
        {
          applicationKey: "hub",
          origin: "https://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });

    try {
      const response = await server.inject({
        method: "GET",
        url: "/v1/me",
        headers: {
          host: "hub.test.invalid",
          cookie: `__Host-topomare-session=${sessionToken}`,
        },
      });
      expect(response.statusCode).toBe(401);
    } finally {
      await server.close();
      await pool.query("UPDATE iam.external_identities SET user_id = $1 WHERE id = $2", [
        userId,
        externalIdentityId,
      ]);
    }
  });

  it("clears HTTPS host cookies with their required Secure attributes", async () => {
    const sessionToken = "secure-session-for-logout";
    const csrfToken = "secure-csrf-for-logout";
    await pool.query(
      `
        INSERT INTO iam.web_sessions (
          session_sha256, csrf_sha256, user_id, external_identity_id,
          application_key, request_origin, idle_expires_at, absolute_expires_at
        ) VALUES (
          $1, $2, $3, $4, 'hub', 'https://hub.test.invalid',
          clock_timestamp() + interval '30 minutes',
          clock_timestamp() + interval '12 hours'
        )
      `,
      [hash(sessionToken), hash(csrfToken), userId, externalIdentityId],
    );
    const server = createServer({
      pool,
      catalogPool: pool,
      identityVerifier: { verify: async () => Promise.reject(new Error("unused")) },
      oidcIssuer: "https://accounts.test.invalid/realms/topomare",
      webApplications: [
        {
          applicationKey: "hub",
          origin: "https://hub.test.invalid",
          oidcClientId: "topomare-hub",
          oidcClientSecret: "not-used-in-this-test",
        },
      ],
    });

    try {
      const response = await server.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          host: "hub.test.invalid",
          origin: "https://hub.test.invalid",
          cookie:
            `__Host-topomare-session=${sessionToken}; ` +
            `__Host-topomare-csrf=${csrfToken}`,
          "x-topomare-csrf": csrfToken,
        },
      });
      expect(response.statusCode).toBe(204);
      const rawCookies = response.headers["set-cookie"];
      const cookies = Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : [];
      expect(cookies).toHaveLength(2);
      for (const cleared of cookies) {
        expect(cleared).toContain("Path=/");
        expect(cleared).toContain("Secure");
        expect(cleared).toContain("SameSite=Lax");
      }
    } finally {
      await server.close();
    }
  });
});
