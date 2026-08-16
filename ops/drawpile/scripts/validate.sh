#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${SCRIPT_DIR}/lib.sh"

usage() {
  printf 'usage: %s [--offline]\n' "${0##*/}" >&2
}

OFFLINE=0
if (( $# > 1 )); then
  usage
  exit 2
elif (( $# == 1 )); then
  [[ "$1" == '--offline' ]] || {
    usage
    exit 2
  }
  OFFLINE=1
fi

drawpile_load_env
drawpile_require_command docker
drawpile_validate_environment

COMPOSE_JSON="$(drawpile_compose config --format json)" || \
  drawpile_die 'Docker Compose could not render the Drawpile target'
drawpile_validate_compose_model "${COMPOSE_JSON}"

if (( OFFLINE == 1 )); then
  printf '%s\n' \
    'OFFLINE ONLY: structure is valid, but signer, handoff page, self-host client, state directory, and public gateway readiness were not established.' \
    'DO NOT DEPLOY from an offline-only validation result.'
  exit 0
fi

drawpile_validate_live_prerequisites
printf 'ready: Drawpile target %s; server %s/protocol %s; signer contract/page/API and complete pinned client-artifact/connection/CSP prerequisites passed\n' \
  "${DRAWPILE_TARGET_VERSION_EXPECTED}" "${DRAWPILE_RELEASE}" "${DRAWPILE_PROTOCOL_VERSION}"
