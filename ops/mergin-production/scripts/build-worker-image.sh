#!/usr/bin/env bash
set -Eeuo pipefail
set +x
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
env_file="${TOPOMARE_MERGIN_ENV_FILE:-${runtime_dir}/.env}"

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

for command in basename dirname docker git node realpath; do
  command -v "${command}" >/dev/null 2>&1 || die "required command is missing: ${command}"
done
docker buildx version >/dev/null 2>&1 || die 'Docker Buildx is required'

[[ -f "${env_file}" && ! -L "${env_file}" ]] ||
  die "Mergin environment file must be a regular non-symlink: ${env_file}"

set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

readonly expected_node_image='node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3'
[[ "${TOPOMARE_NODE_BUILD_IMAGE:-}" == "${expected_node_image}" ]] ||
  die 'TOPOMARE_NODE_BUILD_IMAGE differs from the reviewed immutable digest'

version="$(<"${runtime_dir}/VERSION")"
[[ "${version}" =~ ^[0-9]+\.[0-9]+\.[0-9]+-precutover\.[1-9][0-9]*$ ]] ||
  die 'Mergin worker VERSION is not an exact pre-cutover release version'
readonly expected_intake_tag="ghcr.io/batestinha/topomare-mergin-intake-worker:${version}"
readonly expected_attachment_tag="ghcr.io/batestinha/topomare-mergin-attachment-worker:${version}"
[[ "${TOPOMARE_MERGIN_WORKER_BUILD_TAG:-}" == "${expected_intake_tag}" ]] ||
  die 'intake worker build tag must use its dedicated GHCR package and exact VERSION'
[[ "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG:-}" == "${expected_attachment_tag}" ]] ||
  die 'attachment worker build tag must use its dedicated GHCR package and exact VERSION'
[[ "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" != "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}" ]] ||
  die 'worker build tags must be distinct'

build_manifest="${TOPOMARE_MERGIN_WORKER_BUILD_MANIFEST_FILE:-}"
[[ "${build_manifest}" == /* ]] || die 'worker build manifest path must be absolute'
[[ ! -e "${build_manifest}" && ! -L "${build_manifest}" ]] ||
  die 'worker build manifest already exists; release evidence is no-overwrite'
[[ -d "$(dirname -- "${build_manifest}")" && ! -L "$(dirname -- "${build_manifest}")" ]] ||
  die 'worker build manifest parent must be an existing non-symlink directory'
build_manifest_parent="$(realpath --canonicalize-existing -- "$(dirname -- "${build_manifest}")")"
[[ "${build_manifest}" == "${build_manifest_parent}/$(basename -- "${build_manifest}")" ]] ||
  die 'worker build manifest path must be normalized and must not traverse aliases'
case "${build_manifest}" in
  "${repository_root}"|"${repository_root}/"*)
    die 'worker build manifest must remain outside the source checkout'
    ;;
esac

[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] ||
  die 'production worker images require an exact clean worktree'
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify 'HEAD^{tree}')"
results="$(mktemp /tmp/topomare-mergin-worker-build.XXXXXXXX)"
cleanup() { find "${results}" -delete; }
trap cleanup EXIT

docker buildx build \
  --file "${runtime_dir}/Dockerfile.worker" \
  --target mergin-intake-worker \
  --platform linux/amd64 \
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${TOPOMARE_NODE_BUILD_IMAGE}" \
  --build-arg "TOPOMARE_SOURCE_COMMIT=${source_commit}" \
  --build-arg "TOPOMARE_SOURCE_TREE=${source_tree}" \
  --build-arg "TOPOMARE_RELEASE_VERSION=${version}" \
  --tag "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" \
  --load \
  "${repository_root}"

docker buildx build \
  --file "${runtime_dir}/Dockerfile.worker" \
  --target mergin-attachment-worker \
  --platform linux/amd64 \
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${TOPOMARE_NODE_BUILD_IMAGE}" \
  --build-arg "TOPOMARE_SOURCE_COMMIT=${source_commit}" \
  --build-arg "TOPOMARE_SOURCE_TREE=${source_tree}" \
  --build-arg "TOPOMARE_RELEASE_VERSION=${version}" \
  --tag "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}" \
  --load \
  "${repository_root}"

for specification in \
  "mergin-intake-worker:${TOPOMARE_MERGIN_WORKER_BUILD_TAG}:10001:10001" \
  "mergin-attachment-worker:${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}:10002:10002"; do
  target="${specification%%:*}"
  remainder="${specification#*:}"
  expected_user="${remainder##*:}"
  remainder="${remainder%:*}"
  expected_user="${remainder##*:}:${expected_user}"
  tag="${remainder%:*}"
  image_result="$(docker image inspect --format \
    '{{.Id}}{{"\t"}}{{.Size}}{{"\t"}}{{.Config.User}}{{"\t"}}{{.Os}}{{"\t"}}{{.Architecture}}{{"\t"}}{{index .Config.Labels "org.opencontainers.image.revision"}}{{"\t"}}{{index .Config.Labels "io.topomare.source.tree"}}{{"\t"}}{{index .Config.Labels "org.opencontainers.image.version"}}{{"\t"}}{{index .Config.Labels "io.topomare.worker.target"}}' \
    "${tag}")"
  IFS=$'\t' read -r image_id image_size image_user image_os image_architecture \
    image_commit image_tree image_version image_target <<<"${image_result}"
  [[ "${image_id}" =~ ^sha256:[a-f0-9]{64}$ && "${image_size}" =~ ^[1-9][0-9]*$ ]] ||
    die "${target} returned an invalid local image identity"
  [[ "${image_user}" == "${expected_user}" ]] ||
    die "${target} has unexpected runtime user ${image_user}"
  [[ "${image_os}/${image_architecture}" == 'linux/amd64' ]] ||
    die "${target} is not the exact linux/amd64 image"
  [[ "${image_commit}" == "${source_commit}" && "${image_tree}" == "${source_tree}" &&
    "${image_version}" == "${version}" && "${image_target}" == "${target}" ]] ||
    die "${target} does not carry the exact source/VERSION build labels"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "${target}" "${tag}" "${image_id}" "${image_size}" "${image_user}" \
    "${image_os}" "${image_architecture}" "${image_commit}" "${image_tree}" \
    "${image_version}" "${image_target}" >>"${results}"
done

[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" &&
  "$(git -C "${repository_root}" rev-parse --verify HEAD)" == "${source_commit}" &&
  "$(git -C "${repository_root}" rev-parse --verify 'HEAD^{tree}')" == "${source_tree}" ]] ||
  die 'source checkout changed while worker images were built'

node "${runtime_dir}/scripts/write-worker-build-manifest.mjs" \
  "${build_manifest}" "${repository_root}" "${source_commit}" "${source_tree}" \
  "${version}" "${TOPOMARE_NODE_BUILD_IMAGE}" "${results}"
cleanup
trap - EXIT

printf 'built worker candidate: %s\n' "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}"
printf 'built attachment worker candidate: %s\n' "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}"
printf 'retained no-overwrite build manifest: %s\n' "${build_manifest}"
printf '%s\n' 'Publication remains blocked until the authenticated remote-absence, serial-push, digest-equality, and private-package gate passes.'
