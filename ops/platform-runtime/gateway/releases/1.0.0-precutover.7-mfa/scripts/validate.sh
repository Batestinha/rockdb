#!/usr/bin/env bash
set -euo pipefail

TOPOMARE_RELEASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
TOPOMARE_EXPECTED_CADDY_VERSION=2.10.2

node "${TOPOMARE_RELEASE_DIR}/tests/policy-test.mjs"

topomare_actual_caddy_version="$(caddy version | awk '{print $1}')"
[[ "${topomare_actual_caddy_version}" == "v${TOPOMARE_EXPECTED_CADDY_VERSION}" || \
   "${topomare_actual_caddy_version}" == "${TOPOMARE_EXPECTED_CADDY_VERSION}" ]] || {
  printf 'MFA gateway requires Caddy %s, found %s\n' \
    "${TOPOMARE_EXPECTED_CADDY_VERSION}" "${topomare_actual_caddy_version}" >&2
  exit 1
}

TOPOMARE_ADAPTED_CONFIG="$(mktemp "${TMPDIR:-/tmp}/topomare-mfa-adapt.XXXXXXXX.json")"
trap 'rm -f -- "${TOPOMARE_ADAPTED_CONFIG}"' EXIT
caddy adapt --config "${TOPOMARE_RELEASE_DIR}/Caddyfile" \
  --adapter caddyfile --validate >"${TOPOMARE_ADAPTED_CONFIG}"
node "${TOPOMARE_RELEASE_DIR}/tests/adapted-policy-test.mjs" \
  "${TOPOMARE_ADAPTED_CONFIG}"

printf 'temporary MFA gateway valid with pinned Caddy %s\n' \
  "${topomare_actual_caddy_version}"
