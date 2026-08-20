#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath, lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { inspectEngineClosure } from './engine-closure.mjs';

const [phase, operation, configPath, runId, planValue, initialPath, outputPath, acknowledgedBy] =
  process.argv.slice(2);
if (!['INITIAL', 'FINAL'].includes(phase) ||
    !['PLAN', 'APPLY', 'RESTORE_VERIFY'].includes(operation) ||
    !configPath?.startsWith('/') || !outputPath?.startsWith('/') ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(runId ?? '') ||
    !acknowledgedBy || acknowledgedBy !== acknowledgedBy.trim() || acknowledgedBy.length > 255 ||
    (phase === 'INITIAL' ? initialPath !== '-' : !initialPath?.startsWith('/')) ||
    (operation === 'PLAN' ? planValue !== '-' : !/^[a-f0-9]{64}$/u.test(planValue ?? ''))) {
  throw new Error(
    'usage: capture-quiescence.mjs INITIAL|FINAL PLAN|APPLY|RESTORE_VERIFY CONFIG RUN_ID PLAN_SHA_OR_- INITIAL_OR_- OUTPUT ACK',
  );
}
if (process.getuid?.() !== 0 || process.getgid?.() !== 0) {
  throw new Error('quiescence receipt capture must run as root against the reviewed Docker engine');
}
const configBytes = await readCanonicalPrivate(configPath, 1024 * 1024, [0, 10002]);
const config = JSON.parse(configBytes.toString('utf8'));
if (config.configFile !== configPath || config.expectedMediaUid !== 10002 ||
    config.expectedMediaGid !== 10002 || outputPath !== (phase === 'INITIAL'
      ? config.initialQuiescenceReceiptFile : config.quiescenceReceiptFile) ||
    outputPath === config.mediaRoot || outputPath.startsWith(`${config.mediaRoot}/`)) {
  throw new Error('quiescence capture paths or media identity differ from the exact operation config');
}
const engineId = commandText('docker', ['info', '--format', '{{.ID}}'], 30_000);
if (!engineId || engineId !== config.expectedDockerEngineId) {
  throw new Error('quiescence inspection used an unexpected Docker engine');
}
const observedAt = new Date();
const runtime = inspectWriterRuntimes(config.expectedWriterRuntimes, observedAt.toISOString());
const engineClosure = inspectEngineClosure(config);
const repeatedRuntime = inspectWriterRuntimes(config.expectedWriterRuntimes, observedAt.toISOString());
const repeatedEngineClosure = inspectEngineClosure(config);
if (canonical(runtime) !== canonical(repeatedRuntime) ||
    canonical(engineClosure) !== canonical(repeatedEngineClosure)) {
  throw new Error('writer runtime or engine-wide mount/network closure changed during quiescence inspection');
}
const common = {
  schemaVersion: 1,
  runId,
  mediaRoot: config.mediaRoot,
  sourceCommit: config.sourceCommit,
  operationConfigSha256: sha256(configBytes.subarray(0, configBytes.length - 1)),
  dockerEngineId: engineId,
  engineClosureSha256: sha256(canonical(engineClosure)),
  runtime,
  issuedAt: observedAt.toISOString(),
  expiresAt: new Date(observedAt.getTime() + (phase === 'INITIAL' ? 60 : 20) * 60 * 1000).toISOString(),
  acknowledgedBy,
};
let receipt;
if (phase === 'INITIAL') {
  receipt = { ...common, status: 'INITIAL_RUNTIME_STOPPED' };
} else {
  const initialBytes = await readCanonicalPrivate(initialPath, 1024 * 1024, [0, 10002]);
  const initial = JSON.parse(initialBytes.toString('utf8'));
  const databaseManifestBytes = await readCanonicalPrivate(
    config.databaseBackupManifestFile, 1024 * 1024, [0, 10002],
  );
  const mediaManifestBytes = await readCanonicalPrivate(
    config.mediaBackupManifestFile, 1024 * 1024, [0, 10002],
  );
  const databaseManifest = JSON.parse(databaseManifestBytes.toString('utf8'));
  const mediaManifest = JSON.parse(mediaManifestBytes.toString('utf8'));
  const initialSha256 = sha256(initialBytes.subarray(0, initialBytes.length - 1));
  if (initial.runId !== runId || initial.mediaRoot !== config.mediaRoot ||
      initial.operationConfigSha256 !== common.operationConfigSha256 ||
      initial.dockerEngineId !== engineId ||
      initial.engineClosureSha256 !== common.engineClosureSha256 ||
      canonical(runtimeIdentity(initial.runtime)) !== canonical(runtimeIdentity(runtime)) ||
      databaseManifest.backupEpochId !== mediaManifest.backupEpochId ||
      Date.parse(databaseManifest.capturedAt) > observedAt.getTime() ||
      Date.parse(mediaManifest.capturedAt) > observedAt.getTime() ||
      (operation === 'PLAN' && (
        databaseManifest.initialQuiescenceReceiptSha256 !== initialSha256 ||
        mediaManifest.initialQuiescenceReceiptSha256 !== initialSha256 ||
        databaseManifest.operationConfigSha256 !== common.operationConfigSha256 ||
        mediaManifest.operationConfigSha256 !== common.operationConfigSha256 ||
        Date.parse(databaseManifest.capturedAt) < Date.parse(initial.issuedAt) ||
        Date.parse(mediaManifest.capturedAt) < Date.parse(initial.issuedAt)
      ))) {
    throw new Error('final receipt does not close an acyclic initial-stop -> backup -> reinspection chain');
  }
  receipt = {
    ...common,
    status: 'QUIESCED',
    operation,
    planSha256: planValue === '-' ? null : planValue,
    initialQuiescenceReceiptSha256: initialSha256,
    backupEpochId: databaseManifest.backupEpochId,
    databaseBackupManifestSha256: sha256(databaseManifestBytes.subarray(0, databaseManifestBytes.length - 1)),
    mediaBackupManifestSha256: sha256(mediaManifestBytes.subarray(0, mediaManifestBytes.length - 1)),
  };
}
await writePrivateExclusive(outputPath, `${canonical(receipt)}\n`, 10002, 10002);
process.stdout.write(`${JSON.stringify({ phase, operation, outputPath, sha256: sha256(canonical(receipt)) })}\n`);

function inspectWriterRuntimes(expectations, observed) {
  if (!Array.isArray(expectations) || expectations.length !== 7) {
    throw new Error('writer runtime expectation set is incomplete');
  }
  return expectations.map((expected) => {
    const ids = commandText('docker', [
      'container', 'ls', '--all', '--quiet', '--no-trunc',
      '--filter', `label=com.docker.compose.project=${expected.composeProject}`,
      '--filter', `label=com.docker.compose.service=${expected.composeService}`,
    ], 30_000).split('\n').filter(Boolean);
    if (ids.some((id) => !/^[a-f0-9]{64}$/u.test(id))) {
      throw new Error(`writer ${expected.service} inspection returned a non-canonical container ID`);
    }
    if (expected.containerName === null) {
      if (ids.length !== 0) throw new Error(`deferred writer ${expected.service} is present`);
      return { service: expected.service, deploymentId: expected.deploymentId,
        runtimeId: null, state: 'ABSENT', observedAt: observed };
    }
    if (ids.length !== 1) throw new Error(`writer ${expected.service} does not have one exact runtime`);
    const inspected = JSON.parse(commandText(
      'docker', ['container', 'inspect', expected.containerName], 30_000,
    ))[0];
    if (!inspected || inspected.Id !== ids[0] || String(inspected.Name).replace(/^\//u, '') !== expected.containerName ||
        inspected.Config?.Labels?.['com.docker.compose.project'] !== expected.composeProject ||
        inspected.Config?.Labels?.['com.docker.compose.service'] !== expected.composeService ||
        !/^sha256:[a-f0-9]{64}$/u.test(inspected.Image ?? '') ||
        !Number.isInteger(inspected.RestartCount) || inspected.RestartCount < 0 ||
        !['created', 'exited'].includes(inspected.State?.Status) || inspected.State?.Running === true ||
        inspected.State?.Paused === true || inspected.State?.Restarting === true ||
        inspected.State?.OOMKilled !== false || inspected.State?.Dead !== false ||
        !Number.isInteger(inspected.State?.ExitCode)) {
      throw new Error(`writer ${expected.service} is not the exact stopped container`);
    }
    return { service: expected.service, deploymentId: expected.deploymentId,
      runtimeId: inspected.Id, imageId: inspected.Image, restartCount: inspected.RestartCount,
      containerStatus: inspected.State.Status, startedAt: inspected.State.StartedAt,
      finishedAt: inspected.State.FinishedAt, exitCode: inspected.State.ExitCode,
      oomKilled: inspected.State.OOMKilled, dead: inspected.State.Dead,
      state: 'STOPPED', observedAt: observed };
  }).sort((left, right) => compareUtf8(left.service, right.service));
}

async function readCanonicalPrivate(path, maximumBytes, allowedUids) {
  if (await realpath(path) !== path) throw new Error(`evidence path is not canonical: ${path}`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || !allowedUids.includes(Number(before.uid)) || before.gid !== before.uid ||
        Number(before.mode & 0o7777n) !== 0o600 || before.nlink !== 1n ||
        before.size < 2n || before.size > BigInt(maximumBytes)) throw new Error(`private evidence contract failed: ${path}`);
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error(`evidence changed while read: ${path}`);
    }
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!bytes.equals(Buffer.from(`${canonical(parsed)}\n`, 'utf8'))) {
      throw new Error(`evidence is not canonical JSON: ${path}`);
    }
    return bytes;
  } finally { await handle.close(); }
}

async function writePrivateExclusive(path, text, uid, gid) {
  const parent = dirname(path);
  const parentStat = await lstat(parent);
  if (await realpath(parent) !== parent || !parentStat.isDirectory() || parentStat.isSymbolicLink() ||
      (parentStat.mode & 0o7777) !== 0o700 || ![0, uid].includes(parentStat.uid) ||
      parentStat.gid !== parentStat.uid) throw new Error('receipt parent is not canonical and private');
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(text);
    await handle.chown(uid, gid);
    await handle.chmod(0o600);
    await handle.sync();
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid || stat.gid !== gid || (stat.mode & 0o7777) !== 0o600 || stat.nlink !== 1) {
      throw new Error('new receipt descriptor failed its final contract');
    }
  } finally { await handle.close(); }
  const directory = await open(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
}

function commandText(program, args, timeout) {
  const result = spawnSync(program, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}
function runtimeIdentity(runtime) {
  return runtime.map(({ observedAt: _observedAt, ...identity }) => identity)
    .sort((left, right) => compareUtf8(left.service, right.service));
}
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function compareUtf8(left, right) { return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')); }
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort(compareUtf8).map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
