import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import test from "node:test";
import { cleanupOwnedResources, containerOptions, expectHttpJson, validateImage, validateInput, validateMemory, withCleanupDeadline } from "./host-portability-fixture.mjs";
import { initializeCode, ledgerAssertionsCode, PASSWORDS, providerCode, TOKENS } from "./host-portability-fixture-code.mjs";

function input() {
  return { schemaVersion: "topomare.rockdb.native-fixture-input.v1", machineIdSha256: "1".repeat(64),
    source: { commit: "2".repeat(40), tree: "3".repeat(40) },
    images: Object.fromEntries(["database", "operator", "api", "media"].map((role, index) =>
      [role, `sha256:${String(index + 4).repeat(64)}`])) };
}

test("only exact four immutable local image identities and snapshot provenance are accepted", () => {
  assert.deepEqual(validateInput(input()), input());
  for (const change of [
    (value) => { value.images.media = "rockdb-media:latest"; },
    (value) => { value.images.api = value.images.media; },
    (value) => { value.images.unrelated = `sha256:${"8".repeat(64)}`; },
    (value) => { value.source.tree = "main"; },
    (value) => { value.dockerOptions = ["--privileged"]; },
    (value) => { value.machineIdSha256 = "not-a-machine"; },
  ]) { const value = input(); change(value); assert.throws(() => validateInput(value), /fixture_/u); }
});

test("runtime image labels, architecture, UID and anonymous volume declarations fail closed", () => {
  const value = input();
  const media = { Id: value.images.media, Os: "linux", Architecture: "amd64",
    Config: { User: "62011:62011", Entrypoint: ["docker-entrypoint.sh"], Cmd: ["node", "dist/main.js"],
      WorkingDir: "/app/services/media-gateway", Labels: { "org.opencontainers.image.revision": value.source.commit,
      "de.topomare.fixture.source-tree": value.source.tree } } };
  validateImage("media", media, value);
  for (const change of [
    (image) => { image.Architecture = "arm64"; },
    (image) => { image.Config.User = "0"; },
    (image) => { image.Config.Labels["de.topomare.fixture.source-tree"] = "9".repeat(40); },
    (image) => { image.Config.Volumes = { "/untracked-state": {} }; },
    (image) => { image.Id = `sha256:${"9".repeat(64)}`; },
    (image) => { image.Config.Cmd = ["true"]; },
    (image) => { image.Config.Entrypoint = ["/unexpected-wrapper"]; },
    (image) => { image.Config.Entrypoint = ["/usr/local/bin/rockdb-secret-env"]; },
    (image) => { image.Config.WorkingDir = "/unexpected-directory"; },
  ]) { const image = structuredClone(media); change(image); assert.throws(() => validateImage("media", image, value), /fixture_/u); }
  const database = { ...media, Id: value.images.database,
    Config: { ...media.Config, User: "999:999", Entrypoint: ["rockdb-database-entrypoint"], Cmd: ["postgres"],
      Volumes: { "/var/lib/postgresql/data": {} } } };
  validateImage("database", database, value);
  for (const user of ["", "0:0", "70:70", "999:0", "postgres"]) {
    assert.throws(() => validateImage("database", { ...database, Config: { ...database.Config, User: user } }, value), /fixture_image_user/u);
  }
  for (const [role, user, command, directory] of [
    ["api", "62006:62006", ["node", "dist/main.js"], "/app/services/api"],
    ["operator", "62012:62012", ["node", "/app/operator/migrate-and-verify.mjs"], "/app"],
  ]) {
    validateImage(role, { ...media, Id: value.images[role], Config: { ...media.Config,
      User: user, Entrypoint: ["/usr/local/bin/rockdb-secret-env"], Cmd: command, WorkingDir: directory } }, value);
  }
});

test("synthetic volume initializer prepares exact database and media ownership before non-root startup",
  { skip: process.getuid?.() !== 0 }, async () => {
    const root = await mkdtemp("/run/rockdb-volume-fixture-");
    try {
      for (const name of ["secrets", "media", "database"]) await mkdir(`${root}/${name}`);
      const code = initializeCode.replaceAll("/fixture-secrets", `${root}/secrets`)
        .replaceAll("/fixture-media", `${root}/media`).replaceAll("/fixture-database", `${root}/database`);
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 10000 });
      assert.equal(result.status, 0, result.stderr);
      for (const [name, uid] of [["database", 999], ["media", 62011]]) {
        const metadata = await stat(`${root}/${name}`);
        assert.equal(metadata.uid, uid); assert.equal(metadata.gid, uid); assert.equal(metadata.mode & 0o777, 0o700);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

test("media fixture matches its Dockerfile's inherited Node entrypoint, not the API secret wrapper", async () => {
  const mediaDockerfile = await readFile(new URL("../../ops/images/Dockerfile.media", import.meta.url), "utf8");
  assert.doesNotMatch(mediaDockerfile, /^ENTRYPOINT\b/mu);
  assert.doesNotMatch(mediaDockerfile, /secret-env-entrypoint/u);
  assert.match(mediaDockerfile, /^USER 62011:62011$/mu);
  assert.match(mediaDockerfile, /^CMD \["node", "dist\/main\.js"\]$/mu);
});

test("container options are bounded, immutable-labeled, no-swap and contain no host authority", () => {
  const runId = "a".repeat(24), network = `rockdb-native-${runId}-network`;
  const args = containerOptions({ name: `rockdb-native-${runId}-worker`, runId, network, memoryMiB: 2048, cpu: "1" });
  for (const expected of ["--read-only", "ALL", "no-new-privileges=true", "2048m", "128", `${"de.topomare.rockdb.native-fixture"}=${runId}`]) assert.ok(args.includes(expected));
  for (const forbidden of ["--privileged", "--publish", "--pid", "--device", "--volume", "host"]) assert.ok(!args.includes(forbidden));
  for (const changes of [{ name: "live-rockdb" }, { name: `rockdb-native-${"b".repeat(24)}-worker` },
    { network: "host" }, { memoryMiB: 16384 }, { cpu: "4" }]) {
    assert.throws(() => containerOptions({ name: `rockdb-native-${runId}-worker`, runId, network, memoryMiB: 2048, ...changes }), /fixture_/u);
  }
});

test("4 GiB guest and worker headroom violations are refused without Docker", () => {
  assert.throws(() => validateMemory("MemTotal: 4194304 kB\nMemAvailable: 4000000 kB\n"), /memory_reserve/u);
  assert.throws(() => validateMemory("MemTotal: 6291456 kB\nMemAvailable: 3500000 kB\n", true), /memory_reserve/u);
  assert.equal(validateMemory("MemTotal: 6291456 kB\nMemAvailable: 5000000 kB\n").requiredHostReserveMiB, 1536);
  assert.equal(validateMemory("MemTotal: 6291456 kB\nMemAvailable: 3670016 kB\n", true).availableKiB, 3670016);
  assert.throws(() => validateMemory("not procfs"), /memory_reserve/u);
});

test("HTTP 200 alone or a wrong/partial response body cannot satisfy API readiness", () => {
  assert.equal(expectHttpJson({ status: 200, body: '{"status":"ready"}' }, 200, { status: "ready" }), true);
  assert.throws(() => expectHttpJson({ status: 503, body: '{"status":"ready"}' }, 200, { status: "ready" }), /fixture_http_status/u);
  assert.throws(() => expectHttpJson({ status: 200, body: '{}' }, 200, { status: "ready" }));
  assert.throws(() => expectHttpJson({ status: 200, body: '{"status":"not_ready"}' }, 200, { status: "ready" }));
  assert.throws(() => expectHttpJson({ status: 200, body: '{"total":0}' }, 200, { results: [], total: 0, limit: 50, offset: 0 }));
});

test("fixed provider and initializer scripts parse with the actual Node executable", () => {
  for (const code of [initializeCode, providerCode, ledgerAssertionsCode({}, null, "synthetic"), ledgerAssertionsCode({}, {}, "synthetic")]) {
    const result = spawnSync(process.execPath, ["--check", "--input-type=module"], { input: code, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  }
  const synthetic = [...Object.values(TOKENS), ...Object.values(PASSWORDS)];
  assert.equal(new Set(synthetic).size, synthetic.length);
  assert.ok(synthetic.every((value) => /^[A-Za-z0-9_-]{32,}$/u.test(value)));
  assert.match(initializeCode, /mode: 0o600, flag: 'wx'/u);
  assert.match(providerCode, /RockdevCatalogSourceReceiptV1Schema\.parse/u);
  assert.match(providerCode, /fixture_release_timeout/u);
  assert.match(ledgerAssertionsCode({}, {}, "synthetic"), /CatalogMediaCopyReceiptV1Schema\.parse/u);
  assert.match(ledgerAssertionsCode({}, {}, "synthetic"), /hash\(object.bytes\)/u);
});

function cleanupFixture() {
  const runId = "a".repeat(24), prefix = `rockdb-native-${runId}`;
  const names = { api: `${prefix}-api`, media: `${prefix}-media` };
  const volumes = { media: `${prefix}-media` }, network = `${prefix}-network`;
  const resources = new Map([
    ["1".repeat(64), { kind: "container", Id: "1".repeat(64), Name: `/${names.api}`, Config: { Labels: { "de.topomare.rockdb.native-fixture": runId } } }],
    ["2".repeat(64), { kind: "container", Id: "2".repeat(64), Name: `/${names.media}`, Config: { Labels: { "de.topomare.rockdb.native-fixture": runId } } }],
    [volumes.media, { kind: "volume", Name: volumes.media, Labels: { "de.topomare.rockdb.native-fixture": runId } }],
    ["3".repeat(64), { kind: "network", Id: "3".repeat(64), Name: network, Labels: { "de.topomare.rockdb.native-fixture": runId } }],
  ]);
  const removed = [];
  return { runId, names, volumes, network, resources, removed,
    inspect: async (_kind, id) => resources.get(id),
    docker: async (_step, args) => {
      if (args[1] === "ls") return [...resources].filter(([, resource]) => resource.kind === args[0]).map(([id]) => id).join("\n");
      assert.equal(args[1], "rm");
      const id = args.at(-1);
      assert.ok(resources.has(id));
      removed.push(id); resources.delete(id);
      return "";
    },
  };
}

test("cleanup removes only exact inspected IDs and proves all three resource kinds absent", async () => {
  const fixture = cleanupFixture();
  const result = await cleanupOwnedResources(fixture);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.absence, { container: true, volume: true, network: true });
  assert.equal(fixture.removed.length, 4);
});

test("foreign matching-label resource is preserved without skipping later owned cleanup", async () => {
  const fixture = cleanupFixture();
  fixture.resources.get("1".repeat(64)).Name = "/foreign-application";
  const result = await cleanupOwnedResources(fixture);
  assert.ok(result.errors.some((error) => error.message === "fixture_foreign_cleanup_target"));
  assert.ok(fixture.resources.has("1".repeat(64)));
  assert.ok(!fixture.resources.has("2".repeat(64)));
  assert.deepEqual(result.absence, { volume: true, network: true });
});

test("changed inspect identity or failed removal never authorizes a substitute resource", async () => {
  const fixture = cleanupFixture();
  fixture.resources.get("1".repeat(64)).Id = "9".repeat(64);
  const realDocker = fixture.docker;
  fixture.docker = async (step, args) => {
    if (args[1] === "rm" && args.at(-1) === "2".repeat(64)) throw new Error("synthetic_busy");
    return realDocker(step, args);
  };
  const result = await cleanupOwnedResources(fixture);
  assert.ok(result.errors.length >= 3);
  assert.ok(fixture.resources.has("1".repeat(64)) && fixture.resources.has("2".repeat(64)));
  assert.deepEqual(result.absence, { volume: true, network: true });
});

test("failed container listing still attempts independent volume and network cleanup", async () => {
  const fixture = cleanupFixture(), realDocker = fixture.docker;
  fixture.docker = async (step, args) => {
    if (step === "cleanup-list-container") throw new Error("synthetic_list_failure");
    return realDocker(step, args);
  };
  const result = await cleanupOwnedResources(fixture);
  assert.equal(result.errors[0].message, "synthetic_list_failure");
  assert.deepEqual(result.absence, { volume: true, network: true });
});

test("cleanup has an independent finite deadline, not the cancelled work signal", async () => {
  const work = new AbortController(); work.abort();
  const result = await withCleanupDeadline(async (signal) => {
    assert.equal(work.signal.aborted, true);
    assert.equal(signal.aborted, false);
    await new Promise((resume) => signal.addEventListener("abort", resume, { once: true }));
    return signal.aborted;
  }, 10);
  assert.equal(result, true);
});

test("runner preserves explicit untested acceptance gates and never pulls, prunes or mounts host state", async () => {
  const source = await readFile(new URL("./host-portability-fixture.mjs", import.meta.url), "utf8");
  assert.match(source, /productionAcceptance: false, globalDispatcherAdmissionTested: false, externalIamPublicationTested: false/u);
  assert.match(source, /operator-built-image-labels-not-release-attestation/u);
  assert.match(source, /resourcesAbsent: absence/u);
  assert.match(source, /O_NOFOLLOW \| constants\.O_NONBLOCK/u);
  assert.match(source, /"--config", dockerConfig/u);
  assert.match(source, /cleanupScopeActivated \? cleanupOwnedResources/u);
  assert.match(source, /created\.Driver === "local"/u);
  assert.match(source, /redirect:'error'/u);
  assert.match(source, /"network", "create", "--internal"/u);
  assert.doesNotMatch(source, /type=bind|"prune"|"pull"|"--privileged"|docker image rm/u);
});
