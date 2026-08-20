#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
node --test "${runtime_dir}/scripts/tests/release-evidence-test.mjs" >/dev/null
node --test "${runtime_dir}/scripts/tests/worker-release-evidence-test.mjs" >/dev/null
node --disable-warning=ExperimentalWarning \
  "${runtime_dir}/scripts/tests/project-policy-test.mjs" >/dev/null
test_dir="$(mktemp -d /tmp/topomare-mergin-production-policy.XXXXXX)"
cleanup() { rm -rf -- "${test_dir}"; }
trap cleanup EXIT

secret_dir="${test_dir}/secrets"
project_data="${test_dir}/projects"
postgres_data="${test_dir}/postgres"
redis_data="${test_dir}/redis"
env_file="${test_dir}/runtime.env"
rendered_file="${test_dir}/compose.json"
build_manifest="${test_dir}/worker-build.json"
publication_receipt="${test_dir}/worker-publication.json"
mkdir -m 0700 -- "${secret_dir}" "${project_data}" "${postgres_data}" "${redis_data}"

current_uid="$(id -u)"
current_gid="$(id -g)"
database_password="$(printf 'd%.0s' {1..64})"
redis_password="$(printf 'e%.0s' {1..64})"

printf '%s\n' "${database_password}" >"${secret_dir}/database-password.postgres"
cp -- "${secret_dir}/database-password.postgres" "${secret_dir}/database-password.backend"
printf '%s\n' "${redis_password}" >"${secret_dir}/redis-password.backend"
cp -- "${secret_dir}/redis-password.backend" "${secret_dir}/redis-password.redis"
printf 'user default on >%s ~* +@all\n' "${redis_password}" >"${secret_dir}/redis-users.acl"
for name in flask-secret bearer-salt email-salt password-salt; do
  printf 'test-only-%s-%s\n' "${name}" "$(printf 'f%.0s' {1..64})" >"${secret_dir}/${name}"
done
printf '%s\n' \
  'postgresql://topomare_mergin_worker:test-only-password@database:5432/topomare' \
  >"${secret_dir}/topomare-mergin-worker-database-url"
printf '%s\n' \
  '{"login":"test-reader","password":"test-only-reader-password-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}' \
  >"${secret_dir}/reader-credential.json"
printf '%s\n' \
  'postgresql://topomare_mergin_attachment_worker:test-only-attachment-db-password@database:5432/topomare' \
  >"${secret_dir}/attachment-worker-database-url"
printf '%s\n' \
  '{"login":"test-attachment-reader","password":"test-only-attachment-reader-password-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"}' \
  >"${secret_dir}/attachment-reader-credential.json"
printf '%s\n' \
  'test-only-mergin-import-gateway-token-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' \
  >"${secret_dir}/mergin-import-gateway-token"
printf '%s\n' \
  'test-only-mergin-promotion-gateway-token-pppppppppppppppppppppppppppppppp' \
  >"${secret_dir}/mergin-protected-promotion-gateway-token"
chmod 0600 "${secret_dir}"/*

repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify 'HEAD^{tree}')"
node --input-type=module - \
  "${runtime_dir}/scripts/verify-worker-release-evidence.mjs" \
  "${repository_root}" "${source_commit}" "${source_tree}" \
  "$(<"${runtime_dir}/VERSION")" "${build_manifest}" "${publication_receipt}" <<'NODE'
import { createHash } from "node:crypto";
import { chmod, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const [modulePath, repositoryRoot, commit, tree, version, buildPath, publicationPath] =
  process.argv.slice(2);
const {
  NODE_BUILD_IMAGE,
  createWorkerBuildManifest,
  writeWorkerPublicationReceipt,
} = await import(pathToFileURL(modulePath));
const intakeTag = `ghcr.io/batestinha/topomare-mergin-intake-worker:${version}`;
const attachmentTag = `ghcr.io/batestinha/topomare-mergin-attachment-worker:${version}`;
const intakeId = `sha256:${"2".repeat(64)}`;
const attachmentId = `sha256:${"3".repeat(64)}`;
const remoteDigest = `sha256:${"1".repeat(64)}`;
const build = createWorkerBuildManifest({
  repositoryRoot,
  commit,
  tree,
  version,
  nodeBuildImage: NODE_BUILD_IMAGE,
  resultBytes: Buffer.from(
    `mergin-intake-worker\t${intakeTag}\t${intakeId}\t100000001\t10001:10001\tlinux\tamd64\t${commit}\t${tree}\t${version}\tmergin-intake-worker\n` +
    `mergin-attachment-worker\t${attachmentTag}\t${attachmentId}\t100000002\t10002:10002\tlinux\tamd64\t${commit}\t${tree}\t${version}\tmergin-attachment-worker\n`,
  ),
});
const buildBytes = Buffer.from(`${JSON.stringify(build, null, 2)}\n`);
await writeFile(buildPath, buildBytes, { flag: "wx", mode: 0o600 });
await chmod(buildPath, 0o600);
await writeWorkerPublicationReceipt(publicationPath, {
  buildManifest: build,
  buildManifestSha256: createHash("sha256").update(buildBytes).digest("hex"),
  resultBytes: Buffer.from(
    `mergin-intake-worker\t${intakeTag}\t${intakeId}\t${remoteDigest}\t${remoteDigest}\t${intakeId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue\n` +
    `mergin-attachment-worker\t${attachmentTag}\t${attachmentId}\t${remoteDigest}\t${remoteDigest}\t${attachmentId}\tapplication/vnd.oci.image.manifest.v1+json\tprivate\ttrue\n`,
  ),
});
NODE

sed \
  -e 's/@sha256:0\{64\}/@sha256:1111111111111111111111111111111111111111111111111111111111111111/' \
  -e "s|/var/lib/topomare/mergin/projects|${project_data}|" \
  -e "s|/var/lib/topomare/mergin/postgres|${postgres_data}|" \
  -e "s|/var/lib/topomare/mergin/redis|${redis_data}|" \
  -e "s|/etc/topomare/mergin/secrets|${secret_dir}|g" \
  -e "s|^TOPOMARE_MERGIN_WORKER_BUILD_MANIFEST_FILE=.*|TOPOMARE_MERGIN_WORKER_BUILD_MANIFEST_FILE=${build_manifest}|" \
  -e "s|^TOPOMARE_MERGIN_WORKER_PUBLICATION_RECEIPT_FILE=.*|TOPOMARE_MERGIN_WORKER_PUBLICATION_RECEIPT_FILE=${publication_receipt}|" \
  -e "s/^MERGIN_BACKEND_UID=.*/MERGIN_BACKEND_UID=${current_uid}/" \
  -e "s/^MERGIN_BACKEND_DATA_GID=.*/MERGIN_BACKEND_DATA_GID=${current_gid}/" \
  -e "s/^MERGIN_POSTGRES_UID=.*/MERGIN_POSTGRES_UID=${current_uid}/" \
  -e "s/^MERGIN_POSTGRES_GID=.*/MERGIN_POSTGRES_GID=${current_gid}/" \
  -e "s/^MERGIN_REDIS_UID=.*/MERGIN_REDIS_UID=${current_uid}/" \
  -e "s/^MERGIN_REDIS_GID=.*/MERGIN_REDIS_GID=${current_gid}/" \
  -e "s/^TOPOMARE_MERGIN_WORKER_UID=.*/TOPOMARE_MERGIN_WORKER_UID=${current_uid}/" \
  -e "s/^TOPOMARE_MERGIN_WORKER_GID=.*/TOPOMARE_MERGIN_WORKER_GID=${current_gid}/" \
  -e "s/^TOPOMARE_MERGIN_ATTACHMENT_WORKER_UID=.*/TOPOMARE_MERGIN_ATTACHMENT_WORKER_UID=${current_uid}/" \
  -e "s/^TOPOMARE_MERGIN_ATTACHMENT_WORKER_GID=.*/TOPOMARE_MERGIN_ATTACHMENT_WORKER_GID=${current_gid}/" \
  "${runtime_dir}/.env.example" >"${env_file}"
chmod 0600 "${env_file}"

TOPOMARE_MERGIN_ENV_FILE="${env_file}" "${runtime_dir}/scripts/validate.sh" >/dev/null

wrong_worker_registry_env="${test_dir}/wrong-worker-registry.env"
sed \
  's|^TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE=.*|TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE=registry.example.invalid/topomare-mergin-intake-worker@sha256:1111111111111111111111111111111111111111111111111111111111111111|' \
  "${env_file}" >"${wrong_worker_registry_env}"
chmod 0600 "${wrong_worker_registry_env}"
if TOPOMARE_MERGIN_ENV_FILE="${wrong_worker_registry_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a Mergin worker outside the dedicated GHCR package' >&2
  exit 1
fi

wrong_media_network_env="${test_dir}/wrong-media-network.env"
sed \
  's/^TOPOMARE_MEDIA_CONTROL_NETWORK=.*/TOPOMARE_MEDIA_CONTROL_NETWORK=topomare-platform_backend/' \
  "${env_file}" >"${wrong_media_network_env}"
chmod 0600 "${wrong_media_network_env}"
if TOPOMARE_MERGIN_ENV_FILE="${wrong_media_network_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted the Central backend network as media control' >&2
  exit 1
fi

wrong_database_url="${secret_dir}/wrong-runtime-database-url"
wrong_env="${test_dir}/wrong-runtime.env"
printf '%s\n' \
  'postgresql://topomare_runtime:test-only-password@database:5432/topomare' \
  >"${wrong_database_url}"
chmod 0600 "${wrong_database_url}"
sed \
  "s|^TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE=.*|TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE=${wrong_database_url}|" \
  "${env_file}" >"${wrong_env}"
chmod 0600 "${wrong_env}"
if TOPOMARE_MERGIN_ENV_FILE="${wrong_env}" "${runtime_dir}/scripts/validate.sh" \
  >/dev/null 2>&1; then
  echo 'validator accepted the shared API runtime database login' >&2
  exit 1
fi

wrong_attachment_tls_url="${secret_dir}/wrong-attachment-tls-database-url"
wrong_attachment_tls_env="${test_dir}/wrong-attachment-tls.env"
printf '%s\n' \
  'postgresql://topomare_mergin_attachment_worker:test-only-attachment-db-password@database:5432/topomare?sslmode=require' \
  >"${wrong_attachment_tls_url}"
chmod 0600 "${wrong_attachment_tls_url}"
sed \
  "s|^TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE=.*|TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE=${wrong_attachment_tls_url}|" \
  "${env_file}" >"${wrong_attachment_tls_env}"
chmod 0600 "${wrong_attachment_tls_env}"
if TOPOMARE_MERGIN_ENV_FILE="${wrong_attachment_tls_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted TLS for the non-TLS internal Topomare database' >&2
  exit 1
fi

wrong_attachment_role_url="${secret_dir}/wrong-attachment-role-database-url"
wrong_attachment_role_env="${test_dir}/wrong-attachment-role.env"
printf '%s\n' \
  'postgresql://topomare_runtime:test-only-attachment-db-password@database:5432/topomare' \
  >"${wrong_attachment_role_url}"
chmod 0600 "${wrong_attachment_role_url}"
sed \
  "s|^TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE=.*|TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE=${wrong_attachment_role_url}|" \
  "${env_file}" >"${wrong_attachment_role_env}"
chmod 0600 "${wrong_attachment_role_env}"
if TOPOMARE_MERGIN_ENV_FILE="${wrong_attachment_role_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a shared attachment database login' >&2
  exit 1
fi

multiline_attachment_token="${secret_dir}/multiline-mergin-import-gateway-token"
multiline_attachment_env="${test_dir}/multiline-attachment-token.env"
printf '%s\n%s\n' \
  'test-only-mergin-import-gateway-token-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' \
  'unexpected-second-line' >"${multiline_attachment_token}"
chmod 0600 "${multiline_attachment_token}"
sed \
  "s|^TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE=.*|TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE=${multiline_attachment_token}|" \
  "${env_file}" >"${multiline_attachment_env}"
chmod 0600 "${multiline_attachment_env}"
if TOPOMARE_MERGIN_ENV_FILE="${multiline_attachment_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a multiline attachment gateway token' >&2
  exit 1
fi

shared_attachment_tokens_env="${test_dir}/shared-attachment-tokens.env"
sed \
  "s|^TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE=.*|TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE=${secret_dir}/mergin-import-gateway-token|" \
  "${env_file}" >"${shared_attachment_tokens_env}"
chmod 0600 "${shared_attachment_tokens_env}"
if TOPOMARE_MERGIN_ENV_FILE="${shared_attachment_tokens_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted shared source and promotion gateway credentials' >&2
  exit 1
fi

overlong_attachment_reader="${secret_dir}/overlong-attachment-reader.json"
overlong_attachment_env="${test_dir}/overlong-attachment-reader.env"
node --input-type=module - "${overlong_attachment_reader}" <<'NODE'
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], `${JSON.stringify({
  login: "x".repeat(256),
  password: "test-only-attachment-reader-password-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy",
})}\n`, { mode: 0o600 });
NODE
sed \
  "s|^TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE=.*|TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE=${overlong_attachment_reader}|" \
  "${env_file}" >"${overlong_attachment_env}"
chmod 0600 "${overlong_attachment_env}"
if TOPOMARE_MERGIN_ENV_FILE="${overlong_attachment_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted an attachment reader login rejected at runtime' >&2
  exit 1
fi

short_attachment_lease_env="${test_dir}/short-attachment-lease.env"
sed \
  -e 's/^TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS=.*/TOPOMARE_MERGIN_ATTACHMENT_LEASE_SECONDS=30/' \
  -e 's/^TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS=.*/TOPOMARE_MERGIN_ATTACHMENT_REQUEST_TIMEOUT_MS=10000/' \
  "${env_file}" >"${short_attachment_lease_env}"
chmod 0600 "${short_attachment_lease_env}"
if TOPOMARE_MERGIN_ENV_FILE="${short_attachment_lease_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted an attachment lease shorter than its request sequence' >&2
  exit 1
fi

oversized_attachment_pixels_env="${test_dir}/oversized-attachment-pixels.env"
sed \
  's/^TOPOMARE_MERGIN_ATTACHMENT_MAX_PIXELS=.*/TOPOMARE_MERGIN_ATTACHMENT_MAX_PIXELS=20000001/' \
  "${env_file}" >"${oversized_attachment_pixels_env}"
chmod 0600 "${oversized_attachment_pixels_env}"
if TOPOMARE_MERGIN_ENV_FILE="${oversized_attachment_pixels_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted an attachment pixel limit rejected at runtime' >&2
  exit 1
fi

docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  --profile operator --profile polling --profile attachments \
  config --format json >"${rendered_file}"

node --input-type=module - "${rendered_file}" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const model = JSON.parse(readFileSync(process.argv[2], "utf8"));
const services = model.services;
const backend = "lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40";
const postgres = "postgres:14.18@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08";
const redis = "redis:6.2.17@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909";

assert.equal(services.database.image, postgres);
assert.equal(services.redis.image, redis);
for (const name of ["data-init", "init-db", "server", "celery-worker", "celery-beat"]) {
  assert.equal(services[name].image, backend, `${name} backend pin`);
  assert.equal(services[name].pull_policy, "never", `${name} pull policy`);
}
assert.match(services["intake-worker"].image, /@sha256:1{64}$/u);
assert.match(services["attachment-worker"].image, /@sha256:1{64}$/u);
assert.equal(services["intake-worker"].pull_policy, "never");
assert.equal(services["attachment-worker"].pull_policy, "never");
assert.ok(services["intake-worker"].profiles.includes("polling"));
assert.ok(services["attachment-worker"].profiles.includes("attachments"));
assert.equal(services.server.ports[0].host_ip, "127.0.0.1");
assert.equal(services.server.ports[0].target, 5000);
assert.equal(Object.hasOwn(services.database, "ports"), false);
assert.equal(Object.hasOwn(services.redis, "ports"), false);
assert.equal(model.networks.mergin_backend.internal, true);
assert.notEqual(model.networks.mergin_edge.internal, true);
assert.equal(model.networks.worker_control.internal, true);
assert.equal(model.networks.topomare_platform.external, true);
assert.equal(model.networks.topomare_platform.name, "topomare-platform_backend");
assert.equal(model.networks.media_control.external, true);
assert.equal(model.networks.media_control.name, "topomare-platform_media-control");
assert.equal(Object.hasOwn(model.networks, "worker_egress"), false);

for (const name of ["init-db", "server", "celery-worker", "celery-beat", "intake-worker", "attachment-worker"]) {
  assert.equal(services[name].read_only, true, `${name} root filesystem`);
  assert.deepEqual(services[name].cap_drop, ["ALL"], `${name} capabilities`);
  assert.ok(services[name].security_opt.includes("no-new-privileges:true"));
}
for (const name of ["init-db", "server", "celery-worker", "celery-beat"]) {
  const dataMount = services[name].volumes.find((volume) => volume.target === "/data");
  assert.equal(dataMount.bind.selinux, "z", `${name} shared /data SELinux label`);
}
assert.deepEqual(services["data-init"].cap_drop, ["ALL"]);
assert.notEqual(services["data-init"].user, "0:0");
assert.ok(services["init-db"].profiles.includes("operator"));
assert.equal(services.server.environment.USER_SELF_REGISTRATION, "0");
assert.equal(services.server.environment.GLOBAL_READ, "0");
assert.equal(services.server.environment.GLOBAL_WRITE, "0");
assert.equal(services.server.environment.GLOBAL_ADMIN, "0");
assert.equal(Object.hasOwn(services.server.environment, "VERSION"), false);
for (const forbidden of [
  "DB_PASSWORD", "SECRET_KEY", "SECURITY_BEARER_SALT", "SECURITY_EMAIL_SALT",
  "SECURITY_PASSWORD_SALT", "BROKER_URL", "CELERY_RESULT_BACKEND",
]) {
  assert.equal(Object.hasOwn(services.server.environment, forbidden), false, forbidden);
}
assert.equal(services.database.environment.POSTGRES_PASSWORD_FILE, "/run/secrets/mergin-database-password");
assert.ok(services.redis.command.includes("/run/secrets/mergin-redis.acl"));
assert.equal(services.redis.command.includes("--requirepass"), false);
assert.equal(services["intake-worker"].environment.TOPOMARE_MERGIN_ORIGIN, "http://mergin-server:5000");
assert.deepEqual(
  Object.keys(services["intake-worker"].networks).sort(),
  ["topomare_platform", "worker_control"],
);
assert.deepEqual(
  Object.keys(services["attachment-worker"].networks).sort(),
  ["media_control", "topomare_platform", "worker_control"],
);
assert.equal(
  services["attachment-worker"].environment.TOPOMARE_MERGIN_ATTACHMENT_MERGIN_ORIGIN,
  "http://mergin-server:5000",
);
assert.equal(
  services["attachment-worker"].environment.TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN,
  "http://media-gateway:59090",
);
assert.equal(
  services["attachment-worker"].environment.TOPOMARE_MERGIN_ATTACHMENT_SOURCE_GATEWAY_TOKEN_FILE,
  "/run/secrets/mergin-import-gateway-token",
);
assert.equal(
  services["attachment-worker"].environment.TOPOMARE_MERGIN_ATTACHMENT_PROMOTION_GATEWAY_TOKEN_FILE,
  "/run/secrets/mergin-protected-promotion-gateway-token",
);
const attachmentSecretTargets = (services["attachment-worker"].volumes ?? [])
  .map((volume) => volume.target).sort();
assert.deepEqual(attachmentSecretTargets, [
  "/run/secrets/mergin-attachment-reader-credential",
  "/run/secrets/mergin-import-gateway-token",
  "/run/secrets/mergin-protected-promotion-gateway-token",
  "/run/secrets/topomare-database-url",
]);
assert.deepEqual(
  Object.keys(services.server.networks).sort(),
  ["mergin_backend", "mergin_edge", "worker_control"],
);
assert.deepEqual(services.server.networks.worker_control.aliases, ["mergin-server"]);
for (const name of ["database", "redis", "celery-worker", "celery-beat"]) {
  assert.deepEqual(Object.keys(services[name].networks), ["mergin_backend"]);
}
assert.equal(JSON.stringify(model).includes("/var/run/docker.sock"), false);
NODE

mv -- "${secret_dir}/flask-secret" "${secret_dir}/flask-secret-real"
ln -s -- "${secret_dir}/flask-secret-real" "${secret_dir}/flask-secret"
if TOPOMARE_MERGIN_ENV_FILE="${env_file}" "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  printf '%s\n' 'validator accepted a symlink secret' >&2
  exit 1
fi

printf '%s\n' 'Mergin production runtime policy tests passed.'
