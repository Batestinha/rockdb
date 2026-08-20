#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly RELEASE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
readonly CENTRAL_ROOT="$(cd "${RELEASE_ROOT}/../.." && pwd -P)"
: "${TOPOMARE_DRAWPILE_FULL_RELEASE_MANIFEST:?set absolute release manifest path}"
: "${TOPOMARE_DRAWPILE_SOURCE_REPOSITORY:?set absolute Drawpile fork repository}"

[[ "${TOPOMARE_DRAWPILE_FULL_RELEASE_MANIFEST}" == /* ]] || {
  printf '%s\n' 'release manifest path must be absolute' >&2
  exit 64
}
[[ "${TOPOMARE_DRAWPILE_SOURCE_REPOSITORY}" == /* ]] || {
  printf '%s\n' 'Drawpile source repository path must be absolute' >&2
  exit 64
}
readonly DRAWPILE_ROOT="$(realpath -e -- "${TOPOMARE_DRAWPILE_SOURCE_REPOSITORY}")"
[[ "$(git -C "${DRAWPILE_ROOT}" rev-parse --is-inside-work-tree 2>/dev/null)" == true ]] &&
  [[ "$(git -C "${DRAWPILE_ROOT}" rev-parse --show-toplevel)" == "${DRAWPILE_ROOT}" ]] || {
  printf '%s\n' 'Drawpile source path is not an exact Git worktree root' >&2
  exit 66
}

[[ -z "$(git -C "${CENTRAL_ROOT}" status --porcelain=v1 --untracked-files=all)" ]] || {
  printf '%s\n' 'Central source tree is not clean' >&2
  exit 65
}
[[ -z "$(git -C "${DRAWPILE_ROOT}" status --porcelain=v1 --untracked-files=all)" ]] || {
  printf '%s\n' 'Drawpile source tree is not clean' >&2
  exit 65
}
git -C "${DRAWPILE_ROOT}" merge-base --is-ancestor \
  ff243e30e25f5ee08b6d5e750a00b33e114ef8b9 HEAD || {
  printf '%s\n' 'Drawpile source does not descend from exact upstream 2.3.0' >&2
  exit 65
}

exec node "${RELEASE_ROOT}/scripts/validate-release-evidence.mjs" \
  "${TOPOMARE_DRAWPILE_FULL_RELEASE_MANIFEST}" \
  "$(git -C "${CENTRAL_ROOT}" rev-parse HEAD)" \
  "$(git -C "${CENTRAL_ROOT}" rev-parse 'HEAD^{tree}')" \
  "$(git -C "${DRAWPILE_ROOT}" rev-parse HEAD)" \
  "$(git -C "${DRAWPILE_ROOT}" rev-parse 'HEAD^{tree}')"
