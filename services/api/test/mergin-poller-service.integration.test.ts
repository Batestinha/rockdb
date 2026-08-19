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
import { MerginPollerService } from "../src/rockdev/mergin-poller-service.js";
import { MerginProjectRegistrationService } from "../src/rockdev/mergin-project-registration-service.js";
import { MerginReconciliationService } from "../src/rockdev/mergin-reconciliation-service.js";
import {
  finalizeMerginLedgerFixture,
  prepareActiveMerginLedgerFixture,
} from "./mergin-provisioning-ledger-fixture.js";

const { Pool } = pg;
const databaseUrl = process.env.TOPOMARE_TEST_DATABASE_URL;
if (!databaseUrl) throw new Error("TOPOMARE_TEST_DATABASE_URL is required for integration tests");
const pool = new Pool({ connectionString: databaseUrl });
const serviceDatabaseUrl = process.env.TOPOMARE_MERGIN_TEST_DATABASE_URL ?? databaseUrl;
const servicePool = serviceDatabaseUrl === databaseUrl
  ? pool
  : new Pool({ connectionString: serviceDatabaseUrl });

const compatibility = {
  product: "Mergin Maps Server",
  edition: "CE",
  imageTargetTag: MERGIN_CE_IMAGE_TARGET_TAG,
  reportedVersion: MERGIN_CE_REPORTED_VERSION,
  buildHash: MERGIN_CE_REPORTED_BUILD_HASH,
};

class SequentialTransport implements MerginCeNetworkTransport {
  readonly calls: number[] = [];
  compatibility: unknown = compatibility;
  readonly versions = new Map<number, unknown | null>();

  async readCompatibilityDocument(): Promise<unknown> {
    return this.compatibility;
  }

  async readFinalProjectVersion(input: { expectedVersion: number }): Promise<unknown | null> {
    this.calls.push(input.expectedVersion);
    return this.versions.get(input.expectedVersion) ?? null;
  }
}

interface TestProject {
  projectId: string;
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  fieldSchemaVersion: string;
  userId: string;
  username: string;
  transport: SequentialTransport;
  reconciler: MerginReconciliationService;
}

async function createProject(): Promise<TestProject> {
  const projectId = `poller-integration-${randomUUID()}`;
  const providerNamespace = `poller-provider-${randomUUID()}`;
  const upstreamProjectId = randomUUID();
  const projectPath = `field/${randomUUID()}`;
  const fieldSchemaVersion = "rockdev-field-v1";
  const userId = randomUUID();
  const username = `tm-${userId.replaceAll("-", "").toLowerCase()}`;
  const transport = new SequentialTransport();

  await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [userId]);
  await pool.query(
    "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
    [userId, "Mergin poller integration operator"],
  );
  await pool.query("UPDATE iam.applications SET enabled = true WHERE key = 'rockdev'");
  await pool.query(
    `
      INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
      SELECT $1, role.id, 'mergin-poller-integration', $1
      FROM iam.roles AS role
      WHERE role.application_key = 'rockdev' AND role.key = 'admin'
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
      credentialSecretRef: `secret://integration-only/${username}`,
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
      `secret://integration-only/${username}`,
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

  return {
    projectId,
    providerNamespace,
    upstreamProjectId,
    projectPath,
    fieldSchemaVersion,
    userId,
    username,
    transport,
    reconciler: new MerginReconciliationService(
      servicePool,
      new MerginCe2025_7_3Adapter(transport),
    ),
  };
}

function nativeV0(project: TestProject): unknown {
  return {
    schemaVersion: 1,
    finalized: true,
    provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
    providerNamespace: project.providerNamespace,
    upstreamProjectId: project.upstreamProjectId,
    projectPath: project.projectPath,
    projectVersion: 0,
    versionManifestSha256: "0".repeat(64),
    merginAuthor: "upstream-project-creator",
    changes: [],
  };
}

function nativeV1(project: TestProject, changes: unknown[]): unknown {
  return {
    schemaVersion: 1,
    finalized: true,
    provenanceKind: "MERGIN_NATIVE_GPKG_V1",
    providerNamespace: project.providerNamespace,
    upstreamProjectId: project.upstreamProjectId,
    projectPath: project.projectPath,
    projectVersion: 1,
    versionManifestSha256: "1".repeat(64),
    fieldSchemaVersion: project.fieldSchemaVersion,
    merginAuthor: project.username,
    sourceGeoPackagePath: "rockdev.gpkg",
    sourceGeoPackageSize: 4096,
    sourceGeoPackageSha1: "2".repeat(40),
    sourceGeoPackageSha256: "3".repeat(64),
    sourceChangeKind: "UPDATED",
    nativeChangesetSha256: "4".repeat(64),
    changes,
  };
}

function poller(project: TestProject, input?: { backoffMs?: number }): MerginPollerService {
  return new MerginPollerService(servicePool, project.reconciler, {
    providerNamespace: project.providerNamespace,
    workerInstanceId: "integration.worker-1",
    maxProjectsPerCycle: 10,
    maxVersionsPerProject: 10,
    failureBackoffBaseMs: input?.backoffMs ?? 1_000,
    failureBackoffMaxMs: input?.backoffMs ?? 1_000,
  });
}

afterAll(async () => {
  if (servicePool !== pool) await servicePool.end();
  await pool.end();
});

describe("Mergin poller durable intake", () => {
  it("drains exact sequential versions and replays one cycle idempotently", async () => {
    const project = await createProject();
    project.transport.versions.set(0, nativeV0(project));
    project.transport.versions.set(1, null);
    const service = poller(project);
    const cycleId = randomUUID();

    await expect(service.runCycle(cycleId)).resolves.toMatchObject({
      cycleId,
      selectedProjects: 1,
      projectResults: [
        { projectId: project.projectId, status: "UP_TO_DATE", finalizedAttempts: 2 },
      ],
    });
    expect(project.transport.calls).toEqual([0, 1]);

    await expect(service.runCycle(cycleId)).resolves.toMatchObject({
      projectResults: [
        { projectId: project.projectId, status: "UP_TO_DATE", finalizedAttempts: 0 },
      ],
    });
    expect(project.transport.calls).toEqual([0, 1]);

    const evidence = await pool.query<{
      outcomes: string[];
      finalized: boolean;
      cursor: string;
    }>(
      `
        SELECT array_agg(attempt.outcome::text ORDER BY attempt.requested_version) AS outcomes,
               bool_and(attempt.finalized_at IS NOT NULL) AS finalized,
               max(project.last_reconciled_version)::text AS cursor
        FROM rockdev.mergin_poll_attempts AS attempt
        JOIN rockdev.mergin_projects AS project ON project.id = attempt.project_id
        WHERE attempt.cycle_id = $1
      `,
      [cycleId],
    );
    expect(evidence.rows[0]).toEqual({
      outcomes: ["APPLIED", "UP_TO_DATE"],
      finalized: true,
      cursor: "0",
    });
  });

  it("does not advance on failure and retains a backoff-bound failure fingerprint", async () => {
    const project = await createProject();
    project.transport.compatibility = { ...compatibility, buildHash: "f".repeat(40) };
    const service = poller(project, { backoffMs: 60_000 });

    await expect(service.runCycle()).resolves.toMatchObject({
      selectedProjects: 1,
      projectResults: [
        { projectId: project.projectId, status: "FAILED", finalizedAttempts: 1 },
      ],
    });
    const evidence = await pool.query<{
      outcome: string;
      error_kind: string;
      error_code: string;
      failure_fingerprint_sha256: string;
      consecutive_failure_count: number;
      cursor: string;
      delayed: boolean;
    }>(
      `
        SELECT attempt.outcome::text,
               attempt.error_kind,
               attempt.error_code,
               attempt.failure_fingerprint_sha256,
               attempt.consecutive_failure_count,
               project.last_reconciled_version::text AS cursor,
               attempt.retry_not_before > attempt.finalized_at AS delayed
        FROM rockdev.mergin_poll_attempts AS attempt
        JOIN rockdev.mergin_projects AS project ON project.id = attempt.project_id
        WHERE attempt.project_id = $1
        ORDER BY attempt.started_at DESC
        LIMIT 1
      `,
      [project.projectId],
    );
    expect(evidence.rows[0]).toMatchObject({
      outcome: "FAILED",
      error_kind: "MerginCeAdapterError",
      error_code: "incompatible_mergin_server",
      failure_fingerprint_sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      consecutive_failure_count: 1,
      cursor: "-1",
      delayed: true,
    });
    await expect(service.runCycle()).resolves.toMatchObject({ selectedProjects: 0 });
  });

  it("persists source deletes through the existing reconciliation quarantine boundary", async () => {
    const project = await createProject();
    const deletedFeatureId = randomUUID();
    project.transport.versions.set(0, nativeV0(project));
    project.transport.versions.set(
      1,
      nativeV1(project, [
        { operation: "DELETE", entityKind: "SITE", featureId: deletedFeatureId },
      ]),
    );
    project.transport.versions.set(2, null);

    await expect(poller(project).runCycle()).resolves.toMatchObject({
      projectResults: [
        { projectId: project.projectId, status: "UP_TO_DATE", finalizedAttempts: 3 },
      ],
    });
    const evidence = await pool.query<{
      outcome: string;
      quarantined_count: number;
      reason_code: string;
      cursor: string;
    }>(
      `
        SELECT attempt.outcome::text,
               attempt.quarantined_count,
               quarantine.reason_code,
               project.last_reconciled_version::text AS cursor
        FROM rockdev.mergin_poll_attempts AS attempt
        JOIN rockdev.mergin_projects AS project ON project.id = attempt.project_id
        JOIN rockdev.quarantined_changes AS quarantine
          ON quarantine.intake_batch_id = attempt.intake_batch_id
        WHERE attempt.project_id = $1 AND attempt.requested_version = 1
      `,
      [project.projectId],
    );
    expect(evidence.rows[0]).toEqual({
      outcome: "APPLIED_WITH_QUARANTINE",
      quarantined_count: 1,
      reason_code: "source_delete_requires_curator",
      cursor: "1",
    });
  });

  it("recovers a committed batch after a worker crash before attempt finalization", async () => {
    const project = await createProject();
    const interruptedAttemptId = randomUUID();
    await pool.query(
      `
        INSERT INTO rockdev.mergin_poll_attempts (
          id, cycle_id, project_id, requested_version, worker_instance_id
        ) VALUES ($1, $2, $3, 0, 'integration.crashed-worker')
      `,
      [interruptedAttemptId, randomUUID(), project.projectId],
    );
    project.transport.versions.set(0, nativeV0(project));
    await project.reconciler.reconcileNext(project.projectId);
    project.transport.calls.length = 0;
    project.transport.versions.set(1, null);

    await expect(poller(project).runCycle()).resolves.toMatchObject({
      projectResults: [
        { projectId: project.projectId, status: "UP_TO_DATE", finalizedAttempts: 2 },
      ],
    });
    expect(project.transport.calls).toEqual([1]);
    const recovered = await pool.query<{ outcome: string; intake_batch_id: string }>(
      `
        SELECT outcome::text, intake_batch_id
        FROM rockdev.mergin_poll_attempts
        WHERE id = $1
      `,
      [interruptedAttemptId],
    );
    expect(recovered.rows[0]).toMatchObject({
      outcome: "APPLIED",
      intake_batch_id: expect.stringMatching(/^[0-9a-f-]{36}$/u),
    });
  });
});
