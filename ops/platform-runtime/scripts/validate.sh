#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command docker
platform_require_command cmp
platform_require_command mktemp
platform_require_command node
platform_require_command stat
platform_require_command realpath
platform_load_env

test_disposable="${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}"
if [[ "${test_disposable}" != 1 && "${EUID}" -ne 0 ]]; then
  platform_die "production validation requires the narrowly scoped deployment root"
fi

required_images=(
  TOPOMARE_POSTGRES_IMAGE TOPOMARE_KEYCLOAK_IMAGE TOPOMARE_API_IMAGE
  TOPOMARE_OPERATOR_IMAGE TOPOMARE_HUB_WEB_IMAGE TOPOMARE_CATALOG_WEB_IMAGE
  TOPOMARE_ROCKDEV_WEB_IMAGE
)
for key in "${required_images[@]}"; do
  value="${!key:-}"
  [[ "${value}" =~ @sha256:[0-9a-f]{64}$ ]] || platform_die "${key} must use an immutable image digest"
  [[ "${value}" != *@sha256:0000000000000000000000000000000000000000000000000000000000000000 ]] ||
    platform_die "${key} still contains the example digest"
  [[ "${value}" != *example.invalid* ]] || platform_die "${key} still uses the reserved example registry"
done

for uid_key in TOPOMARE_POSTGRES_UID TOPOMARE_POSTGRES_GID TOPOMARE_KEYCLOAK_UID \
  TOPOMARE_KEYCLOAK_GID TOPOMARE_OPERATOR_UID TOPOMARE_OPERATOR_GID; do
  [[ "${!uid_key:-}" =~ ^[1-9][0-9]*$ ]] || platform_die "${uid_key} must be a positive numeric ID"
done

postgres_secrets=(
  TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE
  TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE
)
keycloak_secrets=(
  TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_RUNTIME_FILE
  TOPOMARE_KEYCLOAK_REALM_FILE
)
operator_secrets=(
  TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE
  TOPOMARE_OWNER_DATABASE_URL_FILE TOPOMARE_RUNTIME_DATABASE_URL_FILE
  TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE
)
for key in "${postgres_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_POSTGRES_UID}"
done
for key in "${keycloak_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_KEYCLOAK_UID}"
done
for key in "${operator_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_OPERATOR_UID}"
done
if [[ "${test_disposable}" != 1 ]]; then
  [[ "$(stat -c '%u' -- "${platform_runtime_env_file}")" == 0 ]] ||
    platform_die "production environment file must be root-owned"
  for key in "${postgres_secrets[@]}" "${keycloak_secrets[@]}" "${operator_secrets[@]}"; do
    parent="$(dirname -- "${!key}")"
    [[ -d "${parent}" && ! -L "${parent}" && "$(realpath -e -- "${parent}")" == "${parent}" ]] ||
      platform_die "secret parent must be an absolute non-symlink directory: ${parent}"
    [[ "$(stat -c '%u:%a' -- "${parent}")" == '0:700' ]] ||
      platform_die "secret parent must be root-owned mode 0700: ${parent}"
  done
  unset parent
fi
cmp --silent -- "${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE}" \
  "${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_RUNTIME_FILE}" ||
  platform_die "the separately owned Keycloak database password files differ"
cmp --silent -- "${TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE}" \
  "${TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE}" ||
  platform_die "the separately owned Postgres owner password files differ"

for password_file in \
  "${TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE}" \
  "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE}"; do
  password="$(<"${password_file}")"
  [[ "${password}" =~ ^[A-Za-z0-9_-]{32,256}$ ]] ||
    platform_die "database passwords must use 32-256 URL/pgpass-safe characters"
done
unset password

[[ "${TOPOMARE_OIDC_ISSUER:-}" == 'https://auth.topomare.de/realms/topomare' ]] ||
  platform_die "production issuer must be https://auth.topomare.de/realms/topomare"
[[ "${TOPOMARE_KEYCLOAK_ORIGIN:-}" == 'https://auth.topomare.de' ]] ||
  platform_die "production Keycloak origin must be https://auth.topomare.de"
[[ "${TOPOMARE_OIDC_ISSUER}" == "${TOPOMARE_KEYCLOAK_ORIGIN}/realms/topomare" ]] ||
  platform_die "OIDC issuer must be the Topomare realm below the Keycloak origin"
[[ "${TOPOMARE_HUB_ORIGIN:-}" == 'https://topomare.de' ]] || platform_die "unexpected hub origin"
[[ "${TOPOMARE_GALLERY_ORIGIN:-}" == 'https://gallery.topomare.de' ]] || platform_die "unexpected Gallery origin"
[[ "${TOPOMARE_CATALOG_ORIGIN:-}" == 'https://catalog.topomare.de' ]] || platform_die "unexpected Catalog origin"
[[ "${TOPOMARE_ROCKDEV_ORIGIN:-}" == 'https://rockdev.topomare.de' ]] || platform_die "unexpected Rockdev origin"
[[ "${TOPOMARE_OPERATOR_CONSOLE_ORIGIN:-}" == 'https://wabpconsole.topomare.de' ]] ||
  platform_die "unexpected operator-console canonical origin"
[[ "${TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN:-}" =~ ^https://[a-z0-9][a-z0-9.-]*\.ts\.net$ ]] ||
  platform_die "operator-console alternate must be one exact Tailscale origin"
[[ "${TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID:-}" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] ||
  platform_die "operator-console owner must be one canonical UUIDv4"
[[ "${TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID}" != 00000000-0000-4000-8000-000000000001 ]] ||
  platform_die "operator-console owner still uses the reserved placeholder UUID"

for url_key in TOPOMARE_ROCKDEV_MEDIA_GATEWAY_ORIGIN TOPOMARE_ROCKDEV_MERGIN_URL \
  TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE; do
  url="${!url_key:-}"
  [[ "${url}" == https://* && "${url}" != *example.invalid* && "${url}" != *.invalid* \
     && "${url}" != *.test/* && "${url}" != *'@'* ]] ||
    platform_die "${url_key} must be a non-reserved HTTPS URL"
done
unset url

[[ -d "${TOPOMARE_POSTGRES_DATA_DIR:-}" && ! -L "${TOPOMARE_POSTGRES_DATA_DIR}" ]] ||
  platform_die "Postgres data path must be a real directory"
canonical_data_dir="$(realpath -e -- "${TOPOMARE_POSTGRES_DATA_DIR}")"
if [[ "${test_disposable}" == 1 ]]; then
  [[ "${canonical_data_dir}" == /tmp/topomare-platform-runtime-test.*/* ]] ||
    platform_die "disposable Postgres data path is outside the exact test root"
else
  [[ "${canonical_data_dir}" == /var/lib/topomare/postgres || "${canonical_data_dir}" == /srv/topomare/postgres ]] ||
    platform_die "Postgres data path must be the approved dedicated directory"
fi
[[ "$(stat -c '%a' -- "${canonical_data_dir}")" == 700 ]] || platform_die "Postgres data path must have mode 0700"
if [[ "${test_disposable}" != 1 ]]; then
  [[ "$(stat -c '%u' -- "${canonical_data_dir}")" == "${TOPOMARE_POSTGRES_UID}" ]] ||
    platform_die "Postgres data path must be owned by TOPOMARE_POSTGRES_UID"
  [[ -s "${canonical_data_dir}/PG_VERSION" ]] ||
    platform_die "normal runtime validation requires an initialized Postgres cluster"
  [[ ! -e "${TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE}" ]] ||
    platform_die "Postgres initialization sentinel must be retired"
  [[ ! -e "${TOPOMARE_KEYCLOAK_BOOTSTRAP_ADMIN_PASSWORD_FILE}" ]] ||
    platform_die "temporary Keycloak bootstrap credential must be retired"
fi

registry="${TOPOMARE_APPLICATION_REGISTRY_FILE:-}"
[[ "${registry}" == /* && -f "${registry}" && ! -L "${registry}" ]] ||
  platform_die "application registry must be an absolute regular non-symlink"
platform_require_secret_file "${registry}" "${TOPOMARE_OPERATOR_UID}"
if [[ "${test_disposable}" != 1 ]]; then
  registry_parent="$(dirname -- "${registry}")"
  [[ -d "${registry_parent}" && ! -L "${registry_parent}" \
     && "$(realpath -e -- "${registry_parent}")" == "${registry_parent}" \
     && "$(stat -c '%u:%a' -- "${registry_parent}")" == '0:700' ]] ||
    platform_die "application registry parent must be root-owned mode 0700 and non-symlink"
fi

repository_root="$(cd -- "${platform_runtime_dir}/../.." && pwd)"
validation_dir="$(mktemp -d /tmp/topomare-platform-runtime-validate.XXXXXX)"
cleanup() { find "${validation_dir}" -depth -delete; }
trap cleanup EXIT
(
  cd -- "${repository_root}"
  node ops/keycloak/render-realm.mjs --output "${validation_dir}/realm.json" >/dev/null
)
cmp --silent -- "${validation_dir}/realm.json" "${TOPOMARE_KEYCLOAK_REALM_FILE}" ||
  platform_die "rendered Keycloak realm is stale for the current environment and secrets"
registry_sha="$(node "${platform_runtime_dir}/scripts/validate-release-inputs.mjs" \
  "${registry}" \
  "${TOPOMARE_OWNER_DATABASE_URL_FILE}" \
  "${TOPOMARE_RUNTIME_DATABASE_URL_FILE}" \
  "${TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE}" \
  "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}")"

rendered="$(platform_compose --profile operator config)"
[[ "${rendered}" != *'/var/run/docker.sock'* ]] || platform_die "runtime must not mount the Docker socket"
[[ "$(grep -c 'host_ip: 127.0.0.1' <<<"${rendered}")" -eq 6 ]] ||
  platform_die "all six runtime and management listeners must bind loopback"
[[ "$(grep -c 'published:' <<<"${rendered}")" -eq 6 ]] ||
  platform_die "runtime exposes an unexpected additional published port"
[[ "${rendered}" != *'create_host_path: true'* ]] ||
  platform_die "bind sources must never be created implicitly"
grep -q 'selinux: z' <<<"${rendered}" || platform_die "shared SELinux relabel policy is absent"
grep -q 'selinux: Z' <<<"${rendered}" || platform_die "private PGDATA SELinux relabel policy is absent"
grep -q 'no-new-privileges:true' <<<"${rendered}" || platform_die "no-new-privileges policy is absent"

cleanup
trap - EXIT
printf 'platform runtime target validated offline; registry SHA-256 %s; no service was started\n' "${registry_sha}"
