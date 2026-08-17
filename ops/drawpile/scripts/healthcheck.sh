#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

if (( $# != 0 )); then
  printf 'usage: %s\n' "${0##*/}" >&2
  exit 2
fi

drawpile_load_env
drawpile_require_command awk
drawpile_require_command curl
drawpile_require_command docker
drawpile_require_command jq

# A healthy Drawpile deployment includes its external signer page/API and
# pinned browser client. There is intentionally no local-only success mode.
env DRAWPILE_ENV_FILE="${DRAWPILE_ENV_FILE}" "${SCRIPT_DIR}/validate.sh"

ADMIN_URL="http://${DRAWPILE_INTERNAL_IPV4}:${DRAWPILE_ADMIN_LISTEN_PORT}/api"
ADMIN_CURL_CONFIG=''

cleanup_healthcheck() {
  if [[ -n "${ADMIN_CURL_CONFIG}" ]]; then
    rm -f -- "${ADMIN_CURL_CONFIG}"
  fi
}
trap cleanup_healthcheck EXIT
ADMIN_CURL_CONFIG="$(drawpile_create_admin_curl_config)"

RUNNING_SERVICES="$(drawpile_compose ps --services --status running)"
[[ "${RUNNING_SERVICES}" == 'drawpile-srv' ]] || \
  drawpile_die 'drawpile-srv must be the only running service in this target'

COMPOSE_JSON="$(drawpile_compose config --format json)"
drawpile_validate_compose_model "${COMPOSE_JSON}"

CONTAINER_ID="$(drawpile_compose ps -q drawpile-srv)"
[[ -n "${CONTAINER_ID}" ]] || drawpile_die 'could not resolve the running Drawpile container'

CONTAINER_IMAGE="$(docker inspect --format '{{.Config.Image}}' "${CONTAINER_ID}")"
PORT_BINDINGS="$(docker inspect --format '{{json .HostConfig.PortBindings}}' "${CONTAINER_ID}")"
ACTIVE_PORTS="$(docker inspect --format '{{json .NetworkSettings.Ports}}' "${CONTAINER_ID}")"
CONTAINER_NETWORKS="$(docker inspect --format '{{json .NetworkSettings.Networks}}' "${CONTAINER_ID}")"
CONTAINER_MOUNTS="$(docker inspect --format '{{json .Mounts}}' "${CONTAINER_ID}")"
CONTAINER_CAP_DROP="$(docker inspect --format '{{json .HostConfig.CapDrop}}' "${CONTAINER_ID}")"
CONTAINER_SECURITY_OPT="$(docker inspect --format '{{json .HostConfig.SecurityOpt}}' "${CONTAINER_ID}")"
CONTAINER_USER="$(docker inspect --format '{{.Config.User}}' "${CONTAINER_ID}")"

[[ "${CONTAINER_IMAGE}" == "${DRAWPILE_IMAGE}" ]] || \
  drawpile_die 'running container does not use the verified Drawpile 2.3.0 digest'
[[ "${CONTAINER_USER}" == "${DRAWPILE_RUNTIME_UID}:${DRAWPILE_RUNTIME_GID}" ]] || \
  drawpile_die 'running container does not use the pinned numeric uid:gid 1000:1000'
jq -e '(. // {}) | length == 0' <<<"${PORT_BINDINGS}" >/dev/null || \
  drawpile_die 'running container unexpectedly has Docker host-port bindings'
jq -e '((. // {}) | [to_entries[] | select(.value != null and (.value | length) > 0)] | length) == 0' \
  <<<"${ACTIVE_PORTS}" >/dev/null || \
  drawpile_die 'running container unexpectedly has an active published port'
jq -e '. == ["ALL"]' <<<"${CONTAINER_CAP_DROP}" >/dev/null || \
  drawpile_die 'running container must drop all Linux capabilities'
jq -e 'index("no-new-privileges:true") != null' <<<"${CONTAINER_SECURITY_OPT}" >/dev/null || \
  drawpile_die 'running container must enable no-new-privileges'
jq -e --arg source "${DRAWPILE_STATE_DIR}" '
  length == 1 and .[0].Type == "bind" and .[0].Source == $source and
  .[0].Destination == "/home/drawpile" and .[0].RW == true
' <<<"${CONTAINER_MOUNTS}" >/dev/null || \
  drawpile_die 'running container does not have the one expected writable canonical-state bind mount'
jq -e --arg address "${DRAWPILE_INTERNAL_IPV4}" '
  length == 1 and ([.[]][0].IPAddress == $address) and
  ([.[]][0].IPPrefixLen == 24) and ([.[]][0].Gateway == "") and
  (([.[]][0].NetworkID // "") | length > 0)
' <<<"${CONTAINER_NETWORKS}" >/dev/null || \
  drawpile_die 'running container is not isolated at the configured private IPv4 address'

NETWORK_ID="$(jq -r '[.[]][0].NetworkID' <<<"${CONTAINER_NETWORKS}")"
RUNTIME_NETWORK="$(docker network inspect "${NETWORK_ID}")"
jq -e \
  --arg subnet "${DRAWPILE_INTERNAL_SUBNET}" \
  --arg gateway "${DRAWPILE_INTERNAL_GATEWAY}" \
  --arg bridge "${DRAWPILE_INTERNAL_BRIDGE_NAME}" '
    length == 1 and .[0].Driver == "bridge" and .[0].Internal == true and
    .[0].EnableIPv6 != true and
    .[0].Options["com.docker.network.bridge.name"] == $bridge and
    ((.[0].IPAM.Config // []) | length == 1) and
    .[0].IPAM.Config[0].Subnet == $subnet and
    .[0].IPAM.Config[0].Gateway == $gateway
  ' <<<"${RUNTIME_NETWORK}" >/dev/null || \
  drawpile_die 'running Docker network differs from the private bridge contract'

CONTAINER_ROUTES="$(docker exec "${CONTAINER_ID}" cat /proc/net/route)"
if awk 'NR > 1 && $2 == "00000000" { found = 1 } END { exit(found ? 0 : 1) }' \
  <<<"${CONTAINER_ROUTES}"; then
  drawpile_die 'running container has a default route; outbound network access must remain unavailable'
fi
CONTAINER_IPV6="$(docker exec "${CONTAINER_ID}" cat /proc/net/if_inet6)"
if awk '$1 != "00000000000000000000000000000001" { found = 1 } END { exit(found ? 0 : 1) }' \
  <<<"${CONTAINER_IPV6}"; then
  drawpile_die 'running container unexpectedly has a non-loopback IPv6 address'
fi

ADMIN_STATUS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/status")"
jq -e \
  --arg domain "${DRAWPILE_DOMAIN}" \
  --argjson announce_port "${DRAWPILE_ANNOUNCE_PORT}" '
    (.sessions | type) == "number" and .sessions >= 0 and
    (.users | type) == "number" and .users >= 0 and
    .ext_host == $domain and .ext_port == $announce_port
  ' <<<"${ADMIN_STATUS}" >/dev/null || \
  drawpile_die 'administration status has invalid counters or public announcement address'

ACTUAL_SETTINGS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/server")"
drawpile_assert_runtime_policy "${ACTUAL_SETTINGS}"
ACTUAL_WHITELIST="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/listserverwhitelist")"
drawpile_assert_listing_policy "${ACTUAL_WHITELIST}"

ACTUAL_USERS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/users")"
drawpile_assert_no_connected_users "${ACTUAL_USERS}"

LOCAL_WS_STATUS="$(drawpile_websocket_status \
  "http://${DRAWPILE_INTERNAL_IPV4}:${DRAWPILE_WEBSOCKET_LISTEN_PORT}/drawpile-web/ws" \
  "${DRAWPILE_DOMAIN}" "${DRAWPILE_WEB_ORIGIN}")"
[[ "${LOCAL_WS_STATUS}" == '101' ]] || \
  drawpile_die "local Drawpile WebSocket returned HTTP ${LOCAL_WS_STATUS}, expected 101"

PUBLIC_HTTP_URL="https://${DRAWPILE_PUBLIC_WS_URL#wss://}"
ALLOWED_STATUS="$(drawpile_websocket_status "${PUBLIC_HTTP_URL}" "${DRAWPILE_DOMAIN}" "${DRAWPILE_WEB_ORIGIN}")"
[[ "${ALLOWED_STATUS}" == '101' ]] || \
  drawpile_die "exact self-host Origin returned HTTP ${ALLOWED_STATUS}, expected 101"

for rejected_origin in '' 'https://web.drawpile.net' 'https://web.foxdice.cn' \
  'https://origin-policy-probe.invalid'; do
  REJECTED_STATUS="$(drawpile_websocket_status \
    "${PUBLIC_HTTP_URL}" "${DRAWPILE_DOMAIN}" "${rejected_origin}")"
  [[ "${REJECTED_STATUS}" == '403' ]] || \
    drawpile_die "non-self-host Origin '${rejected_origin:-<absent>}' returned HTTP ${REJECTED_STATUS}, expected 403"
done

printf 'healthy: %s; target %s; external-auth-only policy; exact-origin browser gateway; no host ports or outbound route\n' \
  "$(jq -c '{sessions, users, maxSessions}' <<<"${ADMIN_STATUS}")" \
  "${DRAWPILE_TARGET_VERSION_EXPECTED}"
