#!/usr/bin/env bash
set -euo pipefail

identity_role_test_admin_database_url="${TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL:-}"
identity_role_test_importer_role="${TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE:-}"
identity_role_test_runtime_role="${TOPOMARE_RUNTIME_DATABASE_ROLE:-}"

if [[ "${TOPOMARE_IDENTITY_ROLE_CONTRACT_TEST_DISPOSABLE:-}" != "1" ]]; then
  echo 'identity role test preparation requires the disposable-database sentinel' >&2
  exit 2
fi
if [[ ! "${identity_role_test_admin_database_url}" =~ ^postgres(ql)?://[^/@]+@(127\.0\.0\.1|localhost):[0-9]+/topomare_identity_role_contract_test$ ]]; then
  echo 'identity role test preparation requires the exact local disposable database URL' >&2
  exit 2
fi
if [[ "${identity_role_test_importer_role}" != "topomare_identity_importer_contract_test" ]]; then
  echo 'identity role test preparation requires the dedicated importer test role' >&2
  exit 2
fi
if [[ "${identity_role_test_runtime_role}" != "topomare_runtime_contract_test" ]]; then
  echo 'identity role test preparation requires the dedicated runtime test role' >&2
  exit 2
fi

identity_role_test_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL="${identity_role_test_admin_database_url}" \
TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE="${identity_role_test_importer_role}" \
TOPOMARE_RUNTIME_DATABASE_ROLE="${identity_role_test_runtime_role}" \
bash "${identity_role_test_script_dir}/../provision-database-access.sh"

psql \
  --no-psqlrc \
  --dbname="${identity_role_test_admin_database_url}" \
  --set="identity_importer_role=${identity_role_test_importer_role}" \
  --set="runtime_role=${identity_role_test_runtime_role}" \
  --file="${identity_role_test_script_dir}/prepare-disposable-database-roles.sql"
