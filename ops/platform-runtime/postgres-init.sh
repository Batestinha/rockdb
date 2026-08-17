#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_password_file="${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE:?missing runtime database password file}"
keycloak_password_file="${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_FILE:?missing Keycloak database password file}"

[[ -f "${runtime_password_file}" && ! -L "${runtime_password_file}" ]] || {
  echo 'runtime database password file must be a regular non-symlink' >&2
  exit 1
}
[[ -f "${keycloak_password_file}" && ! -L "${keycloak_password_file}" ]] || {
  echo 'Keycloak database password file must be a regular non-symlink' >&2
  exit 1
}

runtime_password="$(<"${runtime_password_file}")"
keycloak_password="$(<"${keycloak_password_file}")"
[[ ${#runtime_password} -ge 32 && "${runtime_password}" != *$'\n'* && "${runtime_password}" != *$'\r'* ]] || {
  echo 'runtime database password is invalid' >&2
  exit 1
}
[[ ${#keycloak_password} -ge 32 && "${keycloak_password}" != *$'\n'* && "${keycloak_password}" != *$'\r'* ]] || {
  echo 'Keycloak database password is invalid' >&2
  exit 1
}

psql --set=ON_ERROR_STOP=1 --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  --set=runtime_password="${runtime_password}" \
  --set=keycloak_password="${keycloak_password}" <<'SQL'
SELECT format(
  'CREATE ROLE topomare_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'runtime_password'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'topomare_runtime') \gexec

SELECT format(
  'CREATE ROLE topomare_keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'keycloak_password'
) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'topomare_keycloak') \gexec

ALTER ROLE topomare_runtime PASSWORD :'runtime_password';
ALTER ROLE topomare_keycloak PASSWORD :'keycloak_password';

SELECT 'CREATE DATABASE topomare_keycloak OWNER topomare_keycloak'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'topomare_keycloak') \gexec

REVOKE ALL ON DATABASE topomare_keycloak FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE topomare_keycloak TO topomare_keycloak;
SQL

unset runtime_password keycloak_password
