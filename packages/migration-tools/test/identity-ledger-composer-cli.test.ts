import { createHash } from "node:crypto";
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
import { join } from "node:path";
import { canonicalJson } from "@topomare/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { runIdentityLedgerComposerCli } from "../src/identity-ledger-composer-cli.js";
import { composeIdentityMigrationLedgerV2 } from "../src/identity-ledger-composer.js";
import { readPrivateCanonicalArtifact } from "../src/secure-artifact-writer.js";
import {
  captureEpochManifestPayload,
  sha256 as captureSha256,
} from "./capture-epoch-test-helper.js";

const fixtureUrl = new URL("./fixtures/identity-ledger-composer-v1.json", import.meta.url);
const temporaryDirectories: string[] = [];

interface CompositionFixture {
  oidcEnrollment: unknown;
  piwigo: unknown;
  wabp: unknown;
  operatorMapping: unknown;
}

interface PrivateCompositionFiles {
  directory: string;
  captureEpochManifest: string;
  oidcEnrollment: string;
  piwigo: string;
  wabp: string;
  operatorMapping: string;
  payloads: Record<keyof CompositionFixture, string>;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) =>
      rm(path, { recursive: true, force: true })
    ),
  );
});

describe("identity ledger composer CLI", () => {
  it("recomputes exact input digests and writes the composer result without stdout PII", async () => {
    const files = await privateCompositionFiles();
    const ledgerOutput = join(files.directory, "identity-ledger.json");
    const reportOutput = join(files.directory, "identity-reconciliation.json");
    let stdout = "";

    await runIdentityLedgerComposerCli(argumentsFor(files, ledgerOutput, reportOutput), {
      writeStdout: (message) => { stdout += message; },
    });

    const expected = composeIdentityMigrationLedgerV2({
      oidcEnrollment: compositionInput(files.payloads.oidcEnrollment),
      piwigo: compositionInput(files.payloads.piwigo),
      wabp: compositionInput(files.payloads.wabp),
      operatorMapping: compositionInput(files.payloads.operatorMapping),
    });
    expect(await readFile(ledgerOutput, "utf8")).toBe(expected.ledgerCanonicalPayload);
    expect(await readFile(reportOutput, "utf8")).toBe(
      expected.reconciliationReportCanonicalPayload,
    );
    expect((await stat(ledgerOutput)).mode & 0o777).toBe(0o600);
    expect((await stat(reportOutput)).mode & 0o777).toBe(0o600);
    expect(expected.operatorMappingSha256).toBe(sha256(files.payloads.operatorMapping));
    expect(expected.evidenceDigests).toEqual({
      oidcEnrollment: sha256(files.payloads.oidcEnrollment),
      piwigo: sha256(files.payloads.piwigo),
      wabp: sha256(files.payloads.wabp),
    });
    expect(stdout).toBe(
      "identity migration ledger and reconciliation report written securely\n",
    );
    for (const privateValue of [
      "private-source-name-eleven",
      "private-eleven@example.test",
      "Mapped Eleven",
      "keycloak-subject-11",
    ]) {
      expect(stdout).not.toContain(privateValue);
    }
  });

  it("rejects symlinked and non-owner-private inputs without creating outputs", async () => {
    const symlinked = await privateCompositionFiles();
    const realOidc = join(symlinked.directory, "oidc-real.json");
    await rename(symlinked.oidcEnrollment, realOidc);
    await symlink(realOidc, symlinked.oidcEnrollment);
    const symlinkLedger = join(symlinked.directory, "symlink-ledger.json");
    const symlinkReport = join(symlinked.directory, "symlink-report.json");

    await expect(runIdentityLedgerComposerCli(
      argumentsFor(symlinked, symlinkLedger, symlinkReport),
    )).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });
    await expect(stat(symlinkLedger)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(symlinkReport)).rejects.toMatchObject({ code: "ENOENT" });

    const nonPrivate = await privateCompositionFiles();
    await chmod(nonPrivate.wabp, 0o640);
    const modeLedger = join(nonPrivate.directory, "mode-ledger.json");
    const modeReport = join(nonPrivate.directory, "mode-report.json");
    await expect(runIdentityLedgerComposerCli(
      argumentsFor(nonPrivate, modeLedger, modeReport),
    )).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });
    await expect(stat(modeLedger)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(modeReport)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("enforces bounded input size and owner-private output directories", async () => {
    const files = await privateCompositionFiles();
    await expect(readPrivateCanonicalArtifact({
      path: files.operatorMapping,
      maximumBytes: 8,
    })).rejects.toMatchObject({ code: "INSECURE_INPUT_ARTIFACT" });

    const outputDirectory = await privateDirectory("topomare-composer-output-");
    await chmod(outputDirectory, 0o750);
    const ledgerOutput = join(outputDirectory, "ledger.json");
    const reportOutput = join(outputDirectory, "report.json");
    await expect(runIdentityLedgerComposerCli(
      argumentsFor(files, ledgerOutput, reportOutput),
    )).rejects.toMatchObject({ code: "INSECURE_OUTPUT_DIRECTORY" });
    await expect(stat(ledgerOutput)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(reportOutput)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preflights both outputs so an existing destination leaves no partial pair", async () => {
    const reportExists = await privateCompositionFiles();
    const firstLedger = join(reportExists.directory, "first-ledger.json");
    const firstReport = join(reportExists.directory, "first-report.json");
    await writeFile(firstReport, "operator-owned-report", { mode: 0o600, flag: "wx" });
    await expect(runIdentityLedgerComposerCli(
      argumentsFor(reportExists, firstLedger, firstReport),
    )).rejects.toMatchObject({ code: "ARTIFACT_ALREADY_EXISTS" });
    await expect(stat(firstLedger)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(firstReport, "utf8")).toBe("operator-owned-report");

    const ledgerExists = await privateCompositionFiles();
    const secondLedger = join(ledgerExists.directory, "second-ledger.json");
    const secondReport = join(ledgerExists.directory, "second-report.json");
    await writeFile(secondLedger, "operator-owned-ledger", { mode: 0o600, flag: "wx" });
    await expect(runIdentityLedgerComposerCli(
      argumentsFor(ledgerExists, secondLedger, secondReport),
    )).rejects.toMatchObject({ code: "ARTIFACT_ALREADY_EXISTS" });
    await expect(stat(secondReport)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(secondLedger, "utf8")).toBe("operator-owned-ledger");
  });

  it("rejects duplicate paths and inline compatibility options", async () => {
    const files = await privateCompositionFiles();
    const output = join(files.directory, "same-output.json");
    await expect(runIdentityLedgerComposerCli(
      argumentsFor(files, output, output),
    )).rejects.toThrow(/invalid identity ledger composition invocation/u);
    await expect(runIdentityLedgerComposerCli([
      "--oidc-json",
      "{\"private\":true}",
    ])).rejects.toThrow();
  });

  it("rejects a tampered or missing capture manifest before creating outputs", async () => {
    const files = await privateCompositionFiles();
    const ledgerOutput = join(files.directory, "must-not-exist-ledger.json");
    const reportOutput = join(files.directory, "must-not-exist-report.json");
    await writeFile(
      files.captureEpochManifest,
      captureEpochManifestPayload({ keycloakRealmSnapshotSha256: "a".repeat(64) }),
      { mode: 0o600 },
    );
    await expect(runIdentityLedgerComposerCli(
      argumentsFor(files, ledgerOutput, reportOutput),
    )).rejects.toThrow(/capture epoch manifest/u);
    await expect(stat(ledgerOutput)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(reportOutput)).rejects.toMatchObject({ code: "ENOENT" });

    await expect(runIdentityLedgerComposerCli(
      withoutOption(
        argumentsFor(files, ledgerOutput, reportOutput),
        "--capture-epoch-manifest",
      ),
    )).rejects.toThrow(/invalid identity ledger composition invocation/u);
  });
});

async function privateCompositionFiles(): Promise<PrivateCompositionFiles> {
  const fixture = JSON.parse(await readFile(fixtureUrl, "utf8")) as CompositionFixture;
  const directory = await privateDirectory("topomare-identity-compose-");
  const captureEpochManifest = join(directory, "capture-epoch.json");
  const manifestPayload = captureEpochManifestPayload();
  const captureEpochSha256 = captureSha256(manifestPayload);
  const paths = {
    oidcEnrollment: join(directory, "oidc-enrollment.json"),
    piwigo: join(directory, "piwigo-evidence.json"),
    wabp: join(directory, "wabp-evidence.json"),
    operatorMapping: join(directory, "operator-mapping.json"),
  };
  const payloads = {
    oidcEnrollment: canonicalJson({
      ...(fixture.oidcEnrollment as Record<string, unknown>),
      captureEpochSha256,
    }),
    piwigo: canonicalJson({
      ...(fixture.piwigo as Record<string, unknown>),
      captureEpochSha256,
    }),
    wabp: canonicalJson({
      ...(fixture.wabp as Record<string, unknown>),
      captureEpochSha256,
    }),
    operatorMapping: canonicalJson({
      ...(fixture.operatorMapping as Record<string, unknown>),
      captureEpochSha256,
    }),
  };
  await Promise.all([
    writeFile(captureEpochManifest, manifestPayload, { mode: 0o600, flag: "wx" }),
    ...(Object.keys(paths) as Array<keyof CompositionFixture>).map(
      async (key) => writeFile(paths[key], payloads[key], { mode: 0o600, flag: "wx" }),
    ),
  ]);
  return { directory, captureEpochManifest, ...paths, payloads };
}

async function privateDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(path);
  await chmod(path, 0o700);
  return path;
}

function argumentsFor(
  files: PrivateCompositionFiles,
  ledgerOutput: string,
  reportOutput: string,
): string[] {
  return [
    "--capture-epoch-manifest",
    files.captureEpochManifest,
    "--oidc-enrollment",
    files.oidcEnrollment,
    "--piwigo-evidence",
    files.piwigo,
    "--wabp-evidence",
    files.wabp,
    "--operator-mapping",
    files.operatorMapping,
    "--ledger-output",
    ledgerOutput,
    "--reconciliation-report-output",
    reportOutput,
  ];
}

function withoutOption(argv: readonly string[], option: string): string[] {
  const index = argv.indexOf(option);
  return index < 0
    ? [...argv]
    : [...argv.slice(0, index), ...argv.slice(index + 2)];
}

function compositionInput(canonicalPayload: string): {
  canonicalPayload: string;
  sha256: string;
} {
  return { canonicalPayload, sha256: sha256(canonicalPayload) };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
