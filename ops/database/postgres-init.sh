#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

read_secret() {
  local value_name=$1 file_name=$2 value file
  value=${!value_name-}
  file=${!file_name-}
  if [[ -n ${value} && -n ${file} ]]; then
    printf '%s and %s are mutually exclusive\n' "${value_name}" "${file_name}" >&2
    exit 78
  fi
  if [[ -n ${file} ]]; then
    [[ ${file} == /* && -f ${file} && ! -L ${file} ]] || {
      printf '%s must name one absolute regular non-symlink secret file\n' "${file_name}" >&2
      exit 78
    }
    value=$(<"${file}")
  fi
  [[ -n ${value} ]] || {
    printf '%s or %s is required\n' "${value_name}" "${file_name}" >&2
    exit 78
  }
  printf '%s' "${value}"
}

bootstrap_password=$(read_secret POSTGRES_PASSWORD POSTGRES_PASSWORD_FILE)
migrator_password=$(read_secret ROCKDB_MIGRATOR_PASSWORD ROCKDB_MIGRATOR_PASSWORD_FILE)
api_password=$(read_secret ROCKDB_API_PASSWORD ROCKDB_API_PASSWORD_FILE)
publisher_password=$(read_secret ROCKDB_PUBLISHER_PASSWORD ROCKDB_PUBLISHER_PASSWORD_FILE)
reconciliation_password=$(read_secret ROCKDB_RECONCILIATION_PASSWORD ROCKDB_RECONCILIATION_PASSWORD_FILE)

password_names=(bootstrap_password migrator_password api_password publisher_password reconciliation_password)
declare -A observed_passwords=()
for password_name in "${password_names[@]}"; do
  password=${!password_name}
  if [[ ! ${password} =~ ^[A-Za-z0-9_-]{32,}$ || ${password} == replace-* ]]; then
    printf '%s must be a URL-safe secret of at least 32 characters\n' "${password_name}" >&2
    exit 78
  fi
  if [[ -n ${observed_passwords[${password}]+set} ]]; then
    printf 'RockDB database passwords must be pairwise distinct\n' >&2
    exit 78
  fi
  observed_passwords[${password}]=1
done

{
  printf '\\set migrator_password %s\n' "${migrator_password}"
  printf '\\set api_password %s\n' "${api_password}"
  printf '\\set publisher_password %s\n' "${publisher_password}"
  printf '\\set reconciliation_password %s\n' "${reconciliation_password}"
  cat <<'SQL'
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE ROLE rockdb_api_read
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE rockdb_api_write
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE rockdb_reconciliation
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

SELECT format(
  'CREATE ROLE rockdb_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'migrator_password'
) \gexec
SELECT format(
  'CREATE ROLE rockdb_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L IN ROLE rockdb_api_read',
  :'api_password'
) \gexec
SELECT format(
  'CREATE ROLE rockdb_publisher LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L IN ROLE rockdb_api_write',
  :'publisher_password'
) \gexec
SELECT format(
  'CREATE ROLE rockdb_reconciliation_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L IN ROLE rockdb_reconciliation',
  :'reconciliation_password'
) \gexec

SELECT format('ALTER DATABASE %I OWNER TO rockdb_migrator', current_database()) \gexec
REVOKE ALL ON DATABASE rockdb FROM PUBLIC;
GRANT CONNECT ON DATABASE rockdb TO
  rockdb_migrator, rockdb_api, rockdb_publisher, rockdb_reconciliation_worker;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO rockdb_migrator;
-- A schema-scoped restore retains the migration ledger but does not include
-- public's ACL. Restore targets need the same extension access as migration006.
GRANT USAGE ON SCHEMA public TO
  rockdb_api_read, rockdb_api_write, rockdb_reconciliation;
SQL
} | psql --set=ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}"

unset bootstrap_password migrator_password api_password publisher_password reconciliation_password
unset password password_name password_names observed_passwords
unset -f read_secret

marker_path=${PGDATA:?missing PGDATA}/.rockdb-initialized
marker_temporary=${marker_path}.tmp.$$
printf '%s\n' ROCKDB_POSTGRES_INITIALIZED_V1 >"${marker_temporary}"
chmod 0600 "${marker_temporary}"
mv -f -- "${marker_temporary}" "${marker_path}"
