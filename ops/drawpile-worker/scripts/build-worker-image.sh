#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"
drawpile_worker_require_command docker
drawpile_worker_require_command git
drawpile_worker_require_command node
drawpile_worker_load_env

repository_root="$(cd -- "${drawpile_worker_runtime_dir}/../.." && pwd)"
[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] ||
  drawpile_worker_die 'production worker images must be built from a clean worktree'
expected_node_image='node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3'
[[ "${TOPOMARE_NODE_BUILD_IMAGE:-}" == "${expected_node_image}" ]] ||
  drawpile_worker_die 'TOPOMARE_NODE_BUILD_IMAGE differs from the reviewed immutable digest'
[[ "${TOPOMARE_DRAWPILE_WORKER_BUILD_TAG:-}" =~ ^[^[:space:]@]+:[^[:space:]@]+$ ]] ||
  drawpile_worker_die 'worker build tag must be explicit'
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify HEAD^{tree})"
version="$(<"${drawpile_worker_runtime_dir}/VERSION")"

docker buildx build \
  --file "${drawpile_worker_runtime_dir}/Dockerfile.worker" \
  --target drawpile-outbox-worker \
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${TOPOMARE_NODE_BUILD_IMAGE}" \
  --tag "${TOPOMARE_DRAWPILE_WORKER_BUILD_TAG}" \
  --load "${repository_root}"

image_result="$(docker image inspect --format '{{.Id}} {{.Size}} {{.Config.User}}' \
  "${TOPOMARE_DRAWPILE_WORKER_BUILD_TAG}")"
read -r image_id image_size image_user <<<"${image_result}"
node "${script_dir}/write-build-manifest.mjs" \
  "${TOPOMARE_DRAWPILE_WORKER_BUILD_MANIFEST_FILE:?set build manifest output}" \
  "${source_commit}" "${source_tree}" "${version}" "${TOPOMARE_NODE_BUILD_IMAGE}" \
  "${TOPOMARE_DRAWPILE_WORKER_BUILD_TAG}" "${image_id}" "${image_size}" "${image_user}"
printf '%s\n' "${image_result}"
printf '%s\n' 'Push the candidate, record its immutable registry digest, and replace TOPOMARE_DRAWPILE_WORKER_IMAGE before deployment.'
