import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  runIdentityLedgerImport,
  type IdentityLedgerImportError,
} from "../src/identity-ledger-importer.js";
import { publicKeySpkiSha256 } from "../src/signature.js";

const databaseUrl = process.env.TOPOMARE_MIGRATION_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("identity ledger migration and real PostgreSQL importer", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const fixtureBase = new URL("./fixtures/", import.meta.url);
  let rawInput: {
    ledgerInput: unknown;
    signatureInput: unknown;
    publicKey: Buffer;
    expectationsInput: unknown;
  };
  let ledgerDigest: string;
  let userId: string;
  let dryRunPlanSha256: string;
  let appliedAuditEventId: string;

  beforeAll(async () => {
    if (process.env.TOPOMARE_MIGRATION_TEST_DISPOSABLE !== "1") {
      throw new Error("identity migration integration requires disposable-database sentinel");
    }
    const parsedUrl = new URL(databaseUrl!);
    if (
      parsedUrl.pathname !== "/topomare_identity_migration_test" ||
      !["127.0.0.1", "localhost"].includes(parsedUrl.hostname)
    ) {
      throw new Error(
        "identity migration integration requires the exact local disposable identity DB",
      );
    }
    const safety = await pool.query<{
      database_name: string;
      receipts: string;
      piwigo_links: string;
      wabp_links: string;
      users: string;
      external_identities: string;
      web_sessions: string;
      ledger_grants: string;
      migrations_recorded: boolean;
    }>(`
      SELECT
        current_database() AS database_name,
        (SELECT count(*)::text FROM iam.identity_migration_ledgers) AS receipts,
        (SELECT count(*)::text FROM iam.piwigo_user_links) AS piwigo_links,
        (SELECT count(*)::text FROM iam.wabp_identity_links) AS wabp_links,
        (SELECT count(*)::text FROM iam.users) AS users,
        (SELECT count(*)::text FROM iam.external_identities) AS external_identities,
        (SELECT count(*)::text FROM iam.web_sessions) AS web_sessions,
        (
          SELECT count(*)::text
          FROM iam.role_grants
          WHERE source LIKE 'identity-ledger:%'
        ) AS ledger_grants,
        2 = (
          SELECT count(*)
          FROM platform.schema_migrations
          WHERE version IN (
            '015_identity_ledger_application.sql',
            '016_identity_ledger_composition_receipts.sql'
          )
        ) AS migrations_recorded
    `);
    expect(safety.rows[0]).toEqual({
      database_name: "topomare_identity_migration_test",
      receipts: "0",
      piwigo_links: "0",
      wabp_links: "0",
      users: "0",
      external_identities: "0",
      web_sessions: "0",
      ledger_grants: "0",
      migrations_recorded: true,
    });

    const ledgerInput = JSON.parse(
      await readFile(new URL("identity-ledger-cuid-v2.json", fixtureBase), "utf8"),
    ) as {
      issuer: string;
      providerNamespaces: { piwigo: string; wabp: string };
      evidenceDigests: { oidcEnrollment: string; piwigo: string; wabp: string };
      operatorConsoleOwnerTopomareUserId: string;
      composition: {
        captureEpochSha256: string;
        operatorMappingSha256: string;
        reconciliationReportSha256: string;
        joinToken: { algorithm: "HMAC-SHA-256"; domain: string };
      };
      rows: Array<{ topomareUserId: string }>;
    };
    const signatureInput = JSON.parse(
      await readFile(new URL("identity-ledger-cuid-v2.signature.json", fixtureBase), "utf8"),
    ) as { keyId: string; contentSha256: string };
    const publicKey = await readFile(
      new URL("identity-ledger-cuid-v2.public.pem", fixtureBase),
    );
    rawInput = {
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
          operatorConsoleOwnerTopomareUserId:
            ledgerInput.operatorConsoleOwnerTopomareUserId,
          ...ledgerInput.composition,
        },
      },
    };
    ledgerDigest = signatureInput.contentSha256;
    userId = ledgerInput.rows[0]!.topomareUserId;

    const dryRun = await runIdentityLedgerImport({
      pool,
      ...rawInput,
      mode: "dry-run",
    });
    dryRunPlanSha256 = dryRun.planSha256;
    const afterDryRun = await pool.query<{ users: string; receipts: string }>(`
      SELECT
        (SELECT count(*)::text FROM iam.users WHERE id = $1) AS users,
        (SELECT count(*)::text FROM iam.identity_migration_ledgers) AS receipts
    `, [userId]);
    expect(afterDryRun.rows[0]).toEqual({ users: "0", receipts: "0" });

    const applied = await runIdentityLedgerImport({
      pool,
      ...rawInput,
      mode: "apply",
      expectedPlanSha256: dryRun.planSha256,
    });
    expect(applied.outcome).toBe("applied");
    appliedAuditEventId = applied.auditEventId!;

    const replayed = await runIdentityLedgerImport({
      pool,
      ...rawInput,
      mode: "apply",
      expectedPlanSha256: dryRun.planSha256,
    });
    expect(replayed).toMatchObject({
      outcome: "replayed",
      planSha256: dryRun.planSha256,
      auditEventId: applied.auditEventId,
    });

    const verifiedAudit = await pool.query<{ id: string }>(`
      INSERT INTO audit.events (actor_service, action, target_type, target_id)
      VALUES ($1, $2, $3, $4)
      RETURNING id::text AS id
    `, [
      "identity-ledger-migration-test",
      "iam.identity-projection.created",
      "iam.wabp-identity-link",
      "cm4waidentity0002abcdefghij",
    ]);
    await pool.query(`
      INSERT INTO iam.wabp_identity_links (
        provider_namespace,
        provider_subject,
        user_id,
        provenance,
        ledger_content_sha256,
        created_audit_event_id
      ) VALUES ($1, $2, $3, 'VERIFIED', NULL, $4)
    `, [
      "topomare-wabp-production",
      "cm4waidentity0002abcdefghij",
      userId,
      verifiedAudit.rows[0]!.id,
    ]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("executes locked dry-run rollback, approved first apply, and exact replay", async () => {
    const state = await pool.query<{
      ledger_version: number;
      users: string;
      piwigo_links: string;
      wabp_links: string;
      audit_id: string;
    }>(`
      SELECT
        ledgers.ledger_version,
        (SELECT count(*)::text FROM iam.users WHERE id = $1) AS users,
        (SELECT count(*)::text FROM iam.piwigo_user_links WHERE user_id = $1) AS piwigo_links,
        (SELECT count(*)::text FROM iam.wabp_identity_links WHERE user_id = $1) AS wabp_links,
        ledgers.applied_audit_event_id::text AS audit_id
      FROM iam.identity_migration_ledgers AS ledgers
      WHERE singleton_slot = 1
    `, [userId]);
    expect(state.rows[0]).toEqual({
      ledger_version: 2,
      users: "1",
      piwigo_links: "1",
      wabp_links: "2",
      audit_id: appliedAuditEventId,
    });
  });

  it("enforces the reviewed plan hash inside the locked apply transaction", async () => {
    await expect(runIdentityLedgerImport({
      pool,
      ...rawInput,
      mode: "apply",
      expectedPlanSha256: "0".repeat(64),
    })).rejects.toMatchObject({ code: "PLAN_APPROVAL_MISMATCH" });
  });

  it("detects an actual undeclared deterministic-source grant", async () => {
    const inserted = await pool.query<{ id: string }>(`
      INSERT INTO iam.role_grants (principal_id, role_id, effect, source)
      SELECT $1, roles.id, 'ALLOW', $2
      FROM iam.roles AS roles
      WHERE roles.application_key = 'gallery' AND roles.key = 'contributor'
      RETURNING id::text AS id
    `, [userId, `identity-ledger:${ledgerDigest}`]);
    const grantId = inserted.rows[0]!.id;
    try {
      await expect(runIdentityLedgerImport({
        pool,
        ...rawInput,
        mode: "dry-run",
      })).rejects.toMatchObject({ code: "GRANT_CONFLICT" } satisfies Partial<IdentityLedgerImportError>);
    } finally {
      await pool.query("DELETE FROM iam.role_grants WHERE id = $1", [grantId]);
    }
  });

  it("rejects unrelated effective authority on a mapped user", async () => {
    const inserted = await pool.query<{ id: string }>(`
      INSERT INTO iam.role_grants (principal_id, role_id, effect, source)
      SELECT $1, roles.id, 'ALLOW', 'manual-preexisting-authority'
      FROM iam.roles AS roles
      WHERE roles.application_key = 'gallery' AND roles.key = 'contributor'
      RETURNING id::text AS id
    `, [userId]);
    const grantId = inserted.rows[0]!.id;
    try {
      await expect(runIdentityLedgerImport({
        pool,
        ...rawInput,
        mode: "dry-run",
      })).rejects.toMatchObject({ code: "GRANT_CONFLICT" } satisfies Partial<IdentityLedgerImportError>);
    } finally {
      await pool.query("DELETE FROM iam.role_grants WHERE id = $1", [grantId]);
    }
  });

  it("rejects post-commit and wrong-namespace LEDGER projection forgery", async () => {
    for (const namespace of ["topomare-wabp-production", "forged-wabp-namespace"]) {
      await expect(pool.query(`
        INSERT INTO iam.wabp_identity_links (
          provider_namespace,
          provider_subject,
          user_id,
          provenance,
          ledger_content_sha256,
          created_audit_event_id
        ) VALUES ($1, $2, $3, 'LEDGER', $4, $5)
      `, [
        namespace,
        namespace === "topomare-wabp-production"
          ? "cm4waidentity9998abcdefghij"
          : "cm4waidentity9999abcdefghij",
        userId,
        ledgerDigest,
        appliedAuditEventId,
      ])).rejects.toThrow(/receipt transaction/u);
    }
  });

  it("rejects UPDATE, DELETE, and TRUNCATE for receipt and projection rows", async () => {
    const operations = [
      "UPDATE iam.identity_migration_ledgers SET row_count = row_count WHERE singleton_slot = 1",
      "DELETE FROM iam.identity_migration_ledgers WHERE singleton_slot = 1",
      "TRUNCATE iam.identity_migration_ledgers CASCADE",
      "UPDATE iam.piwigo_user_links SET user_id = user_id",
      "DELETE FROM iam.piwigo_user_links",
      "TRUNCATE iam.piwigo_user_links",
      "UPDATE iam.wabp_identity_links SET user_id = user_id",
      "DELETE FROM iam.wabp_identity_links",
      "TRUNCATE iam.wabp_identity_links",
    ];
    for (const operation of operations) {
      await expect(pool.query(operation)).rejects.toThrow(/immutable/u);
    }
  });

  it("preserves the approved plan, key, and composition contract in the immutable receipt", async () => {
    const receipt = await pool.query<{
      plan_sha256: string;
      public_key_spki_sha256: string;
      operator_console_owner_user_id: string;
      capture_epoch_sha256: string;
      operator_mapping_sha256: string;
      reconciliation_report_sha256: string;
      join_token_algorithm: string;
      join_token_domain: string;
    }>(
      `SELECT
         plan_sha256,
         public_key_spki_sha256,
         operator_console_owner_user_id::text,
         capture_epoch_sha256,
         operator_mapping_sha256,
         reconciliation_report_sha256,
         join_token_algorithm,
         join_token_domain
       FROM iam.identity_migration_ledgers
       WHERE singleton_slot = 1`,
    );
    expect(receipt.rows[0]).toEqual({
      plan_sha256: dryRunPlanSha256,
      public_key_spki_sha256: publicKeySpkiSha256(rawInput.publicKey),
      operator_console_owner_user_id:
        (rawInput.ledgerInput as {
          operatorConsoleOwnerTopomareUserId: string;
        }).operatorConsoleOwnerTopomareUserId,
      capture_epoch_sha256:
        (rawInput.ledgerInput as {
          composition: { captureEpochSha256: string };
        }).composition.captureEpochSha256,
      operator_mapping_sha256:
        (rawInput.ledgerInput as {
          composition: { operatorMappingSha256: string };
        }).composition.operatorMappingSha256,
      reconciliation_report_sha256:
        (rawInput.ledgerInput as {
          composition: { reconciliationReportSha256: string };
        }).composition.reconciliationReportSha256,
      join_token_algorithm: "HMAC-SHA-256",
      join_token_domain: "topomare.identity-migration.wabp-piwigo-join.v1",
    });
  });

  it("rejects malformed post-cutover WABP subjects at the database boundary", async () => {
    const audit = await pool.query<{ id: string }>(`
      INSERT INTO audit.events (actor_service, action, target_type, target_id)
      VALUES ('identity-ledger-migration-test', 'iam.identity-projection.created',
              'iam.wabp-identity-link', 'invalid-subject')
      RETURNING id::text AS id
    `);
    await expect(pool.query(`
      INSERT INTO iam.wabp_identity_links (
        provider_namespace,
        provider_subject,
        user_id,
        provenance,
        ledger_content_sha256,
        created_audit_event_id
      ) VALUES ($1, $2, $3, 'VERIFIED', NULL, $4)
    `, [
      "topomare-wabp-production",
      " whitespace is forbidden ",
      userId,
      audit.rows[0]!.id,
    ])).rejects.toThrow(/check constraint/u);
  });

  it("fails a real dry-run after mutable central-user drift", async () => {
    await pool.query("UPDATE iam.users SET display_name = $1 WHERE id = $2", [
      "Drifted test profile",
      userId,
    ]);
    try {
      await expect(runIdentityLedgerImport({
        pool,
        ...rawInput,
        mode: "dry-run",
      })).rejects.toMatchObject({ code: "USER_CONFLICT" });
    } finally {
      await pool.query("UPDATE iam.users SET display_name = $1 WHERE id = $2", [
        "Golden Test Climber",
        userId,
      ]);
    }
  });
});
