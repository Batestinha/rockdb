#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

database_host="${TOPOMARE_DATABASE_HOST:-database}"
database_port="${TOPOMARE_DATABASE_PORT:-5432}"
database_name="${TOPOMARE_DATABASE_NAME:-topomare}"
database_owner="${TOPOMARE_DATABASE_OWNER:-topomare_owner}"
owner_password_file="${TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE:-/run/secrets/postgres-owner-password}"
runtime_password_file="${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE:-/run/secrets/runtime-database-password}"
catalog_password_file="${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE:-/run/secrets/catalog-database-password}"
mergin_password_file="${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE:-/run/secrets/mergin-worker-database-password}"
contract_file="${TOPOMARE_SERVICE_DATABASE_ROLES_CONTRACT_FILE:-/contracts/provision-service-database-roles.sql}"

die() {
  printf 'service database role provisioning failed: %s\n' "$1" >&2
  exit 1
}

command -v psql >/dev/null 2>&1 || die 'psql is unavailable'
command -v stat >/dev/null 2>&1 || die 'stat is unavailable'
[[ "${database_port}" =~ ^[1-9][0-9]{0,4}$ && "${database_port}" -le 65535 ]] ||
  die 'database port is invalid'
[[ "${database_name}" == topomare && "${database_owner}" == topomare_owner ]] ||
  die 'database identity is not the canonical Topomare owner boundary'
[[ -f "${contract_file}" && ! -L "${contract_file}" ]] || die 'role contract is invalid'

for secret_file in \
  "${owner_password_file}" \
  "${runtime_password_file}" \
  "${catalog_password_file}" \
  "${mergin_password_file}"; do
  [[ -f "${secret_file}" && ! -L "${secret_file}" ]] || die 'a password file is not a regular non-symlink'
  [[ "$(stat -c '%u:%a' -- "${secret_file}")" == "${EUID}:600" ]] ||
    die 'password files must be service-owned mode 0600'
done

owner_password="$(<"${owner_password_file}")"
runtime_password="$(<"${runtime_password_file}")"
catalog_password="$(<"${catalog_password_file}")"
mergin_password="$(<"${mergin_password_file}")"
for password in \
  "${owner_password}" \
  "${runtime_password}" \
  "${catalog_password}" \
  "${mergin_password}"; do
  [[ "${password}" =~ ^[A-Za-z0-9_-]{32,256}$ ]] || die 'a database password has an invalid format'
done
[[ "${runtime_password}" != "${catalog_password}" \
  && "${runtime_password}" != "${mergin_password}" \
  && "${catalog_password}" != "${mergin_password}" ]] ||
  die 'service database passwords must be distinct'

session_dir="$(mktemp -d /tmp/topomare-service-database-roles.XXXXXX)"
cleanup() {
  find "${session_dir}" -depth -delete
}
trap cleanup EXIT
pgpass_file="${session_dir}/pgpass"
printf '%s:%s:%s:%s:%s\n' \
  "${database_host}" "${database_port}" "${database_name}" \
  "${database_owner}" "${owner_password}" >"${pgpass_file}"
chmod 0600 "${pgpass_file}"
unset owner_password

emit_password_input() {
  printf '%s\n' \
    '\set ON_ERROR_STOP on' \
    'CREATE TEMP TABLE pg_temp.topomare_service_role_password_input (role_name name PRIMARY KEY, password text NOT NULL);' \
    '\copy pg_temp.topomare_service_role_password_input (role_name, password) FROM STDIN'
  printf 'topomare_runtime\t%s\n' "${runtime_password}"
  printf 'topomare_catalog_publisher\t%s\n' "${catalog_password}"
  printf 'topomare_mergin_worker\t%s\n' "${mergin_password}"
  printf '%s\n' '\.'
}

emit_password_input | \
  PGPASSFILE="${pgpass_file}" psql --no-psqlrc \
    --host="${database_host}" \
    --port="${database_port}" \
    --username="${database_owner}" \
    --dbname="${database_name}" \
    --set=ON_ERROR_STOP=1 \
    --file=- \
    --file="${contract_file}"
unset runtime_password catalog_password mergin_password password
