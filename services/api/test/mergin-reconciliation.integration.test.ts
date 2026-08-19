import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  MERGIN_CE_IMAGE_TARGET_TAG,
  MERGIN_CE_REPORTED_BUILD_HASH,
  MERGIN_CE_REPORTED_VERSION,
  MerginCe2025_7_3Adapter,
  type MerginCeNetworkTransport,
} from "../src/rockdev/mergin-ce-2025-7-3-adapter.js";
import {
  MerginReconciliationError,
  MerginReconciliationService,
} from "../src/rockdev/mergin-reconciliation-service.js";
import { MerginProjectRegistrationService } from "../src/rockdev/mergin-project-registration-service.js";
import {
  compensateAbsentMerginOperation,
  finalizeMerginLedgerFixture,
  prepareActiveMerginLedgerFixture,
  prepareMerginAccessRetirementLedgerFixture,
} from "./mergin-provisioning-ledger-fixture.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;

if (!databaseUrl) {
  throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
}

const pool = new Pool({ connectionString: databaseUrl });
const serviceDatabaseUrl = process.env.TOPOMARE_MERGIN_TEST_DATABASE_URL ?? databaseUrl;
const servicePool = serviceDatabaseUrl === databaseUrl
  ? pool
  : new Pool({ connectionString: serviceDatabaseUrl });

class FakeMerginTransport implements MerginCeNetworkTransport {
  compatibility: unknown = {
    product: "Mergin Maps Server",
    edition: "CE",
    imageTargetTag: MERGIN_CE_IMAGE_TARGET_TAG,
    reportedVersion: MERGIN_CE_REPORTED_VERSION,
    buildHash: MERGIN_CE_REPORTED_BUILD_HASH,
  };

  finalVersion: unknown | null = null;
  beforeVersionReturn: (() => Promise<void>) | null = null;

  async readCompatibilityDocument(): Promise<unknown> {
    return this.compatibility;
  }

  async readFinalProjectVersion(): Promise<unknown | null> {
    await this.beforeVersionReturn?.();
    return this.finalVersion;
  }
}

interface TestProject {
  projectId: string;
  userId: string;
  username: string;
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  fieldSchemaVersion: string;
  transport: FakeMerginTransport;
  service: MerginReconciliationService;
}

async function createTestProject(): Promise<TestProject> {
  const projectId = `mergin-integration-${randomUUID()}`;
  const userId = randomUUID();
  const username = `tm-${userId.replaceAll("-", "").toLowerCase()}`;
  const providerNamespace = `ce-${randomUUID()}`;
  const upstreamProjectId = randomUUID();
  const projectPath = `field/${randomUUID()}`;
  const fieldSchemaVersion = "rockdev-qgis-v1";
  const transport = new FakeMerginTransport();

  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [userId]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [userId, "Mergin reconciliation integration scout"],
  );
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role_row.id, 'mergin-registration-integration', $1
      FROM iam.roles AS role_row
      WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin'
    `,
    [userId],
  );
  const ledger = await prepareActiveMerginLedgerFixture(pool, {
    providerNamespace,
    workspaceName: "field",
    actorUserId: userId,
    accounts: [{
      userId,
      upstreamUserId: 17,
      credentialSecretRef: `secret://integration-only/mergin/${username}`,
    }],
    projects: [{
      projectId,
      upstreamProjectId,
      projectPath,
      fieldSchemaVersion,
      creatorUpstreamUserId: 17,
      memberships: [{ userId, upstreamUserId: 17, role: "writer" }],
    }],
  });
  await new MerginProjectRegistrationService(pool).register({
    projectId,
    providerNamespace,
    upstreamProjectId,
    projectPath,
    fieldSchemaVersion,
    registrarUserId: userId,
    provisioningOperationId: ledger.projectCreateOperations.get(projectId),
    enabled: false,
  });
  await pool.query(
    `SELECT rockdev.apply_mergin_account_projection(
       $1::uuid, $2::text, 17::bigint, $3::text, $1::uuid, $4::bigint
     )`,
    [
      userId,
      providerNamespace,
      `secret://integration-only/mergin/${username}`,
      ledger.accountCreateOperations.get(userId),
    ],
  );
  await pool.query(
    `SELECT rockdev.apply_mergin_project_membership(
       $1::text, $2::uuid, 17::bigint, 'writer'::text, $2::uuid, $3::bigint
     )`,
    [projectId, userId, ledger.membershipGrantOperations.get(`${projectId}:${userId}`)],
  );
  await finalizeMerginLedgerFixture(pool, ledger.runId, userId);
  await pool.query("SELECT rockdev.activate_mergin_project($1::text, $2::uuid)", [
    projectId,
    userId,
  ]);
  const service = new MerginReconciliationService(
    servicePool,
    new MerginCe2025_7_3Adapter(transport),
  );
  transport.finalVersion = {
    schemaVersion: 1,
    finalized: true,
    provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
    providerNamespace,
    upstreamProjectId,
    projectPath,
    projectVersion: 0,
    versionManifestSha256: "0".repeat(64),
    merginAuthor: "unlinked-upstream-project-creator",
    changes: [],
  };
  await service.reconcileNext(projectId);
  transport.finalVersion = null;

  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role_row.id, 'mergin-reconciliation-integration', $1
      FROM iam.roles AS role_row
      WHERE role_row.application_key = 'rockdev' AND role_row.key = 'contributor'
    `,
    [userId],
  );
  await pool.query(
    `
      DELETE FROM iam.role_grants
      WHERE principal_id = $1 AND source = 'mergin-registration-integration'
    `,
    [userId],
  );

  return {
    projectId,
    userId,
    username,
    providerNamespace,
    upstreamProjectId,
    projectPath,
    fieldSchemaVersion,
    transport,
    service,
  };
}

function version(
  project: TestProject,
  input: {
    projectVersion: number;
    changes: unknown[];
    author?: string;
    fieldSchemaVersion?: string;
    manifest?: string;
  },
): unknown {
  return {
    schemaVersion: 1,
    finalized: true,
    provenanceKind: "MERGIN_NATIVE_GPKG_V1",
    providerNamespace: project.providerNamespace,
    upstreamProjectId: project.upstreamProjectId,
    projectPath: project.projectPath,
    projectVersion: input.projectVersion,
    versionManifestSha256: input.manifest ?? "a".repeat(64),
    fieldSchemaVersion: input.fieldSchemaVersion ?? project.fieldSchemaVersion,
    merginAuthor: input.author ?? project.username,
    sourceGeoPackagePath: "rockdev.gpkg",
    sourceGeoPackageSize: 4096 + input.projectVersion,
    sourceGeoPackageSha1: input.projectVersion.toString(16).padStart(40, "0"),
    sourceGeoPackageSha256: input.projectVersion.toString(16).padStart(64, "0"),
    sourceChangeKind: "UPDATED",
    nativeChangesetSha256: (input.projectVersion + 16).toString(16).padStart(64, "0"),
    changes: input.changes,
  };
}

afterAll(async () => {
  if (servicePool !== pool) await servicePool.end();
  await pool.end();
});

describe("Mergin reconciliation", () => {
  it("serializes concurrent project registration and preserves one upstream identity", async () => {
    const registrarUserId = randomUUID();
    const providerNamespace = `ce-${randomUUID()}`;
    const projectId = `mergin-registration-${randomUUID()}`;
    const upstreamProjectId = randomUUID();
    const registration = new MerginProjectRegistrationService(pool);

    await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [
      registrarUserId,
    ]);
    await pool.query(
      "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
      [registrarUserId, "Concurrent Mergin project registrar"],
    );
    await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, role_row.id, 'concurrent-mergin-registration', $1
        FROM iam.roles AS role_row
        WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin'
      `,
      [registrarUserId],
    );

    const exactProjectPath = `field/${randomUUID()}`;
    const exactLedger = await prepareActiveMerginLedgerFixture(pool, {
      providerNamespace,
      workspaceName: "field",
      actorUserId: registrarUserId,
      projects: [{
        projectId,
        upstreamProjectId,
        projectPath: exactProjectPath,
        fieldSchemaVersion: "rockdev-qgis-v1",
        creatorUpstreamUserId: 71,
      }],
    });
    const exactRequest = {
      projectId,
      providerNamespace,
      upstreamProjectId,
      projectPath: exactProjectPath,
      fieldSchemaVersion: "rockdev-qgis-v1",
      registrarUserId,
      provisioningOperationId: exactLedger.projectCreateOperations.get(projectId),
      enabled: false,
    };
    await expect(
      Promise.all([registration.register(exactRequest), registration.register(exactRequest)]),
    ).resolves.toEqual([{ projectId }, { projectId }]);
    await finalizeMerginLedgerFixture(pool, exactLedger.runId, registrarUserId);

    const exactAudit = await pool.query<{ count: string }>(
      `
        SELECT count(*)::text AS count
        FROM audit.events
        WHERE action = 'rockdev.mergin.project.registered' AND target_id = $1
      `,
      [projectId],
    );
    expect(exactAudit.rows[0]?.count).toBe("1");

    const conflictingUpstreamId = randomUUID();
    const conflictingUpstreamProjects = [
      {
        projectId: `mergin-registration-a-${randomUUID()}`,
        upstreamProjectId: conflictingUpstreamId,
        projectPath: `field/${randomUUID()}`,
        fieldSchemaVersion: "rockdev-qgis-v1",
        creatorUpstreamUserId: 71,
      },
      {
        projectId: `mergin-registration-b-${randomUUID()}`,
        upstreamProjectId: conflictingUpstreamId,
        projectPath: `field/${randomUUID()}`,
        fieldSchemaVersion: "rockdev-qgis-v1",
        creatorUpstreamUserId: 71,
      },
    ];
    const conflictingUpstreamLedger = await prepareActiveMerginLedgerFixture(pool, {
      providerNamespace,
      workspaceName: "field",
      actorUserId: registrarUserId,
      projects: conflictingUpstreamProjects,
    });
    const conflictingRegistrations = await Promise.allSettled([
      registration.register({
        ...exactRequest,
        projectId: conflictingUpstreamProjects[0]!.projectId,
        upstreamProjectId: conflictingUpstreamProjects[0]!.upstreamProjectId,
        projectPath: conflictingUpstreamProjects[0]!.projectPath,
        provisioningOperationId: conflictingUpstreamLedger.projectCreateOperations.get(
          conflictingUpstreamProjects[0]!.projectId,
        ),
      }),
      registration.register({
        ...exactRequest,
        projectId: conflictingUpstreamProjects[1]!.projectId,
        upstreamProjectId: conflictingUpstreamProjects[1]!.upstreamProjectId,
        projectPath: conflictingUpstreamProjects[1]!.projectPath,
        provisioningOperationId: conflictingUpstreamLedger.projectCreateOperations.get(
          conflictingUpstreamProjects[1]!.projectId,
        ),
      }),
    ]);
    expect(conflictingRegistrations.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = conflictingRegistrations.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      reason: expect.objectContaining({
        message: expect.stringContaining("conflicts with immutable project identity"),
      }),
    });
    const rejectedUpstreamIndex = conflictingRegistrations.findIndex(
      (result) => result.status === "rejected",
    );
    await compensateAbsentMerginOperation(
      pool,
      conflictingUpstreamLedger.projectCreateOperations.get(
        conflictingUpstreamProjects[rejectedUpstreamIndex]!.projectId,
      )!,
      registrarUserId,
    );
    await finalizeMerginLedgerFixture(
      pool,
      conflictingUpstreamLedger.runId,
      registrarUserId,
    );
    const upstreamRows = await pool.query<{ project_count: string; audit_count: string }>(
      `
        SELECT
          (SELECT count(*)::text FROM rockdev.mergin_projects
           WHERE provider_namespace = $1 AND upstream_project_id = $2) AS project_count,
          (SELECT count(*)::text FROM audit.events
           WHERE action = 'rockdev.mergin.project.registered'
             AND detail ->> 'providerNamespace' = $1
             AND detail ->> 'upstreamProjectId' = $2::text) AS audit_count
      `,
      [providerNamespace, conflictingUpstreamId],
    );
    expect(upstreamRows.rows[0]).toEqual({ project_count: "1", audit_count: "1" });

    const conflictingLocalProjectId = `mergin-registration-local-${randomUUID()}`;
    const conflictingLocalProjects = [
      {
        providerNamespace: `ce-local-a-${randomUUID()}`,
        upstreamProjectId: randomUUID(),
        projectPath: `field/${randomUUID()}`,
      },
      {
        providerNamespace: `ce-local-b-${randomUUID()}`,
        upstreamProjectId: randomUUID(),
        projectPath: `field/${randomUUID()}`,
      },
    ];
    const conflictingLocalLedgers = await Promise.all(
      conflictingLocalProjects.map((project) =>
        prepareActiveMerginLedgerFixture(pool, {
          providerNamespace: project.providerNamespace,
          workspaceName: "field",
          actorUserId: registrarUserId,
          projects: [{
            projectId: conflictingLocalProjectId,
            upstreamProjectId: project.upstreamProjectId,
            projectPath: project.projectPath,
            fieldSchemaVersion: "rockdev-qgis-v1",
            creatorUpstreamUserId: 71,
          }],
        }),
      ),
    );
    const conflictingLocalRegistrations = await Promise.allSettled([
      registration.register({
        ...exactRequest,
        projectId: conflictingLocalProjectId,
        ...conflictingLocalProjects[0]!,
        provisioningOperationId: conflictingLocalLedgers[0]!.projectCreateOperations.get(
          conflictingLocalProjectId,
        ),
      }),
      registration.register({
        ...exactRequest,
        projectId: conflictingLocalProjectId,
        ...conflictingLocalProjects[1]!,
        provisioningOperationId: conflictingLocalLedgers[1]!.projectCreateOperations.get(
          conflictingLocalProjectId,
        ),
      }),
    ]);
    expect(conflictingLocalRegistrations.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejectedLocalRegistration = conflictingLocalRegistrations.find(
      (result) => result.status === "rejected",
    );
    expect(rejectedLocalRegistration).toMatchObject({
      reason: expect.objectContaining({
        message: expect.stringContaining("conflicts with immutable project identity"),
      }),
    });
    const rejectedLocalIndex = conflictingLocalRegistrations.findIndex(
      (result) => result.status === "rejected",
    );
    await compensateAbsentMerginOperation(
      pool,
      conflictingLocalLedgers[rejectedLocalIndex]!.projectCreateOperations.get(
        conflictingLocalProjectId,
      )!,
      registrarUserId,
    );
    await Promise.all(
      conflictingLocalLedgers.map((ledger) =>
        finalizeMerginLedgerFixture(pool, ledger.runId, registrarUserId),
      ),
    );
    const localRows = await pool.query<{ project_count: string; audit_count: string }>(
      `
        SELECT
          (SELECT count(*)::text FROM rockdev.mergin_projects
           WHERE id = $1) AS project_count,
          (SELECT count(*)::text FROM audit.events
           WHERE action = 'rockdev.mergin.project.registered'
             AND target_id = $1) AS audit_count
      `,
      [conflictingLocalProjectId],
    );
    expect(localRows.rows[0]).toEqual({ project_count: "1", audit_count: "1" });
  });

  it("records the native empty v0 baseline against its registrar without an author link", async () => {
    const project = await createTestProject();
    const result = await pool.query<{
      project_version: string;
      provenance_kind: string;
      mergin_author: string;
      actor_user_id: string;
      change_count: number;
      version_manifest_sha256: string;
      source_geopackage_path: null;
      audit_count: string;
    }>(
      `
        SELECT batch.project_version::text,
               batch.provenance_kind,
               batch.mergin_author,
               batch.actor_user_id::text,
               batch.change_count,
               batch.version_manifest_sha256,
               batch.source_geopackage_path,
               (SELECT count(*)::text
                FROM audit.events AS event
                WHERE event.action = 'rockdev.mergin.native_v0_baseline.reconciled'
                  AND event.target_id = concat(batch.project_id, ':0')) AS audit_count
        FROM rockdev.intake_batches AS batch
        WHERE batch.project_id = $1 AND batch.project_version = 0
      `,
      [project.projectId],
    );

    expect(result.rows[0]).toEqual({
      project_version: "0",
      provenance_kind: "MERGIN_NATIVE_EMPTY_V0",
      mergin_author: "unlinked-upstream-project-creator",
      actor_user_id: project.userId,
      change_count: 0,
      version_manifest_sha256: "0".repeat(64),
      source_geopackage_path: null,
      audit_count: "1",
    });
  });

  it("applies a final version once, resolves its actor, and quarantines untrusted changes", async () => {
    const project = await createTestProject();
    const areaFeatureId = randomUUID();
    const siteFeatureId = randomUUID();
    const boulderFeatureId = randomUUID();
    const photoFeatureId = randomUUID();
    const unknownAreaFeatureId = randomUUID();
    const unresolvedSiteFeatureId = randomUUID();
    const invalidBoulderFeatureId = randomUUID();
    const deletedAreaFeatureId = randomUUID();
    const observedAt = "2026-08-16T12:00:00+00:00";

    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "PHOTO_SUBMISSION",
          featureId: photoFeatureId,
          payload: {
            boulderFeatureId,
            relativePath: "photos/first-boulder.jpg",
            capturedAt: observedAt,
          },
        },
        {
          operation: "UPSERT",
          entityKind: "BOULDER",
          featureId: boulderFeatureId,
          payload: {
            siteFeatureId,
            name: "First boulder",
            notes: "North face",
            observedAt,
          },
        },
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            areaFeatureId,
            name: "Promising hillside",
            location: { type: "Point", coordinates: [-9.14, 38.72] },
            state: "POTENTIAL_UNVISITED",
            observedAt,
          },
        },
        {
          operation: "UPSERT",
          entityKind: "AREA",
          featureId: areaFeatureId,
          payload: { name: "Sintra", observedAt },
        },
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: unresolvedSiteFeatureId,
          payload: {
            areaFeatureId: unknownAreaFeatureId,
            name: "Unknown parent",
            location: { type: "Point", coordinates: [-9.15, 38.73] },
            state: "POTENTIAL_UNVISITED",
            observedAt,
          },
        },
        {
          operation: "UPSERT",
          entityKind: "BOULDER",
          featureId: invalidBoulderFeatureId,
          payload: { name: "Missing its site and observation" },
        },
        {
          operation: "DELETE",
          entityKind: "AREA",
          featureId: deletedAreaFeatureId,
        },
      ],
    });

    const concurrentResults = await Promise.all([
      project.service.reconcileNext(project.projectId),
      project.service.reconcileNext(project.projectId),
    ]);
    expect(concurrentResults.map((result) => result.status).sort()).toEqual([
      "APPLIED_WITH_QUARANTINE",
      "REPLAYED",
    ]);
    expect(concurrentResults[0]).toMatchObject({
      changeCount: 7,
      appliedCount: 4,
      quarantinedCount: 3,
    });
    expect(concurrentResults[1]).toMatchObject({
      changeCount: 7,
      appliedCount: 4,
      quarantinedCount: 3,
    });

    const batch = await pool.query<{
      count: string;
      actor_user_id: string;
      last_reconciled_version: string;
      native_count: string;
      version_manifest_sha256: string;
      source_geopackage_path: string;
      source_geopackage_size: string;
      source_geopackage_sha1: string;
      source_geopackage_sha256: string;
      source_change_kind: string;
      native_changeset_sha256: string;
    }>(
      `
        SELECT count(*)::text AS count,
               min(batch.actor_user_id::text) AS actor_user_id,
               min(project.last_reconciled_version)::text AS last_reconciled_version,
               count(*) FILTER (WHERE batch.provenance_kind = 'MERGIN_NATIVE_GPKG_V1')::text
                 AS native_count,
               min(batch.version_manifest_sha256)
                 FILTER (WHERE batch.project_version = 1) AS version_manifest_sha256,
               min(batch.source_geopackage_path) AS source_geopackage_path,
               min(batch.source_geopackage_size)::text AS source_geopackage_size,
               min(batch.source_geopackage_sha1) AS source_geopackage_sha1,
               min(batch.source_geopackage_sha256) AS source_geopackage_sha256,
               min(batch.source_change_kind::text) AS source_change_kind,
               min(batch.native_changeset_sha256) AS native_changeset_sha256
        FROM rockdev.intake_batches AS batch
        JOIN rockdev.mergin_projects AS project ON project.id = batch.project_id
        WHERE batch.project_id = $1
      `,
      [project.projectId],
    );
    expect(batch.rows[0]).toMatchObject({
      count: "2",
      actor_user_id: project.userId,
      last_reconciled_version: "1",
      native_count: "1",
      version_manifest_sha256: "a".repeat(64),
      source_geopackage_path: "rockdev.gpkg",
      source_geopackage_size: "4097",
      source_geopackage_sha1: "1".padStart(40, "0"),
      source_geopackage_sha256: "1".padStart(64, "0"),
      source_change_kind: "UPDATED",
      native_changeset_sha256: "11".padStart(64, "0"),
    });

    const applied = await pool.query<{ accepted: string; protected: string }>(
      `
        SELECT
          (SELECT count(*)::text FROM rockdev.accepted_events AS event
           JOIN rockdev.intake_batches AS batch ON batch.id = event.intake_batch_id
           WHERE batch.project_id = $1) AS accepted,
          (SELECT count(*)::text FROM rockdev.protected_photos AS photo
           JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
           WHERE submission.source_project_id = $1) AS protected
      `,
      [project.projectId],
    );
    expect(applied.rows[0]).toEqual({ accepted: "4", protected: "0" });

    const photo = await pool.query<{
      uploader_user_id: string;
      source_version: string;
      relative_path: string;
      submitted_sha256: string | null;
      submitted_byte_size: string | null;
      submitted_mime_type: string | null;
      submitted_width: number | null;
      submitted_height: number | null;
    }>(
      `
        SELECT uploader_user_id, source_version, relative_path,
               submitted_sha256, submitted_byte_size, submitted_mime_type,
               submitted_width, submitted_height
        FROM rockdev.photo_submissions
        WHERE source_project_id = $1 AND source_feature_id = $2
      `,
      [project.projectId, photoFeatureId],
    );
    expect(photo.rows[0]).toMatchObject({
      uploader_user_id: project.userId,
      source_version: "1",
      relative_path: "photos/first-boulder.jpg",
      submitted_sha256: null,
      submitted_byte_size: null,
      submitted_mime_type: null,
      submitted_width: null,
      submitted_height: null,
    });

    const quarantine = await pool.query<{ reason_code: string }>(
      `
        SELECT quarantine.reason_code
        FROM rockdev.quarantined_changes AS quarantine
        JOIN rockdev.intake_batches AS batch ON batch.id = quarantine.intake_batch_id
        WHERE batch.project_id = $1
        ORDER BY quarantine.reason_code
      `,
      [project.projectId],
    );
    expect(quarantine.rows.map((row) => row.reason_code)).toEqual([
      "invalid_change",
      "source_delete_requires_curator",
      "unknown_area_reference",
    ]);

    const mediaOutbox = await pool.query<{
      count: string;
      source_event_id: string;
      relative_path: string;
      source_binding_sha256: string;
    }>(
      `
        SELECT count(*)::text AS count,
               min(request.source_accepted_event_id)::text AS source_event_id,
               min(request.relative_path) AS relative_path,
               min(request.source_binding_sha256) AS source_binding_sha256
        FROM rockdev.outbox AS outbox
        JOIN rockdev.mergin_attachment_imports AS request
          ON request.id = outbox.aggregate_id
        WHERE outbox.topic = 'rockdev.mergin.attachment_import.requested'
          AND request.local_project_id = $1
      `,
      [project.projectId],
    );
    expect(mediaOutbox.rows[0]).toMatchObject({
      count: "1",
      source_event_id: expect.stringMatching(/^[1-9][0-9]*$/u),
      relative_path: "photos/first-boulder.jpg",
      source_binding_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
  });

  it("invalidates both site aggregates when the dedicated worker moves a boulder", async () => {
    const project = await createTestProject();
    const siteAFeatureId = randomUUID();
    const siteBFeatureId = randomUUID();
    const boulderFeatureId = randomUUID();
    const firstObservedAt = "2026-08-16T12:00:00+00:00";

    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteAFeatureId,
          payload: {
            name: "Aggregate site A",
            location: { type: "Point", coordinates: [-9.14, 38.72] },
            state: "POTENTIAL_UNVISITED",
            observedAt: firstObservedAt,
          },
        },
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteBFeatureId,
          payload: {
            name: "Aggregate site B",
            location: { type: "Point", coordinates: [-9.15, 38.73] },
            state: "POTENTIAL_UNVISITED",
            observedAt: firstObservedAt,
          },
        },
        {
          operation: "UPSERT",
          entityKind: "BOULDER",
          featureId: boulderFeatureId,
          payload: {
            siteFeatureId: siteAFeatureId,
            name: "Moving boulder",
            notes: "Starts at site A",
            observedAt: firstObservedAt,
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
      appliedCount: 3,
    });

    const before = await pool.query<{
      source_feature_id: string;
      aggregate_revision: string;
    }>(
      `
        SELECT source_feature_id::text, aggregate_revision::text
        FROM rockdev.development_sites
        WHERE source_project_id = $1
          AND source_feature_id = ANY($2::uuid[])
      `,
      [project.projectId, [siteAFeatureId, siteBFeatureId]],
    );
    const revisionBefore = new Map(
      before.rows.map((row) => [row.source_feature_id, BigInt(row.aggregate_revision)]),
    );

    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      manifest: "b".repeat(64),
      changes: [
        {
          operation: "UPSERT",
          entityKind: "BOULDER",
          featureId: boulderFeatureId,
          payload: {
            siteFeatureId: siteBFeatureId,
            name: "Moving boulder",
            notes: "Moved to site B",
            observedAt: "2026-08-16T13:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
      appliedCount: 1,
    });

    const after = await pool.query<{
      source_feature_id: string;
      aggregate_revision: string;
      owns_boulder: boolean;
    }>(
      `
        SELECT site.source_feature_id::text,
               site.aggregate_revision::text,
               EXISTS (
                 SELECT 1
                 FROM rockdev.boulders AS boulder
                 WHERE boulder.site_id = site.id
                   AND boulder.source_project_id = $1
                   AND boulder.source_feature_id = $2
               ) AS owns_boulder
        FROM rockdev.development_sites AS site
        WHERE site.source_project_id = $1
          AND site.source_feature_id = ANY($3::uuid[])
      `,
      [project.projectId, boulderFeatureId, [siteAFeatureId, siteBFeatureId]],
    );
    const result = new Map(after.rows.map((row) => [row.source_feature_id, row]));
    expect(BigInt(result.get(siteAFeatureId)!.aggregate_revision)).toBe(
      revisionBefore.get(siteAFeatureId)! + 1n,
    );
    expect(BigInt(result.get(siteBFeatureId)!.aggregate_revision)).toBe(
      revisionBefore.get(siteBFeatureId)! + 1n,
    );
    expect(result.get(siteAFeatureId)!.owns_boulder).toBe(false);
    expect(result.get(siteBFeatureId)!.owns_boulder).toBe(true);
  });

  it("rejects concurrent conflicting observations of one immutable upstream version", async () => {
    const project = await createTestProject();
    const areaFeatureId = randomUUID();
    const first = version(project, {
      projectVersion: 1,
      changes: [{
        operation: "UPSERT",
        entityKind: "AREA",
        featureId: areaFeatureId,
        payload: { name: "First observation", observedAt: "2026-08-16T12:00:00+00:00" },
      }],
    });
    const conflicting = version(project, {
      projectVersion: 1,
      changes: [{
        operation: "UPSERT",
        entityKind: "AREA",
        featureId: areaFeatureId,
        payload: { name: "Conflicting observation", observedAt: "2026-08-16T12:00:00+00:00" },
      }],
    });
    project.transport.finalVersion = first;
    const conflictingTransport = new FakeMerginTransport();
    conflictingTransport.finalVersion = conflicting;
    let arrivals = 0;
    let releaseBarrier: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const beforeVersionReturn = async (): Promise<void> => {
      arrivals += 1;
      if (arrivals === 2) releaseBarrier?.();
      await barrier;
    };
    project.transport.beforeVersionReturn = beforeVersionReturn;
    conflictingTransport.beforeVersionReturn = beforeVersionReturn;
    const conflictingService = new MerginReconciliationService(
      servicePool,
      new MerginCe2025_7_3Adapter(conflictingTransport),
    );

    const results = await Promise.allSettled([
      project.service.reconcileNext(project.projectId),
      conflictingService.reconcileNext(project.projectId),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: expect.objectContaining({ code: "project_version_replay_conflict" }),
    });

    const persisted = await pool.query<{ batches: string; cursor: string }>(
      `
        SELECT count(*)::text AS batches,
               min(project.last_reconciled_version)::text AS cursor
        FROM rockdev.intake_batches AS batch
        JOIN rockdev.mergin_projects AS project ON project.id = batch.project_id
        WHERE batch.project_id = $1
      `,
      [project.projectId],
    );
    expect(persisted.rows[0]).toEqual({ batches: "2", cursor: "1" });
  });

  it("rejects schema drift and unlinked authors without writes", async () => {
    const project = await createTestProject();
    const areaFeatureId = randomUUID();
    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "AREA",
          featureId: areaFeatureId,
          payload: { name: "Stable area", observedAt: "2026-08-16T12:00:00+00:00" },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
    });

    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      changes: [],
      fieldSchemaVersion: "future-rockdev-qgis-v2",
    });
    await expect(project.service.reconcileNext(project.projectId)).rejects.toMatchObject({
      code: "field_schema_version_mismatch",
    });

    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      changes: [],
      author: "not-linked-to-this-project",
    });
    await expect(project.service.reconcileNext(project.projectId)).rejects.toMatchObject<
      MerginReconciliationError
    >({ code: "mergin_author_not_linked" });

    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, role_row.id, 'mergin-author-retirement-integration', $1
        FROM iam.roles AS role_row
        WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin'
      `,
      [project.userId],
    );
    const retirementLedger = await prepareMerginAccessRetirementLedgerFixture(pool, {
      providerNamespace: project.providerNamespace,
      workspaceName: "field",
      actorUserId: project.userId,
      userId: project.userId,
      upstreamUserId: 17,
      credentialSecretRef: `secret://integration-only/mergin/${project.username}`,
      accountReason: "integration Mergin account retired",
      projectId: project.projectId,
      projectName: project.projectPath.split("/")[1]!,
      fieldSchemaVersion: project.fieldSchemaVersion,
      membershipRole: "writer",
      membershipReason: "integration author access retired",
      upstreamProjectId: project.upstreamProjectId,
    });
    await pool.query(
      `SELECT rockdev.revoke_mergin_project_membership(
         $1::text, $2::uuid, $2::uuid, 'integration author access retired'::text,
         $3::bigint
       )`,
      [
        project.projectId,
        project.userId,
        retirementLedger.membershipRevokeOperationId,
      ],
    );
    await pool.query(
      `SELECT rockdev.disable_mergin_account_projection(
         $1::uuid, $1::uuid, 'integration Mergin account retired'::text, $2::bigint
       )`,
      [project.userId, retirementLedger.accountDisableOperationId],
    );
    await finalizeMerginLedgerFixture(pool, retirementLedger.runId, project.userId);
    await pool.query(
      `
        DELETE FROM iam.role_grants
        WHERE principal_id = $1 AND source = 'mergin-author-retirement-integration'
      `,
      [project.userId],
    );

    project.transport.finalVersion = version(project, { projectVersion: 2, changes: [] });
    await expect(project.service.reconcileNext(project.projectId)).rejects.toMatchObject<
      MerginReconciliationError
    >({ code: "mergin_author_not_linked" });

    const unchanged = await pool.query<{
      cursor: string;
      batches: string;
      name: string;
    }>(
      `
        SELECT project.last_reconciled_version::text AS cursor,
               (SELECT count(*)::text FROM rockdev.intake_batches
                WHERE project_id = project.id) AS batches,
               area.name
        FROM rockdev.mergin_projects AS project
        JOIN rockdev.areas AS area ON area.source_project_id = project.id
        WHERE project.id = $1 AND area.source_feature_id = $2
      `,
      [project.projectId, areaFeatureId],
    );
    expect(unchanged.rows[0]).toEqual({ cursor: "1", batches: "2", name: "Stable area" });
  });

  it("uses deny-wins global and project permissions for source mutations", async () => {
    const project = await createTestProject();
    const siteFeatureId = randomUUID();
    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            name: "Permission test location",
            location: { type: "Point", coordinates: [-9.22, 38.76] },
            state: "POTENTIAL_UNVISITED",
            observedAt: "2026-08-16T12:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
    });

    await pool.query(
      `
        INSERT INTO iam.permission_overrides (
          principal_id, application_key, permission_key,
          resource_type, resource_id, effect, source, created_by
        ) VALUES (
          $1, 'rockdev', 'rockdev.location.transition',
          'rockdev.mergin_project', $2, 'DENY',
          'mergin-reconciliation-project-deny', $1
        )
      `,
      [project.userId, project.projectId],
    );
    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      manifest: "b".repeat(64),
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            name: "Permission test location",
            location: { type: "Point", coordinates: [-9.22, 38.76] },
            state: "SCOUTED",
            potential: 2,
            transitionReason: "Must be denied by project override",
            observedAt: "2026-08-16T13:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED_WITH_QUARANTINE",
      appliedCount: 0,
      quarantinedCount: 1,
    });

    const result = await pool.query<{
      current_state: string;
      current_source_version: string;
      cursor: string;
      accepted_count: string;
      reason_code: string;
    }>(
      `
        SELECT site.current_state,
               site.current_source_version::text AS current_source_version,
               project.last_reconciled_version::text AS cursor,
               (SELECT count(*)::text
                FROM rockdev.accepted_events AS event
                WHERE event.entity_type = 'site' AND event.entity_id = site.id) AS accepted_count,
               quarantine.reason_code
        FROM rockdev.development_sites AS site
        JOIN rockdev.mergin_projects AS project ON project.id = site.source_project_id
        JOIN rockdev.intake_batches AS batch
          ON batch.project_id = project.id AND batch.project_version = 2
        JOIN rockdev.quarantined_changes AS quarantine
          ON quarantine.intake_batch_id = batch.id
        WHERE project.id = $1 AND site.source_feature_id = $2
      `,
      [project.projectId, siteFeatureId],
    );
    expect(result.rows[0]).toEqual({
      current_state: "POTENTIAL_UNVISITED",
      current_source_version: "1",
      cursor: "2",
      accepted_count: "1",
      reason_code: "permission_denied",
    });
  });

  it("allocates entity-local accepted-event versions and rolls late failures back", async () => {
    const project = await createTestProject();
    const areaFeatureId = randomUUID();
    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "AREA",
          featureId: areaFeatureId,
          payload: {
            name: "Initial interleaving area",
            observedAt: "2026-08-16T12:00:00+00:00",
          },
        },
      ],
    });
    await project.service.reconcileNext(project.projectId);

    await pool.query(
      `
        INSERT INTO rockdev.accepted_events (
          intake_batch_id, entity_type, entity_id, event_type, event_version,
          payload, payload_sha256, actor_user_id, occurred_at
        )
        SELECT batch.id, 'area', area.id, 'curator.note.recorded', 2,
               '{"interleaved":true}'::jsonb, repeat('d', 64), $2, clock_timestamp()
        FROM rockdev.intake_batches AS batch
        JOIN rockdev.areas AS area ON area.source_project_id = batch.project_id
        WHERE batch.project_id = $1 AND batch.project_version = 1
      `,
      [project.projectId, project.userId],
    );

    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      manifest: "e".repeat(64),
      changes: [
        {
          operation: "UPSERT",
          entityKind: "AREA",
          featureId: areaFeatureId,
          payload: {
            name: "Interleaved update",
            observedAt: "2026-08-16T13:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
    });

    const interleaved = await pool.query<{
      event_version: string;
      source_project_version: string;
    }>(
      `
        SELECT event.event_version::text,
               event.payload ->> 'sourceProjectVersion' AS source_project_version
        FROM rockdev.accepted_events AS event
        JOIN rockdev.areas AS area ON area.id = event.entity_id
        WHERE area.source_project_id = $1
          AND area.source_feature_id = $2
          AND event.event_type = 'mergin.area.updated'
      `,
      [project.projectId, areaFeatureId],
    );
    expect(interleaved.rows[0]).toEqual({
      event_version: "3",
      source_project_version: "2",
    });

    await pool.query(`
      CREATE OR REPLACE FUNCTION rockdev.test_mergin_reconciler_late_failure()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.name = 'mergin-reconciler-test-force-late-failure' THEN
          RAISE EXCEPTION 'forced late Mergin reconciliation failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS rockdev_test_mergin_reconciler_late_failure
        ON rockdev.areas;
      CREATE TRIGGER rockdev_test_mergin_reconciler_late_failure
      AFTER UPDATE ON rockdev.areas
      FOR EACH ROW EXECUTE FUNCTION rockdev.test_mergin_reconciler_late_failure();
    `);
    try {
      project.transport.finalVersion = version(project, {
        projectVersion: 3,
        manifest: "f".repeat(64),
        changes: [
          {
            operation: "UPSERT",
            entityKind: "AREA",
            featureId: areaFeatureId,
            payload: {
              name: "mergin-reconciler-test-force-late-failure",
              observedAt: "2026-08-16T14:00:00+00:00",
            },
          },
        ],
      });
      await expect(project.service.reconcileNext(project.projectId)).rejects.toThrow(
        "forced late Mergin reconciliation failure",
      );
    } finally {
      await pool.query(`
        DROP TRIGGER IF EXISTS rockdev_test_mergin_reconciler_late_failure
          ON rockdev.areas;
        DROP FUNCTION IF EXISTS rockdev.test_mergin_reconciler_late_failure();
      `);
    }

    const rolledBack = await pool.query<{
      cursor: string;
      batches: string;
      name: string;
      accepted_count: string;
    }>(
      `
        SELECT project.last_reconciled_version::text AS cursor,
               (SELECT count(*)::text FROM rockdev.intake_batches
                WHERE project_id = project.id) AS batches,
               area.name,
               (SELECT count(*)::text FROM rockdev.accepted_events
                WHERE entity_type = 'area' AND entity_id = area.id) AS accepted_count
        FROM rockdev.mergin_projects AS project
        JOIN rockdev.areas AS area ON area.source_project_id = project.id
        WHERE project.id = $1 AND area.source_feature_id = $2
      `,
      [project.projectId, areaFeatureId],
    );
    expect(rolledBack.rows[0]).toEqual({
      cursor: "2",
      batches: "3",
      name: "Interleaved update",
      accepted_count: "3",
    });
  });

  it("records lifecycle observations while source deletes leave canonical records intact", async () => {
    const project = await createTestProject();
    const siteFeatureId = randomUUID();
    const observedAt = "2026-08-16T12:00:00+00:00";
    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            name: "Unvisited location",
            location: { type: "Point", coordinates: [-9.2, 38.75] },
            state: "POTENTIAL_UNVISITED",
            observedAt,
          },
        },
      ],
    });
    await project.service.reconcileNext(project.projectId);

    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      manifest: "b".repeat(64),
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            name: "Scouted location",
            location: { type: "Point", coordinates: [-9.2, 38.75] },
            state: "SCOUTED",
            potential: 3,
            transitionReason: "In-person scouting completed",
            observedAt: "2026-08-16T13:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
      appliedCount: 1,
    });

    project.transport.finalVersion = version(project, {
      projectVersion: 3,
      manifest: "c".repeat(64),
      changes: [
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            name: "Scouted location",
            location: { type: "Point", coordinates: [-9.2, 38.75] },
            state: "SCOUTED",
            potential: 2,
            observedAt: "2026-08-16T14:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
      appliedCount: 1,
    });

    project.transport.finalVersion = version(project, {
      projectVersion: 4,
      manifest: "d".repeat(64),
      changes: [
        {
          operation: "DELETE",
          entityKind: "SITE",
          featureId: siteFeatureId,
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED_WITH_QUARANTINE",
      appliedCount: 0,
      quarantinedCount: 1,
    });

    const site = await pool.query<{
      current_state: string;
      current_state_version: string;
      current_potential: number;
      current_source_version: string;
      state_events: string;
      state_event_versions: string;
      observation_events: string;
      visits: string;
      cursor: string;
    }>(
      `
        SELECT site.current_state,
               site.current_state_version::text AS current_state_version,
               site.current_potential,
               site.current_source_version::text AS current_source_version,
               (SELECT count(*)::text FROM rockdev.site_state_events
                WHERE site_id = site.id) AS state_events,
               (SELECT string_agg(event_version::text, ',' ORDER BY event_version)
                FROM rockdev.site_state_events
                WHERE site_id = site.id) AS state_event_versions,
               (SELECT count(*)::text FROM rockdev.site_state_events
                WHERE site_id = site.id AND event_version = 3
                  AND from_state IS NULL AND to_state = 'SCOUTED') AS observation_events,
               (SELECT count(*)::text FROM rockdev.scouting_visits
                WHERE site_id = site.id) AS visits,
               project.last_reconciled_version::text AS cursor
        FROM rockdev.development_sites AS site
        JOIN rockdev.mergin_projects AS project ON project.id = site.source_project_id
        WHERE site.source_project_id = $1 AND site.source_feature_id = $2
      `,
      [project.projectId, siteFeatureId],
    );
    expect(site.rows[0]).toEqual({
      current_state: "SCOUTED",
      current_state_version: "2",
      current_potential: 2,
      current_source_version: "3",
      state_events: "3",
      state_event_versions: "1,2,3",
      observation_events: "1",
      visits: "2",
      cursor: "4",
    });
  });
});
