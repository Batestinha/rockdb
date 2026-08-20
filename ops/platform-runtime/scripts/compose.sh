#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command docker
"${script_dir}/host-publication.sh" prepare >/dev/null
"${script_dir}/ordinary-egress.sh" prepare >/dev/null
"${script_dir}/prepare-selinux-contexts.sh" >/dev/null
platform_load_env
platform_compose "$@"
