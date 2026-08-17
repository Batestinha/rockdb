#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

drawpile_load_env
drawpile_require_command curl
drawpile_require_command jq

# Configuration is deliberately impossible while the final signer handoff and
# self-host client are absent. There is no guest or internal-account fallback.
env DRAWPILE_ENV_FILE="${DRAWPILE_ENV_FILE}" "${SCRIPT_DIR}/validate.sh"

# A fresh Drawpile database defaults to guest and guest-host access. The public
# WebSocket must therefore be held behind an unconditional 503 gate until the
# complete central-identity policy below has been applied and verified.
drawpile_assert_public_websocket_staged

ADMIN_URL="http://${DRAWPILE_INTERNAL_IPV4}:${DRAWPILE_ADMIN_LISTEN_PORT}/api"
ADMIN_CURL_CONFIG=''

cleanup_configure_server() {
  if [[ -n "${ADMIN_CURL_CONFIG}" ]]; then
    rm -f -- "${ADMIN_CURL_CONFIG}"
  fi
}
trap cleanup_configure_server EXIT
ADMIN_CURL_CONFIG="$(drawpile_create_admin_curl_config)"

for ((attempt = 1; attempt <= 30; attempt++)); do
  if curl --config "${ADMIN_CURL_CONFIG}" \
    --fail --silent --output /dev/null --max-time 5 \
    "${ADMIN_URL}/status"; then
    break
  fi
  if (( attempt == 30 )); then
    drawpile_die "Drawpile administration API did not become ready at ${ADMIN_URL}"
  fi
  sleep 2
done

SERVER_SETTINGS="$(drawpile_server_settings_json)"
printf '%s' "${SERVER_SETTINGS}" | \
  curl --config "${ADMIN_CURL_CONFIG}" \
    --fail-with-body --silent --show-error --max-time 15 \
    --header 'Content-Type: application/json' \
    --request PUT --data-binary @- \
    "${ADMIN_URL}/server" >/dev/null

# An empty enabled whitelist prevents this private server from being announced
# to a list service even if an operator later adds a listing URL accidentally.
printf '%s' '{"enabled":true,"whitelist":[]}' | \
  curl --config "${ADMIN_CURL_CONFIG}" \
    --fail-with-body --silent --show-error --max-time 15 \
    --header 'Content-Type: application/json' \
    --request PUT --data-binary @- \
    "${ADMIN_URL}/listserverwhitelist" >/dev/null

ACTUAL_SETTINGS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 \
  "${ADMIN_URL}/server")"
drawpile_assert_runtime_policy "${ACTUAL_SETTINGS}"

ACTUAL_USERS="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 \
  "${ADMIN_URL}/users")"
drawpile_assert_no_connected_users "${ACTUAL_USERS}"

ACTUAL_WHITELIST="$(curl --config "${ADMIN_CURL_CONFIG}" \
  --fail --silent --show-error --max-time 10 \
  "${ADMIN_URL}/listserverwhitelist")"
drawpile_assert_listing_policy "${ACTUAL_WHITELIST}"

printf 'configured: external-auth only; WEB accepted; fallback, elevation, guests, avatars and invites denied\n'
