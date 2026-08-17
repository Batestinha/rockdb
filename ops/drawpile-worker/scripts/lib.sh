#!/usr/bin/env bash

export LC_ALL=C

drawpile_worker_runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
drawpile_worker_env_file="${TOPOMARE_DRAWPILE_WORKER_ENV_FILE:-${drawpile_worker_runtime_dir}/.env}"

drawpile_worker_die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

drawpile_worker_require_command() {
  command -v "$1" >/dev/null 2>&1 || drawpile_worker_die "required command is unavailable: $1"
}

drawpile_worker_load_env() {
  [[ -f "${drawpile_worker_env_file}" && ! -L "${drawpile_worker_env_file}" ]] ||
    drawpile_worker_die "environment must be a regular non-symlink: ${drawpile_worker_env_file}"
  [[ "$(stat -c '%a' -- "${drawpile_worker_env_file}")" == 600 ]] ||
    drawpile_worker_die "environment must have mode 0600"

  local line key value line_number=0
  local example_file="${drawpile_worker_runtime_dir}/.env.example"
  declare -A allowed=()
  declare -A seen=()
  while IFS= read -r line || [[ -n "${line}" ]]; do
    [[ -z "${line}" || "${line}" == \#* || "${line}" != *=* ]] && continue
    key="${line%%=*}"
    [[ "${key}" =~ ^[A-Z][A-Z0-9_]*$ ]] || drawpile_worker_die "tracked environment contract is invalid"
    allowed["${key}"]=1
  done <"${example_file}"

  while IFS= read -r line || [[ -n "${line}" ]]; do
    ((line_number += 1))
    [[ -z "${line}" || "${line}" == \#* ]] && continue
    [[ "${line}" == *=* ]] || drawpile_worker_die "invalid environment line ${line_number}"
    key="${line%%=*}"
    value="${line#*=}"
    [[ "${key}" =~ ^[A-Z][A-Z0-9_]*$ ]] || drawpile_worker_die "invalid environment key on line ${line_number}"
    [[ -n "${allowed[${key}]:-}" ]] || drawpile_worker_die "unknown environment key: ${key}"
    [[ -z "${seen[${key}]:-}" ]] || drawpile_worker_die "duplicate environment key: ${key}"
    [[ "${value}" != *'$('* && "${value}" != *'`'* && "${value}" != *'${'* ]] ||
      drawpile_worker_die "environment interpolation and commands are forbidden: ${key}"
    seen["${key}"]=1
    printf -v "${key}" '%s' "${value}"
    export "${key}"
  done <"${drawpile_worker_env_file}"
}

drawpile_worker_compose() {
  docker compose --env-file "${drawpile_worker_env_file}" \
    --file "${drawpile_worker_runtime_dir}/compose.yaml" "$@"
}
