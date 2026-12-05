#!/usr/bin/env node

import {X509Certificate} from "node:crypto";
import { activityEnabled, validateActivityBoundary } from "./activity-policy.mjs";
import { lstat, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { isAbsolute as hostIsAbsolute, posix, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const schemaVersion = "topomare.deployment-validation.v1";
const productionDirectory = fileURLToPath(new URL(".", import.meta.url));
const composePath = resolve(productionDirectory, "compose.yaml");
const heavyComposePath = resolve(productionDirectory, "compose.heavy.yaml");
const sourceComposePath = resolve(productionDirectory, "compose.source-evidence.yaml");
const sourceFlags = ["ROCKDB_ENABLE_ROCKINGEST_TOPO", "ROCKDB_ENABLE_ACCESS_FEATURE", "ROCKDB_ENABLE_ACCESS_MAP", "ROCKDB_ENABLE_PLACE_CONTEXT"];
const sourceSecrets = new Map([
  ["ROCKDB_APPROVED_DELIVERY_TOKEN_SECRET_FILE", 62006],
  ["ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE", 62006],
  ["ROCKDB_ROCKINGEST_SOURCE_TOKEN_SECRET_FILE", 62011],
  ["ROCKDB_ROCKINGEST_PROVIDER_CA_FILE", 0],
]);
const steadyServices = ["database", "api", "media", "video-worker", "web"];
const allServices = [...steadyServices, "migration", "media-copy"];
const writableRootServices = new Set(["database"]);
const imageKeys = [
  "ROCKDB_DATABASE_IMAGE",
  "ROCKDB_API_IMAGE",
  "ROCKDB_MEDIA_IMAGE",
  "ROCKDB_WEB_IMAGE",
  "ROCKDB_OPERATOR_IMAGE",
];
const secretFileOwners = new Map([
  ["ROCKDB_BOOTSTRAP_PASSWORD_SECRET_FILE", 999],
  ["ROCKDB_MIGRATOR_PASSWORD_SECRET_FILE", 999],
  ["ROCKDB_API_PASSWORD_SECRET_FILE", 999],
  ["ROCKDB_PUBLISHER_PASSWORD_SECRET_FILE", 999],
  ["ROCKDB_RECONCILIATION_PASSWORD_SECRET_FILE", 999],
  ["ROCKDB_API_DATABASE_URL_SECRET_FILE", 62006],
  ["ROCKDB_PUBLISHER_DATABASE_URL_SECRET_FILE", 62006],
  ["ROCKDB_MIGRATOR_DATABASE_URL_SECRET_FILE", 62012],
  ["ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_SECRET_FILE", 62006],
  ["ROCKDB_ROCKDEV_EVIDENCE_TOKEN_SECRET_FILE", 62006],
  ["ROCKDB_ROCKDEV_SOURCE_TOKEN_SECRET_FILE", 62011],
  ["ROCKDB_MEDIA_COPY_TOKEN_SECRET_FILE", 62011],
  ["ROCKDB_SOURCE_COPY_TOKEN_SECRET_FILE", 62011],
  ["ROCKDB_API_MEDIA_COPY_TOKEN_SECRET_FILE", 62006],
]);

function invariant(condition, code) {
  if (!condition) throw new Error(code);
}

export function parseEnvironment(text) {
  const environment = new Map();
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    invariant(separator > 0, `environment_line_invalid:${index + 1}`);
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    invariant(/^[A-Z][A-Z0-9_]*$/u.test(key), `environment_key_invalid:${index + 1}`);
    invariant(!environment.has(key), `environment_key_duplicate:${key}`);
    invariant(value.length > 0 && value === value.trim(), `environment_value_invalid:${key}`);
    environment.set(key, value);
  }
  return environment;
}

// A local repository name is structural evidence, not a signature. The caller
// authenticates its release set and supplies the exact immutable role references
// in the rendered environment. Bind each known Compose service to its input.
// Older signed sets include release-namespaced repositories for the same roles.
const imageRoleByEnvironment = Object.freeze({
  "ROCKDB_DATABASE_IMAGE": "database",
  "ROCKDB_API_IMAGE": "api",
  "ROCKDB_MEDIA_IMAGE": "media",
  "ROCKDB_WEB_IMAGE": "web",
  "ROCKDB_OPERATOR_IMAGE": "operator",
});
const imageEnvironmentByService = Object.freeze({
  "database": "ROCKDB_DATABASE_IMAGE",
  "api": "ROCKDB_API_IMAGE",
  "web": "ROCKDB_WEB_IMAGE",
  "media": "ROCKDB_MEDIA_IMAGE",
  "video-worker": "ROCKDB_MEDIA_IMAGE",
  "migration": "ROCKDB_OPERATOR_IMAGE",
  "media-copy": "ROCKDB_MEDIA_IMAGE",
});
const legacyLocalImageNames = Object.freeze({

});
function localRole(key) {
  const service = key.replace(/\.image$/u, "");
  if (Object.hasOwn(imageRoleByEnvironment, key)) return imageRoleByEnvironment[key];
  if (Object.hasOwn(imageEnvironmentByService, service)) return imageRoleByEnvironment[imageEnvironmentByService[service]];
  return Object.values(imageRoleByEnvironment).includes(service) ? service : undefined;
}
function admittedLocalRepository(repository, key) {
  const m = /^(169\.254\.74\.1|127\.0\.0\.1):5055\/topomare\/([a-z0-9][a-z0-9-]{0,127})$/u.exec(repository);
  const role = localRole(key);
  if (m === null || role === undefined) return false;
  const [, host, name] = m;
  // Backward-compatible canonical loopback references are not a release-prefix namespace.
  if (host === "127.0.0.1") return name === "rockdb-" + role;
  const canonical = "rockdb-" + role;
  const prefix = name.endsWith("-" + canonical) ? name.slice(0, -(canonical.length + 1)) : "";
  return name === canonical || /^[a-z0-9](?:[a-z0-9-]{0,95}[a-z0-9])?$/u.test(prefix) ||
    (legacyLocalImageNames[role] ?? []).includes(name);
}
export function validateLocalImageBindings(model, environment, allowExample = false) {
  for (const [serviceName, service] of Object.entries(model.services ?? {})) {
    if (!Object.hasOwn(imageEnvironmentByService, serviceName)) continue;
    const key = imageEnvironmentByService[serviceName];
    const expected = environment.get(key);
    // A locally retained signed role must not be replaced in Compose by any
    // other digest/reference, even another valid repository for that role.
    if ([service.image, expected].some(v => typeof v === "string" && v.split("@", 1)[0].includes(":"))) {
      validateImageReference(service.image, `${serviceName}.image`, allowExample);
      validateImageReference(expected, key, allowExample);
      invariant(service.image === expected, `local_image_role_binding_invalid:${serviceName}`);
    }
  }
}

export function validateImageReference(value, key, allowExample = false) {
  invariant(typeof value === "string", `image_missing:${key}`);
  const match = /^([^\s@]+)@sha256:([a-f0-9]{64})$/u.exec(value);
  invariant(match !== null && (!match[1].includes(":") || admittedLocalRepository(match[1], key)),
    `image_not_digest_pinned:${key}`);
  invariant(allowExample || !match[1].includes(".invalid"), `image_documentation_only:${key}`);
  return value;
}

function requireEnvironment(environment, key) {
  const value = environment.get(key);
  invariant(value !== undefined && value.length > 0, `environment_missing:${key}`);
  return value;
}

function validateHttpsOrigin(value, key, issuer = false) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`origin_invalid:${key}`); }
  invariant(url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash,
    `origin_invalid:${key}`);
  invariant(issuer ? url.pathname === "/realms/topomare" : url.pathname === "/",
    `origin_path_invalid:${key}`);
}

export function validateReleaseEnvironment(environment, { allowExample = false } = {}) {
  for (const key of imageKeys) validateImageReference(requireEnvironment(environment, key), key, allowExample);
  invariant(requireEnvironment(environment, "ROCKDB_PROVIDER_NETWORK") === "topomare-providers-v1",
    "provider_network_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_DATABASE_VOLUME") ===
    "topomare-rockdb-postgres-v1", "database_volume_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_CATALOG_MEDIA_VOLUME") ===
    "topomare-rockdb-catalog-media-v1", "catalog_media_volume_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_APP_NETWORK") === "topomare-rockdb-app-v1" &&
    requireEnvironment(environment, "ROCKDB_DATABASE_NETWORK") === "topomare-rockdb-database-v1" &&
    requireEnvironment(environment, "ROCKDB_EDGE_NETWORK") === "topomare-rockdb-edge-v1",
  "network_identity_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_API_LOOPBACK_PORT") === "3340",
    "api_loopback_port_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_WEB_LOOPBACK_PORT") === "3341",
    "web_loopback_port_invalid");
  // The production Compose contract supplies this literal; a host env
  // override is optional but can never change the commissioned audience.
  invariant(!environment.has("ROCKDB_PLATFORM_OIDC_AUDIENCE") ||
    environment.get("ROCKDB_PLATFORM_OIDC_AUDIENCE") === "topomare-api", "oidc_audience_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_PLATFORM_PROVIDER_OIDC_CLIENT_ID") ===
    "topomare-rockdb-api-service", "oidc_client_invalid");
  invariant(requireEnvironment(environment, "ROCKDB_MEDIA_MAX_CONCURRENT_COPIES") === "1",
    "media_copy_concurrency_invalid");
  invariant(["true","false"].includes(requireEnvironment(environment,"ROCKDB_REQUIRE_SOURCE_COPY")),
    "source_copy_gate_invalid");
  validateHttpsOrigin(requireEnvironment(environment, "ROCKDB_PLATFORM_PROVIDER_ORIGIN"),
    "ROCKDB_PLATFORM_PROVIDER_ORIGIN");
  validateHttpsOrigin(requireEnvironment(environment, "ROCKDB_PLATFORM_OIDC_ISSUER"),
    "ROCKDB_PLATFORM_OIDC_ISSUER", true);
  validateHttpsOrigin(requireEnvironment(environment, "ROCKDB_ROCKDEV_EVIDENCE_ORIGIN"),
    "ROCKDB_ROCKDEV_EVIDENCE_ORIGIN");
  validateHttpsOrigin(requireEnvironment(environment, "ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN"),
    "ROCKDB_MEDIA_ROCKDEV_SOURCE_ORIGIN");
  const sourceEnabled = sourceEvidenceEnabled(environment);
  if (sourceEnabled) {
    validateHttpsOrigin(requireEnvironment(environment, "ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN"), "ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN");
    validateHttpsOrigin(requireEnvironment(environment, "ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN"), "ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN");
    for (const key of ["ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN", "ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN"]) {
      invariant(requireEnvironment(environment, key) === "https://rockingest-provider:4103", `source_provider_origin_invalid:${key}`);
    }
    invariant(requireEnvironment(environment, "ROCKDB_ROCKINGEST_PROVIDER_CA_FILE") === "/etc/topomare/rockdb/secrets/rockingest-provider-ca", "source_provider_ca_path_invalid");
  }
  const secretPaths = [];
  for (const key of [...secretFileOwners.keys(), ...(sourceEnabled ? sourceSecrets.keys() : [])]) {
    const path = requireEnvironment(environment, key);
    invariant(posix.isAbsolute(path) && path.startsWith("/etc/topomare/rockdb/secrets/") &&
      !path.includes("/../"), `secret_path_invalid:${key}`);
    secretPaths.push(path);
  }
  invariant(new Set(secretPaths).size === secretPaths.length, "secret_paths_not_distinct");
}

export function sourceEvidenceEnabled(environment) {
  const value = environment.get("ROCKDB_SOURCE_EVIDENCE_ENABLED") ?? "false";
  invariant(["true", "false"].includes(value), "source_evidence_enabled_invalid");
  for (const flag of sourceFlags) {
    const enabled = environment.get(flag) ?? "false";
    invariant(["true", "false"].includes(enabled), `source_family_flag_invalid:${flag}`);
    invariant(enabled !== "true" || value === "true", "source_family_without_provider_overlay");
  }
  return value === "true";
}

export function validateSourceEvidenceBoundary(model, environment) {
  const enabled = sourceEvidenceEnabled(environment), api = model.services?.api, copy = model.services?.["media-copy"];
  for (const flag of sourceFlags) invariant((api?.environment?.[flag] ?? "false") === (environment.get(flag) ?? "false"), `source_family_render_mismatch:${flag}`);
  if (!enabled) {
    invariant(!api?.environment?.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN && !copy?.environment?.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN, "source_provider_overlay_unselected");
    return;
  }
  invariant(api?.environment?.ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN === requireEnvironment(environment, "ROCKDB_ROCKINGEST_EVIDENCE_ORIGIN") &&
    api?.environment?.ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_FILE === "/run/secrets/rockingest-evidence-token", "source_evidence_api_binding_invalid");
  invariant(api?.environment?.ROCKDB_APPROVED_DELIVERY_TOKEN_FILE === "/run/secrets/approved-delivery-token", "approved_delivery_api_binding_invalid");
  invariant(copy?.environment?.ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN === requireEnvironment(environment, "ROCKDB_MEDIA_ROCKINGEST_SOURCE_ORIGIN") &&
    copy?.environment?.ROCKDB_MEDIA_ROCKINGEST_SOURCE_TOKEN_FILE === "/run/secrets/rockingest-source-token", "source_evidence_copy_binding_invalid");
  for (const [name, key, service, uid, target] of [
    ["rockingest_evidence_token", "ROCKDB_ROCKINGEST_EVIDENCE_TOKEN_SECRET_FILE", "api", "62006", "rockingest-evidence-token"],
    ["rockingest_source_token", "ROCKDB_ROCKINGEST_SOURCE_TOKEN_SECRET_FILE", "media-copy", "62011", "rockingest-source-token"],
    ["approved_delivery_token", "ROCKDB_APPROVED_DELIVERY_TOKEN_SECRET_FILE", "api", "62006", "approved-delivery-token"],
  ]) {
    invariant(model.secrets?.[name]?.file === requireEnvironment(environment, key), `source_secret_file_invalid:${name}`);
    const bindings = (model.services?.[service]?.secrets ?? []).filter(secret => secret.source === name);
    invariant(bindings.length === 1 && bindings[0].target === target && String(bindings[0].uid) === uid && String(bindings[0].gid) === uid &&
      (bindings[0].mode === 256 || bindings[0].mode === "0400"), `source_secret_binding_invalid:${name}`);
    for (const [other, definition] of Object.entries(model.services ?? {})) if (other !== service) {
      invariant(!(definition.secrets ?? []).some(secret => secret.source === name), `source_secret_wrong_service:${name}`);
    }
  }
  invariant(model.secrets?.rockingest_provider_ca?.file === requireEnvironment(environment, "ROCKDB_ROCKINGEST_PROVIDER_CA_FILE"), "source_provider_ca_file_invalid");
  for (const [name, service] of Object.entries(model.services ?? {})) {
    const receivesCa = ["api", "media-copy"].includes(name);
    const caPath=name==="api"&&explorerProviderEnabled(environment)?"/run/secrets/explorer-provider-ca":"/run/secrets/rockingest-provider-ca";
    const bindings = (service.secrets ?? []).filter(secret => secret.source === "rockingest_provider_ca");
    invariant(service.environment?.NODE_EXTRA_CA_CERTS === (receivesCa ? caPath : undefined), "source_provider_ca_environment_invalid");
    invariant(service.environment?.NODE_TLS_REJECT_UNAUTHORIZED === undefined, "source_provider_tls_verification_disabled");
    invariant(receivesCa ? bindings.length === 1 && bindings[0].target === "rockingest-provider-ca" && String(bindings[0].uid) === "0" && String(bindings[0].gid) === "0" &&
      (bindings[0].mode === 292 || bindings[0].mode === "0444") : bindings.length === 0, "source_provider_ca_scope_invalid");
  }
}

export const explorerProviderEnabled=environment=>environment.has("ROCKDB_EXPLORER_PROVIDER_ORIGIN");
export function validateExplorerProviderBoundary(model,environment){
  if(!explorerProviderEnabled(environment))return;
  const origin=requireEnvironment(environment,"ROCKDB_EXPLORER_PROVIDER_ORIGIN"),api=model.services?.api;
  invariant(origin==="https://rockdev-explorer:8443"&&api?.environment?.ROCKDB_EXPLORER_PROVIDER_ORIGIN===origin,"explorer_provider_origin_invalid");
  invariant(requireEnvironment(environment,"ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN")===origin&&api.environment.ROCKDB_PLATFORM_PRIVATE_PROVIDER_ORIGIN===origin,"explorer_authorization_origin_invalid");
  invariant(api.environment.NODE_EXTRA_CA_CERTS==="/run/secrets/explorer-provider-ca"&&api.environment.NODE_TLS_REJECT_UNAUTHORIZED===undefined,"explorer_provider_tls_invalid");
  const file=requireEnvironment(environment,"ROCKDB_EXPLORER_PROVIDER_CA_FILE");
  // The active versioned climbing/geography bundle has its own commissioned
  // path, but must meet exactly the same root-owned, direct, 0444 certificate
  // and preserved-trust checks below; a path alone grants no trust.
  const allowedCaFiles = sharedGeographyEnabled(environment) ? [
    "/etc/topomare/rockdb/secrets/explorer-geography-provider-ca",
    "/etc/topomare/rockdb/secrets/climbing-provider-ca-1.12.0",
  ] : ["/etc/topomare/rockdb/secrets/explorer-provider-ca"];
  invariant(allowedCaFiles.includes(file)&&model.secrets?.explorer_provider_ca?.file===file,"explorer_provider_ca_file_invalid");
  for(const [name,service] of Object.entries(model.services)){
    const bindings=(service.secrets??[]).filter(s=>s.source==="explorer_provider_ca");
    invariant(name==="api"?bindings.length===1&&bindings[0].target==="explorer-provider-ca"&&String(bindings[0].uid)==="0"&&String(bindings[0].gid)==="0"&&[292,"0444"].includes(bindings[0].mode):bindings.length===0,"explorer_provider_ca_scope_invalid");
  }
}
export const sharedGeographyEnabled=environment=>environment.has("ROCKEXPLORER_PROVIDER_ORIGIN");
export function validateSharedGeographyBoundary(model,environment){
  if(!sharedGeographyEnabled(environment))return;
  const api=model.services?.api,origin=requireEnvironment(environment,"ROCKEXPLORER_PROVIDER_ORIGIN");
  invariant(origin==="https://rockexplorer:8443"&&api?.environment?.ROCKEXPLORER_PROVIDER_ORIGIN===origin,"geography_provider_origin_invalid");
  invariant(api.environment.ROCKEXPLORER_PROVIDER_TOKEN_FILE==="/run/secrets/geography-provider-token","geography_provider_token_target_invalid");
  invariant(model.secrets?.geography_provider_token?.file===requireEnvironment(environment,"ROCKEXPLORER_PROVIDER_TOKEN_FILE"),"geography_provider_token_file_invalid");
  for(const [name,service] of Object.entries(model.services)){
    const bindings=(service.secrets??[]).filter(s=>s.source==="geography_provider_token");
    invariant(name==="api"?bindings.length===1&&bindings[0].target==="geography-provider-token"&&String(bindings[0].uid)==="62006"&&String(bindings[0].gid)==="62006"&&[256,"0400"].includes(bindings[0].mode):bindings.length===0,"geography_provider_token_scope_invalid");
    invariant(!(service.volumes??[]).some(v=>["/geography-maps","/run/geography/geoapify-key","/run/geography/profile.json"].includes(v.target)),"geography_foreign_runtime_mount");
  }
  invariant(api.environment.NODE_TLS_REJECT_UNAUTHORIZED===undefined&&api.environment.NODE_EXTRA_CA_CERTS==="/run/secrets/explorer-provider-ca","geography_provider_tls_invalid");
}
/** The climbing owner's CATALOG media credential reaches the API alone, from the private secrets directory. */
export function validateCatalogMediaProviderBoundary(model){
  const api=model.services?.api,file=model.secrets?.catalog_media_provider_token?.file;
  invariant(api?.environment?.ROCKDB_CATALOG_MEDIA_PROVIDER_TOKEN_FILE==="/run/secrets/catalog-media-provider-token","catalog_media_provider_token_target_invalid");
  invariant(typeof file==="string"&&posix.isAbsolute(file)&&file.startsWith("/etc/topomare/rockdb/secrets/")&&posix.normalize(file)===file,"catalog_media_provider_token_file_invalid");
  for(const [name,service] of Object.entries(model.services)){
    const bindings=(service.secrets??[]).filter(s=>s.source==="catalog_media_provider_token");
    invariant(name==="api"?bindings.length===1&&bindings[0].target==="catalog-media-provider-token"&&String(bindings[0].uid)==="62006"&&String(bindings[0].gid)==="62006"&&[256,"0400"].includes(bindings[0].mode):bindings.length===0,"catalog_media_provider_token_scope_invalid");
  }
}
export function productionComposeFiles(environment) {
  return [composePath, heavyComposePath, ...(sourceEvidenceEnabled(environment) ? [sourceComposePath] : []), ...(activityEnabled(environment) ? [resolve(productionDirectory,"compose.activity.yaml")] : [])];
}

function serviceNetworks(service) {
  if (Array.isArray(service.networks)) return service.networks;
  return Object.keys(service.networks ?? {});
}

function publishedPorts(service) {
  return service.ports ?? [];
}

/** Video transcoding parses untrusted files: no network, no secrets, bounded resources. */
export function validateVideoWorkerBoundary(services) {
  const worker = services["video-worker"];
  invariant(worker.network_mode === "none" && worker.networks === undefined, "video_worker_network_invalid");
  invariant((worker.secrets ?? []).length === 0, "video_worker_secrets_forbidden");
  invariant(worker.image === services.media.image, "video_worker_image_invalid");
  invariant(JSON.stringify(worker.command) === JSON.stringify(["node", "dist/video-worker.js"]), "video_worker_command_invalid");
  invariant(Number(worker.mem_limit) <= 1073741824 && Number(worker.cpus) <= 2 && Number(worker.pids_limit) <= 64, "video_worker_limits_invalid");
  invariant(JSON.stringify((worker.volumes ?? []).map(v => [v.type, v.source, v.target])) ===
    JSON.stringify([["volume", "catalog_media", "/var/lib/rockdb/catalog-media"]]), "video_worker_volume_invalid");
  invariant(publishedPorts(worker).length === 0, "private_service_published");
}

export function validateMediaCopyBoundary(services) {
  invariant(JSON.stringify(services["media-copy"]?.profiles) === JSON.stringify(["heavy"]) &&
    services["media-copy"].restart === "no" &&
    services["media-copy"].environment?.ROCKDB_MEDIA_COPY_RUN_ONCE === "true" &&
    JSON.stringify(services["media-copy"].command) ===
      JSON.stringify(["/usr/bin/flock", "--shared", "--nonblock", "--no-fork",
        "/var/lib/rockdb/catalog-media/.media-reconciliation.lock", "node", "dist/media-copy-once.js"]),
    "media_copy_one_shot_invalid");
  invariant(Number(services.media?.mem_limit) === 268435456 &&
    Number(services.media.cpus) === 0.5 &&
    Number(services["media-copy"].mem_limit) === 2147483648,
  "media_copy_resource_boundary_invalid");
}

export function validateRenderedCompose(model, environment, { allowExample = false } = {}) {
  validateActivityBoundary(model, environment, "media", "activity-catalog");
  validateSharedGeographyBoundary(model,environment);
  validateCatalogMediaProviderBoundary(model);
  invariant(model?.name === "rockdb", "compose_project_invalid");
  invariant(model?.services && typeof model.services === "object", "compose_services_missing");
  validateLocalImageBindings(model, environment, allowExample);
  invariant(model.services.api?.environment?.ROCKDB_PLATFORM_OIDC_AUDIENCE === "topomare-api",
    "oidc_audience_invalid");
  for (const serviceName of allServices) {
    const service = model.services[serviceName];
    invariant(service !== undefined, `compose_service_missing:${serviceName}`);
    invariant(service.build === undefined, `compose_build_forbidden:${serviceName}`);
    validateImageReference(service.image, `${serviceName}.image`, allowExample);
    invariant(service.privileged !== true, `compose_privileged:${serviceName}`);
    if (!writableRootServices.has(serviceName)) {
      invariant(service.read_only === true, `compose_writable_root:${serviceName}`);
      invariant((service.cap_drop ?? []).includes("ALL"), `compose_capabilities:${serviceName}`);
    }
    invariant((service.security_opt ?? []).includes("no-new-privileges:true"),
      `compose_security_option:${serviceName}`);
    for (const mount of service.volumes ?? []) {
      invariant(typeof mount !== "string" || !mount.includes("docker.sock"),
        `compose_docker_socket:${serviceName}`);
      if (typeof mount === "object" && mount.type === "bind") {
        const geographyKey = {"/run/geography/profile.json":"ROCKDB_GEOGRAPHY_PROFILE_FILE",
          "/geography-maps":"ROCKDB_GEOGRAPHY_MAP_ROOT","/run/geography/geoapify-key":"ROCKDB_GEOAPIFY_KEY_FILE"}[mount.target];
        invariant(geographyKey ? serviceName === "api" && mount.source === environment.get(geographyKey) &&
          mount.read_only === true && mount.bind?.create_host_path === false :
          String(mount.source).startsWith("/run/") || String(mount.target).startsWith("/run/"),
          `compose_source_bind:${serviceName}`);
      }
    }
  }
  for (const serviceName of steadyServices) {
    invariant(model.services[serviceName].profiles === undefined,
      `compose_profile_invalid:${serviceName}`);
  }
  invariant(JSON.stringify(model.services.migration.profiles) === JSON.stringify(["migration"]) &&
    model.services.migration.restart === "no", "migration_profile_invalid");
  validateMediaCopyBoundary(model.services);
  validateSourceEvidenceBoundary(model, environment);
  validateExplorerProviderBoundary(model,environment);
  invariant(model.services.media.environment?.ROCKDB_SOURCE_COPY_TOKEN_FILE === "/run/secrets/source-copy-token" &&
    (model.services.media.secrets ?? []).some(secret => secret.target === "source-copy-token"),
  "source_copy_media_secret_missing");
  for (const [serviceName, expectedUser] of [
    ["api", "62006:62006"],
    ["media", "62011:62011"],
    ["migration", "62012:62012"],
    ["media-copy", "62011:62011"],
    ["video-worker", "62011:62011"],
  ]) {
    invariant(model.services[serviceName].user === expectedUser,
      `compose_user_invalid:${serviceName}`);
  }
  invariant(JSON.stringify(serviceNetworks(model.services.api).sort()) ===
    JSON.stringify(["app", "database", "providers"]), "api_networks_invalid");
  invariant(JSON.stringify(serviceNetworks(model.services.database)) === JSON.stringify(["database"]),
    "database_networks_invalid");
  invariant(JSON.stringify(serviceNetworks(model.services.media).sort()) ===
    JSON.stringify(activityEnabled(environment) ? ["activity", "app", "providers"] : ["app", "providers"]), "media_networks_invalid");
  invariant(JSON.stringify(serviceNetworks(model.services.web)) === JSON.stringify(["edge"]),
    "web_networks_invalid");
  validateVideoWorkerBoundary(model.services);
  invariant(JSON.stringify(serviceNetworks(model.services["media-copy"])) === JSON.stringify(["providers"]),
    "media_copy_networks_invalid");
  invariant(model.networks?.database?.internal === true && model.networks?.database?.external !== true &&
    model.networks?.providers?.external === true, "network_boundary_invalid");
  invariant(model.volumes?.database_data?.external === true &&
    model.volumes.database_data.name === "topomare-rockdb-postgres-v1",
  "database_volume_not_external");
  invariant(model.volumes?.catalog_media?.external === true &&
    model.volumes.catalog_media.name === "topomare-rockdb-catalog-media-v1",
  "catalog_media_volume_not_external");
  for (const [serviceName, expectedPort] of [["api", "3340"], ["web", "3341"]]) {
    const ports = publishedPorts(model.services[serviceName]);
    invariant(ports.length === 1, `published_port_count:${serviceName}`);
    const port = ports[0];
    invariant(port.host_ip === "127.0.0.1" && String(port.published) === expectedPort,
      `published_port_invalid:${serviceName}`);
  }
  invariant(publishedPorts(model.services.database).length === 0 &&
    publishedPorts(model.services.media).length === 0 &&
    publishedPorts(model.services.migration).length === 0 &&
    publishedPorts(model.services["media-copy"]).length === 0, "private_service_published");
  validateReleaseEnvironment(environment, { allowExample });
}

function command(commandName, arguments_, options = {}) {
  const result = spawnSync(commandName, arguments_, { encoding: "utf8", ...options });
  invariant(result.status === 0, `command_failed:${commandName}:${(result.stderr || "").trim()}`);
  return result.stdout;
}

export function renderCompose(environmentPath) {
  const environment = parseEnvironment(readFileSync(environmentPath, "utf8"));
  const output = command("docker", ["compose", "--env-file", environmentPath,
    ...productionComposeFiles(environment).flatMap(file => ["--file", file]), "--profile", "core",
    "--profile", "migration", "--profile", "heavy", "config", "--format", "json"]);
  return JSON.parse(output);
}

async function validateSecretFiles(environment) {
  for (const [key, owner] of [...secretFileOwners, ...(sharedGeographyEnabled(environment)?[["ROCKEXPLORER_PROVIDER_TOKEN_FILE",62006]]:[]), ...(sourceEvidenceEnabled(environment) ? sourceSecrets : []),...(explorerProviderEnabled(environment)?[["ROCKDB_EXPLORER_PROVIDER_CA_FILE",0]]:[])]) {
    const path = requireEnvironment(environment, key);
    const metadata = await lstat(path);
    invariant(metadata.isFile() && !metadata.isSymbolicLink(), `secret_file_invalid:${key}`);
    invariant((metadata.mode & 0o777) === (["ROCKDB_ROCKINGEST_PROVIDER_CA_FILE","ROCKDB_EXPLORER_PROVIDER_CA_FILE"].includes(key) ? 0o444 : 0o400), `secret_mode_invalid:${key}`);
    invariant(metadata.uid === owner, `secret_owner_invalid:${key}`);
    if (["ROCKDB_ROCKINGEST_PROVIDER_CA_FILE","ROCKDB_EXPLORER_PROVIDER_CA_FILE"].includes(key)) invariant(metadata.gid === 0 && metadata.nlink === 1, "source_provider_ca_metadata_invalid");
    invariant(metadata.size > 0 && metadata.size <= (key==="ROCKDB_EXPLORER_PROVIDER_CA_FILE"?16384:4096), `secret_size_invalid:${key}`);
  }
  if(explorerProviderEnabled(environment)&&sourceEvidenceEnabled(environment)){
    const fingerprints=text=>(text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)??[]).map(pem=>new X509Certificate(pem).fingerprint256);
    const existing=fingerprints(await readFile(requireEnvironment(environment,"ROCKDB_ROCKINGEST_PROVIDER_CA_FILE"),"utf8"));
    const combined=fingerprints(await readFile(requireEnvironment(environment,"ROCKDB_EXPLORER_PROVIDER_CA_FILE"),"utf8"));
    invariant(existing.length>0&&combined.length>existing.length&&existing.every(fp=>combined.includes(fp)),"explorer_provider_ca_lost_existing_trust");
  }

}

function validateLocalImages(environment) {
  for (const key of imageKeys) {
    const reference = requireEnvironment(environment, key);
    const output = command("docker", ["image", "inspect", reference, "--format", "{{json .RepoDigests}}"]);
    const digests = JSON.parse(output);
    invariant(Array.isArray(digests) && digests.includes(reference), `image_not_local_by_digest:${key}`);
  }
}

function parseComposePs(output) {
  const trimmed = output.trim();
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  return trimmed === "" ? [] : trimmed.split("\n").map((line) => JSON.parse(line));
}

async function runLive(environmentPath, environment) {
  const output = command("docker", ["compose", "--env-file", environmentPath,
    ...productionComposeFiles(environment).flatMap(file => ["--file", file]), "ps", "--format", "json"]);
  const containers = parseComposePs(output);
  for (const service of steadyServices) {
    const container = containers.find((entry) => entry.Service === service);
    invariant(container !== undefined && container.State === "running", `container_not_running:${service}`);
    invariant(!container.Health || container.Health === "healthy", `container_unhealthy:${service}`);
  }
  for (const [port, path] of [["3340", "/health/ready"], ["3341", "/health/live"]]) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });
    invariant(response.ok, `loopback_health_failed:${port}`);
  }
  validateLocalImages(environment);
}

function parseArguments(arguments_) {
  const mode = arguments_[0];
  invariant(mode === "release" || mode === "live", "usage");
  let environmentPath;
  let allowExample = false;
  for (let index = 1; index < arguments_.length; index += 1) {
    if (arguments_[index] === "--env") environmentPath = arguments_[++index];
    else if (arguments_[index] === "--allow-example") allowExample = true;
    else throw new Error("usage");
  }
  invariant(environmentPath !== undefined && hostIsAbsolute(environmentPath), "environment_path_invalid");
  invariant(!allowExample || mode === "release", "example_live_forbidden");
  return { mode, environmentPath, allowExample };
}

export async function validateDeployment({ mode, environmentPath, allowExample = false }) {
  const environment = parseEnvironment(await readFile(environmentPath, "utf8"));
  const model = renderCompose(environmentPath);
  validateRenderedCompose(model, environment, { allowExample });
  if (!allowExample) {
    await validateSecretFiles(environment);
    validateLocalImages(environment);
  }
  if (mode === "live") await runLive(environmentPath, environment);
  return {
    schemaVersion,
    repository: "rockdb",
    mode,
    status: "passed",
    checks: mode === "live"
      ? ["release_configuration", "secret_files", "local_images", "containers", "loopback_health"]
      : ["release_configuration", ...(allowExample ? [] : ["secret_files", "local_images"])],
    checkedAt: new Date().toISOString(),
  };
}

async function main() {
  let result;
  try {
    const input = parseArguments(process.argv.slice(2));
    result = await validateDeployment(input);
  } catch (error) {
    result = {
      schemaVersion,
      repository: "rockdb",
      mode: process.argv[2] ?? "unknown",
      status: "failed",
      checks: [],
      failureCode: error instanceof Error ? error.message.split("\n", 1)[0] : "validation_failed",
      checkedAt: new Date().toISOString(),
    };
    process.exitCode = 1;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
