import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { verifyReleaseEvidence } from "../verify-release-evidence.mjs";

const expected = Object.freeze({
  commit: "1".repeat(40),
  tree: "2".repeat(40),
  packageLockSha256: "3".repeat(64),
});

function nativeReport() {
  return {
    schemaVersion: 1,
    source: {
      ...expected,
      immutablePrivateSnapshot: true,
      checkoutReverifiedClean: true,
    },
    compatibility: {
      declaredContainerTag: "2025.7.3",
      reportedServerVersion: "2025.6.2",
      buildHash: "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
      tagVersionMismatchObserved: true,
    },
    project: {
      id: "11b85b20-3c67-4773-ad6f-507abc14a071",
      path: "topomare/rockdev-native-version-acceptance",
      fieldSchemaVersion: "rockdev-qgis-v1",
      finalVersion: "v3",
    },
    exactVersionProofs: {
      v1ManifestSha256: "4".repeat(64),
      v2ManifestSha256: "5".repeat(64),
      v3ManifestSha256: "6".repeat(64),
      v2GeopackageSha1: "7".repeat(40),
      v2PhotoChangeKind: "ADDED",
      v2PhotoPreviousSha1: null,
      v2PhotoSha1: "8".repeat(40),
      v2PhotoSha256: "9".repeat(64),
      v3GeopackageSha1: "a".repeat(40),
    },
    stalePush: { rejectedWithVersionMismatch: true },
    sourceDelete: {
      rockdevDispositionRequired: "QUARANTINE",
      authoritativeDeletionPerformedByHarness: false,
    },
    syntheticCompanion: {
      presentInAnyVersion: false,
      nativeGeoPackageExtractionProved: true,
    },
    backupRestore: {
      schemaVersion: 1,
      quiescedServices: ["server", "celery-worker", "celery-beat"],
      backupManifestSha256: "b".repeat(64),
      sourceVolumesDestroyedBeforeRestore: true,
      emptyDatabaseVerified: true,
      historicalProjectEvidenceVerified: true,
      redisCheckpointVerified: true,
    },
  };
}

function verified(mode) {
  return { mode, verified: true };
}

function provisioningReport() {
  const counts = { accounts: 2, projects: 1, memberships: 2, audits: 6 };
  return {
    schemaVersion: 1,
    commit: expected.commit,
    source: {
      tree: expected.tree,
      packageLockSha256: expected.packageLockSha256,
      immutablePrivateSnapshot: true,
      dependencyGraphVerified: true,
      checkoutReverifiedClean: true,
    },
    images: {
      backend:
        "lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40",
      merginPostgres:
        "postgres:14.18@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08",
      redis:
        "redis:6.2.17@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909",
      topomarePostgis: `postgis/postgis:16-3.4@sha256:${"c".repeat(64)}`,
    },
    isolation: {
      internalDockerNetwork: true,
      publishedHostPorts: 0,
      temporaryLoopbackForwarder: true,
    },
    cleanup: {
      labeledContainersRemoved: true,
      labeledVolumesRemoved: true,
      labeledNetworkRemoved: true,
    },
    evidence: {
      "00-preflight": {
        compatibility: {
          edition: "ce",
          reportedVersion: "2025.6.2",
          buildHash: "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
        },
        ceAudit: {
          allAccounts: 1,
          managedAccounts: 0,
          activeAdmins: 1,
          projects: 0,
        },
      },
      "11-active-apply": verified("apply"),
      "12-active-check": verified("check"),
      "13-idempotency-before": counts,
      "14-idempotent-apply": verified("apply"),
      "15-idempotency-after": { ...counts },
      "30-access": {
        accounts: { writer: { username: "writer" } },
        immutableAuthor: "writer",
        reader: { pushStatus: 403 },
      },
      "41-revoked-apply": verified("apply"),
      "42-revoked-check": verified("check"),
      "43-revoked-access": { reader: { projectAccessStatus: 403 } },
      "51-disabled-account-apply": verified("apply"),
      "52-disabled-account-check": verified("check"),
      "53-disabled-account-access": { reader: { loginStatus: 401 } },
      "61-disabled-project-apply": verified("apply"),
      "62-disabled-project-check": verified("check"),
      "63-disabled-project-poll": { cycle: { selectedProjects: 0 } },
      "70-final-check": verified("check"),
      "80-final": {
        accounts: [{}, {}],
        memberships: [{}, {}],
        project: { enabled: false },
        upstream: { auditInventory: { managedAccountCount: 2 } },
      },
    },
  };
}

test("current source-bound native and provisioning evidence is accepted", () => {
  assert.doesNotThrow(() =>
    verifyReleaseEvidence({
      expected,
      nativeReport: nativeReport(),
      provisioningReport: provisioningReport(),
    }),
  );
});

test("stale or incomplete evidence is rejected", () => {
  const stale = provisioningReport();
  stale.commit = "d".repeat(40);
  assert.throws(
    () =>
      verifyReleaseEvidence({
        expected,
        nativeReport: nativeReport(),
        provisioningReport: stale,
      }),
    /commit does not match/u,
  );

  const noRestore = nativeReport();
  delete noRestore.backupRestore;
  assert.throws(
    () =>
      verifyReleaseEvidence({
        expected,
        nativeReport: noRestore,
        provisioningReport: provisioningReport(),
      }),
    /restore rehearsal is missing/u,
  );
});

test("CLI reads only private regular evidence and emits non-authorization", async () => {
  const root = await mkdtemp(join(tmpdir(), "topomare-mergin-evidence-test."));
  try {
    const nativePath = join(root, "native.json");
    const provisioningPath = join(root, "provisioning.json");
    await writeFile(nativePath, `${JSON.stringify(nativeReport())}\n`, { mode: 0o600 });
    await writeFile(provisioningPath, `${JSON.stringify(provisioningReport())}\n`, {
      mode: 0o600,
    });
    await chmod(nativePath, 0o600);
    await chmod(provisioningPath, 0o600);
    const verifierPath = fileURLToPath(
      new URL("../verify-release-evidence.mjs", import.meta.url),
    );
    const result = spawnSync(
      process.execPath,
      [
        verifierPath,
        expected.commit,
        expected.tree,
        expected.packageLockSha256,
        nativePath,
        provisioningPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.disposableNativeBackupRestoreVerified, true);
    assert.equal(output.disposableProvisioningBoundaryVerified, true);
    assert.equal(output.productionDeploymentAuthorized, false);

    await chmod(nativePath, 0o644);
    const publicResult = spawnSync(
      process.execPath,
      [
        verifierPath,
        expected.commit,
        expected.tree,
        expected.packageLockSha256,
        nativePath,
        provisioningPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(publicResult.status, 1);
    assert.match(publicResult.stderr, /must use mode 0600/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
