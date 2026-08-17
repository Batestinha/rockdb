#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

offline=0
if (( $# > 1 )); then
  drawpile_worker_die 'usage: validate.sh [--offline]'
elif (( $# == 1 )); then
  [[ "$1" == --offline ]] || drawpile_worker_die 'usage: validate.sh [--offline]'
  offline=1
fi

drawpile_worker_require_command docker
drawpile_worker_require_command git
drawpile_worker_require_command node
drawpile_worker_require_command stat
drawpile_worker_load_env

test_disposable="${TOPOMARE_DRAWPILE_WORKER_TEST_DISPOSABLE:-0}"
if [[ "${test_disposable}" != 1 && "${EUID}" -ne 0 ]]; then
  drawpile_worker_die 'production validation requires the narrowly scoped deployment root'
fi
[[ "$(<"${drawpile_worker_runtime_dir}/VERSION")" == '1.0.0-precutover.1' ]] ||
  drawpile_worker_die 'worker target VERSION drifted'

for key in TOPOMARE_DRAWPILE_WORKER_UID TOPOMARE_DRAWPILE_WORKER_GID; do
  [[ "${!key:-}" =~ ^[1-9][0-9]*$ ]] || drawpile_worker_die "${key} must be a positive numeric ID"
done
if [[ "${test_disposable}" != 1 ]]; then
  [[ "$(stat -c '%u' -- "${drawpile_worker_env_file}")" == 0 ]] ||
    drawpile_worker_die 'production environment must be root-owned'
fi

node "${script_dir}/validate-inputs.mjs" >/dev/null
repository_root="$(cd -- "${drawpile_worker_runtime_dir}/../.." && pwd)"
if [[ "${test_disposable}" != 1 ]]; then
  [[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] ||
    drawpile_worker_die 'production validation requires the exact clean source tree'
fi
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify HEAD^{tree})"
version="$(<"${drawpile_worker_runtime_dir}/VERSION")"
provenance_arguments=(
  "${TOPOMARE_DRAWPILE_WORKER_BUILD_MANIFEST_FILE:?set build manifest file}"
  "${source_commit}"
  "${source_tree}"
  "${version}"
  "${TOPOMARE_NODE_BUILD_IMAGE}"
  "${TOPOMARE_DRAWPILE_WORKER_BUILD_TAG}"
)
node "${script_dir}/validate-build-manifest.mjs" "${provenance_arguments[@]}"
model="$(mktemp /tmp/topomare-drawpile-worker-compose.XXXXXX)"
cleanup() { find "${model}" -delete; }
trap cleanup EXIT
drawpile_worker_compose config --format json >"${model}"
node "${script_dir}/validate-compose.mjs" "${model}"
cleanup
trap - EXIT

if (( offline == 0 )); then
  image_result="$(mktemp /tmp/topomare-drawpile-worker-image.XXXXXX)"
  trap 'find "${image_result}" -delete' EXIT
  docker image inspect --format '{{.Id}} {{.Size}} {{.Config.User}}' \
    "${TOPOMARE_DRAWPILE_WORKER_IMAGE}" >"${image_result}"
  node "${script_dir}/validate-build-manifest.mjs" \
    "${provenance_arguments[@]}" "${image_result}"
  find "${image_result}" -delete
  trap - EXIT
  network_model="$(mktemp /tmp/topomare-drawpile-worker-networks.XXXXXX)"
  trap 'find "${network_model}" -delete' EXIT
  docker network inspect \
    "${TOPOMARE_PLATFORM_NETWORK}" \
    "${TOPOMARE_DRAWPILE_COMMAND_AGENT_NETWORK}" \
    "${TOPOMARE_DRAWPILE_MEDIA_GATEWAY_NETWORK}" >"${network_model}"
  node "${script_dir}/validate-networks.mjs" "${network_model}"
  find "${network_model}" -delete
  trap - EXIT
  TOPOMARE_DRAWPILE_WORKER_SMOKE_IMAGE="${TOPOMARE_DRAWPILE_WORKER_IMAGE}" \
    "${script_dir}/smoke-worker-image.sh"
fi
printf 'Drawpile outbox worker target validated%s; no service was started\n' \
  "$([[ "${offline}" == 1 ]] && printf ' offline')"
