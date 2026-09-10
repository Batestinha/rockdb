#!/usr/bin/env node
// Development/CI adapter only: never installed, scheduled, or used on a live host.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, readFile, realpath, rmdir, statfs, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { databaseAssertions, initializeCode, ledgerAssertionsCode, providerCode, TOKENS } from "./host-portability-fixture-code.mjs";

const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const COMMIT = /^[a-f0-9]{40}$/u;
const LABEL = "de.topomare.rockdb.native-fixture";
const ROLES = ["database", "operator", "api", "media"];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function check(value, message) { if (!value) throw new Error(message); }

export function validateInput(value) {
  check(value && Object.keys(value).sort().join() === "images,machineIdSha256,schemaVersion,source", "fixture_input_keys");
  check(value.schemaVersion === "topomare.rockdb.native-fixture-input.v1", "fixture_input_schema");
  check(HASH.test(value.machineIdSha256), "fixture_machine_identity");
  check(value.source && Object.keys(value.source).sort().join() === "commit,tree" &&
    COMMIT.test(value.source.commit) && COMMIT.test(value.source.tree), "fixture_source_identity");
  check(value.images && Object.keys(value.images).sort().join() === [...ROLES].sort().join() &&
    ROLES.every((role) => IMAGE_ID.test(value.images[role])) &&
    new Set(Object.values(value.images)).size === ROLES.length, "fixture_exact_local_images");
  return value;
}

export function validateImage(role, image, input) {
  check(ROLES.includes(role), "fixture_image_role");
  check(image?.Id === input.images[role] && image.Os === "linux" && image.Architecture === "amd64", "fixture_image_identity");
  check(image.Config?.Labels?.["org.opencontainers.image.revision"] === input.source.commit &&
    image.Config?.Labels?.["de.topomare.fixture.source-tree"] === input.source.tree, "fixture_image_source_labels");
  const volumes = Object.keys(image.Config.Volumes ?? {});
  check(volumes.every((path) => role === "database" && path === "/var/lib/postgresql/data"), "fixture_image_anonymous_volume");
  if (role !== "database") {
    check(image.Config.User === ({ api: "62006:62006", media: "62011:62011", operator: "62012:62012" })[role], "fixture_image_user");
  }
  // Media reads its own secret files and inherits the reviewed official Node
  // entrypoint; only API/operator install the repository's secret-env wrapper.
  const expectedEntrypoint = role === "database" ? ["rockdb-database-entrypoint"]
    : role === "media" ? ["docker-entrypoint.sh"] : ["/usr/local/bin/rockdb-secret-env"];
  const expectedCommand = role === "database" ? ["postgres"] : role === "operator"
    ? ["node", "/app/operator/migrate-and-verify.mjs"] : ["node", "dist/main.js"];
  check(JSON.stringify(image.Config.Entrypoint) === JSON.stringify(expectedEntrypoint) &&
    JSON.stringify(image.Config.Cmd) === JSON.stringify(expectedCommand), "fixture_image_entrypoint");
  if (role !== "database") check(image.Config.WorkingDir === ({
    api: "/app/services/api", media: "/app/services/media-gateway", operator: "/app",
  })[role], "fixture_image_working_directory");
}

export function containerOptions({ name, runId, network, memoryMiB, cpu = "0.5" }) {
  check(/^[a-f0-9]{24}$/u.test(runId), "fixture_run_id");
  check(new RegExp(`^rockdb-native-${runId}-[a-z]+$`, "u").test(name), "fixture_resource_name");
  check(network === "none" || network === `rockdb-native-${runId}-network`, "fixture_network");
  check([128, 256, 512, 2048].includes(memoryMiB) && ["0.25", "0.5", "1"].includes(cpu), "fixture_resource_limit");
  return ["--name", name, "--label", `${LABEL}=${runId}`, "--network", network,
    "--restart", "no", "--no-healthcheck", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges=true",
    "--pids-limit", "128", "--memory", `${memoryMiB}m`, "--memory-swap", `${memoryMiB}m`, "--cpus", cpu,
    "--log-driver", "local", "--log-opt", "max-size=1m", "--log-opt", "max-file=1",
    "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777"];
}

export function validateMemory(text, beforeWorker = false) {
  const total = Number(/^MemTotal:\s+(\d+) kB$/mu.exec(text)?.[1]);
  const available = Number(/^MemAvailable:\s+(\d+) kB$/mu.exec(text)?.[1]);
  check(Number.isSafeInteger(total) && total >= 4736 * 1024 &&
    Number.isSafeInteger(available) && available >= (beforeWorker ? 3584 : 4096) * 1024,
  "fixture_requires_memory_reserve_5g_vm_candidate");
  return { totalKiB: total, availableKiB: available, requiredHostReserveMiB: 1536 };
}

export function expectHttpJson(response, status, expected) {
  check(response?.status === status, "fixture_http_status");
  assert.deepEqual(JSON.parse(response.body), expected);
  return true;
}

function execute(binary, args, { input, timeoutMs = 60000, signal } = {}) {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) return reject(new Error("fixture_interrupted"));
    const child = spawn(binary, args, { env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), failure;
    const stop = (message) => { failure ??= new Error(message); child.kill("SIGKILL"); };
    const timer = setTimeout(() => stop("fixture_command_timeout"), timeoutMs);
    const abort = () => stop("fixture_interrupted");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on("data", (chunk) => {
      if (stdout.length + chunk.length > 1048576) return stop("fixture_command_output_limit");
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length + chunk.length > 1048576) return stop("fixture_command_output_limit");
      stderr = Buffer.concat([stderr, chunk]);
    });
    child.on("error", () => { failure ??= new Error("fixture_command_spawn"); });
    child.stdin?.on("error", () => stop("fixture_command_input"));
    if (input !== undefined) child.stdin.end(input);
    child.on("close", (code) => {
      clearTimeout(timer); signal?.removeEventListener("abort", abort);
      if (failure) return reject(failure);
      resolveResult({ code, stdout: stdout.toString("utf8"), stderrSha256: sha256(stderr), stdoutSha256: sha256(stdout) });
    });
  });
}

async function privatePath(path, exists) {
  check(isAbsolute(path) && path === resolve(path), "fixture_absolute_path");
  const parent = dirname(path), stat = await lstat(parent);
  check(stat.isDirectory() && !stat.isSymbolicLink() && await realpath(parent) === parent &&
    stat.uid === process.getuid() && (stat.mode & 0o077) === 0, "fixture_private_parent");
  if (!exists) check(!(await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  })), "fixture_report_exists");
}

async function readInput(path) {
  await privatePath(path, true);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    check(stat.isFile() && stat.nlink === 1n && stat.uid === BigInt(process.getuid()) &&
      (stat.mode & 0o077n) === 0n && stat.size > 0n && stat.size <= 16384n, "fixture_private_input");
    const buffer = Buffer.alloc(Number(stat.size) + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    check(BigInt(size) === stat.size && after.size === stat.size && after.mtimeNs === stat.mtimeNs &&
      after.ctimeNs === stat.ctimeNs, "fixture_input_changed");
    const bytes = buffer.subarray(0, size);
    return { input: validateInput(JSON.parse(bytes.toString("utf8"))), inputSha256: sha256(bytes) };
  } finally { await handle.close(); }
}

export async function cleanupOwnedResources({ docker, inspect, runId, names, volumes, network }) {
  const errors = [], absence = {};
  for (const [kind, list, allowed] of [
    ["container", ["container", "ls", "-aq", "--no-trunc"], Object.values(names)],
    ["volume", ["volume", "ls", "-q"], Object.values(volumes)],
    ["network", ["network", "ls", "-q", "--no-trunc"], [network]],
  ]) {
    let ids;
    try {
      ids = (await docker(`cleanup-list-${kind}`, [...list, "--filter", `label=${LABEL}=${runId}`])).split(/\s+/u).filter(Boolean);
    } catch (error) { errors.push(error); continue; }
    for (const id of ids) {
      try {
        const value = await inspect(kind, id);
        const name = kind === "container" ? value.Name?.replace(/^\//u, "") : value.Name;
        const labels = kind === "container" ? value.Config?.Labels : value.Labels;
        check(allowed.includes(name) && labels?.[LABEL] === runId &&
          (kind === "volume" ? name === id : /^[a-f0-9]{64}$/u.test(id) && value.Id === id), "fixture_foreign_cleanup_target");
        // Continue with later owned resources if this target is foreign, gone,
        // busy or otherwise unsafe. Never trade ownership checks for cleanup.
        await docker(`cleanup-remove-${kind}`, [kind, "rm", ...(kind === "container" ? ["--force"] : []), id]);
      } catch (error) { errors.push(error); }
    }
    try {
      check(await docker(`cleanup-absent-${kind}`, [...list, "--filter", `label=${LABEL}=${runId}`]) === "", "fixture_cleanup_incomplete");
      absence[kind] = true;
    } catch (error) { errors.push(error); }
  }
  return { absence, errors };
}

export async function withCleanupDeadline(operation, timeoutMs = 8 * 60 * 1000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await operation(controller.signal); }
  finally { clearTimeout(timer); }
}

export async function runFixture({ inputFile, reportFile, signal }) {
  check(process.platform === "linux" && process.getuid?.() === 0, "fixture_requires_disposable_linux_root_vm");
  check(Number(process.versions.node.split(".")[0]) >= 22, "fixture_requires_node_22");
  const { input, inputSha256 } = await readInput(inputFile);
  await privatePath(reportFile, false);
  check(input.machineIdSha256 === sha256(await readFile("/etc/machine-id")), "fixture_wrong_vm");
  const virtual = await execute("/usr/bin/systemd-detect-virt", ["--vm"]);
  check(virtual.code === 0 && virtual.stdout.trim() !== "none", "fixture_not_a_vm");
  const memoryBefore = validateMemory(await readFile("/proc/meminfo", "utf8"));
  const runId = randomUUID().replaceAll("-", "").slice(0, 24);
  const prefix = `rockdb-native-${runId}`;
  const network = `${prefix}-network`;
  const names = Object.fromEntries(["database", "operator", "api", "media", "provider", "worker", "initializer"]
    .map((role) => [role, `${prefix}-${role}`]));
  const volumes = { database: `${prefix}-database`, media: `${prefix}-media`, secrets: `${prefix}-secrets` };
  const commands = [], images = {}, checks = { memoryBefore };
  let absence = {};
  const dockerConfig = await mkdtemp(join(dirname(inputFile), ".rockdb-docker-config-"));
  const dockerConfigStat = await lstat(dockerConfig, { bigint: true });
  let cleanup = false, cleanupScopeActivated = false, cleanupSignal;
  const docker = async (step, args, options = {}) => {
    const result = await execute("/usr/bin/docker", ["--config", dockerConfig, "--host", "unix:///var/run/docker.sock", ...args],
      { signal: cleanup ? cleanupSignal : signal, ...options });
    commands.push({ step, exitCode: result.code, stdoutSha256: result.stdoutSha256, stderrSha256: result.stderrSha256 });
    check(result.code === 0, `fixture_command_failed:${step}`);
    return result.stdout.trim();
  };
  const inspect = async (kind, name) => JSON.parse(await docker(`inspect-${kind}`, [kind, "inspect", name]))[0];
  const mount = (volume, destination, readonly = false) => ["--mount",
    `type=volume,src=${volume},dst=${destination},volume-nocopy${readonly ? ",readonly" : ""}`];
  const env = (values) => Object.entries(values).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
  const create = async (role, image, extras = [], command = [], settings = {}) => {
    const options = containerOptions({ name: names[role], runId, network, memoryMiB: 256, ...settings });
    await docker(`create-${role}`, ["create", ...options, ...extras, image, ...command]);
    await docker(`start-${role}`, ["start", names[role]]);
  };
  const wait = async (role) => check(await docker(`wait-${role}`, ["wait", names[role]], { timeoutMs: 180000 }) === "0", `fixture_container_failed:${role}`);
  const http = async (origin, path, payload, authorized = true) => {
    const code = `const r=await fetch(${JSON.stringify(`http://${origin}${path}`)}, {signal:AbortSignal.timeout(1500),redirect:'error',
      ${payload === undefined ? "" : `method:'POST',body:${JSON.stringify(JSON.stringify(payload))},`}
      headers:${JSON.stringify({ ...(payload === undefined ? {} : { "content-type": "application/json" }),
        ...(authorized ? { authorization: `Bearer ${TOKENS.copy}` } : {}) })}});
      const body=await r.text();if(body.length>131072)throw Error('response oversized');
      process.stdout.write(JSON.stringify({status:r.status,body, retryAfter:r.headers.get('retry-after')}));`;
    return JSON.parse(await docker("http-probe", ["exec", names.provider, "node", "--input-type=module", "-e", code]));
  };
  const poll = async (operation) => {
    let last;
    for (let index = 0; index < 40; index++) {
      signal?.throwIfAborted();
      try { const value = await operation(); if (value) return value; } catch (error) { last = error; }
      await new Promise((resume) => setTimeout(resume, 250));
    }
    throw last ?? new Error("fixture_readiness_timeout");
  };
  let failure;
  try {
    for (const role of ROLES) {
      const image = await inspect("image", input.images[role]);
      validateImage(role, image, input);
      images[role] = { id: image.Id, sourceCommit: input.source.commit, sourceTree: input.source.tree, sizeBytes: image.Size };
    }
    const dockerRoot = await docker("docker-data-root", ["info", "--format", "{{.DockerRootDir}}"]);
    check(isAbsolute(dockerRoot) && await realpath(dockerRoot) === dockerRoot, "fixture_docker_storage_path");
    const storage = await statfs(dockerRoot, { bigint: true });
    check(storage.bavail * storage.bsize >= 8n * 1024n ** 3n, "fixture_requires_8g_free_storage");
    checks.dockerFreeBytesBefore = String(storage.bavail * storage.bsize);
    // Docker volume create is idempotent. Explicitly refuse any existing exact
    // candidate name before creating anything, even though the run ID is random.
    for (const [kind, expected] of [["volume", Object.values(volumes)], ["network", [network]], ["container", Object.values(names)]]) {
      const existing = (await docker(`fresh-names-${kind}`, [kind, "ls", ...(kind === "container" ? ["-a"] : []),
        "--format", kind === "container" ? "{{.Names}}" : "{{.Name}}"])).split(/\s+/u);
      check(expected.every((name) => !existing.includes(name)), "fixture_preexisting_resource");
    }
    cleanupScopeActivated = true;
    await docker("create-network", ["network", "create", "--internal", "--label", `${LABEL}=${runId}`, network]);
    for (const volume of Object.values(volumes)) {
      await docker("create-volume", ["volume", "create", "--label", `${LABEL}=${runId}`, volume]);
      const created = await inspect("volume", volume);
      check(created.Name === volume && created.Labels?.[LABEL] === runId && created.Driver === "local" &&
        created.Scope === "local" && Object.keys(created.Options ?? {}).length === 0, "fixture_foreign_volume");
    }
    await create("initializer", input.images.media, ["--user", "0:0", "--cap-add", "CHOWN", "--cap-add", "FOWNER",
      ...mount(volumes.secrets, "/fixture-secrets"), ...mount(volumes.media, "/fixture-media"),
      "--entrypoint", "node"], ["--input-type=module", "-e", initializeCode], { network: "none", memoryMiB: 128 });
    await wait("initializer");
    await create("database", input.images.database, ["--network-alias", "db", ...mount(volumes.database, "/var/lib/postgresql/data"),
      ...mount(volumes.secrets, "/run/secrets", true), "--tmpfs", "/var/run/postgresql:rw,nosuid,nodev,noexec,size=16m,mode=1777",
      ...["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"].flatMap((cap) => ["--cap-add", cap]),
      ...env({ POSTGRES_DB: "rockdb", POSTGRES_USER: "rockdb_bootstrap", POSTGRES_PASSWORD_FILE: "/run/secrets/db-bootstrap",
        ...Object.fromEntries(["migrator", "api", "publisher", "reconciliation"].map((role) =>
          [`ROCKDB_${role.toUpperCase()}_PASSWORD_FILE`, `/run/secrets/db-${role}`])) })], [], { memoryMiB: 512 });
    await poll(async () => {
      const state = await inspect("container", names.database);
      check(state.State.Running, "fixture_database_exited");
      return await docker("database-ready", ["exec", names.database, "pg_isready", "-h", "127.0.0.1", "-U", "rockdb_bootstrap", "-d", "rockdb"]);
    });
    await create("operator", input.images.operator, [...mount(volumes.secrets, "/run/secrets", true),
      ...env({ ROCKDB_MIGRATOR_DATABASE_URL_FILE: "/run/secrets/migrator-url" })], [], { memoryMiB: 512 });
    await wait("operator");
    // Re-run the actual packaged migrate-and-verify entrypoint. The application
    // runner itself verifies every migration file against the recorded digest.
    await docker("start-operator-idempotent", ["start", names.operator]);
    await wait("operator");
    await docker("database-role-schema-assertions", ["exec", "-i", names.database, "psql", "-X", "-v", "ON_ERROR_STOP=1",
      "-U", "rockdb_bootstrap", "-d", "rockdb"], { input: databaseAssertions });
    check(await docker("database-marker", ["exec", names.database, "cat", "/var/lib/postgresql/data/.rockdb-initialized"]) === "ROCKDB_POSTGRES_INITIALIZED_V1", "fixture_database_marker");
    checks.freshProductionRolesAndMigrations = true;
    await create("provider", input.images.media, ["--network-alias", "provider", "--entrypoint", "node"],
      ["--input-type=module", "-e", providerCode], { memoryMiB: 128, cpu: "0.25" });
    const fixture = await poll(async () => {
      const result = await http("provider:3300", "/fixture", undefined, false);
      return result.status === 200 && JSON.parse(result.body);
    });
    const mediaEnvironment = { NODE_ENV: "test", ROCKDB_MEDIA_HTTP_HOST: "0.0.0.0", ROCKDB_MEDIA_HTTP_PORT: "3201",
      ROCKDB_MEDIA_DATA_ROOT: "/var/lib/rockdb/catalog-media", ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN: "http://provider:3300",
      ROCKDB_MEDIA_ROCKDEV_SOURCE_TOKEN_FILE: "/run/secrets/media-source", ROCKDB_MEDIA_COPY_TOKEN_FILE: "/run/secrets/media-copy",
      ROCKDB_MEDIA_EXPECTED_PIXEL_DECODER_SHA256: fixture.source.pixelDecoderSha256,
      ROCKDB_MEDIA_COPY_VERIFIER_ID: `rockdb-media/${input.images.media}`, ROCKDB_MEDIA_MAX_OBJECT_BYTES: "67108864",
      ROCKDB_MEDIA_MAX_PIXELS: "25000000", ROCKDB_MEDIA_MAX_CONCURRENT_COPIES: "2", ROCKDB_MEDIA_PROVIDER_TIMEOUT_MS: "20000" };
    const mediaExtras = [...mount(volumes.media, "/var/lib/rockdb/catalog-media"), ...mount(volumes.secrets, "/run/secrets", true), ...env(mediaEnvironment)];
    await create("media", input.images.media, ["--network-alias", "media", ...mediaExtras]);
    await create("api", input.images.api, ["--network-alias", "api", ...mount(volumes.secrets, "/run/secrets", true), ...env({
      NODE_ENV: "test", ROCKDB_HTTP_HOST: "0.0.0.0", ROCKDB_HTTP_PORT: "3100", ROCKDB_DATABASE_URL_FILE: "/run/secrets/api-url",
      ROCKDB_PUBLISHER_DATABASE_URL_FILE: "/run/secrets/publisher-url", ROCKDB_PLATFORM_PROVIDER_ORIGIN: "http://provider:3300",
      ROCKDB_PLATFORM_OIDC_ISSUER: "http://provider:3300/realms/topomare", ROCKDB_PLATFORM_OIDC_AUDIENCE: "topomare-api",
      ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID: "synthetic-rockdb", ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE: "/run/secrets/api-oidc",
      ROCKDB_ROCKDEV_EVIDENCE_ORIGIN: "http://provider:3300", ROCKDB_ROCKDEV_EVIDENCE_TOKEN_FILE: "/run/secrets/api-evidence",
      ROCKDB_MEDIA_ORIGIN: "http://media:3201", ROCKDB_MEDIA_COPY_TOKEN_FILE: "/run/secrets/api-copy",
    })]);
    for (const origin of ["api:3100", "media:3201"]) await poll(async () =>
      expectHttpJson(await http(origin, "/health/ready", undefined, false), 200, { status: "ready" }));
    const search = await http("api:3100", "/v1/catalog/search", undefined, false);
    expectHttpJson(search, 200, { results: [], total: 0, limit: 50, offset: 0 });
    expectHttpJson(await http("api:3100", "/v1/catalog/review/proposals", undefined, false), 401,
      { error: "permission_denied", reason: "UNAUTHENTICATED" });
    checks.apiReadyEmptySearchAndMissingCredentialDenied = true;
    const path = `/v1/catalog-media/copies/${fixture.requestId}`;
    expectHttpJson(await http("media:3201", path, fixture, false), 401, { error: "catalog_media_authentication_required" });
    const pending = await Promise.all([http("media:3201", path, fixture), http("media:3201", path, fixture)]);
    check(pending.every((result) => result.status === 503 && result.retryAfter === "1" &&
      JSON.parse(result.body).error === "catalog_copy_pending"), "fixture_pending_contract");
    check(JSON.parse((await http("provider:3300", "/state", undefined, false)).body).received === 0, "fixture_http_fetched_source");
    await docker("prepared-ledger-before-worker", ["exec", names.media, "node", "--input-type=module", "-e",
      ledgerAssertionsCode(fixture, null, mediaEnvironment.ROCKDB_MEDIA_COPY_VERIFIER_ID)]);
    checks.memoryBeforeWorker = validateMemory(await readFile("/proc/meminfo", "utf8"), true);
    await create("worker", input.images.media, [...mediaExtras, ...env({ ROCKDB_MEDIA_COPY_RUN_ONCE: "true" })],
      ["node", "dist/media-copy-once.js"], { memoryMiB: 2048, cpu: "1" });
    await poll(async () => JSON.parse((await http("provider:3300", "/state", undefined, false)).body).active);
    const health = await Promise.all([http("api:3100", "/health/ready", undefined, false), http("media:3201", "/health/live", undefined, false)]);
    expectHttpJson(health[0], 200, { status: "ready" });
    expectHttpJson(health[1], 200, { status: "ok" });
    check(JSON.parse((await http("provider:3300", "/state", undefined, false)).body).active, "fixture_health_not_sampled_during_copy");
    check((await http("provider:3300", "/release", {})).status === 200, "fixture_release_failed");
    checks.httpLiveWhileWorkerFetchPending = true;
    await wait("worker");
    const worker = JSON.parse(await docker("worker-result", ["logs", names.worker]));
    assert.deepEqual(worker, { schemaVersion: "topomare.rockdb.media-copy-result.v1", examined: 1, copied: 1, failed: 0, status: "completed" });
    const complete = await Promise.all([http("media:3201", path, fixture), http("media:3201", path, fixture)]);
    check(complete.every((result) => result.status === 200) && complete[0].body === complete[1].body, "fixture_completed_replay");
    const receipt = JSON.parse(complete[0].body);
    const retained = JSON.parse(await docker("completed-ledger-and-physical-object", ["exec", names.media, "node", "--input-type=module", "-e",
      ledgerAssertionsCode(fixture, receipt, mediaEnvironment.ROCKDB_MEDIA_COPY_VERIFIER_ID)]));
    assert.deepEqual(JSON.parse((await http("provider:3300", "/state", undefined, false)).body), { received: 1, active: false, completed: 1 });
    checks.oneQueuedCopyAndStableReplay = { requestId: fixture.requestId, receiptResponseSha256: sha256(complete[0].body), retained, worker };
  } catch (error) { failure = error; }
  finally {
    cleanup = true;
    const result = await withCleanupDeadline(async (cleanupDeadlineSignal) => {
      cleanupSignal = cleanupDeadlineSignal;
      return cleanupScopeActivated ? cleanupOwnedResources({ docker, inspect, runId, names, volumes, network })
        : { absence: {}, errors: [] };
    });
    absence = result.absence;
    failure ??= result.errors[0];
    try {
      const now = await lstat(dockerConfig, { bigint: true });
      check(now.isDirectory() && !now.isSymbolicLink() && now.dev === dockerConfigStat.dev &&
        now.ino === dockerConfigStat.ino, "fixture_docker_config_replaced");
      await rmdir(dockerConfig); // Only our original empty directory, never recursive.
      checks.privateDockerConfigRemoved = true;
    } catch (error) { failure ??= error; }
  }
  const report = { schemaVersion: "topomare.rockdb.native-fixture-result.v1", syntheticOnly: true,
    productionAcceptance: false, globalDispatcherAdmissionTested: false, externalIamPublicationTested: false,
    source: input.source, sourceBinding: "operator-built-image-labels-not-release-attestation", inputSha256,
    machineIdSha256: input.machineIdSha256, runId, images, checks, resourcesAbsent: absence, commands,
    passed: !failure, failureCode: failure ? (/^fixture_[a-z0-9:_-]+$/u.test(failure.message ?? "")
      ? failure.message : "fixture_assertion_or_interruption") : null, createdAt: new Date().toISOString() };
  await writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  if (failure) throw new Error(`RockDB synthetic fixture failed; inspect bounded command receipt: ${reportFile}`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort); process.once("SIGTERM", abort);
  const timer = setTimeout(abort, 20 * 60 * 1000);
  try {
    const args = process.argv.slice(2);
    check(args.length === 4 && args[0] === "--input" && args[2] === "--report", "usage: --input /private/input.json --report /private/new-report.json");
    await runFixture({ inputFile: args[1], reportFile: args[3], signal: controller.signal });
    process.stdout.write("RockDB synthetic native fixture passed; production gates remain separate.\n");
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
  finally { clearTimeout(timer); process.removeListener("SIGINT", abort); process.removeListener("SIGTERM", abort); }
}
