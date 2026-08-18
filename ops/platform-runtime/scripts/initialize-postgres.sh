#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command docker
platform_load_env

[[ "${EUID}" -eq 0 ]] || platform_die "production database initialization requires the deployment root"
for key in TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE \
  TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE \
  TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE \
  TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE; do
  platform_require_secret_file "${!key:-}" "${TOPOMARE_POSTGRES_UID}"
done
sentinel="${TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE:-}"
platform_require_secret_file "${sentinel}" "${TOPOMARE_POSTGRES_UID}"
[[ "$(<"${sentinel}")" == TOPOMARE_POSTGRES_INITIALIZE_V1 ]] ||
  platform_die "Postgres initialization sentinel content is invalid"

data_dir="${TOPOMARE_POSTGRES_DATA_DIR:-}"
[[ -d "${data_dir}" && ! -L "${data_dir}" ]] || platform_die "Postgres data directory is invalid"
canonical_data_dir="$(realpath -e -- "${data_dir}")"
if [[ "${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}" == 1 ]]; then
  [[ "${canonical_data_dir}" == /tmp/topomare-platform-runtime-startup-test.*/postgres ]] ||
    platform_die "disposable Postgres data directory is outside the exact startup-test root"
else
  [[ "${canonical_data_dir}" == /var/lib/topomare/postgres || "${canonical_data_dir}" == /srv/topomare/postgres ]] ||
    platform_die "Postgres data directory is outside the approved dedicated paths"
fi
[[ "$(stat -c '%u:%a' -- "${canonical_data_dir}")" == "${TOPOMARE_POSTGRES_UID}:700" ]] ||
  platform_die "Postgres data directory must be service-owned mode 0700"
[[ ! -e "${data_dir}/PG_VERSION" ]] || platform_die "Postgres is already initialized"
[[ -z "$(find "${data_dir}" -mindepth 1 -maxdepth 1 -print -quit)" ]] ||
  platform_die "Postgres initialization requires an exactly empty data directory"

"${script_dir}/prepare-selinux-contexts.sh" >/dev/null

cleanup() {
  platform_compose --profile initialize rm --force --stop database-initialize >/dev/null 2>&1 || true
}
trap cleanup EXIT

platform_compose --profile initialize up --detach database-initialize >/dev/null
container_id="$(platform_compose --profile initialize ps --quiet database-initialize)"
[[ -n "${container_id}" ]] || platform_die "Postgres initialization container did not start"

for attempt in {1..90}; do
  running="$(docker inspect --format '{{.State.Running}}' "${container_id}")"
  state="$(docker inspect --format '{{.State.Status}}' "${container_id}")"
  health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "${container_id}")"
  [[ "${running}" == true && "${health}" == healthy ]] && break
  if [[ "${running}" != true || "${state}" == dead || "${attempt}" == 90 ]]; then
    docker logs --tail 200 "${container_id}" >&2
    platform_die "Postgres initialization did not become healthy"
  fi
  sleep 1
done

platform_compose --profile initialize rm --force --stop database-initialize >/dev/null
[[ -s "${data_dir}/PG_VERSION" ]] || platform_die "Postgres initialization receipt is absent"
unlink -- "${sentinel}"
trap - EXIT
printf 'Postgres cluster initialized once; the authorization sentinel was retired\n'
