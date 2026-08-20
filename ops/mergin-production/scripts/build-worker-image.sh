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
[[ "${TOPOMARE_MERGIN_WORKER_BUILD_TAG:-}" =~ \
  ^ghcr\.io/batestinha/topomare-mergin-intake-worker:[a-z0-9][a-z0-9._-]{0,127}$ ]] || {
  printf '%s\n' 'error: TOPOMARE_MERGIN_WORKER_BUILD_TAG must use the dedicated Batestinha GHCR package and an explicit tag' >&2
  exit 1
}
[[ "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG:-}" =~ \
  ^ghcr\.io/batestinha/topomare-mergin-attachment-worker:[a-z0-9][a-z0-9._-]{0,127}$ ]] || {
  printf '%s\n' 'error: TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG must use the dedicated Batestinha GHCR package and an explicit tag' >&2
  exit 1
}

docker build \
  --file "${runtime_dir}/Dockerfile.worker" \
  --target mergin-intake-worker \
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${TOPOMARE_NODE_BUILD_IMAGE}" \
  --tag "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" \
  "${repository_root}"

docker build \
  --file "${runtime_dir}/Dockerfile.worker" \
  --target mergin-attachment-worker \
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${TOPOMARE_NODE_BUILD_IMAGE}" \
  --tag "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}" \
  "${repository_root}"

printf 'built worker candidate: %s\n' "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}"
printf 'built attachment worker candidate: %s\n' "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}"
printf '%s\n' 'Push both to the release registry, record immutable digests, and replace both worker image variables before deployment.'
