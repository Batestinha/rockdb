#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

drawpile_worker_require_command chcon
drawpile_worker_require_command docker
drawpile_worker_require_command getenforce
drawpile_worker_require_command node
drawpile_worker_require_command realpath
drawpile_worker_require_command stat
drawpile_worker_load_env

[[ "${EUID}" -eq 0 ]] ||
  drawpile_worker_die 'Drawpile worker SELinux bind preparation requires deployment root'
[[ "$(getenforce)" == Enforcing ]] ||
  drawpile_worker_die 'the production Drawpile worker requires enforcing SELinux'
docker info --format '{{json .SecurityOptions}}' | grep -q 'name=selinux' ||
  drawpile_worker_die 'the container engine is not enforcing SELinux isolation'
[[ "$(stat -c '%u:%a' -- "${drawpile_worker_env_file}")" == '0:600' ]] ||
  drawpile_worker_die 'the production environment must be root-owned mode 0600'

# The validator performs O_NOFOLLOW open/fstat/stable-read checks before any
# pathname is passed to the relabel operation.
node "${script_dir}/validate-inputs.mjs" >/dev/null

declare -a bind_sources=()
declare -a bind_parents=()
declare -A parent_seen=()
for key in TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE \
  TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE \
  TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE; do
  path="${!key:-}"
  parent="$(dirname -- "${path}")"
  [[ -d "${parent}" && ! -L "${parent}" ]] ||
    drawpile_worker_die "secret parent must be a real directory: ${parent}"
  canonical_parent="$(realpath -e -- "${parent}")"
  [[ "${canonical_parent}" == "${parent}" ]] ||
    drawpile_worker_die "secret parent must be canonical: ${parent}"
  [[ "$(stat -c '%u:%a' -- "${canonical_parent}")" == '0:700' ]] ||
    drawpile_worker_die "secret parent must be root-owned mode 0700: ${parent}"
  bind_sources+=("${path}")
  if [[ -z "${parent_seen[${canonical_parent}]:-}" ]]; then
    bind_parents+=("${canonical_parent}")
    parent_seen["${canonical_parent}"]=1
  fi
done

# Compose long bind syntax retains create_host_path:false but does not reliably
# forward z/Z on the production host. Apply the shared container file type
# explicitly; the three files' Unix ownership and mode remain the boundary.
chcon --no-dereference -t container_file_t -l s0 -- \
  "${bind_parents[@]}" "${bind_sources[@]}"
for path in "${bind_parents[@]}" "${bind_sources[@]}"; do
  context="$(stat -c '%C' -- "${path}")"
  [[ "${context}" == *:container_file_t:s0 ]] ||
    drawpile_worker_die "SELinux bind context was not applied: ${path} (${context})"
done

printf 'SELinux contexts prepared for exact Drawpile worker secret binds\n'
