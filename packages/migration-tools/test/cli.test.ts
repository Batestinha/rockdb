import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runIdentityLedgerCli } from "../src/cli.js";
import { publicKeySpkiSha256, signLedger } from "../src/signature.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true })
  ));
});

async function commandFixture() {
  const directory = await mkdtemp(join(tmpdir(), "topomare-ledger-cli-"));
  temporaryDirectories.push(directory);
  const issuer = "https://accounts.topomare.test/realms/topomare";
  const ledger = {
    version: 2 as const,
    issuer,
    providerNamespaces: {
      oidc: issuer,
      piwigo: "topomare-piwigo-production",
      wabp: "topomare-wabp-production",
    },
    generatedAt: "2026-08-16T10:00:00+00:00",
    rows: [{
      topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
      displayName: "Private Test Profile",
      accountState: "ACTIVE" as const,
      oidcIdentity: { providerNamespace: issuer, providerSubject: "subject-one" },
      piwigoIdentity: {
        providerNamespace: "topomare-piwigo-production",
        providerSubject: 2,
      },
      wabpIdentities: [],
      wabpScopeLinks: [],
      grants: [],
    }],
    evidenceDigests: {
      oidcEnrollment: "c".repeat(64),
      piwigo: "a".repeat(64),
      wabp: "b".repeat(64),
    },
  };
  const keys = generateKeyPairSync("ed25519");
  const signature = signLedger(ledger, keys.privateKey, "cli-test-v2");
  const expectations = {
    schemaVersion: 1,
    expectedIssuer: issuer,
    expectedKeyId: "cli-test-v2",
    expectedPublicKeySpkiSha256: publicKeySpkiSha256(keys.publicKey),
    expectedEvidenceDigests: ledger.evidenceDigests,
    expectedProviderNamespaces: {
      piwigo: "topomare-piwigo-production",
      wabp: "topomare-wabp-production",
    },
  };
  const paths = {
    ledger: join(directory, "ledger.json"),
    signature: join(directory, "signature.json"),
    publicKey: join(directory, "public.pem"),
    expectations: join(directory, "expectations.json"),
    report: join(directory, "report.json"),
  };
  await Promise.all([
    writeFile(paths.ledger, JSON.stringify(ledger)),
    writeFile(paths.signature, JSON.stringify(signature)),
    writeFile(paths.publicKey, keys.publicKey.export({ type: "spki", format: "pem" })),
    writeFile(paths.expectations, JSON.stringify(expectations)),
  ]);
  return { paths, signature };
}

class DryRunClient {
  async query<Row = Record<string, unknown>>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<{ rows: Row[] }> {
    const sql = text.replace(/\s+/gu, " ").trim();
    if (
      sql.startsWith("BEGIN") ||
      sql === "ROLLBACK" ||
      sql.includes("pg_advisory_xact_lock")
    ) {
      return { rows: [] };
    }
    if (sql.includes("FROM iam.identity_migration_ledgers")) {
      return { rows: [] };
    }
    if (sql.includes("FROM unnest($1::uuid[])")) {
      return { rows: [{
        requested_id: (values[0] as string[])[0],
        kind: null,
        status: null,
        display_name: null,
        locale: null,
      }] as Row[] };
    }
    if (
      sql.includes("FROM iam.external_identities") ||
      sql.includes("FROM iam.piwigo_user_links") ||
      sql.includes("FROM iam.wabp_identity_links") ||
      sql.includes("FROM iam.roles") ||
      sql.includes("FROM iam.role_grants")
    ) {
      return { rows: [] };
    }
    throw new Error(`unexpected SQL in CLI fake: ${sql}`);
  }

  release(): void {}
}

function importArguments(paths: Awaited<ReturnType<typeof commandFixture>>["paths"]): string[] {
  return [
    "import",
    "--dry-run",
    "--ledger", paths.ledger,
    "--signature", paths.signature,
    "--public-key", paths.publicKey,
    "--expectations", paths.expectations,
    "--report", paths.report,
  ];
}

describe("identity-ledger CLI", () => {
  it("writes a new 0600 report without exposing profile data and never overwrites it", async () => {
    const fixture = await commandFixture();
    let poolCreations = 0;
    let poolEnds = 0;
    let stdout = "";
    const dependencies = {
      createPool: () => {
        poolCreations += 1;
        return {
          connect: async () => new DryRunClient() as never,
          end: async () => { poolEnds += 1; },
        };
      },
      environment: {
        TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL:
          "postgresql://operator:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: (message: string) => { stdout += message; },
    };

    await runIdentityLedgerCli(importArguments(fixture.paths), dependencies);
    expect((await stat(fixture.paths.report)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(fixture.paths.report, "utf8"))).toMatchObject({
      mode: "dry-run",
      outcome: "planned",
    });
    expect(stdout).not.toContain("Private Test Profile");
    expect(stdout).not.toContain(fixture.signature.contentSha256);
    expect(poolCreations).toBe(1);
    expect(poolEnds).toBe(1);

    await expect(runIdentityLedgerCli(importArguments(fixture.paths), dependencies))
      .rejects.toMatchObject({ code: "EEXIST" });
    expect(poolCreations).toBe(1);
    expect(poolEnds).toBe(1);
  });

  it("rejects an invalid signature before creating or connecting a pool", async () => {
    const fixture = await commandFixture();
    const signature = JSON.parse(await readFile(fixture.paths.signature, "utf8"));
    signature.signatureBase64 = `${"A".repeat(86)}==`;
    await writeFile(fixture.paths.signature, JSON.stringify(signature));
    let poolCreations = 0;

    await expect(runIdentityLedgerCli(importArguments(fixture.paths), {
      createPool: () => {
        poolCreations += 1;
        throw new Error("pool must not be created");
      },
      environment: {
        TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL:
          "postgresql://operator:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: () => undefined,
    })).rejects.toThrow(/signature is invalid/u);
    expect(poolCreations).toBe(0);
  });

  it("does not fall back to the ordinary runtime database credential", async () => {
    const fixture = await commandFixture();
    let poolCreations = 0;
    await expect(runIdentityLedgerCli(importArguments(fixture.paths), {
      createPool: () => {
        poolCreations += 1;
        throw new Error("pool must not be created");
      },
      environment: {
        TOPOMARE_DATABASE_URL:
          "postgresql://runtime:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: () => undefined,
    })).rejects.toThrow(/TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL/u);
    expect(poolCreations).toBe(0);
  });
});
