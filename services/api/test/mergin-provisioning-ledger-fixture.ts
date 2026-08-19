import type pg from "pg";

type Queryable = Pick<pg.Pool, "connect" | "query">;

export interface ActiveMerginFixtureAccount {
  userId: string;
  upstreamUserId: number;
  credentialSecretRef: string;
}

export interface ActiveMerginFixtureMembership {
  userId: string;
  upstreamUserId: number;
  role: "writer" | "editor" | "reader";
}

export interface ActiveMerginFixtureProject {
  projectId: string;
  upstreamProjectId: string;
  projectPath: string;
  fieldSchemaVersion: string;
  creatorUpstreamUserId: number;
  memberships?: ActiveMerginFixtureMembership[];
}

export interface ActiveMerginLedgerFixture {
  runId: number;
  accountCreateOperations: ReadonlyMap<string, number>;
  projectCreateOperations: ReadonlyMap<string, number>;
  membershipGrantOperations: ReadonlyMap<string, number>;
}

function usernameFor(userId: string): string {
  return `tm-${userId.replaceAll("-", "").toLowerCase()}`;
}

function oneRowId(rows: { id: string }[], label: string): number {
  if (rows.length !== 1) throw new Error(`expected one ${label} row`);
  const id = Number(rows[0]?.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`invalid ${label} id`);
  return id;
}

export async function prepareActiveMerginLedgerFixture(
  pool: Queryable,
  input: {
    providerNamespace: string;
    workspaceName: string;
    actorUserId: string;
    accounts?: ActiveMerginFixtureAccount[];
    projects: ActiveMerginFixtureProject[];
  },
): Promise<ActiveMerginLedgerFixture> {
  const accounts = input.accounts ?? [];
  const operations = [
    ...accounts.map((account) => ({
      key: `account:create:${account.userId}`,
      type: "ACCOUNT_CREATE",
      intent: {
        schemaVersion: 1,
        providerNamespace: input.providerNamespace,
        topomareUserId: account.userId,
        merginUsername: usernameFor(account.userId),
        email: `${usernameFor(account.userId)}@example.com`,
        credentialSecretRef: account.credentialSecretRef,
        desiredState: "active",
        compensationReason: "integration fixture provisioning interrupted",
      },
      evidence: {
        upstreamUserId: account.upstreamUserId,
        merginUsername: usernameFor(account.userId),
        email: `${usernameFor(account.userId)}@example.com`,
        active: true,
        isAdmin: false,
      },
    })),
    ...input.projects.map((project) => ({
      key: `project:create:${project.projectId}`,
      type: "PROJECT_CREATE",
      intent: {
        schemaVersion: 1,
        providerNamespace: input.providerNamespace,
        localProjectId: project.projectId,
        projectPath: project.projectPath,
        fieldSchemaVersion: project.fieldSchemaVersion,
        creatorUpstreamUserId: project.creatorUpstreamUserId,
        desiredState: "active",
        compensationReason: "integration fixture provisioning interrupted",
      },
      evidence: {
        upstreamProjectId: project.upstreamProjectId,
        projectPath: project.projectPath,
        creatorUpstreamUserId: project.creatorUpstreamUserId,
        public: false,
        version: "v0",
        fileCount: 0,
        filesSha256: "0".repeat(64),
      },
    })),
    ...input.projects.flatMap((project) =>
      (project.memberships ?? []).map((membership) => ({
        key: `membership:grant:${project.projectId}:${membership.userId}`,
        type: "MEMBERSHIP_GRANT",
        intent: {
          schemaVersion: 1,
          providerNamespace: input.providerNamespace,
          localProjectId: project.projectId,
          topomareUserId: membership.userId,
          merginUsername: usernameFor(membership.userId),
          role: membership.role,
          compensationReason: "integration fixture provisioning interrupted",
          retireAccountOnCompensation: true,
        },
        evidence: {
          upstreamProjectId: project.upstreamProjectId,
          upstreamUserId: membership.upstreamUserId,
          merginUsername: usernameFor(membership.userId),
          role: membership.role,
          present: true,
        },
      })),
    ),
  ];
  const manifest = {
    schemaVersion: 1,
    providerNamespace: input.providerNamespace,
    merginOrigin: "https://mergin-test.example.com",
    workspaceName: input.workspaceName,
    accounts: accounts.map((account) => ({
      topomareUserId: account.userId,
      credentialSecretRef: account.credentialSecretRef,
      state: "active",
      disableReason: null,
    })),
    projects: input.projects.map((project) => {
      const [workspaceName, projectName, ...extraSegments] = project.projectPath.split("/");
      if (workspaceName !== input.workspaceName || !projectName || extraSegments.length > 0) {
        throw new Error("integration fixture project path is outside its workspace");
      }
      return {
        localProjectId: project.projectId,
        projectName,
        fieldSchemaVersion: project.fieldSchemaVersion,
        state: "active",
        disableReason: null,
        memberships: (project.memberships ?? []).map((membership) => ({
          topomareUserId: membership.userId,
          role: membership.role,
          state: "active",
          revokeReason: null,
        })),
      };
    }),
  };

  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    const run = await client.query<{ id: string }>(
      `SELECT rockdev.begin_mergin_provisioning_run(
         $1::text, $2::jsonb, $3::text, $4::text, $5::integer, false, $6::uuid
       )::text AS id`,
      [
        input.providerNamespace,
        JSON.stringify(manifest),
        input.workspaceName,
        manifest.merginOrigin,
        operations.length,
        input.actorUserId,
      ],
    );
    const runId = oneRowId(run.rows, "Mergin provisioning run");
    const operationIds = new Map<string, number>();
    for (const operation of operations) {
      const result = await client.query<{ id: string }>(
        `SELECT rockdev.plan_mergin_provisioning_operation(
           $1::bigint, $2::text, $3::text, $4::jsonb, $5::uuid
         )::text AS id`,
        [
          runId,
          operation.key,
          operation.type,
          JSON.stringify(operation.intent),
          input.actorUserId,
        ],
      );
      operationIds.set(operation.key, oneRowId(result.rows, "Mergin provisioning operation"));
    }
    await client.query("SELECT rockdev.seal_mergin_provisioning_run($1::bigint, $2::uuid)", [
      runId,
      input.actorUserId,
    ]);
    for (const operation of operations) {
      await client.query(
        `SELECT rockdev.verify_mergin_provisioning_operation(
           $1::bigint, 'APPLIED'::text, $2::jsonb, $3::uuid
         )`,
        [
          operationIds.get(operation.key),
          JSON.stringify(operation.evidence),
          input.actorUserId,
        ],
      );
    }
    await client.query("SELECT rockdev.verify_mergin_provisioning_run($1::bigint, $2::uuid)", [
      runId,
      input.actorUserId,
    ]);
    await client.query("COMMIT");
    return {
      runId,
      accountCreateOperations: new Map(
        accounts.map((account) => [
          account.userId,
          operationIds.get(`account:create:${account.userId}`)!,
        ]),
      ),
      projectCreateOperations: new Map(
        input.projects.map((project) => [
          project.projectId,
          operationIds.get(`project:create:${project.projectId}`)!,
        ]),
      ),
      membershipGrantOperations: new Map(
        input.projects.flatMap((project) =>
          (project.memberships ?? []).map((membership) => [
            `${project.projectId}:${membership.userId}`,
            operationIds.get(`membership:grant:${project.projectId}:${membership.userId}`)!,
          ] as const),
        ),
      ),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function finalizeMerginLedgerFixture(
  pool: Queryable,
  runId: number,
  actorUserId: string,
): Promise<void> {
  await pool.query("SELECT rockdev.finalize_mergin_provisioning_run($1::bigint, $2::uuid)", [
    runId,
    actorUserId,
  ]);
}

export async function compensateAbsentMerginOperation(
  pool: Queryable,
  operationId: number,
  actorUserId: string,
): Promise<void> {
  await pool.query(
    `SELECT rockdev.verify_mergin_provisioning_operation(
       $1::bigint, 'COMPENSATED'::text, '{"present":false}'::jsonb, $2::uuid
     )`,
    [operationId, actorUserId],
  );
  await pool.query(
    "SELECT rockdev.finalize_compensated_mergin_provisioning_operation($1::bigint, $2::uuid)",
    [operationId, actorUserId],
  );
}

export async function prepareMerginAccessRetirementLedgerFixture(
  pool: Queryable,
  input: {
    providerNamespace: string;
    workspaceName: string;
    actorUserId: string;
    userId: string;
    upstreamUserId: number;
    credentialSecretRef: string;
    accountReason: string;
    projectId: string;
    projectName: string;
    fieldSchemaVersion: string;
    membershipRole: "writer" | "editor" | "reader";
    membershipReason: string;
    upstreamProjectId: string;
  },
): Promise<{
  runId: number;
  accountDisableOperationId: number;
  membershipRevokeOperationId: number;
}> {
  const manifest = {
    schemaVersion: 1,
    providerNamespace: input.providerNamespace,
    merginOrigin: "https://mergin-test.example.com",
    workspaceName: input.workspaceName,
    accounts: [{
      topomareUserId: input.userId,
      credentialSecretRef: input.credentialSecretRef,
      state: "disabled",
      disableReason: input.accountReason,
    }],
    projects: [{
      localProjectId: input.projectId,
      projectName: input.projectName,
      fieldSchemaVersion: input.fieldSchemaVersion,
      state: "active",
      disableReason: null,
      memberships: [{
        topomareUserId: input.userId,
        role: input.membershipRole,
        state: "revoked",
        revokeReason: input.membershipReason,
      }],
    }],
  };
  const username = usernameFor(input.userId);
  const operations = [
    {
      key: `membership:revoke:${input.projectId}:${input.userId}`,
      type: "MEMBERSHIP_REVOKE",
      intent: {
        schemaVersion: 1,
        providerNamespace: input.providerNamespace,
        localProjectId: input.projectId,
        topomareUserId: input.userId,
        merginUsername: username,
        role: input.membershipRole,
        reason: input.membershipReason,
      },
      evidence: {
        upstreamProjectId: input.upstreamProjectId,
        upstreamUserId: input.upstreamUserId,
        merginUsername: username,
        role: input.membershipRole,
        present: false,
      },
    },
    {
      key: `account:disable:${input.userId}`,
      type: "ACCOUNT_DISABLE",
      intent: {
        schemaVersion: 1,
        providerNamespace: input.providerNamespace,
        topomareUserId: input.userId,
        merginUsername: username,
        reason: input.accountReason,
      },
      evidence: {
        upstreamUserId: input.upstreamUserId,
        merginUsername: username,
        email: `${username}@example.com`,
        active: false,
        isAdmin: false,
      },
    },
  ];
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    const run = await client.query<{ id: string }>(
      `SELECT rockdev.begin_mergin_provisioning_run(
         $1::text, $2::jsonb, $3::text, $4::text, 2, false, $5::uuid
       )::text AS id`,
      [
        input.providerNamespace,
        JSON.stringify(manifest),
        input.workspaceName,
        manifest.merginOrigin,
        input.actorUserId,
      ],
    );
    const runId = oneRowId(run.rows, "Mergin access retirement run");
    const operationIds = new Map<string, number>();
    for (const operation of operations) {
      const result = await client.query<{ id: string }>(
        `SELECT rockdev.plan_mergin_provisioning_operation(
           $1::bigint, $2::text, $3::text, $4::jsonb, $5::uuid
         )::text AS id`,
        [runId, operation.key, operation.type, JSON.stringify(operation.intent), input.actorUserId],
      );
      operationIds.set(operation.key, oneRowId(result.rows, "Mergin retirement operation"));
    }
    await client.query("SELECT rockdev.seal_mergin_provisioning_run($1::bigint, $2::uuid)", [
      runId,
      input.actorUserId,
    ]);
    for (const operation of operations) {
      await client.query(
        `SELECT rockdev.verify_mergin_provisioning_operation(
           $1::bigint, 'APPLIED'::text, $2::jsonb, $3::uuid
         )`,
        [operationIds.get(operation.key), JSON.stringify(operation.evidence), input.actorUserId],
      );
    }
    await client.query("SELECT rockdev.verify_mergin_provisioning_run($1::bigint, $2::uuid)", [
      runId,
      input.actorUserId,
    ]);
    await client.query("COMMIT");
    return {
      runId,
      membershipRevokeOperationId: operationIds.get(operations[0]!.key)!,
      accountDisableOperationId: operationIds.get(operations[1]!.key)!,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
