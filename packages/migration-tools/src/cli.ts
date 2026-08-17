#!/usr/bin/env node
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Pool } from "pg";
import {
  canonicalJson,
  Sha256Schema,
  type IdentityMigrationLedgerV2,
} from "@topomare/contracts";
import {
  IdentityLedgerOperatorMappingV1Schema,
  IdentityLedgerReconciliationReportV1Schema,
} from "./identity-ledger-composer.js";
import {
  assertCaptureEpochBindings,
  readCaptureEpochManifest,
} from "./capture-epoch-manifest.js";
import { runIdentityLedgerImport, verifyIdentityLedgerArtifact } from "./identity-ledger-importer.js";
import {
  preflightNewPrivateArtifactDestination,
  readPrivateCanonicalArtifact,
  writeNewPrivateArtifact,
  type SecureArtifactReadResult,
} from "./secure-artifact-writer.js";
import { parseLedger, signLedger, verifyLedgerSignature } from "./signature.js";

const MAXIMUM_LEDGER_BYTES = 256 * 1024 * 1024;
const MAXIMUM_OPERATOR_MAPPING_BYTES = 256 * 1024 * 1024;
const MAXIMUM_RECONCILIATION_REPORT_BYTES = 512 * 1024 * 1024;
const MAXIMUM_SIGNATURE_BYTES = 64 * 1024;
const MAXIMUM_KEY_BYTES = 64 * 1024;
const MAXIMUM_EXPECTATIONS_BYTES = 1024 * 1024;
const MAXIMUM_DATABASE_URL_BYTES = 16 * 1024;

interface ClosablePool {
  connect: Pool["connect"];
  end: Pool["end"];
}

export interface IdentityLedgerCliDependencies {
  createPool(connectionString: string): ClosablePool;
  environment: NodeJS.ProcessEnv;
  writeStdout(message: string): void;
}

const defaultDependencies: IdentityLedgerCliDependencies = {
  createPool: (connectionString) => new Pool({ connectionString }),
  environment: process.env,
  writeStdout: (message) => process.stdout.write(message),
};

export async function runIdentityLedgerCli(
  argv: string[],
  dependencies: IdentityLedgerCliDependencies = defaultDependencies,
): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      ledger: { type: "string" },
      "capture-epoch-manifest": { type: "string" },
      "private-key": { type: "string" },
      "public-key": { type: "string" },
      signature: { type: "string" },
      "key-id": { type: "string" },
      "operator-mapping": { type: "string" },
      "reconciliation-report": { type: "string" },
      expectations: { type: "string" },
      report: { type: "string" },
      "identity-migration-database-url-file": { type: "string" },
      "expected-plan-sha256": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
    },
  });
  const positionals = parsed.positionals;
  const values = parsed.values as CliValues;
  const command = positionals[0];
  if (command === "sign") {
    await runSign(values, dependencies);
    return;
  }
  if (command === "verify") {
    await runVerify(values, dependencies);
    return;
  }
  if (command === "import") {
    await runImport(values, dependencies);
    return;
  }
  throw new Error(
    "usage: topomare-ledger sign|verify|import; import requires exactly one of --dry-run or --apply",
  );
}

interface CliValues {
  ledger?: string;
  "capture-epoch-manifest"?: string;
  "private-key"?: string;
  "public-key"?: string;
  signature?: string;
  "key-id"?: string;
  "operator-mapping"?: string;
  "reconciliation-report"?: string;
  expectations?: string;
  report?: string;
  "identity-migration-database-url-file"?: string;
  "expected-plan-sha256"?: string;
  "dry-run": boolean;
  apply: boolean;
}

async function runSign(
  values: CliValues,
  dependencies: IdentityLedgerCliDependencies,
): Promise<void> {
  const ledgerPath = required(values.ledger, "sign requires --ledger");
  const signaturePath = required(values.signature, "sign requires --signature");
  const privateKeyPath = required(values["private-key"], "sign requires --private-key");
  const keyId = required(values["key-id"], "sign requires --key-id");
  const compositionPaths = requiredCompositionPaths(values, "sign");
  const captureEpoch = await readCaptureEpochManifest(
    required(
      values["capture-epoch-manifest"],
      "sign requires --capture-epoch-manifest",
    ),
  );
  await preflightNewPrivateArtifactDestination(signaturePath);
  const [ledgerArtifact, mappingArtifact, reconciliationArtifact, privateKey] =
    await Promise.all([
      readPrivateCanonicalArtifact({
        path: ledgerPath,
        maximumBytes: MAXIMUM_LEDGER_BYTES,
      }),
      readPrivateCanonicalArtifact({
        path: compositionPaths.operatorMapping,
        maximumBytes: MAXIMUM_OPERATOR_MAPPING_BYTES,
      }),
      readPrivateCanonicalArtifact({
        path: compositionPaths.reconciliationReport,
        maximumBytes: MAXIMUM_RECONCILIATION_REPORT_BYTES,
      }),
      readPrivateCanonicalArtifact({
        path: privateKeyPath,
        maximumBytes: MAXIMUM_KEY_BYTES,
      }),
    ]);
  const ledger = verifyCompositionArtifacts({
    ledgerArtifact,
    mappingArtifact,
    reconciliationArtifact,
    captureEpochManifestSha256: captureEpoch.sha256,
  });
  const detached = signLedger(ledger, privateKey.canonicalPayload, keyId);
  const canonicalSignature = canonicalJson(detached);
  await writeNewPrivateArtifact({
    path: signaturePath,
    canonicalPayload: canonicalSignature,
    expectedSha256: sha256(canonicalSignature),
  });
  dependencies.writeStdout("identity ledger signature written securely\n");
}

async function runVerify(
  values: CliValues,
  dependencies: IdentityLedgerCliDependencies,
): Promise<void> {
  const ledgerPath = required(values.ledger, "verify requires --ledger");
  const signaturePath = required(values.signature, "verify requires --signature");
  const publicKeyPath = required(values["public-key"], "verify requires --public-key");
  const compositionPaths = requiredCompositionPaths(values, "verify");
  const captureEpoch = await readCaptureEpochManifest(
    required(
      values["capture-epoch-manifest"],
      "verify requires --capture-epoch-manifest",
    ),
  );
  const [ledgerArtifact, mappingArtifact, reconciliationArtifact, publicKey, signature] =
    await Promise.all([
      readPrivateCanonicalArtifact({
        path: ledgerPath,
        maximumBytes: MAXIMUM_LEDGER_BYTES,
      }),
      readPrivateCanonicalArtifact({
        path: compositionPaths.operatorMapping,
        maximumBytes: MAXIMUM_OPERATOR_MAPPING_BYTES,
      }),
      readPrivateCanonicalArtifact({
        path: compositionPaths.reconciliationReport,
        maximumBytes: MAXIMUM_RECONCILIATION_REPORT_BYTES,
      }),
      readPrivateCanonicalArtifact({
        path: publicKeyPath,
        maximumBytes: MAXIMUM_KEY_BYTES,
      }),
      readPrivateJson(signaturePath, MAXIMUM_SIGNATURE_BYTES),
    ]);
  const ledger = verifyCompositionArtifacts({
    ledgerArtifact,
    mappingArtifact,
    reconciliationArtifact,
    captureEpochManifestSha256: captureEpoch.sha256,
  });
  verifyLedgerSignature(ledger, signature, publicKey.canonicalPayload);
  dependencies.writeStdout("identity ledger signature verified\n");
}

async function runImport(
  values: CliValues,
  dependencies: IdentityLedgerCliDependencies,
): Promise<void> {
  if (values["dry-run"] === values.apply) {
    throw new Error("import requires exactly one of --dry-run or --apply");
  }
  if (values["dry-run"] && values["expected-plan-sha256"] !== undefined) {
    throw new Error("--expected-plan-sha256 is forbidden with --dry-run");
  }
  const expectedPlanSha256 = values.apply
    ? Sha256Schema.parse(required(
        values["expected-plan-sha256"],
        "--expected-plan-sha256 is required with --apply",
      ))
    : undefined;
  const ledgerPath = required(values.ledger, "import requires --ledger");
  const signaturePath = required(values.signature, "import requires --signature");
  const publicKeyPath = required(values["public-key"], "import requires --public-key");
  const expectationsPath = required(values.expectations, "import requires --expectations");
  const reportPath = required(values.report, "import requires --report");
  const compositionPaths = requiredCompositionPaths(values, "import");
  const captureEpoch = await readCaptureEpochManifest(
    required(
      values["capture-epoch-manifest"],
      "import requires --capture-epoch-manifest",
    ),
  );

  const [
    ledgerArtifact,
    mappingArtifact,
    reconciliationArtifact,
    signatureInput,
    publicKey,
    expectationsInput,
  ] = await Promise.all([
    readPrivateCanonicalArtifact({
      path: ledgerPath,
      maximumBytes: MAXIMUM_LEDGER_BYTES,
    }),
    readPrivateCanonicalArtifact({
      path: compositionPaths.operatorMapping,
      maximumBytes: MAXIMUM_OPERATOR_MAPPING_BYTES,
    }),
    readPrivateCanonicalArtifact({
      path: compositionPaths.reconciliationReport,
      maximumBytes: MAXIMUM_RECONCILIATION_REPORT_BYTES,
    }),
    readPrivateJson(signaturePath, MAXIMUM_SIGNATURE_BYTES),
    readPrivateCanonicalArtifact({
      path: publicKeyPath,
      maximumBytes: MAXIMUM_KEY_BYTES,
    }),
    readPrivateJson(expectationsPath, MAXIMUM_EXPECTATIONS_BYTES),
  ]);
  const ledgerInput = verifyCompositionArtifacts({
    ledgerArtifact,
    mappingArtifact,
    reconciliationArtifact,
    captureEpochManifestSha256: captureEpoch.sha256,
  });
  verifyIdentityLedgerArtifact({
    ledgerInput,
    signatureInput,
    publicKey: publicKey.canonicalPayload,
    expectationsInput,
  });

  const databaseUrl = await readDatabaseUrl(
    values["identity-migration-database-url-file"],
    dependencies.environment,
  );
  await preflightNewPrivateArtifactDestination(reportPath);
  const pool = dependencies.createPool(databaseUrl);
  try {
    const report = values["dry-run"]
      ? await runIdentityLedgerImport({
          pool,
          ledgerInput,
          signatureInput,
          publicKey: publicKey.canonicalPayload,
          expectationsInput,
          mode: "dry-run",
        })
      : await runIdentityLedgerImport({
          pool,
          ledgerInput,
          signatureInput,
          publicKey: publicKey.canonicalPayload,
          expectationsInput,
          mode: "apply",
          expectedPlanSha256: expectedPlanSha256!,
        });
    const canonicalReport = canonicalJson(report);
    await writeNewPrivateArtifact({
      path: reportPath,
      canonicalPayload: canonicalReport,
      expectedSha256: sha256(canonicalReport),
    });
  } finally {
    await pool.end();
  }
  dependencies.writeStdout("identity ledger import completed; report written securely\n");
}

async function readPrivateJson(path: string, maximumBytes: number): Promise<unknown> {
  const artifact = await readPrivateCanonicalArtifact({ path, maximumBytes });
  return JSON.parse(artifact.canonicalPayload);
}

async function readDatabaseUrl(
  secretFile: string | undefined,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const environmentValue = environment.TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL;
  if (secretFile && environmentValue) {
    throw new Error(
      "choose either TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL or --identity-migration-database-url-file, not both",
    );
  }
  const value = secretFile
    ? (await readPrivateCanonicalArtifact({
        path: secretFile,
        maximumBytes: MAXIMUM_DATABASE_URL_BYTES,
      })).canonicalPayload.trim()
    : environmentValue;
  if (!value) {
    throw new Error(
      "TOPOMARE_IDENTITY_MIGRATION_DATABASE_URL or --identity-migration-database-url-file is required",
    );
  }
  const parsed = new URL(value);
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("database URL must use the PostgreSQL protocol");
  }
  return value;
}

function requiredCompositionPaths(
  values: CliValues,
  command: "sign" | "verify" | "import",
): { operatorMapping: string; reconciliationReport: string } {
  return {
    operatorMapping: required(
      values["operator-mapping"],
      `${command} requires --operator-mapping`,
    ),
    reconciliationReport: required(
      values["reconciliation-report"],
      `${command} requires --reconciliation-report`,
    ),
  };
}

function verifyCompositionArtifacts(input: {
  ledgerArtifact: SecureArtifactReadResult;
  mappingArtifact: SecureArtifactReadResult;
  reconciliationArtifact: SecureArtifactReadResult;
  captureEpochManifestSha256: string;
}): IdentityMigrationLedgerV2 {
  const ledger = parseCanonicalJsonArtifact(
    "identity ledger",
    input.ledgerArtifact,
    parseLedger,
  );
  const operatorMapping = parseCanonicalJsonArtifact(
    "operator mapping",
    input.mappingArtifact,
    (value) => IdentityLedgerOperatorMappingV1Schema.parse(value),
  );
  const reconciliationReport = parseCanonicalJsonArtifact(
    "reconciliation report",
    input.reconciliationArtifact,
    (value) => IdentityLedgerReconciliationReportV1Schema.parse(value),
  );

  assertCaptureEpochBindings(input.captureEpochManifestSha256, [
    ledger.composition.captureEpochSha256,
    operatorMapping.captureEpochSha256,
    reconciliationReport.captureEpochSha256,
  ]);

  if (input.mappingArtifact.sha256 !== ledger.composition.operatorMappingSha256) {
    throw new Error("operator mapping digest does not match ledger composition");
  }
  if (
    input.reconciliationArtifact.sha256 !==
    ledger.composition.reconciliationReportSha256
  ) {
    throw new Error("reconciliation report digest does not match ledger composition");
  }
  if (
    reconciliationReport.operatorMappingSha256 !== input.mappingArtifact.sha256 ||
    reconciliationReport.captureEpochSha256 !==
      ledger.composition.captureEpochSha256 ||
    reconciliationReport.generatedAt !== ledger.generatedAt ||
    reconciliationReport.operatorConsoleOwnerTopomareUserId !==
      ledger.operatorConsoleOwnerTopomareUserId ||
    canonicalJson(reconciliationReport.evidenceDigests) !==
      canonicalJson(ledger.evidenceDigests) ||
    canonicalJson(reconciliationReport.joinToken) !==
      canonicalJson(ledger.composition.joinToken) ||
    reconciliationReport.ledgerRowsSha256 !== sha256(canonicalJson(ledger.rows)) ||
    operatorMapping.captureEpochSha256 !== ledger.composition.captureEpochSha256 ||
    operatorMapping.generatedAt !== ledger.generatedAt ||
    operatorMapping.operatorConsoleOwnerTopomareUserId !==
      ledger.operatorConsoleOwnerTopomareUserId
  ) {
    throw new Error("reviewed composition artifacts do not match the identity ledger");
  }
  return ledger;
}

function parseCanonicalJsonArtifact<Value>(
  label: string,
  artifact: SecureArtifactReadResult,
  parse: (input: unknown) => Value,
): Value {
  const value = parse(JSON.parse(artifact.canonicalPayload));
  if (canonicalJson(value) !== artifact.canonicalPayload) {
    throw new Error(`${label} must use canonical JSON bytes`);
  }
  return value;
}

function sha256(payload: string): string {
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function required(value: string | undefined, message: string): string {
  if (!value) {
    throw new Error(message);
  }
  return value;
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  runIdentityLedgerCli(process.argv.slice(2)).catch(() => {
    process.stderr.write("identity-ledger command failed\n");
    process.exitCode = 1;
  });
}
