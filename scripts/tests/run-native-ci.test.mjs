import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BASES, buildArguments, checkBuilder, main, timeoutFor, validateFixture } from "./run-native-ci.mjs";
import { validateMemory } from "./host-portability-fixture.mjs";

const source = { commit: "a".repeat(40), tree: "b".repeat(40) };
const localBuilder = "Name: default\nDriver: docker\nNodes:\nName: default\nEndpoint: default\nStatus: running\n";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

test("four normal Dockerfiles build sequentially to immutable IDs, never push", () => {
  for (const role of ["database", "operator", "api", "media"]) {
    const args = buildArguments(role, "/private/evidence", source);
    assert.deepEqual(args.slice(0, 8), ["buildx", "--builder", "default", "build", "--platform", "linux/amd64", "--load", "--progress=plain"]);
    assert.ok(args.includes(`ops/images/Dockerfile.${role}`));
    assert.ok(args.includes(`org.opencontainers.image.revision=${source.commit}`));
    assert.ok(args.includes(`de.topomare.fixture.source-tree=${source.tree}`));
    assert.equal(args.filter(value => value.startsWith("ROCKDB_")).length, role === "database" ? 1 : 2);
    assert.ok(!args.includes("--push") && !args.includes("--tag"));
  }
  assert.throws(() => buildArguments("web", "/private", source), /ci_build_identity/u);
  assert.throws(() => buildArguments("media", "/private", { ...source, tree: "main" }), /ci_build_identity/u);
});

test("the two retained public fixture bases are digest and local-ID pinned", () => {
  assert.equal(Object.keys(BASES).length, 2);
  for (const base of Object.values(BASES)) {
    assert.match(base.reference, /@sha256:[a-f0-9]{64}$/u);
    assert.match(base.id, /^sha256:[a-f0-9]{64}$/u);
  }
  assert.equal(BASES.node.id, "sha256:6e6261159fd399ebe5a3d556b7d89da9c85c873f3f270918aad6c8107da8b411");
  assert.equal(BASES.postgis.id, "sha256:80f4c7a5e91618546dce5b4fe60cf03b14c0f9efa7e40157278d122772ced8d2");
  assert.equal(BASES.postgis.reference, "docker.io/library/postgres@sha256:f1c3376c26f2609ab9f29f71f824103fe2fcd8ee0346485cb6122a4f93df6f94");
});

test("foreign builders, remote endpoints and additional nodes fail closed", () => {
  assert.doesNotThrow(() => checkBuilder(localBuilder));
  for (const text of [localBuilder.replace("Driver: docker", "Driver: docker-container"),
    localBuilder.replace("Endpoint: default", "Endpoint: tcp://remote:2375"),
    localBuilder + "Name: other\n", localBuilder.replace("Status: running", "Status: inactive")]) {
    assert.throws(() => checkBuilder(text), /ci_builder_not_local_default/u);
  }
});

test("per-command limits cannot exceed aggregate deadline or accept expiration", () => {
  assert.equal(timeoutFor(600000, 1000000, 0), 600000);
  assert.equal(timeoutFor(600000, 2000, 1500), 500);
  for (const args of [[1, 0, 0], [0, 1000, 0], [1, NaN, 0], [1, 1000, Infinity]]) {
    assert.throws(() => timeoutFor(...args), /ci_deadline/u);
  }
});

test("existing RAM reserve and worker headroom remain mandatory", () => {
  assert.throws(() => validateMemory("MemTotal: 4194304 kB\nMemAvailable: 4000000 kB\n"));
  assert.throws(() => validateMemory("MemTotal: 8388608 kB\nMemAvailable: 3500000 kB\n", true));
  assert.equal(validateMemory("MemTotal: 8388608 kB\nMemAvailable: 5000000 kB\n").requiredHostReserveMiB, 1536);
});

function goodProof() {
  const input = { schemaVersion: "topomare.rockdb.native-fixture-input.v1", machineIdSha256: "c".repeat(64), source,
    images: Object.fromEntries(["database", "operator", "api", "media"].map((role, index) => [role, `sha256:${String(index).repeat(64)}`])) };
  const report = { schemaVersion: "topomare.rockdb.native-fixture-result.v1", passed: true, failureCode: null,
    syntheticOnly: true, productionAcceptance: false, globalDispatcherAdmissionTested: false,
    externalIamPublicationTested: false, source, machineIdSha256: input.machineIdSha256,
    inputSha256: digest(Buffer.from(JSON.stringify(input) + "\n")),
    images: Object.fromEntries(Object.entries(input.images).map(([role, id]) => [role, { id }])),
    resourcesAbsent: { container: true, network: true, volume: true }, checks: { privateDockerConfigRemoved: true } };
  return { input, report };
}

test("only bound native PASS with complete cleanup is accepted", () => {
  const good = goodProof(); assert.doesNotThrow(() => validateFixture(good.report, good.input));
  for (const change of [r => { r.passed = false; }, r => { r.resourcesAbsent.volume = false; },
    r => { delete r.resourcesAbsent.network; }, r => { r.inputSha256 = "d".repeat(64); },
    r => { r.images.media.id = "mutable:tag"; }, r => { r.productionAcceptance = true; },
    r => { r.globalDispatcherAdmissionTested = true; }, r => { r.checks.privateDockerConfigRemoved = false; }]) {
    const { input, report } = goodProof(); change(report);
    assert.throws(() => validateFixture(report, input), /ci_fixture_not_passed/u);
  }
});

test("normal invocation outside the hosted CI admission cannot run commands", () => {
  assert.throws(() => main([]), /ci_arguments/u);
  const saved = process.env.RUNNER_ENVIRONMENT;
  try {
    delete process.env.RUNNER_ENVIRONMENT;
    assert.throws(() => main(["--output", process.cwd()]), /ci_disposable_hosted_vm_only/u);
  } finally {
    if (saved === undefined) delete process.env.RUNNER_ENVIRONMENT;
    else process.env.RUNNER_ENVIRONMENT = saved;
  }
});

test("integration calls both unchanged fixtures with finite bounds and no pruning", async () => {
  const text = await readFile(new URL("./run-native-ci.mjs", import.meta.url), "utf8");
  assert.match(text, /"scripts\/tests\/host-portability-fixture\.mjs"/u);
  assert.match(text, /"scripts\/tests\/backup-restore-container-test\.sh"/u);
  assert.match(text, /29 \* 60000/u);
  assert.match(text, /15 \* 60000/u);
  assert.match(text, /25 \* 60000/u);
  assert.match(text, /dockerFreeBytesAfterBuild >= 8 \* 1024 \*\* 3/u);
  assert.match(text, /receipt\.memoryAfterBuild = validateMemory/u);
  assert.match(text, /GIT_OPTIONAL_LOCKS: "0"/u);
  assert.doesNotMatch(text, /["'](?:prune|--privileged|--memory-gib|--skip)["']/u);
});
