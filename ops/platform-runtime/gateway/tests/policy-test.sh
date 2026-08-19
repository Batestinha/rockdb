#!/usr/bin/env bash
set -euo pipefail

GATEWAY_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
VALIDATOR="${GATEWAY_DIR}/scripts/validate.sh"

node "${GATEWAY_DIR}/tests/policy-test.mjs"

"${VALIDATOR}"

printf 'gateway reduced-launch environment valid\n'
