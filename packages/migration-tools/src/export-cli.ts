#!/usr/bin/env node
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { NonEmptyIdentifierSchema } from "@topomare/contracts";
import { readCaptureEpochManifest } from "./capture-epoch-manifest.js";
import { createKeycloakAdminEnrollmentReader } from "./keycloak-admin-enrollment-reader.js";
import { exportKeycloakEnrollmentEvidence } from "./keycloak-enrollment-evidence.js";
import { PiwigoMariaDbSourceReader } from "./piwigo-mariadb-source-reader.js";
import { buildPiwigoSourceSnapshot } from "./piwigo-source-snapshot.js";
import { writeNewPrivateArtifact } from "./secure-artifact-writer.js";
import { canonicalizeWabpPrivateUserJidV1 } from "./wabp-jid-canonicalizer.js";

const PRIVATE_MODE_MASK = 0o077;
const MAX_TOKEN_BYTES = 16 * 1024;
const MAX_DATABASE_URL_BYTES = 8 * 1024;
const MAX_JOIN_KEY_BYTES = 256;

export interface MigrationEvidenceExportCliDependencies {
  writeStdout(message: string): void;
}

const defaultDependencies: MigrationEvidenceExportCliDependencies = {
  writeStdout: (message) => process.stdout.write(message),
};

interface ExportCliValues {
  "capture-epoch-manifest"?: string;
  issuer?: string;
  "admin-base-url"?: string;
  "admin-token-file"?: string;
  artifact?: string;
  "provider-namespace"?: string;
  "database-url-file"?: string;
  "table-prefix"?: string;
  "source-time-zone"?: string;
  "wabp-join-key-file"?: string;
}

export async function runMigrationEvidenceExportCli(
  argv: string[],
  dependencies: MigrationEvidenceExportCliDependencies = defaultDependencies,
): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      "capture-epoch-manifest": { type: "string" },
      issuer: { type: "string" },
      "admin-base-url": { type: "string" },
      "admin-token-file": { type: "string" },
      artifact: { type: "string" },
      "provider-namespace": { type: "string" },
      "database-url-file": { type: "string" },
      "table-prefix": { type: "string" },
      "source-time-zone": { type: "string" },
      "wabp-join-key-file": { type: "string" },
    },
  });
  const values = parsed.values as ExportCliValues;
  if (parsed.positionals.length !== 1) throw usageError();
  if (parsed.positionals[0] === "keycloak") {
    await exportKeycloak(values);
  } else if (parsed.positionals[0] === "piwigo") {
    await exportPiwigo(values);
  } else {
    throw usageError();
  }
  dependencies.writeStdout("migration evidence artifact written securely\n");
}

async function exportKeycloak(values: ExportCliValues): Promise<void> {
  assertNoOptions(values, [
    "issuer",
    "admin-base-url",
    "admin-token-file",
    "artifact",
    "capture-epoch-manifest",
  ]);
  const captureEpochSha256 = (
    await readCaptureEpochManifest(required(values["capture-epoch-manifest"]))
  ).sha256;
  const issuer = required(values.issuer);
  const adminBaseUrl = required(values["admin-base-url"]);
  const bearerToken = await readPrivateTextSecret(
    required(values["admin-token-file"]),
    MAX_TOKEN_BYTES,
  );
  const artifactPath = required(values.artifact);
  const artifact = await exportKeycloakEnrollmentEvidence(
    createKeycloakAdminEnrollmentReader({ issuer, adminBaseUrl, bearerToken }),
    { captureEpochSha256 },
  );
  await writeNewPrivateArtifact({
    path: artifactPath,
    canonicalPayload: artifact.canonicalPayload,
    expectedSha256: artifact.sourceDigestSha256,
  });
}

async function exportPiwigo(values: ExportCliValues): Promise<void> {
  assertNoOptions(values, [
    "provider-namespace",
    "database-url-file",
    "table-prefix",
    "source-time-zone",
    "wabp-join-key-file",
    "artifact",
    "capture-epoch-manifest",
  ]);
  const captureEpochSha256 = (
    await readCaptureEpochManifest(required(values["capture-epoch-manifest"]))
  ).sha256;
  const providerNamespace = NonEmptyIdentifierSchema.parse(
    required(values["provider-namespace"]),
  );
  const connectionUrl = await readPrivateTextSecret(
    required(values["database-url-file"]),
    MAX_DATABASE_URL_BYTES,
  );
  const hmacKeyHex = await readPrivateTextSecret(
    required(values["wabp-join-key-file"]),
    MAX_JOIN_KEY_BYTES,
  );
  if (!/^[a-f0-9]{64}$/u.test(hmacKeyHex)) {
    throw new Error("invalid WABP join key");
  }
  const artifactPath = required(values.artifact);
  const artifact = await buildPiwigoSourceSnapshot(
    new PiwigoMariaDbSourceReader({
      connectionUrl,
      tablePrefix: required(values["table-prefix"]),
      sourceTimeZone: required(values["source-time-zone"]),
    }),
    {
      captureEpochSha256,
      providerNamespace,
      hmacKey: Buffer.from(hmacKeyHex, "hex"),
      canonicalizeWabpJid: canonicalizeWabpPrivateUserJidV1,
    },
  );
  await writeNewPrivateArtifact({
    path: artifactPath,
    canonicalPayload: artifact.canonicalPayload,
    expectedSha256: artifact.snapshotSha256,
  });
}

async function readPrivateTextSecret(path: string, maximumBytes: number): Promise<string> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stats = await handle.stat();
    const effectiveUserId = typeof process.geteuid === "function" ? process.geteuid() : undefined;
    const mode = Number(stats.mode);
    if (
      !stats.isFile() ||
      stats.isSymbolicLink() ||
      (mode & PRIVATE_MODE_MASK) !== 0 ||
      (effectiveUserId !== undefined && stats.uid !== effectiveUserId) ||
      stats.size <= 0 ||
      stats.size > maximumBytes
    ) {
      throw new Error("invalid private secret file");
    }
    const bytes = await handle.readFile();
    if (bytes.byteLength > maximumBytes || bytes.includes(0)) {
      throw new Error("invalid private secret file");
    }
    const value = bytes.toString("utf8").trim();
    if (value.length === 0 || value.includes("\n") || value.includes("\r")) {
      throw new Error("invalid private secret file");
    }
    return value;
  } catch {
    throw new Error("private migration secret could not be read");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function assertNoOptions(values: ExportCliValues, allowed: string[]): void {
  const allowedSet = new Set(allowed);
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && !allowedSet.has(key)) throw usageError();
  }
}

function required(value: string | undefined): string {
  if (value === undefined || value.length === 0) throw usageError();
  return value;
}

function usageError(): Error {
  return new Error("invalid migration evidence export invocation");
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  runMigrationEvidenceExportCli(process.argv.slice(2)).catch(() => {
    process.stderr.write("migration evidence export failed\n");
    process.exitCode = 1;
  });
}
