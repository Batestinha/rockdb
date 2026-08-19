#!/usr/bin/env bash
set -euo pipefail

TOPOMARE_RELEASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
TOPOMARE_RUNTIME_PORT="${TOPOMARE_MFA_TEST_PORT:-18090}"
TOPOMARE_RUNTIME_ADMIN_PORT="${TOPOMARE_MFA_TEST_ADMIN_PORT:-12029}"
TOPOMARE_ADAPTED_CONFIG="$(mktemp "${TMPDIR:-/tmp}/topomare-mfa-runtime-adapt.XXXXXXXX.json")"
TOPOMARE_RUNTIME_CONFIG="$(mktemp "${TMPDIR:-/tmp}/topomare-mfa-runtime.XXXXXXXX.json")"
TOPOMARE_RUNTIME_LOG="$(mktemp "${TMPDIR:-/tmp}/topomare-mfa-runtime.XXXXXXXX.log")"
TOPOMARE_CADDY_PID=

topomare_cleanup() {
  if [[ -n "${TOPOMARE_CADDY_PID}" ]] && kill -0 "${TOPOMARE_CADDY_PID}" 2>/dev/null; then
    kill "${TOPOMARE_CADDY_PID}"
    wait "${TOPOMARE_CADDY_PID}" || true
  fi
  rm -f -- "${TOPOMARE_ADAPTED_CONFIG}" "${TOPOMARE_RUNTIME_CONFIG}" "${TOPOMARE_RUNTIME_LOG}"
}
trap topomare_cleanup EXIT

"${TOPOMARE_RELEASE_DIR}/scripts/validate.sh"
caddy adapt --config "${TOPOMARE_RELEASE_DIR}/Caddyfile" \
  --adapter caddyfile >"${TOPOMARE_ADAPTED_CONFIG}"
jq --arg topomare_listener "127.0.0.1:${TOPOMARE_RUNTIME_PORT}" \
  --arg topomare_admin "127.0.0.1:${TOPOMARE_RUNTIME_ADMIN_PORT}" \
  '.admin.listen = $topomare_admin | .apps.http.servers.srv0.listen = [$topomare_listener]' \
  "${TOPOMARE_ADAPTED_CONFIG}" >"${TOPOMARE_RUNTIME_CONFIG}"

caddy run --config "${TOPOMARE_RUNTIME_CONFIG}" \
  >"${TOPOMARE_RUNTIME_LOG}" 2>&1 &
TOPOMARE_CADDY_PID=$!

for _ in $(seq 1 50); do
  if curl --silent --output /dev/null \
    "http://127.0.0.1:${TOPOMARE_RUNTIME_ADMIN_PORT}/config/"; then
    break
  fi
  sleep 0.1
done
kill -0 "${TOPOMARE_CADDY_PID}" 2>/dev/null || {
  sed -n '1,200p' "${TOPOMARE_RUNTIME_LOG}" >&2
  exit 1
}

TOPOMARE_MFA_GATEWAY_SMOKE_ORIGIN="http://127.0.0.1:${TOPOMARE_RUNTIME_PORT}" \
  "${TOPOMARE_RELEASE_DIR}/scripts/smoke-mfa-window.sh"

printf 'temporary MFA gateway isolated runtime policy valid\n'
