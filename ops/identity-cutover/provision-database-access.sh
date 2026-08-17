#!/usr/bin/env bash
set -euo pipefail

identity_cutover_admin_database_url="${TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL:-}"
identity_cutover_importer_role="${TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE:-}"
identity_cutover_runtime_role="${TOPOMARE_RUNTIME_DATABASE_ROLE:-}"

if [[ -z "${identity_cutover_admin_database_url}" ]]; then
  echo 'TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL is required' >&2
  exit 2
fi
if [[ ! "${identity_cutover_admin_database_url}" =~ ^postgres(ql)?:// ]]; then
  echo 'TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL must be a PostgreSQL URL' >&2
  exit 2
fi
if [[ ! "${identity_cutover_importer_role}" =~ ^[a-z][a-z0-9_]{0,62}$ ]]; then
  echo 'TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE is invalid' >&2
  exit 2
fi
if [[ ! "${identity_cutover_runtime_role}" =~ ^[a-z][a-z0-9_]{0,62}$ ]]; then
  echo 'TOPOMARE_RUNTIME_DATABASE_ROLE is invalid' >&2
  exit 2
fi
if [[ "${identity_cutover_importer_role}" == "${identity_cutover_runtime_role}" ]]; then
  echo 'identity migration and runtime database roles must be distinct' >&2
  exit 2
fi

identity_cutover_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
unset TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL

exec psql \
  --no-psqlrc \
  --dbname="${identity_cutover_admin_database_url}" \
  --set="identity_importer_role=${identity_cutover_importer_role}" \
  --set="runtime_role=${identity_cutover_runtime_role}" \
  --file="${identity_cutover_script_dir}/provision-database-access.sql"
