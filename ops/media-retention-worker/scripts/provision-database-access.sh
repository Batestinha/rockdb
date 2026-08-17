#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"
media_retention_require_command psql
media_retention_require_command node

admin_url_file="${TOPOMARE_MEDIA_RETENTION_ADMIN_DATABASE_URL_FILE:-}"
password_file="${TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE:-}"
[[ -n "${admin_url_file}" && -n "${password_file}" ]] ||
  media_retention_die 'set the media retention worker admin URL and password files'

session_dir="$(mktemp -d /tmp/topomare-media-retention-psql.XXXXXX)"
pgpass_fd=''
cleanup() {
  if [[ -n "${pgpass_fd}" ]]; then
    exec {pgpass_fd}<&-
  fi
  find "${session_dir}" -depth -delete
}
trap cleanup EXIT
service_file="${session_dir}/service.conf"
pgpass_file="${session_dir}/pgpass"
node "${script_dir}/prepare-psql-session.mjs" service \
  "${admin_url_file}" "${service_file}"
node "${script_dir}/prepare-psql-session.mjs" pgpass "${admin_url_file}" \
  >"${pgpass_file}"
exec {pgpass_fd}<"${pgpass_file}"
find "${pgpass_file}" -maxdepth 0 -type f -delete

emit_password_copy() {
  printf '%s\n' \
    '\set ON_ERROR_STOP on' \
    'CREATE TEMP TABLE pg_temp.media_retention_worker_password_input (value text NOT NULL);' \
    '\copy pg_temp.media_retention_worker_password_input (value) FROM STDIN'
  node "${script_dir}/prepare-psql-session.mjs" worker-password "${password_file}"
  printf '%s\n' '\.'
}

unset TOPOMARE_MEDIA_RETENTION_ADMIN_DATABASE_URL_FILE
unset TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE
emit_password_copy | \
  PGSERVICEFILE="${service_file}" PGPASSFILE="/proc/self/fd/${pgpass_fd}" \
    PGSERVICE=topomare_media_retention_admin \
    psql --no-psqlrc --file=- \
      --file="${media_retention_runtime_dir}/provision-database-access.sql"
