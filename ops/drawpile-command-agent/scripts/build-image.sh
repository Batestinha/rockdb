#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
expected_node_image='node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32'
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify HEAD^{tree})"

[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] || {
  echo 'command-agent image builds require a clean source tree' >&2
  exit 1
}
[[ "${TOPOMARE_NODE_IMAGE:-}" == "${expected_node_image}" ]] || {
  echo 'Node image differs from the reviewed immutable digest' >&2
  exit 1
}
[[ "${TOPOMARE_DRAWPILE_NATIVE_IMAGE:-}" =~ ^[^[:space:]@]+@sha256:[a-f0-9]{64}$ ]] || {
  echo 'native companion image must be one immutable registry digest' >&2
  exit 1
}
[[ ! "${TOPOMARE_DRAWPILE_NATIVE_IMAGE}" =~ @sha256:0{64}$ ]] || {
  echo 'native companion release digest remains unpinned' >&2
  exit 1
}
[[ "${TOPOMARE_DRAWPILE_SERVER_IMAGE:-}" =~ ^[^[:space:]@]+@sha256:[a-f0-9]{64}$ ]] || {
  echo 'Drawpile durable-sync server image must be one immutable registry digest' >&2
  exit 1
}
[[ ! "${TOPOMARE_DRAWPILE_SERVER_IMAGE}" =~ @sha256:0{64}$ ]] || {
  echo 'Drawpile durable-sync server release digest remains unpinned' >&2
  exit 1
}
[[ "${TOPOMARE_DRAWPILE_SERVER_SOURCE_COMMIT:-}" =~ ^[a-f0-9]{40}$ && \
   ! "${TOPOMARE_DRAWPILE_SERVER_SOURCE_COMMIT}" =~ ^0{40}$ ]] || {
  echo 'Drawpile durable-sync server source commit remains unpinned' >&2
  exit 1
}
[[ "${TOPOMARE_DRAWPILE_SERVER_SOURCE_TREE:-}" =~ ^[a-f0-9]{40}$ && \
   ! "${TOPOMARE_DRAWPILE_SERVER_SOURCE_TREE}" =~ ^0{40}$ ]] || {
  echo 'Drawpile durable-sync server source tree remains unpinned' >&2
  exit 1
}
[[ "${TOPOMARE_DRAWPILE_AGENT_BUILD_TAG:-}" =~ ^[^[:space:]@]+:[^[:space:]@]+$ ]] || {
  echo 'candidate build tag must be explicit' >&2
  exit 1
}
[[ -n "${TOPOMARE_DRAWPILE_AGENT_BUILD_MANIFEST_FILE:-}" ]] || {
  echo 'set the absolute candidate build-manifest output path' >&2
  exit 1
}

docker buildx build \
  --file "${runtime_dir}/Dockerfile" \
  --target drawpile-command-agent \
  --build-arg "TOPOMARE_NODE_IMAGE=${TOPOMARE_NODE_IMAGE}" \
  --build-arg "TOPOMARE_DRAWPILE_NATIVE_IMAGE=${TOPOMARE_DRAWPILE_NATIVE_IMAGE}" \
  --tag "${TOPOMARE_DRAWPILE_AGENT_BUILD_TAG}" \
  --load "${repository_root}"

[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] || {
  echo 'source tree changed during the command-agent image build' >&2
  exit 1
}
[[ "$(git -C "${repository_root}" rev-parse --verify HEAD)" == "${source_commit}" ]] || {
  echo 'source commit changed during the command-agent image build' >&2
  exit 1
}
[[ "$(git -C "${repository_root}" rev-parse --verify HEAD^{tree})" == "${source_tree}" ]] || {
  echo 'source tree changed during the command-agent image build' >&2
  exit 1
}

read -r image_id image_size image_user < <(
  docker image inspect --format '{{.Id}} {{.Size}} {{.Config.User}}' \
    "${TOPOMARE_DRAWPILE_AGENT_BUILD_TAG}"
)
node "${runtime_dir}/scripts/write-build-manifest.mjs" \
  "${TOPOMARE_DRAWPILE_AGENT_BUILD_MANIFEST_FILE}" \
  "${source_commit}" \
  "${source_tree}" \
  "$(<"${runtime_dir}/VERSION")" \
  "${TOPOMARE_NODE_IMAGE}" "${TOPOMARE_DRAWPILE_NATIVE_IMAGE}" \
  "${TOPOMARE_DRAWPILE_SERVER_IMAGE}" \
  "${TOPOMARE_DRAWPILE_SERVER_SOURCE_COMMIT}" \
  "${TOPOMARE_DRAWPILE_SERVER_SOURCE_TREE}" \
  "${TOPOMARE_DRAWPILE_AGENT_BUILD_TAG}" "${image_id}" "${image_size}" "${image_user}"
printf '%s\n' \
  'Candidate image built and recorded. RELEASE REMAINS BLOCKED pending exact native and durable-sync server pins plus coordinated rehearsal.'
