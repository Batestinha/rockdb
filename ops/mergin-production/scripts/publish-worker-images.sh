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

for command in awk basename curl dirname docker find git mkdir mktemp node realpath sed sha256sum stat tail touch wc; do
  command -v "${command}" >/dev/null 2>&1 || die "required command is missing: ${command}"
done
docker buildx version >/dev/null 2>&1 || die 'Docker Buildx is required'
[[ -f "${env_file}" && ! -L "${env_file}" ]] ||
  die "Mergin environment file must be a regular non-symlink: ${env_file}"

set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

version="$(<"${runtime_dir}/VERSION")"
readonly expected_node_image='node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3'
readonly expected_intake_tag="ghcr.io/batestinha/topomare-mergin-intake-worker:${version}"
readonly expected_attachment_tag="ghcr.io/batestinha/topomare-mergin-attachment-worker:${version}"
[[ "${TOPOMARE_NODE_BUILD_IMAGE:-}" == "${expected_node_image}" ]] ||
  die 'TOPOMARE_NODE_BUILD_IMAGE differs from the reviewed immutable digest'
[[ "${TOPOMARE_MERGIN_WORKER_BUILD_TAG:-}" == "${expected_intake_tag}" ]] ||
  die 'intake build tag must be its dedicated GHCR package at exact VERSION'
[[ "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG:-}" == "${expected_attachment_tag}" ]] ||
  die 'attachment build tag must be its dedicated GHCR package at exact VERSION'

build_manifest="${TOPOMARE_MERGIN_WORKER_BUILD_MANIFEST_FILE:-}"
publication_receipt="${TOPOMARE_MERGIN_WORKER_PUBLICATION_RECEIPT_FILE:-}"
[[ "${build_manifest}" == /* && -f "${build_manifest}" && ! -L "${build_manifest}" ]] ||
  die 'worker build manifest must be an absolute regular non-symlink'
[[ "${publication_receipt}" == /* ]] || die 'worker publication receipt path must be absolute'
[[ ! -e "${publication_receipt}" && ! -L "${publication_receipt}" ]] ||
  die 'worker publication receipt already exists; release evidence is no-overwrite'
publication_parent="$(realpath --canonicalize-existing -- "$(dirname -- "${publication_receipt}")")"
[[ "${publication_receipt}" == "${publication_parent}/$(basename -- "${publication_receipt}")" ]] ||
  die 'worker publication receipt path must be normalized and must not traverse aliases'
case "${publication_receipt}" in
  "${repository_root}"|"${repository_root}/"*)
    die 'worker publication receipt must remain outside the source checkout'
    ;;
esac

[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" ]] ||
  die 'worker publication requires an exact clean worktree'
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify 'HEAD^{tree}')"

temporary_root="$(mktemp -d /tmp/topomare-mergin-worker-publish.XXXXXXXX)"
[[ "${temporary_root}" =~ ^/tmp/topomare-mergin-worker-publish\.[A-Za-z0-9]{8}$ &&
  -d "${temporary_root}" && ! -L "${temporary_root}" &&
  "$(stat -c '%a' "${temporary_root}")" == '700' ]] ||
  die 'could not create the private publication workspace'
docker_config="${temporary_root}/docker-config"
plan_file="${temporary_root}/plan.tsv"
result_file="${temporary_root}/publication.tsv"
mkdir -m 0700 -- "${docker_config}"
touch "${result_file}"

ghcr_token=''
cleanup() {
  local status=$?
  ghcr_token=''
  unset ghcr_token DOCKER_CONFIG
  case "${temporary_root}" in
    /tmp/topomare-mergin-worker-publish.[A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9][A-Za-z0-9])
      find "${temporary_root}" -depth -delete || status=1
      ;;
    *)
      printf 'error: refusing to remove unexpected publication workspace: %s\n' "${temporary_root}" >&2
      status=1
      ;;
  esac
  trap - EXIT
  exit "${status}"
}
trap cleanup EXIT

node "${runtime_dir}/scripts/verify-worker-release-evidence.mjs" plan \
  "${build_manifest}" "${repository_root}" "${source_commit}" "${source_tree}" \
  "${version}" "${TOPOMARE_NODE_BUILD_IMAGE}" \
  "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}" >"${plan_file}"
[[ "$(wc -l <"${plan_file}")" -eq 2 ]] || die 'worker build manifest did not yield exactly two publication targets'

inspect_local_candidate() {
  local target="$1" tag="$2" expected_image_id="$3" expected_size="$4"
  local expected_user="$6" platform="$7" expected_commit="$8" expected_tree="$9"
  local expected_version="${10}" expected_target="${11}" image_result
  if ! image_result="$(docker image inspect --format \
    '{{.Id}}{{"\t"}}{{.Size}}{{"\t"}}{{.Config.User}}{{"\t"}}{{.Os}}/{{.Architecture}}{{"\t"}}{{index .Config.Labels "org.opencontainers.image.revision"}}{{"\t"}}{{index .Config.Labels "io.topomare.source.tree"}}{{"\t"}}{{index .Config.Labels "org.opencontainers.image.version"}}{{"\t"}}{{index .Config.Labels "io.topomare.worker.target"}}' \
    "${tag}")"; then
    die "exact local candidate is unavailable: ${tag}"
  fi
  [[ "${image_result}" == \
    "${expected_image_id}"$'\t'"${expected_size}"$'\t'"${expected_user}"$'\t'"${platform}"$'\t'"${expected_commit}"$'\t'"${expected_tree}"$'\t'"${expected_version}"$'\t'"${expected_target}" ]] ||
    die "local ${target} no longer matches its build manifest"
}

while IFS=$'\t' read -r target tag expected_image_id expected_size repository expected_user platform \
  expected_commit expected_tree expected_version expected_target; do
  [[ -n "${target}" && -n "${tag}" && -n "${expected_image_id}" &&
    "${expected_size}" =~ ^[1-9][0-9]*$ && -n "${repository}" &&
    -n "${expected_user}" && "${platform}" == 'linux/amd64' ]] ||
    die 'worker publication plan is invalid'
  inspect_local_candidate "${target}" "${tag}" "${expected_image_id}" "${expected_size}" \
    "${repository}" "${expected_user}" "${platform}" "${expected_commit}" \
    "${expected_tree}" "${expected_version}" "${expected_target}"
done <"${plan_file}"

if [[ -t 0 ]]; then
  die 'provide the classic GHCR write:packages token on standard input'
fi
IFS= read -r ghcr_token || [[ -n "${ghcr_token}" ]] || die 'GHCR token input is empty'
unexpected_token_line=''
if IFS= read -r unexpected_token_line || [[ -n "${unexpected_token_line}" ]]; then
  die 'GHCR token input must contain exactly one line'
fi
[[ "${ghcr_token}" =~ ^[A-Za-z0-9_]{20,255}$ ]] || die 'GHCR token input has an invalid shape'

export DOCKER_CONFIG="${docker_config}"
if ! printf '%s' "${ghcr_token}" |
  docker login ghcr.io --username Batestinha --password-stdin \
    >"${temporary_root}/docker-login.stdout" 2>"${temporary_root}/docker-login.stderr"; then
  die 'GHCR authentication failed; no remote tag check or push was attempted'
fi

verify_github_token_scope() {
  local response headers status curl_status scopes
  response="${temporary_root}/github-user.json"
  headers="${temporary_root}/github-user.headers"
  set +e
  status="$({
    printf 'header = "Authorization: Bearer %s"\n' "${ghcr_token}"
    printf '%s\n' 'header = "Accept: application/vnd.github+json"'
    printf '%s\n' 'header = "X-GitHub-Api-Version: 2022-11-28"'
  } | curl --config - --silent --show-error --output "${response}" \
    --dump-header "${headers}" --write-out '%{http_code}' \
    'https://api.github.com/user')"
  curl_status=$?
  set -e
  (( curl_status == 0 )) || die 'network or TLS failure while checking the GitHub token scope'
  case "${status}" in
    200) ;;
    401) die 'GitHub token scope check returned HTTP 401' ;;
    403) die 'GitHub token scope check returned HTTP 403' ;;
    *) die "GitHub token scope check returned unexpected HTTP ${status}" ;;
  esac
  scopes="$(awk 'BEGIN { IGNORECASE=1 } /^X-OAuth-Scopes:/ {
    sub(/^[^:]+:[[:space:]]*/, ""); gsub("\\r", ""); print
  }' "${headers}" | tail -n 1)"
  node --input-type=module - "${response}" "${scopes}" <<'NODE'
import { readFileSync } from "node:fs";
const document = JSON.parse(readFileSync(process.argv[2], "utf8"));
const scopes = new Set(process.argv[3].split(",").map((value) => value.trim()).filter(Boolean));
if (String(document.login ?? "").toLowerCase() !== "batestinha" ||
    !scopes.has("write:packages") ||
    [...scopes].some((scope) => !new Set(["read:packages", "write:packages"]).has(scope))) {
  throw new Error("GHCR publication requires Batestinha's classic package-only token without repo or delete scope");
}
NODE
}

verify_github_token_scope

registry_bearer() {
  local package="$1" response status curl_status
  response="${docker_config}/registry-token-${package}.json"
  set +e
  status="$({
    printf 'user = "Batestinha:%s"\n' "${ghcr_token}"
    printf '%s\n' 'header = "Accept: application/json"'
  } | curl --config - --silent --show-error \
    --output "${response}" --write-out '%{http_code}' \
    "https://ghcr.io/token?service=ghcr.io&scope=repository%3Abatestinha%2F${package}%3Apull%2Cpush")"
  curl_status=$?
  set -e
  (( curl_status == 0 )) || die "network or TLS failure while obtaining registry authority for ${package}"
  case "${status}" in
    200) ;;
    401) die "GHCR rejected authentication for ${package} with HTTP 401" ;;
    403) die "GHCR denied package authority for ${package} with HTTP 403" ;;
    *) die "GHCR token service returned unexpected HTTP ${status} for ${package}" ;;
  esac
  node --input-type=module - "${response}" <<'NODE'
import { readFileSync } from "node:fs";
const document = JSON.parse(readFileSync(process.argv[2], "utf8"));
const token = document.token ?? document.access_token;
if (typeof token !== "string" || !/^[A-Za-z0-9._~+/=:-]{20,8192}$/u.test(token)) {
  throw new Error("GHCR registry bearer response is invalid");
}
process.stdout.write(token);
NODE
}

manifest_status() {
  local bearer="$1" package="$2" reference="$3" status curl_status
  set +e
  status="$(printf 'header = "Authorization: Bearer %s"\n' "${bearer}" |
    curl --config - --silent --show-error --head --output /dev/null \
      --header 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
      --write-out '%{http_code}' \
      "https://ghcr.io/v2/batestinha/${package}/manifests/${reference}")"
  curl_status=$?
  set -e
  (( curl_status == 0 )) || die "network or TLS failure while checking ${package}:${reference}"
  printf '%s' "${status}"
}

# Establish absence for both exact VERSION tags before the first push. A 401,
# 403, network failure, or any response other than MANIFEST_UNKNOWN/404 blocks
# publication and is never treated as absence.
while IFS=$'\t' read -r _target tag _image_id _size repository _user _platform \
  _commit _tree _version _target_label; do
  package="${repository##*/}"
  bearer="$(registry_bearer "${package}")"
  status="$(manifest_status "${bearer}" "${package}" "${version}")"
  case "${status}" in
    404) ;;
    200) die "release tag already exists and must never be overwritten: ${tag}" ;;
    401) die "authenticated manifest check returned HTTP 401 for ${tag}" ;;
    403) die "authenticated manifest check returned HTTP 403 for ${tag}" ;;
    *) die "remote tag absence is unproved for ${tag}: HTTP ${status}" ;;
  esac
done <"${plan_file}"

verify_private_package() {
  local package="$1" response status curl_status
  response="${temporary_root}/github-package-${package}.json"
  set +e
  status="$({
    printf 'header = "Authorization: Bearer %s"\n' "${ghcr_token}"
    printf '%s\n' 'header = "Accept: application/vnd.github+json"'
    printf '%s\n' 'header = "X-GitHub-Api-Version: 2022-11-28"'
  } | curl --config - --silent --show-error --output "${response}" \
    --write-out '%{http_code}' \
    "https://api.github.com/users/Batestinha/packages/container/${package}")"
  curl_status=$?
  set -e
  (( curl_status == 0 )) || die "network or TLS failure while checking private visibility for ${package}"
  case "${status}" in
    200) ;;
    401) die "GitHub package visibility check returned HTTP 401 for ${package}" ;;
    403) die "GitHub package visibility check returned HTTP 403 for ${package}" ;;
    404) die "GitHub package visibility is not yet available for ${package}; retain closure and review before recovery" ;;
    *) die "GitHub package visibility check returned unexpected HTTP ${status} for ${package}" ;;
  esac
  node --input-type=module - "${response}" "${package}" <<'NODE'
import { readFileSync } from "node:fs";
const document = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (document.name !== process.argv[3] || document.package_type !== "container" ||
    document.visibility !== "private" ||
    String(document.owner?.login ?? "").toLowerCase() !== "batestinha") {
  throw new Error("GHCR package is not the exact private Batestinha container package");
}
NODE
}

while IFS=$'\t' read -r target tag expected_image_id expected_size repository expected_user platform \
  expected_commit expected_tree expected_version expected_target; do
  package="${repository##*/}"
  bearer="$(registry_bearer "${package}")"
  status="$(manifest_status "${bearer}" "${package}" "${version}")"
  case "${status}" in
    404) ;;
    200) die "release tag appeared before its serial push and must not be overwritten: ${tag}" ;;
    401) die "immediate pre-push manifest check returned HTTP 401 for ${tag}" ;;
    403) die "immediate pre-push manifest check returned HTTP 403 for ${tag}" ;;
    *) die "immediate pre-push tag absence is unproved for ${tag}: HTTP ${status}" ;;
  esac
  inspect_local_candidate "${target}" "${tag}" "${expected_image_id}" "${expected_size}" \
    "${repository}" "${expected_user}" "${platform}" "${expected_commit}" \
    "${expected_tree}" "${expected_version}" "${expected_target}"
  push_log="${temporary_root}/push-${target}.log"
  if ! docker push "${tag}" >"${push_log}" 2>&1; then
    die "serial GHCR push failed for ${tag}; keep public routes and workers closed"
  fi
  inspect_local_candidate "${target}" "${tag}" "${expected_image_id}" "${expected_size}" \
    "${repository}" "${expected_user}" "${platform}" "${expected_commit}" \
    "${expected_tree}" "${expected_version}" "${expected_target}"
  push_digest="$(sed -n 's/^.*digest: \(sha256:[a-f0-9]\{64\}\).*$/\1/p' "${push_log}" | tail -n 1)"
  [[ "${push_digest}" =~ ^sha256:[a-f0-9]{64}$ ]] ||
    die "GHCR push did not return one immutable digest for ${tag}"

  bearer="$(registry_bearer "${package}")"
  remote_manifest="${temporary_root}/remote-${target}.json"
  remote_headers="${temporary_root}/remote-${target}.headers"
  set +e
  remote_status="$(printf 'header = "Authorization: Bearer %s"\n' "${bearer}" |
    curl --config - --silent --show-error --output "${remote_manifest}" \
      --dump-header "${remote_headers}" \
      --header 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
      --write-out '%{http_code}' \
      "https://ghcr.io/v2/batestinha/${package}/manifests/${version}")"
  curl_status=$?
  set -e
  (( curl_status == 0 )) || die "network or TLS failure while resolving pushed tag ${tag}"
  case "${remote_status}" in
    200) ;;
    401) die "pushed-tag resolution returned HTTP 401 for ${tag}" ;;
    403) die "pushed-tag resolution returned HTTP 403 for ${tag}" ;;
    404) die "pushed tag is absent during independent resolution: ${tag}" ;;
    *) die "pushed-tag resolution returned unexpected HTTP ${remote_status} for ${tag}" ;;
  esac
  [[ "$(stat -c '%s' "${remote_manifest}")" -ge 64 &&
    "$(stat -c '%s' "${remote_manifest}")" -le 1048576 ]] ||
    die "remote manifest size is invalid for ${tag}"
  resolved_digest="sha256:$(sha256sum "${remote_manifest}" | awk '{print $1}')"
  header_digest="$(awk 'BEGIN { IGNORECASE=1 } /^Docker-Content-Digest:/ { gsub("\\r", "", $2); print $2 }' \
    "${remote_headers}" | tail -n 1)"
  [[ "${header_digest}" == "${resolved_digest}" && "${resolved_digest}" == "${push_digest}" ]] ||
    die "push, registry header, and independently hashed manifest digests differ for ${tag}"
  remote_identity="$(node --input-type=module - "${remote_manifest}" <<'NODE'
import { readFileSync } from "node:fs";
const manifest = JSON.parse(readFileSync(process.argv[2], "utf8"));
const mediaTypes = new Set([
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
]);
if (!mediaTypes.has(manifest.mediaType) ||
    !/^sha256:[a-f0-9]{64}$/u.test(manifest.config?.digest ?? "") ||
    !Array.isArray(manifest.layers)) {
  throw new Error("remote worker is not one exact single-platform image manifest");
}
process.stdout.write(`${manifest.mediaType}\t${manifest.config.digest}`);
NODE
)"
  IFS=$'\t' read -r remote_media_type remote_config_digest <<<"${remote_identity}"
  [[ "${remote_config_digest}" == "${expected_image_id}" ]] ||
    die "remote manifest config does not match the local image ID for ${tag}"
  verify_private_package "${package}"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\tprivate\ttrue\n' \
    "${target}" "${tag}" "${expected_image_id}" "${push_digest}" \
    "${resolved_digest}" "${remote_config_digest}" "${remote_media_type}" >>"${result_file}"
done <"${plan_file}"

[[ -z "$(git -C "${repository_root}" status --porcelain=v1 --untracked-files=all)" &&
  "$(git -C "${repository_root}" rev-parse --verify HEAD)" == "${source_commit}" &&
  "$(git -C "${repository_root}" rev-parse --verify 'HEAD^{tree}')" == "${source_tree}" ]] ||
  die 'source checkout changed while worker images were published'

node "${runtime_dir}/scripts/verify-worker-release-evidence.mjs" write-publication \
  "${build_manifest}" "${result_file}" "${publication_receipt}" \
  "${repository_root}" "${source_commit}" "${source_tree}" "${version}" \
  "${TOPOMARE_NODE_BUILD_IMAGE}" "${TOPOMARE_MERGIN_WORKER_BUILD_TAG}" \
  "${TOPOMARE_MERGIN_ATTACHMENT_WORKER_BUILD_TAG}"

while IFS=$'\t' read -r target _tag _image_id _push resolved _config _media _visibility _absence; do
  case "${target}" in
    mergin-intake-worker) repository='ghcr.io/batestinha/topomare-mergin-intake-worker' ;;
    mergin-attachment-worker) repository='ghcr.io/batestinha/topomare-mergin-attachment-worker' ;;
    *) die 'unexpected published worker target' ;;
  esac
  printf 'published immutable worker: %s@%s\n' "${repository}" "${resolved}"
done <"${result_file}"
printf 'retained no-overwrite publication receipt: %s\n' "${publication_receipt}"
printf '%s\n' 'Replace both deploy image values with these RepoDigests; runtime and public cutover remain separately blocked.'
