#!/bin/sh
set -eu
umask 077
install -d -o pwuser -g pwuser -m 700 /run/private/credentials
install -d -o pwuser -g pwuser -m 700 /run/private/home
for role in viewer contributor_a contributor_b admin; do
  install -o pwuser -g pwuser -m 600 "/run/machine-credentials/$role.json" "/run/private/credentials/$role.json"
done
chown -hR pwuser:pwuser /out
if [ "${ROCKDB_E2E_HARDWARE:-}" = "1" ]; then
  install -o pwuser -g pwuser -m 600 /run/xauthority /run/private/xauthority
  export XAUTHORITY=/run/private/xauthority
  exec runuser -u pwuser -- env HOME=/run/private/home XDG_CACHE_HOME=/run/private/home/.cache XDG_CONFIG_HOME=/run/private/home/.config node /suite/run.mjs --credentials /run/private/credentials --output /out "$@"
fi
if [ "${1:-}" = "--runtime-smoke" ]; then
  exec runuser -u pwuser -- env HOME=/run/private/home XDG_CACHE_HOME=/run/private/home/.cache XDG_CONFIG_HOME=/run/private/home/.config xvfb-run -a --server-args='-screen 0 1440x1000x24 -nolisten tcp' node /suite/smoke.mjs
fi
exec runuser -u pwuser -- env HOME=/run/private/home XDG_CACHE_HOME=/run/private/home/.cache XDG_CONFIG_HOME=/run/private/home/.config xvfb-run -a --server-args='-screen 0 1440x1000x24 -nolisten tcp' node /suite/run.mjs --credentials /run/private/credentials --output /out "$@"
