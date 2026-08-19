#!/usr/bin/env bash
set -euo pipefail

GATEWAY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

command -v node >/dev/null 2>&1 || {
  printf 'gateway validation requires Node.js\n' >&2
  exit 1
}

node "${GATEWAY_DIR}/scripts/validate-environment.mjs"
node "${GATEWAY_DIR}/tests/landing-policy-test.mjs"
node "${GATEWAY_DIR}/tests/policy-test.mjs"

if command -v caddy >/dev/null 2>&1; then
  actual_version="$(caddy version | awk '{print $1}')"
  expected_version="$(node -e '
    const manifest = require(process.argv[1]);
    process.stdout.write(manifest.caddyVersion);
  ' "${GATEWAY_DIR}/release-manifest.json")"
  if [[ "${actual_version}" != "v${expected_version}" && "${actual_version}" != "${expected_version}" ]]; then
    printf 'gateway validation requires Caddy %s, found %s\n' \
      "${expected_version}" "${actual_version}" >&2
    exit 1
  fi
  adapted_config="$(mktemp "${TMPDIR:-/tmp}/topomare-gateway-adapt.XXXXXXXX.json")"
  trap 'rm -f -- "${adapted_config}"' EXIT
  caddy adapt \
    --config "${GATEWAY_DIR}/Caddyfile" \
    --adapter caddyfile \
    --validate >"${adapted_config}"
  node "${GATEWAY_DIR}/tests/adapted-policy-test.mjs" "${adapted_config}"
  rm -f -- "${adapted_config}"
  trap - EXIT
  printf 'gateway Caddy syntax valid with %s\n' "${actual_version}"
else
  printf 'gateway static policy valid; Caddy syntax check skipped (caddy not installed)\n'
fi

readiness="$(node -e '
  const manifest = require(process.argv[1]);
  process.stdout.write(manifest.cutoverReadiness.status);
' "${GATEWAY_DIR}/release-manifest.json")"
if [[ "${readiness}" != "ready" ]]; then
  blocker="$(node -e '
    const manifest = require(process.argv[1]);
    process.stdout.write(`${manifest.cutoverReadiness.blockerCode}: ${manifest.cutoverReadiness.detail}`);
  ' "${GATEWAY_DIR}/release-manifest.json")"
  printf 'gateway cutover blocked: %s\n' "${blocker}" >&2
  exit 1
fi
