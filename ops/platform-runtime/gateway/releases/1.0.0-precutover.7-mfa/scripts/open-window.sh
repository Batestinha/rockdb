#!/usr/bin/env bash
set -euo pipefail

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

TOPOMARE_ACTIVE_CADDYFILE=/etc/caddy/Caddyfile
TOPOMARE_CANDIDATE_CADDYFILE=/etc/caddy/Caddyfile.topomare-precutover.7-mfa.candidate
TOPOMARE_ROLLBACK_CADDYFILE=/etc/caddy/Caddyfile.before-topomare-mfa-1.0.0-precutover.7-mfa
TOPOMARE_EXPIRY_HELPER=/usr/local/libexec/topomare/expire-mfa-window-1.0.0-precutover.7-mfa
TOPOMARE_EXPIRY_SERVICE=/etc/systemd/system/topomare-mfa-window-expiry.service
TOPOMARE_FAIL_CLOSED_SERVICE=/etc/systemd/system/topomare-mfa-window-fail-closed.service
TOPOMARE_EXPIRY_TIMER=/etc/systemd/system/topomare-mfa-window-expiry.timer
TOPOMARE_CANDIDATE_SHA256=2d26116720d688383c7d9905d311cb8e0f4168932b5c173ce6188e42ce435112
TOPOMARE_ROLLBACK_SHA256=3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be
TOPOMARE_HELPER_SHA256=ead79d8956378a28511e1777ff53e49f6147790f72ebc7c6c4b25141fd8ea4e6
TOPOMARE_SERVICE_SHA256=11906eb7ca7365b74dd68c120d541a1d2e764c8cd3e2094a402c807ed9282fa1
TOPOMARE_FAIL_CLOSED_SERVICE_SHA256=88868754ef6748a4fb7756f80edf1260432d68363d321ecb6a2bbe0882eccf01

[[ "$(id -u)" == 0 ]] || {
  printf 'MFA window opening must run as root\n' >&2
  exit 1
}

[[ ! -L /run/lock/topomare ]]
install -d -o root -g root -m 0700 /run/lock/topomare
[[ "$(stat -c '%U:%G %a' /run/lock/topomare)" == 'root:root 700' ]]
exec 9>/run/lock/topomare/mfa-window.lock
chmod 0600 /run/lock/topomare/mfa-window.lock
flock --exclusive --timeout 10 9

topomare_assert_root_file() {
  local topomare_path="$1"
  local topomare_mode="$2"
  local topomare_sha256="$3"
  [[ -f "${topomare_path}" && ! -L "${topomare_path}" ]]
  [[ "$(stat -c '%U:%G %a' "${topomare_path}")" == "root:root ${topomare_mode}" ]]
  [[ "$(sha256sum "${topomare_path}" | cut -d ' ' -f 1)" == "${topomare_sha256}" ]]
}

[[ "$(caddy version | awk '{print $1}')" == v2.10.2 ]]
topomare_assert_root_file "${TOPOMARE_ACTIVE_CADDYFILE}" 644 "${TOPOMARE_ROLLBACK_SHA256}"
topomare_assert_root_file "${TOPOMARE_ROLLBACK_CADDYFILE}" 644 "${TOPOMARE_ROLLBACK_SHA256}"
topomare_assert_root_file "${TOPOMARE_CANDIDATE_CADDYFILE}" 644 "${TOPOMARE_CANDIDATE_SHA256}"
topomare_assert_root_file "${TOPOMARE_EXPIRY_HELPER}" 755 "${TOPOMARE_HELPER_SHA256}"
topomare_assert_root_file "${TOPOMARE_EXPIRY_SERVICE}" 644 "${TOPOMARE_SERVICE_SHA256}"
topomare_assert_root_file "${TOPOMARE_FAIL_CLOSED_SERVICE}" 644 "${TOPOMARE_FAIL_CLOSED_SERVICE_SHA256}"
[[ -f "${TOPOMARE_EXPIRY_TIMER}" && ! -L "${TOPOMARE_EXPIRY_TIMER}" ]]
[[ "$(stat -c '%U:%G %a' "${TOPOMARE_EXPIRY_TIMER}")" == 'root:root 644' ]]
grep --fixed-strings --line-regexp --quiet 'Persistent=true' "${TOPOMARE_EXPIRY_TIMER}"
grep --fixed-strings --line-regexp --quiet 'Unit=topomare-mfa-window-expiry.service' "${TOPOMARE_EXPIRY_TIMER}"
[[ "$(grep --count '^OnCalendar=' "${TOPOMARE_EXPIRY_TIMER}")" == 1 ]]

systemctl is-enabled --quiet topomare-mfa-window-expiry.timer
systemctl is-active --quiet topomare-mfa-window-expiry.timer
topomare_next_elapse="$(systemctl show topomare-mfa-window-expiry.timer \
  --property=NextElapseUSecRealtime --value)"
[[ -n "${topomare_next_elapse}" && "${topomare_next_elapse}" != n/a ]]
topomare_deadline_epoch="$(date --date="${topomare_next_elapse}" '+%s')"
topomare_now_epoch="$(date '+%s')"
((topomare_deadline_epoch >= topomare_now_epoch + 60))
((topomare_deadline_epoch <= topomare_now_epoch + 1800))

# From this point onward any failure closes the window through the verified
# independent helper; a helper failure stops Caddy fail-closed.
topomare_close_on_error() {
  flock --unlock 9 || true
  exec 9>&-
  timeout 30s "${TOPOMARE_EXPIRY_HELPER}" || \
    timeout 15s systemctl stop caddy || \
    timeout 15s systemctl kill --kill-whom=all --signal=KILL caddy || true
  printf 'MFA window open failed and the gateway was returned fail-closed\n' >&2
}
trap topomare_close_on_error ERR

timeout 15s caddy validate --config "${TOPOMARE_CANDIDATE_CADDYFILE}" --adapter caddyfile
topomare_assert_root_file "${TOPOMARE_CANDIDATE_CADDYFILE}" 644 "${TOPOMARE_CANDIDATE_SHA256}"
timeout 15s caddy reload --config "${TOPOMARE_CANDIDATE_CADDYFILE}" --adapter caddyfile
topomare_assert_root_file "${TOPOMARE_ACTIVE_CADDYFILE}" 644 "${TOPOMARE_ROLLBACK_SHA256}"
trap - ERR

printf 'MFA enrollment window open in memory; persistent expiry is %s\n' \
  "${topomare_next_elapse}"
