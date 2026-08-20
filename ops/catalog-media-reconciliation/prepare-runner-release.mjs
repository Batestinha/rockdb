#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ACK = "I_ACKNOWLEDGE_THIS_ONLY_CREATES_A_REVIEWABLE_RUNNER_RELEASE_MANIFEST";
const operation = process.argv[2];
const environmentFile = process.argv[3];
const outputFile = process.argv[4];
const service = {
  PLAN: "catalog-media-reconciliation-plan",
  APPLY: "catalog-media-reconciliation-apply",
  CAPTURE_EMPTY: "catalog-media-reconciliation-capture-empty",
  RESTORE_VERIFY: "catalog-media-reconciliation-verify-restore",
}[operation];
if (!service || !environmentFile?.startsWith("/") || !outputFile?.startsWith("/") ||
    process.argv[5] !== ACK || process.argv.length !== 6) {
  throw new Error(
    `usage: prepare-runner-release.mjs PLAN|APPLY|CAPTURE_EMPTY|RESTORE_VERIFY ` +
    `/absolute/environment-file /absolute/output.json ${ACK}`,
  );
}
if (process.getuid?.() !== 0 || process.getgid?.() !== 0) {
  throw new Error("runner release preparation must run as root");
}
await assertRootPrivateEnvironmentFile(environmentFile);
await assertRootPrivateDirectory(dirname(outputFile));

const directory = dirname(fileURLToPath(import.meta.url));
const repository = dirname(dirname(directory));
const composeFile = join(directory, "compose.yaml");
const launcherFile = join(directory, "attest-and-run.mjs");
const mountinfoPolicyFile = join(directory, "mountinfo-policy.mjs");
const engineClosureHelperFile = join(directory, "engine-closure.mjs");
const configSchemaFile = join(directory, "config-schema.v1.json");
const reconciliationLibraryFile = join(repository, "scripts/lib/catalog-media-reconciliation.ts");
const reconciliationCliFile = join(repository, "scripts/catalog-media-reconciliation.ts");
const packageLockFile = join(repository, "package-lock.json");
const runId = await readEnvironmentAssignment(environmentFile, "TOPOMARE_RECONCILIATION_RUN_ID");
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(runId)) {
  throw new Error("environment file has no canonical reconciliation run ID");
}
if (commandText("git", ["-C", repository, "status", "--porcelain=v1", "--untracked-files=all"]) !== "") {
  throw new Error("runner release preparation requires an exact clean source tree");
}
const sourceCommit = commandText("git", ["-C", repository, "rev-parse", "HEAD"]);
const sourceTree = commandText("git", ["-C", repository, "rev-parse", "HEAD^{tree}"]);
if (!/^[a-f0-9]{40}$/u.test(sourceCommit) || !/^[a-f0-9]{40}$/u.test(sourceTree)) {
  throw new Error("git did not return canonical source commit/tree identities");
}

const composeArguments = [
  "compose", "--env-file", environmentFile, "--file", composeFile,
  "--project-name", `topomare-reconcile-${operation.toLowerCase().replaceAll("_", "-")}-${sha256(`${operation}:${runId}`).slice(0, 12)}`,
];
const renderedBytes = commandBytes("docker", [...composeArguments, "config", "--format", "json"]);
const rendered = JSON.parse(renderedBytes.toString("utf8"));
const renderedService = rendered.services?.[service];
if (!renderedService) throw new Error("rendered Compose omits the exact operation service");
const findMount = (destination) => renderedService.volumes?.find((mount) =>
  mount.type === "bind" && mount.target === destination);
const configMount = findMount("/run/reconciliation/config.json");
const buildMount = findMount("/run/reconciliation/platform-build-manifest.json");
const releaseMount = findMount("/run/reconciliation/runner-release-manifest.json");
const evidenceMount = renderedService.volumes?.find((mount) =>
  mount.type === "bind" && mount.target === "/var/lib/topomare/catalog-media-reconciliation");
if (!configMount?.source || !buildMount?.source || !releaseMount?.source || !evidenceMount?.source ||
    releaseMount.source !== outputFile ||
    dirname(outputFile) === evidenceMount.source ||
    outputFile.startsWith(`${evidenceMount.source}/`)) {
  throw new Error("runner release must be one separately mounted file outside the writable evidence tree");
}
const configSnapshot = await readCanonicalPrivateFile(configMount.source, 10002, 10002);
const buildSnapshot = await readCanonicalPrivateFile(buildMount.source, 10002, 10002);
const config = configSnapshot.value;
const build = buildSnapshot.value;
if (config.runnerReleaseManifestFile !== releaseMount.target ||
    config.sourceCommit !== sourceCommit || build.source?.commit !== sourceCommit ||
    build.source?.tree !== sourceTree) {
  throw new Error("operation config/build manifest do not bind the clean source checkout");
}
const operator = build.images?.find((entry) => entry.target === "operator");
const imageReference = renderedService.image;
if (!/^ghcr[.]io\/batestinha\/topomare-operator@sha256:[a-f0-9]{64}$/u.test(imageReference) ||
    operator?.tag !== imageReference) {
  throw new Error("rendered runner image is not the clean build's exact GHCR RepoDigest");
}
const image = JSON.parse(commandText("docker", ["image", "inspect", imageReference]))[0];
if (!image || image.Id !== operator.imageId || !image.RepoDigests?.includes(imageReference)) {
  throw new Error("local runner image ID/RepoDigest differs from the build manifest");
}
const sourceFiles = await Promise.all([
  readFile(composeFile),
  readFile(launcherFile),
  readFile(mountinfoPolicyFile),
  readFile(engineClosureHelperFile),
  readFile(configSchemaFile),
  readFile(reconciliationLibraryFile),
  readFile(reconciliationCliFile),
  readFile(packageLockFile),
]);
JSON.parse(sourceFiles[4].toString("utf8"));
const createdAt = new Date().toISOString();
if (!/[.]\d{3}Z$/u.test(createdAt)) throw new Error("host clock did not produce millisecond UTC");
const manifest = {
  schemaVersion: 1,
  operation,
  sourceCommit,
  sourceTree,
  operationConfigSha256: configSnapshot.canonicalSha256,
  platformBuildManifestSha256: sha256(buildSnapshot.bytes),
  composeFileSha256: sha256(sourceFiles[0]),
  launcherFileSha256: sha256(sourceFiles[1]),
  mountinfoPolicyFileSha256: sha256(sourceFiles[2]),
  engineClosureHelperSha256: sha256(sourceFiles[3]),
  configSchemaSha256: sha256(sourceFiles[4]),
  reconciliationLibrarySha256: sha256(sourceFiles[5]),
  reconciliationCliSha256: sha256(sourceFiles[6]),
  packageLockSha256: sha256(sourceFiles[7]),
  renderedComposeSha256: sha256(renderedBytes),
  operatorImageReference: imageReference,
  operatorImageId: image.Id,
  createdAt,
};
const handle = await open(
  outputFile,
  fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
  0o600,
);
try {
  await handle.writeFile(`${canonical(manifest)}\n`);
  await handle.chown(10002, 10002);
  await handle.chmod(0o600);
  await handle.sync();
  const stat = await handle.stat();
  if (!stat.isFile() || stat.uid !== 10002 || stat.gid !== 10002 ||
      (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1) {
    throw new Error("runner release descriptor failed its final identity contract");
  }
} finally {
  await handle.close();
}
await syncDirectory(dirname(outputFile));
process.stdout.write(`${JSON.stringify({
  status: "RUNNER_RELEASE_PREPARED",
  outputFile,
  runnerReleaseManifestSha256: sha256(canonical(manifest)),
})}\n`);

async function readCanonicalPrivateFile(path, uid, gid) {
  if (await realpath(path) !== path) throw new Error(`input path is not canonical: ${path}`);
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.uid !== BigInt(uid) || before.gid !== BigInt(gid) ||
        Number(before.mode & 0o7777n) !== 0o600 || before.nlink !== 1n ||
        before.size < 2n || before.size > 1024n * 1024n) {
      throw new Error(`input is not one exact private regular file: ${path}`);
    }
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (fileIdentity(before) !== fileIdentity(after)) throw new Error(`input changed while read: ${path}`);
    const value = JSON.parse(bytes.toString("utf8"));
    if (!bytes.equals(Buffer.from(`${canonical(value)}\n`, "utf8"))) {
      throw new Error(`input is not canonical JSON: ${path}`);
    }
    return { bytes, value, canonicalSha256: sha256(canonical(value)) };
  } finally {
    await handle.close();
  }
}

function fileIdentity(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode,
    stat.uid, stat.gid, stat.nlink].join(":");
}

async function assertRootPrivateEnvironmentFile(path) {
  if (await realpath(path) !== path) throw new Error("environment file path is not canonical");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== 0 || stat.gid !== 0 ||
      (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1) {
    throw new Error("environment file must be canonical root:root mode 0600");
  }
  await assertRootPrivateDirectory(dirname(path));
}

async function assertRootPrivateDirectory(path) {
  if (await realpath(path) !== path) throw new Error(`directory is not canonical: ${path}`);
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== 0 || stat.gid !== 0 ||
      (stat.mode & 0o7777) !== 0o700) {
    throw new Error(`directory must be root:root mode 0700: ${path}`);
  }
}

async function readEnvironmentAssignment(path, name) {
  const lines = (await readFile(path, "utf8")).split(/\r?\n/u);
  const matches = lines.filter((line) => line.startsWith(`${name}=`));
  if (matches.length !== 1) throw new Error(`environment file must define ${name} exactly once`);
  const value = matches[0].slice(name.length + 1);
  if (!value || /[\s'"\\$`]/u.test(value)) {
    throw new Error(`${name} must be one unquoted literal value`);
  }
  return value;
}

async function syncDirectory(path) {
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

function commandText(program, args) {
  return commandBytes(program, args).toString("utf8").trim();
}

function commandBytes(program, args) {
  const result = spawnSync(program, args, {
    encoding: "buffer", timeout: 120_000, stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} exited ${result.status}`);
  return result.stdout;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compareUtf8(left, right) {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort(compareUtf8).map((key) =>
    `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}
