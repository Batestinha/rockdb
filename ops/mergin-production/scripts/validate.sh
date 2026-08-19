#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${TOPOMARE_MERGIN_ENV_FILE:-${runtime_dir}/.env}"

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command is missing: $1"
}

require_value() {
  local name="$1"
  [[ -n "${!name:-}" ]] || die "${name} is required"
}

require_command node
node --disable-warning=ExperimentalWarning "${runtime_dir}/scripts/validate-project.mjs" >/dev/null
require_command docker
require_command stat
require_command readlink
docker compose version >/dev/null 2>&1 || die 'Docker Compose v2 is required'
[[ -f "${env_file}" && ! -L "${env_file}" ]] || die "environment file must be a regular non-symlink: ${env_file}"

set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

required_values=(
  COMPOSE_PROJECT_NAME MERGIN_BACKEND_IMAGE MERGIN_POSTGRES_IMAGE MERGIN_REDIS_IMAGE
  TOPOMARE_NODE_BUILD_IMAGE TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE
  TOPOMARE_MERGIN_ATTACHMENT_WORKER_IMAGE
  MERGIN_PUBLIC_ORIGIN MERGIN_HTTP_LOOPBACK_PORT MERGIN_CONTACT_EMAIL
  MERGIN_GLOBAL_WORKSPACE MERGIN_GLOBAL_STORAGE_BYTES MERGIN_SERVICE_ID
  MERGIN_DATABASE_NAME MERGIN_DATABASE_USER
  MERGIN_BACKEND_UID MERGIN_BACKEND_DATA_GID MERGIN_POSTGRES_UID MERGIN_POSTGRES_GID
  MERGIN_REDIS_UID MERGIN_REDIS_GID TOPOMARE_MERGIN_WORKER_UID TOPOMARE_MERGIN_WORKER_GID
  TOPOMARE_MERGIN_ATTACHMENT_WORKER_UID TOPOMARE_MERGIN_ATTACHMENT_WORKER_GID
  MERGIN_DATA_DIR MERGIN_POSTGRES_DATA_DIR MERGIN_REDIS_DATA_DIR
  MERGIN_DATABASE_PASSWORD_POSTGRES_FILE MERGIN_DATABASE_PASSWORD_BACKEND_FILE
  MERGIN_FLASK_SECRET_FILE MERGIN_BEARER_SALT_FILE MERGIN_EMAIL_SALT_FILE
  MERGIN_PASSWORD_SALT_FILE MERGIN_REDIS_PASSWORD_BACKEND_FILE
  MERGIN_REDIS_PASSWORD_REDIS_FILE MERGIN_REDIS_ACL_FILE
  TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE MERGIN_READER_CREDENTIAL_FILE
  TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE
  TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE
  TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_TOKEN_FILE
  TOPOMARE_PLATFORM_NETWORK TOPOMARE_MERGIN_PROVIDER_NAMESPACE
  TOPOMARE_MERGIN_WORKER_INSTANCE_ID TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN
  TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID
)
for name in "${required_values[@]}"; do require_value "${name}"; done

[[ "${COMPOSE_PROJECT_NAME}" =~ ^[a-z0-9][a-z0-9_-]{2,62}$ ]] || \
  die 'COMPOSE_PROJECT_NAME must be a stable lowercase Compose name'
[[ "${MERGIN_BACKEND_IMAGE}" == \
  'lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40' ]] || \
  die 'MERGIN_BACKEND_IMAGE must match the accepted CE 2025.7.3 digest'
for name in MERGIN_POSTGRES_IMAGE MERGIN_REDIS_IMAGE TOPOMARE_NODE_BUILD_IMAGE \
  TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE TOPOMARE_MERGIN_ATTACHMENT_WORKER_IMAGE; do
  value="${!name}"
  [[ "${value}" =~ ^[^[:space:]@]+@sha256:[a-f0-9]{64}$ ]] || \
    die "${name} must use an exact sha256 image digest"
  [[ "${value}" != *@sha256:0000000000000000000000000000000000000000000000000000000000000000 ]] || \
    die "${name} still uses the example zero digest"
done

node --input-type=module - "${MERGIN_PUBLIC_ORIGIN}" <<'NODE'
const value = process.argv[2];
const url = new URL(value);
if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
  throw new Error("MERGIN_PUBLIC_ORIGIN must be an HTTPS origin without credentials, path, query, or fragment");
}
NODE

[[ "${MERGIN_HTTP_LOOPBACK_PORT}" =~ ^[0-9]+$ ]] &&
  (( MERGIN_HTTP_LOOPBACK_PORT >= 1024 && MERGIN_HTTP_LOOPBACK_PORT <= 65535 )) ||
  die 'MERGIN_HTTP_LOOPBACK_PORT must be from 1024 to 65535'
[[ "${MERGIN_GLOBAL_STORAGE_BYTES}" =~ ^[1-9][0-9]{6,14}$ ]] || \
  die 'MERGIN_GLOBAL_STORAGE_BYTES must be an explicit positive byte limit'
[[ "${MERGIN_SERVICE_ID}" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] || \
  die 'MERGIN_SERVICE_ID must be a UUID'
[[ "${TOPOMARE_MERGIN_WORKER_INSTANCE_ID}" =~ ^[a-z0-9][a-z0-9._-]{0,127}$ ]] || \
  die 'TOPOMARE_MERGIN_WORKER_INSTANCE_ID is invalid'
[[ "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID}" =~ ^[a-z0-9][a-z0-9._-]{0,127}$ ]] || \
  die 'TOPOMARE_MERGIN_ATTACHMENT_WORKER_INSTANCE_ID is invalid'

node --input-type=module - \
  "${TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_ORIGIN}" "${MERGIN_PUBLIC_ORIGIN}" <<'NODE'
const [gatewayValue, merginValue] = process.argv.slice(2);
const gateway = new URL(gatewayValue);
if (gateway.protocol !== "https:" || gateway.username || gateway.password ||
    gatewayValue !== gateway.origin || gateway.pathname !== "/" ||
    gateway.search || gateway.hash ||
    gateway.origin === new URL(merginValue).origin) {
  throw new Error("attachment gateway must be one distinct credential-free HTTPS origin");
}
NODE

assert_directory() {
  local path="$1" expected_uid="$2" expected_gid="$3"
  [[ "${path}" == /* && "${path}" != / && "${path}" != /var && "${path}" != /var/lib ]] || \
    die "unsafe persistent-data path: ${path}"
  [[ -d "${path}" && ! -L "${path}" ]] || die "persistent-data path must be a directory: ${path}"
  [[ "$(stat -c %u "${path}")" == "${expected_uid}" ]] || die "wrong owner for ${path}"
  [[ "$(stat -c %g "${path}")" == "${expected_gid}" ]] || die "wrong group for ${path}"
  local mode
  mode="$(stat -c %a "${path}")"
  [[ "${mode}" == 700 || "${mode}" == 750 ]] || die "${path} must use mode 0700 or 0750"
}

assert_secret() {
  local path="$1" expected_uid="$2"
  [[ "${path}" == /* ]] || die "secret path must be absolute: ${path}"
  [[ -f "${path}" && ! -L "${path}" ]] || die "secret must be a regular non-symlink: ${path}"
  [[ "$(stat -c %u "${path}")" == "${expected_uid}" ]] || die "wrong secret owner: ${path}"
  [[ "$(stat -c %a "${path}")" == 600 ]] || die "secret must use mode 0600: ${path}"
  [[ -s "${path}" ]] || die "secret is empty: ${path}"
}

assert_directory "${MERGIN_DATA_DIR}" "${MERGIN_BACKEND_UID}" "${MERGIN_BACKEND_DATA_GID}"
assert_directory "${MERGIN_POSTGRES_DATA_DIR}" "${MERGIN_POSTGRES_UID}" "${MERGIN_POSTGRES_GID}"
assert_directory "${MERGIN_REDIS_DATA_DIR}" "${MERGIN_REDIS_UID}" "${MERGIN_REDIS_GID}"

assert_secret "${MERGIN_DATABASE_PASSWORD_POSTGRES_FILE}" "${MERGIN_POSTGRES_UID}"
for path in \
  "${MERGIN_DATABASE_PASSWORD_BACKEND_FILE}" "${MERGIN_FLASK_SECRET_FILE}" \
  "${MERGIN_BEARER_SALT_FILE}" "${MERGIN_EMAIL_SALT_FILE}" \
  "${MERGIN_PASSWORD_SALT_FILE}" "${MERGIN_REDIS_PASSWORD_BACKEND_FILE}"; do
  assert_secret "${path}" "${MERGIN_BACKEND_UID}"
done
assert_secret "${MERGIN_REDIS_PASSWORD_REDIS_FILE}" "${MERGIN_REDIS_UID}"
assert_secret "${MERGIN_REDIS_ACL_FILE}" "${MERGIN_REDIS_UID}"
assert_secret "${TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE}" "${TOPOMARE_MERGIN_WORKER_UID}"
assert_secret "${MERGIN_READER_CREDENTIAL_FILE}" "${TOPOMARE_MERGIN_WORKER_UID}"
assert_secret "${TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_UID}"
assert_secret "${TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_UID}"
assert_secret "${TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_TOKEN_FILE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_UID}"

cmp --silent "${MERGIN_DATABASE_PASSWORD_POSTGRES_FILE}" \
  "${MERGIN_DATABASE_PASSWORD_BACKEND_FILE}" || die 'Mergin database password copies differ'
cmp --silent "${MERGIN_REDIS_PASSWORD_BACKEND_FILE}" \
  "${MERGIN_REDIS_PASSWORD_REDIS_FILE}" || die 'Mergin Redis password copies differ'

redis_password="$(<"${MERGIN_REDIS_PASSWORD_BACKEND_FILE}")"
[[ "${redis_password}" =~ ^[a-f0-9]{64}$ ]] || die 'Mergin Redis password must be 32 random bytes encoded as lowercase hex'
expected_acl="user default on >${redis_password} ~* +@all"
[[ "$(<"${MERGIN_REDIS_ACL_FILE}")" == "${expected_acl}" ]] || \
  die 'Mergin Redis ACL does not exactly match the backend password'
unset redis_password expected_acl

for path in "${MERGIN_DATABASE_PASSWORD_BACKEND_FILE}" "${MERGIN_FLASK_SECRET_FILE}" \
  "${MERGIN_BEARER_SALT_FILE}" "${MERGIN_EMAIL_SALT_FILE}" "${MERGIN_PASSWORD_SALT_FILE}"; do
  [[ "$(wc -c <"${path}")" -ge 33 ]] || die "secret is shorter than 32 bytes: ${path}"
done

node --input-type=module - \
  "${TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE}" "${MERGIN_READER_CREDENTIAL_FILE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_TOKEN_FILE}" <<'NODE'
import { readFileSync } from "node:fs";
const databaseUrl = new URL(readFileSync(process.argv[2], "utf8").trim());
if (databaseUrl.protocol !== "postgresql:" ||
    databaseUrl.username !== "topomare_mergin_worker" ||
    !databaseUrl.password || databaseUrl.hostname !== "database" ||
    databaseUrl.port !== "5432" || databaseUrl.pathname !== "/topomare" ||
    databaseUrl.search || databaseUrl.hash) {
  throw new Error("worker database URL must use only the dedicated topomare_mergin_worker login");
}
const credential = JSON.parse(readFileSync(process.argv[3], "utf8"));
if (Object.keys(credential).sort().join(",") !== "login,password" ||
    typeof credential.login !== "string" || !credential.login ||
    typeof credential.password !== "string" || credential.password.length < 32) {
  throw new Error("Mergin reader credential must contain only login and a strong password");
}
const attachmentDatabaseUrl = new URL(readFileSync(process.argv[4], "utf8").trim());
if (attachmentDatabaseUrl.protocol !== "postgresql:" ||
    attachmentDatabaseUrl.username !== "topomare_mergin_attachment_worker" ||
    !attachmentDatabaseUrl.password || attachmentDatabaseUrl.hostname !== "database" ||
    attachmentDatabaseUrl.port !== "5432" ||
    attachmentDatabaseUrl.pathname !== "/topomare" ||
    attachmentDatabaseUrl.searchParams.size !== 1 ||
    attachmentDatabaseUrl.searchParams.get("sslmode") !== "require" ||
    attachmentDatabaseUrl.hash) {
  throw new Error("attachment database URL must use only its dedicated login");
}
const attachmentCredential = JSON.parse(readFileSync(process.argv[5], "utf8"));
if (Object.keys(attachmentCredential).sort().join(",") !== "login,password" ||
    typeof attachmentCredential.login !== "string" || !attachmentCredential.login ||
    typeof attachmentCredential.password !== "string" ||
    attachmentCredential.password.length < 32) {
  throw new Error("attachment reader credential must contain only login and a strong password");
}
const gatewayToken = readFileSync(process.argv[6], "utf8").trim();
const values = [databaseUrl.password, credential.login, credential.password,
  attachmentDatabaseUrl.password, attachmentCredential.login,
  attachmentCredential.password, gatewayToken];
if (!/^[A-Za-z0-9._~-]{32,512}$/u.test(gatewayToken) ||
    new Set(values).size !== values.length) {
  throw new Error("intake, attachment, and gateway credentials must all be distinct");
}
NODE

private_paths=(
  "${TOPOMARE_MERGIN_WORKER_DATABASE_URL_FILE}"
  "${MERGIN_READER_CREDENTIAL_FILE}"
  "${TOPOMARE_MERGIN_ATTACHMENT_DATABASE_URL_FILE}"
  "${TOPOMARE_MERGIN_ATTACHMENT_READER_CREDENTIAL_FILE}"
  "${TOPOMARE_MERGIN_ATTACHMENT_GATEWAY_TOKEN_FILE}"
)
private_identities=()
for path in "${private_paths[@]}"; do
  private_identities+=("$(stat -Lc '%d:%i' -- "${path}")")
done
[[ "$(printf '%s\n' "${private_identities[@]}" | sort -u | wc -l)" -eq 5 ]] || \
  die 'intake and attachment private files must use distinct inodes and paths'

canonical_paths=(
  "$(readlink -f -- "${MERGIN_DATA_DIR}")"
  "$(readlink -f -- "${MERGIN_POSTGRES_DATA_DIR}")"
  "$(readlink -f -- "${MERGIN_REDIS_DATA_DIR}")"
)
[[ "$(printf '%s\n' "${canonical_paths[@]}" | sort -u | wc -l)" -eq 3 ]] || \
  die 'Mergin persistent-data directories must be distinct'

docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  --profile operator --profile polling --profile attachments config --quiet

printf '%s\n' 'Mergin production runtime contract validated.'
