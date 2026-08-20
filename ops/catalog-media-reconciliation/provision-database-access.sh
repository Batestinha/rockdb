#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export LC_ALL=C

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
owner_url_file="${TOPOMARE_RECONCILIATION_OWNER_DATABASE_URL_FILE:-}"
password_file="${TOPOMARE_RECONCILIATION_DATABASE_PASSWORD_FILE:-}"
expiry_file="${TOPOMARE_RECONCILIATION_DATABASE_EXPIRY_FILE:-}"
[[ -n "${owner_url_file}" && -n "${password_file}" && -n "${expiry_file}" ]] || {
  printf '%s\n' 'error: set exact owner URL, reconciler password, and bounded expiry files' >&2
  exit 1
}
command -v node >/dev/null && command -v psql >/dev/null || {
  printf '%s\n' 'error: node and psql are required' >&2
  exit 1
}

session_dir="$(mktemp -d /tmp/topomare-media-reconciler-psql.XXXXXX)"
pgpass_fd=''
cleanup() {
  [[ -z "${pgpass_fd}" ]] || exec {pgpass_fd}<&-
  find "${session_dir}" -depth -delete
}
trap cleanup EXIT
service_file="${session_dir}/service.conf"
pgpass_file="${session_dir}/pgpass"
node "${script_dir}/prepare-psql-session.mjs" service "${owner_url_file}" "${service_file}"
node "${script_dir}/prepare-psql-session.mjs" pgpass "${owner_url_file}" >"${pgpass_file}"
exec {pgpass_fd}<"${pgpass_file}"
find "${pgpass_file}" -maxdepth 0 -type f -delete

{
  printf '%s\n' \
    '\set ON_ERROR_STOP on' \
    'CREATE TEMP TABLE pg_temp.media_reconciler_password_input (value text NOT NULL);' \
    'CREATE TEMP TABLE pg_temp.media_reconciler_expiry_input (value text NOT NULL);' \
    '\copy pg_temp.media_reconciler_password_input (value) FROM STDIN'
  node "${script_dir}/prepare-psql-session.mjs" password "${password_file}"
  printf '%s\n' '\.' '\copy pg_temp.media_reconciler_expiry_input (value) FROM STDIN'
  node "${script_dir}/prepare-psql-session.mjs" expiry "${expiry_file}"
  printf '%s\n' '\.'
} | PGSERVICEFILE="${service_file}" PGPASSFILE="/proc/self/fd/${pgpass_fd}" \
  PGSERVICE=topomare_media_reconciler_provisioner \
  psql --no-psqlrc --file=- --file="${script_dir}/provision-database-access.sql"
