#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_password_file="${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE:?missing runtime database password file}"
catalog_password_file="${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE:?missing Catalog publication database password file}"
mergin_password_file="${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE:?missing Mergin worker database password file}"
keycloak_password_file="${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_FILE:?missing Keycloak database password file}"

[[ -f "${runtime_password_file}" && ! -L "${runtime_password_file}" ]] || {
  echo 'runtime database password file must be a regular non-symlink' >&2
  exit 1
}
[[ -f "${catalog_password_file}" && ! -L "${catalog_password_file}" ]] || {
  echo 'Catalog publication database password file must be a regular non-symlink' >&2
  exit 1
}
[[ -f "${mergin_password_file}" && ! -L "${mergin_password_file}" ]] || {
  echo 'Mergin worker database password file must be a regular non-symlink' >&2
  exit 1
}
[[ -f "${keycloak_password_file}" && ! -L "${keycloak_password_file}" ]] || {
  echo 'Keycloak database password file must be a regular non-symlink' >&2
  exit 1
}

runtime_password="$(<"${runtime_password_file}")"
catalog_password="$(<"${catalog_password_file}")"
mergin_password="$(<"${mergin_password_file}")"
keycloak_password="$(<"${keycloak_password_file}")"
[[ ${#runtime_password} -ge 32 && "${runtime_password}" != *$'\n'* && "${runtime_password}" != *$'\r'* ]] || {
  echo 'runtime database password is invalid' >&2
  exit 1
}
[[ ${#catalog_password} -ge 32 && "${catalog_password}" != *$'\n'* && "${catalog_password}" != *$'\r'* ]] || {
  echo 'Catalog publication database password is invalid' >&2
  exit 1
}
[[ ${#mergin_password} -ge 32 && "${mergin_password}" != *$'\n'* && "${mergin_password}" != *$'\r'* ]] || {
  echo 'Mergin worker database password is invalid' >&2
  exit 1
}
[[ ${#keycloak_password} -ge 32 && "${keycloak_password}" != *$'\n'* && "${keycloak_password}" != *$'\r'* ]] || {
  echo 'Keycloak database password is invalid' >&2
  exit 1
}

[[ "${runtime_password}" != "${catalog_password}" \
   && "${runtime_password}" != "${mergin_password}" \
   && "${catalog_password}" != "${mergin_password}" ]] || {
  echo 'runtime, Catalog publication, and Mergin worker database passwords must differ' >&2
  exit 1
}

psql --set=ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  --set=runtime_password="${runtime_password}" \
  --set=catalog_password="${catalog_password}" \
  --set=mergin_password="${mergin_password}" \
  --set=keycloak_password="${keycloak_password}" <<'SQL'
SELECT format(
  'CREATE ROLE topomare_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS VALID UNTIL %L PASSWORD %L',
  'infinity',
  :'runtime_password'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'topomare_runtime') \gexec

SELECT format(
  'CREATE ROLE topomare_catalog_publisher LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS VALID UNTIL %L PASSWORD %L',
  'infinity',
  :'catalog_password'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'topomare_catalog_publisher') \gexec

SELECT format(
  'CREATE ROLE topomare_mergin_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS VALID UNTIL %L PASSWORD %L',
  'infinity',
  :'mergin_password'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'topomare_mergin_worker') \gexec

SELECT format(
  'CREATE ROLE topomare_keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'keycloak_password'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'topomare_keycloak') \gexec

ALTER ROLE topomare_runtime PASSWORD :'runtime_password';
ALTER ROLE topomare_catalog_publisher PASSWORD :'catalog_password';
ALTER ROLE topomare_mergin_worker PASSWORD :'mergin_password';
ALTER ROLE topomare_keycloak PASSWORD :'keycloak_password';

SELECT 'CREATE DATABASE topomare_keycloak OWNER topomare_keycloak'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'topomare_keycloak') \gexec

REVOKE ALL ON DATABASE topomare_keycloak FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE topomare_keycloak TO topomare_keycloak;
SQL

unset runtime_password catalog_password mergin_password keycloak_password
