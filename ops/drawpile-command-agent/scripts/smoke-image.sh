#!/usr/bin/env bash
set -Eeuo pipefail

image="${TOPOMARE_DRAWPILE_AGENT_SMOKE_IMAGE:?set smoke image}"
read -r image_user image_entrypoint < <(
  docker image inspect --format '{{.Config.User}} {{join .Config.Entrypoint " "}}' "${image}"
)
[[ "${image_user}" == '10001:10001' ]] || { echo 'image is not nonroot' >&2; exit 1; }
[[ "${image_entrypoint}" == *'drawpile-command-agent/dist/main.js'* ]] || {
  echo 'image entrypoint drifted' >&2
  exit 1
}
docker run --rm --entrypoint node "${image}" --version | grep -Eq '^v22\.'
docker run --rm --entrypoint /usr/local/bin/topomare-drawpile-native "${image}" --version \
  | grep -Eq '^topomare-drawpile-native 2\.3\.0$'
image_environment="$(docker image inspect --format '{{json .Config.Env}}' "${image}")"
if grep -qE 'TOKEN|PASSWORD|SECRET|CERTIFICATE' <<<"${image_environment}"; then
  echo 'image configuration contains a secret-like environment entry' >&2
  exit 1
fi
printf 'combined nonroot Node/native image smoke passed\n'
