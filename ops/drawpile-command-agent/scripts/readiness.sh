#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if (( $# != 0 )); then
  printf 'usage: %s\n' "${0##*/}" >&2
  exit 64
fi

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
runtime_dir="$(cd -- "${script_dir}/.." && pwd)"
drawpile_dir="$(cd -- "${runtime_dir}/../drawpile" && pwd)"
base_env="${TOPOMARE_DRAWPILE_BASE_ENV_FILE:-${drawpile_dir}/.env}"
agent_env="${TOPOMARE_DRAWPILE_AGENT_ENV_FILE:-${runtime_dir}/.env}"
base_compose="${drawpile_dir}/compose.yaml"
agent_compose="${runtime_dir}/compose.yaml"
curl_config=''

die() {
  printf 'runtime readiness failed: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [[ -n "${curl_config}" && -f "${curl_config}" ]]; then
    truncate --size 0 "${curl_config}" 2>/dev/null || true
    rm -f -- "${curl_config}"
  fi
}
trap cleanup EXIT

for command_name in curl docker jq mktemp node realpath stat truncate; do
  command -v "${command_name}" >/dev/null 2>&1 || \
    die "required command is unavailable: ${command_name}"
done
for env_file in "${base_env}" "${agent_env}"; do
  [[ "${env_file}" == /* && -f "${env_file}" && ! -L "${env_file}" ]] || \
    die "environment files must be absolute regular non-symlink files"
  [[ "$(stat -c '%a' "${env_file}")" == '600' ]] || \
    die "environment files must have exact mode 0600"
done

set -a
# shellcheck disable=SC1090
source "${base_env}"
set +a
base_project_name="${COMPOSE_PROJECT_NAME:-}"
set -a
# shellcheck disable=SC1090
source "${agent_env}"
set +a
[[ -n "${base_project_name}" && "${COMPOSE_PROJECT_NAME:-}" == "${base_project_name}" ]] || \
  die "base and command-agent Compose project names must agree"

for variable_name in DRAWPILE_ADMIN_USER DRAWPILE_ADMIN_PASSWORD \
  DRAWPILE_INTERNAL_IPV4 DRAWPILE_ADMIN_LISTEN_PORT DRAWPILE_STATE_DIR \
  TOPOMARE_DRAWPILE_SERVER_IMAGE TOPOMARE_DRAWPILE_AGENT_IMAGE \
  TOPOMARE_DRAWPILE_AGENT_STATE_ROOT TOPOMARE_DRAWPILE_NATIVE_SUBNET \
  TOPOMARE_DRAWPILE_NATIVE_GATEWAY TOPOMARE_DRAWPILE_NATIVE_BRIDGE_NAME \
  TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4 TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4 \
  TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME \
  TOPOMARE_DRAWPILE_EXPORT_CONTROL_SUBNET \
  TOPOMARE_DRAWPILE_EXPORT_CONTROL_GATEWAY \
  TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4; do
  [[ -n "${!variable_name:-}" ]] || die "${variable_name} is required"
done
[[ "${DRAWPILE_ADMIN_USER}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || \
  die 'Drawpile administrator username has an invalid form'
[[ "${DRAWPILE_ADMIN_PASSWORD}" =~ ^[0-9a-f]{64}$ ]] || \
  die 'Drawpile administrator password must be 64 lowercase hexadecimal characters'
[[ "${DRAWPILE_STATE_DIR}" == /* && "${DRAWPILE_STATE_DIR}" != '/' && \
   -d "${DRAWPILE_STATE_DIR}" && ! -L "${DRAWPILE_STATE_DIR}" ]] || \
  die 'Drawpile state root must be one precreated absolute non-symlink directory'
state_canonical="$(realpath -e -- "${DRAWPILE_STATE_DIR}")"
[[ "${state_canonical}" == "${DRAWPILE_STATE_DIR}" ]] || \
  die 'Drawpile state root must already be its exact canonical path'
sessions_path="${DRAWPILE_STATE_DIR}/sessions"
[[ -d "${sessions_path}" && ! -L "${sessions_path}" ]] || \
  die 'file-backed sessions must be one precreated non-symlink directory'
sessions_canonical="$(realpath -e -- "${sessions_path}")"
[[ "${sessions_canonical}" == "${state_canonical}/sessions" ]] || \
  die 'file-backed sessions canonical path escaped the reviewed state root'

curl_config="$(mktemp "${TMPDIR:-/tmp}/topomare-drawpile-agent-readiness.XXXXXXXX")"
chmod 0600 "${curl_config}"
printf 'user = "%s:%s"\n' \
  "${DRAWPILE_ADMIN_USER}" "${DRAWPILE_ADMIN_PASSWORD}" >"${curl_config}"
export -n DRAWPILE_ADMIN_PASSWORD 2>/dev/null || true
unset DRAWPILE_ADMIN_PASSWORD

compose=(
  docker compose
  --project-directory "${drawpile_dir}"
  --env-file "${base_env}"
  --env-file "${agent_env}"
  -f "${base_compose}"
  -f "${agent_compose}"
)
compose_json="$("${compose[@]}" config --format json)"
# The rendered server environment contains its administrator credential. Keep
# only the credential-free model fields that the contract checker consumes.
safe_compose_json="$(jq -c 'del(.services[].environment)' <<<"${compose_json}")"
running_services="$("${compose[@]}" ps --services --status running | LC_ALL=C sort)"
[[ "${running_services}" == $'drawpile-command-agent\ndrawpile-srv' ]] || \
  die 'both and only the Drawpile server and command agent must be running'

server_container="$("${compose[@]}" ps -q drawpile-srv)"
agent_container="$("${compose[@]}" ps -q drawpile-command-agent)"
[[ -n "${server_container}" && -n "${agent_container}" ]] || \
  die 'could not resolve both runtime containers'

server_config_image="$(docker inspect --format '{{.Config.Image}}' "${server_container}")"
server_config_user="$(docker inspect --format '{{.Config.User}}' "${server_container}")"
server_running_image_id="$(docker inspect --format '{{.Image}}' "${server_container}")"
server_expected_image_id="$(docker image inspect --format '{{.Id}}' \
  "${TOPOMARE_DRAWPILE_SERVER_IMAGE}")"
server_image_user="$(docker image inspect --format '{{.Config.User}}' \
  "${TOPOMARE_DRAWPILE_SERVER_IMAGE}")"
server_mounts="$(docker inspect --format '{{json .Mounts}}' "${server_container}")"
server_ulimits="$(docker inspect --format '{{json .HostConfig.Ulimits}}' "${server_container}")"
agent_config_image="$(docker inspect --format '{{.Config.Image}}' "${agent_container}")"
agent_config_user="$(docker inspect --format '{{.Config.User}}' "${agent_container}")"
agent_running_image_id="$(docker inspect --format '{{.Image}}' "${agent_container}")"
agent_expected_image_id="$(docker image inspect --format '{{.Id}}' \
  "${TOPOMARE_DRAWPILE_AGENT_IMAGE}")"
agent_image_user="$(docker image inspect --format '{{.Config.User}}' \
  "${TOPOMARE_DRAWPILE_AGENT_IMAGE}")"
agent_health="$(docker inspect \
  --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' \
  "${agent_container}")"
server_networks="$(docker inspect --format '{{json .NetworkSettings.Networks}}' \
  "${server_container}")"
agent_networks="$(docker inspect --format '{{json .NetworkSettings.Networks}}' \
  "${agent_container}")"
native_network_name="$(jq -r '.networks["drawpile-command-native"].name' \
  <<<"${compose_json}")"
native_network="$(docker network inspect "${native_network_name}")"
control_network="$(docker network inspect \
  "${TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME}")"

state_file_type="$(stat -c '%F' "${DRAWPILE_STATE_DIR}")"
state_mode="$(stat -c '%a' "${DRAWPILE_STATE_DIR}")"
state_uid="$(stat -c '%u' "${DRAWPILE_STATE_DIR}")"
state_gid="$(stat -c '%g' "${DRAWPILE_STATE_DIR}")"
sessions_file_type="$(stat -c '%F' "${sessions_path}")"
sessions_mode="$(stat -c '%a' "${sessions_path}")"
sessions_uid="$(stat -c '%u' "${sessions_path}")"
sessions_gid="$(stat -c '%g' "${sessions_path}")"
state_writable=false
sessions_writable=false
if docker exec "${server_container}" sh -ec \
  'test -w /home/drawpile && test -d /home/drawpile/sessions &&
   test ! -L /home/drawpile/sessions &&
   test "$(stat -c "%a:%u:%g" /home/drawpile/sessions)" = "700:10001:10001"'; then
  state_writable=true
fi
if docker exec "${server_container}" sh -ec \
  'test -d /home/drawpile/sessions && test ! -L /home/drawpile/sessions &&
   test -w /home/drawpile/sessions'; then
  sessions_writable=true
fi

admin_url="http://${DRAWPILE_INTERNAL_IPV4}:${DRAWPILE_ADMIN_LISTEN_PORT}/api"
server_settings="$(curl --config "${curl_config}" --fail --silent --show-error \
  --max-time 10 "${admin_url}/server")"
accounts="$(curl --config "${curl_config}" --fail --silent --show-error \
  --max-time 10 "${admin_url}/accounts")"

evidence="$(jq -cn \
  --arg serverImage "${TOPOMARE_DRAWPILE_SERVER_IMAGE}" \
  --arg agentImage "${TOPOMARE_DRAWPILE_AGENT_IMAGE}" \
  --arg stateRoot "${DRAWPILE_STATE_DIR}" \
  --arg agentStateRoot "${TOPOMARE_DRAWPILE_AGENT_STATE_ROOT}" \
  --arg nativeSubnet "${TOPOMARE_DRAWPILE_NATIVE_SUBNET}" \
  --arg nativeGateway "${TOPOMARE_DRAWPILE_NATIVE_GATEWAY}" \
  --arg nativeBridge "${TOPOMARE_DRAWPILE_NATIVE_BRIDGE_NAME}" \
  --arg serverNativeIpv4 "${TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4}" \
  --arg agentNativeIpv4 "${TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4}" \
  --arg controlNetworkName "${TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME}" \
  --arg controlSubnet "${TOPOMARE_DRAWPILE_EXPORT_CONTROL_SUBNET}" \
  --arg controlGateway "${TOPOMARE_DRAWPILE_EXPORT_CONTROL_GATEWAY}" \
  --arg agentControlIpv4 "${TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4}" \
  --argjson compose "${safe_compose_json}" \
  --arg serverConfigImage "${server_config_image}" \
  --arg serverContainerId "${server_container}" \
  --arg serverConfigUser "${server_config_user}" \
  --arg serverRunningImageId "${server_running_image_id}" \
  --arg serverExpectedImageId "${server_expected_image_id}" \
  --arg serverImageUser "${server_image_user}" \
  --argjson serverMounts "${server_mounts}" \
  --argjson serverUlimits "${server_ulimits}" \
  --arg agentConfigImage "${agent_config_image}" \
  --arg agentContainerId "${agent_container}" \
  --arg agentConfigUser "${agent_config_user}" \
  --arg agentRunningImageId "${agent_running_image_id}" \
  --arg agentExpectedImageId "${agent_expected_image_id}" \
  --arg agentImageUser "${agent_image_user}" \
  --arg agentHealth "${agent_health}" \
  --argjson serverNetworks "${server_networks}" \
  --argjson agentNetworks "${agent_networks}" \
  --argjson nativeNetwork "${native_network}" \
  --argjson controlNetwork "${control_network}" \
  --arg stateFileType "${state_file_type}" \
  --arg stateCanonical "${state_canonical}" \
  --arg stateMode "${state_mode}" \
  --argjson stateUid "${state_uid}" \
  --argjson stateGid "${state_gid}" \
  --argjson stateWritable "${state_writable}" \
  --arg sessionsFileType "${sessions_file_type}" \
  --arg sessionsCanonical "${sessions_canonical}" \
  --arg sessionsMode "${sessions_mode}" \
  --argjson sessionsUid "${sessions_uid}" \
  --argjson sessionsGid "${sessions_gid}" \
  --argjson sessionsWritable "${sessions_writable}" \
  --argjson serverSettings "${server_settings}" \
  --argjson accounts "${accounts}" \
  '{
    expected:{serverImage:$serverImage,agentImage:$agentImage,stateRoot:$stateRoot,
      agentStateRoot:$agentStateRoot,nativeSubnet:$nativeSubnet,
      nativeGateway:$nativeGateway,nativeBridge:$nativeBridge,
      serverNativeIpv4:$serverNativeIpv4,agentNativeIpv4:$agentNativeIpv4,
      controlNetworkName:$controlNetworkName,controlSubnet:$controlSubnet,
      controlGateway:$controlGateway,agentControlIpv4:$agentControlIpv4},
    compose:$compose,
    serverContainer:{containerId:$serverContainerId,configImage:$serverConfigImage,configUser:$serverConfigUser,
      runningImageId:$serverRunningImageId,expectedImageId:$serverExpectedImageId,
      imageUser:$serverImageUser,mounts:$serverMounts,ulimits:$serverUlimits,
      networks:$serverNetworks},
    agentContainer:{containerId:$agentContainerId,configImage:$agentConfigImage,configUser:$agentConfigUser,
      runningImageId:$agentRunningImageId,expectedImageId:$agentExpectedImageId,
      imageUser:$agentImageUser,healthStatus:$agentHealth,networks:$agentNetworks},
    networkRuntime:{native:$nativeNetwork,control:$controlNetwork},
    state:{fileType:$stateFileType,symlink:false,canonicalPath:$stateCanonical,
      mode:$stateMode,uid:$stateUid,gid:$stateGid,
      writableFromServer:$stateWritable,
      sessions:{fileType:$sessionsFileType,symlink:false,
        canonicalPath:$sessionsCanonical,mode:$sessionsMode,uid:$sessionsUid,
        gid:$sessionsGid,writableFromServer:$sessionsWritable}},
    serverSettings:$serverSettings,
    accounts:$accounts,
    requiredServerCapability:"topomare-durable-sync-v1"
  }')"
printf '%s' "${evidence}" | node "${script_dir}/assert-runtime-contract.mjs"
