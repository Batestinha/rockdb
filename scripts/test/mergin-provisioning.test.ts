import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import type { DatabasePool } from "../../services/api/src/database.js";
import {
  MerginCe2025_7_3AuditDatabaseInventory,
  MerginCe2025_7_3ProvisioningTransport,
  MerginProvisioningManifestSchema,
  MerginProvisioningService,
  merginEmailForUser,
  merginProvisioningManifestSha256,
  merginUsernameForUser,
  readMode0600Json,
  type MerginAdminUser,
  type MerginCeAuditInventory,
  type MerginProject,
  type MerginProjectMember,
  type MerginProvisioningManifest,
  type MerginProvisioningTransport,
} from "../lib/mergin-provisioning.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ADMIN_TOKEN = "operator-token";
const ACCOUNT_TOKEN = "account-token";
const OPERATOR_ID = 7;
const ACCOUNT_ID = 17;
const TOPOMARE_OPERATOR_ID = "91000000-0000-4000-8000-000000000001";
const TOPOMARE_ACCOUNT_ID = "91000000-0000-4000-8000-000000000002";
const HISTORICAL_OPERATOR_ID = "91000000-0000-4000-8000-000000000009";
const PROJECT_ID = "92000000-0000-4000-8000-000000000001";
const accountUsername = merginUsernameForUser(TOPOMARE_ACCOUNT_ID);
const accountEmail = merginEmailForUser(TOPOMARE_ACCOUNT_ID);
const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function noContent(status: number): Response {
  return new Response(null, { status });
}

function globalLockClient(): {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
} {
  return {
    query: vi.fn(async (sqlInput: string) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [{ released: true }] };
      throw new Error(`unexpected global lock query: ${sql}`);
    }),
    release: vi.fn(),
  };
}

function login(id: number, username: string, email: string, token: string): unknown {
  return {
    id,
    username,
    email,
    session: { token, expire: "2035-01-01T00:00:00Z" },
  };
}

function adminUser(active = true): MerginAdminUser {
  return {
    id: ACCOUNT_ID,
    username: accountUsername,
    email: accountEmail,
    active,
    is_admin: false,
  };
}

function operatorAdminUser(): unknown {
  return {
    id: OPERATOR_ID,
    username: "operator",
    email: "operator@example.invalid",
    active: true,
    is_admin: true,
  };
}

function project(): MerginProject {
  return {
    id: PROJECT_ID,
    name: "rockdev",
    namespace: "field",
    version: "v0",
    creator: OPERATOR_ID,
    files: [],
    access: { public: false },
  };
}

function owner(): MerginProjectMember {
  return {
    id: OPERATOR_ID,
    username: "operator",
    email: "operator@example.invalid",
    workspace_role: "owner",
    project_role: null,
    role: "owner",
  };
}

function directOwner(): MerginProjectMember {
  return {
    ...owner(),
    project_role: "owner",
  };
}

function member(): MerginProjectMember {
  return {
    id: ACCOUNT_ID,
    username: accountUsername,
    email: accountEmail,
    workspace_role: "guest",
    project_role: "writer",
    role: "writer",
  };
}

function auditInventoryForTransport(
  transport: MerginProvisioningTransport,
): MerginCeAuditInventory {
  return {
    readSnapshot: vi.fn(async () => {
      const [accounts, projects] = await Promise.all([
        transport.listManagedAccounts(),
        transport.listWorkspaceProjects("field"),
      ]);
      const directAcls = (
        await Promise.all(projects.map(async (projectRow) =>
          (await transport.listProjectMembers(projectRow.id) ?? [])
            .filter((projectMember) => projectMember.project_role !== null)
            .map((projectMember) => ({
              upstream_project_id: projectRow.id,
              upstream_user_id: projectMember.id,
              username: projectMember.username,
              email: projectMember.email,
              user_active: projectMember.id === OPERATOR_ID
                ? true
                : (accounts.find((account) => account.id === projectMember.id)?.active ?? true),
              user_is_admin: projectMember.id === OPERATOR_ID,
              direct_project_role: projectMember.project_role!,
            })),
        ))
      ).flat();
      const managedAccounts = accounts.map((account) => ({
        upstream_user_id: account.id,
        username: account.username,
        email: account.email,
        active: account.active,
        is_admin: account.is_admin,
      }));
      const operatorAccount = {
        upstream_user_id: OPERATOR_ID,
        username: "operator",
        email: "operator@example.invalid",
        active: true,
        is_admin: true,
      };
      return {
        allAccounts: [operatorAccount, ...managedAccounts],
        managedAccounts,
        activeAdmins: [operatorAccount],
        projects: projects.map((projectRow) => ({
          upstream_project_id: projectRow.id,
          name: projectRow.name,
          workspace_id: 1 as const,
          creator_id: projectRow.creator,
          creator_username: "operator",
          latest_version: Number(projectRow.version.slice(1)),
          public: projectRow.access.public,
          removed: false,
          storage_present: true,
        })),
        directAcls,
      };
    }),
  };
}

type FailureStage =
  | "account-create"
  | "project-create"
  | "membership-grant"
  | "membership-grant-existing-account";

function failureRecoveryManifest(operatorTopomareUserId: string): MerginProvisioningManifest {
  return MerginProvisioningManifestSchema.parse({
    schemaVersion: 1,
    providerNamespace: "mergin-ledger-failure-test",
    merginOrigin: "https://mergin-ledger.example.com",
    databaseCredentialFile: "/run/secrets/database.json",
    ceAuditDatabaseCredentialFile: "/run/secrets/ce-audit-database.json",
    operatorCredentialFile: "/run/secrets/operator.json",
    operatorTopomareUserId,
    workspaceName: "field",
    accounts: [{
      topomareUserId: TOPOMARE_ACCOUNT_ID,
      credentialFile: "/run/secrets/account.json",
      credentialSecretRef: "secret://tests/mergin/ledger-account",
      state: "active",
      disableReason: null,
    }],
    projects: [{
      localProjectId: "rockdev-field",
      projectName: "rockdev",
      fieldSchemaVersion: "rockdev-field-v1",
      state: "active",
      disableReason: null,
      memberships: [{
        topomareUserId: TOPOMARE_ACCOUNT_ID,
        role: "writer",
        state: "active",
        revokeReason: null,
      }],
    }],
  });
}

function failureRecoveryHarness(stage: FailureStage): {
  pool: DatabasePool;
  transport: MerginProvisioningTransport;
  state: {
    accessAllowed: boolean;
    account: MerginAdminUser | null;
    project: MerginProject | null;
    memberPresent: boolean;
    run: null | {
      id: number;
      manifest: Record<string, unknown>;
      manifestSha256: string;
      operationCount: number;
      retirementOnly: boolean;
      status: "SEALED" | "CE_VERIFIED" | "DB_FINALIZED";
    };
    operations: Map<string, {
      id: number;
      key: string;
      type: string;
      intent: Record<string, unknown>;
      status: "PLANNED" | "CE_VERIFIED" | "DB_FINALIZED";
      outcome: "APPLIED" | "COMPENSATED" | null;
      ceEvidence: Record<string, unknown> | null;
      compensatedCeEvidence: Record<string, unknown> | null;
      plannedBy: string;
    }>;
    verificationActors: string[];
    finalizations: string[];
    mutationCheckpoints: string[];
    driftCompensatedProjectOnFinalRead: boolean;
    projectReadsAfterDriftArm: number;
  };
} {
  const existingAccountGrant = stage === "membership-grant-existing-account";
  const state = {
    accessAllowed: true,
    account: (existingAccountGrant ? adminUser() : null) as MerginAdminUser | null,
    project: (existingAccountGrant ? project() : null) as MerginProject | null,
    memberPresent: false,
    run: null as null | {
      id: number;
      manifest: Record<string, unknown>;
      manifestSha256: string;
      operationCount: number;
      retirementOnly: boolean;
      status: "SEALED" | "CE_VERIFIED" | "DB_FINALIZED";
    },
    operations: new Map<string, {
      id: number;
      key: string;
      type: string;
      intent: Record<string, unknown>;
      status: "PLANNED" | "CE_VERIFIED" | "DB_FINALIZED";
      outcome: "APPLIED" | "COMPENSATED" | null;
      ceEvidence: Record<string, unknown> | null;
      compensatedCeEvidence: Record<string, unknown> | null;
      plannedBy: string;
    }>(),
    verificationActors: [] as string[],
    finalizations: [] as string[],
    mutationCheckpoints: [] as string[],
    driftCompensatedProjectOnFinalRead: false,
    projectReadsAfterDriftArm: 0,
  };
  const operationById = (id: unknown) => [...state.operations.values()].find(
    (operation) => operation.id === Number(id),
  );

  const query = vi.fn(async (sqlInput: string, values?: unknown[]) => {
    const sql = sqlInput.replace(/\s+/gu, " ").trim();
    if (sql.includes("SELECT current_user")) {
      return { rows: [{
        current_user: "topomare_owner",
        current_database: "topomare",
        migration_applied: true,
      }] };
    }
    if (sql.includes("FROM rockdev.mergin_provisioning_runs") &&
        sql.includes("status <> 'DB_FINALIZED'")) {
      return { rows: state.run === null || state.run.status === "DB_FINALIZED" ? [] : [{
        id: state.run.id,
        manifest_sha256: state.run.manifestSha256,
        manifest: state.run.manifest,
        operation_count: state.run.operationCount,
        retirement_only: state.run.retirementOnly,
        status: state.run.status,
      }] };
    }
    if (sql.includes("FROM rockdev.mergin_provisioning_operations") && sql.includes("ORDER BY operation_key")) {
      return { rows: [...state.operations.values()].map((operation) => ({
        id: operation.id,
        operation_key: operation.key,
        operation_type: operation.type,
        intent: operation.intent,
        status: operation.status,
        outcome: operation.outcome,
        ce_evidence: operation.ceEvidence,
        compensated_ce_evidence: operation.compensatedCeEvidence,
      })).sort((left, right) => left.operation_key.localeCompare(right.operation_key)) };
    }
    if (sql.includes("verify_mergin_provisioning_operation")) {
      const operation = operationById(values?.[0]);
      if (operation === undefined) throw new Error("unknown ledger operation verification");
      const outcome = values?.[1] as "APPLIED" | "COMPENSATED";
      const evidence = values?.[2] as Record<string, unknown>;
      if (operation.status === "CE_VERIFIED" && operation.outcome === outcome) {
        expect(evidence).toEqual(
          operation.compensatedCeEvidence ?? operation.ceEvidence,
        );
        return { rows: [{ operation_id: operation.id }] };
      }
      if (operation.outcome === "APPLIED" && outcome === "COMPENSATED") {
        operation.compensatedCeEvidence = evidence;
      } else if (operation.ceEvidence === null) {
        operation.ceEvidence = evidence;
      }
      operation.status = "CE_VERIFIED";
      operation.outcome = outcome;
      state.verificationActors.push(String(values?.[3]));
      return { rows: [{ operation_id: operation.id }] };
    }
    if (sql.includes("verify_mergin_provisioning_run")) {
      if (state.run === null) throw new Error("missing ledger run verification");
      state.run.status = "CE_VERIFIED";
      state.verificationActors.push(String(values?.[1]));
      return { rows: [{ run_id: state.run.id }] };
    }
    if (sql.includes("FROM iam.applications WHERE key = 'rockdev'")) {
      return { rows: [{ enabled: true }] };
    }
    if (sql.includes("require_mergin_")) return { rows: [{}] };
    if (sql.includes("FROM iam.users")) {
      return { rows: [{
        id: TOPOMARE_ACCOUNT_ID,
        status: "ACTIVE",
        can_launch: state.accessAllowed,
        can_view: state.accessAllowed,
      }] };
    }
    if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_account_projections")) {
      return { rows: existingAccountGrant ? [{ user_id: TOPOMARE_ACCOUNT_ID }] : [] };
    }
    if (sql.startsWith("SELECT id FROM rockdev.mergin_projects")) {
      return { rows: existingAccountGrant ? [{ id: "rockdev-field" }] : [] };
    }
    if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_project_memberships")) {
      return { rows: [] };
    }
    if (sql.includes("FROM rockdev.mergin_account_projections")) {
      return { rows: existingAccountGrant ? [{
        user_id: TOPOMARE_ACCOUNT_ID,
        provider_namespace: "mergin-ledger-failure-test",
        upstream_user_id: String(ACCOUNT_ID),
        mergin_username: accountUsername,
        credential_secret_ref: "secret://tests/mergin/ledger-account",
        provisioned_by_user_id: HISTORICAL_OPERATOR_ID,
        active: true,
        revocation_reason: null,
      }] : [] };
    }
    if (sql.includes("FROM rockdev.mergin_projects")) {
      return { rows: existingAccountGrant ? [{
        id: "rockdev-field",
        provider_namespace: "mergin-ledger-failure-test",
        upstream_project_id: PROJECT_ID,
        project_path: "field/rockdev",
        field_schema_version: "rockdev-field-v1",
        registrar_user_id: HISTORICAL_OPERATOR_ID,
        enabled: true,
        disable_reason: null,
      }] : [] };
    }
    if (sql.includes("FROM rockdev.mergin_project_memberships")) {
      return { rows: [] };
    }
    throw new Error(`unexpected recovery pool query: ${sql}`);
  });

  const ledgerClient = {
    query: vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.includes("begin_mergin_provisioning_run")) {
        state.run = {
          id: 501,
          manifest: values?.[1] as Record<string, unknown>,
          manifestSha256: merginProvisioningManifestSha256(
            failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
          ),
          operationCount: Number(values?.[4]),
          retirementOnly: Boolean(values?.[5]),
          status: "SEALED",
        };
        return { rows: [{ run_id: 501 }] };
      }
      if (sql.includes("plan_mergin_provisioning_operation")) {
        const key = String(values?.[1]);
        const operation = {
          id: 600 + state.operations.size,
          key,
          type: String(values?.[2]),
          intent: values?.[3] as Record<string, unknown>,
          status: "PLANNED" as const,
          outcome: null,
          ceEvidence: null,
          compensatedCeEvidence: null,
          plannedBy: String(values?.[4]),
        };
        state.operations.set(key, operation);
        return { rows: [{ operation_id: operation.id }] };
      }
      if (sql.includes("seal_mergin_provisioning_run")) return { rows: [{ run_id: 501 }] };
      if (sql.includes("FROM rockdev.mergin_provisioning_operations")) {
        return { rows: [...state.operations.values()].map((operation) => ({
          id: operation.id,
          operation_key: operation.key,
          operation_type: operation.type,
          intent: operation.intent,
          status: operation.status,
          outcome: operation.outcome,
          ce_evidence: operation.ceEvidence,
          compensated_ce_evidence: operation.compensatedCeEvidence,
        })).sort((left, right) => left.operation_key.localeCompare(right.operation_key)) };
      }
      throw new Error(`unexpected recovery ledger query: ${sql}`);
    }),
    release: vi.fn(),
  };

  const compensationClient = {
    query: vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql.includes("pg_advisory_xact_lock") ||
          sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      let operationId: unknown;
      if (sql.includes("apply_disabled_mergin_account_projection")) operationId = values?.[6];
      if (sql.includes("register_disabled_mergin_project")) operationId = values?.[10];
      if (sql.includes("finalize_compensated_mergin_provisioning_operation")) {
        operationId = values?.[0];
      }
      if (operationId !== undefined) {
        const operation = operationById(operationId);
        if (operation === undefined) throw new Error("unknown compensation finalization");
        operation.status = "DB_FINALIZED";
        state.finalizations.push(operation.key);
        return { rows: [{}] };
      }
      if (sql.includes("finalize_mergin_provisioning_run")) {
        if (state.run === null) throw new Error("missing compensation run");
        state.run.status = "DB_FINALIZED";
        state.finalizations.push("run");
        return { rows: [{}] };
      }
      throw new Error(`unexpected compensation query: ${sql}`);
    }),
    release: vi.fn(),
  };

  let connectCount = 0;
  const connect = vi.fn(async () => {
    connectCount += 1;
    if (connectCount === 1 || connectCount === 3) return globalLockClient();
    if (connectCount === 2) return ledgerClient;
    if (connectCount === 4) return compensationClient;
    throw new Error(`unexpected recovery connection ${String(connectCount)}`);
  });

  let failed = false;
  const transport: MerginProvisioningTransport = {
    prepareOperator: vi.fn().mockResolvedValue({
      upstreamUserId: OPERATOR_ID,
      username: "operator",
      workspaceId: 11,
      token: ADMIN_TOKEN,
    }),
    readAccount: vi.fn(async () => state.account),
    createAccount: vi.fn(async () => {
      state.mutationCheckpoints.push(`${state.run?.status}:${String(state.operations.size)}`);
      state.account = adminUser();
      if (stage === "account-create" && !failed) {
        failed = true;
        throw new Error("injected failure after CE account create");
      }
      return state.account;
    }),
    verifyAccountCredential: vi.fn().mockResolvedValue(undefined),
    disableAccount: vi.fn(async () => {
      state.account = adminUser(false);
      return state.account;
    }),
    listManagedAccounts: vi.fn(async () => state.account === null ? [] : [state.account]),
    listWorkspaceProjects: vi.fn(async () => state.project === null ? [] : [state.project]),
    readProject: vi.fn(async () => {
      if (state.driftCompensatedProjectOnFinalRead) {
        state.projectReadsAfterDriftArm += 1;
        if (state.projectReadsAfterDriftArm >= 3 && state.project !== null) {
          return { ...state.project, access: { public: true } };
        }
      }
      return state.project;
    }),
    createProject: vi.fn(async () => {
      state.mutationCheckpoints.push(`${state.run?.status}:${String(state.operations.size)}`);
      state.project = project();
      if (stage === "project-create" && !failed) {
        failed = true;
        throw new Error("injected failure after CE project create");
      }
      return state.project;
    }),
    listProjectMembers: vi.fn(async () => [owner(), ...(state.memberPresent ? [member()] : [])]),
    addProjectMember: vi.fn(async () => {
      state.mutationCheckpoints.push(`${state.run?.status}:${String(state.operations.size)}`);
      state.memberPresent = true;
      if ((stage === "membership-grant" || existingAccountGrant) && !failed) {
        failed = true;
        throw new Error("injected failure after CE membership grant");
      }
      return member();
    }),
    removeProjectMember: vi.fn(async () => {
      state.memberPresent = false;
    }),
  };

  return {
    pool: { query, connect } as unknown as DatabasePool,
    transport,
    state,
  };
}

function retirementRecoveryManifest(operatorTopomareUserId: string): MerginProvisioningManifest {
  return MerginProvisioningManifestSchema.parse({
    ...failureRecoveryManifest(operatorTopomareUserId),
    accounts: [{
      ...failureRecoveryManifest(operatorTopomareUserId).accounts[0]!,
      state: "disabled",
      disableReason: "field account retired",
    }],
    projects: [{
      ...failureRecoveryManifest(operatorTopomareUserId).projects[0]!,
      state: "disabled",
      disableReason: "field project retired",
      memberships: [{
        ...failureRecoveryManifest(operatorTopomareUserId).projects[0]!.memberships[0]!,
        state: "revoked",
        revokeReason: "field assignment retired",
      }],
    }],
  });
}

function retirementRecoveryHarness(stage: "membership-revoke" | "account-disable"): {
  pool: DatabasePool;
  transport: MerginProvisioningTransport;
  state: {
    account: MerginAdminUser;
    memberPresent: boolean;
    accountRow: Record<string, unknown>;
    projectRow: Record<string, unknown>;
    membershipRow: Record<string, unknown>;
    runStatus: "NONE" | "SEALED" | "CE_VERIFIED" | "DB_FINALIZED";
    manifest: Record<string, unknown> | null;
    manifestSha256: string;
    operations: Map<string, {
      id: number;
      key: string;
      type: string;
      intent: Record<string, unknown>;
      status: "PLANNED" | "CE_VERIFIED" | "DB_FINALIZED";
      outcome: "APPLIED" | "COMPENSATED" | null;
      ceEvidence: Record<string, unknown> | null;
      plannedBy: string;
    }>;
    verificationActors: string[];
  };
} {
  const state = {
    account: adminUser(),
    memberPresent: true,
    accountRow: {
      user_id: TOPOMARE_ACCOUNT_ID,
      provider_namespace: "mergin-ledger-failure-test",
      upstream_user_id: String(ACCOUNT_ID),
      mergin_username: accountUsername,
      credential_secret_ref: "secret://tests/mergin/ledger-account",
      provisioned_by_user_id: HISTORICAL_OPERATOR_ID,
      active: true,
      revocation_reason: null,
    } as Record<string, unknown>,
    projectRow: {
      id: "rockdev-field",
      provider_namespace: "mergin-ledger-failure-test",
      upstream_project_id: PROJECT_ID,
      project_path: "field/rockdev",
      field_schema_version: "rockdev-field-v1",
      registrar_user_id: HISTORICAL_OPERATOR_ID,
      enabled: true,
      disable_reason: null,
    } as Record<string, unknown>,
    membershipRow: {
      project_id: "rockdev-field",
      user_id: TOPOMARE_ACCOUNT_ID,
      upstream_user_id: String(ACCOUNT_ID),
      mergin_username: accountUsername,
      role: "writer",
      granted_by_user_id: HISTORICAL_OPERATOR_ID,
      active: true,
      revocation_reason: null,
    } as Record<string, unknown>,
    runStatus: "NONE" as "NONE" | "SEALED" | "CE_VERIFIED" | "DB_FINALIZED",
    manifest: null as Record<string, unknown> | null,
    manifestSha256: merginProvisioningManifestSha256(
      retirementRecoveryManifest(TOPOMARE_OPERATOR_ID),
    ),
    operations: new Map<string, {
      id: number;
      key: string;
      type: string;
      intent: Record<string, unknown>;
      status: "PLANNED" | "CE_VERIFIED" | "DB_FINALIZED";
      outcome: "APPLIED" | "COMPENSATED" | null;
      ceEvidence: Record<string, unknown> | null;
      plannedBy: string;
    }>(),
    verificationActors: [] as string[],
  };
  const operationById = (value: unknown) => [...state.operations.values()].find(
    (operation) => operation.id === Number(value),
  );
  const operationRows = () => [...state.operations.values()].map((operation) => ({
    id: operation.id,
    operation_key: operation.key,
    operation_type: operation.type,
    intent: operation.intent,
    status: operation.status,
    outcome: operation.outcome,
    ce_evidence: operation.ceEvidence,
    compensated_ce_evidence: null,
  })).sort((left, right) => left.operation_key.localeCompare(right.operation_key));

  const query = vi.fn(async (sqlInput: string, values?: unknown[]) => {
    const sql = sqlInput.replace(/\s+/gu, " ").trim();
    if (sql.includes("SELECT current_user")) {
      return { rows: [{ current_user: "topomare_owner", current_database: "topomare", migration_applied: true }] };
    }
    if (sql.includes("FROM rockdev.mergin_provisioning_runs") &&
        sql.includes("status <> 'DB_FINALIZED'")) {
      return { rows: state.runStatus === "NONE" || state.runStatus === "DB_FINALIZED" ? [] : [{
        id: 701,
        manifest_sha256: state.manifestSha256,
        manifest: state.manifest,
        operation_count: state.operations.size,
        retirement_only: true,
        status: state.runStatus,
      }] };
    }
    if (sql.includes("FROM rockdev.mergin_provisioning_operations") && sql.includes("ORDER BY operation_key")) {
      return { rows: operationRows() };
    }
    if (sql.includes("verify_mergin_provisioning_operation")) {
      const operation = operationById(values?.[0]);
      if (operation === undefined) throw new Error("unknown retirement operation");
      operation.status = "CE_VERIFIED";
      operation.outcome = values?.[1] as "APPLIED";
      operation.ceEvidence = values?.[2] as Record<string, unknown>;
      state.verificationActors.push(String(values?.[3]));
      return { rows: [{}] };
    }
    if (sql.includes("verify_mergin_provisioning_run")) {
      state.runStatus = "CE_VERIFIED";
      state.verificationActors.push(String(values?.[1]));
      return { rows: [{}] };
    }
    if (sql.includes("FROM iam.applications WHERE key = 'rockdev'")) {
      return { rows: [{ enabled: false }] };
    }
    if (sql.includes("require_mergin_")) return { rows: [{}] };
    if (sql.includes("FROM iam.users")) {
      return { rows: [{ id: TOPOMARE_ACCOUNT_ID, status: "ACTIVE", can_launch: false, can_view: false }] };
    }
    if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_account_projections")) {
      return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
    }
    if (sql.startsWith("SELECT id FROM rockdev.mergin_projects")) return { rows: [{ id: "rockdev-field" }] };
    if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_project_memberships")) {
      return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
    }
    if (sql.includes("FROM rockdev.mergin_account_projections") && sql.includes("WHERE user_id")) {
      return { rows: [state.accountRow] };
    }
    if (sql.includes("FROM rockdev.mergin_projects WHERE id")) return { rows: [state.projectRow] };
    if (sql.includes("FROM rockdev.mergin_project_memberships") && sql.includes("AND user_id")) {
      return { rows: [state.membershipRow] };
    }
    throw new Error(`unexpected retirement pool query: ${sql}`);
  });

  const ledgerClient = {
    query: vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.includes("begin_mergin_provisioning_run")) {
        if (state.runStatus === "NONE") {
          state.runStatus = "SEALED";
          state.manifest = values?.[1] as Record<string, unknown>;
        }
        return { rows: [{ run_id: 701 }] };
      }
      if (sql.includes("plan_mergin_provisioning_operation")) {
        const key = String(values?.[1]);
        const existing = state.operations.get(key);
        if (existing !== undefined) return { rows: [{ operation_id: existing.id }] };
        const operation = {
          id: 800 + state.operations.size,
          key,
          type: String(values?.[2]),
          intent: values?.[3] as Record<string, unknown>,
          status: "PLANNED" as const,
          outcome: null,
          ceEvidence: null,
          plannedBy: String(values?.[4]),
        };
        state.operations.set(key, operation);
        return { rows: [{ operation_id: operation.id }] };
      }
      if (sql.includes("seal_mergin_provisioning_run")) return { rows: [{}] };
      if (sql.includes("FROM rockdev.mergin_provisioning_operations")) return { rows: operationRows() };
      throw new Error(`unexpected retirement ledger query: ${sql}`);
    }),
    release: vi.fn(),
  };

  const databaseClient = {
    query: vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql.includes("pg_advisory_xact_lock") ||
          sql === "COMMIT" || sql === "ROLLBACK") return { rows: [] };
      if (sql.startsWith("SELECT EXISTS") && sql.includes("mergin_account_projections")) {
        return { rows: [{ exists: true }] };
      }
      if (sql.startsWith("SELECT EXISTS") && sql.includes("mergin_projects")) {
        return { rows: [{ exists: true }] };
      }
      if (sql.includes("SELECT active FROM rockdev.mergin_project_memberships")) {
        return { rows: [{ active: state.membershipRow.active }] };
      }
      if (sql.includes("revoke_mergin_project_membership")) {
        state.membershipRow.active = false;
        state.membershipRow.revocation_reason = values?.[3];
        const operation = operationById(values?.[4]);
        if (operation !== undefined) operation.status = "DB_FINALIZED";
        return { rows: [{}] };
      }
      if (sql.includes("disable_mergin_project")) {
        state.projectRow.enabled = false;
        state.projectRow.disable_reason = values?.[2];
        return { rows: [{}] };
      }
      if (sql.includes("SELECT active FROM rockdev.mergin_account_projections")) {
        return { rows: [{ active: state.accountRow.active }] };
      }
      if (sql.includes("disable_mergin_account_projection")) {
        state.accountRow.active = false;
        state.accountRow.revocation_reason = values?.[2];
        const operation = operationById(values?.[3]);
        if (operation !== undefined) operation.status = "DB_FINALIZED";
        return { rows: [{}] };
      }
      if (sql.includes("finalize_mergin_provisioning_run")) {
        state.runStatus = "DB_FINALIZED";
        return { rows: [{}] };
      }
      throw new Error(`unexpected retirement database query: ${sql}`);
    }),
    release: vi.fn(),
  };

  let connectionCount = 0;
  const connect = vi.fn(async () => {
    connectionCount += 1;
    if (connectionCount === 1 || connectionCount === 3) return globalLockClient();
    if (connectionCount === 2 || connectionCount === 4) return ledgerClient;
    if (connectionCount === 5) return databaseClient;
    throw new Error(`unexpected retirement connection ${String(connectionCount)}`);
  });

  let failed = false;
  const transport: MerginProvisioningTransport = {
    prepareOperator: vi.fn().mockResolvedValue({
      upstreamUserId: OPERATOR_ID,
      username: "operator",
      workspaceId: 11,
      token: ADMIN_TOKEN,
    }),
    readAccount: vi.fn(async () => state.account),
    createAccount: vi.fn(async () => state.account),
    verifyAccountCredential: vi.fn().mockResolvedValue(undefined),
    disableAccount: vi.fn(async () => {
      state.account = adminUser(false);
      if (stage === "account-disable" && !failed) {
        failed = true;
        throw new Error("injected failure after CE account disable");
      }
      return state.account;
    }),
    listManagedAccounts: vi.fn(async () => [state.account]),
    listWorkspaceProjects: vi.fn(async () => [project()]),
    readProject: vi.fn(async () => project()),
    createProject: vi.fn(async () => project()),
    listProjectMembers: vi.fn(async () => [
      owner(),
      ...(state.memberPresent && state.account.active ? [member()] : []),
    ]),
    addProjectMember: vi.fn(async () => member()),
    removeProjectMember: vi.fn(async () => {
      state.memberPresent = false;
      if (stage === "membership-revoke" && !failed) {
        failed = true;
        throw new Error("injected failure after CE membership revoke");
      }
    }),
  };

  return { pool: { query, connect } as unknown as DatabasePool, transport, state };
}

describe("Mergin provisioning manifest and credentials", () => {
  it("keeps the disposable gate aligned with CE reader least privilege", async () => {
    const provisioningGuide = (
      await readFile(
        new URL("../../ops/mergin-production/PROVISIONING.md", import.meta.url),
        "utf8",
      )
    ).replace(/\s+/gu, " ");

    expect(provisioningGuide).not.toContain("push one version as each account");
    expect(provisioningGuide).toMatch(
      /push one version as the writer.*authenticate and download as the reader.*rejects that reader's push without creating another version/u,
    );
  });

  it("derives the opaque provider identity only from the canonical UUID", () => {
    expect(accountUsername).toBe("tm-91000000000040008000000000000002");
    expect(accountEmail).toBe("tm-91000000000040008000000000000002@example.com");
  });

  it("requires a complete strict lifecycle declaration", () => {
    const base = {
      schemaVersion: 1,
      providerNamespace: "mergin-production",
      merginOrigin: "https://mergin.example.invalid",
      databaseCredentialFile: "/run/secrets/database.json",
      ceAuditDatabaseCredentialFile: "/run/secrets/ce-audit-database.json",
      operatorCredentialFile: "/run/secrets/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/run/secrets/account.json",
          credentialSecretRef: "secret://mergin/accounts/one",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [
            {
              topomareUserId: TOPOMARE_ACCOUNT_ID,
              role: "writer",
              state: "active",
              revokeReason: null,
            },
          ],
        },
      ],
    };
    expect(MerginProvisioningManifestSchema.parse(base)).toEqual(base);
    expect(() => MerginProvisioningManifestSchema.parse({ ...base, legacyFallback: true })).toThrow();
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        accounts: [{ ...base.accounts[0], state: "disabled", disableReason: null }],
      }),
    ).toThrow(/reason/u);
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        projects: [{ ...base.projects[0], projectName: "nested/project" }],
      }),
    ).toThrow(/segment/u);
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        operatorTopomareUserId: "aa000000-0000-4000-8000-000000000001".toUpperCase(),
      }),
    ).toThrow(/lowercase/u);
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        accounts: [{
          ...base.accounts[0],
          credentialSecretRef: "this-is-a-raw-password-looking-value-1234567890",
        }],
      }),
    ).toThrow(/secret:\/\/ locator/u);
    expect(() =>
      MerginProvisioningManifestSchema.parse({
        ...base,
        accounts: [
          base.accounts[0],
          {
            ...base.accounts[0],
            topomareUserId: "91000000-0000-4000-8000-000000000003",
            credentialFile: "/run/secrets/account-two.json",
          },
        ],
      }),
    ).toThrow(/independent credential secret reference/u);
  });

  it("accepts only regular mode-0600 JSON credential files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-mergin-credential-test-"));
    workspaces.push(directory);
    const path = join(directory, "credential.json");
    await writeFile(path, JSON.stringify({ password: "test-password" }), { mode: 0o600 });
    await expect(
      readMode0600Json(path, z.object({ password: z.string() }).strict()),
    ).resolves.toEqual({ password: "test-password" });
    await chmod(path, 0o640);
    await expect(
      readMode0600Json(path, z.object({ password: z.string() }).strict()),
    ).rejects.toThrow(/0600/u);

    await chmod(path, 0o600);
    const symlinkPath = join(directory, "credential-link.json");
    await symlink(path, symlinkPath);
    await expect(
      readMode0600Json(symlinkPath, z.object({ password: z.string() }).strict()),
    ).rejects.toThrow();
  });

  it("does not retain malformed credential contents in the surfaced error", async () => {
    const directory = await mkdtemp(join(tmpdir(), "topomare-mergin-credential-error-test-"));
    workspaces.push(directory);
    const path = join(directory, "credential.json");
    await writeFile(path, '{"password":credential-must-not-escape}', { mode: 0o600 });
    let error: unknown;
    try {
      await readMode0600Json(path, z.object({ password: z.string() }).strict());
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(inspect(error)).not.toContain("credential-must-not-escape");
    expect(inspect(error)).toContain(path);
  });
});

describe("Mergin CE 2025.7.3 provisioning transport", () => {
  it("uses exact account, project, and UUID collaborator identities", async () => {
    const requests: Array<{ path: string; method: string; token: string | null; body: unknown }> = [];
    let accountExists = false;
    let accountActive = true;
    let accountHasExtraWorkspace = false;
    let csrfCookieValid = true;
    let disablePatchCount = 0;
    let operatorWorkspaceRole: "owner" | "admin" = "owner";
    let globalRead = false;
    let projectExists = false;
    let membershipExists = false;
    const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ path: url.pathname, method, token: headers.get("authorization"), body });
      if (url.pathname === "/config") {
        return json({
          server_type: "ce",
          version: "2025.6.2",
          build_hash: "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
          server_configured: true,
          global_admin: false,
          global_read: globalRead,
          global_write: false,
        });
      }
      if (url.pathname === "/v1/auth/login") {
        if ((body as { login?: string }).login === "operator") {
          return json(login(OPERATOR_ID, "operator", "operator@example.invalid", ADMIN_TOKEN));
        }
        return json(login(ACCOUNT_ID, accountUsername, accountEmail, ACCOUNT_TOKEN));
      }
      if (url.pathname === "/app/admin/user/operator") {
        return json(operatorAdminUser());
      }
      if (url.pathname === "/app/auth/refresh/csrf") {
        return new Response(JSON.stringify({ csrf: "test-csrf-token" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            ...(csrfCookieValid
              ? { "set-cookie": "session=test-csrf-session; HttpOnly; Path=/; SameSite=Lax" }
              : {}),
          },
        });
      }
      if (url.pathname === "/v1/user/profile") {
        if (headers.get("authorization") === `Bearer ${ADMIN_TOKEN}`) {
          return json({
            id: OPERATOR_ID,
            username: "operator",
            email: "operator@example.invalid",
            workspaces: [{ id: 3, name: "field", role: operatorWorkspaceRole }],
          });
        }
        return json({
          id: ACCOUNT_ID,
          username: accountUsername,
          email: accountEmail,
          workspaces: [
            { id: 3, name: "field", role: "guest" },
            ...(accountHasExtraWorkspace
              ? [{ id: 4, name: "other", role: "guest" }]
              : []),
          ],
        });
      }
      if (url.pathname === `/app/admin/user/${accountUsername}`) {
        if (method === "PATCH") {
          expect(headers.get("cookie")).toBe("session=test-csrf-session");
          expect(headers.get("x-csrf-token")).toBe("test-csrf-token");
          disablePatchCount += 1;
          accountActive = false;
          return json(adminUser(false));
        }
        return accountExists ? json(adminUser(accountActive)) : json({}, 404);
      }
      if (url.pathname === "/v2/users" && method === "POST") {
        accountExists = true;
        return json({ id: ACCOUNT_ID, username: accountUsername, email: accountEmail }, 201);
      }
      if (url.pathname === "/app/admin/users") {
        return json({
          count: accountExists ? 2 : 1,
          items: accountExists ? [operatorAdminUser(), adminUser(accountActive)] : [operatorAdminUser()],
        });
      }
      if (url.pathname === "/v1/project/paginated") {
        return json({ count: projectExists ? 1 : 0, projects: projectExists ? [project()] : [] });
      }
      if (url.pathname === "/v1/project/field" && method === "POST") {
        projectExists = true;
        return noContent(200);
      }
      if (url.pathname === "/v1/project/field/rockdev") {
        return projectExists ? json(project()) : json({}, 404);
      }
      if (url.pathname === `/v2/projects/${PROJECT_ID}/collaborators`) {
        if (method === "POST") {
          membershipExists = true;
          return json(member(), 201);
        }
        return json(membershipExists ? [owner(), member()] : [owner()]);
      }
      if (
        url.pathname === `/v2/projects/${PROJECT_ID}/collaborators/${String(ACCOUNT_ID)}` &&
        method === "DELETE"
      ) {
        membershipExists = false;
        return noContent(204);
      }
      throw new Error(`unexpected request ${method} ${url.pathname}`);
    });
    const transport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch,
    });

    await expect(
      transport.prepareOperator({
        credential: { login: "operator", password: "operator-password" },
        workspaceName: "field",
      }),
    ).resolves.toEqual({
      upstreamUserId: OPERATOR_ID,
      username: "operator",
      workspaceId: 3,
      token: ADMIN_TOKEN,
    });
    operatorWorkspaceRole = "admin";
    await expect(
      new MerginCe2025_7_3ProvisioningTransport({
        merginOrigin: "http://127.0.0.1:5000",
        fetch,
      }).prepareOperator({
        credential: { login: "operator", password: "operator-password" },
        workspaceName: "field",
      }),
    ).rejects.toMatchObject({ code: "operator_workspace_identity_mismatch" });
    operatorWorkspaceRole = "owner";
    globalRead = true;
    await expect(
      new MerginCe2025_7_3ProvisioningTransport({
        merginOrigin: "http://127.0.0.1:5000",
        fetch,
      }).prepareOperator({
        credential: { login: "operator", password: "operator-password" },
        workspaceName: "field",
      }),
    ).rejects.toThrow();
    globalRead = false;
    await expect(transport.readAccount(accountUsername)).resolves.toBeNull();
    await expect(transport.listManagedAccounts()).resolves.toEqual([]);
    await expect(transport.listWorkspaceProjects("field")).resolves.toEqual([]);
    await expect(
      transport.createAccount({
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        workspaceId: 3,
      }),
    ).resolves.toMatchObject({ id: ACCOUNT_ID, username: accountUsername, active: true });
    await expect(transport.listManagedAccounts()).resolves.toHaveLength(1);
    await expect(
      transport.verifyAccountCredential({
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        upstreamUserId: ACCOUNT_ID,
        workspaceName: "field",
      }),
    ).resolves.toBeUndefined();
    accountHasExtraWorkspace = true;
    await expect(
      transport.verifyAccountCredential({
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        upstreamUserId: ACCOUNT_ID,
        workspaceName: "field",
      }),
    ).rejects.toMatchObject({ code: "account_workspace_identity_mismatch" });
    accountHasExtraWorkspace = false;
    await expect(transport.readProject("field", "rockdev")).resolves.toBeNull();
    await expect(transport.createProject("field", "rockdev")).resolves.toMatchObject({
      id: PROJECT_ID,
      version: "v0",
      files: [],
    });
    await expect(transport.listWorkspaceProjects("field")).resolves.toHaveLength(1);
    await expect(
      transport.addProjectMember({
        upstreamProjectId: PROJECT_ID,
        username: accountUsername,
        role: "writer",
      }),
    ).resolves.toMatchObject({ id: ACCOUNT_ID, project_role: "writer", role: "writer" });
    await expect(transport.listProjectMembers(PROJECT_ID)).resolves.toHaveLength(2);
    await expect(transport.removeProjectMember(PROJECT_ID, ACCOUNT_ID)).resolves.toBeUndefined();
    await expect(transport.disableAccount(accountUsername)).resolves.toMatchObject({ active: false });
    expect(disablePatchCount).toBe(1);

    accountActive = true;
    csrfCookieValid = false;
    const missingCsrfSessionTransport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch,
    });
    await missingCsrfSessionTransport.prepareOperator({
      credential: { login: "operator", password: "operator-password" },
      workspaceName: "field",
    });
    await expect(missingCsrfSessionTransport.disableAccount(accountUsername)).rejects.toMatchObject({
      code: "admin_csrf_session_invalid",
    });
    expect(disablePatchCount).toBe(1);

    const createAccount = requests.find((request) => request.path === "/v2/users");
    expect(createAccount).toEqual({
      path: "/v2/users",
      method: "POST",
      token: `Bearer ${ADMIN_TOKEN}`,
      body: {
        username: accountUsername,
        email: accountEmail,
        password: "account-password",
        workspace_id: 3,
        role: "guest",
        notify_user: false,
      },
    });
    expect(requests).toContainEqual({
      path: `/v2/projects/${PROJECT_ID}/collaborators/${String(ACCOUNT_ID)}`,
      method: "DELETE",
      token: `Bearer ${ADMIN_TOKEN}`,
      body: null,
    });
    expect(requests).toContainEqual({
      path: "/app/auth/refresh/csrf",
      method: "GET",
      token: `Bearer ${ADMIN_TOKEN}`,
      body: null,
    });
    expect(requests).toContainEqual({
      path: `/app/admin/user/${accountUsername}`,
      method: "PATCH",
      token: `Bearer ${ADMIN_TOKEN}`,
      body: { active: false },
    });
  });

  it("suppresses upstream response bodies and credentials from failures", async () => {
    const transport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch: async () => json({ secret: "must-not-escape" }, 401),
    });
    let error: unknown;
    try {
      await transport.prepareOperator({
        credential: { login: "operator", password: "credential-must-not-escape" },
        workspaceName: "field",
      });
    } catch (caught) {
      error = caught;
    }
    expect(String(error)).not.toContain("must-not-escape");
    expect(error).toMatchObject({ code: "compatibility_document_invalid", status: 401 });

    const malformedTransport = new MerginCe2025_7_3ProvisioningTransport({
      merginOrigin: "http://127.0.0.1:5000",
      fetch: async () => new Response('{"credential":upstream-must-not-escape}', {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    });
    let malformedError: unknown;
    try {
      await malformedTransport.prepareOperator({
        credential: { login: "operator", password: "credential-must-not-escape" },
        workspaceName: "field",
      });
    } catch (caught) {
      malformedError = caught;
    }
    expect(inspect(malformedError)).not.toContain("upstream-must-not-escape");
    expect(malformedError).toMatchObject({ code: "compatibility_document_invalid_invalid_json" });
  });

  it("rejects CE audit SELECT authority outside the exact pinned column allowlist", async () => {
    const allowedColumns = [
      "user.id", "user.username", "user.email", "user.active", "user.is_admin",
      "user.inactive_since", "user.registration_date",
      "project.id", "project.name", "project.workspace_id", "project.creator_id",
      "project.created", "project.updated", "project.latest_version", "project.public",
      "project.removed_at", "project.removed_by", "project.locked_until",
      "project.storage_params",
      "project_member.project_id", "project_member.user_id", "project_member.role",
    ];
    const query = vi.fn(async (sql: string) => {
      if (/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/u.test(sql)) return { rows: [] };
      if (/SELECT current_user,/u.test(sql)) {
        return {
          rows: [{
            current_user: "topomare_mergin_auditor",
            current_database: "mergin",
            server_address: "127.0.0.1",
            server_port: 5432,
            transaction_read_only: "on",
            role_exact: true,
            no_memberships: true,
            database_exact: true,
            schema_exact: true,
            no_dml: true,
            no_sequences: true,
            no_owned_objects: true,
            no_security_definer_execute: true,
            no_rls: true,
          }],
        };
      }
      if (/has_column_privilege/u.test(sql)) {
        return {
          rows: [...allowedColumns, "unrelated_private_table.secret_value"].map((qualified) => {
            const separator = qualified.indexOf(".");
            return {
              relation_name: qualified.slice(0, separator),
              column_name: qualified.slice(separator + 1),
              can_select: true,
              can_insert: false,
              can_update: false,
              can_references: false,
            };
          }),
        };
      }
      if (sql === "ROLLBACK") return { rows: [] };
      throw new Error(`unexpected CE audit query: ${sql}`);
    });
    const client = { query, release: vi.fn() };
    const pool = {
      connect: vi.fn().mockResolvedValue(client),
    } as unknown as DatabasePool;
    const inventory = new MerginCe2025_7_3AuditDatabaseInventory(pool, {
      databaseUrl: `postgresql://topomare_mergin_auditor:${"x".repeat(32)}@127.0.0.1:5432/mergin`,
      expectedDatabase: "mergin",
      expectedUser: "topomare_mergin_auditor",
      expectedServerAddress: "127.0.0.1",
      expectedServerPort: 5432,
    });

    await expect(inventory.readSnapshot()).rejects.toThrow(
      /Mergin CE read-only audit inventory could not be verified/u,
    );
    expect(query).toHaveBeenCalledWith(expect.stringMatching(
      /namespace\.nspname = 'public'[\s\S]*relation\.relkind IN \('r', 'p', 'v', 'm', 'f'\)/u,
    ));
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/host\(inet_server_addr\(\)\)/u));
    expect(query).not.toHaveBeenCalledWith(expect.stringMatching(/format_type\(attribute\.atttypid/u));
    expect(client.release).toHaveBeenCalledOnce();
  });
});

describe("Mergin provisioning orchestration", () => {
  it.each([
    "account-create",
    "project-create",
    "membership-grant",
  ] as const)(
    "compensates a sealed run after an interrupted %s mutation under a successor admin",
    async (stage) => {
      const { pool, transport, state } = failureRecoveryHarness(stage);
      const accountCredentials = new Map([
        [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
      ]);
      const firstManifest = failureRecoveryManifest(HISTORICAL_OPERATOR_ID);
      await expect(new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest: firstManifest,
        operatorCredential: { login: "operator", password: "o".repeat(32) },
        accountCredentials,
        mode: "apply",
      })).rejects.toThrow(/injected failure after CE/u);

      expect(state.run?.status).toBe("SEALED");
      expect(state.operations.size).toBe(3);
      expect([...state.operations.values()].map((operation) => operation.plannedBy)).toEqual([
        HISTORICAL_OPERATOR_ID,
        HISTORICAL_OPERATOR_ID,
        HISTORICAL_OPERATOR_ID,
      ]);
      expect(state.mutationCheckpoints.every((checkpoint) => checkpoint === "SEALED:3")).toBe(true);

      state.accessAllowed = false;
      const successorManifest = failureRecoveryManifest(TOPOMARE_OPERATOR_ID);
      await expect(new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest: successorManifest,
        operatorCredential: { login: "operator", password: "o".repeat(32) },
        accountCredentials,
        mode: "apply",
      })).rejects.toThrow(/safely compensated and finalized/u);

      expect(state.run?.status).toBe("DB_FINALIZED");
      expect(state.account?.active).toBe(false);
      expect(state.memberPresent).toBe(false);
      expect([...state.operations.values()].every(
        (operation) => operation.status === "DB_FINALIZED" && operation.outcome === "COMPENSATED",
      )).toBe(true);
      expect(state.finalizations).toEqual([
        `account:create:${TOPOMARE_ACCOUNT_ID}`,
        `membership:grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
        "project:create:rockdev-field",
        "run",
      ]);
      expect(state.verificationActors).toContain(TOPOMARE_OPERATOR_ID);
      expect([...state.operations.values()].map((operation) => operation.plannedBy)).toEqual([
        HISTORICAL_OPERATOR_ID,
        HISTORICAL_OPERATOR_ID,
        HISTORICAL_OPERATOR_ID,
      ]);
      if (stage === "account-create") {
        expect(state.project).toBeNull();
      } else {
        expect(state.project?.id).toBe(PROJECT_ID);
      }
    },
  );

  it("retires a pre-existing account and all CE access before compensating a failed grant", async () => {
    const { pool, transport, state } = failureRecoveryHarness(
      "membership-grant-existing-account",
    );
    const credentials = new Map([
      [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE membership grant/u);
    expect(state.operations.size).toBe(1);
    expect(state.memberPresent).toBe(true);
    expect(state.account?.active).toBe(true);

    state.accessAllowed = false;
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/safely compensated and finalized/u);

    expect(state.run?.status).toBe("DB_FINALIZED");
    expect(state.memberPresent).toBe(false);
    expect(state.account?.active).toBe(false);
    expect([...state.operations.values()]).toEqual([
      expect.objectContaining({
        key: `membership:grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
        status: "DB_FINALIZED",
        outcome: "COMPENSATED",
        ceEvidence: expect.objectContaining({
          accountActive: false,
          allWorkspaceProjectAccessAbsent: true,
          present: false,
        }),
      }),
    ]);
    expect(state.finalizations).toEqual([
      `membership:grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
      "run",
    ]);
  });

  it("idempotently finalizes an already verified membership-grant compensation", async () => {
    const { pool, transport, state } = failureRecoveryHarness(
      "membership-grant-existing-account",
    );
    const credentials = new Map([
      [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE membership grant/u);

    const operation = [...state.operations.values()][0]!;
    const compensatedEvidence = {
      upstreamProjectId: PROJECT_ID,
      upstreamUserId: ACCOUNT_ID,
      merginUsername: accountUsername,
      role: "writer",
      present: false,
      accountActive: false,
      allWorkspaceProjectAccessAbsent: true,
    };
    operation.status = "CE_VERIFIED";
    operation.outcome = "COMPENSATED";
    operation.ceEvidence = {
      upstreamProjectId: PROJECT_ID,
      upstreamUserId: ACCOUNT_ID,
      merginUsername: accountUsername,
      role: "writer",
      present: true,
    };
    operation.compensatedCeEvidence = compensatedEvidence;
    state.memberPresent = false;
    state.account = adminUser(false);
    state.accessAllowed = false;

    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/safely compensated and finalized/u);

    expect(operation).toMatchObject({
      status: "DB_FINALIZED",
      outcome: "COMPENSATED",
      compensatedCeEvidence: compensatedEvidence,
    });
    expect(state.finalizations).toEqual([
      `membership:grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
      "run",
    ]);
    expect(transport.removeProjectMember).toHaveBeenCalledTimes(0);
    expect(transport.disableAccount).toHaveBeenCalledTimes(0);
  });

  it("idempotently finalizes minimal no-grant compensation evidence", async () => {
    const { pool, transport, state } = failureRecoveryHarness(
      "membership-grant-existing-account",
    );
    const credentials = new Map([
      [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE membership grant/u);

    const operation = [...state.operations.values()][0]!;
    const compensatedEvidence = { present: false };
    operation.status = "CE_VERIFIED";
    operation.outcome = "COMPENSATED";
    operation.ceEvidence = compensatedEvidence;
    operation.compensatedCeEvidence = null;
    state.memberPresent = false;
    state.accessAllowed = false;

    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/safely compensated and finalized/u);

    expect(operation).toMatchObject({
      status: "DB_FINALIZED",
      outcome: "COMPENSATED",
      ceEvidence: compensatedEvidence,
      compensatedCeEvidence: null,
    });
    expect(state.account?.active).toBe(true);
    expect(transport.removeProjectMember).toHaveBeenCalledTimes(0);
    expect(transport.disableAccount).toHaveBeenCalledTimes(0);
  });

  it("rejects access that reappears after membership-grant compensation", async () => {
    const { pool, transport, state } = failureRecoveryHarness(
      "membership-grant-existing-account",
    );
    const credentials = new Map([
      [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE membership grant/u);

    const operation = [...state.operations.values()][0]!;
    operation.status = "CE_VERIFIED";
    operation.outcome = "COMPENSATED";
    operation.ceEvidence = {
      upstreamProjectId: PROJECT_ID,
      upstreamUserId: ACCOUNT_ID,
      merginUsername: accountUsername,
      role: "writer",
      present: true,
    };
    operation.compensatedCeEvidence = {
      upstreamProjectId: PROJECT_ID,
      upstreamUserId: ACCOUNT_ID,
      merginUsername: accountUsername,
      role: "writer",
      present: false,
      accountActive: false,
      allWorkspaceProjectAccessAbsent: true,
    };
    state.account = adminUser(false);
    state.memberPresent = false;
    state.accessAllowed = false;
    const baseAuditInventory = auditInventoryForTransport(transport);
    const auditInventory: MerginCeAuditInventory = {
      readSnapshot: vi.fn(async () => ({
        ...(await baseAuditInventory.readSnapshot()),
        directAcls: [{
          upstream_project_id: PROJECT_ID,
          upstream_user_id: ACCOUNT_ID,
          username: accountUsername,
          email: accountEmail,
          user_active: false,
          user_is_admin: false,
          direct_project_role: "writer" as const,
        }],
      })),
    };

    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventory,
    ).run({
      manifest: failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/retirement evidence is no longer exact/u);

    expect(transport.removeProjectMember).toHaveBeenCalledTimes(0);
    expect(state.finalizations).toEqual([]);
  });

  it("never attempts to remove inherited field-account access during recovery", async () => {
    const { pool, transport, state } = failureRecoveryHarness(
      "membership-grant-existing-account",
    );
    const credentials = new Map([
      [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE membership grant/u);

    state.accessAllowed = false;
    vi.mocked(transport.listProjectMembers).mockResolvedValue([
      owner(),
      {
        ...member(),
        workspace_role: "reader",
        project_role: null,
        role: "reader",
      },
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/inherited workspace access/u);

    expect(transport.removeProjectMember).not.toHaveBeenCalled();
    expect(state.account?.active).toBe(true);
  });

  it("rejects hidden workspace access on an otherwise exact direct field ACL", async () => {
    const { pool, transport } = retirementRecoveryHarness("membership-revoke");
    vi.mocked(transport.listProjectMembers).mockResolvedValue([
      owner(),
      {
        ...member(),
        workspace_role: "reader",
      },
    ]);

    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: retirementRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: new Map([
        [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
      ]),
      mode: "check",
    })).rejects.toThrow(/HTTP collaborator identity conflicts/u);

    expect(transport.removeProjectMember).not.toHaveBeenCalled();
  });

  it("refuses compensated project finalization when the exact private identity changes", async () => {
    const { pool, transport, state } = failureRecoveryHarness("project-create");
    const credentials = new Map([
      [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
    ]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE project create/u);

    state.accessAllowed = false;
    state.driftCompensatedProjectOnFinalRead = true;
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: failureRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/compensated Mergin project changed before DB finalization/u);

    expect(state.run?.status).toBe("SEALED");
    expect(state.finalizations).toEqual([]);
  });

  it.each(["membership-revoke", "account-disable"] as const)(
    "resumes an interrupted %s mutation while Rockdev is globally disabled",
    async (stage) => {
      const { pool, transport, state } = retirementRecoveryHarness(stage);
      const credentials = new Map([[TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }]]);
      await expect(new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest: retirementRecoveryManifest(HISTORICAL_OPERATOR_ID),
        operatorCredential: { login: "operator", password: "o".repeat(32) },
        accountCredentials: credentials,
        mode: "apply",
      })).rejects.toThrow(/injected failure after CE/u);

      expect(state.runStatus).toBe("SEALED");
      expect(state.operations.size).toBe(2);
      expect([...state.operations.values()].every(
        (operation) => operation.plannedBy === HISTORICAL_OPERATOR_ID,
      )).toBe(true);

      const report = await new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest: retirementRecoveryManifest(TOPOMARE_OPERATOR_ID),
        operatorCredential: { login: "operator", password: "o".repeat(32) },
        accountCredentials: credentials,
        mode: "apply",
      });

      expect(report.verified).toBe(true);
      expect(state.runStatus).toBe("DB_FINALIZED");
      expect(state.account.active).toBe(false);
      expect(state.memberPresent).toBe(false);
      expect(state.accountRow).toMatchObject({
        active: false,
        revocation_reason: "field account retired",
      });
      expect(state.membershipRow).toMatchObject({
        active: false,
        revocation_reason: "field assignment retired",
      });
      expect(state.projectRow).toMatchObject({
        enabled: false,
        disable_reason: "field project retired",
      });
      expect([...state.operations.values()].every(
        (operation) => operation.status === "DB_FINALIZED" && operation.outcome === "APPLIED",
      )).toBe(true);
      expect([...state.operations.values()].every(
        (operation) => operation.plannedBy === HISTORICAL_OPERATOR_ID,
      )).toBe(true);
      expect(state.verificationActors).toContain(TOPOMARE_OPERATOR_ID);
    },
  );

  it("refuses finalization when a revoked direct ACL reappears", async () => {
    const { pool, transport, state } = retirementRecoveryHarness("membership-revoke");
    const credentials = new Map([[TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }]]);
    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest: retirementRecoveryManifest(HISTORICAL_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/injected failure after CE membership revoke/u);

    const membershipOperation = state.operations.get(
      `membership:revoke:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
    )!;
    const baseAuditInventory = auditInventoryForTransport(transport);
    const auditInventory: MerginCeAuditInventory = {
      readSnapshot: vi.fn(async () => {
        const snapshot = await baseAuditInventory.readSnapshot();
        if (membershipOperation.status !== "CE_VERIFIED") return snapshot;
        return {
          ...snapshot,
          directAcls: [{
            upstream_project_id: PROJECT_ID,
            upstream_user_id: ACCOUNT_ID,
            username: accountUsername,
            email: accountEmail,
            user_active: false,
            user_is_admin: false,
            direct_project_role: "writer" as const,
          }],
        };
      }),
    };

    await expect(new MerginProvisioningService(
      pool,
      transport,
      auditInventory,
    ).run({
      manifest: retirementRecoveryManifest(TOPOMARE_OPERATOR_ID),
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: credentials,
      mode: "apply",
    })).rejects.toThrow(/direct ACL set, including inactive accounts, is not exact/u);

    expect(state.runStatus).toBe("SEALED");
    expect(state.memberPresent).toBe(false);
  });

  it.each([false, true])(
    "detects a latent direct ACL for a %s disabled-account reactivation state",
    async (reactivated) => {
      const { pool, transport, state } = retirementRecoveryHarness("membership-revoke");
      state.account = adminUser(reactivated);
      state.memberPresent = true;
      state.accountRow.active = false;
      state.accountRow.revocation_reason = "field account retired";
      state.projectRow.enabled = false;
      state.projectRow.disable_reason = "field project retired";
      state.membershipRow.active = false;
      state.membershipRow.revocation_reason = "field assignment retired";
      const auditInventory: MerginCeAuditInventory = {
        readSnapshot: vi.fn(async () => ({
          allAccounts: [
            {
              upstream_user_id: OPERATOR_ID,
              username: "operator",
              email: "operator@example.invalid",
              active: true,
              is_admin: true,
            },
            {
              upstream_user_id: ACCOUNT_ID,
              username: accountUsername,
              email: accountEmail,
              active: reactivated,
              is_admin: false,
            },
          ],
          managedAccounts: [{
            upstream_user_id: ACCOUNT_ID,
            username: accountUsername,
            email: accountEmail,
            active: reactivated,
            is_admin: false,
          }],
          activeAdmins: [{
            upstream_user_id: OPERATOR_ID,
            username: "operator",
            email: "operator@example.invalid",
            active: true,
            is_admin: true,
          }],
          projects: [{
            upstream_project_id: PROJECT_ID,
            name: "rockdev",
            workspace_id: 1 as const,
            creator_id: OPERATOR_ID,
            creator_username: "operator",
            latest_version: 0,
            public: false,
            removed: false,
            storage_present: true,
          }],
          directAcls: [
            {
              upstream_project_id: PROJECT_ID,
              upstream_user_id: ACCOUNT_ID,
              username: accountUsername,
              email: accountEmail,
              user_active: reactivated,
              user_is_admin: false,
              direct_project_role: "writer" as const,
            },
          ],
        })),
      };

      await expect(new MerginProvisioningService(
        pool,
        transport,
        auditInventory,
      ).run({
        manifest: retirementRecoveryManifest(TOPOMARE_OPERATOR_ID),
        operatorCredential: { login: "operator", password: "o".repeat(32) },
        accountCredentials: new Map([
          [TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }],
        ]),
        mode: "check",
      })).rejects.toThrow(/unapplied action/u);
      expect(transport.removeProjectMember).not.toHaveBeenCalled();
      expect(auditInventory.readSnapshot).toHaveBeenCalled();
    },
  );

  it("rejects a runtime database credential before contacting CE", async () => {
    const pool = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            current_user: "topomare_runtime",
            current_database: "topomare",
            migration_applied: true,
          },
        ],
      }),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/topomare_owner/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it("fails fast on a concurrent provisioning run before contacting CE", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          current_user: "topomare_owner",
          current_database: "topomare",
          migration_applied: true,
        },
      ],
    });
    const release = vi.fn();
    const lockQuery = vi.fn().mockResolvedValue({ rows: [{ acquired: false }] });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue({ query: lockQuery, release }),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/already holds the global lock/u);
    expect(prepareOperator).not.toHaveBeenCalled();
    expect(lockQuery).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith(false);
  });

  it("rejects an unauthorized Topomare operator before contacting CE", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
        return { rows: [{ enabled: true }] };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) {
        throw new Error("Mergin provisioner lacks effective rockdev.admin permission");
      }
      throw new Error("unexpected database query");
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
        new MerginProvisioningService(
          pool,
          transport,
          auditInventoryForTransport(transport),
        ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/rockdev\.admin/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it("rejects an incomplete database declaration before contacting CE", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
        return { rows: [{ enabled: true }] };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/FROM rockdev\.mergin_account_projections[\s\S]*provider_namespace/u.test(sql)) {
        return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [],
    });

    await expect(
      new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "apply",
      }),
    ).rejects.toThrow(/omits a database Mergin account projection/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it.each([
    { label: "missing", userRows: [] },
    {
      label: "suspended",
      userRows: [{
        id: TOPOMARE_ACCOUNT_ID,
        status: "SUSPENDED",
        can_launch: true,
        can_view: true,
      }],
    },
    {
      label: "ungranted",
      userRows: [{
        id: TOPOMARE_ACCOUNT_ID,
        status: "ACTIVE",
        can_launch: false,
        can_view: false,
      }],
    },
    {
      label: "deny-wins",
      userRows: [{
        id: TOPOMARE_ACCOUNT_ID,
        status: "ACTIVE",
        can_launch: true,
        can_view: false,
      }],
    },
  ])("rejects a $label active Topomare account before contacting CE", async ({ userRows }) => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
        return { rows: [{ enabled: true }] };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/FROM iam\.users/u.test(sql)) return { rows: userRows };
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const prepareOperator = vi.fn();
    const transport = { prepareOperator } as unknown as MerginProvisioningTransport;
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [],
    });

    await expect(
        new MerginProvisioningService(
          pool,
          transport,
          auditInventoryForTransport(transport),
        ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map([
          [TOPOMARE_ACCOUNT_ID, { password: "account-password" }],
        ]),
        mode: "apply",
      }),
    ).rejects.toThrow(/Topomare user/u);
    expect(prepareOperator).not.toHaveBeenCalled();
  });

  it("refuses to adopt an untracked upstream native-v0 project", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
        return { rows: [{ enabled: true }] };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/FROM iam\.users/u.test(sql)) {
        return {
          rows: [{
            id: TOPOMARE_ACCOUNT_ID,
            status: "ACTIVE",
            can_launch: true,
            can_view: true,
          }],
        };
      }
      if (/SELECT user_id::text\s+FROM rockdev\.mergin_account_projections/u.test(sql)) {
        return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      if (/FROM rockdev\.mergin_account_projections/u.test(sql) && /WHERE user_id/u.test(sql)) {
        return { rows: [{
          user_id: TOPOMARE_ACCOUNT_ID,
          provider_namespace: "mergin-test",
          upstream_user_id: String(ACCOUNT_ID),
          mergin_username: accountUsername,
          credential_secret_ref: "secret://mergin/test/account",
          provisioned_by_user_id: HISTORICAL_OPERATOR_ID,
          active: true,
          revocation_reason: null,
        }] };
      }
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn().mockResolvedValue(adminUser()),
      createAccount: vi.fn(),
      verifyAccountCredential: vi.fn(),
      disableAccount: vi.fn(),
      listManagedAccounts: vi.fn().mockResolvedValue([adminUser()]),
      listWorkspaceProjects: vi.fn().mockResolvedValue([project()]),
      readProject: vi.fn().mockResolvedValue(project()),
      createProject: vi.fn(),
      listProjectMembers: vi.fn(),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [],
        },
      ],
    });

    await expect(
      new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map([
          [TOPOMARE_ACCOUNT_ID, { password: "account-password" }],
        ]),
        mode: "dry-run",
      }),
    ).rejects.toThrow(/separately reviewed offline cleanup/u);
    expect(transport.createProject).not.toHaveBeenCalled();
    expect(transport.removeProjectMember).not.toHaveBeenCalled();
  });

  it.each([
    [
      "inherited workspace project access outside the declared collaborator set",
      () => [
        owner(),
        {
          id: 99,
          username: "workspace-reader",
          email: "workspace-reader@example.com",
          workspace_role: "reader" as const,
          project_role: null,
          role: "reader" as const,
        },
      ],
      /inherited workspace access/u,
    ],
    [
      "a redundant direct operator owner ACL",
      () => [directOwner()],
      /workspace-inherited/u,
    ],
  ])("rejects %s", async (_caseName, projectMembers, expectedError) => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
        return { rows: [{ enabled: true }] };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/SELECT id FROM rockdev\.mergin_projects/u.test(sql)) {
        return { rows: [{ id: "rockdev-field" }] };
      }
      if (/FROM rockdev\.mergin_projects WHERE id/u.test(sql)) {
        return { rows: [{
          id: "rockdev-field",
          provider_namespace: "mergin-test",
          upstream_project_id: PROJECT_ID,
          project_path: "field/rockdev",
          field_schema_version: "rockdev-field-v1",
          registrar_user_id: HISTORICAL_OPERATOR_ID,
          enabled: true,
          disable_reason: null,
        }] };
      }
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn(),
      createAccount: vi.fn(),
      verifyAccountCredential: vi.fn(),
      disableAccount: vi.fn(),
      listManagedAccounts: vi.fn().mockResolvedValue([]),
      listWorkspaceProjects: vi.fn().mockResolvedValue([project()]),
      readProject: vi.fn().mockResolvedValue(project()),
      createProject: vi.fn(),
      listProjectMembers: vi.fn().mockResolvedValue(projectMembers()),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [],
        },
      ],
    });

    await expect(
        new MerginProvisioningService(
          pool,
          transport,
          auditInventoryForTransport(transport),
        ).run({
        manifest,
        operatorCredential: { login: "operator", password: "operator-password" },
        accountCredentials: new Map(),
        mode: "check",
      }),
    ).rejects.toThrow(expectedError);
    expect(transport.addProjectMember).not.toHaveBeenCalled();
    expect(transport.removeProjectMember).not.toHaveBeenCalled();
  });

  it.each(["account", "nonmanaged-account", "inactive-admin", "project"] as const)(
    "rejects an undeclared CE %s before mutation",
    async (drift) => {
      const query = vi.fn(async (sql: string) => {
        if (/SELECT current_user/u.test(sql)) {
          return {
            rows: [{
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            }],
          };
        }
        if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
          return { rows: [{ enabled: true }] };
        }
        if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
        return { rows: [] };
      });
      const pool = {
        query,
        connect: vi.fn().mockResolvedValue(globalLockClient()),
      } as unknown as DatabasePool;
      const transport: MerginProvisioningTransport = {
        prepareOperator: vi.fn().mockResolvedValue({
          upstreamUserId: OPERATOR_ID,
          username: "operator",
          workspaceId: 3,
          token: ADMIN_TOKEN,
        }),
        readAccount: vi.fn(),
        createAccount: vi.fn(),
        verifyAccountCredential: vi.fn(),
        disableAccount: vi.fn(),
        listManagedAccounts: vi.fn().mockResolvedValue(
          drift === "account" ? [adminUser()] : [],
        ),
        listWorkspaceProjects: vi.fn().mockResolvedValue(
          drift === "project" ? [project()] : [],
        ),
        readProject: vi.fn(),
        createProject: vi.fn(),
        listProjectMembers: vi.fn(),
        addProjectMember: vi.fn(),
        removeProjectMember: vi.fn(),
      };
      const manifest = MerginProvisioningManifestSchema.parse({
        schemaVersion: 1,
        providerNamespace: "mergin-test",
        merginOrigin: "http://127.0.0.1:5000",
        databaseCredentialFile: "/tmp/database.json",
        ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
        operatorCredentialFile: "/tmp/operator.json",
        operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
        workspaceName: "field",
        accounts: [],
        projects: [],
      });

      const baseAuditInventory = auditInventoryForTransport(transport);
      const auditInventory: MerginCeAuditInventory = drift === "nonmanaged-account" || drift === "inactive-admin"
        ? {
            readSnapshot: vi.fn(async () => {
              const snapshot = await baseAuditInventory.readSnapshot();
              return {
                ...snapshot,
                allAccounts: [
                  ...snapshot.allAccounts,
                  {
                    upstream_user_id: 99,
                    username: drift === "inactive-admin" ? "retired-admin" : "untracked-user",
                    email: drift === "inactive-admin"
                      ? "retired-admin@example.com"
                      : "untracked-user@example.com",
                    active: drift !== "inactive-admin",
                    is_admin: drift === "inactive-admin",
                  },
                ],
              };
            }),
          }
        : baseAuditInventory;

      await expect(
        new MerginProvisioningService(
          pool,
          transport,
          auditInventory,
        ).run({
          manifest,
          operatorCredential: { login: "operator", password: "o".repeat(32) },
          accountCredentials: new Map(),
          mode: "apply",
        }),
      ).rejects.toThrow(
        /manifest omits or conflicts with a (?:managed )?Mergin CE account|Mergin CE administrator inventory, including inactive accounts, is not exact|manifest omits or conflicts with a Mergin CE workspace project/u,
      );
      expect(transport.createAccount).not.toHaveBeenCalled();
      expect(transport.createProject).not.toHaveBeenCalled();
    },
  );

  it("lets a successor admin check historical immutable provisioning evidence", async () => {
    const accountRow = {
      user_id: TOPOMARE_ACCOUNT_ID,
      provider_namespace: "mergin-test",
      upstream_user_id: String(ACCOUNT_ID),
      mergin_username: accountUsername,
      credential_secret_ref: "secret://mergin/test/account",
      provisioned_by_user_id: HISTORICAL_OPERATOR_ID,
      active: true,
      revocation_reason: null,
    };
    const projectRow = {
      id: "rockdev-field",
      provider_namespace: "mergin-test",
      upstream_project_id: PROJECT_ID,
      project_path: "field/rockdev",
      field_schema_version: "rockdev-field-v1",
      registrar_user_id: HISTORICAL_OPERATOR_ID,
      enabled: true,
      disable_reason: null,
    };
    const membershipRow = {
      project_id: "rockdev-field",
      user_id: TOPOMARE_ACCOUNT_ID,
      upstream_user_id: String(ACCOUNT_ID),
      mergin_username: accountUsername,
      role: "writer",
      granted_by_user_id: HISTORICAL_OPERATOR_ID,
      active: true,
      revocation_reason: null,
    };
    const query = vi.fn(async (sqlInput: string) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.includes("SELECT current_user")) {
        return { rows: [{
          current_user: "topomare_owner",
          current_database: "topomare",
          migration_applied: true,
        }] };
      }
      if (sql.includes("FROM iam.applications WHERE key = 'rockdev'")) {
        return { rows: [{ enabled: true }] };
      }
      if (sql.includes("require_mergin_provisioning_admin")) return { rows: [{}] };
      if (sql.includes("FROM iam.users")) {
        return { rows: [{
          id: TOPOMARE_ACCOUNT_ID,
          status: "ACTIVE",
          can_launch: true,
          can_view: true,
        }] };
      }
      if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_account_projections")) {
        return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      if (sql.startsWith("SELECT id FROM rockdev.mergin_projects")) {
        return { rows: [{ id: "rockdev-field" }] };
      }
      if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_project_memberships")) {
        return { rows: [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      if (sql.includes("FROM rockdev.mergin_account_projections") && sql.includes("WHERE user_id")) {
        return { rows: [accountRow] };
      }
      if (sql.includes("FROM rockdev.mergin_projects WHERE id")) return { rows: [projectRow] };
      if (sql.includes("FROM rockdev.mergin_project_memberships") && sql.includes("AND user_id")) {
        return { rows: [membershipRow] };
      }
      throw new Error(`unexpected successor query: ${sql}`);
    });
    const pool = {
      query,
      connect: vi.fn().mockResolvedValue(globalLockClient()),
    } as unknown as DatabasePool;
    const verifyAccountCredential = vi.fn();
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn().mockResolvedValue(adminUser()),
      createAccount: vi.fn(),
      verifyAccountCredential,
      disableAccount: vi.fn(),
      listManagedAccounts: vi.fn().mockResolvedValue([adminUser()]),
      listWorkspaceProjects: vi.fn().mockResolvedValue([project()]),
      readProject: vi.fn().mockResolvedValue(project()),
      createProject: vi.fn(),
      listProjectMembers: vi.fn().mockResolvedValue([owner(), member()]),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [{
        topomareUserId: TOPOMARE_ACCOUNT_ID,
        credentialFile: "/tmp/account.json",
        credentialSecretRef: "secret://mergin/test/account",
        state: "active",
        disableReason: null,
      }],
      projects: [{
        localProjectId: "rockdev-field",
        projectName: "rockdev",
        fieldSchemaVersion: "rockdev-field-v1",
        state: "active",
        disableReason: null,
        memberships: [{
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          role: "writer",
          state: "active",
          revokeReason: null,
        }],
      }],
    });

    const report = await new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest,
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: new Map([[TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }]]),
      mode: "check",
    });
    expect(report.actions).toEqual([]);
    expect(report.verified).toBe(true);
    expect(verifyAccountCredential).toHaveBeenCalledTimes(2);
    expect(transport.removeProjectMember).not.toHaveBeenCalled();
  });

  it("applies fresh CE identities before one disabled-first database registration", async () => {
    const events: string[] = [];
    let accountRow: Record<string, unknown> | null = null;
    let projectRow: Record<string, unknown> | null = null;
    let membershipRow: Record<string, unknown> | null = null;
    const ledgerRows: Array<Record<string, unknown>> = [];
    const query = vi.fn(async (sqlInput: string) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.includes("SELECT current_user")) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (sql.includes("FROM iam.applications WHERE key = 'rockdev'")) {
        return { rows: [{ enabled: true }] };
      }
      if (sql.includes("FROM rockdev.mergin_provisioning_runs") &&
          sql.includes("status <> 'DB_FINALIZED'")) {
        return { rows: [] };
      }
      if (sql.includes("verify_mergin_provisioning_operation")) return { rows: [{}] };
      if (sql.includes("verify_mergin_provisioning_run")) return { rows: [{}] };
      if (sql.includes("require_mergin_provisioning_admin")) return { rows: [{}] };
      if (sql.includes("FROM iam.users")) {
        return {
          rows: [{
            id: TOPOMARE_ACCOUNT_ID,
            status: "ACTIVE",
            can_launch: true,
            can_view: true,
          }],
        };
      }
      if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_account_projections")) {
        return { rows: accountRow === null ? [] : [{ user_id: TOPOMARE_ACCOUNT_ID }] };
      }
      if (sql.startsWith("SELECT id FROM rockdev.mergin_projects")) {
        return { rows: projectRow === null ? [] : [{ id: "rockdev-field" }] };
      }
      if (sql.startsWith("SELECT user_id::text FROM rockdev.mergin_project_memberships")) {
        return {
          rows: membershipRow === null ? [] : [{ user_id: TOPOMARE_ACCOUNT_ID }],
        };
      }
      if (sql.includes("FROM rockdev.mergin_account_projections") && sql.includes("WHERE user_id")) {
        return { rows: accountRow === null ? [] : [accountRow] };
      }
      if (sql.includes("FROM rockdev.mergin_projects WHERE id")) {
        return { rows: projectRow === null ? [] : [projectRow] };
      }
      if (sql.includes("FROM rockdev.mergin_project_memberships") && sql.includes("AND user_id")) {
        return { rows: membershipRow === null ? [] : [membershipRow] };
      }
      throw new Error(`unexpected pool query: ${sql}`);
    });
    const ledgerClientQuery = vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [] };
      }
      if (sql.includes("FROM rockdev.mergin_provisioning_runs") && sql.includes("FOR UPDATE")) {
        return { rows: [] };
      }
      if (sql.includes("begin_mergin_provisioning_run")) return { rows: [{ run_id: 31 }] };
      if (sql.includes("plan_mergin_provisioning_operation")) {
        ledgerRows.push({
          id: ledgerRows.length + 41,
          operation_key: values?.[1],
          operation_type: values?.[2],
          intent: values?.[3],
          status: "PLANNED",
          outcome: null,
        });
        return { rows: [{ operation_id: ledgerRows.length + 40 }] };
      }
      if (sql.includes("seal_mergin_provisioning_run")) return { rows: [{}] };
      if (sql.includes("FROM rockdev.mergin_provisioning_operations")) {
        return { rows: [...ledgerRows].sort((left, right) =>
          String(left.operation_key).localeCompare(String(right.operation_key)),
        ) };
      }
      throw new Error(`unexpected ledger query: ${sql}`);
    });
    const clientQuery = vi.fn(async (sqlInput: string, values?: unknown[]) => {
      const sql = sqlInput.replace(/\s+/gu, " ").trim();
      if (sql.startsWith("BEGIN") || sql.startsWith("SELECT pg_advisory_xact_lock")) {
        return { rows: [] };
      }
      if (sql.includes("SELECT EXISTS") && sql.includes("mergin_account_projections")) {
        return { rows: [{ exists: accountRow !== null }] };
      }
      if (sql.includes("SELECT EXISTS") && sql.includes("mergin_project_memberships")) {
        return { rows: [{ exists: membershipRow !== null }] };
      }
      if (sql.includes("SELECT EXISTS") && sql.includes("mergin_projects")) {
        return { rows: [{ exists: projectRow !== null }] };
      }
      if (sql.includes("apply_mergin_account_projection")) {
        events.push("database.account.project");
        accountRow = {
          user_id: TOPOMARE_ACCOUNT_ID,
          provider_namespace: "mergin-test",
          upstream_user_id: String(ACCOUNT_ID),
          mergin_username: accountUsername,
          credential_secret_ref: "secret://mergin/test/account",
          provisioned_by_user_id: TOPOMARE_OPERATOR_ID,
          active: true,
          revocation_reason: null,
        };
        return { rows: [{ mergin_username: accountUsername }] };
      }
      if (sql.includes("register_mergin_project")) {
        events.push("database.project.register");
        expect(values?.[7]).toBe(false);
        projectRow = {
          id: "rockdev-field",
          provider_namespace: "mergin-test",
          upstream_project_id: PROJECT_ID,
          project_path: "field/rockdev",
          field_schema_version: "rockdev-field-v1",
          registrar_user_id: TOPOMARE_OPERATOR_ID,
          enabled: false,
          disable_reason: null,
        };
        return { rows: [{ project_id: "rockdev-field" }] };
      }
      if (sql.includes("apply_mergin_project_membership")) {
        events.push("database.membership.grant");
        membershipRow = {
          project_id: "rockdev-field",
          user_id: TOPOMARE_ACCOUNT_ID,
          upstream_user_id: String(ACCOUNT_ID),
          mergin_username: accountUsername,
          role: "writer",
          granted_by_user_id: TOPOMARE_OPERATOR_ID,
          active: true,
          revocation_reason: null,
        };
        return { rows: [{ mergin_username: accountUsername }] };
      }
      if (sql.includes("activate_mergin_project")) {
        events.push("database.project.activate");
        projectRow = { ...projectRow, enabled: true };
        return { rows: [{ activate_mergin_project: "rockdev-field" }] };
      }
      if (sql.includes("finalize_mergin_provisioning_run")) return { rows: [{}] };
      if (sql === "COMMIT") {
        events.push("database.commit");
        return { rows: [] };
      }
      if (sql === "ROLLBACK") return { rows: [] };
      throw new Error(`unexpected client query: ${sql}`);
    });
    const release = vi.fn();
    const lockClient = globalLockClient();
    const pool = {
      query,
      connect: vi.fn()
        .mockResolvedValueOnce(lockClient)
        .mockResolvedValueOnce({ query: ledgerClientQuery, release: vi.fn() })
        .mockResolvedValueOnce({ query: clientQuery, release }),
    } as unknown as DatabasePool;
    let accountExists = false;
    let projectExists = false;
    let memberExists = false;
    const accountIdentity = adminUser() as ReturnType<typeof adminUser> & Record<string, unknown>;
    const projectIdentity = project() as Record<string, unknown>;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn(async () => accountExists ? accountIdentity as never : null),
      createAccount: vi.fn(async () => {
        events.push("upstream.account.create");
        accountExists = true;
        return accountIdentity as never;
      }),
      verifyAccountCredential: vi.fn(async () => {
        events.push("upstream.account.verify");
      }),
      disableAccount: vi.fn(),
      listManagedAccounts: vi.fn(async () => accountExists ? [accountIdentity as never] : []),
      listWorkspaceProjects: vi.fn(async () => projectExists ? [projectIdentity as never] : []),
      readProject: vi.fn(async () => projectExists ? projectIdentity as never : null),
      createProject: vi.fn(async () => {
        events.push("upstream.project.create");
        projectExists = true;
        return projectIdentity as never;
      }),
      listProjectMembers: vi.fn(async () =>
        (memberExists ? [owner(), member()] : [owner()]) as never,
      ),
      addProjectMember: vi.fn(async () => {
        events.push("upstream.membership.grant");
        memberExists = true;
        return member() as never;
      }),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [
            {
              topomareUserId: TOPOMARE_ACCOUNT_ID,
              role: "writer",
              state: "active",
              revokeReason: null,
            },
          ],
        },
      ],
    });

    const report = await new MerginProvisioningService(
      pool,
      transport,
      auditInventoryForTransport(transport),
    ).run({
      manifest,
      operatorCredential: { login: "operator", password: "o".repeat(32) },
      accountCredentials: new Map([[TOPOMARE_ACCOUNT_ID, { password: "a".repeat(32) }]]),
      mode: "apply",
    });

    expect(report.verified).toBe(true);
    expect(events).toEqual([
      "upstream.account.create",
      "upstream.account.verify",
      "upstream.project.create",
      "upstream.membership.grant",
      "upstream.account.verify",
      "database.account.project",
      "database.project.register",
      "database.membership.grant",
      "database.project.activate",
      "database.commit",
      "upstream.account.verify",
    ]);
    expect(release).toHaveBeenCalledOnce();
    expect(lockClient.release).toHaveBeenCalledWith(false);
  });

  it("keeps dry-run read-only and reports missing upstream and database identities", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT current_user/u.test(sql)) {
        return {
          rows: [
            {
              current_user: "topomare_owner",
              current_database: "topomare",
              migration_applied: true,
            },
          ],
        };
      }
      if (/FROM iam\.applications WHERE key = 'rockdev'/u.test(sql)) {
        return { rows: [{ enabled: true }] };
      }
      if (/require_mergin_provisioning_admin/u.test(sql)) return { rows: [{}] };
      if (/FROM iam\.users/u.test(sql)) {
        return {
          rows: [{
            id: TOPOMARE_ACCOUNT_ID,
            status: "ACTIVE",
            can_launch: true,
            can_view: true,
          }],
        };
      }
      if (/SELECT/u.test(sql)) return { rows: [] };
      throw new Error("dry-run attempted a database mutation");
    });
    const lockClient = globalLockClient();
    const connect = vi.fn().mockResolvedValue(lockClient);
    const pool = { query, connect } as unknown as DatabasePool;
    const transport: MerginProvisioningTransport = {
      prepareOperator: vi.fn().mockResolvedValue({
        upstreamUserId: OPERATOR_ID,
        username: "operator",
        workspaceId: 3,
        token: ADMIN_TOKEN,
      }),
      readAccount: vi.fn().mockResolvedValue(null),
      createAccount: vi.fn(),
      verifyAccountCredential: vi.fn(),
      disableAccount: vi.fn(),
      listManagedAccounts: vi.fn().mockResolvedValue([]),
      listWorkspaceProjects: vi.fn().mockResolvedValue([]),
      readProject: vi.fn().mockResolvedValue(null),
      createProject: vi.fn(),
      listProjectMembers: vi.fn(),
      addProjectMember: vi.fn(),
      removeProjectMember: vi.fn(),
    };
    const manifest = MerginProvisioningManifestSchema.parse({
      schemaVersion: 1,
      providerNamespace: "mergin-test",
      merginOrigin: "http://127.0.0.1:5000",
      databaseCredentialFile: "/tmp/database.json",
      ceAuditDatabaseCredentialFile: "/tmp/ce-audit-database.json",
      operatorCredentialFile: "/tmp/operator.json",
      operatorTopomareUserId: TOPOMARE_OPERATOR_ID,
      workspaceName: "field",
      accounts: [
        {
          topomareUserId: TOPOMARE_ACCOUNT_ID,
          credentialFile: "/tmp/account.json",
          credentialSecretRef: "secret://mergin/test/account",
          state: "active",
          disableReason: null,
        },
      ],
      projects: [
        {
          localProjectId: "rockdev-field",
          projectName: "rockdev",
          fieldSchemaVersion: "rockdev-field-v1",
          state: "active",
          disableReason: null,
          memberships: [
            {
              topomareUserId: TOPOMARE_ACCOUNT_ID,
              role: "writer",
              state: "active",
              revokeReason: null,
            },
          ],
        },
      ],
    });
      const report = await new MerginProvisioningService(
        pool,
        transport,
        auditInventoryForTransport(transport),
      ).run({
      manifest,
      operatorCredential: { login: "operator", password: "operator-password" },
      accountCredentials: new Map([
        [TOPOMARE_ACCOUNT_ID, { password: "account-password" }],
      ]),
      mode: "dry-run",
    });

    expect(report.verified).toBe(false);
    expect(report.actions).toEqual([
      `database.account.project:${TOPOMARE_ACCOUNT_ID}`,
      `database.membership.grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
      "database.project.activate:rockdev-field",
      "database.project.register:rockdev-field",
      `upstream.account.create:${TOPOMARE_ACCOUNT_ID}`,
      `upstream.membership.grant:rockdev-field:${TOPOMARE_ACCOUNT_ID}`,
      "upstream.project.create:rockdev-field",
    ]);
    expect(transport.createAccount).not.toHaveBeenCalled();
    expect(transport.createProject).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledOnce();
    expect(lockClient.release).toHaveBeenCalledWith(false);
  });
});
