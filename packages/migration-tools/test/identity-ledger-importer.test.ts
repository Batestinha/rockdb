import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  IdentityLedgerImportError,
  runIdentityLedgerImport,
  verifyIdentityLedgerArtifact,
} from "../src/identity-ledger-importer.js";
import { publicKeySpkiSha256, signLedger } from "../src/signature.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const roleId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const issuer = "https://accounts.topomare.test/realms/topomare";
const piwigoNamespace = "topomare-piwigo-production";
const wabpNamespace = "topomare-wabp-production";
const wabpSubjectOne = "cm4waidentity0001abcdefghij";
const wabpSubjectTwo = "cm4waidentity0002abcdefghij";

const ledgerInput = {
  version: 2 as const,
  issuer,
  providerNamespaces: {
    oidc: issuer,
    piwigo: piwigoNamespace,
    wabp: wabpNamespace,
  },
  generatedAt: "2026-08-16T10:00:00+00:00",
  rows: [{
    topomareUserId: userId,
    displayName: "Test Climber",
    locale: "pt-PT",
    accountState: "ACTIVE" as const,
    oidcIdentity: {
      providerNamespace: issuer,
      providerSubject: "keycloak-subject-one",
    },
    piwigoIdentity: {
      providerNamespace: piwigoNamespace,
      providerSubject: 2,
    },
    wabpIdentities: [
      { providerNamespace: wabpNamespace, providerSubject: wabpSubjectTwo },
      { providerNamespace: wabpNamespace, providerSubject: wabpSubjectOne },
    ],
    wabpScopeLinks: [],
    grants: [{ applicationKey: "gallery", roleKey: "viewer" }],
  }],
  evidenceDigests: {
    oidcEnrollment: "c".repeat(64),
    piwigo: "a".repeat(64),
    wabp: "b".repeat(64),
  },
};

type VerifiedArtifact = ReturnType<typeof verifyIdentityLedgerArtifact>;

function artifact(): {
  verified: VerifiedArtifact;
  raw: {
    ledgerInput: unknown;
    signatureInput: unknown;
    publicKey: ReturnType<typeof generateKeyPairSync>["publicKey"];
    expectationsInput: unknown;
  };
} {
  const keys = generateKeyPairSync("ed25519");
  const signature = signLedger(ledgerInput, keys.privateKey, "cutover-v2-2026-08");
  const expectationsInput = {
    schemaVersion: 1,
    expectedIssuer: issuer,
    expectedKeyId: "cutover-v2-2026-08",
    expectedPublicKeySpkiSha256: publicKeySpkiSha256(keys.publicKey),
    expectedEvidenceDigests: ledgerInput.evidenceDigests,
    expectedProviderNamespaces: {
      piwigo: piwigoNamespace,
      wabp: wabpNamespace,
    },
  };
  const raw = {
    ledgerInput,
    signatureInput: signature,
    publicKey: keys.publicKey,
    expectationsInput,
  };
  return { verified: verifyIdentityLedgerArtifact(raw), raw };
}

interface FakeState {
  receipt?: Record<string, unknown>;
  user?: Record<string, unknown>;
  oidc?: Array<Record<string, unknown>>;
  piwigo?: Array<Record<string, unknown>>;
  wabp?: Array<Record<string, unknown>>;
  grants?: Array<Record<string, unknown>>;
  roles?: Array<Record<string, unknown>>;
}

class FakeClient {
  readonly calls: Array<{ sql: string; values: readonly unknown[] }> = [];
  released = false;

  constructor(readonly state: FakeState = {}) {}

  async query<Row = Record<string, unknown>>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ rows: Row[] }> {
    const sql = text.replace(/\s+/gu, " ").trim();
    this.calls.push({ sql, values });
    if (
      sql.startsWith("BEGIN") ||
      sql === "COMMIT" ||
      sql === "ROLLBACK" ||
      sql.includes("pg_advisory_xact_lock")
    ) {
      return { rows: [] };
    }
    if (sql.includes("FROM iam.identity_migration_ledgers")) {
      return { rows: (this.state.receipt ? [this.state.receipt] : []) as Row[] };
    }
    if (sql.includes("FROM unnest($1::uuid[])")) {
      const requested = (values[0] as string[])[0];
      return {
        rows: [this.state.user ?? {
          requested_id: requested,
          kind: null,
          status: null,
          display_name: null,
          locale: null,
        }] as Row[],
      };
    }
    if (sql.includes("FROM iam.external_identities")) {
      return { rows: (this.state.oidc ?? []) as Row[] };
    }
    if (sql.includes("FROM iam.piwigo_user_links")) {
      return { rows: (this.state.piwigo ?? []) as Row[] };
    }
    if (sql.includes("FROM iam.wabp_identity_links")) {
      return { rows: (this.state.wabp ?? []) as Row[] };
    }
    if (sql.includes("FROM iam.roles")) {
      return {
        rows: (this.state.roles ?? [
          { id: roleId, application_key: "gallery", key: "viewer" },
        ]) as Row[],
      };
    }
    if (sql.includes("FROM iam.role_grants")) {
      return { rows: (this.state.grants ?? []) as Row[] };
    }
    if (sql.startsWith("INSERT INTO audit.events")) {
      return { rows: [{ id: "41" }] as Row[] };
    }
    if (sql.startsWith("INSERT INTO")) {
      return { rows: [] };
    }
    throw new Error(`unexpected SQL in fake client: ${sql}`);
  }

  release(): void {
    this.released = true;
  }
}

function fakePool(client: FakeClient) {
  return { connect: async () => client } as never;
}

function exactState(
  verified: VerifiedArtifact,
  planSha256: string,
): FakeState {
  const batchSource = `identity-ledger:${verified.signature.contentSha256}`;
  return {
    receipt: {
      ledger_version: 2,
      content_sha256: verified.signature.contentSha256,
      signature_algorithm: verified.signature.algorithm,
      signature_key_id: verified.signature.keyId,
      public_key_spki_sha256: verified.publicKeySpkiSha256,
      signature_base64: verified.signature.signatureBase64,
      issuer,
      generated_at: new Date(ledgerInput.generatedAt),
      oidc_enrollment_sha256: ledgerInput.evidenceDigests.oidcEnrollment,
      piwigo_evidence_sha256: ledgerInput.evidenceDigests.piwigo,
      wabp_evidence_sha256: ledgerInput.evidenceDigests.wabp,
      piwigo_provider_namespace: piwigoNamespace,
      wabp_provider_namespace: wabpNamespace,
      row_count: 1,
      plan_sha256: planSha256,
      applied_audit_event_id: "41",
    },
    user: {
      requested_id: userId,
      kind: "USER",
      status: "ACTIVE",
      display_name: "Test Climber",
      locale: "pt-PT",
    },
    oidc: [{
      user_id: userId,
      provider_namespace: issuer,
      provider_subject: "keycloak-subject-one",
    }],
    piwigo: [{
      user_id: userId,
      provider_namespace: piwigoNamespace,
      provider_subject: "2",
      provenance: "LEDGER",
      ledger_content_sha256: verified.signature.contentSha256,
    }],
    wabp: [wabpSubjectOne, wabpSubjectTwo].map((providerSubject) => ({
      user_id: userId,
      provider_namespace: wabpNamespace,
      provider_subject: providerSubject,
      provenance: "LEDGER",
      ledger_content_sha256: verified.signature.contentSha256,
    })),
    grants: [{
      principal_id: userId,
      role_id: roleId,
      resource_type: null,
      resource_id: null,
      effect: "ALLOW",
      source: batchSource,
      expires_at: null,
    }],
  };
}

describe("central identity-ledger importer", () => {
  it("verifies all three evidence digests and provider namespaces", () => {
    const { verified, raw } = artifact();
    expect(verified.ledger.version).toBe(2);
    expect(() => verifyIdentityLedgerArtifact({
      ledgerInput,
      signatureInput: verified.signature,
      publicKey: generateKeyPairSync("ed25519").publicKey,
      expectationsInput: verified.expectations,
    })).toThrow(/signature is invalid/u);

    const keys = generateKeyPairSync("ed25519");
    const signature = signLedger(ledgerInput, keys.privateKey, "cutover-v2-2026-08");
    expect(() => verifyIdentityLedgerArtifact({
      ledgerInput,
      signatureInput: signature,
      publicKey: keys.publicKey,
      expectationsInput: {
        ...verified.expectations,
        expectedEvidenceDigests: {
          ...ledgerInput.evidenceDigests,
          oidcEnrollment: "f".repeat(64),
        },
      },
    })).toThrowError(IdentityLedgerImportError);

    expect(() => verifyIdentityLedgerArtifact({
      ...raw,
      expectationsInput: {
        ...verified.expectations,
        expectedPublicKeySpkiSha256: "f".repeat(64),
      },
    })).toThrowError(IdentityLedgerImportError);
  });

  it("reverifies raw input before connecting and rejects a hand-built bypass", async () => {
    const { verified, raw } = artifact();
    const mutatedLedger = structuredClone(raw.ledgerInput) as typeof ledgerInput;
    mutatedLedger.rows[0].displayName = "Forged Profile";
    let connectCalls = 0;
    const pool = {
      connect: async () => {
        connectCalls += 1;
        return new FakeClient();
      },
    } as never;

    await expect(runIdentityLedgerImport({
      pool,
      ...raw,
      ledgerInput: mutatedLedger,
      mode: "apply",
      expectedPlanSha256: "0".repeat(64),
    })).rejects.toThrow(/digest/u);
    await expect(runIdentityLedgerImport({
      pool,
      artifact: verified,
      mode: "apply",
    } as never)).rejects.toThrow();
    expect(connectCalls).toBe(0);
  });

  it("runs dry-run under the apply lock and rolls back without writes", async () => {
    const { verified, raw } = artifact();
    const client = new FakeClient();
    const report = await runIdentityLedgerImport({
      pool: fakePool(client),
      ...raw,
      mode: "dry-run",
    });

    expect(report).toMatchObject({
      mode: "dry-run",
      outcome: "planned",
      totals: {
        usersCreate: 1,
        oidcIdentitiesCreate: 1,
        piwigoLinksCreate: 1,
        wabpLinksCreate: 2,
        grantsCreate: 1,
      },
    });
    expect(client.calls[0]?.sql).toBe("BEGIN ISOLATION LEVEL SERIALIZABLE");
    expect(client.calls[1]?.sql).toContain("pg_advisory_xact_lock");
    expect(client.calls.at(-1)?.sql).toBe("ROLLBACK");
    expect(client.calls.some((call) => call.sql.startsWith("INSERT"))).toBe(false);
    expect(client.released).toBe(true);
  });

  it("binds the reviewed plan to the exact signing public key", async () => {
    const first = artifact();
    const secondKeys = generateKeyPairSync("ed25519");
    const secondSignature = signLedger(
      ledgerInput,
      secondKeys.privateKey,
      "cutover-v2-2026-08",
    );
    const secondRaw = {
      ledgerInput,
      signatureInput: secondSignature,
      publicKey: secondKeys.publicKey,
      expectationsInput: {
        ...first.verified.expectations,
        expectedPublicKeySpkiSha256: publicKeySpkiSha256(secondKeys.publicKey),
      },
    };
    const [firstPlan, secondPlan] = await Promise.all([
      runIdentityLedgerImport({
        pool: fakePool(new FakeClient()),
        ...first.raw,
        mode: "dry-run",
      }),
      runIdentityLedgerImport({
        pool: fakePool(new FakeClient()),
        ...secondRaw,
        mode: "dry-run",
      }),
    ]);
    expect(firstPlan.ledgerContentSha256).toBe(secondPlan.ledgerContentSha256);
    expect(firstPlan.planSha256).not.toBe(secondPlan.planSha256);
  });

  it("applies users, links, deterministic ALLOW grants, receipt, and audit atomically", async () => {
    const { verified, raw } = artifact();
    const approved = await runIdentityLedgerImport({
      pool: fakePool(new FakeClient()),
      ...raw,
      mode: "dry-run",
    });
    const client = new FakeClient();
    const report = await runIdentityLedgerImport({
      pool: fakePool(client),
      ...raw,
      mode: "apply",
      expectedPlanSha256: approved.planSha256,
    });

    expect(report).toMatchObject({ mode: "apply", outcome: "applied", auditEventId: "41" });
    expect(report.signature.publicKeySpkiSha256).toBe(verified.publicKeySpkiSha256);
    expect(client.calls.at(-1)?.sql).toBe("COMMIT");
    const writes = client.calls.filter((call) => call.sql.startsWith("INSERT"));
    expect(writes[0]?.sql).toContain("INSERT INTO audit.events");
    expect(JSON.parse(String(writes[0]?.values[4]))).toMatchObject({
      signature: { publicKeySpkiSha256: verified.publicKeySpkiSha256 },
    });
    expect(writes[1]?.sql).toContain("INSERT INTO iam.identity_migration_ledgers");
    expect(writes[1]?.values).toContain(verified.publicKeySpkiSha256);
    const grantWrite = writes.find((call) => call.sql.includes("iam.role_grants"));
    expect(grantWrite?.sql).toContain("'ALLOW'");
    expect(grantWrite?.values).toContain(`identity-ledger:${verified.signature.contentSha256}`);
    const projectionWrites = writes.filter((call) =>
      call.sql.includes("iam.piwigo_user_links") || call.sql.includes("iam.wabp_identity_links")
    );
    expect(projectionWrites).toHaveLength(3);
    for (const write of projectionWrites) {
      expect(write.sql).toContain("'LEDGER'");
      expect(write.values).toContain("41");
    }
  });

  it("replays exactly with multiple WABP subjects and performs no writes", async () => {
    const { verified, raw } = artifact();
    const dryClient = new FakeClient();
    const dryRun = await runIdentityLedgerImport({
      pool: fakePool(dryClient),
      ...raw,
      mode: "dry-run",
    });
    const replayClient = new FakeClient(exactState(verified, dryRun.planSha256));
    const replay = await runIdentityLedgerImport({
      pool: fakePool(replayClient),
      ...raw,
      mode: "apply",
      expectedPlanSha256: dryRun.planSha256,
    });

    expect(replay).toMatchObject({ outcome: "replayed", auditEventId: "41" });
    expect(replay.planSha256).toBe(dryRun.planSha256);
    expect(replay.totals.wabpLinksUnchanged).toBe(2);
    expect(replayClient.calls.some((call) => call.sql.startsWith("INSERT"))).toBe(false);
    expect(replayClient.calls.at(-1)?.sql).toBe("COMMIT");
  });

  it("makes the reviewed dry-run plan hash an apply gate", async () => {
    const { raw } = artifact();
    const approved = await runIdentityLedgerImport({
      pool: fakePool(new FakeClient()),
      ...raw,
      mode: "dry-run",
    });
    const changedRoleClient = new FakeClient({
      roles: [{
        id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
        application_key: "gallery",
        key: "viewer",
      }],
    });
    await expect(runIdentityLedgerImport({
      pool: fakePool(changedRoleClient),
      ...raw,
      mode: "apply",
      expectedPlanSha256: approved.planSha256,
    })).rejects.toMatchObject({ code: "PLAN_APPROVAL_MISMATCH" });
    expect(changedRoleClient.calls.some((call) => call.sql.startsWith("INSERT"))).toBe(false);
    expect(changedRoleClient.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("fails a dry-run when an existing receipt has drifted projections", async () => {
    const { verified, raw } = artifact();
    const approved = await runIdentityLedgerImport({
      pool: fakePool(new FakeClient()),
      ...raw,
      mode: "dry-run",
    });
    const state = exactState(verified, approved.planSha256);
    state.wabp = (state.wabp ?? []).slice(0, 1);
    const driftedClient = new FakeClient(state);
    await expect(runIdentityLedgerImport({
      pool: fakePool(driftedClient),
      ...raw,
      mode: "dry-run",
    })).rejects.toMatchObject({ code: "REPLAY_DIVERGED" });
    expect(driftedClient.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("fails closed and rolls back on an undeclared ledger projection", async () => {
    const { verified, raw } = artifact();
    const dryClient = new FakeClient();
    const dryRun = await runIdentityLedgerImport({
      pool: fakePool(dryClient),
      ...raw,
      mode: "dry-run",
    });
    const state = exactState(verified, dryRun.planSha256);
    state.wabp?.push({
      user_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
      provider_namespace: wabpNamespace,
      provider_subject: "cm4waidentity9999abcdefghij",
      provenance: "LEDGER",
      ledger_content_sha256: verified.signature.contentSha256,
    });
    const conflictClient = new FakeClient(state);

    await expect(runIdentityLedgerImport({
      pool: fakePool(conflictClient),
      ...raw,
      mode: "apply",
      expectedPlanSha256: dryRun.planSha256,
    })).rejects.toMatchObject({ code: "LINK_CONFLICT" });
    expect(conflictClient.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("rejects a divergent singleton receipt", async () => {
    const { raw } = artifact();
    const client = new FakeClient({
      receipt: { content_sha256: "f".repeat(64) },
    });
    await expect(runIdentityLedgerImport({
      pool: fakePool(client),
      ...raw,
      mode: "apply",
      expectedPlanSha256: "0".repeat(64),
    })).rejects.toMatchObject({ code: "LEDGER_ALREADY_APPLIED" });
    expect(client.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("rejects undeclared grants in the deterministic batch", async () => {
    const { verified, raw } = artifact();
    const client = new FakeClient({
      grants: [{
        principal_id: userId,
        role_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
        resource_type: null,
        resource_id: null,
        effect: "ALLOW",
        source: `identity-ledger:${verified.signature.contentSha256}`,
        expires_at: null,
      }],
    });
    await expect(runIdentityLedgerImport({
      pool: fakePool(client),
      ...raw,
      mode: "apply",
      expectedPlanSha256: "0".repeat(64),
    })).rejects.toMatchObject({ code: "GRANT_CONFLICT" });
    expect(client.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it("rejects an exact grant batch pre-seeded before the receipt", async () => {
    const { verified, raw } = artifact();
    const client = new FakeClient({
      grants: [{
        principal_id: userId,
        role_id: roleId,
        resource_type: null,
        resource_id: null,
        effect: "ALLOW",
        source: `identity-ledger:${verified.signature.contentSha256}`,
        expires_at: null,
      }],
    });
    await expect(runIdentityLedgerImport({
      pool: fakePool(client),
      ...raw,
      mode: "apply",
      expectedPlanSha256: "0".repeat(64),
    })).rejects.toMatchObject({ code: "GRANT_CONFLICT" });
    expect(client.calls.at(-1)?.sql).toBe("ROLLBACK");
  });

  it.each([
    {
      label: "user profile",
      state: {
        user: {
          requested_id: userId,
          kind: "USER",
          status: "SUSPENDED",
          display_name: "Test Climber",
          locale: "pt-PT",
        },
      },
      code: "USER_CONFLICT",
    },
    {
      label: "OIDC identity",
      state: {
        oidc: [{
          user_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
          provider_namespace: issuer,
          provider_subject: "keycloak-subject-one",
        }],
      },
      code: "IDENTITY_CONFLICT",
    },
    {
      label: "role resolution",
      state: { roles: [] },
      code: "ROLE_NOT_FOUND",
    },
  ])("rejects a divergent $label", async ({ state, code }) => {
    const { raw } = artifact();
    const client = new FakeClient(state);
    await expect(runIdentityLedgerImport({
      pool: fakePool(client),
      ...raw,
      mode: "apply",
      expectedPlanSha256: "0".repeat(64),
    })).rejects.toMatchObject({ code });
    expect(client.calls.at(-1)?.sql).toBe("ROLLBACK");
  });
});
