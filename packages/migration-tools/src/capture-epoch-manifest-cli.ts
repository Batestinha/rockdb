#!/usr/bin/env node
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  CaptureEpochManifestV1Schema,
  canonicalJson,
} from "@topomare/contracts";
import { writeNewPrivateArtifact } from "./secure-artifact-writer.js";

interface CaptureEpochManifestCliValues {
  "capture-epoch-uuid"?: string;
  "writes-frozen-at"?: string;
  "keycloak-realm-snapshot-sha256"?: string;
  "piwigo-database-snapshot-sha256"?: string;
  "wabp-postgres-snapshot-sha256"?: string;
  "wabp-gallery-store-set-snapshot-sha256"?: string;
  artifact?: string;
}

export interface CaptureEpochManifestCliDependencies {
  writeStdout(message: string): void;
}

const defaultDependencies: CaptureEpochManifestCliDependencies = {
  writeStdout: (message) => process.stdout.write(message),
};

export async function runCaptureEpochManifestCli(
  argv: string[],
  dependencies: CaptureEpochManifestCliDependencies = defaultDependencies,
): Promise<void> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: false,
    strict: true,
    options: {
      "capture-epoch-uuid": { type: "string" },
      "writes-frozen-at": { type: "string" },
      "keycloak-realm-snapshot-sha256": { type: "string" },
      "piwigo-database-snapshot-sha256": { type: "string" },
      "wabp-postgres-snapshot-sha256": { type: "string" },
      "wabp-gallery-store-set-snapshot-sha256": { type: "string" },
      artifact: { type: "string" },
    },
  });
  const values = parsed.values as CaptureEpochManifestCliValues;
  const manifest = CaptureEpochManifestV1Schema.parse({
    schemaVersion: 1,
    manifestType: "TOPOMARE_COORDINATED_FREEZE",
    captureEpochUuid: required(values["capture-epoch-uuid"]),
    writesFrozenAt: required(values["writes-frozen-at"]),
    sourceReceipts: {
      keycloakRealmSnapshotSha256: required(
        values["keycloak-realm-snapshot-sha256"],
      ),
      piwigoDatabaseSnapshotSha256: required(
        values["piwigo-database-snapshot-sha256"],
      ),
      wabpPostgresSnapshotSha256: required(
        values["wabp-postgres-snapshot-sha256"],
      ),
      wabpGalleryStoreSetSnapshotSha256: required(
        values["wabp-gallery-store-set-snapshot-sha256"],
      ),
    },
  });
  const payload = canonicalJson(manifest);
  await writeNewPrivateArtifact({
    path: required(values.artifact),
    canonicalPayload: payload,
    expectedSha256: createHash("sha256").update(payload, "utf8").digest("hex"),
  });
  dependencies.writeStdout("capture epoch manifest written securely\n");
}

function required(value: string | undefined): string {
  if (value === undefined || value.length === 0) {
    throw new Error("invalid capture epoch manifest invocation");
  }
  return value;
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  runCaptureEpochManifestCli(process.argv.slice(2)).catch(() => {
    process.stderr.write("capture epoch manifest creation failed\n");
    process.exitCode = 1;
  });
}
