#!/usr/bin/env bash
set -euo pipefail

GATEWAY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
VALIDATOR="${GATEWAY_DIR}/scripts/validate.sh"

expect_failure() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    printf 'gateway policy test failed: validator accepted %s\n' "${label}" >&2
    exit 1
  fi
}

node "${GATEWAY_DIR}/tests/policy-test.mjs"

expect_failure missing_environment \
  env -u TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM \
      -u TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM \
      "${VALIDATOR}"
expect_failure missing_drawpile_web \
  env TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM=172.29.0.2:27751 \
      -u TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM \
      "${VALIDATOR}"
expect_failure public_drawpile_upstream \
  env TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM=203.0.113.10:27751 \
      TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM=127.0.0.1:3214 \
      "${VALIDATOR}"
expect_failure drawpile_admin_port \
  env TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM=172.29.0.2:27780 \
      TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM=127.0.0.1:3214 \
      "${VALIDATOR}"
expect_failure hosted_drawpile_web \
  env TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM=172.29.0.2:27751 \
      TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM=203.0.113.20:3214 \
      "${VALIDATOR}"
expect_failure drawpile_service_port_as_web \
  env TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM=172.29.0.2:27751 \
      TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM=127.0.0.1:27780 \
      "${VALIDATOR}"

env TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM=172.29.0.2:27751 \
    TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM=127.0.0.1:3214 \
    "${VALIDATOR}"

printf 'gateway environment negative cases valid\n'
