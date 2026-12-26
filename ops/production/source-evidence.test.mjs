import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseEnvironment, productionComposeFiles, sourceEvidenceEnabled, validateSourceEvidenceBoundary, validateReleaseEnvironment, validateExplorerProviderBoundary } from "./validate-deployment.mjs";

const base = parseEnvironment(await readFile(new URL("./.env.example", import.meta.url), "utf8"));
base.delete("ROCKEXPLORER_PROVIDER_ORIGIN");base.delete("ROCKEXPLORER_PROVIDER_TOKEN_FILE");
base.set("ROCKDB_EXPLORER_PROVIDER_CA_FILE","/etc/topomare/rockdb/secrets/explorer-provider-ca");
const flags = ["ROCKDB_ENABLE_ROCKINGEST_TOPO", "ROCKDB_ENABLE_ACCESS_FEATURE", "ROCKDB_ENABLE_ACCESS_MAP", "ROCKDB_ENABLE_PLACE_CONTEXT"];
test("member pages keep workers local and limit external image and upload access to Fieldwork photos", async () => {
  const nginx = await readFile(new URL("../images/nginx.conf", import.meta.url), "utf8");
  const policies = [...nginx.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)];
  assert.equal(policies.length, 4);
  const handoffs=policies.filter(([,policy])=>policy.startsWith("default-src 'none'"));
  const documents=policies.filter(([,policy])=>policy.includes("img-src")),workers=policies.filter(([,policy])=>!policy.includes("img-src")&&!handoffs.some(entry=>entry[1]===policy));
  assert.equal(documents.length,2);assert.equal(workers.length,1);assert.equal(handoffs.length,1);
  // The Drawpile editor is the only frame, and only the application document may open it or read its manifest.
  const editor = "https://rockdevdraw.topomare.de";
  assert.equal(handoffs[0][1], "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors "+editor+" https://rockdb.topomare.de; base-uri 'none'; form-action 'none'");
  assert.equal(documents.filter(([,policy])=>policy.includes("frame-src "+editor+";")).length,1);
  assert.equal([...nginx.matchAll(/frame-ancestors 'none'/g)].length,3);
  // Threaded WASM in the editor needs an isolated application: documents, scripts and workers share the policy.
  assert.equal([...nginx.matchAll(/add_header Cross-Origin-Embedder-Policy "require-corp" always;/g)].length,6);
  assert.equal([...nginx.matchAll(/add_header Cross-Origin-Opener-Policy "same-origin" always;/g)].length,3);
  assert.equal([...nginx.matchAll(/cross-origin-isolated=\(self "https:\/\/rockdevdraw\.topomare\.de"\)/g)].length,3);
  assert.ok(workers[0][1].includes("script-src 'self' 'unsafe-eval'"));
  assert.match(nginx,/location ~ \^\/assets\/navigation-worker-/);
  // Fieldwork uses signed photo URLs for both image display and direct PUTs.
  const photos = "https://rockdevphotos.topomare.de";
  for (const [, policy] of documents) {
    const directives = new Map(policy.split(";").map(value => value.trim().split(/\s+/)).filter(parts => parts[0]).map(([name, ...sources]) => [name, sources]));
    assert.deepEqual(directives.get("img-src"), ["'self'", "data:", "blob:", photos]);
    assert.deepEqual(directives.get("default-src"), ["'self'"]);
    const application = directives.has("frame-src");
    assert.deepEqual(directives.get("connect-src"), application ? ["'self'", "blob:", photos, editor] : ["'self'", "blob:", photos]);
    if (application) assert.deepEqual(directives.get("frame-src"), [editor]);
    for (const [directive, sources] of directives) {
      if (!["img-src", "connect-src"].includes(directive)) assert.ok(!sources.includes(photos));
      if (!["frame-src", "connect-src"].includes(directive)) assert.ok(!sources.includes(editor));
    }
    assert.deepEqual(directives.get("worker-src"), ["'self'", "blob:"]);
    if(directives.has("media-src")) assert.deepEqual(directives.get("media-src"), ["'self'", "blob:"]);
    assert.deepEqual(directives.get("object-src"), ["'none'"]);
    for (const [name, sources] of directives) if (!["img-src","worker-src","connect-src","media-src"].includes(name)) assert.ok(!sources.includes("blob:"));
  }
});
function fixture() {
  const env = new Map(base); env.set("ROCKDB_SOURCE_EVIDENCE_ENABLED", "true");
  for (const flag of flags) env.set(flag, "true");
  env.set("ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN", "https://rockingest-provider:4103");
  env.set("ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN", "https://rockingest-provider:4103");
  env.set("ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE", "/etc/topomare/rockdb/secrets/rockingest-evidence-token");
  env.set("ROCKDB_ROCKINGEST_SOURCE_TOKEN_SECRET_FILE", "/etc/topomare/rockdb/secrets/rockingest-source-token");
  env.set("ROCKDB_ROCKINGEST_PROVIDER_CA_FILE", "/etc/topomare/rockdb/secrets/rockingest-provider-ca");
  env.set("ROCKDB_APPROVED_DELIVERY_TOKEN_SECRET_FILE", "/etc/topomare/rockdb/secrets/approved-delivery-token");
  const ca = { source: "rockingest_provider_ca", target: "rockingest-provider-ca", uid: "0", gid: "0", mode: "0444" };
  const model = { services: {
    api: { environment: { ...Object.fromEntries(flags.map(flag => [flag, "true"])),
      NODE_EXTRA_CA_CERTS: "/run/secrets/explorer-provider-ca",
      ROCKDB_APPROVED_DELIVERY_TOKEN_FILE: "/run/secrets/approved-delivery-token",
      ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN: env.get("ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN"), ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_FILE: "/run/secrets/rockingest-evidence-token" },
      secrets: [{ source: "rockingest_evidence_token", target: "rockingest-evidence-token", uid: "62006", gid: "62006", mode: "0400" }, ca,
        { source:"approved_delivery_token",target:"approved-delivery-token",uid:"62006",gid:"62006",mode:"0400" }] },
    "media-copy": { environment: { ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN: env.get("ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN"),
      NODE_EXTRA_CA_CERTS: "/run/secrets/rockingest-provider-ca", ROCKDB_MEDIA_ROCKINGEST_SOURCE_TOKEN_FILE: "/run/secrets/rockingest-source-token" },
      secrets: [{ source: "rockingest_source_token", target: "rockingest-source-token", uid: "62011", gid: "62011", mode: "0400" }, ca] },
    media: { secrets: [] },
  }, secrets: { rockingest_evidence_token: { file: env.get("ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE") },
    rockingest_source_token: { file: env.get("ROCKDB_ROCKINGEST_SOURCE_TOKEN_SECRET_FILE") },
    approved_delivery_token: { file: env.get("ROCKDB_APPROVED_DELIVERY_TOKEN_SECRET_FILE") },
    rockingest_provider_ca: { file: env.get("ROCKDB_ROCKINGEST_PROVIDER_CA_FILE") } } };
  return { env, model };
}
test("source evidence commissioning selects the real Compose overlay and its effective unit", async () => {
  assert.equal(sourceEvidenceEnabled(base), false);
  assert.equal(productionComposeFiles(base).length, 2);
  const { env, model } = fixture();
  assert.equal(productionComposeFiles(env).length, 3);
  assert.match(productionComposeFiles(env)[2], /compose\.source-evidence\.yaml$/);
  assert.doesNotThrow(() => validateReleaseEnvironment(env, { allowExample: true }));
  assert.doesNotThrow(() => validateSourceEvidenceBoundary(model, env));
  const unit = await readFile(new URL("./systemd/topomare-rockdb-source-evidence.conf", import.meta.url), "utf8");
  for (const verb of ["ExecStart", "ExecReload", "ExecStop"]) assert.match(unit, new RegExp(`${verb}=/usr/bin/docker compose .*--file ops/production/compose.heavy.yaml --file ops/production/compose.source-evidence.yaml --file /etc/topomare/rockdb/compose.security.yaml`));
  const commands = verb => unit.split("\n").filter(line => line.startsWith(`${verb}=`)).map(line => line.slice(verb.length + 1));
  assert.deepEqual(commands("ExecReload"), ["", commands("ExecStart")[1],
    "/usr/local/libexec/topomare-host-portability/cli.mjs verify-containers --profile /etc/topomare/host-profile.json --service rockdb"]);
  assert.match(commands("ExecStart")[1], /--wait --wait-timeout 900$/);
  assert.deepEqual(commands("ExecStopPost"), ["", `-${commands("ExecStop")[1]}`]);
  assert.match(commands("ExecStop")[1], /stop --timeout 90$/);
  assert.match(unit, /--no-build --pull never/);
  assert.match(unit, /--env-file \/etc\/topomare\/rockdb\/runtime.env --env-file \/etc\/topomare\/rockdb\/release.env/);
  const ownerRuntime = JSON.parse(await readFile(new URL("../portability/runtime-configuration.v1.json", import.meta.url), "utf8"));
  assert.deepEqual(ownerRuntime.composeFiles, [
    "ops/production/compose.yaml",
    "ops/production/compose.heavy.yaml",
    "ops/production/compose.source-evidence.yaml",
    "ops/production/compose.activity.yaml",
  ]);
  assert.deepEqual(ownerRuntime.composeProfiles, ["core"]);
});
test("source evidence validation rejects omitted overlays, false capability claims and credential leakage", () => {
  const { env, model } = fixture();
  const omitted = structuredClone(model); delete omitted.services.api.environment.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN;
  assert.throws(() => validateSourceEvidenceBoundary(omitted, env), /api_binding_invalid/);
  const disabled = new Map(env); disabled.set("ROCKDB_SOURCE_EVIDENCE_ENABLED", "false");
  assert.throws(() => sourceEvidenceEnabled(disabled), /without_provider_overlay/);
  const changed = structuredClone(model); changed.services.api.environment.ROCKDB_ENABLE_ACCESS_MAP = "false";
  assert.throws(() => validateSourceEvidenceBoundary(changed, env), /render_mismatch/);
  const leaked = structuredClone(model); leaked.services.media.secrets.push(model.services["media-copy"].secrets[0]);
  assert.throws(() => validateSourceEvidenceBoundary(leaked, env), /wrong_service/);
  const worldReadable = structuredClone(model); worldReadable.services["media-copy"].secrets[0].mode = "0444";
  assert.throws(() => validateSourceEvidenceBoundary(worldReadable, env), /secret_binding_invalid/);
  const shared = new Map(env); shared.set("ROCKDB_ROCKINGEST_SOURCE_TOKEN_SECRET_FILE", env.get("ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE"));
  assert.throws(() => validateReleaseEnvironment(shared, { allowExample: true }), /not_distinct/);
  const insecure = new Map(env); insecure.set("ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN", "http://ingest.internal");
  assert.throws(() => validateReleaseEnvironment(insecure, { allowExample: true }), /origin_invalid/);
  const wrongPort = new Map(env); wrongPort.set("ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN", "https://rockingest-provider:4100");
  assert.throws(() => validateReleaseEnvironment(wrongPort, { allowExample: true }), /source_provider_origin_invalid/);
  const missingCa = structuredClone(model); delete missingCa.services.api.environment.NODE_EXTRA_CA_CERTS;
  assert.throws(() => validateSourceEvidenceBoundary(missingCa, env), /ca_environment_invalid/);
  const extraCa = structuredClone(model); extraCa.services.media.secrets.push(extraCa.services.api.secrets[1]);
  assert.throws(() => validateSourceEvidenceBoundary(extraCa, env), /ca_scope_invalid/);
  const disabledVerification = structuredClone(model); disabledVerification.services.api.environment.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  assert.throws(() => validateSourceEvidenceBoundary(disabledVerification, env), /tls_verification_disabled/);
});
test('approved delivery transport is private, distinct and bound only to the API',()=>{
  const {env,model}=fixture();
  const missing=structuredClone(model);delete missing.services.api.environment.ROCKDB_APPROVED_DELIVERY_TOKEN_FILE;
  assert.throws(()=>validateSourceEvidenceBoundary(missing,env),/approved_delivery_api_binding_invalid/);
  const leaked=structuredClone(model);leaked.services.media.secrets.push(model.services.api.secrets.find(secret=>secret.source==='approved_delivery_token'));
  assert.throws(()=>validateSourceEvidenceBoundary(leaked,env),/wrong_service:approved_delivery_token/);
  const readable=structuredClone(model);readable.services.api.secrets.find(secret=>secret.source==='approved_delivery_token').mode='0444';
  assert.throws(()=>validateSourceEvidenceBoundary(readable,env),/secret_binding_invalid:approved_delivery_token/);
  const shared=new Map(env);shared.set('ROCKDB_APPROVED_DELIVERY_TOKEN_SECRET_FILE',env.get('ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE'));
  assert.throws(()=>validateReleaseEnvironment(shared,{allowExample:true}),/not_distinct/);
});

test("private Explorer transport retains source-provider boundaries and strict TLS",()=>{
 const {env,model}=fixture();
 env.set("ROCKDB_EXPLORER_PROVIDER_ORIGIN","https://rockdev-explorer:8443");
 env.set("ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN","https://rockdev-explorer:8443");
 env.set("ROCKDB_EXPLORER_PROVIDER_CA_FILE","/etc/topomare/rockdb/secrets/explorer-provider-ca");
 Object.assign(model.services.api.environment,{ROCKDB_EXPLORER_PROVIDER_ORIGIN:env.get("ROCKDB_EXPLORER_PROVIDER_ORIGIN"),ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN:env.get("ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN"),NODE_EXTRA_CA_CERTS:"/run/secrets/explorer-provider-ca"});
 model.secrets.explorer_provider_ca={file:env.get("ROCKDB_EXPLORER_PROVIDER_CA_FILE")};
 model.services.api.secrets.push({source:"explorer_provider_ca",target:"explorer-provider-ca",uid:"0",gid:"0",mode:"0444"});
 assert.doesNotThrow(()=>validateSourceEvidenceBoundary(model,env));
 assert.doesNotThrow(()=>validateExplorerProviderBoundary(model,env));
 assert.equal(productionComposeFiles(env).length,3);
 env.set("ROCKEXPLORER_PROVIDER_ORIGIN","https://rockexplorer:8443");
 env.set("ROCKDB_EXPLORER_PROVIDER_CA_FILE","/etc/topomare/rockdb/secrets/climbing-provider-ca-1.12.0");
 model.secrets.explorer_provider_ca.file=env.get("ROCKDB_EXPLORER_PROVIDER_CA_FILE");
 assert.doesNotThrow(()=>validateExplorerProviderBoundary(model,env));
 env.set("ROCKDB_EXPLORER_PROVIDER_CA_FILE","/etc/topomare/rockdb/secrets/climbing-provider-ca-unreviewed");
 model.secrets.explorer_provider_ca.file=env.get("ROCKDB_EXPLORER_PROVIDER_CA_FILE");
 assert.throws(()=>validateExplorerProviderBoundary(model,env),/explorer_provider_ca_file_invalid/);
 env.set("ROCKDB_EXPLORER_PROVIDER_CA_FILE","/etc/topomare/rockdb/secrets/climbing-provider-ca-1.12.0");
 model.secrets.explorer_provider_ca.file=env.get("ROCKDB_EXPLORER_PROVIDER_CA_FILE");
 model.services.api.environment.NODE_TLS_REJECT_UNAUTHORIZED="0";
 assert.throws(()=>validateExplorerProviderBoundary(model,env),/tls_invalid/);
 delete model.services.api.environment.NODE_TLS_REJECT_UNAUTHORIZED;
 model.services.media.secrets.push(model.services.api.secrets.at(-1));
 assert.throws(()=>validateExplorerProviderBoundary(model,env),/scope_invalid/);
});
