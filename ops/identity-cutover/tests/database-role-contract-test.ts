import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { Pool } from "pg";
import { z } from "zod";
import { runIdentityLedgerImport } from "../../../packages/migration-tools/src/identity-ledger-importer.js";
import {
  publicKeySpkiSha256,
  signLedger,
} from "../../../packages/migration-tools/src/signature.js";

const ExpectedDatabaseName = "topomare_identity_role_contract_test";
const RoleNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/u);
const PostgreSqlUrlSchema = z
  .string()
  .url()
  .refine((value) => ["postgres:", "postgresql:"].includes(new URL(value).protocol));

const environment = z
  .object({
    TOPOMARE_IDENTITY_ROLE_CONTRACT_PHASE: z.enum(["before-revoke", "after-revoke"]),
    TOPOMARE_IDENTITY_ROLE_CONTRACT_TEST_DISPOSABLE: z.literal("1"),
    TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL: PostgreSqlUrlSchema,
    TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL: PostgreSqlUrlSchema,
    TOPOMARE_RUNTIME_DATABASE_URL: PostgreSqlUrlSchema,
    TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE: RoleNameSchema,
    TOPOMARE_RUNTIME_DATABASE_ROLE: RoleNameSchema,
  })
  .parse(process.env);

const adminUrl = environment.TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL;
const importerUrl = environment.TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL;
const runtimeUrl = environment.TOPOMARE_RUNTIME_DATABASE_URL;
const importerRole = environment.TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE;
const runtimeRole = environment.TOPOMARE_RUNTIME_DATABASE_ROLE;

validateDisposableUrl(adminUrl, undefined);
validateDisposableUrl(importerUrl, importerRole);
validateDisposableUrl(runtimeUrl, runtimeRole);
assert.notEqual(importerRole, runtimeRole);

const protectedTables = [
  {
    name: "iam.identity_migration_ledgers",
    update: "UPDATE iam.identity_migration_ledgers SET row_count = row_count WHERE false",
  },
  {
    name: "iam.piwigo_user_links",
    update: "UPDATE iam.piwigo_user_links SET created_at = created_at WHERE false",
  },
  {
    name: "iam.wabp_identity_links",
    update: "UPDATE iam.wabp_identity_links SET created_at = created_at WHERE false",
  },
] as const;

interface RoleStateRow {
  current_role_name: string;
  session_role_name: string;
  rolcanlogin: boolean;
  rolsuper: boolean;
  rolinherit: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  owns_protected_table: boolean;
  dangerous_membership: boolean;
}

async function main(): Promise<void> {
  if (environment.TOPOMARE_IDENTITY_ROLE_CONTRACT_PHASE === "before-revoke") {
    await beforeRevoke();
  } else {
    await afterRevoke();
  }
}

async function beforeRevoke(): Promise<void> {
  const admin = new Pool({ connectionString: adminUrl });
  const importer = new Pool({ connectionString: importerUrl });
  const runtime = new Pool({ connectionString: runtimeUrl });
  try {
    await assertDatabase(admin);
    await assertRestrictedLogin(importer, importerRole, true, false);
    await assertRestrictedLogin(runtime, runtimeRole, true, true);
    await assertImporterPrivileges(admin);
    await assertRuntimeReadOnly(runtime);

    const operatorUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
    const issuer = "https://accounts.topomare.test/realms/topomare";
    const piwigoNamespace = "topomare-piwigo-role-contract-test";
    const wabpNamespace = "topomare-wabp-role-contract-test";
    const composition = {
      captureEpochSha256: "9".repeat(64),
      operatorMappingSha256: "d".repeat(64),
      reconciliationReportSha256: "e".repeat(64),
      joinToken: {
        algorithm: "HMAC-SHA-256" as const,
        domain: "topomare.identity-migration.wabp-piwigo-join.v1" as const,
      },
    };
    const ledgerInput = {
      version: 2 as const,
      issuer,
      providerNamespaces: {
        oidc: issuer,
        piwigo: piwigoNamespace,
        wabp: wabpNamespace,
      },
      generatedAt: "2026-08-17T10:00:00+00:00",
      operatorConsoleOwnerTopomareUserId: operatorUserId,
      rows: [{
        topomareUserId: operatorUserId,
        displayName: "Identity role contract operator",
        locale: "en",
        accountState: "ACTIVE" as const,
        oidcIdentity: {
          providerNamespace: issuer,
          providerSubject: "identity-role-contract-operator",
        },
        piwigoIdentity: {
          providerNamespace: piwigoNamespace,
          providerSubject: 2,
        },
        wabpIdentities: [{
          providerNamespace: wabpNamespace,
          providerSubject: "cm4rolecontract0001abcdefghi",
        }],
        wabpScopeLinks: [],
        grants: [
          { applicationKey: "gallery", roleKey: "viewer" },
          { applicationKey: "operator-console", roleKey: "platform-operator" },
        ],
      }],
      evidenceDigests: {
        oidcEnrollment: "c".repeat(64),
        piwigo: "a".repeat(64),
        wabp: "b".repeat(64),
      },
      composition,
    };
    const keys = generateKeyPairSync("ed25519");
    const signatureInput = signLedger(
      ledgerInput,
      keys.privateKey,
      "identity-role-contract-test-key",
    );
    const publicKey = keys.publicKey;
    const rawInput = {
      ledgerInput,
      signatureInput,
      publicKey,
      expectationsInput: {
        schemaVersion: 1,
        expectedIssuer: ledgerInput.issuer,
        expectedKeyId: signatureInput.keyId,
        expectedPublicKeySpkiSha256: publicKeySpkiSha256(publicKey),
        expectedEvidenceDigests: ledgerInput.evidenceDigests,
        expectedProviderNamespaces: {
          piwigo: ledgerInput.providerNamespaces.piwigo,
          wabp: ledgerInput.providerNamespaces.wabp,
        },
        expectedComposition: {
          operatorConsoleOwnerTopomareUserId: operatorUserId,
          ...composition,
        },
      },
    };

    const dryRun = await runIdentityLedgerImport({
      pool: importer,
      ...rawInput,
      mode: "dry-run",
    });
    assert.equal(dryRun.outcome, "planned");
    const applied = await runIdentityLedgerImport({
      pool: importer,
      ...rawInput,
      mode: "apply",
      expectedPlanSha256: dryRun.planSha256,
    });
    assert.equal(applied.outcome, "applied");

    const state = await runtime.query<{
      receipts: string;
      piwigo_links: string;
      wabp_links: string;
    }>(`
      SELECT
        (SELECT count(*)::text FROM iam.identity_migration_ledgers) AS receipts,
        (SELECT count(*)::text FROM iam.piwigo_user_links) AS piwigo_links,
        (SELECT count(*)::text FROM iam.wabp_identity_links) AS wabp_links
    `);
    assert.deepEqual(state.rows[0], {
      receipts: "1",
      piwigo_links: "1",
      wabp_links: "1",
    });
    await assertRuntimeMutationDenied(runtime);
  } finally {
    await Promise.allSettled([admin.end(), importer.end(), runtime.end()]);
  }
  process.stdout.write("restricted identity importer and runtime ACL contract passed\n");
}

async function afterRevoke(): Promise<void> {
  const admin = new Pool({ connectionString: adminUrl });
  const runtime = new Pool({ connectionString: runtimeUrl });
  try {
    await assertDatabase(admin);
    const state = await admin.query<{
      rolcanlogin: boolean;
      memberships: string;
      active_sessions: string;
      has_iam_usage: boolean;
      has_audit_usage: boolean;
      has_protected_access: boolean;
      has_import_access: boolean;
      has_audit_access: boolean;
      has_sequence_access: boolean;
    }>(`
      SELECT
        roles.rolcanlogin,
        (
          SELECT count(*)::text
          FROM pg_auth_members
          WHERE roleid = roles.oid OR member = roles.oid
        ) AS memberships,
        (
          SELECT count(*)::text
          FROM pg_stat_activity
          WHERE usename = roles.rolname
        ) AS active_sessions,
        has_schema_privilege(roles.rolname, 'iam', 'USAGE') AS has_iam_usage,
        has_schema_privilege(roles.rolname, 'audit', 'USAGE') AS has_audit_usage,
        has_table_privilege(roles.rolname, 'iam.identity_migration_ledgers', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.piwigo_user_links', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.wabp_identity_links', 'SELECT')
          AS has_protected_access,
        has_table_privilege(roles.rolname, 'iam.principals', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.users', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.external_identities', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.group_memberships', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.roles', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.role_permissions', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.role_grants', 'SELECT')
          OR has_table_privilege(roles.rolname, 'iam.permission_overrides', 'SELECT')
          AS has_import_access,
        has_table_privilege(roles.rolname, 'audit.events', 'SELECT')
          AS has_audit_access,
        has_sequence_privilege(roles.rolname, 'audit.events_id_seq', 'USAGE')
          AS has_sequence_access
      FROM pg_roles AS roles
      WHERE roles.rolname = $1
    `, [importerRole]);
    assert.deepEqual(state.rows[0], {
      rolcanlogin: false,
      memberships: "0",
      active_sessions: "0",
      has_iam_usage: false,
      has_audit_usage: false,
      has_protected_access: false,
      has_import_access: false,
      has_audit_access: false,
      has_sequence_access: false,
    });

    const disabledImporter = new Pool({ connectionString: importerUrl });
    try {
      await assert.rejects(
        disabledImporter.query("SELECT 1"),
        (error: unknown) =>
          isDatabaseError(error) && ["28000", "28P01"].includes(error.code),
      );
    } finally {
      await disabledImporter.end().catch(() => undefined);
    }

    await assertRestrictedLogin(runtime, runtimeRole, true, true);
    await assertRuntimeReadOnly(runtime);
    await assertRuntimeMutationDenied(runtime);
  } finally {
    await Promise.allSettled([admin.end(), runtime.end()]);
  }
  process.stdout.write("identity importer NOLOGIN revocation contract passed\n");
}

async function assertDatabase(pool: Pool): Promise<void> {
  const result = await pool.query<{ database_name: string }>(
    "SELECT current_database() AS database_name",
  );
  assert.equal(result.rows[0]?.database_name, ExpectedDatabaseName);
}

async function assertRestrictedLogin(
  pool: Pool,
  expectedRole: string,
  expectedCanLogin: boolean,
  expectedInherit: boolean,
): Promise<void> {
  const result = await pool.query<RoleStateRow>(`
    SELECT
      current_user AS current_role_name,
      session_user AS session_role_name,
      roles.rolcanlogin,
      roles.rolsuper,
      roles.rolinherit,
      roles.rolcreatedb,
      roles.rolcreaterole,
      roles.rolreplication,
      roles.rolbypassrls,
      EXISTS (
        SELECT 1
        FROM pg_class AS relations
        JOIN pg_namespace AS namespaces ON namespaces.oid = relations.relnamespace
        WHERE relations.relowner = roles.oid
          AND (namespaces.nspname, relations.relname) IN (
            ('iam', 'identity_migration_ledgers'),
            ('iam', 'piwigo_user_links'),
            ('iam', 'wabp_identity_links')
          )
      ) AS owns_protected_table,
      EXISTS (
        SELECT 1
        FROM pg_roles AS dangerous
        WHERE dangerous.rolsuper
          AND pg_has_role(roles.oid, dangerous.oid, 'MEMBER')
      ) AS dangerous_membership
    FROM pg_roles AS roles
    WHERE roles.rolname = current_user
  `);
  assert.deepEqual(result.rows[0], {
    current_role_name: expectedRole,
    session_role_name: expectedRole,
    rolcanlogin: expectedCanLogin,
    rolsuper: false,
    rolinherit: expectedInherit,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    owns_protected_table: false,
    dangerous_membership: false,
  });
}

async function assertImporterPrivileges(admin: Pool): Promise<void> {
  const result = await admin.query<{ acl_matches: boolean }>(`
    SELECT
      has_schema_privilege($1, 'iam', 'USAGE')
      AND has_schema_privilege($1, 'audit', 'USAGE')
      AND has_table_privilege($1, 'iam.identity_migration_ledgers', 'SELECT')
      AND has_table_privilege($1, 'iam.identity_migration_ledgers', 'INSERT')
      AND has_table_privilege($1, 'iam.identity_migration_ledgers', 'UPDATE')
      AND NOT has_table_privilege($1, 'iam.identity_migration_ledgers', 'DELETE')
      AND NOT has_table_privilege($1, 'iam.identity_migration_ledgers', 'TRUNCATE')
      AND has_table_privilege($1, 'iam.piwigo_user_links', 'SELECT')
      AND has_table_privilege($1, 'iam.piwigo_user_links', 'INSERT')
      AND NOT has_table_privilege($1, 'iam.piwigo_user_links', 'UPDATE')
      AND NOT has_table_privilege($1, 'iam.piwigo_user_links', 'DELETE')
      AND NOT has_table_privilege($1, 'iam.piwigo_user_links', 'TRUNCATE')
      AND has_table_privilege($1, 'iam.wabp_identity_links', 'SELECT')
      AND has_table_privilege($1, 'iam.wabp_identity_links', 'INSERT')
      AND NOT has_table_privilege($1, 'iam.wabp_identity_links', 'UPDATE')
      AND NOT has_table_privilege($1, 'iam.wabp_identity_links', 'DELETE')
      AND NOT has_table_privilege($1, 'iam.wabp_identity_links', 'TRUNCATE')
      AND has_table_privilege($1, 'iam.group_memberships', 'SELECT')
      AS acl_matches
  `, [importerRole]);
  assert.equal(result.rows[0]?.acl_matches, true);
}

async function assertRuntimeReadOnly(runtime: Pool): Promise<void> {
  for (const table of protectedTables) {
    await runtime.query(`SELECT count(*) FROM ${table.name}`);
  }
}

async function assertRuntimeMutationDenied(runtime: Pool): Promise<void> {
  for (const table of protectedTables) {
    const statements = [
      `INSERT INTO ${table.name} DEFAULT VALUES`,
      table.update,
      `DELETE FROM ${table.name} WHERE false`,
      `TRUNCATE ${table.name}`,
    ];
    for (const statement of statements) {
      await assert.rejects(
        runtime.query(statement),
        (error: unknown) => isDatabaseError(error) && error.code === "42501",
        `${statement} must fail with insufficient_privilege`,
      );
    }
  }
}

function validateDisposableUrl(value: string, expectedRole: string | undefined): void {
  const parsed = new URL(value);
  assert.ok(["postgres:", "postgresql:"].includes(parsed.protocol));
  assert.ok(["127.0.0.1", "localhost"].includes(parsed.hostname));
  assert.equal(parsed.pathname, `/${ExpectedDatabaseName}`);
  if (expectedRole !== undefined) {
    assert.equal(decodeURIComponent(parsed.username), expectedRole);
  }
}

function isDatabaseError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown failure";
  process.stderr.write(`identity database role contract failed: ${message}\n`);
  process.exitCode = 1;
});
