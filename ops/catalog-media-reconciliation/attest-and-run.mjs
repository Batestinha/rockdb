#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { inspectEngineClosure } from "./engine-closure.mjs";
import { assertMountAwarePathsDisjoint } from "./mountinfo-policy.mjs";

const operation = process.argv[2];
const environmentFile = process.argv[3];
const operationToService = {
  PLAN: "catalog-media-reconciliation-plan",
  APPLY: "catalog-media-reconciliation-apply",
  CAPTURE_EMPTY: "catalog-media-reconciliation-capture-empty",
  RESTORE_VERIFY: "catalog-media-reconciliation-verify-restore",
};
const service = operationToService[operation];
if (!service || !environmentFile || process.argv.length !== 4 || !environmentFile.startsWith("/")) {
  throw new Error("usage: attest-and-run.mjs PLAN|APPLY|CAPTURE_EMPTY|RESTORE_VERIFY /absolute/environment-file");
}
if (process.getuid?.() !== 0 || process.getgid?.() !== 0) {
  throw new Error("the host attestation launcher must run as root");
}
await assertRootPrivateEnvironmentFile(environmentFile);

const directory = dirname(fileURLToPath(import.meta.url));
const composeFile = join(directory, "compose.yaml");
const environmentRunId = await readEnvironmentAssignment(
  environmentFile,
  "TOPOMARE_RECONCILIATION_RUN_ID",
);
const expectedRunnerReleaseSha256 = await readEnvironmentAssignment(
  environmentFile,
  "TOPOMARE_RECONCILIATION_RUNNER_RELEASE_MANIFEST_SHA256",
);
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(environmentRunId) ||
    !/^[a-f0-9]{64}$/u.test(expectedRunnerReleaseSha256)) {
  throw new Error("environment file has no canonical reviewed run/release identity");
}
const project = `topomare-reconcile-${operation.toLowerCase().replaceAll("_", "-")}-${
  sha256(`${operation}:${environmentRunId}`).slice(0, 12)}`;
const composeArguments = [
  "compose", "--env-file", environmentFile, "--file", composeFile, "--project-name", project,
];
const renderedBytes = commandBytes("docker", [...composeArguments, "config", "--format", "json"]);
const rendered = JSON.parse(renderedBytes.toString("utf8"));
const renderedService = rendered.services?.[service];
if (!renderedService || !Array.isArray(renderedService.command) || !Array.isArray(renderedService.entrypoint)) {
  throw new Error("rendered Compose service is incomplete");
}
const configMount = renderedService.volumes?.find((mount) =>
  mount.type === "bind" && mount.target === "/run/reconciliation/config.json");
if (!configMount?.source) throw new Error("rendered service has no exact reconciliation config mount");
const configSnapshot = await readCanonicalConfigSnapshot(configMount.source);
const config = configSnapshot.value;
const applyReceiptDestination = dirname(config.applyReceiptFile);
const renderedApplyReceiptMount = renderedService.volumes?.find((mount) =>
  mount.type === "bind" && mount.target === applyReceiptDestination);
if (!renderedApplyReceiptMount?.source ||
    (renderedApplyReceiptMount.read_only === true) !== (operation !== "APPLY")) {
  throw new Error("rendered service lacks the exact operation-specific apply-receipt mount access");
}
if (canonical(config.expectedRunnerCommand) !== canonical(renderedService.command) ||
    canonical(config.expectedRunnerEntrypoint) !== canonical(renderedService.entrypoint)) {
  throw new Error("rendered entrypoint/command differs from the operation config allowlist");
}
await assertMountAwarePathsDisjoint((renderedService.volumes ?? [])
  .filter((mount) => mount.type === "bind")
  .map((mount) => mount.source));
if (config.expectedMediaUid !== 10002 || config.expectedMediaGid !== 10002) {
  throw new Error("production reconciliation config must require media UID:GID 10002:10002");
}
const releaseMount = renderedService.volumes?.find((mount) =>
  mount.type === "bind" && mount.target === "/run/reconciliation/runner-release-manifest.json");
const buildMount = renderedService.volumes?.find((mount) =>
  mount.type === "bind" && mount.target === "/run/reconciliation/platform-build-manifest.json");
if (!releaseMount?.source || !buildMount?.source ||
    config.runnerReleaseManifestFile !== releaseMount.target) {
  throw new Error("rendered service lacks the separately mounted runner/build release evidence");
}
const releaseSnapshot = await readRootReviewedReleaseSnapshot(releaseMount.source);
const buildSnapshot = await readCanonicalConfigSnapshot(buildMount.source);
if (releaseSnapshot.sha256 !== expectedRunnerReleaseSha256) {
  throw new Error("runner release manifest differs from the independently reviewed SHA-256");
}
const imageReference = renderedService.image;
if (!/^ghcr[.]io\/batestinha\/topomare-operator@sha256:[a-f0-9]{64}$/u.test(imageReference)) {
  throw new Error("one-shot image reference is not one exact GHCR repository digest");
}
const image = JSON.parse(commandText("docker", ["image", "inspect", imageReference]))[0];
await verifyRunnerReleaseInputs({
  operation,
  configSnapshot,
  buildSnapshot,
  releaseSnapshot,
  renderedBytes,
  imageReference,
  image,
  directory,
});
const bindSourceSnapshot = await snapshotBindSources(renderedService.volumes ?? []);
const initialEngineClosure = inspectEngineClosure(config);
if (canonical(initialEngineClosure) !== canonical(inspectEngineClosure(config))) {
  throw new Error("engine-wide mount/network closure changed before one-shot create");
}
const engineClosureSha256 = sha256(canonical(initialEngineClosure));

let containerId;
try {
  command("docker", [...composeArguments, "create", "--no-build", "--pull", "never", service], 120_000);
  await assertBindSourcesUnchanged(renderedService.volumes ?? [], bindSourceSnapshot);
  const ids = commandText("docker", [
    ...composeArguments, "ps", "--all", "--quiet", "--no-trunc", service,
  ])
    .split("\n").filter(Boolean);
  if (ids.length !== 1 || !/^[a-f0-9]{64}$/u.test(ids[0])) {
    throw new Error("Compose did not create exactly one stopped one-shot container");
  }
  containerId = ids[0];
  const createdEngineClosure = inspectEngineClosure(config, [containerId]);
  if (canonical(createdEngineClosure) !== canonical(initialEngineClosure) ||
      canonical(createdEngineClosure) !== canonical(inspectEngineClosure(config, [containerId]))) {
    throw new Error("engine-wide mount/network closure changed during one-shot create");
  }
  const inspected = JSON.parse(commandText("docker", ["container", "inspect", containerId]))[0];
  if (!inspected || inspected.State?.Status !== "created" || inspected.Id !== containerId ||
      inspected.Config?.Labels?.["com.docker.compose.service"] !== service) {
    throw new Error("one-shot container is not the exact stopped Compose service");
  }
  const engineId = commandText("docker", ["info", "--format", "{{.ID}}"]);
  if (!engineId || engineId !== config.expectedDockerEngineId) {
    throw new Error("Docker engine differs from the reviewed operation config");
  }
  if (inspected.Config.Image !== imageReference || !image ||
      image.Id !== inspected.Image || !image.RepoDigests?.includes(imageReference)) {
    throw new Error("container image ID/RepoDigest does not bind the launched image");
  }
  const inspectedBuildMount = inspected.Mounts.find((mount) =>
    mount.Type === "bind" && mount.Destination === "/run/reconciliation/platform-build-manifest.json");
  const inspectedReleaseMount = inspected.Mounts.find((mount) =>
    mount.Type === "bind" && mount.Destination === "/run/reconciliation/runner-release-manifest.json");
  if (!inspectedBuildMount || !inspectedReleaseMount ||
      inspectedBuildMount.Source !== buildMount.source ||
      inspectedReleaseMount.Source !== releaseMount.source) {
    throw new Error("one-shot container lacks the exact reviewed build/release mounts");
  }
  const buildBytes = buildSnapshot.bytes;
  const build = buildSnapshot.value;
  const operator = build.images?.find((entry) => entry.target === "operator");
  if (build.source?.commit !== config.sourceCommit || operator?.imageId !== inspected.Image ||
      build.mediaGatewayPixelDecoderSha256 !== config.expectedPixelDecoderSha256) {
    throw new Error("inspected container does not match the clean platform build manifest");
  }
  const networkEntries = Object.entries(inspected.NetworkSettings?.Networks ?? {});
  if (networkEntries.length !== 1) throw new Error("one-shot container must join exactly one network");
  const [networkName, attachment] = networkEntries[0];
  const network = JSON.parse(commandText("docker", ["network", "inspect", networkName]))[0];
  const networkEvidence = {
    name: networkName,
    id: attachment.NetworkID,
    driver: network.Driver,
    internal: network.Internal,
    attachable: network.Attachable,
  };
  if (network.Id !== attachment.NetworkID ||
      canonical(networkEvidence) !== canonical(config.expectedDatabaseNetwork)) {
    throw new Error("inspected database network differs from the exact internal-network allowlist");
  }
  const mounts = inspected.Mounts.map((mount) => ({
    type: mount.Type,
    source: mount.Source,
    destination: mount.Destination,
    readOnly: mount.RW !== true,
    propagation: mount.Propagation ?? "",
  })).sort((left, right) => compareUtf8(left.destination, right.destination));
  const expectedMounts = [...config.expectedRunnerMounts]
    .sort((left, right) => compareUtf8(left.destination, right.destination));
  if (canonical(mounts) !== canonical(expectedMounts)) {
    throw new Error("inspected container mount set differs from the complete exact allowlist");
  }
  const imageEnvironment = [...(image.Config?.Env ?? [])].sort(compareUtf8);
  const containerEnvironment = [...(inspected.Config?.Env ?? [])].sort(compareUtf8);
  const tmpfs = Object.entries(inspected.HostConfig?.Tmpfs ?? {}).map(([destination, optionText]) => ({
    destination,
    options: String(optionText).split(",").filter(Boolean).sort(compareUtf8),
  })).sort((left, right) => compareUtf8(left.destination, right.destination));
  const expectedTmpfs = [{
    destination: "/tmp",
    options: ["nodev", "noexec", "nosuid", "rw", "size=67108864"],
  }];
  if (inspected.Config.User !== "10002:10002" || inspected.HostConfig.ReadonlyRootfs !== true ||
      inspected.HostConfig.Privileged !== false || inspected.HostConfig.PidMode !== "" ||
      inspected.HostConfig.IpcMode !== "private" || inspected.HostConfig.UsernsMode !== "" ||
      inspected.HostConfig.CgroupnsMode !== "private" || inspected.HostConfig.CgroupParent !== "" ||
      (inspected.HostConfig.Devices ?? []).length !== 0 ||
      (inspected.HostConfig.DeviceRequests ?? []).length !== 0 ||
      Object.keys(inspected.HostConfig.PortBindings ?? {}).length !== 0 ||
      Object.keys(inspected.Config.ExposedPorts ?? {}).length !== 0 ||
      (inspected.HostConfig.ExtraHosts ?? []).length !== 0 || (inspected.HostConfig.Dns ?? []).length !== 0 ||
      (inspected.HostConfig.CapAdd ?? []).length !== 0 || (inspected.HostConfig.GroupAdd ?? []).length !== 0 ||
      Object.keys(inspected.HostConfig.Sysctls ?? {}).length !== 0 ||
      (inspected.HostConfig.Ulimits ?? []).length !== 0 || inspected.HostConfig.RestartPolicy?.Name !== "no" ||
      inspected.HostConfig.AutoRemove !== false || inspected.HostConfig.PidsLimit !== 256 ||
      inspected.HostConfig.Memory !== 1_073_741_824 || inspected.HostConfig.NanoCpus !== 0 ||
      inspected.Config.WorkingDir !== "/app" || canonical(containerEnvironment) !== canonical(imageEnvironment) ||
      canonical(tmpfs) !== canonical(expectedTmpfs) ||
      canonical((inspected.HostConfig.CapDrop ?? []).map((value) => value.toUpperCase())) !== canonical(["ALL"]) ||
      canonical(inspected.HostConfig.SecurityOpt ?? []) !== canonical(["no-new-privileges:true"]) ||
      canonical(inspected.Config.Entrypoint) !== canonical(config.expectedRunnerEntrypoint) ||
      canonical(inspected.Config.Cmd) !== canonical(config.expectedRunnerCommand)) {
    throw new Error("inspected container user/security/process config differs from the exact allowlist");
  }
  if (inspected.Config.Hostname !== containerId.slice(0, inspected.Config.Hostname.length)) {
    throw new Error("container hostname is not derived from the exact container ID");
  }
  const evidenceMount = inspected.Mounts.find((mount) =>
    mount.Type === "bind" && mount.Destination === dirname(config.planFile));
  const applyReceiptMount = inspected.Mounts.find((mount) =>
    mount.Type === "bind" && mount.Destination === applyReceiptDestination);
  const mediaMount = inspected.Mounts.find((mount) =>
    mount.Type === "bind" && mount.Destination === config.mediaRoot);
  const expectedEvidenceWritable = ["PLAN", "CAPTURE_EMPTY"].includes(operation);
  if (!evidenceMount || !applyReceiptMount || !mediaMount ||
      evidenceMount.RW !== expectedEvidenceWritable ||
      applyReceiptMount.RW !== (operation === "APPLY") ||
      mediaMount.RW !== (operation === "APPLY") ||
      applyReceiptMount.Source !== renderedApplyReceiptMount.source) {
    throw new Error("inspected media/evidence/apply-receipt mounts have incorrect explicit RW/RO access");
  }
  await assertDisjointPrivateDirectoryMounts([mediaMount, evidenceMount, applyReceiptMount]);
  const attestationRelative = relative(evidenceMount.Destination, config.runnerAttestationFile);
  if (!attestationRelative || attestationRelative.startsWith("..") || attestationRelative.includes("/")) {
    throw new Error("runner attestation must be a direct child of the exact evidence directory");
  }
  const attestationPath = join(evidenceMount.Source, attestationRelative);
  const applyReceiptRelative = relative(applyReceiptMount.Destination, config.applyReceiptFile);
  if (!applyReceiptRelative || applyReceiptRelative.startsWith("..") || applyReceiptRelative.includes("/")) {
    throw new Error("apply receipt must be a direct child of its dedicated private mount");
  }
  const runId = operation === "PLAN"
    ? commandOption(inspected.Config.Cmd, "--run-id")
    : await bundleValue(evidenceMount.Source, config.planFile, evidenceMount.Destination, "runId");
  if (runId !== environmentRunId) {
    throw new Error("container/bundle run ID differs from the root-reviewed environment run ID");
  }
  const planSha256 = operation === "PLAN"
    ? null
    : operation === "APPLY"
      ? commandOption(inspected.Config.Cmd, "--plan-sha256")
      : await bundleValue(evidenceMount.Source, config.planFile, evidenceMount.Destination, "planSha256");
  const observedAt = new Date();
  const attestation = {
    schemaVersion: 1,
    status: "ATTESTED",
    operation,
    service,
    runId,
    planSha256,
    sourceCommit: config.sourceCommit,
    operationConfigSha256: configSnapshot.sha256,
    runnerReleaseManifestSha256: releaseSnapshot.sha256,
    platformBuildManifestSha256: sha256(buildBytes),
    operatorImageId: inspected.Image,
    imageReference,
    repositoryDigest: imageReference,
    dockerEngineId: engineId,
    containerId,
    containerName: String(inspected.Name).replace(/^\//u, ""),
    containerHostname: inspected.Config.Hostname,
    containerCreatedAt: inspected.Created,
    effectiveUser: inspected.Config.User,
    readOnlyRootfs: inspected.HostConfig.ReadonlyRootfs,
    privileged: false,
    pidMode: "",
    ipcMode: "private",
    usernsMode: "",
    cgroupnsMode: "private",
    deviceCount: 0,
    deviceRequestCount: 0,
    portBindingCount: 0,
    exposedPortCount: 0,
    extraHostCount: 0,
    dnsCount: 0,
    restartPolicy: "no",
    workingDirectory: "/app",
    environmentSha256: sha256(canonical(containerEnvironment)),
    pidsLimit: 256,
    memoryBytes: 1_073_741_824,
    tmpfs,
    capDrop: ["ALL"],
    noNewPrivileges: true,
    networks: [networkEvidence],
    mounts,
    entrypoint: inspected.Config.Entrypoint,
    command: inspected.Config.Cmd,
    composeConfigSha256: sha256(renderedBytes),
    engineClosureSha256,
    observedAt: observedAt.toISOString(),
    expiresAt: new Date(observedAt.getTime() + 10 * 60 * 1000).toISOString(),
  };
  const handle = await open(
    attestationPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(`${canonical(attestation)}\n`);
    await handle.chown(10002, 10002);
    await handle.chmod(0o600);
    await handle.sync();
    const finalStat = await handle.stat();
    if (!finalStat.isFile() || finalStat.uid !== 10002 || finalStat.gid !== 10002 ||
        (finalStat.mode & 0o7777) !== 0o600 || finalStat.nlink !== 1) {
      throw new Error("attestation descriptor failed its final ownership contract");
    }
  } finally {
    await handle.close();
  }
  await syncDirectory(evidenceMount.Source);
  const currentConfigSnapshot = await readCanonicalConfigSnapshot(configMount.source);
  if (currentConfigSnapshot.sha256 !== configSnapshot.sha256 ||
      currentConfigSnapshot.identity !== configSnapshot.identity) {
    throw new Error("operation config changed between stopped-container inspection and start");
  }
  await verifyRunnerReleaseInputs({
    operation,
    configSnapshot: currentConfigSnapshot,
    buildSnapshot: await readCanonicalConfigSnapshot(buildMount.source),
    releaseSnapshot: await readRootReviewedReleaseSnapshot(releaseMount.source),
    renderedBytes,
    imageReference,
    image: JSON.parse(commandText("docker", ["image", "inspect", imageReference]))[0],
    directory,
  });
  await assertBindSourcesUnchanged(renderedService.volumes ?? [], bindSourceSnapshot);
  if (operation !== "CAPTURE_EMPTY") {
    const receiptMount = inspected.Mounts.find((mount) =>
      mount.Type === "bind" && mount.Destination === config.quiescenceReceiptFile);
    if (!receiptMount) throw new Error("one-shot container lacks the exact final quiescence receipt mount");
    const receiptSnapshot = await readCanonicalConfigSnapshot(receiptMount.Source);
    const receipt = receiptSnapshot.value;
    const liveWriters = inspectWriterRuntimes(config.expectedWriterRuntimes);
    const repeatedWriters = inspectWriterRuntimes(config.expectedWriterRuntimes);
    if (receipt.operation !== operation || receipt.runId !== runId || receipt.planSha256 !== planSha256 ||
        receipt.operationConfigSha256 !== configSnapshot.sha256 || receipt.dockerEngineId !== engineId ||
        receipt.engineClosureSha256 !== engineClosureSha256 ||
        canonical(runtimeIdentity(receipt.runtime)) !== canonical(runtimeIdentity(liveWriters)) ||
        canonical(liveWriters) !== canonical(repeatedWriters)) {
      throw new Error("writer runtime changed after final quiescence evidence and before one-shot start");
    }
  }
  const preStartEngineClosure = inspectEngineClosure(config, [containerId]);
  if (canonical(preStartEngineClosure) !== canonical(initialEngineClosure) ||
      canonical(preStartEngineClosure) !== canonical(inspectEngineClosure(config, [containerId]))) {
    throw new Error("engine-wide mount/network closure changed immediately before one-shot start");
  }
  await assertBindSourcesUnchanged(renderedService.volumes ?? [], bindSourceSnapshot);
  const start = spawnSync("docker", ["start", "--attach", containerId], {
    stdio: "inherit", timeout: 30 * 60 * 1000,
  });
  if (start.error) throw start.error;
  if (start.status !== 0) process.exitCode = start.status ?? 1;
} finally {
  if (containerId) {
    const remove = spawnSync("docker", ["container", "rm", "--force", containerId], {
      encoding: "utf8", timeout: 30_000,
    });
    if (remove.status !== 0 && process.exitCode === undefined) {
      throw new Error(`failed to remove scoped one-shot container: ${remove.stderr}`);
    }
  }
}

async function bundleValue(evidenceSource, planPath, evidenceDestination, key) {
  const relativePlan = relative(evidenceDestination, planPath);
  if (!relativePlan || relativePlan.startsWith("..")) throw new Error("plan path escapes evidence mount");
  const bundle = JSON.parse(await readFile(join(evidenceSource, relativePlan), "utf8"));
  const value = bundle[key];
  if (typeof value !== "string") throw new Error(`bundle has no ${key}`);
  return value;
}

function commandOption(commandValues, name) {
  const index = commandValues.indexOf(name);
  const value = index < 0 ? undefined : commandValues[index + 1];
  if (!value) throw new Error(`container command omits ${name}`);
  return value;
}

async function assertPrivateNode(path, kind, mode) {
  if (await realpath(path) !== path) throw new Error(`${kind} path is not canonical: ${path}`);
  const stat = await lstat(path);
  if ((kind === "directory" ? !stat.isDirectory() : !stat.isFile()) || stat.isSymbolicLink() ||
      (stat.mode & 0o777) !== mode || stat.uid !== 10002 || stat.gid !== 10002) {
    throw new Error(`${kind} is not private and owned by 10002:10002: ${path}`);
  }
}

async function assertDisjointPrivateDirectoryMounts(mounts) {
  const sources = mounts.map((mount) => mount.Source);
  if (sources.some((left, index) => sources.some((right, otherIndex) =>
    index !== otherIndex && pathsOverlap(left, right)))) {
    throw new Error("media, evidence, and apply-receipt bind sources are not ancestry-disjoint");
  }
  const identities = [];
  for (const source of sources) {
    await assertPrivateNode(source, "directory", 0o700);
    const stat = await lstat(source, { bigint: true });
    identities.push(`${stat.dev}:${stat.ino}`);
  }
  if (new Set(identities).size !== identities.length) {
    throw new Error("media, evidence, and apply-receipt bind sources do not have distinct inodes");
  }
}

function pathsOverlap(left, right) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

async function assertRootPrivateEnvironmentFile(path) {
  if (await realpath(path) !== path) throw new Error("environment file path is not canonical");
  const stat = await lstat(path);
  const parent = dirname(path);
  const parentStat = await lstat(parent);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== 0 || stat.gid !== 0 ||
      (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1 || await realpath(parent) !== parent ||
      !parentStat.isDirectory() || parentStat.isSymbolicLink() || parentStat.uid !== 0 ||
      parentStat.gid !== 0 || (parentStat.mode & 0o7777) !== 0o700) {
    throw new Error("environment file and parent must be canonical root:root 0600/0700 nodes");
  }
}

async function readCanonicalConfigSnapshot(path) {
  if (await realpath(path) !== path) throw new Error("operation config source path is not canonical");
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.uid !== 10002n || before.gid !== 10002n ||
        Number(before.mode & 0o7777n) !== 0o600 || before.nlink !== 1n ||
        before.size < 2n || before.size > 1024n * 1024n) {
      throw new Error("operation config is not one private media-owned regular file");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    const identity = [before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs,
      before.mode, before.uid, before.gid].join(":");
    const afterIdentity = [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs,
      after.mode, after.uid, after.gid].join(":");
    if (identity !== afterIdentity) throw new Error("operation config changed while read");
    const value = JSON.parse(bytes.toString("utf8"));
    const canonicalBytes = Buffer.from(`${canonical(value)}\n`, "utf8");
    if (!bytes.equals(canonicalBytes)) throw new Error("operation config is not canonical JSON");
    return { bytes, value, sha256: sha256(canonical(value)), identity };
  } finally {
    await handle.close();
  }
}

async function readRootReviewedReleaseSnapshot(path) {
  await assertRootPrivateDirectory(dirname(path));
  const snapshot = await readCanonicalConfigSnapshot(path);
  return snapshot;
}

async function assertRootPrivateDirectory(path) {
  if (await realpath(path) !== path) throw new Error(`root-private directory is not canonical: ${path}`);
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== 0 || stat.gid !== 0 ||
      (stat.mode & 0o7777) !== 0o700) {
    throw new Error(`directory is not root:root mode 0700: ${path}`);
  }
}

async function verifyRunnerReleaseInputs({
  operation: targetOperation,
  configSnapshot: targetConfigSnapshot,
  buildSnapshot: targetBuildSnapshot,
  releaseSnapshot: targetReleaseSnapshot,
  renderedBytes: targetRenderedBytes,
  imageReference: targetImageReference,
  image: targetImage,
  directory: targetDirectory,
}) {
  if (targetReleaseSnapshot.sha256 !== expectedRunnerReleaseSha256) {
    throw new Error("runner release manifest changed after review");
  }
  const manifest = targetReleaseSnapshot.value;
  const config = targetConfigSnapshot.value;
  const build = targetBuildSnapshot.value;
  const repository = dirname(dirname(targetDirectory));
  if (commandText("git", ["-C", repository, "status", "--porcelain=v1", "--untracked-files=all"]) !== "") {
    throw new Error("one-shot launcher checkout is not the exact clean reviewed source tree");
  }
  const commit = commandText("git", ["-C", repository, "rev-parse", "HEAD"]);
  const tree = commandText("git", ["-C", repository, "rev-parse", "HEAD^{tree}"]);
  const sourcePaths = [
    join(targetDirectory, "compose.yaml"),
    join(targetDirectory, "attest-and-run.mjs"),
    join(targetDirectory, "mountinfo-policy.mjs"),
    join(targetDirectory, "engine-closure.mjs"),
    join(targetDirectory, "config-schema.v1.json"),
    join(repository, "scripts/lib/catalog-media-reconciliation.ts"),
    join(repository, "scripts/catalog-media-reconciliation.ts"),
    join(repository, "package-lock.json"),
  ];
  const sourceBytes = await Promise.all(sourcePaths.map((path) => readFile(path)));
  const schemaValue = JSON.parse(sourceBytes[4].toString("utf8"));
  if (!sourceBytes[4].equals(Buffer.from(`${canonical(schemaValue)}\n`, "utf8"))) {
    throw new Error("reviewed operation config schema is not canonical JSON");
  }
  const operator = build.images?.find((entry) => entry.target === "operator");
  const created = Date.parse(manifest.createdAt);
  const current = Date.now();
  if (manifest.schemaVersion !== 1 || manifest.operation !== targetOperation ||
      manifest.sourceCommit !== commit || manifest.sourceCommit !== config.sourceCommit ||
      manifest.sourceCommit !== build.source?.commit || manifest.sourceTree !== tree ||
      manifest.sourceTree !== build.source?.tree ||
      manifest.operationConfigSha256 !== targetConfigSnapshot.sha256 ||
      manifest.platformBuildManifestSha256 !== sha256(targetBuildSnapshot.bytes) ||
      manifest.composeFileSha256 !== sha256(sourceBytes[0]) ||
      manifest.launcherFileSha256 !== sha256(sourceBytes[1]) ||
      manifest.mountinfoPolicyFileSha256 !== sha256(sourceBytes[2]) ||
      manifest.engineClosureHelperSha256 !== sha256(sourceBytes[3]) ||
      manifest.configSchemaSha256 !== sha256(sourceBytes[4]) ||
      manifest.reconciliationLibrarySha256 !== sha256(sourceBytes[5]) ||
      manifest.reconciliationCliSha256 !== sha256(sourceBytes[6]) ||
      manifest.packageLockSha256 !== sha256(sourceBytes[7]) ||
      manifest.renderedComposeSha256 !== sha256(targetRenderedBytes) ||
      manifest.operatorImageReference !== targetImageReference ||
      manifest.operatorImageReference !== operator?.tag ||
      manifest.operatorImageId !== targetImage?.Id ||
      manifest.operatorImageId !== operator?.imageId ||
      !targetImage?.RepoDigests?.includes(targetImageReference) ||
      !Number.isFinite(created) || created > current || current - created > 24 * 60 * 60 * 1000) {
    throw new Error("reviewed runner release does not bind the exact checkout/config/build/image/render");
  }
}

async function snapshotBindSources(volumes) {
  const bindings = volumes.filter((volume) => volume.type === "bind")
    .map((volume) => ({ source: volume.source, destination: volume.target }))
    .sort((left, right) => compareUtf8(`${left.destination}\0${left.source}`, `${right.destination}\0${right.source}`));
  if (bindings.some((binding) => !binding.source?.startsWith("/") || !binding.destination?.startsWith("/")) ||
      new Set(bindings.map((binding) => binding.destination)).size !== bindings.length) {
    throw new Error("rendered bind mount paths are incomplete or duplicated");
  }
  return Promise.all(bindings.map(async (binding) => ({
    ...binding,
    identity: await bindSourceIdentity(binding.source),
  })));
}

async function assertBindSourcesUnchanged(volumes, expected) {
  const current = await snapshotBindSources(volumes);
  if (canonical(current) !== canonical(expected)) {
    throw new Error("a bind source path/inode changed between Compose render and one-shot create/start");
  }
}

async function bindSourceIdentity(path) {
  if (await realpath(path) !== path) throw new Error(`bind source is not canonical: ${path}`);
  const stat = await lstat(path, { bigint: true });
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) ||
      (stat.isFile() && stat.nlink !== 1n)) {
    throw new Error(`bind source is not one regular file/directory: ${path}`);
  }
  const common = {
    type: stat.isFile() ? "FILE" : "DIRECTORY",
    device: stat.dev.toString(),
    inode: stat.ino.toString(),
    mode: stat.mode.toString(),
    uid: stat.uid.toString(),
    gid: stat.gid.toString(),
    linkCount: stat.nlink.toString(),
  };
  return stat.isFile() ? {
    ...common,
    byteSize: stat.size.toString(),
    modifiedNanoseconds: stat.mtimeNs.toString(),
    changedNanoseconds: stat.ctimeNs.toString(),
  } : common;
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

function inspectWriterRuntimes(expectations) {
  return expectations.map((expected) => {
    const ids = commandText("docker", [
      "container", "ls", "--all", "--quiet", "--no-trunc",
      "--filter", `label=com.docker.compose.project=${expected.composeProject}`,
      "--filter", `label=com.docker.compose.service=${expected.composeService}`,
    ]).split("\n").filter(Boolean);
    if (ids.some((id) => !/^[a-f0-9]{64}$/u.test(id))) {
      throw new Error(`writer ${expected.service} returned a non-canonical container ID`);
    }
    if (expected.containerName === null) {
      if (ids.length !== 0) throw new Error(`deferred writer ${expected.service} is present`);
      return { service: expected.service, deploymentId: expected.deploymentId,
        runtimeId: null, state: "ABSENT" };
    }
    if (ids.length !== 1) throw new Error(`writer ${expected.service} does not have one exact runtime`);
    const inspected = JSON.parse(commandText("docker", ["container", "inspect", expected.containerName]))[0];
    if (!inspected || inspected.Id !== ids[0] ||
        String(inspected.Name).replace(/^\//u, "") !== expected.containerName ||
        inspected.Config?.Labels?.["com.docker.compose.project"] !== expected.composeProject ||
        inspected.Config?.Labels?.["com.docker.compose.service"] !== expected.composeService ||
        !/^sha256:[a-f0-9]{64}$/u.test(inspected.Image ?? "") ||
        !Number.isInteger(inspected.RestartCount) || inspected.RestartCount < 0 ||
        !["created", "exited"].includes(inspected.State?.Status) || inspected.State?.Running === true ||
        inspected.State?.Paused === true || inspected.State?.Restarting === true ||
        inspected.State?.OOMKilled !== false || inspected.State?.Dead !== false ||
        !Number.isInteger(inspected.State?.ExitCode)) {
      throw new Error(`writer ${expected.service} is not the exact stopped container`);
    }
    return {
      service: expected.service,
      deploymentId: expected.deploymentId,
      runtimeId: inspected.Id,
      imageId: inspected.Image,
      restartCount: inspected.RestartCount,
      containerStatus: inspected.State.Status,
      startedAt: inspected.State.StartedAt,
      finishedAt: inspected.State.FinishedAt,
      exitCode: inspected.State.ExitCode,
      oomKilled: inspected.State.OOMKilled,
      dead: inspected.State.Dead,
      state: "STOPPED",
    };
  }).sort((left, right) => compareUtf8(left.service, right.service));
}

function runtimeIdentity(runtime) {
  return runtime.map(({ observedAt: _observedAt, ...identity }) => identity)
    .sort((left, right) => compareUtf8(left.service, right.service));
}

function command(program, args, timeout = 30_000) {
  const result = spawnSync(program, args, {
    encoding: "utf8", timeout, stdio: ["ignore", "pipe", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} exited ${result.status}`);
  return result.stdout;
}

function commandText(program, args, timeout = 30_000) {
  return command(program, args, timeout).trim();
}

function commandBytes(program, args, timeout = 30_000) {
  const result = spawnSync(program, args, {
    encoding: "buffer", timeout, stdio: ["ignore", "pipe", "inherit"],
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
