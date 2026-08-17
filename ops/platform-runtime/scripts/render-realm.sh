#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command node
platform_load_env

repository_root="$(cd -- "${platform_runtime_dir}/../.." && pwd)"
output="${TOPOMARE_KEYCLOAK_REALM_FILE:-}"
[[ "${output}" == /* ]] || platform_die "TOPOMARE_KEYCLOAK_REALM_FILE must be absolute"
[[ ! -L "${output}" ]] || platform_die "refusing a symlink realm output"

mkdir -p -- "$(dirname -- "${output}")"
(
  cd -- "${repository_root}"
  node ops/keycloak/render-realm.mjs --output "${output}"
)
chown "${TOPOMARE_KEYCLOAK_UID}:${TOPOMARE_KEYCLOAK_GID}" "${output}"
chmod 0600 "${output}"
platform_require_secret_file "${output}" "${TOPOMARE_KEYCLOAK_UID}"
node "${repository_root}/ops/keycloak/validate-realm.mjs" >/dev/null
printf 'rendered and validated the secret-bearing Keycloak realm: %s\n' "${output}"
