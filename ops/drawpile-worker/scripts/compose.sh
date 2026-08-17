#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

drawpile_worker_require_command docker
"${script_dir}/prepare-selinux-contexts.sh" >/dev/null
drawpile_worker_load_env
drawpile_worker_compose "$@"
