#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"
platform_ops_dir="$(cd -- "${platform_runtime_dir}/.." && pwd)"

platform_require_command chcon
platform_require_command docker
platform_require_command getenforce
platform_require_command realpath
platform_require_command stat
platform_load_env

[[ "${EUID}" -eq 0 ]] || platform_die "SELinux bind preparation requires the deployment root"
[[ "$(getenforce)" == Enforcing ]] || platform_die "the production runtime requires enforcing SELinux"
docker info --format '{{json .SecurityOptions}}' | grep -q 'name=selinux' ||
  platform_die "the container engine is not enforcing SELinux isolation"

test_disposable="${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}"
[[ "${test_disposable}" == 0 || "${test_disposable}" == 1 ]] ||
  platform_die "invalid disposable-test control"

if [[ "${test_disposable}" == 1 ]]; then
  test_root="$(dirname -- "${platform_runtime_env_file}")"
  test_root="$(realpath -e -- "${test_root}")"
  [[ "${test_root}" == /tmp/topomare-platform-runtime-startup-test.* ]] ||
    platform_die "disposable SELinux preparation is outside the exact startup-test root"
else
  [[ "$(stat -c '%u' -- "${platform_runtime_env_file}")" == 0 ]] ||
    platform_die "production environment file must be root-owned"
  test_root=''
fi

require_parent() {
  local path="$1"
  local parent canonical_parent
  parent="$(dirname -- "${path}")"
  [[ -d "${parent}" && ! -L "${parent}" ]] ||
    platform_die "bind-source parent must be a real directory: ${parent}"
  canonical_parent="$(realpath -e -- "${parent}")"
  [[ "${canonical_parent}" == "${parent}" ]] ||
    platform_die "bind-source parent must be canonical: ${parent}"
  if [[ "${test_disposable}" == 1 ]]; then
    [[ "${canonical_parent}" == "${test_root}" || "${canonical_parent}" == "${test_root}/"* ]] ||
      platform_die "disposable bind source is outside the exact startup-test root: ${path}"
  else
    [[ "$(stat -c '%u:%a' -- "${canonical_parent}")" == '0:700' ]] ||
      platform_die "bind-source parent must be root-owned mode 0700: ${canonical_parent}"
  fi
  printf '%s\n' "${canonical_parent}"
}

declare -a bind_sources=()
declare -a bind_parents=()
declare -A parent_seen=()

add_secret() {
  local key="$1"
  local expected_uid="$2"
  local path="${!key:-}"
  local parent
  [[ -n "${path}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${path}" "${expected_uid}"
  parent="$(require_parent "${path}")"
  bind_sources+=("${path}")
  if [[ -z "${parent_seen[${parent}]:-}" ]]; then
    bind_parents+=("${parent}")
    parent_seen["${parent}"]=1
  fi
}

add_optional_secret() {
  local key="$1"
  local expected_uid="$2"
  local path="${!key:-}"
  local parent
  [[ -n "${path}" ]] || platform_die "${key} is required"
  [[ -e "${path}" || -L "${path}" ]] || return 0
  platform_require_secret_file "${path}" "${expected_uid}"
  parent="$(require_parent "${path}")"
  bind_sources+=("${path}")
  if [[ -z "${parent_seen[${parent}]:-}" ]]; then
    bind_parents+=("${parent}")
    parent_seen["${parent}"]=1
  fi
}

for key in TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE \
  TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE \
  TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE \
  TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE; do
  add_secret "${key}" "${TOPOMARE_POSTGRES_UID}"
done
for key in TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_RUNTIME_FILE TOPOMARE_KEYCLOAK_REALM_FILE; do
  add_secret "${key}" "${TOPOMARE_KEYCLOAK_UID}"
done
add_optional_secret TOPOMARE_KEYCLOAK_BOOTSTRAP_ADMIN_PASSWORD_FILE "${TOPOMARE_KEYCLOAK_UID}"
for key in TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE TOPOMARE_OWNER_DATABASE_URL_FILE \
  TOPOMARE_RUNTIME_DATABASE_URL_FILE TOPOMARE_CATALOG_DATABASE_URL_FILE \
  TOPOMARE_APPLICATION_REGISTRY_FILE \
  TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE \
  TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE \
  TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE \
  TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE \
  TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE \
  TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE \
  TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE; do
  add_secret "${key}" "${TOPOMARE_OPERATOR_UID}"
done
for key in TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE \
  TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE; do
  add_secret "${key}" "${TOPOMARE_MEDIA_GATEWAY_UID}"
done
for key in TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE \
  TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE; do
  add_secret "${key}" "${TOPOMARE_MEDIA_RETENTION_WORKER_UID}"
done
add_optional_secret TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE "${TOPOMARE_POSTGRES_UID}"

data_dir="${TOPOMARE_POSTGRES_DATA_DIR:-}"
[[ -d "${data_dir}" && ! -L "${data_dir}" ]] || platform_die "Postgres data directory is invalid"
canonical_data_dir="$(realpath -e -- "${data_dir}")"
if [[ "${test_disposable}" == 1 ]]; then
  [[ "${canonical_data_dir}" == "${test_root}/postgres" ]] ||
    platform_die "disposable PGDATA is outside the exact startup-test root"
else
  [[ "${canonical_data_dir}" == /var/lib/topomare/postgres || "${canonical_data_dir}" == /srv/topomare/postgres ]] ||
    platform_die "Postgres data directory is outside the approved dedicated paths"
fi
[[ "$(stat -c '%u:%a' -- "${canonical_data_dir}")" == "${TOPOMARE_POSTGRES_UID}:700" ]] ||
  platform_die "Postgres data directory must be service-owned mode 0700"

media_data_dir="${TOPOMARE_MEDIA_GATEWAY_DATA_DIR:-}"
[[ -d "${media_data_dir}" && ! -L "${media_data_dir}" ]] ||
  platform_die "protected-media data directory is invalid"
canonical_media_data_dir="$(realpath -e -- "${media_data_dir}")"
if [[ "${test_disposable}" == 1 ]]; then
  [[ "${canonical_media_data_dir}" == "${test_root}/media" ]] ||
    platform_die "disposable protected-media data is outside the exact startup-test root"
else
  [[ "${canonical_media_data_dir}" == /var/lib/topomare/media || \
     "${canonical_media_data_dir}" == /srv/topomare/media ]] ||
    platform_die "protected-media data directory is outside the approved dedicated paths"
fi
[[ "$(stat -c '%u:%a' -- "${canonical_media_data_dir}")" == \
   "${TOPOMARE_MEDIA_GATEWAY_UID}:700" ]] ||
  platform_die "protected-media data directory must be service-owned mode 0700"

tracked_sources=(
  "${platform_runtime_dir}/postgres-init.sh"
  "${platform_runtime_dir}/provision-service-database-roles.sql"
  "${platform_runtime_dir}/provision-runtime-access.sql"
  "${platform_ops_dir}/media-retention-worker/provision-database-access.sql"
  "${platform_runtime_dir}/scripts/provision-media-retention-access.sh"
  "${platform_runtime_dir}/scripts/provision-service-database-roles.sh"
)
for path in "${tracked_sources[@]}"; do
  [[ -f "${path}" && ! -L "${path}" ]] || platform_die "tracked bind source is invalid: ${path}"
  [[ "$(realpath -e -- "${path}")" == "${path}" ]] ||
    platform_die "tracked bind source is not canonical: ${path}"
done

# Compose's long bind-mount API preserves create_host_path:false but does not
# reliably pass z/Z to the engine. Apply the shared container type explicitly;
# Unix ownership and mode remain the per-service confidentiality boundary.
chcon -R -t container_file_t -l s0 -- "${canonical_data_dir}"
chcon -R -t container_file_t -l s0 -- "${canonical_media_data_dir}"
chcon -t container_file_t -l s0 -- "${bind_parents[@]}" "${bind_sources[@]}" "${tracked_sources[@]}"

for path in "${canonical_data_dir}" "${canonical_media_data_dir}" "${bind_parents[@]}" \
  "${bind_sources[@]}" "${tracked_sources[@]}"; do
  context="$(stat -c '%C' -- "${path}")"
  [[ "${context}" == *:container_file_t:s0 ]] ||
    platform_die "SELinux bind context was not applied: ${path} (${context})"
done

printf 'SELinux contexts prepared for exact runtime bind sources\n'
