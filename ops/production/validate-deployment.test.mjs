import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  parseEnvironment,
  renderCompose,
  validateImageReference,
  validateReleaseEnvironment,
  validateRenderedCompose,
  validateMediaCopyBoundary,
  validateVideoWorkerBoundary,
} from "./validate-deployment.mjs";

const environmentPath = new URL("./.env.example", import.meta.url);
const systemdUnitPath = new URL("./systemd/topomare-rockdb.service", import.meta.url);
const environment = parseEnvironment(await readFile(environmentPath, "utf8"));

test("systemd lifecycle requires the portable storage guard", async () => {
  const unit = await readFile(systemdUnitPath, "utf8");
  assert.match(unit, /Requires=docker\.service topomare-storage-guard\.service/u);
  assert.match(unit, /ConditionPathIsMountPoint=\/srv\/topomare-data/u);
  assert.match(unit, /BindsTo=srv-topomare\\x2ddata\.mount/u);
  assert.doesNotMatch(unit, /topomare-storage\.target/u);
});

test("queued copies require the one-shot shared lock and isolate the 2 GiB budget", () => {
  const services = {
    media: { mem_limit: 268435456, cpus: 0.5 },
    "media-copy": {
      profiles: ["heavy"], restart: "no", mem_limit: 2147483648,
      environment: { ROCKDB_MEDIA_COPY_RUN_ONCE: "true" },
      command: ["/usr/bin/flock", "--shared", "--nonblock", "--no-fork",
        "/var/lib/rockdb/catalog-media/.media-reconciliation.lock", "node", "dist/media-copy-once.js"],
    },
  };
  assert.doesNotThrow(() => validateMediaCopyBoundary(services));
  const bypass = structuredClone(services);
  bypass["media-copy"].command = ["node", "dist/media-copy-once.js"];
  assert.throws(() => validateMediaCopyBoundary(bypass), /media_copy_one_shot_invalid/u);
  const oversized = structuredClone(services);
  oversized.media.mem_limit = 2147483648;
  assert.throws(() => validateMediaCopyBoundary(oversized), /media_copy_resource_boundary_invalid/u);
});

test("video worker parses untrusted files without network, secrets or unbounded resources", () => {
  const image = "registry.invalid/rockdb-media@sha256:" + "a".repeat(64);
  const services = {
    media: { image },
    "video-worker": { image, network_mode: "none", command: ["node", "dist/video-worker.js"], mem_limit: 1073741824, cpus: 2, pids_limit: 64,
      volumes: [{ type: "volume", source: "catalog_media", target: "/var/lib/rockdb/catalog-media" }] },
  };
  assert.doesNotThrow(() => validateVideoWorkerBoundary(services));
  const networked = structuredClone(services);
  delete networked["video-worker"].network_mode; networked["video-worker"].networks = { app: {} };
  assert.throws(() => validateVideoWorkerBoundary(networked), /video_worker_network_invalid/u);
  const secret = structuredClone(services);
  secret["video-worker"].secrets = [{ source: "media_copy_token" }];
  assert.throws(() => validateVideoWorkerBoundary(secret), /video_worker_secrets_forbidden/u);
  const greedy = structuredClone(services);
  greedy["video-worker"].mem_limit = 4294967296;
  assert.throws(() => validateVideoWorkerBoundary(greedy), /video_worker_limits_invalid/u);
});

test("documentation configuration renders and validates only in explicit example mode", () => {
  const model = renderCompose(environmentPath.pathname);
  assert.doesNotThrow(() => validateRenderedCompose(model, environment, { allowExample: true }));
  const missingCopyToken = structuredClone(model);
  delete missingCopyToken.services.media.environment.ROCKDB_SOURCE_COPY_TOKEN_FILE;
  assert.throws(() => validateRenderedCompose(missingCopyToken, environment, { allowExample: true }),
    /source_copy_media_secret_missing/u);
  assert.throws(() => validateReleaseEnvironment(environment), /image_documentation_only/u);
});

test("image references must use a digest and never a tag", () => {
  const digest = "12".repeat(32);
  assert.equal(validateImageReference(`ghcr.io/batestinha/rockdb-api@sha256:${digest}`, "api"),
    `ghcr.io/batestinha/rockdb-api@sha256:${digest}`);
  assert.throws(() => validateImageReference("ghcr.io/batestinha/rockdb-api:latest", "api"),
    /image_not_digest_pinned/u);
});

test("commissioned and retained local registry images pass the complete deployment contract", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "rockdb-local-deployment-"));
  try {
    for (const host of ["127.0.0.1", "169.254.74.1"]) {
      const selected = new Map(environment);
      for (const role of ["database", "api", "media", "web", "operator"]) {
        const key = `ROCKDB_${role.toUpperCase()}_IMAGE`;
        const image = `${host}:5055/topomare/rockdb-${role}@sha256:${"12".repeat(32)}`;
        assert.equal(validateImageReference(image, key), image);
        selected.set(key, image);
      }
      const selectedPath = join(temporary, `${host}.env`);
      await writeFile(selectedPath, [...selected].map(([key, value]) => `${key}=${value}`).join("\n") + "\n");
      const model = renderCompose(selectedPath);
      assert.doesNotThrow(() => validateRenderedCompose(model, selected, { allowExample: true }));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("local registry allowance rejects foreign endpoints, namespaces, roles and tags", () => {
  for (const repository of [
    "169.254.74.1:5056/topomare/rockdb-api",
    "127.0.0.1:5056/topomare/rockdb-api",
    "169.254.74.2:5055/topomare/rockdb-api",
    "localhost:5055/topomare/rockdb-api",
    "169.254.74.1:5055/other/rockdb-api",
    "169.254.74.1:5055/topomare/rockingest-api",
    "169.254.74.1:5055/topomare/rockdb-ingestion",
    "169.254.74.1:5055/topomare/rockdb-api/../operator",
    "169.254.74.1:5055/topomare/rockdb-api:latest",
    "ghcr.io/batestinha/rockdb-api:latest",
  ]) {
    assert.throws(() => validateImageReference(`${repository}@sha256:${"12".repeat(32)}`, "api"),
      /image_not_digest_pinned/u);
  }
  for (const image of [
    "169.254.74.1:5055/topomare/rockdb-api:latest",
    `169.254.74.1:5055/topomare/rockdb-api@sha256:${"ab".repeat(31)}`,
    `169.254.74.1:5055/topomare/rockdb-api@sha256:${"AB".repeat(32)}`,
  ]) {
    assert.throws(() => validateImageReference(image, "api"), /image_not_digest_pinned/u);
  }
});

test("OIDC audience is the rendered fixed value, not a mandatory duplicate host setting", () => {
  const model = renderCompose(environmentPath.pathname);
  const noDuplicate = new Map(environment);
  noDuplicate.delete("ROCKDB_PLATFORM_OIDC_AUDIENCE");
  assert.doesNotThrow(() => validateRenderedCompose(model, noDuplicate, { allowExample:true }));
  const wrongOverride = new Map(noDuplicate);
  wrongOverride.set("ROCKDB_PLATFORM_OIDC_AUDIENCE", "not-the-platform");
  assert.throws(() => validateReleaseEnvironment(wrongOverride,{allowExample:true}), /oidc_audience_invalid/u);
  model.services.api.environment.ROCKDB_PLATFORM_OIDC_AUDIENCE = "not-the-platform";
  assert.throws(() => validateRenderedCompose(model, noDuplicate, {allowExample:true}), /oidc_audience_invalid/u);
});

test("rendered Compose enforces loopback publication and provider isolation", () => {
  const model = renderCompose(environmentPath.pathname);
  const publicApi = structuredClone(model);
  publicApi.services.api.ports[0].host_ip = "0.0.0.0";
  assert.throws(() => validateRenderedCompose(publicApi, environment, { allowExample: true }),
    /published_port_invalid:api/u);

  const mergedDatabase = structuredClone(model);
  mergedDatabase.services.api.networks = { app: {}, providers: {} };
  assert.throws(() => validateRenderedCompose(mergedDatabase, environment, { allowExample: true }),
    /api_networks_invalid/u);

  const publicDatabase = structuredClone(model);
  publicDatabase.services.database.ports = [{ host_ip: "0.0.0.0", published: 5432, target: 5432 }];
  assert.throws(() => validateRenderedCompose(publicDatabase, environment, { allowExample: true }),
    /private_service_published/u);
});

test("release environment pins the self-contained database and low-concurrency integration", () => {
  const candidate = new Map(environment);
  candidate.set("ROCKDB_PROVIDER_NETWORK", "another-network");
  assert.throws(() => validateReleaseEnvironment(candidate, { allowExample: true }),
    /provider_network_invalid/u);

  const concurrent = new Map(environment);
  concurrent.set("ROCKDB_MEDIA_MAX_CONCURRENT_COPIES", "2");
  assert.throws(() => validateReleaseEnvironment(concurrent, { allowExample: true }),
    /media_copy_concurrency_invalid/u);

  const sharedSecret = new Map(environment);
  sharedSecret.set("ROCKDB_API_PASSWORD_SECRET_FILE",
    sharedSecret.get("ROCKDB_PUBLISHER_PASSWORD_SECRET_FILE"));
  assert.throws(() => validateReleaseEnvironment(sharedSecret, { allowExample: true }),
    /secret_paths_not_distinct/u);
  assert.equal(candidate.has("ROCKDB_SOURCE_COMMIT"), false);
});


test("activity overlay remains opt-in, private and confined to its owning service", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rockdb-activity-policy-"));
  const file = join(directory, "release.env");
  try {
    await writeFile(file, (await readFile(environmentPath,"utf8"))+"\nTOPOMARE_ACTIVITY_PROVIDER_DIRECTORY=/run/activity-test\nTOPOMARE_ACTIVITY_NETWORK=activity-test-network\n");
    const settings = parseEnvironment(await readFile(file,"utf8"));
    const model = renderCompose(file);
    validateRenderedCompose(model,settings,{allowExample:true});
    const exposed = structuredClone(model);
    exposed.services.media.ports ??= [];
    exposed.services.media.ports.push({target:4115,published:"4115",host_ip:"127.0.0.1"});
    assert.throws(()=>validateRenderedCompose(exposed,settings,{allowExample:true}),/activity_public_port_forbidden/u);
    const writable = structuredClone(model);
    writable.services.media.volumes.find(v=>v.target==='/run/topomare-activity').read_only=false;
    assert.throws(()=>validateRenderedCompose(writable,settings,{allowExample:true}),/activity_provider_boundary_invalid/u);
    assert.throws(()=>validateRenderedCompose(model,environment,{allowExample:true}),/activity_network_invalid/u);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

test('shared geography keeps datasets and upstream credentials outside the application',()=>{
  const model=renderCompose(environmentPath.pathname);
  assert.equal(model.services.api.environment.ROCKEXPLORER_PROVIDER_ORIGIN,'https://rockexplorer:8443');
  for(const target of ['/run/geography/profile.json','/geography-maps','/run/geography/geoapify-key']){
    assert(!(model.services.api.volumes??[]).some(m=>m.target===target));
    const altered=structuredClone(model);altered.services.api.volumes=[{type:'bind',source:'/foreign',target,read_only:true,bind:{create_host_path:false}}];
    assert.throws(()=>validateRenderedCompose(altered,environment,{allowExample:true}),/geography_foreign_runtime_mount/);
  }
});
