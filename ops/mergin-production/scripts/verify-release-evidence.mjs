#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const SHA1 = /^[a-f0-9]{40}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const EXPECTED_IMAGES = Object.freeze({
  backend:
    "lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40",
  merginPostgres:
    "postgres:14.18@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08",
  redis:
    "redis:6.2.17@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909",
});

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function assertExactKeys(value, keys, label) {
  invariant(value !== null && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  invariant(JSON.stringify(actual) === JSON.stringify(expected), `${label} has unexpected fields`);
}

function assertSha(value, pattern, label) {
  invariant(typeof value === "string" && pattern.test(value), `${label} is invalid`);
}

function assertSource(source, expected, label, dependencyGraphRequired) {
  invariant(source?.commit === expected.commit, `${label} commit does not match the release`);
  invariant(source?.tree === expected.tree, `${label} tree does not match the release`);
  invariant(
    source?.packageLockSha256 === expected.packageLockSha256,
    `${label} package lock does not match the release`,
  );
  invariant(source?.immutablePrivateSnapshot === true, `${label} did not use an immutable private snapshot`);
  invariant(source?.checkoutReverifiedClean === true, `${label} did not reverify its source checkout`);
  if (dependencyGraphRequired) {
    invariant(source?.dependencyGraphVerified === true, `${label} did not verify its dependency graph`);
  }
}

function readPrivateReport(path, label) {
  invariant(isAbsolute(path), `${label} path must be absolute`);
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const identity = fstatSync(descriptor);
    invariant(identity.isFile(), `${label} must be a regular file`);
    invariant((identity.mode & 0o777) === 0o600, `${label} must use mode 0600`);
    invariant(
      identity.size > 0 && identity.size <= MAX_REPORT_BYTES,
      `${label} size is invalid`,
    );
    const bytes = readFileSync(descriptor);
    return {
      document: JSON.parse(bytes.toString("utf8")),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown read failure";
    throw new Error(`${label} is unavailable or invalid: ${reason}`);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function verifyNativeAcceptance(report, expected) {
  invariant(report?.schemaVersion === 1, "native acceptance schema differs");
  assertSource(report.source, expected, "native acceptance source", false);
  invariant(report.compatibility?.declaredContainerTag === "2025.7.3", "native acceptance image tag differs");
  invariant(report.compatibility?.reportedServerVersion === "2025.6.2", "native acceptance server version differs");
  invariant(
    report.compatibility?.buildHash === "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
    "native acceptance build hash differs",
  );
  invariant(report.compatibility?.tagVersionMismatchObserved === true, "native acceptance version mismatch was not retained");
  assertSha(report.project?.id, UUID, "native acceptance project UUID");
  invariant(report.project?.path === "topomare/rockdev-native-version-acceptance", "native acceptance project path differs");
  invariant(report.project?.fieldSchemaVersion === "rockdev-qgis-v1", "native acceptance field schema differs");
  invariant(report.project?.finalVersion === "v3", "native acceptance final version differs");
  for (const member of [
    "v1ManifestSha256",
    "v2ManifestSha256",
    "v3ManifestSha256",
    "v2PhotoSha256",
  ]) {
    assertSha(report.exactVersionProofs?.[member], SHA256, `native acceptance ${member}`);
  }
  for (const member of ["v2GeopackageSha1", "v2PhotoSha1", "v3GeopackageSha1"]) {
    assertSha(report.exactVersionProofs?.[member], SHA1, `native acceptance ${member}`);
  }
  invariant(report.exactVersionProofs?.v2PhotoChangeKind === "ADDED", "native attachment was not classified as ADDED");
  invariant(report.exactVersionProofs?.v2PhotoPreviousSha1 === null, "native ADDED attachment has prior bytes");
  invariant(report.stalePush?.rejectedWithVersionMismatch === true, "native stale push was not rejected");
  invariant(report.sourceDelete?.rockdevDispositionRequired === "QUARANTINE", "native delete is not quarantined");
  invariant(report.sourceDelete?.authoritativeDeletionPerformedByHarness === false, "native harness performed an authoritative delete");
  invariant(report.syntheticCompanion?.presentInAnyVersion === false, "native acceptance retained a synthetic companion");
  invariant(report.syntheticCompanion?.nativeGeoPackageExtractionProved === true, "native GeoPackage extraction is unproved");
  invariant(report.backupRestore?.schemaVersion === 1, "native restore rehearsal is missing");
  invariant(
    JSON.stringify(report.backupRestore?.quiescedServices) ===
      JSON.stringify(["server", "celery-worker", "celery-beat"]),
    "native restore did not quiesce the exact writers",
  );
  assertSha(report.backupRestore?.backupManifestSha256, SHA256, "native backup manifest");
  for (const member of [
    "sourceVolumesDestroyedBeforeRestore",
    "emptyDatabaseVerified",
    "historicalProjectEvidenceVerified",
    "redisCheckpointVerified",
  ]) {
    invariant(report.backupRestore?.[member] === true, `native restore ${member} is unproved`);
  }
}

function evidence(report, key) {
  const value = report.evidence?.[key];
  invariant(value !== undefined, `provisioning evidence ${key} is missing`);
  return value;
}

export function verifyProvisioningGate(report, expected) {
  invariant(report?.schemaVersion === 1, "provisioning gate schema differs");
  invariant(report.commit === expected.commit, "provisioning gate commit does not match the release");
  assertSource(
    { ...report.source, commit: report.commit },
    expected,
    "provisioning gate source",
    true,
  );
  for (const [name, image] of Object.entries(EXPECTED_IMAGES)) {
    invariant(report.images?.[name] === image, `provisioning gate ${name} image differs`);
  }
  assertSha(report.images?.topomarePostgis?.split("@sha256:")[1], SHA256, "provisioning PostGIS digest");
  invariant(report.isolation?.internalDockerNetwork === true, "provisioning network was not internal");
  invariant(report.isolation?.publishedHostPorts === 0, "provisioning gate published a host port");
  invariant(report.isolation?.temporaryLoopbackForwarder === true, "provisioning loopback boundary is unproved");
  invariant(report.cleanup?.labeledContainersRemoved === true, "provisioning containers were not removed");
  invariant(report.cleanup?.labeledVolumesRemoved === true, "provisioning volumes were not removed");
  invariant(report.cleanup?.labeledNetworkRemoved === true, "provisioning network was not removed");

  const preflight = evidence(report, "00-preflight");
  invariant(preflight.compatibility?.edition === "ce", "provisioning target was not CE");
  invariant(preflight.compatibility?.reportedVersion === "2025.6.2", "provisioning server version differs");
  invariant(
    preflight.compatibility?.buildHash === "8e650d6ba51695ba3071b0a7ed34e864e1773aa8",
    "provisioning build hash differs",
  );
  invariant(preflight.ceAudit?.allAccounts === 1 && preflight.ceAudit?.activeAdmins === 1, "provisioning preflight authority inventory differs");
  invariant(preflight.ceAudit?.managedAccounts === 0 && preflight.ceAudit?.projects === 0, "provisioning target was not empty");

  for (const key of [
    "11-active-apply",
    "12-active-check",
    "14-idempotent-apply",
    "41-revoked-apply",
    "42-revoked-check",
    "51-disabled-account-apply",
    "52-disabled-account-check",
    "61-disabled-project-apply",
    "62-disabled-project-check",
    "70-final-check",
  ]) {
    invariant(evidence(report, key).verified === true, `provisioning evidence ${key} is not verified`);
  }
  invariant(
    JSON.stringify(evidence(report, "13-idempotency-before")) ===
      JSON.stringify(evidence(report, "15-idempotency-after")),
    "provisioning apply was not idempotent",
  );
  const access = evidence(report, "30-access");
  invariant(access.reader?.pushStatus === 403, "provisioning reader push was not denied");
  invariant(access.immutableAuthor === access.accounts?.writer?.username, "provisioning author attribution differs");
  invariant(evidence(report, "43-revoked-access").reader?.projectAccessStatus === 403, "revoked membership retained project access");
  invariant(evidence(report, "53-disabled-account-access").reader?.loginStatus === 401, "disabled account retained login access");
  const disabledPoll = evidence(report, "63-disabled-project-poll");
  invariant(disabledPoll.cycle?.selectedProjects === 0, "disabled project was still selected for polling");
  const final = evidence(report, "80-final");
  invariant(Array.isArray(final.accounts) && final.accounts.length === 2, "provisioning final account inventory differs");
  invariant(Array.isArray(final.memberships) && final.memberships.length === 2, "provisioning final membership inventory differs");
  invariant(final.project?.enabled === false, "provisioning disposable project remained enabled");
  invariant(final.upstream?.auditInventory?.managedAccountCount === 2, "provisioning upstream managed account inventory differs");
}

export function verifyReleaseEvidence({ expected, nativeReport, provisioningReport }) {
  assertExactKeys(expected, ["commit", "tree", "packageLockSha256"], "expected source");
  assertSha(expected.commit, SHA1, "expected commit");
  assertSha(expected.tree, SHA1, "expected tree");
  assertSha(expected.packageLockSha256, SHA256, "expected package lock");
  verifyNativeAcceptance(nativeReport, expected);
  verifyProvisioningGate(provisioningReport, expected);
}

function runCli() {
  if (process.argv.length !== 7) {
    process.stderr.write(
      "usage: verify-release-evidence.mjs COMMIT TREE PACKAGE_LOCK_SHA256 NATIVE_REPORT PROVISIONING_REPORT\n",
    );
    process.exitCode = 64;
    return;
  }
  const [commit, tree, packageLockSha256, nativePath, provisioningPath] =
    process.argv.slice(2);
  try {
    const native = readPrivateReport(nativePath, "native acceptance report");
    const provisioning = readPrivateReport(provisioningPath, "provisioning gate report");
    verifyReleaseEvidence({
      expected: { commit, tree, packageLockSha256 },
      nativeReport: native.document,
      provisioningReport: provisioning.document,
    });
    process.stdout.write(
      `${JSON.stringify({
        schemaVersion: "topomare.mergin-disposable-release-evidence.v1",
        release: { commit, tree, packageLockSha256 },
        reports: {
          nativeAcceptanceSha256: native.sha256,
          provisioningGateSha256: provisioning.sha256,
        },
        disposableNativeBackupRestoreVerified: true,
        disposableProvisioningBoundaryVerified: true,
        productionDeploymentAuthorized: false,
      }, null, 2)}\n`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown verification failure";
    process.stderr.write(`Mergin release evidence rejected: ${message}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  runCli();
}
