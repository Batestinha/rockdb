#!/usr/bin/env bash
set -euo pipefail

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

TOPOMARE_ACTIVE_CADDYFILE=/etc/caddy/Caddyfile
TOPOMARE_EXPIRY_HELPER=/usr/local/libexec/topomare/expire-mfa-window-1.0.0-precutover.7-mfa
TOPOMARE_EXPIRY_SERVICE=/etc/systemd/system/topomare-mfa-window-expiry.service
TOPOMARE_FAIL_CLOSED_SERVICE=/etc/systemd/system/topomare-mfa-window-fail-closed.service
TOPOMARE_EXPIRY_TIMER=/etc/systemd/system/topomare-mfa-window-expiry.timer
TOPOMARE_ROLLBACK_SHA256=3ab6b744f314f30a62b10144744137faa0e0422a3ada8e085487d87d446a47be
TOPOMARE_HELPER_SHA256=ead79d8956378a28511e1777ff53e49f6147790f72ebc7c6c4b25141fd8ea4e6
TOPOMARE_SERVICE_SHA256=11906eb7ca7365b74dd68c120d541a1d2e764c8cd3e2094a402c807ed9282fa1
TOPOMARE_FAIL_CLOSED_SERVICE_SHA256=88868754ef6748a4fb7756f80edf1260432d68363d321ecb6a2bbe0882eccf01

[[ "$(id -u)" == 0 ]] || {
  printf 'MFA expiry arming must run as root\n' >&2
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

# The boot configuration must remain .6. The .7 candidate is loaded through
# Caddy's admin API only after this persistent timer is armed.
topomare_assert_root_file "${TOPOMARE_ACTIVE_CADDYFILE}" 644 "${TOPOMARE_ROLLBACK_SHA256}"
topomare_assert_root_file "${TOPOMARE_EXPIRY_HELPER}" 755 "${TOPOMARE_HELPER_SHA256}"
topomare_assert_root_file "${TOPOMARE_EXPIRY_SERVICE}" 644 "${TOPOMARE_SERVICE_SHA256}"
topomare_assert_root_file "${TOPOMARE_FAIL_CLOSED_SERVICE}" 644 "${TOPOMARE_FAIL_CLOSED_SERVICE_SHA256}"
[[ "$(stat -c '%U:%G %a' /usr/local/libexec/topomare)" == 'root:root 755' ]]
[[ ! -e "${TOPOMARE_EXPIRY_TIMER}" && ! -L "${TOPOMARE_EXPIRY_TIMER}" ]]

TOPOMARE_DEADLINE="$(date --utc --date='+30 minutes' '+%Y-%m-%d %H:%M:%S UTC')"
TOPOMARE_TIMER_TEMP="$(mktemp --tmpdir=/etc/systemd/system .topomare-mfa-window-expiry.timer.XXXXXXXX)"
trap 'rm -f -- "${TOPOMARE_TIMER_TEMP}"' EXIT
printf '%s\n' \
  '[Unit]' \
  'Description=Persistent Topomare MFA enrollment window deadline' \
  '' \
  '[Timer]' \
  "OnCalendar=${TOPOMARE_DEADLINE}" \
  'Persistent=true' \
  'AccuracySec=1s' \
  'RandomizedDelaySec=0' \
  'Unit=topomare-mfa-window-expiry.service' \
  '' \
  '[Install]' \
  'WantedBy=timers.target' >"${TOPOMARE_TIMER_TEMP}"
chown root:root "${TOPOMARE_TIMER_TEMP}"
chmod 0644 "${TOPOMARE_TIMER_TEMP}"
mv -- "${TOPOMARE_TIMER_TEMP}" "${TOPOMARE_EXPIRY_TIMER}"
trap - EXIT

systemctl daemon-reload
systemctl enable --now topomare-mfa-window-expiry.timer
systemctl is-enabled --quiet topomare-mfa-window-expiry.timer
systemctl is-active --quiet topomare-mfa-window-expiry.timer
topomare_next_elapse="$(systemctl show topomare-mfa-window-expiry.timer \
  --property=NextElapseUSecRealtime --value)"
[[ -n "${topomare_next_elapse}" && "${topomare_next_elapse}" != n/a ]]

printf 'persistent MFA expiry armed for %s (%s)\n' \
  "${TOPOMARE_DEADLINE}" "${topomare_next_elapse}"
