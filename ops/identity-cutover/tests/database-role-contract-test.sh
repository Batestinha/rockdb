#!/usr/bin/env bash
set -euo pipefail

identity_role_contract_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
identity_role_contract_repo_root="$(cd -- "${identity_role_contract_script_dir}/../../.." && pwd)"
identity_role_contract_revoked=0

identity_role_contract_revoke() {
  TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL="${TOPOMARE_IDENTITY_CUTOVER_ADMIN_DATABASE_URL:-}" \
  TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE="${TOPOMARE_IDENTITY_MIGRATION_DATABASE_ROLE:-}" \
  bash "${identity_role_contract_script_dir}/../revoke-database-access.sh"
}

identity_role_contract_cleanup() {
  identity_role_contract_status=$?
  if (( identity_role_contract_revoked == 0 )); then
    identity_role_contract_revoke || true
  fi
  exit "${identity_role_contract_status}"
}
trap identity_role_contract_cleanup EXIT

TOPOMARE_IDENTITY_ROLE_CONTRACT_PHASE=before-revoke \
"${identity_role_contract_repo_root}/node_modules/.bin/tsx" \
  "${identity_role_contract_script_dir}/database-role-contract-test.ts"

identity_role_contract_revoke
identity_role_contract_revoked=1

TOPOMARE_IDENTITY_ROLE_CONTRACT_PHASE=after-revoke \
"${identity_role_contract_repo_root}/node_modules/.bin/tsx" \
  "${identity_role_contract_script_dir}/database-role-contract-test.ts"
