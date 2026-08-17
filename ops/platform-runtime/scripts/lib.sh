#!/usr/bin/env bash
set -Eeuo pipefail

platform_runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
platform_runtime_env_file="${TOPOMARE_PLATFORM_ENV_FILE:-${platform_runtime_dir}/.env}"

platform_die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

platform_require_command() {
  command -v "$1" >/dev/null 2>&1 || platform_die "required command is unavailable: $1"
}

platform_load_env() {
  [[ -f "${platform_runtime_env_file}" && ! -L "${platform_runtime_env_file}" ]] ||
    platform_die "environment must be a regular non-symlink: ${platform_runtime_env_file}"
  [[ "$(stat -c '%a' -- "${platform_runtime_env_file}")" == 600 ]] ||
    platform_die "environment must have mode 0600"

  local line key value line_number=0
  local example_file="${platform_runtime_dir}/.env.example"
  declare -A seen=()
  declare -A allowed=()
  [[ -f "${example_file}" && ! -L "${example_file}" ]] ||
    platform_die "tracked environment contract is unavailable"
  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ -z "${line}" || "${line}" == \#* || "${line}" != *=* ]] && continue
    key="${line%%=*}"
    [[ "${key}" =~ ^[A-Z][A-Z0-9_]*$ ]] || platform_die "tracked environment contract is invalid"
    allowed["${key}"]=1
  done <"${example_file}"

  while IFS= read -r line || [[ -n "${line}" ]]; do
    ((line_number += 1))
    [[ -z "${line}" || "${line}" == \#* ]] && continue
    [[ "${line}" == *=* ]] || platform_die "invalid environment line ${line_number}"
    key="${line%%=*}"
    value="${line#*=}"
    [[ "${key}" =~ ^[A-Z][A-Z0-9_]*$ ]] || platform_die "invalid environment key on line ${line_number}"
    [[ -n "${allowed[${key}]:-}" ]] || platform_die "unknown environment key: ${key}"
    [[ "${key}" != TOPOMARE_RUNTIME_TEST_* ]] || platform_die "test controls cannot be loaded from the environment file"
    [[ -z "${seen[${key}]:-}" ]] || platform_die "duplicate environment key: ${key}"
    [[ "${value}" != *'$('* && "${value}" != *'`'* && "${value}" != *'${'* ]] ||
      platform_die "environment interpolation and commands are forbidden: ${key}"
    seen["${key}"]=1
    printf -v "${key}" '%s' "${value}"
    export "${key}"
  done <"${platform_runtime_env_file}"
}

platform_require_secret_file() {
  local path="$1"
  local expected_uid="$2"
  [[ "${path}" == /* ]] || platform_die "secret path must be absolute: ${path}"
  [[ -f "${path}" && ! -L "${path}" ]] || platform_die "secret must be a regular non-symlink: ${path}"
  [[ "$(stat -c '%a' -- "${path}")" == 600 ]] || platform_die "secret must have mode 0600: ${path}"
  [[ "$(stat -c '%u' -- "${path}")" == "${expected_uid}" ]] ||
    platform_die "secret has the wrong numeric owner: ${path}"
  [[ -s "${path}" ]] || platform_die "secret must not be empty: ${path}"
}

platform_compose() {
  docker compose --env-file "${platform_runtime_env_file}" --file "${platform_runtime_dir}/compose.yaml" "$@"
}
