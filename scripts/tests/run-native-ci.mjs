#!/usr/bin/env node
// RockDB-only build/test entrypoint for one fresh GitHub-hosted Ubuntu VM.
// No VM owner, publication, production launcher, global prune or reduced fixture.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateMemory } from "./host-portability-fixture.mjs";

export const BASES = Object.freeze({
  node: { reference: "docker.io/library/node@sha256:4d676821dff059fd00d277ee4261ef34ea712317fed0737c03941481b5760c96",
    id: "sha256:6e6261159fd399ebe5a3d556b7d89da9c85c873f3f270918aad6c8107da8b411" },
  postgis: { reference: "docker.io/library/postgres@sha256:f1c3376c26f2609ab9f29f71f824103fe2fcd8ee0346485cb6122a4f93df6f94",
    id: "sha256:80f4c7a5e91618546dce5b4fe60cf03b14c0f9efa7e40157278d122772ced8d2" },
});
const ROLES = ["database", "operator", "api", "media"];
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const need = (value, code) => { if (!value) throw new Error(code); };

export function buildArguments(role, output, source) {
  need(ROLES.includes(role) && /^[a-f0-9]{40}$/u.test(source.commit) &&
    /^[a-f0-9]{40}$/u.test(source.tree), "ci_build_identity");
  const base = role === "database" ? ["--build-arg", `ROCKDB_POSTGIS_IMAGE=${BASES.postgis.reference}`]
    : ["--build-arg", `ROCKDB_NODE_BUILD_IMAGE=${BASES.node.reference}`,
      "--build-arg", `ROCKDB_NODE_RUNTIME_IMAGE=${BASES.node.reference}`];
  return ["buildx", "--builder", "default", "build", "--platform", "linux/amd64", "--load",
    "--progress=plain", "--provenance=false", "--sbom=false", "--file", `ops/images/Dockerfile.${role}`,
    ...base, "--label", `org.opencontainers.image.revision=${source.commit}`,
    "--label", `de.topomare.fixture.source-tree=${source.tree}`, "--iidfile", join(output, `${role}.iid`), "."];
}

export function checkBuilder(text) {
  const values = key => [...text.matchAll(new RegExp(`^${key}:\\s*(.*?)\\s*$`, "gm"))].map(row => row[1]);
  need(JSON.stringify(values("Driver")) === '["docker"]' &&
    JSON.stringify(values("Name")) === '["default","default"]' &&
    values("Endpoint").length === 1 && ["default", "unix:///var/run/docker.sock"].includes(values("Endpoint")[0]) &&
    JSON.stringify(values("Status")) === '["running"]', "ci_builder_not_local_default");
}

export function timeoutFor(requested, deadline, now = performance.now()) {
  need(Number.isSafeInteger(requested) && requested > 0 && Number.isFinite(deadline) &&
    Number.isFinite(now) && deadline > now, "ci_deadline");
  return Math.max(1, Math.min(requested, Math.floor(deadline - now)));
}

export function validateFixture(report, input) {
  need(report?.schemaVersion === "topomare.rockdb.native-fixture-result.v1" && report.passed === true &&
    report.failureCode === null && report.syntheticOnly === true && report.productionAcceptance === false &&
    report.globalDispatcherAdmissionTested === false && report.externalIamPublicationTested === false &&
    JSON.stringify(report.source) === JSON.stringify(input.source) && report.machineIdSha256 === input.machineIdSha256 &&
    report.inputSha256 === sha(Buffer.from(JSON.stringify(input) + "\n")) &&
    ROLES.every(role => report.images?.[role]?.id === input.images[role]) &&
    JSON.stringify(Object.keys(report.resourcesAbsent ?? {}).sort()) === '["container","network","volume"]' &&
    Object.values(report.resourcesAbsent).every(value => value === true) &&
    report.checks?.privateDockerConfigRemoved === true, "ci_fixture_not_passed");
}

export function main(args) {
  need(args.length === 2 && args[0] === "--output" && isAbsolute(args[1]) && args[1] === resolve(args[1]), "ci_arguments");
  need(process.platform === "linux" && process.arch === "x64" && process.getuid?.() === 0 &&
    process.getgid?.() === 0 && Number(process.versions.node.split(".")[0]) >= 22 &&
    process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted", "ci_disposable_hosted_vm_only");
  const output = args[1], root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  need(output !== root && !output.startsWith(root + "/") && realpathSync(dirname(output)) === dirname(output), "ci_output_location");
  process.umask(0o077);
  mkdirSync(output, { mode: 0o700 }); // New-only: preserve failed evidence; no reuse.
  const environment = { PATH: `${dirname(process.execPath)}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`,
    HOME: output, TMPDIR: output, LANG: "C.UTF-8", LC_ALL: "C.UTF-8", GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0",
    DOCKER_CONFIG: join(output, "docker-config"), DOCKER_HOST: "unix:///var/run/docker.sock",
    ROCKDB_TEST_POSTGIS_IMAGE: BASES.postgis.reference };
  mkdirSync(environment.DOCKER_CONFIG, { mode: 0o700 });
  const started = performance.now(), deadline = started + 80 * 60000;
  const receipt = { schemaVersion: "topomare.rockdb.native-ci.v1", passed: false, syntheticOnly: true,
    productionAcceptance: false, globalDispatcherAdmissionTested: false, images: {}, bases: BASES, commands: [] };
  let phase = "preflight", indexSha, source;
  const write = (name, bytes) => writeFileSync(join(output, name), bytes, { flag: "wx", mode: 0o600 });
  const run = (command, argv, maximum = 30000, until = deadline) => {
    const result = spawnSync(command, argv, { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutFor(maximum, until), killSignal: "SIGKILL", maxBuffer: 8 * 1024 ** 2 });
    const sequence = String(receipt.commands.length + 1).padStart(3, "0");
    for (const stream of ["stdout", "stderr"]) write(`${sequence}.${stream}`, result[stream] ?? Buffer.alloc(0));
    receipt.commands.push({ sequence, phase, command, argv, exitStatus: result.status, signal: result.signal,
      processError: Boolean(result.error), stdoutSha256: sha(result.stdout ?? Buffer.alloc(0)),
      stderrSha256: sha(result.stderr ?? Buffer.alloc(0)) });
    need(!result.error && result.status === 0 && result.signal === null, "ci_command_failed");
    return (result.stdout ?? Buffer.alloc(0)).toString("utf8").trim();
  };
  const docker = (argv, ...bounds) => run("/usr/bin/docker", ["--config", environment.DOCKER_CONFIG,
    "--host", environment.DOCKER_HOST, ...argv], ...bounds);
  const git = argv => run("/usr/bin/git", ["-c", `safe.directory=${root}`, ...argv]);
  const sourceNow = () => {
    need(git(["status", "--porcelain=v1", "--untracked-files=all"]) === "", "ci_source_not_clean_committed");
    return { commit: git(["rev-parse", "HEAD^{commit}"]), tree: git(["rev-parse", "HEAD^{tree}"]) };
  };
  const inventory = () => Object.fromEntries([
    ["container", ["ps", "--all", "--quiet", "--no-trunc"]],
    ["volume", ["volume", "ls", "--quiet"]], ["network", ["network", "ls", "--quiet", "--no-trunc"]],
  ].map(([kind, argv]) => [kind, docker(argv).split(/\s+/u).filter(Boolean).sort()]));
  const checkSource = () => {
    need(JSON.stringify(sourceNow()) === JSON.stringify(source) &&
      sha(readFileSync(git(["rev-parse", "--path-format=absolute", "--git-path", "index"]))) === indexSha, "ci_source_or_index_changed");
  };
  try {
    run("/usr/bin/systemd-detect-virt", ["--vm"]);
    receipt.memoryBefore = validateMemory(readFileSync("/proc/meminfo", "utf8"));
    source = sourceNow(); receipt.source = source;
    indexSha = sha(readFileSync(git(["rev-parse", "--path-format=absolute", "--git-path", "index"])));
    receipt.before = inventory();
    need(receipt.before.container.length === 0 && receipt.before.volume.length === 0, "ci_existing_application_resources");
    docker(["buildx", "version"]); checkBuilder(docker(["buildx", "inspect", "default"]));
    need(JSON.parse(docker(["context", "inspect", "default", "--format", "{{json .Endpoints.docker.Host}}"])) ===
      environment.DOCKER_HOST, "ci_foreign_docker_context");
    phase = "dependencies";
    run("npm", ["ci", "--no-audit", "--no-fund"], 5 * 60000);
    phase = "four-image-build";
    const buildDeadline = Math.min(deadline, performance.now() + 25 * 60000);
    for (const base of Object.values(BASES)) {
      docker(["pull", "--platform", "linux/amd64", base.reference], 10 * 60000, buildDeadline);
      const image = JSON.parse(docker(["image", "inspect", base.reference], 30000, buildDeadline));
      need(image.length === 1 && image[0].Id === base.id && image[0].Os === "linux" && image[0].Architecture === "amd64", "ci_base_identity");
    }
    for (const role of ROLES) {
      docker(buildArguments(role, output, source), 10 * 60000, buildDeadline);
      const file = join(output, `${role}.iid`), info = lstatSync(file), id = readFileSync(file, "utf8").trim();
      need(info.isFile() && !info.isSymbolicLink() && info.nlink === 1 && /^sha256:[a-f0-9]{64}$/u.test(id), "ci_image_id");
      receipt.images[role] = id;
    }
    checkSource(); checkBuilder(docker(["buildx", "inspect", "default"]));
    need(JSON.stringify(inventory()) === JSON.stringify(receipt.before), "ci_build_resources_remaining");
    receipt.memoryAfterBuild = validateMemory(readFileSync("/proc/meminfo", "utf8"));
    const dockerRoot = docker(["info", "--format", "{{.DockerRootDir}}"]);
    need(isAbsolute(dockerRoot) && realpathSync(dockerRoot) === dockerRoot, "ci_docker_root");
    const storage = statfsSync(dockerRoot); receipt.dockerFreeBytesAfterBuild = storage.bavail * storage.bsize;
    need(receipt.dockerFreeBytesAfterBuild >= 8 * 1024 ** 3, "ci_storage_after_build");
    need(deadline - performance.now() >= 45 * 60000, "ci_fixture_restore_time_reserve");
    const input = { schemaVersion: "topomare.rockdb.native-fixture-input.v1",
      machineIdSha256: sha(readFileSync("/etc/machine-id")), source, images: receipt.images };
    write("input.json", JSON.stringify(input) + "\n");
    phase = "native-four-image-fixture";
    run(process.execPath, ["scripts/tests/host-portability-fixture.mjs", "--input", join(output, "input.json"),
      "--report", join(output, "fixture-report.json")], 29 * 60000);
    validateFixture(JSON.parse(readFileSync(join(output, "fixture-report.json"), "utf8")), input);
    receipt.fixturePassed = true;
    phase = "unchanged-backup-restore";
    run("/usr/bin/bash", ["scripts/tests/backup-restore-container-test.sh"], 15 * 60000);
    receipt.backupRestorePassed = true;
    phase = "preservation";
    checkSource(); receipt.sourceAndIndexUnchanged = true;
    receipt.after = inventory();
    need(JSON.stringify(receipt.after) === JSON.stringify(receipt.before), "ci_resources_not_restored");
    receipt.passed = true;
  } catch (error) {
    receipt.failurePhase = phase;
    receipt.failureCode = /^(ci|fixture)_[a-z0-9_]+$/u.test(error.message ?? "") ? error.message : "ci_unclassified_failure";
    // Fixture/trap cleanup is unchanged. A killed CLI or failed Docker cleanup
    // is FAIL; never prune/adopt. GitHub retires this job's entire VM afterward.
  } finally {
    receipt.elapsedMilliseconds = Math.floor(performance.now() - started);
    write("ci-report.json", JSON.stringify(receipt, null, 2) + "\n");
  }
  need(receipt.passed, "ci_failed_read_retained_report");
  return receipt;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); process.stdout.write("RockDB native images and synthetic restore passed.\n"); }
  catch { process.stderr.write("RockDB native CI failed; retain its bounded evidence.\n"); process.exitCode = 1; }
}
