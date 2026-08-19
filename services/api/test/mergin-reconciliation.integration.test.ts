import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "@topomare/contracts";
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
  secondaryAuthor: {
    userId: string;
    username: string;
  } | null;
  providerNamespace: string;
  upstreamProjectId: string;
  projectPath: string;
  fieldSchemaVersion: string;
  transport: FakeMerginTransport;
  service: MerginReconciliationService;
}

async function createTestProject(
  options: { includeSecondaryAuthor?: boolean } = {},
): Promise<TestProject> {
  const projectId = `mergin-integration-${randomUUID()}`;
  const userId = randomUUID();
  const username = `tm-${userId.replaceAll("-", "").toLowerCase()}`;
  const secondaryUserId = options.includeSecondaryAuthor ? randomUUID() : null;
  const secondaryAuthor = secondaryUserId
    ? {
        userId: secondaryUserId,
        username: `tm-${secondaryUserId.replaceAll("-", "").toLowerCase()}`,
      }
    : null;
  const authors = [
    { userId, username, upstreamUserId: 17 },
    ...(secondaryAuthor
      ? [{ ...secondaryAuthor, upstreamUserId: 18 }]
      : []),
  ];
  const providerNamespace = `ce-${randomUUID()}`;
  const upstreamProjectId = randomUUID();
  const projectPath = `field/${randomUUID()}`;
  const fieldSchemaVersion = "rockdev-qgis-v1";
  const transport = new FakeMerginTransport();

  for (const [index, author] of authors.entries()) {
    await pool.query("INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')", [
      author.userId,
    ]);
    await pool.query(
      "INSERT INTO iam.users (id, status, display_name) VALUES ($1, 'ACTIVE', $2)",
      [author.userId, `Mergin reconciliation integration scout ${index + 1}`],
    );
  }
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
  for (const author of authors) {
    await pool.query(
      `
        INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
        SELECT $1, role_row.id, 'mergin-reconciliation-integration', $2
        FROM iam.roles AS role_row
        WHERE role_row.application_key = 'rockdev' AND role_row.key = 'contributor'
      `,
      [author.userId, userId],
    );
  }
  const ledger = await prepareActiveMerginLedgerFixture(pool, {
    providerNamespace,
    workspaceName: "field",
    actorUserId: userId,
    accounts: authors.map((author) => ({
      userId: author.userId,
      upstreamUserId: author.upstreamUserId,
      credentialSecretRef: `secret://integration-only/mergin/${author.username}`,
    })),
    projects: [{
      projectId,
      upstreamProjectId,
      projectPath,
      fieldSchemaVersion,
      creatorUpstreamUserId: 17,
      memberships: authors.map((author) => ({
        userId: author.userId,
        upstreamUserId: author.upstreamUserId,
        role: "writer" as const,
      })),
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
  for (const author of authors) {
    await pool.query(
      `SELECT rockdev.apply_mergin_account_projection(
         $1::uuid, $2::text, $3::bigint, $4::text, $5::uuid, $6::bigint
       )`,
      [
        author.userId,
        providerNamespace,
        author.upstreamUserId,
        `secret://integration-only/mergin/${author.username}`,
        userId,
        ledger.accountCreateOperations.get(author.userId),
      ],
    );
    await pool.query(
      `SELECT rockdev.apply_mergin_project_membership(
         $1::text, $2::uuid, $3::bigint, 'writer'::text, $4::uuid, $5::bigint
       )`,
      [
        projectId,
        author.userId,
        author.upstreamUserId,
        userId,
        ledger.membershipGrantOperations.get(`${projectId}:${author.userId}`),
      ],
    );
  }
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
      DELETE FROM iam.role_grants
      WHERE principal_id = $1 AND source = 'mergin-registration-integration'
    `,
    [userId],
  );

  return {
    projectId,
    userId,
    username,
    secondaryAuthor,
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

interface AttachmentResolutionFixture {
  importId: string;
  leaseToken: string;
  blobId: string;
  cleanupRequestId: string;
  siteId: string;
  boulderId: string;
  photoSubmissionId: string;
}

async function prepareAttachmentResolutionFixture(
  project: TestProject,
  relativePath: string,
  digest: string,
): Promise<AttachmentResolutionFixture> {
  const areaFeatureId = randomUUID();
  const siteFeatureId = randomUUID();
  const boulderFeatureId = randomUUID();
  const photoFeatureId = randomUUID();
  const observedAt = "2026-08-19T10:00:00.000Z";
  project.transport.finalVersion = version(project, {
    projectVersion: 1,
    changes: [
      {
        operation: "UPSERT",
        entityKind: "AREA",
        featureId: areaFeatureId,
        payload: { name: "Attachment lock area", observedAt },
      },
      {
        operation: "UPSERT",
        entityKind: "SITE",
        featureId: siteFeatureId,
        payload: {
          areaFeatureId,
          name: "Attachment lock site",
          location: { type: "Point", coordinates: [-9.14, 38.72] },
          state: "POTENTIAL_UNVISITED",
          observedAt,
        },
      },
      {
        operation: "UPSERT",
        entityKind: "BOULDER",
        featureId: boulderFeatureId,
        payload: { siteFeatureId, name: "Attachment lock boulder", observedAt },
      },
      {
        operation: "UPSERT",
        entityKind: "PHOTO_SUBMISSION",
        featureId: photoFeatureId,
        payload: { boulderFeatureId, relativePath, capturedAt: observedAt },
      },
    ],
  });
  await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
    status: "APPLIED",
    appliedCount: 4,
  });
  const attachment = await pool.query<{
    import_id: string;
    photo_submission_id: string;
    boulder_id: string;
    site_id: string;
  }>(
    `
      SELECT request.id AS import_id,
             request.photo_submission_id,
             request.source_boulder_id AS boulder_id,
             boulder.site_id
      FROM rockdev.mergin_attachment_imports AS request
      JOIN rockdev.boulders AS boulder ON boulder.id = request.source_boulder_id
      WHERE request.local_project_id = $1
        AND request.source_feature_id = $2::uuid
    `,
    [project.projectId, photoFeatureId],
  );
  const row = attachment.rows[0];
  if (!row) throw new Error("attachment resolution fixture was not enqueued");
  const leaseToken = randomUUID();
  await pool.query(
    `
      UPDATE rockdev.mergin_attachment_imports
      SET state = 'CLAIMED', active_lease_token = $2::uuid,
          active_worker_instance_id = 'attachment.lock-order',
          lease_expires_at = clock_timestamp() + interval '10 minutes',
          claim_attempts = 1
      WHERE id = $1::uuid
    `,
    [row.import_id, leaseToken],
  );
  const gatewayRequest = {
    schemaVersion: 1,
    authority: "MERGIN_IMPORT",
    requestId: row.import_id,
    sourceBinding: {
      schemaVersion: 1,
      kind: "MERGIN_ATTACHMENT",
      providerNamespace: project.providerNamespace,
      upstreamProjectId: project.upstreamProjectId,
      projectPath: project.projectPath,
      projectVersion: 1,
      versionManifestSha256: "a".repeat(64),
      relativePath,
      manifestFileChangeKind: "UPDATED",
      previousManifestFileSha1: "5".repeat(40),
      manifestFileSha1: "6".repeat(40),
      manifestFileByteSize: 95,
    },
    expectedSha256: digest,
    expectedByteSize: 95,
  };
  await pool.query(
    `SELECT rockdev.stage_mergin_attachment_import(
       $1::uuid, $2::uuid, $3::jsonb, $4::jsonb
     )`,
    [
      row.import_id,
      leaseToken,
      JSON.stringify({
        schemaVersion: 1,
        versionCreatedAt: "2026-08-19T09:59:00.000Z",
        manifestFileChangeKind: "UPDATED",
        previousManifestFileSha1: "5".repeat(40),
        manifestFileSha1: "6".repeat(40),
        manifestFileByteSize: 95,
        observedSha256: digest,
        observedByteSize: 95,
        mimeType: "image/png",
        width: 2,
        height: 2,
        canonicalPixelSha256: "8".repeat(64),
        pixelDecoderSha256: "9".repeat(64),
      }),
      JSON.stringify(gatewayRequest),
    ],
  );
  const sourceReceiptBody = {
    schemaVersion: 1,
    authority: "MERGIN_IMPORT",
    requestId: row.import_id,
    requestSha256: createHash("sha256")
      .update(canonicalJson(gatewayRequest))
      .digest("hex"),
    sourceBindingSha256: createHash("sha256")
      .update(canonicalJson(gatewayRequest.sourceBinding))
      .digest("hex"),
    object: {
      schemaVersion: 1,
      objectKey: `sha256/${digest.slice(0, 2)}/${digest}`,
      sha256: digest,
      byteSize: 95,
      mimeType: "image/png",
      width: 2,
      height: 2,
      canonicalPixelSha256: "8".repeat(64),
      pixelDecoderSha256: "9".repeat(64),
      verifiedAt: "2026-08-19T10:00:01.000Z",
    },
  };
  const sourceReceipt = {
    ...sourceReceiptBody,
    receiptSha256: createHash("sha256")
      .update(canonicalJson(sourceReceiptBody))
      .digest("hex"),
  };
  await pool.query(
    `SELECT rockdev.bind_mergin_attachment_source_receipt(
       $1::uuid, $2::uuid, $3::jsonb
     )`,
    [row.import_id, leaseToken, JSON.stringify(sourceReceipt)],
  );
  const intentResult = await pool.query<{ intent: unknown }>(
    `SELECT rockdev.begin_mergin_attachment_promotion($1::uuid, $2::uuid) AS intent`,
    [row.import_id, leaseToken],
  );
  const intent = intentResult.rows[0]?.intent;
  if (!intent) throw new Error("attachment resolution fixture lacked promotion intent");
  const protectedReceiptBody = {
    schemaVersion: 1,
    authority: "MERGIN_PROTECTED_PROMOTION",
    outcome: "PROMOTED",
    requestId: row.import_id,
    promotionIntentSha256: createHash("sha256")
      .update(canonicalJson(intent))
      .digest("hex"),
    sourceRequestSha256: sourceReceipt.requestSha256,
    sourceBindingSha256: sourceReceipt.sourceBindingSha256,
    sourceReceiptSha256: sourceReceipt.receiptSha256,
    object: {
      ...sourceReceipt.object,
      pixelDecoderSha256: "a".repeat(64),
      verifiedAt: "2026-08-19T09:58:00.000Z",
    },
  };
  const protectedReceipt = {
    ...protectedReceiptBody,
    receiptSha256: createHash("sha256")
      .update(canonicalJson(protectedReceiptBody))
      .digest("hex"),
  };
  await pool.query(
    `SELECT rockdev.bind_mergin_attachment_protected_receipt(
       $1::uuid, $2::uuid, $3::jsonb
     )`,
    [row.import_id, leaseToken, JSON.stringify(protectedReceipt)],
  );
  const blobId = randomUUID();
  await pool.query(
    `
      INSERT INTO rockdev.media_blobs (
        id, object_key, sha256, byte_size, mime_type, width, height, verified_at
      ) VALUES ($1::uuid, $2, $3, 95, 'image/png', 2, 2, $4::timestamptz)
    `,
    [blobId, protectedReceipt.object.objectKey, digest, protectedReceipt.object.verifiedAt],
  );
  const bindingResult = await pool.query<{ binding: string }>(
    `
      SELECT rockdev.compute_media_cleanup_target_binding_sha256(
        'PROTECTED_OBJECT', $1::uuid, $2, $3, 95, 'image/png', 2, 2,
        $4::timestamptz, NULL, NULL, NULL, NULL
      ) AS binding
    `,
    [blobId, protectedReceipt.object.objectKey, digest, protectedReceipt.object.verifiedAt],
  );
  const cleanupRequestId = randomUUID();
  await pool.query(
    `
      INSERT INTO rockdev.media_cleanup_requests (
        id, target_kind, blob_id, storage_key, expected_sha256,
        expected_byte_size, expected_mime_type, expected_width, expected_height,
        expected_verified_at, target_binding_sha256, requested_by,
        request_reason, minimum_retention
      ) VALUES (
        $1::uuid, 'PROTECTED_OBJECT', $2::uuid, $3, $4, 95,
        'image/png', 2, 2, $5::timestamptz, $6, $7::uuid,
        'attachment lock-order regression', interval '30 days'
      )
    `,
    [
      cleanupRequestId,
      blobId,
      protectedReceipt.object.objectKey,
      digest,
      protectedReceipt.object.verifiedAt,
      bindingResult.rows[0]!.binding,
      project.userId,
    ],
  );
  return {
    importId: row.import_id,
    leaseToken,
    blobId,
    cleanupRequestId,
    siteId: row.site_id,
    boulderId: row.boulder_id,
    photoSubmissionId: row.photo_submission_id,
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

    const applied = await pool.query<{
      accepted: string;
      noncanonical_payload_hashes: string;
      protected: string;
    }>(
      `
        SELECT
          (SELECT count(*)::text FROM rockdev.accepted_events AS event
           JOIN rockdev.intake_batches AS batch ON batch.id = event.intake_batch_id
           WHERE batch.project_id = $1) AS accepted,
          (SELECT count(*)::text FROM rockdev.accepted_events AS event
           JOIN rockdev.intake_batches AS batch ON batch.id = event.intake_batch_id
           WHERE batch.project_id = $1
             AND event.payload_sha256
                 <> catalog.canonical_json_sha256(event.payload))
            AS noncanonical_payload_hashes,
          (SELECT count(*)::text FROM rockdev.protected_photos AS photo
           JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
           WHERE submission.source_project_id = $1) AS protected
      `,
      [project.projectId],
    );
    expect(applied.rows[0]).toEqual({
      accepted: "4",
      noncanonical_payload_hashes: "0",
      protected: "0",
    });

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

  it("keeps attachment resolution behind the project lock before source-row locks", async () => {
    const project = await createTestProject();
    const fixture = await prepareAttachmentResolutionFixture(
      project,
      "photos/attachment-project-lock.png",
      createHash("sha256").update(randomUUID()).digest("hex"),
    );
    const locker = await pool.connect();
    const resolver = await pool.connect();
    let lockerCommitted = false;
    let resolverCommitted = false;
    try {
      await locker.query("BEGIN");
      await resolver.query("BEGIN");
      await resolver.query("SET LOCAL lock_timeout = '3s'");
      const lockerPid = (await locker.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      )).rows[0]!.pid;
      const resolverPid = (await resolver.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      )).rows[0]!.pid;
      await locker.query(
        "SELECT id FROM rockdev.mergin_projects WHERE id = $1 FOR UPDATE",
        [project.projectId],
      );
      const resolving = resolver.query<{ resolved: boolean }>(
        `SELECT rockdev.resolve_mergin_attachment_import(
           $1::uuid, $2::uuid
         ) AS resolved`,
        [fixture.importId, fixture.leaseToken],
      ).then(
        (result) => ({ status: "fulfilled" as const, result }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );

      let blockedOnProject = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const blocked = await pool.query<{ blocked: boolean }>(
          "SELECT $1::integer = ANY(pg_blocking_pids($2::integer)) AS blocked",
          [lockerPid, resolverPid],
        );
        if (blocked.rows[0]?.blocked) {
          blockedOnProject = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blockedOnProject).toBe(true);

      // If resolve had taken import/source locks before the project lock, one
      // of these NOWAIT acquisitions would fail and expose the cross-boundary
      // lock inversion with reconciliation.
      await locker.query(
        `
          SELECT site.id
          FROM rockdev.boulders AS boulder
          JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
          WHERE boulder.id = $1::uuid
          FOR UPDATE OF site NOWAIT
        `,
        [fixture.boulderId],
      );
      await locker.query(
        "SELECT id FROM rockdev.boulders WHERE id = $1::uuid FOR UPDATE NOWAIT",
        [fixture.boulderId],
      );
      await locker.query(
        `SELECT id FROM rockdev.photo_submissions
         WHERE id = $1::uuid FOR UPDATE NOWAIT`,
        [fixture.photoSubmissionId],
      );
      await locker.query("COMMIT");
      lockerCommitted = true;

      const outcome = await resolving;
      if (outcome.status === "rejected") throw outcome.error;
      expect(outcome.result.rows[0]?.resolved).toBe(true);
      await resolver.query("COMMIT");
      resolverCommitted = true;
      const completed = await pool.query<{ state: string; photos: string }>(
        `
          SELECT request.state::text,
                 (SELECT count(*)::text FROM rockdev.protected_photos AS photo
                  WHERE photo.id = request.id) AS photos
          FROM rockdev.mergin_attachment_imports AS request
          WHERE request.id = $1::uuid
        `,
        [fixture.importId],
      );
      expect(completed.rows[0]).toEqual({ state: "COMPLETED", photos: "1" });
    } finally {
      if (!lockerCommitted) await locker.query("ROLLBACK").catch(() => undefined);
      if (!resolverCommitted) await resolver.query("ROLLBACK").catch(() => undefined);
      locker.release();
      resolver.release();
    }
  });

  it("preserves the first photo author and quarantines cross-author ownership changes", async () => {
    const project = await createTestProject({ includeSecondaryAuthor: true });
    const secondaryAuthor = project.secondaryAuthor;
    if (!secondaryAuthor) throw new Error("secondary Mergin author fixture was not created");
    const areaFeatureId = randomUUID();
    const siteFeatureId = randomUUID();
    const boulderFeatureId = randomUUID();
    const photoFeatureId = randomUUID();

    project.transport.finalVersion = version(project, {
      projectVersion: 1,
      changes: [
        {
          operation: "UPSERT",
          entityKind: "AREA",
          featureId: areaFeatureId,
          payload: {
            name: "First-author area",
            observedAt: "2026-08-16T12:00:00+00:00",
          },
        },
        {
          operation: "UPSERT",
          entityKind: "SITE",
          featureId: siteFeatureId,
          payload: {
            areaFeatureId,
            name: "First-author site",
            location: { type: "Point", coordinates: [-9.14, 38.72] },
            state: "POTENTIAL_UNVISITED",
            observedAt: "2026-08-16T12:00:00+00:00",
          },
        },
        {
          operation: "UPSERT",
          entityKind: "BOULDER",
          featureId: boulderFeatureId,
          payload: {
            siteFeatureId,
            name: "First-author boulder",
            observedAt: "2026-08-16T12:00:00+00:00",
          },
        },
        {
          operation: "UPSERT",
          entityKind: "PHOTO_SUBMISSION",
          featureId: photoFeatureId,
          payload: {
            boulderFeatureId,
            relativePath: "photos/first-author.jpg",
            capturedAt: "2026-08-16T12:00:00+00:00",
          },
        },
      ],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
      appliedCount: 4,
      quarantinedCount: 0,
    });

    const firstImport = await pool.query<{
      id: string;
      uploader_user_id: string;
      source_is_current: boolean;
    }>(
      `
        SELECT request.id, request.uploader_user_id,
               rockdev.mergin_attachment_import_source_is_current(request.id)
                 AS source_is_current
        FROM rockdev.mergin_attachment_imports AS request
        JOIN rockdev.photo_submissions AS submission
          ON submission.id = request.photo_submission_id
        WHERE submission.source_project_id = $1
          AND submission.source_feature_id = $2
      `,
      [project.projectId, photoFeatureId],
    );
    expect(firstImport.rows).toEqual([{
      id: expect.any(String),
      uploader_user_id: project.userId,
      source_is_current: true,
    }]);

    project.transport.finalVersion = version(project, {
      projectVersion: 2,
      author: secondaryAuthor.username,
      manifest: "b".repeat(64),
      changes: [{
        operation: "UPSERT",
        entityKind: "PHOTO_SUBMISSION",
        featureId: photoFeatureId,
        payload: {
          boulderFeatureId,
          relativePath: "photos/cross-author.jpg",
          capturedAt: "2026-08-16T13:00:00+00:00",
        },
      }],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED_WITH_QUARANTINE",
      appliedCount: 0,
      quarantinedCount: 1,
    });

    const rejectedTransfer = await pool.query<{
      uploader_user_id: string;
      source_version: string;
      relative_path: string;
      accepted_count: string;
      import_count: string;
      original_source_is_current: boolean;
      actor_user_id: string;
      mergin_author: string;
      reason_code: string;
      attempted_relative_path: string;
    }>(
      `
        SELECT submission.uploader_user_id, submission.source_version::text,
               submission.relative_path,
               (SELECT count(*)::text FROM rockdev.accepted_events AS event
                WHERE event.entity_type = 'photo_submission'
                  AND event.entity_id = submission.id) AS accepted_count,
               (SELECT count(*)::text FROM rockdev.mergin_attachment_imports AS request
                WHERE request.photo_submission_id = submission.id) AS import_count,
               rockdev.mergin_attachment_import_source_is_current($3::uuid)
                 AS original_source_is_current,
               batch.actor_user_id::text, batch.mergin_author,
               quarantine.reason_code,
               quarantine.payload #>> '{payload,relativePath}' AS attempted_relative_path
        FROM rockdev.photo_submissions AS submission
        JOIN rockdev.intake_batches AS batch
          ON batch.project_id = submission.source_project_id
         AND batch.project_version = 2
        JOIN rockdev.quarantined_changes AS quarantine
          ON quarantine.intake_batch_id = batch.id
         AND quarantine.entity_kind = 'PHOTO_SUBMISSION'
         AND quarantine.feature_id = submission.source_feature_id
        WHERE submission.source_project_id = $1
          AND submission.source_feature_id = $2
      `,
      [project.projectId, photoFeatureId, firstImport.rows[0]!.id],
    );
    expect(rejectedTransfer.rows[0]).toEqual({
      uploader_user_id: project.userId,
      source_version: "1",
      relative_path: "photos/first-author.jpg",
      accepted_count: "1",
      import_count: "1",
      original_source_is_current: true,
      actor_user_id: secondaryAuthor.userId,
      mergin_author: secondaryAuthor.username,
      reason_code: "photo_uploader_mismatch",
      attempted_relative_path: "photos/cross-author.jpg",
    });

    project.transport.finalVersion = version(project, {
      projectVersion: 3,
      manifest: "c".repeat(64),
      changes: [{
        operation: "UPSERT",
        entityKind: "PHOTO_SUBMISSION",
        featureId: photoFeatureId,
        payload: {
          boulderFeatureId,
          relativePath: "photos/first-author-updated.jpg",
          capturedAt: "2026-08-16T14:00:00+00:00",
        },
      }],
    });
    await expect(project.service.reconcileNext(project.projectId)).resolves.toMatchObject({
      status: "APPLIED",
      appliedCount: 1,
      quarantinedCount: 0,
    });

    const ownerUpdates = await pool.query<{
      uploader_user_id: string;
      source_version: string;
      relative_path: string;
      project_version: string;
      source_is_current: boolean;
    }>(
      `
        SELECT submission.uploader_user_id, submission.source_version::text,
               submission.relative_path, request.project_version::text,
               rockdev.mergin_attachment_import_source_is_current(request.id)
                 AS source_is_current
        FROM rockdev.photo_submissions AS submission
        JOIN rockdev.mergin_attachment_imports AS request
          ON request.photo_submission_id = submission.id
        WHERE submission.source_project_id = $1
          AND submission.source_feature_id = $2
        ORDER BY request.project_version
      `,
      [project.projectId, photoFeatureId],
    );
    expect(ownerUpdates.rows).toEqual([
      {
        uploader_user_id: project.userId,
        source_version: "3",
        relative_path: "photos/first-author-updated.jpg",
        project_version: "1",
        source_is_current: false,
      },
      {
        uploader_user_id: project.userId,
        source_version: "3",
        relative_path: "photos/first-author-updated.jpg",
        project_version: "3",
        source_is_current: true,
      },
    ]);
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
