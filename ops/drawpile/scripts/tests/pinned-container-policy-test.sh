#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="$(cd -- "${SCRIPT_DIR}/../.." && pwd)"
# shellcheck source=../lib.sh
source "${TARGET_DIR}/scripts/lib.sh"

drawpile_require_command curl
drawpile_require_command docker
drawpile_require_command jq

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/topomare-drawpile-pinned.XXXXXXXX")"
TEST_SUFFIX="${TEST_ROOT##*.}"
TEST_STATE_DIR="${TEST_ROOT}/state/drawpile"
TEST_NETWORK="topomare-drawpile-policy-${TEST_SUFFIX}"
TEST_CONTAINER="topomare-drawpile-policy-${TEST_SUFFIX}"
ADMIN_CURL_CONFIG=''
CONTAINER_CREATED=0
NETWORK_CREATED=0

cleanup_test() {
  local status=$?
  trap - EXIT
  if (( CONTAINER_CREATED == 1 )); then
    docker rm --force --volumes "${TEST_CONTAINER}" >/dev/null 2>&1 || true
  fi
  if (( NETWORK_CREATED == 1 )); then
    docker network rm "${TEST_NETWORK}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${ADMIN_CURL_CONFIG}" ]]; then
    rm -f -- "${ADMIN_CURL_CONFIG}"
  fi
  case "${TEST_ROOT}" in
    "${TMPDIR:-/tmp}"/topomare-drawpile-pinned.*)
      rm -rf -- "${TEST_ROOT}"
      ;;
    *)
      printf 'refusing to remove unexpected test path: %s\n' "${TEST_ROOT}" >&2
      status=1
      ;;
  esac
  exit "${status}"
}
trap cleanup_test EXIT

DRAWPILE_IMAGE="${DRAWPILE_IMAGE_EXPECTED}"
DRAWPILE_PROTOCOL_VERSION="${DRAWPILE_PROTOCOL_EXPECTED}"
DRAWPILE_EXTAUTH_PUBLIC_KEY='PUi/Xp04e2C7bk0BNFyAp0IPAiHG8nEkMKEcXo44qnY='
DRAWPILE_EXTAUTH_GROUP='topomare-rockdev'
DRAWPILE_ADMIN_USER='drawpile-policy-test'
DRAWPILE_ADMIN_PASSWORD='0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
DRAWPILE_SERVER_TITLE='Topomare isolated policy test'
DRAWPILE_WELCOME_MESSAGE='Isolated pinned-container test'
DRAWPILE_RULE_TEXT='No production data'
DRAWPILE_SESSION_COUNT_LIMIT=64
DRAWPILE_SESSION_USER_LIMIT=20
DRAWPILE_SESSION_SIZE_LIMIT=512mb
DRAWPILE_IDLE_TIME_LIMIT=0
DRAWPILE_LOG_PURGE_DAYS=30

docker image inspect "${DRAWPILE_IMAGE}" >/dev/null 2>&1 || \
  drawpile_die "the exact pinned image is not present locally: ${DRAWPILE_IMAGE}"

mkdir -p "${TEST_STATE_DIR}"
chmod 0700 "${TEST_STATE_DIR}"
[[ "$(stat -c '%u:%g' "${TEST_STATE_DIR}")" == '1000:1000' ]] || \
  drawpile_die 'isolated test must run as numeric uid:gid 1000:1000'

docker network create \
  --driver bridge \
  --internal \
  --label topomare.test=drawpile-pinned-policy \
  "${TEST_NETWORK}" >/dev/null
NETWORK_CREATED=1

docker run \
  --detach \
  --pull never \
  --name "${TEST_CONTAINER}" \
  --label topomare.test=drawpile-pinned-policy \
  --network "${TEST_NETWORK}" \
  --user 1000:1000 \
  --init \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  --volume "${TEST_STATE_DIR}:/home/drawpile:Z" \
  --env "DRAWPILESRV_WEB_ADMIN_AUTH=${DRAWPILE_ADMIN_USER}:${DRAWPILE_ADMIN_PASSWORD}" \
  "${DRAWPILE_IMAGE}" \
  --sessions /home/drawpile/sessions \
  --database /home/drawpile/config.db \
  --local-host pinned-container.unit.invalid \
  --listen 127.0.0.1 \
  --port 27750 \
  --announce-port 443 \
  --websocket-port 27751 \
  --websocket-listen 0.0.0.0 \
  --web-admin-port 27780 \
  --web-admin-access all \
  --extauth https://pinned-container.unit.invalid/drawpile-auth/ >/dev/null
CONTAINER_CREATED=1

CONTAINER_USER="$(docker inspect --format '{{.Config.User}}' "${TEST_CONTAINER}")"
PORT_BINDINGS="$(docker inspect --format '{{json .HostConfig.PortBindings}}' "${TEST_CONTAINER}")"
CONTAINER_IP="$(docker inspect \
  --format "{{(index .NetworkSettings.Networks \"${TEST_NETWORK}\").IPAddress}}" \
  "${TEST_CONTAINER}")"
NETWORK_MODEL="$(docker network inspect "${TEST_NETWORK}")"

[[ "${CONTAINER_USER}" == '1000:1000' ]] || \
  drawpile_die 'isolated pinned container did not retain numeric uid:gid 1000:1000'
jq -e '(. // {}) | length == 0' <<<"${PORT_BINDINGS}" >/dev/null || \
  drawpile_die 'isolated pinned container unexpectedly published a host port'
jq -e 'length == 1 and .[0].Internal == true and .[0].EnableIPv6 != true' \
  <<<"${NETWORK_MODEL}" >/dev/null || \
  drawpile_die 'isolated pinned-container test network is not internal IPv4-only'
[[ -n "${CONTAINER_IP}" ]] || drawpile_die 'could not resolve isolated container address'

ADMIN_URL="http://${CONTAINER_IP}:27780/api"
ADMIN_CURL_CONFIG="$(drawpile_create_admin_curl_config)"
ADMIN_READY=0
for ((attempt = 1; attempt <= 60; attempt++)); do
  if curl --config "${ADMIN_CURL_CONFIG}" \
    --fail --silent --output /dev/null --max-time 2 \
    "${ADMIN_URL}/status"; then
    ADMIN_READY=1
    break
  fi
  sleep 1
done
if (( ADMIN_READY == 0 )); then
  docker logs "${TEST_CONTAINER}" >&2 || true
  drawpile_die 'isolated pinned Drawpile administration API did not become ready'
fi

ACTUAL_STATUS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/status")"
jq -e '
  .ext_host == "pinned-container.unit.invalid" and .ext_port == 443
' <<<"${ACTUAL_STATUS}" >/dev/null || \
  drawpile_die 'actual Drawpile public announcement host or port differs from the CLI contract'

SERVER_SETTINGS="$(drawpile_server_settings_json)"
printf '%s' "${SERVER_SETTINGS}" | curl --config "${ADMIN_CURL_CONFIG}" \
  --fail-with-body --silent --show-error --max-time 15 \
  --header 'Content-Type: application/json' \
  --request PUT --data-binary @- \
  "${ADMIN_URL}/server" >/dev/null

printf '%s' '{"enabled":true,"whitelist":[]}' | \
  curl --config "${ADMIN_CURL_CONFIG}" \
    --fail-with-body --silent --show-error --max-time 15 \
    --header 'Content-Type: application/json' \
    --request PUT --data-binary @- \
    "${ADMIN_URL}/listserverwhitelist" >/dev/null

ACTUAL_SETTINGS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/server")"
drawpile_assert_runtime_policy "${ACTUAL_SETTINGS}"
jq -e '
  has("minimumAutoResetThreshold") and
  (has("minimumAutoresetThreshold") | not) and
  .minimumAutoResetThreshold == 0 and
  .autoResetThreshold == 0 and
  .sessionSizeLimit == 536870912 and
  .idleTimeLimit == 0 and
  .allowIdleOverride == false and .forceNsfm == false and
  .unlistedHostPolicy == "" and .invites == false and
  .emptySessionLingerTime == 600 and
  .logpurgedays == 30
' <<<"${ACTUAL_SETTINGS}" >/dev/null || \
  drawpile_die 'actual Drawpile 2.3.0 administration keys or normalized values differ'

ACTUAL_USERS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 "${ADMIN_URL}/users")"
drawpile_assert_no_connected_users "${ACTUAL_USERS}"

ACTUAL_WHITELIST="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 \
  "${ADMIN_URL}/listserverwhitelist")"
drawpile_assert_listing_policy "${ACTUAL_WHITELIST}"

printf '%s\n' 'Pinned Drawpile 2.3.0 isolated administration-policy test passed.'
