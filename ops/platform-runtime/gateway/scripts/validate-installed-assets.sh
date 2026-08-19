#!/usr/bin/env bash
set -euo pipefail

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

if ((EUID != 0)); then
  printf 'installed landing asset validation must run as root\n' >&2
  exit 1
fi

command -v runuser >/dev/null 2>&1 || {
  printf 'installed landing asset validation requires runuser\n' >&2
  exit 1
}
getent passwd caddy >/dev/null || {
  printf 'installed landing asset validation requires the caddy service user\n' >&2
  exit 1
}

TOPOMARE_ASSET_ROOT=/usr/share/caddy/topomare/1.0.0-precutover.6
TOPOMARE_INDEX_SHA256=4ac5dc670e4aa5439e7ce94f570b507854f8ec9d2e41f14f4a311ad8d0d0cab2
TOPOMARE_STYLESHEET_SHA256=0423c4e97c7f9f295d7bbd0ba65f382d8e5840ca03f4bde2861238ce5f4f2653

[[ -d "${TOPOMARE_ASSET_ROOT}" && ! -L "${TOPOMARE_ASSET_ROOT}" ]] || {
  printf 'landing release root is absent, not a directory, or a symlink\n' >&2
  exit 1
}
[[ "$(readlink -e -- "${TOPOMARE_ASSET_ROOT}")" == "${TOPOMARE_ASSET_ROOT}" ]] || {
  printf 'landing release root does not resolve to its exact reviewed path\n' >&2
  exit 1
}
[[ "$(stat -c '%a %U:%G' -- "${TOPOMARE_ASSET_ROOT}")" == '755 root:root' ]] || {
  printf 'landing release root must be mode 0755 and root:root\n' >&2
  exit 1
}

mapfile -t topomare_asset_entries < <(
  find "${TOPOMARE_ASSET_ROOT}" -mindepth 1 -maxdepth 1 -printf '%f\n' | LC_ALL=C sort
)
[[ "${#topomare_asset_entries[@]}" == 2 \
   && "${topomare_asset_entries[0]}" == 'index.html' \
   && "${topomare_asset_entries[1]}" == 'style.css' ]] || {
  printf 'landing release root must contain exactly index.html and style.css\n' >&2
  exit 1
}

for topomare_asset_name in index.html style.css; do
  topomare_asset_path="${TOPOMARE_ASSET_ROOT}/${topomare_asset_name}"
  [[ -f "${topomare_asset_path}" && ! -L "${topomare_asset_path}" ]] || {
    printf 'landing asset %s is absent, not a regular file, or a symlink\n' \
      "${topomare_asset_name}" >&2
    exit 1
  }
  [[ "$(stat -c '%a %U:%G' -- "${topomare_asset_path}")" == '644 root:root' ]] || {
    printf 'landing asset %s must be mode 0644 and root:root\n' \
      "${topomare_asset_name}" >&2
    exit 1
  }
  runuser -u caddy -- test -r "${topomare_asset_path}" || {
    printf 'landing asset %s is not readable by the caddy service user\n' \
      "${topomare_asset_name}" >&2
    exit 1
  }
done

[[ "$(sha256sum -- "${TOPOMARE_ASSET_ROOT}/index.html" | cut -d ' ' -f 1)" == \
   "${TOPOMARE_INDEX_SHA256}" ]] || {
  printf 'installed index.html digest drifted\n' >&2
  exit 1
}
[[ "$(sha256sum -- "${TOPOMARE_ASSET_ROOT}/style.css" | cut -d ' ' -f 1)" == \
   "${TOPOMARE_STYLESHEET_SHA256}" ]] || {
  printf 'installed style.css digest drifted\n' >&2
  exit 1
}

printf 'gateway installed standalone landing assets valid\n'
