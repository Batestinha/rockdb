import { createHash, generateKeyPairSync } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "@topomare/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { runIdentityLedgerCli } from "../src/cli.js";
import { composeIdentityMigrationLedgerV2 } from "../src/identity-ledger-composer.js";
import { publicKeySpkiSha256, signLedger } from "../src/signature.js";
import {
  captureEpochManifestPayload,
  sha256 as captureSha256,
} from "./capture-epoch-test-helper.js";

const compositionFixtureUrl = new URL(
  "./fixtures/identity-ledger-composer-v1.json",
  import.meta.url,
);
const temporaryDirectories: string[] = [];

interface CompositionFixture {
  oidcEnrollment: unknown;
  piwigo: unknown;
  wabp: unknown;
  operatorMapping: unknown;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    ),
  );
});

async function commandFixture() {
  const directory = await mkdtemp(join(tmpdir(), "topomare-ledger-cli-"));
  temporaryDirectories.push(directory);
  await chmod(directory, 0o700);
  const source = JSON.parse(
    await readFile(compositionFixtureUrl, "utf8"),
  ) as CompositionFixture;
  const manifestPayload = captureEpochManifestPayload();
  const captureEpochSha256 = captureSha256(manifestPayload);
  const artifacts = {
    oidcEnrollment: canonicalJson({
      ...(source.oidcEnrollment as Record<string, unknown>),
      captureEpochSha256,
    }),
    piwigo: canonicalJson({
      ...(source.piwigo as Record<string, unknown>),
      captureEpochSha256,
    }),
    wabp: canonicalJson({
      ...(source.wabp as Record<string, unknown>),
      captureEpochSha256,
    }),
    operatorMapping: canonicalJson({
      ...(source.operatorMapping as Record<string, unknown>),
      captureEpochSha256,
    }),
  };
  const composed = composeIdentityMigrationLedgerV2({
    oidcEnrollment: compositionInput(artifacts.oidcEnrollment),
    piwigo: compositionInput(artifacts.piwigo),
    wabp: compositionInput(artifacts.wabp),
    operatorMapping: compositionInput(artifacts.operatorMapping),
  });
  const keys = generateKeyPairSync("ed25519");
  const signature = signLedger(composed.ledger, keys.privateKey, "cli-test-v2");
  const expectations = {
    schemaVersion: 1,
    expectedIssuer: composed.ledger.issuer,
    expectedKeyId: "cli-test-v2",
    expectedPublicKeySpkiSha256: publicKeySpkiSha256(keys.publicKey),
    expectedEvidenceDigests: composed.ledger.evidenceDigests,
    expectedProviderNamespaces: {
      piwigo: composed.ledger.providerNamespaces.piwigo,
      wabp: composed.ledger.providerNamespaces.wabp,
    },
    expectedComposition: {
      operatorConsoleOwnerTopomareUserId:
        composed.ledger.operatorConsoleOwnerTopomareUserId,
      ...composed.ledger.composition,
    },
  };
  const paths = {
    captureEpochManifest: join(directory, "capture-epoch.json"),
    ledger: join(directory, "ledger.json"),
    operatorMapping: join(directory, "operator-mapping.json"),
    reconciliationReport: join(directory, "reconciliation-report.json"),
    signature: join(directory, "signature.json"),
    privateKey: join(directory, "private.pem"),
    publicKey: join(directory, "public.pem"),
    expectations: join(directory, "expectations.json"),
    report: join(directory, "report.json"),
  };
  await Promise.all([
    writePrivate(paths.captureEpochManifest, manifestPayload),
    writePrivate(paths.ledger, composed.ledgerCanonicalPayload),
    writePrivate(paths.operatorMapping, artifacts.operatorMapping),
    writePrivate(
      paths.reconciliationReport,
      composed.reconciliationReportCanonicalPayload,
    ),
    writePrivate(paths.signature, canonicalJson(signature)),
    writePrivate(
      paths.privateKey,
      keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    ),
    writePrivate(
      paths.publicKey,
      keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
    ),
    writePrivate(paths.expectations, canonicalJson(expectations)),
  ]);
  return {
    paths,
    signature,
    ledger: composed.ledger,
    ledgerPayload: composed.ledgerCanonicalPayload,
  };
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
      return { rows: (values[0] as string[]).map((requestedId) => ({
        requested_id: requestedId,
        kind: null,
        status: null,
        display_name: null,
        locale: null,
      })) as Row[] };
    }
    if (
      sql.includes("FROM iam.external_identities") ||
      sql.includes("FROM iam.piwigo_user_links") ||
      sql.includes("FROM iam.wabp_identity_links") ||
      sql.includes("FROM effective_principals") ||
      sql.includes("JOIN iam.role_permissions") ||
      sql.includes("FROM iam.role_grants")
    ) {
      return { rows: [] };
    }
    if (sql.includes("FROM iam.roles")) {
      return { rows: [
        {
          id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
          application_key: "gallery",
          key: "contributor",
        },
        {
          id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d32",
          application_key: "operator-console",
          key: "platform-operator",
        },
      ] as Row[] };
    }
    throw new Error(`unexpected SQL in CLI fake: ${sql}`);
  }

  release(): void {}
}

function importArguments(
  paths: Awaited<ReturnType<typeof commandFixture>>["paths"],
): string[] {
  return [
    "import",
    "--dry-run",
    "--capture-epoch-manifest", paths.captureEpochManifest,
    "--ledger", paths.ledger,
    "--operator-mapping", paths.operatorMapping,
    "--reconciliation-report", paths.reconciliationReport,
    "--signature", paths.signature,
    "--public-key", paths.publicKey,
    "--expectations", paths.expectations,
    "--report", paths.report,
  ];
}

function signArguments(
  paths: Awaited<ReturnType<typeof commandFixture>>["paths"],
  signaturePath: string,
): string[] {
  return [
    "sign",
    "--capture-epoch-manifest", paths.captureEpochManifest,
    "--ledger", paths.ledger,
    "--operator-mapping", paths.operatorMapping,
    "--reconciliation-report", paths.reconciliationReport,
    "--private-key", paths.privateKey,
    "--key-id", "cli-test-v2",
    "--signature", signaturePath,
  ];
}

function verifyArguments(
  paths: Awaited<ReturnType<typeof commandFixture>>["paths"],
  signaturePath = paths.signature,
): string[] {
  return [
    "verify",
    "--capture-epoch-manifest", paths.captureEpochManifest,
    "--ledger", paths.ledger,
    "--operator-mapping", paths.operatorMapping,
    "--reconciliation-report", paths.reconciliationReport,
    "--signature", signaturePath,
    "--public-key", paths.publicKey,
  ];
}

describe("identity-ledger CLI", () => {
  it("signs and verifies only the exact reviewed private composition artifacts", async () => {
    const fixture = await commandFixture();
    const signatureOutput = join(
      dirname(fixture.paths.ledger),
      "new-signature.json",
    );
    let stdout = "";
    const dependencies = noDatabaseDependencies((message) => { stdout += message; });

    await runIdentityLedgerCli(
      signArguments(fixture.paths, signatureOutput),
      dependencies,
    );
    expect((await stat(signatureOutput)).mode & 0o777).toBe(0o600);
    const signaturePayload = await readFile(signatureOutput, "utf8");
    expect(signaturePayload).toBe(canonicalJson(JSON.parse(signaturePayload)));
    await runIdentityLedgerCli(
      verifyArguments(fixture.paths, signatureOutput),
      dependencies,
    );
    expect(stdout).toBe(
      "identity ledger signature written securely\n" +
      "identity ledger signature verified\n",
    );

    await expect(runIdentityLedgerCli(
      signArguments(fixture.paths, signatureOutput),
      dependencies,
    )).rejects.toMatchObject({ code: "ARTIFACT_ALREADY_EXISTS" });
  });

  it("writes a new 0600 import report without exposing profile data and never overwrites it", async () => {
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
    const reportPayload = await readFile(fixture.paths.report, "utf8");
    expect(reportPayload).toBe(canonicalJson(JSON.parse(reportPayload)));
    expect(JSON.parse(reportPayload)).toMatchObject({
      mode: "dry-run",
      outcome: "planned",
    });
    expect(stdout).not.toContain("Mapped Eleven");
    expect(stdout).not.toContain(fixture.signature.contentSha256);
    expect(poolCreations).toBe(1);
    expect(poolEnds).toBe(1);

    await expect(runIdentityLedgerCli(importArguments(fixture.paths), dependencies))
      .rejects.toMatchObject({ code: "ARTIFACT_ALREADY_EXISTS" });
    expect(poolCreations).toBe(1);
    expect(poolEnds).toBe(1);
  });

  it("rejects operator-mapping or reconciliation-report tampering before signing or pool creation", async () => {
    const signFixture = await commandFixture();
    const mapping = JSON.parse(
      await readFile(signFixture.paths.operatorMapping, "utf8"),
    );
    mapping.users[0].displayName = "Tampered Mapping";
    await writeFile(
      signFixture.paths.operatorMapping,
      canonicalJson(mapping),
      { mode: 0o600 },
    );
    const signatureOutput = join(
      dirname(signFixture.paths.ledger),
      "must-not-exist.signature.json",
    );
    await expect(runIdentityLedgerCli(
      signArguments(signFixture.paths, signatureOutput),
      noDatabaseDependencies(),
    )).rejects.toThrow(/operator mapping digest/u);
    await expect(stat(signatureOutput)).rejects.toMatchObject({ code: "ENOENT" });

    const importFixture = await commandFixture();
    const reconciliation = JSON.parse(
      await readFile(importFixture.paths.reconciliationReport, "utf8"),
    );
    reconciliation.coverage.piwigoHumanCount += 1;
    await writeFile(
      importFixture.paths.reconciliationReport,
      canonicalJson(reconciliation),
      { mode: 0o600 },
    );
    let poolCreations = 0;
    await expect(runIdentityLedgerCli(importArguments(importFixture.paths), {
      createPool: () => {
        poolCreations += 1;
        throw new Error("pool must not be created");
      },
      environment: {
        TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL:
          "postgresql://operator:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: () => undefined,
    })).rejects.toThrow(/reconciliation report digest/u);
    expect(poolCreations).toBe(0);
  });

  it("rejects noncanonical ledger, mapping, and reconciliation-report bytes", async () => {
    for (const key of [
      "ledger",
      "operatorMapping",
      "reconciliationReport",
    ] as const) {
      const fixture = await commandFixture();
      const path = fixture.paths[key];
      await writeFile(
        path,
        `${JSON.stringify(JSON.parse(await readFile(path, "utf8")), null, 2)}\n`,
        { mode: 0o600 },
      );
      await expect(runIdentityLedgerCli(
        verifyArguments(fixture.paths),
        noDatabaseDependencies(),
      )).rejects.toThrow(/must use canonical JSON bytes/u);
    }
  });

  it("rejects symlinked and non-owner-private sensitive inputs", async () => {
    const symlinkFixture = await commandFixture();
    const realPublicKey = `${symlinkFixture.paths.publicKey}.real`;
    await rename(symlinkFixture.paths.publicKey, realPublicKey);
    await symlink(realPublicKey, symlinkFixture.paths.publicKey);
    await expect(runIdentityLedgerCli(
      verifyArguments(symlinkFixture.paths),
      noDatabaseDependencies(),
    )).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });

    const modeFixture = await commandFixture();
    await chmod(modeFixture.paths.expectations, 0o640);
    let poolCreations = 0;
    await expect(runIdentityLedgerCli(importArguments(modeFixture.paths), {
      createPool: () => {
        poolCreations += 1;
        throw new Error("pool must not be created");
      },
      environment: {
        TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL:
          "postgresql://operator:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: () => undefined,
    })).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });
    expect(poolCreations).toBe(0);
  });

  it("preflights the complete secure report destination before creating a pool", async () => {
    const insecureDirectoryFixture = await commandFixture();
    await chmod(dirname(insecureDirectoryFixture.paths.report), 0o750);
    let poolCreations = 0;
    const dependencies = {
      createPool: () => {
        poolCreations += 1;
        throw new Error("pool must not be created");
      },
      environment: {
        TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL:
          "postgresql://operator:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: () => undefined,
    };
    await expect(runIdentityLedgerCli(
      importArguments(insecureDirectoryFixture.paths),
      dependencies,
    )).rejects.toMatchObject({ code: "INSECURE_OUTPUT_DIRECTORY" });
    expect(poolCreations).toBe(0);

    const relativePathFixture = await commandFixture();
    const relativeArguments = importArguments(relativePathFixture.paths);
    relativeArguments[relativeArguments.indexOf("--report") + 1] =
      "relative-report.json";
    await expect(runIdentityLedgerCli(
      relativeArguments,
      dependencies,
    )).rejects.toMatchObject({ code: "INVALID_ARTIFACT_PATH" });
    expect(poolCreations).toBe(0);
  });

  it("requires the manifest and two reviewed composition artifacts for sign, verify, and import", async () => {
    const fixture = await commandFixture();
    const cases = [
      {
        argv: signArguments(fixture.paths, `${fixture.paths.signature}.new`),
        command: "sign",
      },
      { argv: verifyArguments(fixture.paths), command: "verify" },
      { argv: importArguments(fixture.paths), command: "import" },
    ];
    for (const testCase of cases) {
      await expect(runIdentityLedgerCli(
        withoutOption(testCase.argv, "--capture-epoch-manifest"),
        noDatabaseDependencies(),
      )).rejects.toThrow(
        `${testCase.command} requires --capture-epoch-manifest`,
      );
      await expect(runIdentityLedgerCli(
        withoutOption(testCase.argv, "--operator-mapping"),
        noDatabaseDependencies(),
      )).rejects.toThrow(`${testCase.command} requires --operator-mapping`);
      await expect(runIdentityLedgerCli(
        withoutOption(testCase.argv, "--reconciliation-report"),
        noDatabaseDependencies(),
      )).rejects.toThrow(`${testCase.command} requires --reconciliation-report`);
    }
  });

  it("rejects a changed capture manifest before signing or creating a pool", async () => {
    const signFixture = await commandFixture();
    await writeFile(
      signFixture.paths.captureEpochManifest,
      captureEpochManifestPayload({ keycloakRealmSnapshotSha256: "a".repeat(64) }),
      { mode: 0o600 },
    );
    const signatureOutput = join(
      dirname(signFixture.paths.ledger),
      "must-not-exist.signature.json",
    );
    await expect(runIdentityLedgerCli(
      signArguments(signFixture.paths, signatureOutput),
      noDatabaseDependencies(),
    )).rejects.toThrow(/capture epoch manifest/u);
    await expect(stat(signatureOutput)).rejects.toMatchObject({ code: "ENOENT" });

    const importFixture = await commandFixture();
    await writeFile(
      importFixture.paths.captureEpochManifest,
      captureEpochManifestPayload({ captureEpochUuid: "0198b63a-c716-7ced-a969-7e11f03a9086" }),
      { mode: 0o600 },
    );
    let poolCreations = 0;
    await expect(runIdentityLedgerCli(importArguments(importFixture.paths), {
      createPool: () => {
        poolCreations += 1;
        throw new Error("pool must not be created");
      },
      environment: {
        TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL:
          "postgresql://operator:secret@127.0.0.1:5432/topomare",
      },
      writeStdout: () => undefined,
    })).rejects.toThrow(/capture epoch manifest/u);
    expect(poolCreations).toBe(0);
  });

  it("rejects an invalid signature before creating or connecting a pool", async () => {
    const fixture = await commandFixture();
    const signature = JSON.parse(await readFile(fixture.paths.signature, "utf8"));
    signature.signatureBase64 = `${"A".repeat(86)}==`;
    await writeFile(
      fixture.paths.signature,
      canonicalJson(signature),
      { mode: 0o600 },
    );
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

  it("uses a bounded private database URL file and rejects a symlinked one", async () => {
    const fixture = await commandFixture();
    const databaseUrl = join(
      dirname(fixture.paths.ledger),
      "migration-database-url",
    );
    await writePrivate(
      databaseUrl,
      "postgresql://operator:secret@127.0.0.1:5432/topomare\n",
    );
    const argv = [
      ...importArguments(fixture.paths),
      "--identity-migration-database-url-file",
      databaseUrl,
    ];
    let poolCreations = 0;
    await runIdentityLedgerCli(argv, {
      createPool: () => {
        poolCreations += 1;
        return {
          connect: async () => new DryRunClient() as never,
          end: async () => undefined,
        };
      },
      environment: {},
      writeStdout: () => undefined,
    });
    expect(poolCreations).toBe(1);

    const symlinkFixture = await commandFixture();
    const realUrl = `${databaseUrl}.real`;
    await rename(databaseUrl, realUrl);
    await symlink(realUrl, databaseUrl);
    const symlinkArgv = [
      ...importArguments(symlinkFixture.paths),
      "--identity-migration-database-url-file",
      databaseUrl,
    ];
    await expect(runIdentityLedgerCli(symlinkArgv, {
      createPool: () => {
        throw new Error("pool must not be created");
      },
      environment: {},
      writeStdout: () => undefined,
    })).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });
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

function compositionInput(canonicalPayload: string): {
  canonicalPayload: string;
  sha256: string;
} {
  return {
    canonicalPayload,
    sha256: createHash("sha256").update(canonicalPayload, "utf8").digest("hex"),
  };
}

async function writePrivate(path: string, payload: string): Promise<void> {
  await writeFile(path, payload, { mode: 0o600, flag: "wx" });
}

function withoutOption(argv: readonly string[], option: string): string[] {
  const index = argv.indexOf(option);
  return index < 0
    ? [...argv]
    : [...argv.slice(0, index), ...argv.slice(index + 2)];
}

function noDatabaseDependencies(writeStdout = (_message: string) => undefined) {
  return {
    createPool: () => {
      throw new Error("pool must not be created");
    },
    environment: {},
    writeStdout,
  };
}
