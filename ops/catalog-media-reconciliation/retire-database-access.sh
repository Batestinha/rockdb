#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export LC_ALL=C

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
owner_url_file="${TOPOMARE_RECONCILIATION_OWNER_DATABASE_URL_FILE:-}"
password_file="${TOPOMARE_RECONCILIATION_DATABASE_PASSWORD_FILE:-}"
expiry_file="${TOPOMARE_RECONCILIATION_DATABASE_EXPIRY_FILE:-}"
[[ -n "${owner_url_file}" && -n "${password_file}" && -n "${expiry_file}" ]] || {
  printf '%s\n' 'error: set owner URL and exact reconciler credential/expiry files to retire' >&2
  exit 1
}

session_dir="$(mktemp -d /tmp/topomare-media-reconciler-retire.XXXXXX)"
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
PGSERVICEFILE="${service_file}" PGPASSFILE="/proc/self/fd/${pgpass_fd}" \
  PGSERVICE=topomare_media_reconciler_provisioner \
  psql --no-psqlrc --file="${script_dir}/retire-database-access.sql"
node "${script_dir}/remove-retired-secret.mjs" "${password_file}" "${expiry_file}"
