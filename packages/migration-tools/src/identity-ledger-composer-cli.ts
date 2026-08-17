#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  assertCaptureEpochBindings,
  readCaptureEpochManifest,
} from "./capture-epoch-manifest.js";
import { composeIdentityMigrationLedgerV2 } from "./identity-ledger-composer.js";
import {
  readPrivateCanonicalArtifact,
  writeNewPrivateArtifacts,
  type SecureArtifactReadResult,
} from "./secure-artifact-writer.js";

const MAXIMUM_OIDC_EVIDENCE_BYTES = 128 * 1024 * 1024;
const MAXIMUM_PIWIGO_EVIDENCE_BYTES = 512 * 1024 * 1024;
const MAXIMUM_WABP_EVIDENCE_BYTES = 512 * 1024 * 1024;
const MAXIMUM_OPERATOR_MAPPING_BYTES = 256 * 1024 * 1024;

interface IdentityLedgerComposerCliValues {
  "capture-epoch-manifest"?: string;
  "oidc-enrollment"?: string;
  "piwigo-evidence"?: string;
  "wabp-evidence"?: string;
  "operator-mapping"?: string;
  "ledger-output"?: string;
  "reconciliation-report-output"?: string;
}

export interface IdentityLedgerComposerCliDependencies {
  writeStdout(message: string): void;
}

const defaultDependencies: IdentityLedgerComposerCliDependencies = {
  writeStdout: (message) => process.stdout.write(message),
};

export async function runIdentityLedgerComposerCli(
  argv: string[],
  dependencies: IdentityLedgerComposerCliDependencies = defaultDependencies,
): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: {
      "capture-epoch-manifest": { type: "string" },
      "oidc-enrollment": { type: "string" },
      "piwigo-evidence": { type: "string" },
      "wabp-evidence": { type: "string" },
      "operator-mapping": { type: "string" },
      "ledger-output": { type: "string" },
      "reconciliation-report-output": { type: "string" },
    },
  });
  const values = parsed.values as IdentityLedgerComposerCliValues;
  const paths = {
    captureEpochManifest: required(values["capture-epoch-manifest"]),
    oidcEnrollment: required(values["oidc-enrollment"]),
    piwigo: required(values["piwigo-evidence"]),
    wabp: required(values["wabp-evidence"]),
    operatorMapping: required(values["operator-mapping"]),
    ledgerOutput: required(values["ledger-output"]),
    reconciliationReportOutput: required(values["reconciliation-report-output"]),
  };
  assertDistinctPaths(Object.values(paths));

  const captureEpoch = await readCaptureEpochManifest(paths.captureEpochManifest);

  const [oidcEnrollment, piwigo, wabp, operatorMapping] = await Promise.all([
    readPrivateCanonicalArtifact({
      path: paths.oidcEnrollment,
      maximumBytes: MAXIMUM_OIDC_EVIDENCE_BYTES,
    }),
    readPrivateCanonicalArtifact({
      path: paths.piwigo,
      maximumBytes: MAXIMUM_PIWIGO_EVIDENCE_BYTES,
    }),
    readPrivateCanonicalArtifact({
      path: paths.wabp,
      maximumBytes: MAXIMUM_WABP_EVIDENCE_BYTES,
    }),
    readPrivateCanonicalArtifact({
      path: paths.operatorMapping,
      maximumBytes: MAXIMUM_OPERATOR_MAPPING_BYTES,
    }),
  ]);

  const composed = composeIdentityMigrationLedgerV2({
    oidcEnrollment: compositionInput(oidcEnrollment),
    piwigo: compositionInput(piwigo),
    wabp: compositionInput(wabp),
    operatorMapping: compositionInput(operatorMapping),
  });
  assertCaptureEpochBindings(captureEpoch.sha256, [
    boundCaptureEpochSha256(oidcEnrollment),
    boundCaptureEpochSha256(piwigo),
    boundCaptureEpochSha256(wabp),
    boundCaptureEpochSha256(operatorMapping),
    composed.ledger.composition.captureEpochSha256,
    composed.reconciliationReport.captureEpochSha256,
  ]);

  await writeNewPrivateArtifacts([
    {
      path: paths.ledgerOutput,
      canonicalPayload: composed.ledgerCanonicalPayload,
      expectedSha256: composed.ledgerSha256,
    },
    {
      path: paths.reconciliationReportOutput,
      canonicalPayload: composed.reconciliationReportCanonicalPayload,
      expectedSha256: composed.reconciliationReportSha256,
    },
  ]);
  dependencies.writeStdout(
    "identity migration ledger and reconciliation report written securely\n",
  );
}

function boundCaptureEpochSha256(artifact: SecureArtifactReadResult): string {
  const value = JSON.parse(artifact.canonicalPayload) as unknown;
  if (
    typeof value !== "object" ||
    value === null ||
    !("captureEpochSha256" in value) ||
    typeof value.captureEpochSha256 !== "string"
  ) {
    throw new Error("reviewed artifact does not bind a capture epoch manifest");
  }
  return value.captureEpochSha256;
}

function compositionInput(artifact: SecureArtifactReadResult): {
  canonicalPayload: string;
  sha256: string;
} {
  return {
    canonicalPayload: artifact.canonicalPayload,
    sha256: artifact.sha256,
  };
}

function required(value: string | undefined): string {
  if (value === undefined || value.length === 0) {
    throw usageError();
  }
  return value;
}

function assertDistinctPaths(paths: readonly string[]): void {
  if (new Set(paths).size !== paths.length) {
    throw usageError();
  }
}

function usageError(): Error {
  return new Error("invalid identity ledger composition invocation");
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  runIdentityLedgerComposerCli(process.argv.slice(2)).catch(() => {
    process.stderr.write("identity ledger composition failed\n");
    process.exitCode = 1;
  });
}
