import { createHash } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  canonicalJson,
  IdentityLedgerImportExpectationsV1Schema,
  IdentityLedgerImportReportV1Schema,
  IdentityMigrationLedgerV2Schema,
  Sha256Schema,
  type IdentityLedgerImportExpectationsV1,
  type IdentityLedgerImportReportV1,
  type IdentityMigrationLedgerV2,
} from "@topomare/contracts";
import {
  publicKeySpkiSha256,
  verifyLedgerSignature,
  type DetachedLedgerSignature,
} from "./signature.js";

const IMPORT_LOCK_KEY = "iam.identity-ledger-import.v2";
const ACTOR_SERVICE = "topomare-identity-ledger-importer";

export type IdentityLedgerImportErrorCode =
  | "ARTIFACT_EXPECTATION_MISMATCH"
  | "LEDGER_ALREADY_APPLIED"
  | "USER_CONFLICT"
  | "IDENTITY_CONFLICT"
  | "LINK_CONFLICT"
  | "ROLE_NOT_FOUND"
  | "GRANT_CONFLICT"
  | "PLAN_APPROVAL_MISMATCH"
  | "REPLAY_DIVERGED";

export class IdentityLedgerImportError extends Error {
  constructor(
    readonly code: IdentityLedgerImportErrorCode,
    message: string,
    readonly identifiers: readonly string[] = [],
  ) {
    super(message);
    this.name = "IdentityLedgerImportError";
  }
}

interface VerifiedIdentityLedgerArtifact {
  ledger: IdentityMigrationLedgerV2;
  signature: DetachedLedgerSignature;
  publicKeySpkiSha256: string;
  expectations: IdentityLedgerImportExpectationsV1;
}

export function verifyIdentityLedgerArtifact(input: {
  ledgerInput: unknown;
  signatureInput: unknown;
  publicKey: KeyObject | string | Buffer;
  expectationsInput: unknown;
}): VerifiedIdentityLedgerArtifact {
  const ledger = IdentityMigrationLedgerV2Schema.parse(input.ledgerInput);
  const signature = verifyLedgerSignature(ledger, input.signatureInput, input.publicKey);
  const publicKeyFingerprint = publicKeySpkiSha256(input.publicKey);
  const expectations = IdentityLedgerImportExpectationsV1Schema.parse(input.expectationsInput);

  if (ledger.issuer !== expectations.expectedIssuer) {
    expectationError("issuer", ledger.issuer);
  }
  if (signature.keyId !== expectations.expectedKeyId) {
    expectationError("signature key", signature.keyId);
  }
  if (publicKeyFingerprint !== expectations.expectedPublicKeySpkiSha256) {
    expectationError("signing public key fingerprint", publicKeyFingerprint);
  }
  if (
    ledger.providerNamespaces.piwigo !== expectations.expectedProviderNamespaces.piwigo
  ) {
    expectationError("Piwigo provider namespace", ledger.providerNamespaces.piwigo);
  }
  if (ledger.providerNamespaces.wabp !== expectations.expectedProviderNamespaces.wabp) {
    expectationError("WABP provider namespace", ledger.providerNamespaces.wabp);
  }
  if (
    ledger.evidenceDigests.oidcEnrollment !==
    expectations.expectedEvidenceDigests.oidcEnrollment
  ) {
    expectationError("OIDC enrollment evidence digest", ledger.evidenceDigests.oidcEnrollment);
  }
  if (ledger.evidenceDigests.piwigo !== expectations.expectedEvidenceDigests.piwigo) {
    expectationError("Piwigo evidence digest", ledger.evidenceDigests.piwigo);
  }
  if (ledger.evidenceDigests.wabp !== expectations.expectedEvidenceDigests.wabp) {
    expectationError("WABP evidence digest", ledger.evidenceDigests.wabp);
  }
  if (
    ledger.operatorConsoleOwnerTopomareUserId !==
    expectations.expectedComposition.operatorConsoleOwnerTopomareUserId
  ) {
    expectationError(
      "operator-console owner",
      ledger.operatorConsoleOwnerTopomareUserId,
    );
  }
  if (
    ledger.composition.captureEpochSha256 !==
    expectations.expectedComposition.captureEpochSha256
  ) {
    expectationError(
      "capture epoch digest",
      ledger.composition.captureEpochSha256,
    );
  }
  if (
    ledger.composition.operatorMappingSha256 !==
    expectations.expectedComposition.operatorMappingSha256
  ) {
    expectationError(
      "operator mapping digest",
      ledger.composition.operatorMappingSha256,
    );
  }
  if (
    ledger.composition.reconciliationReportSha256 !==
    expectations.expectedComposition.reconciliationReportSha256
  ) {
    expectationError(
      "reconciliation report digest",
      ledger.composition.reconciliationReportSha256,
    );
  }
  if (
    ledger.composition.joinToken.algorithm !==
      expectations.expectedComposition.joinToken.algorithm ||
    ledger.composition.joinToken.domain !==
      expectations.expectedComposition.joinToken.domain
  ) {
    expectationError("join-token contract", ledger.composition.joinToken.domain);
  }

  return {
    ledger,
    signature,
    publicKeySpkiSha256: publicKeyFingerprint,
    expectations,
  };
}

function expectationError(field: string, actual: string): never {
  throw new IdentityLedgerImportError(
    "ARTIFACT_EXPECTATION_MISMATCH",
    `The verified ledger ${field} does not match the operator expectation.`,
    [actual],
  );
}

type Action = "create" | "unchanged";

interface PlannedUser {
  userId: string;
  status: IdentityMigrationLedgerV2["rows"][number]["accountState"];
  displayName: string;
  locale: string | null;
  action: Action;
}

interface PlannedIdentity {
  userId: string;
  namespace: string;
  subject: string;
  action: Action;
}

interface PlannedPiwigoLink {
  userId: string;
  namespace: string;
  subject: number;
  action: Action;
}

interface PlannedGrant {
  userId: string;
  roleId: string;
  applicationKey: string;
  roleKey: string;
  resourceType: string | null;
  resourceId: string | null;
  source: string;
  action: Action;
}

interface AppliedLedgerRow {
  ledger_version: number;
  content_sha256: string;
  signature_algorithm: string;
  signature_key_id: string;
  public_key_spki_sha256: string;
  signature_base64: string;
  issuer: string;
  generated_at: Date;
  oidc_enrollment_sha256: string;
  piwigo_evidence_sha256: string;
  wabp_evidence_sha256: string;
  piwigo_provider_namespace: string;
  wabp_provider_namespace: string;
  operator_console_owner_user_id: string;
  capture_epoch_sha256: string;
  operator_mapping_sha256: string;
  reconciliation_report_sha256: string;
  join_token_algorithm: string;
  join_token_domain: string;
  row_count: number;
  plan_sha256: string;
  applied_audit_event_id: string;
}

interface ImportPlan {
  appliedLedger: AppliedLedgerRow | null;
  planSha256: string;
  users: PlannedUser[];
  oidcIdentities: PlannedIdentity[];
  piwigoLinks: PlannedPiwigoLink[];
  wabpLinks: PlannedIdentity[];
  grants: PlannedGrant[];
}

interface RawIdentityLedgerImportInput {
  pool: Pick<Pool, "connect">;
  ledgerInput: unknown;
  signatureInput: unknown;
  publicKey: KeyObject | string | Buffer;
  expectationsInput: unknown;
}

export type IdentityLedgerImportInput = RawIdentityLedgerImportInput & (
  | { mode: "dry-run"; expectedPlanSha256?: never }
  | { mode: "apply"; expectedPlanSha256: string }
);

export async function runIdentityLedgerImport(
  input: IdentityLedgerImportInput,
): Promise<IdentityLedgerImportReportV1> {
  const expectedPlanSha256 = input.mode === "apply"
    ? Sha256Schema.parse(input.expectedPlanSha256)
    : undefined;
  const artifact = verifyIdentityLedgerArtifact({
    ledgerInput: input.ledgerInput,
    signatureInput: input.signatureInput,
    publicKey: input.publicKey,
    expectationsInput: input.expectationsInput,
  });
  return runVerifiedIdentityLedgerImport({
    pool: input.pool,
    artifact,
    mode: input.mode,
    expectedPlanSha256,
  });
}

async function runVerifiedIdentityLedgerImport(input: {
  pool: Pick<Pool, "connect">;
  artifact: VerifiedIdentityLedgerArtifact;
  mode: "dry-run" | "apply";
  expectedPlanSha256: string | undefined;
}): Promise<IdentityLedgerImportReportV1> {
  const client = await input.pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    transactionOpen = true;
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [IMPORT_LOCK_KEY],
    );
    const plan = await buildImportPlan(client, input.artifact);
    if (plan.appliedLedger) {
      assertReplayIsUnchanged(plan);
    }

    if (input.mode === "dry-run") {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return buildReport(input.artifact, plan, "dry-run", "planned");
    }

    if (plan.planSha256 !== input.expectedPlanSha256) {
      throw new IdentityLedgerImportError(
        "PLAN_APPROVAL_MISMATCH",
        "The locked import plan does not match the operator-approved dry-run plan.",
        [plan.planSha256],
      );
    }

    if (plan.appliedLedger) {
      await client.query("COMMIT");
      transactionOpen = false;
      return buildReport(
        input.artifact,
        plan,
        "apply",
        "replayed",
        plan.appliedLedger.applied_audit_event_id,
      );
    }

    const auditEventId = await applyPlan(client, input.artifact, plan);
    await client.query("COMMIT");
    transactionOpen = false;
    return buildReport(input.artifact, plan, "apply", "applied", auditEventId);
  } catch (error) {
    if (transactionOpen) {
      await client.query("ROLLBACK");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function buildImportPlan(
  client: PoolClient,
  artifact: VerifiedIdentityLedgerArtifact,
): Promise<ImportPlan> {
  const appliedLedger = await loadAppliedLedger(client);
  if (
    appliedLedger &&
    appliedLedger.content_sha256 !== artifact.signature.contentSha256
  ) {
    throw new IdentityLedgerImportError(
      "LEDGER_ALREADY_APPLIED",
      "A divergent identity migration ledger has already been applied.",
      [appliedLedger.content_sha256],
    );
  }

  const users = await planUsers(client, artifact.ledger);
  const oidcIdentities = await planOidcIdentities(client, artifact.ledger);
  const piwigoLinks = await planPiwigoLinks(client, artifact);
  const wabpLinks = await planWabpLinks(client, artifact);
  await assertSoleOperatorConsoleAuthority(client, artifact, appliedLedger !== null);
  const grants = await planGrants(client, artifact.ledger, artifact.signature.contentSha256);
  if (!appliedLedger && grants.some((grant) => grant.action === "unchanged")) {
    throw new IdentityLedgerImportError(
      "GRANT_CONFLICT",
      "The deterministic identity-ledger grant source was pre-seeded before its receipt.",
    );
  }
  await assertExactMappedAuthority(
    client,
    artifact.ledger,
    grants,
    appliedLedger !== null,
  );
  const planSha256 = hashCanonical({
    schemaVersion: 1,
    ledgerContentSha256: artifact.signature.contentSha256,
    publicKeySpkiSha256: artifact.publicKeySpkiSha256,
    issuer: artifact.ledger.issuer,
    operatorConsoleOwnerTopomareUserId:
      artifact.ledger.operatorConsoleOwnerTopomareUserId,
    captureEpochSha256: artifact.ledger.composition.captureEpochSha256,
    composition: artifact.ledger.composition,
    providerNamespaces: artifact.ledger.providerNamespaces,
    users: users.map((user) => ({
      userId: user.userId,
      status: user.status,
      displayName: user.displayName,
      locale: user.locale,
    })),
    oidcIdentities: oidcIdentities.map((identity) => ({
      userId: identity.userId,
      namespace: identity.namespace,
      subject: identity.subject,
    })),
    piwigoLinks: piwigoLinks.map((link) => ({
      userId: link.userId,
      namespace: link.namespace,
      subject: link.subject,
    })),
    wabpLinks: wabpLinks.map((link) => ({
      userId: link.userId,
      namespace: link.namespace,
      subject: link.subject,
    })),
    grants: grants.map((grant) => ({
      userId: grant.userId,
      roleId: grant.roleId,
      applicationKey: grant.applicationKey,
      roleKey: grant.roleKey,
      resourceType: grant.resourceType,
      resourceId: grant.resourceId,
      source: grant.source,
    })),
  });
  if (appliedLedger) {
    assertAppliedLedgerMatches(appliedLedger, artifact, planSha256);
  }
  return {
    appliedLedger,
    planSha256,
    users,
    oidcIdentities,
    piwigoLinks,
    wabpLinks,
    grants,
  };
}

async function assertExactMappedAuthority(
  client: PoolClient,
  ledger: IdentityMigrationLedgerV2,
  plannedGrants: readonly PlannedGrant[],
  replay: boolean,
): Promise<void> {
  interface AuthorityRow {
    authority_kind: "ROLE" | "OVERRIDE";
    user_id: string;
    principal_id: string;
    role_id: string | null;
    resource_type: string | null;
    resource_id: string | null;
    effect: string;
    source: string;
  }
  const userIds = ledger.rows.map((row) => row.topomareUserId);
  const active = await client.query<AuthorityRow>(`
    WITH desired_users(user_id) AS (
      SELECT unnest($1::uuid[])
    ), effective_principals(user_id, principal_id) AS (
      SELECT desired_users.user_id, desired_users.user_id
      FROM desired_users
      UNION ALL
      SELECT memberships.user_id, memberships.group_id
      FROM iam.group_memberships AS memberships
      JOIN desired_users ON desired_users.user_id = memberships.user_id
    )
    SELECT
      'ROLE'::text AS authority_kind,
      effective.user_id::text,
      grants.principal_id::text,
      grants.role_id::text,
      grants.resource_type,
      grants.resource_id,
      grants.effect::text,
      grants.source
    FROM effective_principals AS effective
    JOIN iam.role_grants AS grants ON grants.principal_id = effective.principal_id
    WHERE grants.expires_at IS NULL OR grants.expires_at > clock_timestamp()
    UNION ALL
    SELECT
      'OVERRIDE'::text AS authority_kind,
      effective.user_id::text,
      overrides.principal_id::text,
      NULL::text AS role_id,
      overrides.resource_type,
      overrides.resource_id,
      overrides.effect::text,
      overrides.source
    FROM effective_principals AS effective
    JOIN iam.permission_overrides AS overrides
      ON overrides.principal_id = effective.principal_id
    WHERE overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp()
    ORDER BY user_id, authority_kind, principal_id, role_id, source
  `, [userIds]);

  const expected = new Set(
    plannedGrants.map((grant) => mappedAuthorityKey({
      authority_kind: "ROLE",
      user_id: grant.userId,
      principal_id: grant.userId,
      role_id: grant.roleId,
      resource_type: grant.resourceType,
      resource_id: grant.resourceId,
      effect: "ALLOW",
      source: grant.source,
    })),
  );
  const actual = new Set(active.rows.map(mappedAuthorityKey));
  if (
    (!replay && actual.size !== 0) ||
    (replay && (
      actual.size !== active.rows.length ||
      actual.size !== expected.size ||
      [...actual].some((key) => !expected.has(key))
    ))
  ) {
    throw new IdentityLedgerImportError(
      "GRANT_CONFLICT",
      "Existing effective central authority diverges from the signed identity ledger.",
    );
  }
}

function mappedAuthorityKey(authority: {
  authority_kind: string;
  user_id: string;
  principal_id: string;
  role_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  effect: string;
  source: string;
}): string {
  return [
    authority.authority_kind,
    authority.user_id,
    authority.principal_id,
    authority.role_id ?? "",
    authority.resource_type ?? "",
    authority.resource_id ?? "",
    authority.effect,
    authority.source,
  ].join("\u0000");
}

async function loadAppliedLedger(client: PoolClient): Promise<AppliedLedgerRow | null> {
  const result = await client.query<AppliedLedgerRow>(`
    SELECT
      ledger_version,
      content_sha256,
      signature_algorithm,
      signature_key_id,
      public_key_spki_sha256,
      signature_base64,
      issuer,
      generated_at,
      oidc_enrollment_sha256,
      piwigo_evidence_sha256,
      wabp_evidence_sha256,
      piwigo_provider_namespace,
      wabp_provider_namespace,
      operator_console_owner_user_id::text AS operator_console_owner_user_id,
      capture_epoch_sha256,
      operator_mapping_sha256,
      reconciliation_report_sha256,
      join_token_algorithm,
      join_token_domain,
      row_count,
      plan_sha256,
      applied_audit_event_id::text AS applied_audit_event_id
    FROM iam.identity_migration_ledgers
    WHERE singleton_slot = 1
    FOR UPDATE
  `);
  return result.rows[0] ?? null;
}

function assertAppliedLedgerMatches(
  existing: AppliedLedgerRow,
  artifact: VerifiedIdentityLedgerArtifact,
  planSha256: string,
): void {
  const expected = {
    ledger_version: 2,
    content_sha256: artifact.signature.contentSha256,
    signature_algorithm: artifact.signature.algorithm,
    signature_key_id: artifact.signature.keyId,
    public_key_spki_sha256: artifact.publicKeySpkiSha256,
    signature_base64: artifact.signature.signatureBase64,
    issuer: artifact.ledger.issuer,
    generated_at: new Date(artifact.ledger.generatedAt).toISOString(),
    oidc_enrollment_sha256: artifact.ledger.evidenceDigests.oidcEnrollment,
    piwigo_evidence_sha256: artifact.ledger.evidenceDigests.piwigo,
    wabp_evidence_sha256: artifact.ledger.evidenceDigests.wabp,
    piwigo_provider_namespace: artifact.expectations.expectedProviderNamespaces.piwigo,
    wabp_provider_namespace: artifact.expectations.expectedProviderNamespaces.wabp,
    operator_console_owner_user_id: artifact.ledger.operatorConsoleOwnerTopomareUserId,
    capture_epoch_sha256: artifact.ledger.composition.captureEpochSha256,
    operator_mapping_sha256: artifact.ledger.composition.operatorMappingSha256,
    reconciliation_report_sha256:
      artifact.ledger.composition.reconciliationReportSha256,
    join_token_algorithm: artifact.ledger.composition.joinToken.algorithm,
    join_token_domain: artifact.ledger.composition.joinToken.domain,
    row_count: artifact.ledger.rows.length,
    plan_sha256: planSha256,
  };
  const actual = {
    ...existing,
    generated_at: existing.generated_at.toISOString(),
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key as keyof typeof actual] !== value) {
      throw new IdentityLedgerImportError(
        "LEDGER_ALREADY_APPLIED",
        "A divergent identity migration ledger has already been applied.",
        [existing.content_sha256],
      );
    }
  }
}

async function assertSoleOperatorConsoleAuthority(
  client: PoolClient,
  artifact: VerifiedIdentityLedgerArtifact,
  replay: boolean,
): Promise<void> {
  interface Row {
    principal_id: string;
    source: string;
    resource_type: string | null;
    resource_id: string | null;
    authority_kind: "ROLE" | "OVERRIDE";
  }
  const active = await client.query<Row>(`
    SELECT
      grants.principal_id::text,
      grants.source,
      grants.resource_type,
      grants.resource_id,
      'ROLE'::text AS authority_kind
    FROM iam.role_grants AS grants
    JOIN iam.role_permissions AS role_permissions
      ON role_permissions.role_id = grants.role_id
    WHERE role_permissions.permission_key = 'operator_console.full'
      AND grants.effect = 'ALLOW'
      AND (grants.expires_at IS NULL OR grants.expires_at > clock_timestamp())
    UNION ALL
    SELECT
      overrides.principal_id::text,
      overrides.source,
      overrides.resource_type,
      overrides.resource_id,
      'OVERRIDE'::text AS authority_kind
    FROM iam.permission_overrides AS overrides
    WHERE overrides.application_key = 'operator-console'
      AND overrides.permission_key = 'operator_console.full'
      AND overrides.effect = 'ALLOW'
      AND (overrides.expires_at IS NULL OR overrides.expires_at > clock_timestamp())
    ORDER BY principal_id, authority_kind, source
  `);
  const expectedSource = `identity-ledger:${artifact.signature.contentSha256}`;
  const expected = active.rows.filter(
    (row) =>
      row.authority_kind === "ROLE" &&
      row.principal_id === artifact.ledger.operatorConsoleOwnerTopomareUserId &&
      row.source === expectedSource &&
      row.resource_type === null &&
      row.resource_id === null,
  );
  if (
    (!replay && active.rows.length !== 0) ||
    (replay && (active.rows.length !== 1 || expected.length !== 1))
  ) {
    throw new IdentityLedgerImportError(
      "GRANT_CONFLICT",
      "Existing central authority would violate the sole operator-console owner contract.",
    );
  }
}

async function planUsers(
  client: PoolClient,
  ledger: IdentityMigrationLedgerV2,
): Promise<PlannedUser[]> {
  interface Row {
    requested_id: string;
    kind: string | null;
    status: string | null;
    display_name: string | null;
    locale: string | null;
  }
  const rows = await client.query<Row>(`
    SELECT
      desired.id AS requested_id,
      principals.kind::text AS kind,
      users.status::text AS status,
      users.display_name,
      users.locale
    FROM unnest($1::uuid[]) AS desired(id)
    LEFT JOIN iam.principals AS principals ON principals.id = desired.id
    LEFT JOIN iam.users AS users ON users.id = desired.id
  `, [ledger.rows.map((row) => row.topomareUserId)]);
  const byId = new Map(rows.rows.map((row) => [row.requested_id, row]));

  return ledger.rows
    .map((desired): PlannedUser => {
      const existing = byId.get(desired.topomareUserId);
      if (!existing || existing.kind === null) {
        return {
          userId: desired.topomareUserId,
          status: desired.accountState,
          displayName: desired.displayName,
          locale: desired.locale ?? null,
          action: "create",
        };
      }
      if (
        existing.kind !== "USER" ||
        existing.status !== desired.accountState ||
        existing.display_name !== desired.displayName ||
        existing.locale !== (desired.locale ?? null)
      ) {
        throw new IdentityLedgerImportError(
          "USER_CONFLICT",
          `Central user ${desired.topomareUserId} diverges from the signed ledger.`,
          [desired.topomareUserId],
        );
      }
      return {
        userId: desired.topomareUserId,
        status: desired.accountState,
        displayName: desired.displayName,
        locale: desired.locale ?? null,
        action: "unchanged",
      };
    })
    .sort((left, right) => lexicalCompare(left.userId, right.userId));
}

async function planOidcIdentities(
  client: PoolClient,
  ledger: IdentityMigrationLedgerV2,
): Promise<PlannedIdentity[]> {
  interface Row {
    user_id: string;
    provider_namespace: string;
    provider_subject: string;
  }
  const userIds = ledger.rows.map((row) => row.topomareUserId);
  const subjects = ledger.rows.map((row) => row.oidcIdentity.providerSubject);
  const existing = await client.query<Row>(`
    SELECT user_id, provider_namespace, provider_subject
    FROM iam.external_identities
    WHERE provider = 'keycloak'
      AND provider_namespace = $1
      AND (user_id = ANY($2::uuid[]) OR provider_subject = ANY($3::text[]))
  `, [ledger.issuer, userIds, subjects]);

  return ledger.rows
    .map((row) => planTextIdentity(
      existing.rows,
      row.topomareUserId,
      row.oidcIdentity.providerNamespace,
      row.oidcIdentity.providerSubject,
      "IDENTITY_CONFLICT",
    ))
    .sort(compareIdentities);
}

function planTextIdentity(
  existing: Array<{ user_id: string; provider_namespace: string; provider_subject: string }>,
  userId: string,
  namespace: string,
  subject: string,
  errorCode: "IDENTITY_CONFLICT" | "LINK_CONFLICT",
): PlannedIdentity {
  const candidates = existing.filter(
    (row) =>
      row.provider_namespace === namespace &&
      (row.user_id === userId || row.provider_subject === subject),
  );
  if (candidates.length === 0) {
    return { userId, namespace, subject, action: "create" };
  }
  if (
    candidates.length !== 1 ||
    candidates[0]?.user_id !== userId ||
    candidates[0]?.provider_subject !== subject
  ) {
    throw new IdentityLedgerImportError(
      errorCode,
      `Identity link ${namespace}:${subject} diverges from the signed ledger.`,
      [userId, subject],
    );
  }
  return { userId, namespace, subject, action: "unchanged" };
}

async function planPiwigoLinks(
  client: PoolClient,
  artifact: VerifiedIdentityLedgerArtifact,
): Promise<PlannedPiwigoLink[]> {
  interface Row {
    user_id: string;
    provider_namespace: string;
    provider_subject: string;
    provenance: string;
    ledger_content_sha256: string | null;
  }
  const namespace = artifact.expectations.expectedProviderNamespaces.piwigo;
  const userIds = artifact.ledger.rows.map((row) => row.topomareUserId);
  const subjects = artifact.ledger.rows.map((row) => String(row.piwigoIdentity.providerSubject));
  const existing = await client.query<Row>(`
    SELECT
      user_id,
      provider_namespace,
      provider_subject::text,
      provenance,
      ledger_content_sha256
    FROM iam.piwigo_user_links
    WHERE ledger_content_sha256 = $4
       OR (
         provider_namespace = $1
         AND (user_id = ANY($2::uuid[]) OR provider_subject = ANY($3::bigint[]))
       )
  `, [namespace, userIds, subjects, artifact.signature.contentSha256]);

  const planned = artifact.ledger.rows
    .map((row): PlannedPiwigoLink => {
      const subject = row.piwigoIdentity.providerSubject;
      const candidates = existing.rows.filter(
        (link) => link.user_id === row.topomareUserId || link.provider_subject === String(subject),
      );
      if (candidates.length === 0) {
        return { userId: row.topomareUserId, namespace, subject, action: "create" };
      }
      const candidate = candidates[0];
      if (
        candidates.length !== 1 ||
        candidate?.user_id !== row.topomareUserId ||
        candidate.provider_subject !== String(subject) ||
        candidate.provenance !== "LEDGER" ||
        candidate.ledger_content_sha256 !== artifact.signature.contentSha256
      ) {
        throw new IdentityLedgerImportError(
          "LINK_CONFLICT",
          `Piwigo link ${namespace}:${subject} diverges from the signed ledger.`,
          [row.topomareUserId, String(subject)],
        );
      }
      return { userId: row.topomareUserId, namespace, subject, action: "unchanged" };
    })
    .sort((left, right) =>
      lexicalCompare(left.namespace, right.namespace) || left.subject - right.subject
    );
  const desiredKeys = new Set(
    planned.map((link) => `${link.namespace}\u0000${link.subject}\u0000${link.userId}`),
  );
  for (const link of existing.rows) {
    if (
      link.ledger_content_sha256 === artifact.signature.contentSha256 &&
      (
        link.provenance !== "LEDGER" ||
        !desiredKeys.has(
          `${link.provider_namespace}\u0000${link.provider_subject}\u0000${link.user_id}`,
        )
      )
    ) {
      throw new IdentityLedgerImportError(
        "LINK_CONFLICT",
        "The identity-ledger Piwigo projection batch contains an undeclared row.",
        [link.user_id, link.provider_subject],
      );
    }
  }
  return planned;
}

async function planWabpLinks(
  client: PoolClient,
  artifact: VerifiedIdentityLedgerArtifact,
): Promise<PlannedIdentity[]> {
  interface Row {
    user_id: string;
    provider_namespace: string;
    provider_subject: string;
    provenance: string;
    ledger_content_sha256: string | null;
  }
  const desired = artifact.ledger.rows.flatMap((row) =>
    row.wabpIdentities.map((identity) => ({
      userId: row.topomareUserId,
      namespace: identity.providerNamespace,
      subject: identity.providerSubject,
    })),
  );
  const namespace = artifact.expectations.expectedProviderNamespaces.wabp;
  const existing = await client.query<Row>(`
    SELECT user_id, provider_namespace, provider_subject, provenance, ledger_content_sha256
    FROM iam.wabp_identity_links
    WHERE ledger_content_sha256 = $4
       OR (
         provider_namespace = $1
         AND (user_id = ANY($2::uuid[]) OR provider_subject = ANY($3::text[]))
       )
  `, [
    namespace,
    [...new Set(desired.map((identity) => identity.userId))],
    desired.map((identity) => identity.subject),
    artifact.signature.contentSha256,
  ]);

  const planned = desired
    .map((identity): PlannedIdentity => {
      const stored = existing.rows.find(
        (row) =>
          row.provider_namespace === identity.namespace &&
          row.provider_subject === identity.subject,
      );
      if (!stored) {
        return { ...identity, action: "create" };
      }
      if (
        stored.user_id !== identity.userId ||
        stored.provenance !== "LEDGER" ||
        stored.ledger_content_sha256 !== artifact.signature.contentSha256
      ) {
        throw new IdentityLedgerImportError(
          "LINK_CONFLICT",
          `WABP link ${identity.namespace}:${identity.subject} diverges from the ledger.`,
          [identity.userId, identity.subject],
        );
      }
      return { ...identity, action: "unchanged" };
    })
    .sort(compareIdentities);
  const desiredKeys = new Set(
    planned.map((link) => `${link.namespace}\u0000${link.subject}\u0000${link.userId}`),
  );
  for (const link of existing.rows) {
    if (
      link.ledger_content_sha256 === artifact.signature.contentSha256 &&
      (
        link.provenance !== "LEDGER" ||
        !desiredKeys.has(
          `${link.provider_namespace}\u0000${link.provider_subject}\u0000${link.user_id}`,
        )
      )
    ) {
      throw new IdentityLedgerImportError(
        "LINK_CONFLICT",
        "The identity-ledger WABP projection batch contains an undeclared row.",
        [link.user_id, link.provider_subject],
      );
    }
  }
  return planned;
}

async function planGrants(
  client: PoolClient,
  ledger: IdentityMigrationLedgerV2,
  ledgerContentSha256: string,
): Promise<PlannedGrant[]> {
  interface RoleRow { id: string; application_key: string; key: string }
  interface GrantRow {
    principal_id: string;
    role_id: string;
    resource_type: string | null;
    resource_id: string | null;
    effect: string;
    source: string;
    expires_at: Date | null;
  }
  const desiredGrants = ledger.rows.flatMap((row) =>
    row.grants.map((grant) => ({
      userId: row.topomareUserId,
      ...grant,
      source: `identity-ledger:${ledgerContentSha256}`,
    })),
  );
  const roles = await client.query<RoleRow>(`
    SELECT id, application_key, key
    FROM iam.roles
    WHERE application_key = ANY($1::text[])
      AND key = ANY($2::text[])
  `, [
    [...new Set(desiredGrants.map((grant) => grant.applicationKey))],
    [...new Set(desiredGrants.map((grant) => grant.roleKey))],
  ]);
  const roleByKey = new Map(
    roles.rows.map((role) => [`${role.application_key}\u0000${role.key}`, role.id]),
  );
  const resolved = desiredGrants.map((grant) => {
    const roleId = roleByKey.get(`${grant.applicationKey}\u0000${grant.roleKey}`);
    if (!roleId) {
      throw new IdentityLedgerImportError(
        "ROLE_NOT_FOUND",
        `Ledger role ${grant.applicationKey}:${grant.roleKey} does not exist.`,
        [grant.applicationKey, grant.roleKey],
      );
    }
    return { ...grant, roleId };
  });
  const existing = await client.query<GrantRow>(`
    SELECT
      principal_id,
      role_id,
      resource_type,
      resource_id,
      effect::text,
      source,
      expires_at
    FROM iam.role_grants
    WHERE source = $1
  `, [`identity-ledger:${ledgerContentSha256}`]);

  const desiredKeys = new Set(resolved.map((grant) => resolvedGrantKey(grant)));
  for (const grant of existing.rows) {
    if (
      grant.effect !== "ALLOW" ||
      grant.expires_at !== null ||
      !desiredKeys.has(existingGrantKey(grant))
    ) {
      throw new IdentityLedgerImportError(
        "GRANT_CONFLICT",
        "The deterministic identity-ledger grant batch contains an undeclared or divergent row.",
        [grant.principal_id, grant.role_id],
      );
    }
  }

  return resolved
    .map((grant): PlannedGrant => {
      const resourceType = grant.resourceType ?? null;
      const resourceId = grant.resourceId ?? null;
      const candidates = existing.rows.filter(
        (row) =>
          row.principal_id === grant.userId &&
          row.role_id === grant.roleId &&
          row.source === grant.source &&
          row.resource_type === resourceType &&
          row.resource_id === resourceId,
      );
      if (candidates.length === 0) {
        return { ...grant, resourceType, resourceId, action: "create" };
      }
      if (
        candidates.length !== 1 ||
        candidates[0]?.effect !== "ALLOW" ||
        candidates[0].expires_at !== null
      ) {
        throw new IdentityLedgerImportError(
          "GRANT_CONFLICT",
          `Grant ${grant.applicationKey}:${grant.roleKey} for ${grant.userId} diverges from the ledger.`,
          [grant.userId, grant.applicationKey, grant.roleKey],
        );
      }
      return { ...grant, resourceType, resourceId, action: "unchanged" };
    })
    .sort((left, right) => lexicalCompare(grantKey(left), grantKey(right)));
}

function assertReplayIsUnchanged(plan: ImportPlan): void {
  const changed = [
    ...plan.users,
    ...plan.oidcIdentities,
    ...plan.piwigoLinks,
    ...plan.wabpLinks,
    ...plan.grants,
  ].filter((item) => item.action !== "unchanged");
  if (changed.length > 0) {
    throw new IdentityLedgerImportError(
      "REPLAY_DIVERGED",
      "The applied identity ledger no longer matches central IAM state.",
    );
  }
}

async function applyPlan(
  client: PoolClient,
  artifact: VerifiedIdentityLedgerArtifact,
  plan: ImportPlan,
): Promise<string> {
  const totals = planTotals(plan);
  const audit = await client.query<{ id: string }>(`
    INSERT INTO audit.events (
      actor_service,
      action,
      target_type,
      target_id,
      detail
    ) VALUES ($1, $2, $3, $4, $5::jsonb)
    RETURNING id::text AS id
  `, [
    ACTOR_SERVICE,
    "iam.identity-ledger.applied",
    "iam.identity-migration-ledger",
    artifact.signature.contentSha256,
    JSON.stringify({
      ledgerVersion: artifact.ledger.version,
      planSha256: plan.planSha256,
      signature: {
        algorithm: artifact.signature.algorithm,
        keyId: artifact.signature.keyId,
        publicKeySpkiSha256: artifact.publicKeySpkiSha256,
      },
      evidenceDigests: artifact.ledger.evidenceDigests,
      providerNamespaces: artifact.expectations.expectedProviderNamespaces,
      composition: {
        operatorConsoleOwnerTopomareUserId:
          artifact.ledger.operatorConsoleOwnerTopomareUserId,
        ...artifact.ledger.composition,
      },
      totals,
    }),
  ]);
  const auditEventId = audit.rows[0]?.id;
  if (!auditEventId) {
    throw new Error("identity-ledger audit insert returned no id");
  }

  await client.query(`
    INSERT INTO iam.identity_migration_ledgers (
      singleton_slot,
      ledger_version,
      content_sha256,
      signature_algorithm,
      signature_key_id,
      public_key_spki_sha256,
      signature_base64,
      issuer,
      generated_at,
      oidc_enrollment_sha256,
      piwigo_evidence_sha256,
      wabp_evidence_sha256,
      piwigo_provider_namespace,
      wabp_provider_namespace,
      operator_console_owner_user_id,
      capture_epoch_sha256,
      operator_mapping_sha256,
      reconciliation_report_sha256,
      join_token_algorithm,
      join_token_domain,
      row_count,
      plan_sha256,
      applied_audit_event_id
    ) VALUES (
      1, 2, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
      $13::uuid, $14, $15, $16, $17, $18, $19, $20, $21::bigint
    )
  `, [
    artifact.signature.contentSha256,
    artifact.signature.algorithm,
    artifact.signature.keyId,
    artifact.publicKeySpkiSha256,
    artifact.signature.signatureBase64,
    artifact.ledger.issuer,
    artifact.ledger.generatedAt,
    artifact.ledger.evidenceDigests.oidcEnrollment,
    artifact.ledger.evidenceDigests.piwigo,
    artifact.ledger.evidenceDigests.wabp,
    artifact.expectations.expectedProviderNamespaces.piwigo,
    artifact.expectations.expectedProviderNamespaces.wabp,
    artifact.ledger.operatorConsoleOwnerTopomareUserId,
    artifact.ledger.composition.captureEpochSha256,
    artifact.ledger.composition.operatorMappingSha256,
    artifact.ledger.composition.reconciliationReportSha256,
    artifact.ledger.composition.joinToken.algorithm,
    artifact.ledger.composition.joinToken.domain,
    artifact.ledger.rows.length,
    plan.planSha256,
    auditEventId,
  ]);

  for (const user of plan.users.filter((item) => item.action === "create")) {
    await client.query(
      "INSERT INTO iam.principals (id, kind) VALUES ($1, 'USER')",
      [user.userId],
    );
    await client.query(`
      INSERT INTO iam.users (id, status, display_name, locale)
      VALUES ($1, $2::iam.account_status, $3, $4)
    `, [user.userId, user.status, user.displayName, user.locale]);
  }
  for (const identity of plan.oidcIdentities.filter((item) => item.action === "create")) {
    await client.query(`
      INSERT INTO iam.external_identities (
        user_id,
        provider,
        provider_namespace,
        provider_subject,
        verified_at
      ) VALUES ($1, 'keycloak', $2, $3, $4)
    `, [
      identity.userId,
      identity.namespace,
      identity.subject,
      artifact.ledger.generatedAt,
    ]);
  }
  for (const link of plan.piwigoLinks.filter((item) => item.action === "create")) {
    await client.query(`
      INSERT INTO iam.piwigo_user_links (
        provider_namespace,
        provider_subject,
        user_id,
        provenance,
        ledger_content_sha256,
        created_audit_event_id
      ) VALUES ($1, $2::bigint, $3, 'LEDGER', $4, $5::bigint)
    `, [
      link.namespace,
      String(link.subject),
      link.userId,
      artifact.signature.contentSha256,
      auditEventId,
    ]);
  }
  for (const link of plan.wabpLinks.filter((item) => item.action === "create")) {
    await client.query(`
      INSERT INTO iam.wabp_identity_links (
        provider_namespace,
        provider_subject,
        user_id,
        provenance,
        ledger_content_sha256,
        created_audit_event_id
      ) VALUES ($1, $2, $3, 'LEDGER', $4, $5::bigint)
    `, [
      link.namespace,
      link.subject,
      link.userId,
      artifact.signature.contentSha256,
      auditEventId,
    ]);
  }
  for (const grant of plan.grants.filter((item) => item.action === "create")) {
    await client.query(`
      INSERT INTO iam.role_grants (
        principal_id,
        role_id,
        resource_type,
        resource_id,
        effect,
        source,
        expires_at,
        created_by
      ) VALUES ($1, $2, $3, $4, 'ALLOW', $5, NULL, NULL)
    `, [
      grant.userId,
      grant.roleId,
      grant.resourceType,
      grant.resourceId,
      grant.source,
    ]);
  }
  return auditEventId;
}

function buildReport(
  artifact: VerifiedIdentityLedgerArtifact,
  plan: ImportPlan,
  mode: "dry-run" | "apply",
  outcome: "planned" | "applied" | "replayed",
  auditEventId?: string,
): IdentityLedgerImportReportV1 {
  return IdentityLedgerImportReportV1Schema.parse({
    schemaVersion: 1,
    mode,
    outcome,
    issuer: artifact.ledger.issuer,
    ledgerGeneratedAt: artifact.ledger.generatedAt,
    ledgerContentSha256: artifact.signature.contentSha256,
    planSha256: plan.planSha256,
    signature: {
      algorithm: artifact.signature.algorithm,
      keyId: artifact.signature.keyId,
      publicKeySpkiSha256: artifact.publicKeySpkiSha256,
    },
    evidenceDigests: artifact.ledger.evidenceDigests,
    providerNamespaces: artifact.expectations.expectedProviderNamespaces,
    composition: {
      operatorConsoleOwnerTopomareUserId:
        artifact.ledger.operatorConsoleOwnerTopomareUserId,
      ...artifact.ledger.composition,
    },
    totals: planTotals(plan),
    ...(auditEventId === undefined ? {} : { auditEventId }),
  });
}

function planTotals(plan: ImportPlan): IdentityLedgerImportReportV1["totals"] {
  const count = <T extends { action: Action }>(items: T[], action: Action): number =>
    items.filter((item) => item.action === action).length;
  return {
    usersDesired: plan.users.length,
    usersCreate: count(plan.users, "create"),
    usersUnchanged: count(plan.users, "unchanged"),
    oidcIdentitiesCreate: count(plan.oidcIdentities, "create"),
    oidcIdentitiesUnchanged: count(plan.oidcIdentities, "unchanged"),
    piwigoLinksCreate: count(plan.piwigoLinks, "create"),
    piwigoLinksUnchanged: count(plan.piwigoLinks, "unchanged"),
    wabpLinksCreate: count(plan.wabpLinks, "create"),
    wabpLinksUnchanged: count(plan.wabpLinks, "unchanged"),
    grantsCreate: count(plan.grants, "create"),
    grantsUnchanged: count(plan.grants, "unchanged"),
  };
}

function compareIdentities(left: PlannedIdentity, right: PlannedIdentity): number {
  return (
    lexicalCompare(left.namespace, right.namespace) ||
    lexicalCompare(left.subject, right.subject) ||
    lexicalCompare(left.userId, right.userId)
  );
}

function lexicalCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function grantKey(grant: PlannedGrant): string {
  return [
    grant.userId,
    grant.applicationKey,
    grant.roleKey,
    grant.resourceType ?? "",
    grant.resourceId ?? "",
    grant.source,
  ].join("\u0000");
}

function resolvedGrantKey(grant: {
  userId: string;
  roleId: string;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  source: string;
}): string {
  return [
    grant.userId,
    grant.roleId,
    grant.resourceType ?? "",
    grant.resourceId ?? "",
    grant.source,
  ].join("\u0000");
}

function existingGrantKey(grant: {
  principal_id: string;
  role_id: string;
  resource_type: string | null;
  resource_id: string | null;
  source: string;
}): string {
  return [
    grant.principal_id,
    grant.role_id,
    grant.resource_type ?? "",
    grant.resource_id ?? "",
    grant.source,
  ].join("\u0000");
}

function hashCanonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
