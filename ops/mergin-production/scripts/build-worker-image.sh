#!/usr/bin/env bash
set -Eeuo pipefail

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
env_file="${TOPOMARE_MERGIN_ENV_FILE:-${runtime_dir}/.env}"

[[ -f "${env_file}" ]] || {
  printf 'error: Mergin environment file not found: %s\n' "${env_file}" >&2
  exit 1
}

set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

[[ "${TOPOMARE_NODE_BUILD_IMAGE:-}" =~ ^[^[:space:]@]+@sha256:[a-f0-9]{64}$ ]] || {
  printf '%s\n' 'error: TOPOMARE_NODE_BUILD_IMAGE must be digest-pinned' >&2
  exit 1
}
[[ "${TOPOMARE_MERGIN_WORKER_BUILD_TAG:-}" =~ ^[^[:space:]@]+:[^[:space:]@]+$ ]] || {
  printf '%s\n' 'error: TOPOMARE_MERGIN_WORKER_BUILD_TAG must be an explicit local build tag' >&2
  exit 1
}

docker build \
  --file "${runtime_dir}/Dockerfile.worker" \
  --target mergin-intake-worker \
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${TOPOMARE_NODE_BUILD_IMAGE}" \
  --tag "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" \
  "${repository_root}"

printf 'built worker candidate: %s\n' "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}"
printf '%s\n' 'Push it to the release registry, record its immutable digest, and replace TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE before deployment.'
