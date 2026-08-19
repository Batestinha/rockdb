#!/usr/bin/env bash
set -euo pipefail

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

TOPOMARE_ACTIVE_CADDYFILE=/etc/caddy/Caddyfile
TOPOMARE_ROLLBACK_CADDYFILE=/etc/caddy/Caddyfile.before-topomare-mfa-1.0.0-precutover.7-mfa
TOPOMARE_ROLLBACK_SHA256=3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be

[[ "$(id -u)" == 0 ]] || {
  printf 'MFA expiry must run as root\n' >&2
  exit 1
}

# Every error after privilege validation stops Caddy. The temporary .7
# candidate is memory-only, so even lock setup failure cannot waive expiry.
topomare_fail_closed() {
  timeout 15s systemctl stop caddy || \
    timeout 15s systemctl kill --kill-whom=all --signal=KILL caddy || true
  printf 'MFA expiry could not restore the reviewed release; Caddy was stopped fail-closed\n' >&2
}
trap topomare_fail_closed ERR

[[ ! -L /run/lock/topomare ]]
install -d -o root -g root -m 0700 /run/lock/topomare
[[ "$(stat -c '%U:%G %a' /run/lock/topomare)" == 'root:root 700' ]]
exec 9>/run/lock/topomare/mfa-window.lock
chmod 0600 /run/lock/topomare/mfa-window.lock
flock --exclusive --timeout 10 9

# Anything except exact root-owned .6 on disk is a release invariant violation,
# not evidence that the window is already closed.
[[ -f "${TOPOMARE_ACTIVE_CADDYFILE}" && ! -L "${TOPOMARE_ACTIVE_CADDYFILE}" ]]
[[ "$(stat -c '%U:%G %a' "${TOPOMARE_ACTIVE_CADDYFILE}")" == 'root:root 644' ]]
topomare_active_sha256="$(sha256sum "${TOPOMARE_ACTIVE_CADDYFILE}" | cut -d ' ' -f 1)"
[[ "${topomare_active_sha256}" == "${TOPOMARE_ROLLBACK_SHA256}" ]]

[[ -f "${TOPOMARE_ROLLBACK_CADDYFILE}" && ! -L "${TOPOMARE_ROLLBACK_CADDYFILE}" ]]
[[ "$(stat -c '%U:%G %a' "${TOPOMARE_ROLLBACK_CADDYFILE}")" == 'root:root 644' ]]
[[ "$(sha256sum "${TOPOMARE_ROLLBACK_CADDYFILE}" | cut -d ' ' -f 1)" == "${TOPOMARE_ROLLBACK_SHA256}" ]]

TOPOMARE_ROLLBACK_TEMP="$(mktemp --tmpdir=/etc/caddy .Caddyfile.mfa-expiry.XXXXXXXX)"
trap 'rm -f -- "${TOPOMARE_ROLLBACK_TEMP}"' EXIT
install -o root -g root -m 0644 \
  "${TOPOMARE_ROLLBACK_CADDYFILE}" "${TOPOMARE_ROLLBACK_TEMP}"
timeout 15s caddy validate --config "${TOPOMARE_ROLLBACK_TEMP}" --adapter caddyfile
mv -- "${TOPOMARE_ROLLBACK_TEMP}" "${TOPOMARE_ACTIVE_CADDYFILE}"
trap - EXIT
[[ "$(stat -c '%U:%G %a' "${TOPOMARE_ACTIVE_CADDYFILE}")" == 'root:root 644' ]]
[[ "$(sha256sum "${TOPOMARE_ACTIVE_CADDYFILE}" | cut -d ' ' -f 1)" == "${TOPOMARE_ROLLBACK_SHA256}" ]]
timeout 15s caddy validate --config "${TOPOMARE_ACTIVE_CADDYFILE}" --adapter caddyfile
[[ "$(sha256sum "${TOPOMARE_ACTIVE_CADDYFILE}" | cut -d ' ' -f 1)" == "${TOPOMARE_ROLLBACK_SHA256}" ]]
timeout 15s caddy reload --config "${TOPOMARE_ACTIVE_CADDYFILE}" --adapter caddyfile
[[ "$(sha256sum "${TOPOMARE_ACTIVE_CADDYFILE}" | cut -d ' ' -f 1)" == "${TOPOMARE_ROLLBACK_SHA256}" ]]
trap - ERR
printf 'MFA enrollment gateway expired; standalone .6 gateway restored\n'
