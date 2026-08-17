#!/usr/bin/env bash
set -Eeuo pipefail

[[ -n "${TOPOMARE_DRAWPILE_ARGV_CAPTURE:-}" ]] || exit 2
tr '\0' '\n' </proc/$$/cmdline >"${TOPOMARE_DRAWPILE_ARGV_CAPTURE}"
env >"${TOPOMARE_DRAWPILE_ARGV_CAPTURE}.environment"
if [[ -n "${PGSERVICEFILE:-}" ]]; then
  find "$(dirname -- "${PGSERVICEFILE}")" -maxdepth 1 -type f \
    -exec sh -c 'for file do printf "FILE %s\n" "$file"; sed -n "1,200p" "$file"; done' sh {} + \
    >"${TOPOMARE_DRAWPILE_ARGV_CAPTURE}.generated-files"
fi
dd of=/dev/null status=none
