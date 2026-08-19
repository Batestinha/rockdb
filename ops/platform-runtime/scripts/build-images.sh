#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command docker
platform_require_command git
platform_require_command node
platform_load_env

node_image="${TOPOMARE_NODE_BUILD_IMAGE:-}"
nginx_image="${TOPOMARE_NGINX_BASE_IMAGE:-}"
[[ "${node_image}" =~ @sha256:[0-9a-f]{64}$ ]] || platform_die "TOPOMARE_NODE_BUILD_IMAGE must be digest pinned"
[[ "${nginx_image}" =~ @sha256:[0-9a-f]{64}$ ]] || platform_die "TOPOMARE_NGINX_BASE_IMAGE must be digest pinned"

repository_root="$(cd -- "${platform_runtime_dir}/../.." && pwd)"
dockerfile="${platform_runtime_dir}/Dockerfile"
[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] ||
  platform_die "production images must be built from a clean worktree"
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify HEAD^{tree})"
version="$(<"${platform_runtime_dir}/VERSION")"
node "${platform_runtime_dir}/scripts/validate-ghcr-images.mjs" build \
  "${TOPOMARE_API_BUILD_TAG:-}" \
  "${TOPOMARE_MEDIA_GATEWAY_BUILD_TAG:-}" \
  "${TOPOMARE_MEDIA_RETENTION_WORKER_BUILD_TAG:-}" \
  "${TOPOMARE_OPERATOR_BUILD_TAG:-}" \
  "${TOPOMARE_HUB_WEB_BUILD_TAG:-}" \
  "${TOPOMARE_CATALOG_WEB_BUILD_TAG:-}" \
  "${TOPOMARE_ROCKDEV_WEB_BUILD_TAG:-}"
results="$(mktemp /tmp/topomare-platform-build-results.XXXXXX)"
cleanup() { find "${results}" -delete; }
trap cleanup EXIT

common_args=(
  --file "${dockerfile}"
  --build-arg "TOPOMARE_NODE_BUILD_IMAGE=${node_image}"
  --build-arg "TOPOMARE_NGINX_BASE_IMAGE=${nginx_image}"
  --build-arg "VITE_DRAWPILE_EXTAUTH_GROUP=${TOPOMARE_DRAWPILE_EXTAUTH_GROUP}"
  --build-arg "VITE_ROCKDEV_MERGIN_URL=${TOPOMARE_ROCKDEV_MERGIN_URL}"
  --build-arg "VITE_ROCKDEV_DRAWPILE_CLIENT_URL=${TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL}"
  --build-arg "VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE=${TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE}"
  --build-arg "VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE=${TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE}"
  --build-arg "VITE_ROCKDEV_MAP_TILE_ATTRIBUTION=${TOPOMARE_ROCKDEV_MAP_TILE_ATTRIBUTION}"
)

api_tag=""
media_gateway_tag=""
media_retention_worker_tag=""
for specification in \
  "api:${TOPOMARE_API_BUILD_TAG:?set TOPOMARE_API_BUILD_TAG}" \
  "media-gateway:${TOPOMARE_MEDIA_GATEWAY_BUILD_TAG:?set TOPOMARE_MEDIA_GATEWAY_BUILD_TAG}" \
  "media-retention-worker:${TOPOMARE_MEDIA_RETENTION_WORKER_BUILD_TAG:?set TOPOMARE_MEDIA_RETENTION_WORKER_BUILD_TAG}" \
  "operator:${TOPOMARE_OPERATOR_BUILD_TAG:?set TOPOMARE_OPERATOR_BUILD_TAG}" \
  "hub-web:${TOPOMARE_HUB_WEB_BUILD_TAG:?set TOPOMARE_HUB_WEB_BUILD_TAG}" \
  "catalog-web:${TOPOMARE_CATALOG_WEB_BUILD_TAG:?set TOPOMARE_CATALOG_WEB_BUILD_TAG}" \
  "rockdev-web:${TOPOMARE_ROCKDEV_WEB_BUILD_TAG:?set TOPOMARE_ROCKDEV_WEB_BUILD_TAG}"; do
  target="${specification%%:*}"
  tag="${specification#*:}"
  [[ "${tag}" =~ ^[a-z0-9][a-z0-9./_-]*:[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] ||
    platform_die "invalid local build tag: ${tag}"
  docker buildx build "${common_args[@]}" --target "${target}" --tag "${tag}" --load "${repository_root}"
  image_result="$(docker image inspect --format '{{.Id}}{{"\t"}}{{.Size}}{{"\t"}}{{.Config.User}}' "${tag}")"
  printf '%s\t%s\t%s\n' "${target}" "${tag}" "${image_result}" >>"${results}"
  [[ "${target}" != api ]] || api_tag="${tag}"
  [[ "${target}" != media-gateway ]] || media_gateway_tag="${tag}"
  [[ "${target}" != media-retention-worker ]] || media_retention_worker_tag="${tag}"
done

[[ -n "${api_tag}" ]] || platform_die "API image was not built"
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --entrypoint node \
  "${api_tag}" --input-type=module --eval '
    const [worker, decoder] = await Promise.all([
      import("@topomare/mergin-attachment-worker"),
      import("@topomare/pixel-decoder"),
    ]);
    await decoder.verifyPixelDecoderKnownAnswer();
    if (process.getuid() !== 10001 || process.getgid() !== 10001
      || typeof worker.MerginAttachmentWorker !== "function") process.exit(1);
  '
[[ -n "${media_gateway_tag}" ]] || platform_die "media gateway image was not built"
decoder_output="$(docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --entrypoint node "${media_gateway_tag}" \
  services/media-gateway/dist/print-decoder-digest.js)"
decoder_digest="${decoder_output%% *}"
[[ "${decoder_digest}" =~ ^[a-f0-9]{64}$ ]] ||
  platform_die "media gateway image returned an invalid decoder digest"
[[ -n "${media_retention_worker_tag}" ]] || platform_die "media retention worker image was not built"
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --entrypoint node \
  "${media_retention_worker_tag}" --input-type=module --eval '
    const [{ MediaCleanupClaimSchema }, worker, database, gateway] = await Promise.all([
      import("./packages/contracts/dist/index.js"),
      import("./services/media-retention-worker/dist/worker.js"),
      import("./services/media-retention-worker/dist/database.js"),
      import("./services/media-retention-worker/dist/gateway.js")
    ]);
    if (process.getuid() !== 10003 || process.getgid() !== 10003
      || typeof MediaCleanupClaimSchema?.safeParse !== "function"
      || typeof worker.MediaRetentionWorker !== "function"
      || typeof database.MediaRetentionDatabase !== "function"
      || typeof gateway.MediaRetentionGatewayClient !== "function") process.exit(1);
  '

node "${platform_runtime_dir}/scripts/write-build-manifest.mjs" \
  "${TOPOMARE_BUILD_MANIFEST_FILE:?set TOPOMARE_BUILD_MANIFEST_FILE}" \
  "${results}" "${source_commit}" "${source_tree}" "${version}" "${node_image}" "${nginx_image}" \
  "${decoder_digest}"
unset api_tag decoder_output decoder_digest media_gateway_tag media_retention_worker_tag
cleanup
trap - EXIT
printf 'images built locally and recorded; push them and put immutable RepoDigests in the deploy environment\n'
